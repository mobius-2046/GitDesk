#!/usr/bin/env node
/**
 * Copies the user-facing release notes (apps/desktop/RELEASE_README.md) into
 * the electron-builder output directory as `release/README.md`, so the
 * Windows installer, portable build, win-unpacked folder and future macOS dmg
 * all ship next to the same usage guide and changelog.
 *
 * `pnpm package:win` and `pnpm package:mac` run this after electron-builder.
 */
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(scriptDir, '..');
const source = path.join(desktopDir, 'RELEASE_README.md');
const targetDir = path.join(desktopDir, 'release');
const target = path.join(targetDir, 'README.md');

if (!existsSync(source)) {
  console.error(`[release-readme] missing ${source}`);
  process.exit(1);
}
mkdirSync(targetDir, { recursive: true });
copyFileSync(source, target);
console.log(`[release-readme] wrote ${target}`);
