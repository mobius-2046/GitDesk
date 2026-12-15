/**
 * Recent repositories, persisted as JSON under Electron's userData folder.
 *
 * Reads are defensive (corrupt file, deleted folders are skipped) and writes
 * are atomic (temp file + rename) so a crash mid-write cannot corrupt the
 * list. Recents are a convenience only: any failure is swallowed and never
 * blocks opening a repository.
 */
import { app } from 'electron';
import {
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import type { RecentRepo } from '../shared/ipc';

const MAX_RECENTS = 12;

function recentsFile(): string {
  return join(app.getPath('userData'), 'recents.json');
}

function isDirectory(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

export function loadRecents(): RecentRepo[] {
  try {
    const raw: unknown = JSON.parse(readFileSync(recentsFile(), 'utf8'));
    if (!Array.isArray(raw)) return [];
    const list: RecentRepo[] = [];
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const r = item as Partial<RecentRepo>;
      if (
        typeof r.path !== 'string' ||
        typeof r.name !== 'string' ||
        typeof r.lastOpenedAt !== 'number'
      ) {
        continue;
      }
      if (!isDirectory(r.path)) continue;
      list.push({ path: r.path, name: r.name, lastOpenedAt: r.lastOpenedAt });
    }
    list.sort((a, b) => b.lastOpenedAt - a.lastOpenedAt);
    return list;
  } catch {
    return [];
  }
}

export function addRecent(repoPath: string, name: string): void {
  const list = loadRecents().filter((r) => r.path !== repoPath);
  list.unshift({ path: repoPath, name, lastOpenedAt: Date.now() });
  const trimmed = list.slice(0, MAX_RECENTS);
  const file = recentsFile();
  try {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, JSON.stringify(trimmed, null, 2), 'utf8');
    renameSync(tmp, file);
  } catch {
    // Best-effort only.
  }
}
