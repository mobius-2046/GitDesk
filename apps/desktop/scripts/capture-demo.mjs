/**
 * Captures the README screenshots and demo GIF from the real Electron app.
 *
 * Usage:
 *   pnpm --filter @gitdesk/desktop build
 *   node apps/desktop/scripts/capture-demo.mjs
 *
 * The script creates two throwaway repositories under .e2e-tmp, opens them in
 * the app, restarts the app so the restored tab strip is captured, then walks
 * through changes (line staging), history, interactive rebase, stash and the
 * Git command cheat sheet. Frames are assembled into docs/assets/gitdesk-demo.gif with ffmpeg
 * (set FFMPEG_PATH if it is not on PATH). Screenshots overwrite
 * docs/assets/screenshot-*.png.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(scriptDir, '..');
const REPO_ROOT = path.resolve(APP_ROOT, '../..');
const ASSETS_DIR = path.join(REPO_ROOT, 'docs', 'assets');
const TMP_ROOT = path.join(APP_ROOT, '.e2e-tmp', 'capture-demo');
const FRAMES_DIR = path.join(TMP_ROOT, 'frames');
const USER_DATA = path.join(TMP_ROOT, 'user-data');
const DEMO_A = path.join(TMP_ROOT, 'desktop-app');
const DEMO_B = path.join(TMP_ROOT, 'api-server');

const GIT_ENV = {
  ...process.env,
  GIT_TERMINAL_PROMPT: '0',
  LC_ALL: 'C',
  LANG: 'C',
};

function git(args, cwd, extraEnv = {}) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...GIT_ENV, ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function writeFile(dir, rel, content) {
  const full = path.join(dir, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, 'utf8');
}

function commit(dir, message, date) {
  git(['add', '-A'], dir);
  git(['commit', '-q', '-m', message], dir, {
    GIT_AUTHOR_DATE: date,
    GIT_COMMITTER_DATE: date,
  });
}

function initDemoRepo(dir) {
  fs.mkdirSync(dir, { recursive: true });
  git(['init', '-q', '-b', 'main'], dir);
  git(['config', 'user.email', 'maintainer@gitdesk.example'], dir);
  git(['config', 'user.name', 'Lin Wei'], dir);
  git(['config', 'core.autocrlf', 'false'], dir);
}

const APP_V1 = `import { useState } from 'react';

export function App() {
  const [tab, setTab] = useState('history');
  const [query, setQuery] = useState('');

  return (
    <main className="app">
      <header className="topbar">
        <h1>Desktop App</h1>
        <span className="badge">main</span>
      </header>
      <nav className="tabs">
        <button onClick={() => setTab('history')}>History</button>
        <button onClick={() => setTab('changes')}>Changes</button>
      </nav>
      {tab === 'changes' ? (
        <section className="panel">
          <h2>Working tree</h2>
          <p>Review every change before you commit.</p>
        </section>
      ) : (
        <section className="panel">
          <h2>History</h2>
          <p>Browse recent commits.</p>
        </section>
      )}
    </main>
  );
}
`;

const APP_V2 = `import { useState } from 'react';

type ViewTab = 'history' | 'changes';
const VIEW_TABS: ViewTab[] = ['history', 'changes'];

export function App() {
  const [tab, setTab] = useState<ViewTab>('history');
  const [query, setQuery] = useState('');

  return (
    <main className="app">
      <header className="topbar">
        <h1>Desktop App</h1>
        <span className="badge">main</span>
      </header>
      <nav className="tabs">
        {VIEW_TABS.map((view) => (
          <button
            key={view}
            className={view === tab ? 'active' : ''}
            onClick={() => setTab(view)}
          >
            {view}
          </button>
        ))}
      </nav>
      {tab === 'changes' ? (
        <section className="panel">
          <h2>Working tree</h2>
          <p>Review every change before you commit.</p>
        </section>
      ) : (
        <section className="panel">
          <h2>History</h2>
          <p>Browse recent commits with the team.</p>
        </section>
      )}
    </main>
  );
}
`;

const APP_V3 = APP_V2.replace(
  '          <p>Browse recent commits with the team.</p>',
  `          <p>Browse recent commits with the team.</p>
          <p className="hint">Select a commit to inspect every file it touched.</p>`
);

const APP_WORKING = `import { useState } from 'react';
import { CommandPalette } from './components/CommandPalette';

type ViewTab = 'history' | 'changes';
const VIEW_TABS: ViewTab[] = ['history', 'changes'];

export function App() {
  const [tab, setTab] = useState<ViewTab>('history');
  const [query, setQuery] = useState('');
  const [paletteOpen, setPaletteOpen] = useState(false);

  return (
    <main className="app">
      <header className="topbar">
        <h1>Desktop App</h1>
        <span className="badge">main</span>
        <button className="palette-trigger" onClick={() => setPaletteOpen(true)}>
          Search
        </button>
      </header>
      <nav className="tabs">
        {VIEW_TABS.map((view) => (
          <button
            key={view}
            className={view === tab ? 'active' : ''}
            onClick={() => setTab(view)}
          >
            {view}
          </button>
        ))}
      </nav>
      {tab === 'changes' ? (
        <section className="panel">
          <h2>Working tree</h2>
          <p>Review every change before you commit.</p>
        </section>
      ) : (
        <section className="panel">
          <h2>History</h2>
          <p>Browse recent commits with the team.</p>
          <p className="hint">Select a commit to inspect every file it touched.</p>
        </section>
      )}
      {paletteOpen && (
        <CommandPalette query={query} onQueryChange={setQuery} />
      )}
    </main>
  );
}
`;

const STYLES_V1 = `:root {
  color-scheme: light;
  font-family: Inter, system-ui, sans-serif;
}

.app {
  min-height: 100vh;
  padding: 24px;
  background: #f7f8fa;
}

.topbar {
  display: flex;
  align-items: center;
  gap: 12px;
}

.badge {
  padding: 2px 8px;
  border-radius: 999px;
  background: #e6f4ea;
  color: #1e7e34;
}

.tabs {
  display: flex;
  gap: 8px;
  margin: 20px 0;
}

.panel {
  padding: 16px;
  border-radius: 12px;
  background: #ffffff;
}
`;

const STYLES_V2 =
  STYLES_V1 +
  `
.tabs button.active {
  background: #2563eb;
  color: #ffffff;
}
`;

const STYLES_V3 =
  STYLES_V2 +
  `
.hint {
  color: #57606a;
  font-size: 13px;
}
`;

const STYLES_WORKING =
  STYLES_V3 +
  `
.palette-trigger {
  margin-left: auto;
  border: 1px solid #d0d7de;
  border-radius: 6px;
  background: #ffffff;
}

.command-palette {
  margin-top: 16px;
  padding: 12px;
  border: 1px solid #d0d7de;
  border-radius: 10px;
  background: #ffffff;
}
`;

const COMMAND_PALETTE = `interface CommandPaletteProps {
  query: string;
  onQueryChange: (value: string) => void;
}

export function CommandPalette({ query, onQueryChange }: CommandPaletteProps) {
  return (
    <section className="command-palette">
      <input
        value={query}
        onChange={(event) => onQueryChange(event.target.value)}
        placeholder="Type a command..."
      />
    </section>
  );
}
`;

function createDemoRepos() {
  initDemoRepo(DEMO_A);
  writeFile(
    DEMO_A,
    'README.md',
    `# Desktop App

A small sample application used for the GitDesk demo.

## Getting started

1. Install dependencies.
2. Run the development server.
3. Open the app and review the working tree.
`
  );
  writeFile(DEMO_A, 'src/App.tsx', APP_V1);
  writeFile(DEMO_A, 'src/styles.css', STYLES_V1);
  commit(DEMO_A, 'chore: scaffold desktop application', '2026-12-01T09:15:00+08:00');

  writeFile(DEMO_A, 'src/App.tsx', APP_V2);
  writeFile(DEMO_A, 'src/styles.css', STYLES_V2);
  commit(DEMO_A, 'feat: add workspace tabs', '2026-12-05T14:30:00+08:00');

  writeFile(DEMO_A, 'src/App.tsx', APP_V3);
  writeFile(DEMO_A, 'src/styles.css', STYLES_V3);
  commit(DEMO_A, 'feat: polish changes summary', '2026-12-10T11:05:00+08:00');

  git(['checkout', '-q', '-b', 'feature/dark-mode'], DEMO_A);
  writeFile(
    DEMO_A,
    'src/styles.css',
    STYLES_V3 +
      `
@media (prefers-color-scheme: dark) {
  .app {
    background: #0d1117;
    color: #e6edf3;
  }
}
`
  );
  commit(DEMO_A, 'feat: prototype dark palette', '2026-12-14T16:20:00+08:00');
  git(['checkout', '-q', 'main'], DEMO_A);

  // A stash entry next to the current working-tree changes.
  writeFile(
    DEMO_A,
    'README.md',
    `# Desktop App

A small sample application used for the GitDesk demo.

## Getting started

1. Install dependencies.
2. Run the development server.
3. Open the app and review the working tree.

## Command palette

Search commands from anywhere in the app.
`
  );
  writeFile(DEMO_A, 'src/components/CommandPalette.tsx', COMMAND_PALETTE);
  git(['stash', 'push', '-u', '-m', 'WIP: draft command palette'], DEMO_A);

  // Working-tree changes for the changes view and the line-staging demo.
  writeFile(DEMO_A, 'src/App.tsx', APP_WORKING);
  writeFile(DEMO_A, 'src/styles.css', STYLES_WORKING);
  writeFile(DEMO_A, 'src/components/CommandPalette.tsx', COMMAND_PALETTE);
  fs.appendFileSync(
    path.join(DEMO_A, 'README.md'),
    `
## Shortcuts

Press Ctrl+K to open the command palette.
`,
    'utf8'
  );

  initDemoRepo(DEMO_B);
  writeFile(
    DEMO_B,
    'README.md',
    `# API Server

A tiny HTTP API used to demonstrate multiple repositories in GitDesk.
`
  );
  writeFile(
    DEMO_B,
    'package.json',
    `{
  "name": "api-server",
  "private": true,
  "version": "0.3.0"
}
`
  );
  writeFile(
    DEMO_B,
    'src/server.ts',
    `type Route = { method: string; path: string; handler: () => string };

const routes: Route[] = [];

export function handle(method: string, path: string): string {
  const route = routes.find((r) => r.method === method && r.path === path);
  return route ? route.handler() : 'not found';
}
`
  );
  commit(DEMO_B, 'chore: bootstrap api server', '2026-12-02T10:10:00+08:00');

  writeFile(
    DEMO_B,
    'src/server.ts',
    `type Route = { method: string; path: string; handler: () => string };

const routes: Route[] = [
  { method: 'GET', path: '/health', handler: () => 'ok' },
];

export function handle(method: string, path: string): string {
  const route = routes.find((r) => r.method === method && r.path === path);
  return route ? route.handler() : 'not found';
}
`
  );
  commit(DEMO_B, 'feat: add health check endpoint', '2026-12-06T15:45:00+08:00');

  writeFile(
    DEMO_B,
    'src/server.ts',
    `type Route = { method: string; path: string; handler: () => string };

const routes: Route[] = [
  { method: 'GET', path: '/health', handler: () => 'ok' },
  { method: 'GET', path: '/version', handler: () => '0.3.0' },
];

export function handle(method: string, path: string, requestId = ''): string {
  const route = routes.find((r) => r.method === method && r.path === path);
  return route ? route.handler() + ' (' + (requestId || 'local') + ')' : 'not found';
}
`
  );
  commit(DEMO_B, 'feat: return request ids', '2026-12-12T09:30:00+08:00');
}

function seedRecents(userData, repos) {
  fs.mkdirSync(userData, { recursive: true });
  const list = repos.map((repo, i) => ({
    path: repo,
    name: path.basename(repo),
    lastOpenedAt: Date.now() - i * 1000,
  }));
  fs.writeFileSync(path.join(userData, 'recents.json'), JSON.stringify(list, null, 2), 'utf8');
}

function launchEnv(userData) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && key !== 'ELECTRON_RUN_AS_NODE') env[key] = value;
  }
  return { ...env, GITDESK_USER_DATA: userData };
}

async function launchApp(userData) {
  const app = await electron.launch({
    args: ['--no-sandbox', APP_ROOT],
    env: launchEnv(userData),
  });
  const page = await app.firstWindow();
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  await page.waitForLoadState('domcontentloaded');
  return { app, page, pageErrors };
}

async function waitForCount(page, selector, expected, timeout = 20000) {
  const start = Date.now();
  for (;;) {
    const count = await page.locator(selector).count();
    if (count === expected) return;
    if (Date.now() - start > timeout) {
      throw new Error(`Timed out waiting for ${selector} count=${expected}, got ${count}`);
    }
    await page.waitForTimeout(150);
  }
}

async function main() {
  fs.rmSync(TMP_ROOT, { recursive: true, force: true });
  fs.mkdirSync(FRAMES_DIR, { recursive: true });
  fs.mkdirSync(ASSETS_DIR, { recursive: true });
  createDemoRepos();
  seedRecents(USER_DATA, [DEMO_A, DEMO_B]);

  let frameNo = 0;
  const frame = async (page) => {
    frameNo += 1;
    await page.screenshot({ path: path.join(FRAMES_DIR, `frame-${String(frameNo).padStart(3, '0')}.png`) });
  };
  const still = async (page, name) => {
    await page.screenshot({ path: path.join(ASSETS_DIR, name) });
  };

  // First run: open both repositories so the second run can restore them.
  let launched = await launchApp(USER_DATA);
  try {
    const { app, page } = launched;
    await page.locator('.recent-item', { hasText: 'desktop-app' }).click();
    await waitForCount(page, '.repo-tab', 1);
    await app.evaluate(({ dialog }, target) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] });
    }, DEMO_B);
    await page.getByLabel('在新标签页中打开仓库').click();
    await waitForCount(page, '.repo-tab', 2);
    await page
      .locator('.repo-tab', { hasText: 'desktop-app' })
      .locator('.repo-tab-main')
      .click();
    await page.waitForTimeout(500);
    if (launched.pageErrors.length > 0) throw new Error(launched.pageErrors.join('\n'));
  } finally {
    await launched.app.close();
  }

  // Second run: the tab strip comes back from the saved session.
  launched = await launchApp(USER_DATA);
  try {
    const { page } = launched;
    await waitForCount(page, '.repo-tab', 2);
    await page.locator('.repo-tab.active', { hasText: 'desktop-app' }).waitFor();
    await page.locator('.repo-tab.active .repo-tab-badge').waitFor({ timeout: 20000 });
    await page.locator('.commit-row').first().waitFor();
    await page.waitForTimeout(500);
    await frame(page);

    // Changes: show the diff, pick one added line, stage only that line.
    await page.getByRole('tab', { name: /^更改/ }).click();
    await page.locator('.file-row').first().waitFor();
    await page.locator('.file-name', { hasText: 'src/App.tsx' }).first().click();
    await page.locator('.diff-selection-bar').waitFor();
    await page.getByLabel('选择 hunk 1 行 2', { exact: true }).click();
    await page.locator('.diff-selection-bar', { hasText: '已选 1 行' }).waitFor();
    await page.waitForTimeout(450);
    await frame(page);
    await still(page, 'screenshot-changes.png');
    await page.getByRole('button', { name: '暂存所选行', exact: true }).click();
    await page.locator('.section-head', { hasText: /^已暂存（1）/ }).waitFor({ timeout: 15000 });
    await page.waitForTimeout(700);
    await frame(page);

    // History with the latest commit selected.
    await page.getByRole('tab', { name: '历史', exact: true }).click();
    await page.locator('.commit-row').first().click();
    await page.locator('.commit-detail').waitFor();
    await page.waitForTimeout(450);
    await frame(page);
    await still(page, 'screenshot-overview.png');

    // Interactive rebase plan for the previous commit.
    await page.locator('.commit-row').nth(1).click();
    await page.getByRole('button', { name: '交互式变基…' }).waitFor({ timeout: 15000 });
    await page.getByRole('button', { name: '交互式变基…' }).click();
    const rebaseDialog = page.locator('.rebase-dialog');
    await rebaseDialog.waitFor();
    await page.waitForTimeout(450);
    await frame(page);
    await still(page, 'screenshot-rebase.png');
    await page.keyboard.press('Escape');
    await rebaseDialog.waitFor({ state: 'detached' });

    // Stash list.
    await page.getByRole('tab', { name: /^Stash/ }).click();
    await page.locator('.stash-row').first().waitFor();
    await page.waitForTimeout(450);
    await frame(page);
    await still(page, 'screenshot-stash.png');

    // Switch to the second repository tab, then back.
    await page
      .locator('.repo-tab', { hasText: 'api-server' })
      .locator('.repo-tab-main')
      .click();
    await page.locator('.repo-name', { hasText: 'api-server' }).waitFor();
    await page.locator('.commit-row').first().waitFor();
    await page.waitForTimeout(450);
    await frame(page);
    await page
      .locator('.repo-tab', { hasText: 'desktop-app' })
      .locator('.repo-tab-main')
      .click();
    await page.locator('.repo-name', { hasText: 'desktop-app' }).waitFor();
    await page.waitForTimeout(450);
    await frame(page);

    // Git command cheat sheet.
    await page.getByRole('button', { name: 'Git 速查', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Git 命令速查' });
    await dialog.waitFor();
    await page.waitForTimeout(450);
    await frame(page);
    await still(page, 'screenshot-cheatsheet.png');
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });

    if (launched.pageErrors.length > 0) throw new Error(launched.pageErrors.join('\n'));
  } finally {
    await launched.app.close();
  }

  const ffmpeg = process.env.FFMPEG_PATH ?? 'D:\\tools\\ffmpeg-7.0-full_build\\bin\\ffmpeg.exe';
  const gifPath = path.join(ASSETS_DIR, 'gitdesk-demo.gif');
  const result = spawnSync(
    ffmpeg,
    [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-framerate',
      '0.8',
      '-i',
      path.join(FRAMES_DIR, 'frame-%03d.png'),
      '-vf',
      'scale=960:-1:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=128:stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=3',
      '-loop',
      '0',
      gifPath,
    ],
    { stdio: 'inherit' }
  );
  if (result.status !== 0) throw new Error(`ffmpeg exited with ${result.status}`);

  console.log(`[capture-demo] frames: ${frameNo}`);
  console.log(`[capture-demo] gif: ${gifPath} (${fs.statSync(gifPath).size} bytes)`);
  for (const name of [
    'screenshot-overview.png',
    'screenshot-changes.png',
    'screenshot-stash.png',
    'screenshot-rebase.png',
    'screenshot-cheatsheet.png',
  ]) {
    const file = path.join(ASSETS_DIR, name);
    console.log(`[capture-demo] ${name}: ${fs.statSync(file).size} bytes`);
  }
}

main().catch((err) => {
  console.error('[capture-demo] failed:', err);
  process.exitCode = 1;
});
