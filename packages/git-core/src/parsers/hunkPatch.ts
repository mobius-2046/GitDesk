/**
 * Builds a `git apply --cached` patch containing only the selected hunks/lines
 * of a raw unified diff. The raw diff is parsed here (not from DiffResult)
 * so file headers and exact line bytes (including CR) survive unchanged.
 */
import { GitError } from '../gitProcess';
import type { HunkSelection } from '../types';

interface RawHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: string[];
}

interface RawSelectionDiff {
  header: string[];
  hunks: RawHunk[];
}

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
const UNSUPPORTED_HEADER =
  /^(new file mode |deleted file mode |old mode |new mode |rename from |rename to |copy from |copy to |similarity index )/;

function parseRawSelectionDiff(raw: string): RawSelectionDiff {
  const lines = raw.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  const header: string[] = [];
  const hunks: RawHunk[] = [];
  let cur: RawHunk | null = null;
  let fileSections = 0;

  for (const line of lines) {
    if (line.startsWith('diff --git ')) fileSections++;
    const m = HUNK_HEADER.exec(line.replace(/\r$/, ''));
    if (m) {
      cur = {
        oldStart: Number(m[1]),
        oldLines: m[2] === undefined ? 1 : Number(m[2]),
        newStart: Number(m[3]),
        newLines: m[4] === undefined ? 1 : Number(m[4]),
        lines: [],
      };
      hunks.push(cur);
      continue;
    }
    if (!cur) header.push(line);
    else cur.lines.push(line);
  }

  if (fileSections > 1) throw new GitError('一次只能对单个文件按行暂存');
  if (raw.includes('GIT binary patch') || lines.some((line) => /^Binary files .* differ$/.test(line))) {
    throw new GitError('二进制文件暂不支持按行暂存');
  }
  if (header.some((line) => UNSUPPORTED_HEADER.test(line))) {
    throw new GitError('新增、删除、重命名或权限变更的文件暂不支持按行暂存，请使用整文件暂存');
  }
  if (header.some((line) => /^index .* (120000|160000)$/.test(line))) {
    throw new GitError('符号链接或子模块暂不支持按行暂存，请使用整文件暂存');
  }
  return { header, hunks };
}

interface RawEntry {
  marker: ' ' | '+' | '-';
  content: string;
  metas: string[];
  index: number;
}

function entriesOf(hunk: RawHunk): RawEntry[] {
  const entries: RawEntry[] = [];
  for (let i = 0; i < hunk.lines.length; i++) {
    const line = hunk.lines[i];
    const marker = line.charAt(0);
    if (marker === '\\') {
      if (entries.length === 0) throw new GitError('无法解析差异内容');
      entries[entries.length - 1].metas.push(line);
      continue;
    }
    if (marker !== ' ' && marker !== '+' && marker !== '-') {
      throw new GitError('无法解析差异内容');
    }
    entries.push({ marker, content: line.slice(1), metas: [], index: i });
  }
  return entries;
}

/**
 * For staging (reverse=false) the pre-image must equal the current index:
 * every original old-side line is kept (unselected deletions become context),
 * unselected additions disappear. For unstaging (reverse=true) the post-image
 * must equal the current index: every original new-side line is kept
 * (unselected additions become context), unselected deletions disappear.
 */
function transformHunk(
  hunk: RawHunk,
  selection: HunkSelection,
  reverse: boolean
): { lines: string[]; oldCount: number; newCount: number } {
  const entries = entriesOf(hunk);
  const selectedLines =
    selection.lines === undefined ? null : new Set<number>(selection.lines);
  if (selectedLines) {
    for (const index of selectedLines) {
      const line = hunk.lines[index];
      if (line === undefined || (line.charAt(0) !== '+' && line.charAt(0) !== '-')) {
        throw new GitError('只能选择新增或删除的差异行');
      }
    }
  }

  const out: string[] = [];
  let oldCount = 0;
  let newCount = 0;
  let changed = 0;
  for (const entry of entries) {
    const selected = selectedLines === null || selectedLines.has(entry.index);
    if (entry.marker === ' ') {
      out.push(` ${entry.content}`);
      out.push(...entry.metas);
      oldCount++;
      newCount++;
    } else if (entry.marker === '-') {
      if (reverse) {
        if (selected) {
          out.push(`-${entry.content}`);
          out.push(...entry.metas);
          oldCount++;
          changed++;
        }
      } else if (selected) {
        out.push(`-${entry.content}`);
        out.push(...entry.metas);
        oldCount++;
        changed++;
      } else {
        out.push(` ${entry.content}`);
        out.push(...entry.metas);
        oldCount++;
        newCount++;
      }
    } else if (reverse) {
      if (selected) {
        out.push(`+${entry.content}`);
        out.push(...entry.metas);
        newCount++;
        changed++;
      } else {
        out.push(` ${entry.content}`);
        out.push(...entry.metas);
        oldCount++;
        newCount++;
      }
    } else if (selected) {
      out.push(`+${entry.content}`);
      out.push(...entry.metas);
      newCount++;
      changed++;
    }
  }
  if (changed === 0) throw new GitError('请选择要暂存的新增或删除行');
  if (!reverse && oldCount !== hunk.oldLines) {
    throw new GitError('差异格式不受支持，请刷新后重试');
  }
  if (reverse && newCount !== hunk.newLines) {
    throw new GitError('差异格式不受支持，请刷新后重试');
  }
  return { lines: out, oldCount, newCount };
}

export function buildHunkPatch(
  raw: string,
  selections: HunkSelection[],
  reverse: boolean
): string {
  if (!Array.isArray(selections) || selections.length === 0) {
    throw new GitError('请选择要暂存的差异块');
  }
  const parsed = parseRawSelectionDiff(raw);
  if (parsed.hunks.length === 0) throw new GitError('当前没有可暂存的文本差异');

  const chosen = new Map<number, HunkSelection>();
  for (const selection of selections) {
    if (
      typeof selection.hunk !== 'number' ||
      !Number.isInteger(selection.hunk) ||
      selection.hunk < 0 ||
      selection.hunk >= parsed.hunks.length
    ) {
      throw new GitError('差异块索引无效');
    }
    if (chosen.has(selection.hunk)) throw new GitError('重复选择了同一个差异块');
    if (selection.lines !== undefined) {
      if (!Array.isArray(selection.lines) || selection.lines.length === 0) {
        throw new GitError('请选择要暂存的新增或删除行');
      }
      const seen = new Set<number>();
      for (const li of selection.lines) {
        if (!Number.isInteger(li) || li < 0 || li >= parsed.hunks[selection.hunk].lines.length) {
          throw new GitError('差异行索引无效');
        }
        if (seen.has(li)) throw new GitError('重复选择了同一行');
        seen.add(li);
      }
    }
    chosen.set(selection.hunk, selection);
  }

  const header = parsed.header.filter((line) => !line.startsWith('index '));
  const outHunks: string[] = [];
  for (const hunkIndex of [...chosen.keys()].sort((a, b) => a - b)) {
    const selection = chosen.get(hunkIndex);
    if (!selection) continue;
    const hunk = parsed.hunks[hunkIndex];
    const transformed = transformHunk(hunk, selection, reverse);
    outHunks.push(
      `@@ -${hunk.oldStart},${transformed.oldCount} +${hunk.newStart},${transformed.newCount} @@`
    );
    outHunks.push(...transformed.lines);
  }
  if (outHunks.length === 0) throw new GitError('请选择要暂存的差异行');
  return [...header, ...outHunks].join('\n') + '\n';
}
