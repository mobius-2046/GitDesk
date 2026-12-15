/**
 * Parser for the custom git log format used by the engine:
 *
 *   %H \x1f %P \x1f %an \x1f %ae \x1f %at \x1f %D \x1f %s \x1e
 *
 * \x1f (unit separator) and \x1e (record separator) cannot appear in commit
 * metadata in practice, so subjects containing commas/pipes etc. are safe.
 */
import type { RefLabel } from '../types';

export const LOG_UNIT = '\x1f';
export const LOG_RECORD = '\x1e';
export const LOG_FORMAT = `%H${LOG_UNIT}%P${LOG_UNIT}%an${LOG_UNIT}%ae${LOG_UNIT}%at${LOG_UNIT}%D${LOG_UNIT}%s${LOG_RECORD}`;

export interface RawCommit {
  hash: string;
  parents: string[];
  author: string;
  email: string;
  /** Unix seconds. */
  timestamp: number;
  subject: string;
  refs: RefLabel[];
}

/** Converts one decoration from `%D` (with --decorate=full) into labels. */
function parseDecoration(entry: string): RefLabel[] {
  const e = entry.trim();
  if (!e) return [];
  if (e.startsWith('HEAD -> ')) {
    const target = e.slice('HEAD -> '.length);
    return [
      { kind: 'head', name: 'HEAD' },
      { kind: 'branch', name: target.replace(/^refs\/heads\//, '') },
    ];
  }
  if (e === 'HEAD') return [{ kind: 'head', name: 'HEAD' }];
  if (e.startsWith('tag: ')) {
    return [
      { kind: 'tag', name: e.slice('tag: '.length).replace(/^refs\/tags\//, '') },
    ];
  }
  if (e.startsWith('refs/heads/')) {
    return [{ kind: 'branch', name: e.slice('refs/heads/'.length) }];
  }
  if (e.startsWith('refs/remotes/')) {
    return [{ kind: 'remote', name: e.slice('refs/remotes/'.length) }];
  }
  if (e.startsWith('refs/tags/')) {
    return [{ kind: 'tag', name: e.slice('refs/tags/'.length) }];
  }
  if (e.startsWith('refs/stash')) return [{ kind: 'other', name: 'stash' }];
  // Short decorations (no --decorate=full): remote-tracking refs commonly look
  // like "origin/main"; local branches with slashes are kept as branches.
  if (/^(origin|upstream)\//.test(e)) return [{ kind: 'remote', name: e }];
  return [{ kind: 'branch', name: e }];
}

/** Parses the value of `%D` into deduplicated labels. */
export function parseRefs(raw: string): RefLabel[] {
  const out: RefLabel[] = [];
  const seen = new Set<string>();
  for (const entry of raw.split(',')) {
    for (const label of parseDecoration(entry)) {
      const key = `${label.kind}:${label.name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(label);
    }
  }
  return out;
}

/** Parses the complete stdout of a log command in LOG_FORMAT. */
export function parseLogOutput(raw: string): RawCommit[] {
  const commits: RawCommit[] = [];
  for (const chunk of raw.split(LOG_RECORD)) {
    // Commits are separated by a newline in git's output; strip it.
    const rec = chunk.replace(/^[\r\n]+/, '');
    if (!rec) continue;
    const parts = rec.split(LOG_UNIT);
    if (parts.length < 7) continue;
    const hash = parts[0];
    const parentsRaw = parts[1].trim();
    const author = parts[2];
    const email = parts[3];
    const timestamp = Number.parseInt(parts[4], 10);
    const refs = parseRefs(parts[5]);
    const subject = parts.slice(6).join(LOG_UNIT);
    if (!hash) continue;
    commits.push({
      hash,
      parents: parentsRaw ? parentsRaw.split(' ').filter(Boolean) : [],
      author,
      email,
      timestamp: Number.isFinite(timestamp) ? timestamp : 0,
      subject,
      refs,
    });
  }
  return commits;
}
