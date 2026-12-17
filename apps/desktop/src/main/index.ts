/**
 * Electron main process for GitDesk.
 *
 * Security posture:
 * - one BrowserWindow, contextIsolation on, nodeIntegration off, sandbox on
 * - navigation and window.open are denied; in production loads (no dev URL)
 *   a strict Content-Security-Policy header is applied
 * - the renderer can only reach git through the fixed method dispatch below,
 *   executed by a utilityProcess hosting @gitdesk/git-core
 *
 * Main also owns things a sandboxed renderer cannot do itself: native folder
 * dialogs, the recent-repositories file, and "open in editor".
 */
import {
  app,
  BrowserWindow,
  Menu,
  dialog,
  ipcMain,
  session,
  shell,
  type MenuItemConstructorOptions,
} from 'electron';
import { join } from 'node:path';
import type { RepoInfo } from '@gitdesk/git-core';
import { GitWorkerClient } from './workerClient';
import { addRecent, loadRecents } from './recents';
import {
  EVENT_CHANNEL,
  INVOKE_CHANNEL,
  type DesktopEvent,
  type MenuAction,
} from '../shared/ipc';

let mainWindow: BrowserWindow | null = null;
let worker: GitWorkerClient | null = null;

// Automation/test seam: an explicit profile directory keeps recent-repository
// state (and Chromium's single-instance lock) isolated from the user's app.
const userDataOverride = process.env['GITDESK_USER_DATA'];
if (userDataOverride) app.setPath('userData', userDataOverride);

function getWorker(): GitWorkerClient {
  if (!worker) throw new Error('Git 后台进程尚未初始化');
  return worker;
}

function broadcast(event: DesktopEvent): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(EVENT_CHANNEL, event);
  }
}

function sendMenu(action: MenuAction): void {
  broadcast({ type: 'menu', action });
}

function buildMenu(): Menu {
  const isMac = process.platform === 'darwin';
  const appMenu: MenuItemConstructorOptions[] = isMac
    ? [
        {
          label: app.name,
          submenu: [
            { role: 'about', label: '关于 GitDesk' },
            { type: 'separator' },
            { role: 'hide', label: '隐藏 GitDesk' },
            { role: 'hideOthers', label: '隐藏其他' },
            { role: 'unhide', label: '显示全部' },
            { type: 'separator' },
            { role: 'quit', label: '退出 GitDesk' },
          ],
        },
      ]
    : [];
  const template: MenuItemConstructorOptions[] = [
    ...appMenu,
    {
      label: '文件',
      submenu: [
        {
          label: '打开仓库…',
          accelerator: 'CmdOrCtrl+O',
          click: () => sendMenu('open-repo'),
        },
        {
          label: '关闭标签页',
          // Cmd+W stays the standard window-close shortcut on macOS; other
          // platforms use it for the tab strip, like a browser.
          ...(isMac ? {} : { accelerator: 'CmdOrCtrl+W' }),
          click: () => sendMenu('close-tab'),
        },
        {
          label: '刷新',
          accelerator: 'CmdOrCtrl+R',
          click: () => sendMenu('refresh'),
        },
        {
          label: 'Git 命令速查',
          accelerator: 'CmdOrCtrl+/',
          click: () => sendMenu('open-cheatsheet'),
        },
        { type: 'separator' },
        isMac
          ? { role: 'close', label: '关闭窗口' }
          : { role: 'quit', label: '退出' },
      ],
    },
    {
      label: '编辑',
      submenu: [
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '复制' },
        { role: 'paste', label: '粘贴' },
        { role: 'selectAll', label: '全选' },
      ],
    },
    {
      label: '视图',
      submenu: [
        { role: 'reload', label: '重新加载' },
        { role: 'toggleDevTools', label: '开发者工具' },
        { type: 'separator' },
        { role: 'resetZoom', label: '实际大小' },
        { role: 'zoomIn', label: '放大' },
        { role: 'zoomOut', label: '缩小' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '全屏' },
      ],
    },
    {
      label: '窗口',
      submenu: [
        { role: 'minimize', label: '最小化' },
        { role: 'zoom', label: '缩放' },
        ...(isMac
          ? [
              { type: 'separator' } as MenuItemConstructorOptions,
              { role: 'front', label: '前置全部窗口' } as MenuItemConstructorOptions,
            ]
          : []),
      ],
    },
  ];
  return Menu.buildFromTemplate(template);
}

function applyProductionCsp(): void {
  const csp =
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
    "img-src 'self' data:; font-src 'self' data:; connect-src 'self'";
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [csp],
      },
    });
  });
}

function createWindow(): void {
  const devUrl = process.env['ELECTRON_RENDERER_URL'];
  const win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1024,
    minHeight: 640,
    show: false,
    title: 'GitDesk',
    backgroundColor: '#14161a',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  mainWindow = win;
  win.once('ready-to-show', () => win.show());
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event, url) => {
    const isDev = !app.isPackaged && !!devUrl;
    if (isDev && devUrl && url.startsWith(devUrl)) return;
    if (!isDev && url.startsWith('file://')) return;
    event.preventDefault();
  });
  if (!app.isPackaged && devUrl) {
    void win.loadURL(devUrl);
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'));
  }
}

function registerIpc(): void {
  ipcMain.handle(
    INVOKE_CHANNEL,
    async (event, rawMethod: unknown, rawParams: unknown): Promise<unknown> => {
      if (typeof rawMethod !== 'string') throw new Error('无效的请求方法');
      const params: Record<string, unknown> =
        rawParams && typeof rawParams === 'object' && !Array.isArray(rawParams)
          ? (rawParams as Record<string, unknown>)
          : {};

      switch (rawMethod) {
        case 'listRecents':
          return loadRecents();
        case 'chooseRepo': {
          const parent = BrowserWindow.fromWebContents(event.sender) ?? mainWindow;
          const options: Electron.OpenDialogOptions = {
            title: '选择 Git 仓库',
            buttonLabel: '打开',
            properties: ['openDirectory'],
          };
          const result = parent
            ? await dialog.showOpenDialog(parent, options)
            : await dialog.showOpenDialog(options);
          return result.canceled ? null : (result.filePaths[0] ?? null);
        }
        case 'openInEditor': {
          const target = typeof params.path === 'string' ? params.path : '';
          if (!target) throw new Error('缺少文件路径');
          const failure = await shell.openPath(target);
          if (failure) throw new Error(failure);
          return { ok: true };
        }
        case 'openRepo': {
          const info = await getWorker().request<RepoInfo>('openRepo', params);
          getWorker().trackRepo(info.root);
          addRecent(info.root, info.name);
          return info;
        }
        case 'closeRepo': {
          const repoId = typeof params.repoId === 'string' ? params.repoId : '';
          try {
            return await getWorker().request('closeRepo', params);
          } finally {
            if (repoId) getWorker().untrackRepo(repoId);
          }
        }
        default:
          return getWorker().request(rawMethod, params);
      }
    }
  );
}

function start(): void {
  app.whenReady().then(() => {
    const devUrl = process.env['ELECTRON_RENDERER_URL'];
    const isDevServer = !app.isPackaged && !!devUrl;
    if (!isDevServer) applyProductionCsp();
    worker = new GitWorkerClient(join(__dirname, 'worker.js'), broadcast);
    registerIpc();
    Menu.setApplicationMenu(buildMenu());
    createWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  }).catch((err: unknown) => {
    dialog.showErrorBox('GitDesk 启动失败', err instanceof Error ? err.message : String(err));
    app.quit();
  });

  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('before-quit', () => {
    worker?.dispose();
    worker = null;
  });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  start();
}
