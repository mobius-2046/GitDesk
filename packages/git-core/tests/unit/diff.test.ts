import { describe, expect, it } from 'vitest';
import { clampHunks, parseUnifiedDiff } from '../../src/parsers/diff';

const SAMPLE = [
  'diff --git a/a.txt b/a.txt',
  'index 1111111..2222222 100644',
  '--- a/a.txt',
  '+++ b/a.txt',
  '@@ -1,3 +1,4 @@',
  ' one',
  '-two',
  '+TWO',
  '+extra',
  ' three',
  '@@ -10,2 +11,2 @@ function tail()',
  '-old',
  '+new',
  ' tail',
  '',
].join('\n');

describe('parseUnifiedDiff', () => {
  it('parses hunks and tracks old/new line numbers', () => {
    const parsed = parseUnifiedDiff(SAMPLE);
    expect(parsed.binary).toBe(false);
    expect(parsed.hunks).toHaveLength(2);
    const first = parsed.hunks[0];
    expect(first).toMatchObject({
      header: '@@ -1,3 +1,4 @@',
      oldStart: 1,
      oldLines: 3,
      newStart: 1,
      newLines: 4,
    });
    expect(first.lines).toEqual([
      { type: 'context', text: 'one', oldLine: 1, newLine: 1 },
      { type: 'del', text: 'two', oldLine: 2 },
      { type: 'add', text: 'TWO', newLine: 2 },
      { type: 'add', text: 'extra', newLine: 3 },
      { type: 'context', text: 'three', oldLine: 3, newLine: 4 },
    ]);
    const second = parsed.hunks[1];
    expect(second.lines.map((l) => l.type)).toEqual(['del', 'add', 'context']);
    expect(second.lines[2]).toMatchObject({ oldLine: 11, newLine: 12 });
  });

  it('recognizes binary diffs without hunks', () => {
    const parsed = parseUnifiedDiff(
      'diff --git a/img.png b/img.png\nBinary files a/img.png and b/img.png differ\n'
    );
    expect(parsed.binary).toBe(true);
    expect(parsed.hunks).toEqual([]);
  });

  it('captures rename metadata', () => {
    const parsed = parseUnifiedDiff(
      'diff --git a/old.txt b/new.txt\nrename from old.txt\nrename to new.txt\n'
    );
    expect(parsed.oldPath).toBe('old.txt');
    expect(parsed.newPath).toBe('new.txt');
  });

  it('keeps no-newline markers and unknown lines as meta', () => {
    const parsed = parseUnifiedDiff(
      '@@ -1 +1 @@\n-old\n+new\n\\ No newline at end of file\n'
    );
    expect(parsed.hunks[0].lines[2]).toEqual({
      type: 'meta',
      text: '\\ No newline at end of file',
    });
  });

  it('drops file headers outside hunks and skips blank lines', () => {
    const parsed = parseUnifiedDiff(
      'diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1,1 +1,1 @@\n-a\n+b\n\n'
    );
    expect(parsed.hunks[0].lines).toHaveLength(2);
  });
});

describe('clampHunks', () => {
  it('cuts lines and reports truncation', () => {
    const parsed = parseUnifiedDiff(SAMPLE);
    const clamped = clampHunks(parsed.hunks, 3);
    expect(clamped.truncated).toBe(true);
    expect(clamped.hunks).toHaveLength(1);
    expect(clamped.hunks[0].lines).toHaveLength(3);
  });

  it('leaves small diffs untouched', () => {
    const parsed = parseUnifiedDiff(SAMPLE);
    const clamped = clampHunks(parsed.hunks, 100);
    expect(clamped.truncated).toBe(false);
    expect(clamped.hunks).toEqual(parsed.hunks);
  });
});
