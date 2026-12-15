import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright';

/** Repository root of the Electron app (contains package.json and out/). */
export const APP_ROOT = path.resolve(__dirname, '../..');

const GIT_ENV: Record<string, string> = {
  ...(process.env as Record<string, string>),
  GIT_TERMINAL_PROMPT: '0',
  LC_ALL: 'C',
  LANG: 'C',
};

export function git(args: string[], cwd: string): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: GIT_ENV,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

/**
 * Test repositories and Chromium profiles live under the workspace, not the OS
 * temp directory: some Windows harness environments let Node write to %TEMP%
 * but deny Electron/Chromium there ("Lock file can not be created: 拒绝访问"
 * and DevToolsActivePort errors), which makes the app quit at startup.
 */
const E2E_TMP_ROOT = path.resolve(APP_ROOT, '.e2e-tmp');

export function tempDir(prefix = 'gitdesk-e2e-'): string {
  fs.mkdirSync(E2E_TMP_ROOT, { recursive: true });
  return fs.mkdtempSync(path.join(E2E_TMP_ROOT, prefix));
}

export function cleanup(...dirs: string[]): void {
  for (const dir of dirs) {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

export function writeFile(dir: string, rel: string, content: string): void {
  const full = path.join(dir, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, 'utf8');
}

/** Creates a repository on branch main with one commit containing a.txt. */
export function createRepo(): string {
  const dir = tempDir('gitdesk-repo-');
  git(['init', '-q', '-b', 'main'], dir);
  git(['config', 'user.email', 'tester@example.com'], dir);
  git(['config', 'user.name', 'GitDesk Tester'], dir);
  git(['config', 'core.autocrlf', 'false'], dir);
  writeFile(dir, 'a.txt', 'one\ntwo\nthree\n');
  git(['add', '-A'], dir);
  git(['commit', '-q', '-m', 'initial commit'], dir);
  return dir;
}

/** Writes a recents.json file so the welcome screen can open a repo directly. */
export function seedRecents(userData: string, repos: string[]): void {
  fs.mkdirSync(userData, { recursive: true });
  const list = repos.map((repo, i) => ({
    path: repo,
    name: path.basename(repo),
    lastOpenedAt: Date.now() - i * 1000,
  }));
  fs.writeFileSync(path.join(userData, 'recents.json'), JSON.stringify(list, null, 2), 'utf8');
}

/**
 * Child environment for Electron. ELECTRON_RUN_AS_NODE must be removed: shells
 * spawned from an Electron/Node host often inherit it, and Electron would then
 * run the app as plain Node instead of opening a window.
 */
function launchEnv(extra: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && key !== 'ELECTRON_RUN_AS_NODE') env[key] = value;
  }
  return { ...env, ...extra };
}

export interface LaunchedApp {
  app: ElectronApplication;
  page: Page;
  pageErrors: string[];
}

export async function launchApp(userData: string): Promise<LaunchedApp> {
  const app = await electron.launch({
    // --no-sandbox: some harness/CI hosts (and this project's DSH environment)
    // cannot initialise Chromium's sandbox and Electron dies with 0x80000003
    // before any JS runs. This flag is test-only; the shipped app keeps the sandbox.
    args: ['--no-sandbox', APP_ROOT],
    env: launchEnv({ GITDESK_USER_DATA: userData }),
  });
  const page = await app.firstWindow();
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
  });
  await page.waitForLoadState('domcontentloaded');
  return { app, page, pageErrors };
}
