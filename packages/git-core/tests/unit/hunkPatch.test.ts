import { describe, expect, it } from 'vitest';
import { buildHunkPatch } from '../../src/parsers/hunkPatch';

const RAW = [
  'diff --git a/a.txt b/a.txt',
  'index 1111111..2222222 100644',
  '--- a/a.txt',
  '+++ b/a.txt',
  '@@ -1,5 +1,5 @@',
  ' one',
  '-two',
  '+TWO',
  ' three',
  '-four',
  '+FOUR',
  ' five',
  '',
].join('\n');

describe('buildHunkPatch', () => {
  it('keeps original old-side lines and omits unselected additions when staging', () => {
    const patch = buildHunkPatch(RAW, [{ hunk: 0, lines: [2] }], false);
    expect(patch).not.toContain('index 1111111');
    expect(patch).toContain('@@ -1,5 +1,6 @@');
    expect(patch).toContain(' two');
    expect(patch).toContain('+TWO');
    expect(patch).toContain(' four');
    expect(patch).not.toContain('+FOUR');
  });

  it('keeps original new-side lines and omits unselected deletions when unstaging', () => {
    const patch = buildHunkPatch(RAW, [{ hunk: 0, lines: [2] }], true);
    expect(patch).toContain('@@ -1,4 +1,5 @@');
    expect(patch).toContain('+TWO');
    expect(patch).not.toContain('-two');
    expect(patch).toContain(' FOUR');
    expect(patch).not.toContain('-four');
  });

  it('rejects context lines, duplicate selections and unsupported diffs', () => {
    expect(() => buildHunkPatch(RAW, [{ hunk: 0, lines: [0] }], false)).toThrow(
      /只能选择新增或删除的差异行/
    );
    expect(() =>
      buildHunkPatch(RAW, [{ hunk: 0, lines: [2] }, { hunk: 0 }], false)
    ).toThrow(/重复选择了同一个差异块/);
    expect(() =>
      buildHunkPatch(
        'diff --git a/a.txt b/a.txt\nnew file mode 100644\n--- /dev/null\n+++ b/a.txt\n@@ -0,0 +1,1 @@\n+one\n',
        [{ hunk: 0 }],
        false
      )
    ).toThrow(/新增、删除、重命名或权限变更/);
    expect(() =>
      buildHunkPatch('diff --git a/img.png b/img.png\nBinary files a/img.png and b/img.png differ\n', [{ hunk: 0 }], false)
    ).toThrow(/二进制文件/);
  });
});
