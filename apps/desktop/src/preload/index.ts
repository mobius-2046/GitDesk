/**
 * Preload bridge. Runs sandboxed with contextIsolation; the renderer only
 * sees `window.gitdesk` with two functions: invoke(method, params) and
 * onEvent(listener). No ipcRenderer or Node object is exposed.
 */
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import {
  EVENT_CHANNEL,
  INVOKE_CHANNEL,
  type DesktopEvent,
  type GitdeskApi,
} from '../shared/ipc';

const api: GitdeskApi = {
  platform: process.platform,
  invoke<T = unknown>(
    method: string,
    params: Record<string, unknown> = {}
  ): Promise<T> {
    return ipcRenderer.invoke(INVOKE_CHANNEL, method, params) as Promise<T>;
  },
  onEvent(listener: (event: DesktopEvent) => void): () => void {
    const handler = (_event: IpcRendererEvent, payload: DesktopEvent): void => {
      listener(payload);
    };
    ipcRenderer.on(EVENT_CHANNEL, handler);
    return () => {
      ipcRenderer.removeListener(EVENT_CHANNEL, handler);
    };
  },
};

contextBridge.exposeInMainWorld('gitdesk', api);
