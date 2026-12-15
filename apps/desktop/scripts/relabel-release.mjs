#!/usr/bin/env node
/**
 * Windows only: re-label packaged executables as Medium integrity.
 *
 * Files inherit a directory's mandatory integrity label. When the project lives
 * in a Low-labeled directory (for example a sandboxed workspace), every exe in
 * `release/` becomes Low as well. Windows starts Low-labeled executables at Low
 * integrity, which makes Electron's sandbox abort with 0x80000003 and stops the
 * NSIS installer from writing into %LOCALAPPDATA%\Programs.
 *
 * `pnpm package:win` runs this script after electron-builder. No-op elsewhere.
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

if (process.platform !== 'win32') process.exit(0);

const dir = path.resolve(process.argv[2] ?? 'release');
if (!existsSync(dir)) {
  console.log(`[relabel-release] skip: ${dir} does not exist`);
  process.exit(0);
}

const result = spawnSync(
  'icacls',
  [dir, '/setintegritylevel', '(OI)(CI)Medium', '/T', '/Q'],
  { stdio: 'inherit' },
);
if (result.error) {
  console.error(`[relabel-release] icacls failed: ${result.error.message}`);
  process.exit(1);
}
if (result.status !== 0) {
  console.error(`[relabel-release] icacls exited with ${result.status}`);
  process.exit(result.status ?? 1);
}
console.log(`[relabel-release] marked ${dir} as Medium integrity`);
