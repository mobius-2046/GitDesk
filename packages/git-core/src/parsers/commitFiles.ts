/**
 * Parser for `git show --first-parent --format= --name-status -z <hash>`.
 *
 * With -z the output is a stream of NUL-terminated tokens:
 *   <status>\0<path>\0                      (A/M/D/T...)
 *   R<score>\0<oldPath>\0<newPath>\0        (renames/copies carry two paths)
 * A leading newline may appear when the pretty format is not completely empty;
 * it is stripped from the status token.
 */
import type { CommitFile } from '../types';

export function parseCommitFiles(raw: string): CommitFile[] {
  const tokens = raw.split('\0');
  const files: CommitFile[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const statusRaw = tokens[i].replace(/^[\r\n]+/, '').trim();
    if (!statusRaw) continue;
    const letter = statusRaw.charAt(0).toUpperCase();
    if (letter === 'R' || letter === 'C') {
      const oldPath = tokens[i + 1];
      const newPath = tokens[i + 2];
      i += 2;
      if (newPath !== undefined) {
        files.push({ status: letter, oldPath: oldPath ?? '', path: newPath });
      }
    } else {
      const filePath = tokens[i + 1];
      i += 1;
      if (filePath !== undefined) files.push({ status: letter, path: filePath });
    }
  }
  return files;
}
