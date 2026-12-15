#!/usr/bin/env node
/**
 * Guard rail: packages/git-core must stay UI-agnostic so it can be reused by
 * other hosts (CLI, tests, a future DSH panel) without pulling in Electron or
 * React. This script scans every source file under packages/git-core/src and
 * fails on any electron/react import or on a dependency entry that names them.
 *
 * Run: node scripts/check-core-deps.mjs   (also part of `pnpm test`)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const coreDir = path.join(root, 'packages', 'git-core');
const srcDir = path.join(coreDir, 'src');
const forbidden = /from\s+['"](electron|react|react-dom|@?electron[^'"]*)['"]|require\(\s*['"](electron|react|react-dom)[^'"]*['"]\s*\)/;
const violations = [];

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (/\.(ts|tsx|js|mjs|cjs)$/.test(entry.name)) {
      const text = fs.readFileSync(full, 'utf8');
      const lines = text.split(/\r?\n/);
      lines.forEach((line, i) => {
        if (line.trim().startsWith('//') || line.trim().startsWith('*')) return;
        if (forbidden.test(line)) {
          violations.push(`${path.relative(root, full)}:${i + 1}: ${line.trim()}`);
        }
      });
    }
  }
}

if (fs.existsSync(srcDir)) walk(srcDir);

const pkg = JSON.parse(fs.readFileSync(path.join(coreDir, 'package.json'), 'utf8'));
for (const section of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
  for (const name of Object.keys(pkg[section] ?? {})) {
    if (/^(electron|react|react-dom)$|^@?electron/.test(name)) {
      violations.push(`packages/git-core/package.json: forbidden dependency "${name}" in ${section}`);
    }
  }
}

if (violations.length) {
  console.error('git-core must not depend on Electron or React:');
  for (const v of violations) console.error('  ' + v);
  process.exit(1);
}
console.log('check-core-deps: OK (packages/git-core is UI-agnostic)');
