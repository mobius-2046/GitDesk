/**
 * Parser for unified diffs produced with:
 *   git diff --no-color --no-ext-diff --no-textconv [--cached] [-U3]
 *
 * Only hunks and their lines are exposed; file headers (diff --git, index,
 * ---, +++) are consumed for metadata. Textconv is disabled so binary and
 * large files never get rendered through a user-configured converter.
 */
import type { DiffHunk, DiffLine } from '../types';

export interface ParsedDiff {
  hunks: DiffHunk[];
  binary: boolean;
  oldPath?: string;
  newPath?: string;
}

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

export function parseUnifiedDiff(raw: string): ParsedDiff {
  const hunks: DiffHunk[] = [];
  let cur: DiffHunk | null = null;
  let binary = false;
  let oldPath: string | undefined;
  let newPath: string | undefined;
  let oldLine = 0;
  let newLine = 0;

  for (const rawLine of raw.split('\n')) {
    const line = rawLine.replace(/\r$/, '');

    if (line.startsWith('Binary files ') || line === 'GIT binary patch') {
      binary = true;
      continue;
    }
    if (line.startsWith('rename from ')) {
      oldPath = line.slice('rename from '.length);
      continue;
    }
    if (line.startsWith('rename to ')) {
      newPath = line.slice('rename to '.length);
      continue;
    }

    const m = HUNK_HEADER.exec(line);
    if (m) {
      const oldStart = Number(m[1]);
      const oldLines = m[2] === undefined ? 1 : Number(m[2]);
      const newStart = Number(m[3]);
      const newLines = m[4] === undefined ? 1 : Number(m[4]);
      cur = { header: line, oldStart, oldLines, newStart, newLines, lines: [] };
      hunks.push(cur);
      oldLine = oldStart;
      newLine = newStart;
      continue;
    }

    // Everything before the first hunk is file-level header (skipped).
    if (!cur) continue;
    if (line === '') continue; // trailing newline of the output
    if (line.startsWith('\\')) {
      cur.lines.push({ type: 'meta', text: line });
      continue;
    }
    const marker = line.charAt(0);
    if (marker === '+') {
      const entry: DiffLine = { type: 'add', text: line.slice(1), newLine };
      cur.lines.push(entry);
      newLine++;
    } else if (marker === '-') {
      const entry: DiffLine = { type: 'del', text: line.slice(1), oldLine };
      cur.lines.push(entry);
      oldLine++;
    } else if (marker === ' ') {
      const entry: DiffLine = {
        type: 'context',
        text: line.slice(1),
        oldLine,
        newLine,
      };
      cur.lines.push(entry);
      oldLine++;
      newLine++;
    } else {
      // Unexpected content inside a hunk (e.g. a file header after a patch):
      // keep it visible as meta instead of dropping it silently.
      cur.lines.push({ type: 'meta', text: line });
    }
  }

  return { hunks, binary, oldPath, newPath };
}

/**
 * Caps the number of rendered diff lines. Returns a new hunk array plus a flag
 * telling the caller that something was cut off.
 */
export function clampHunks(
  hunks: DiffHunk[],
  maxLines: number
): { hunks: DiffHunk[]; truncated: boolean } {
  let budget = maxLines;
  let truncated = false;
  const out: DiffHunk[] = [];
  for (const hunk of hunks) {
    if (budget <= 0) {
      truncated = true;
      break;
    }
    if (hunk.lines.length <= budget) {
      out.push(hunk);
      budget -= hunk.lines.length;
    } else {
      out.push({ ...hunk, lines: hunk.lines.slice(0, budget) });
      budget = 0;
      truncated = true;
    }
  }
  return { hunks: out, truncated };
}
