import type { RebasePlanCommit } from '../types';

/**
 * `%x1f` separates fields inside a commit and `%x1e` ends each record.
 * `%B` (the raw body) is placed last so a message containing a field
 * separator cannot shift the metadata fields before it.
 */
export const REBASE_PLAN_FORMAT = '%H%x1f%an%x1f%aI%x1f%s%x1f%B%x1e';

export function parseRebasePlanLog(stdout: string): RebasePlanCommit[] {
  const commits: RebasePlanCommit[] = [];
  for (const chunk of stdout.split('\x1e')) {
    const record = chunk.replace(/^\r?\n/, '');
    if (!record.trim()) continue;
    const fields = record.split('\x1f');
    if (fields.length < 5) continue;
    const [hash, author, date, subject, ...rest] = fields;
    const message = rest.join('\x1f').replace(/\r?\n$/, '');
    commits.push({
      hash: hash.trim(),
      author,
      date,
      subject,
      message,
    });
  }
  return commits;
}
