import type { StashEntry } from '../types';

/** Format passed to `git stash list --format=...`. */
export const STASH_FORMAT = '%gd%x1f%H%x1f%gs%x1f%cI%x1e';

/**
 * Parses `git stash list --format=<STASH_FORMAT>`.
 *
 * Record and field separators are control characters that cannot appear in
 * stash subjects, so messages containing spaces, quotes or colons stay intact.
 */
export function parseStashList(stdout: string): StashEntry[] {
  const entries: StashEntry[] = [];
  for (const rawRecord of stdout.split('\x1e')) {
    const record = rawRecord.replace(/^\r?\n/, '');
    if (!record.trim()) continue;
    const fields = record.split('\x1f');
    if (fields.length < 4) continue;
    const ref = fields[0].trim();
    const hash = fields[1].trim();
    const subject = fields[2].trim();
    const date = fields[3].trim();
    const indexMatch = /^stash@\{(\d+)\}$/.exec(ref);
    if (!indexMatch || !hash) continue;
    const { branch, message } = splitSubject(subject);
    entries.push({
      index: Number(indexMatch[1]),
      ref,
      hash,
      ...(branch ? { branch } : {}),
      message,
      date,
    });
  }
  return entries;
}

function splitSubject(subject: string): { branch?: string; message: string } {
  const on = /^On ([^:]+): (.*)$/.exec(subject);
  if (on) return { branch: on[1], message: on[2] };
  const wip = /^WIP on ([^:]+): (.*)$/.exec(subject);
  if (wip) return { branch: wip[1], message: `WIP: ${wip[2]}` };
  return { message: subject };
}
