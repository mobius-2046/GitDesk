import { describe, expect, it } from 'vitest';
import { parseStatusV2 } from '../../src/parsers/statusV2';

interface RawToken {
  type: 'record' | 'raw';
  value: string;
}

function makeTokens(input: RawToken[]): string {
  return input.map((t) => (t.type === 'record' ? t.value : t.value)).join('\0') + '\0';
}

function make(input: string[]): string {
  return makeTokens(input.map((value) => ({ type: 'record', value })));
}

describe('parseStatusV2', () => {
  it('parses branch headers, upstream drift and tracked changes', () => {
    const report = parseStatusV2(
      make([
        '# branch.oid 4ed39eb721723fa2fe60ac105b3fb31229f3beb8',
        '# branch.head main',
        '# branch.upstream origin/main',
        '# branch.ab +1 -2',
        '1 .M N... 100644 100644 100644 1111111111111111111111111111111111111111 1111111111111111111111111111111111111111 name with space.txt',
        '1 MM N... 100644 100644 100644 1111111111111111111111111111111111111111 1111111111111111111111111111111111111111 changed.txt',
      ])
    );
    expect(report.head).toEqual({
      branch: 'main',
      oid: '4ed39eb721723fa2fe60ac105b3fb31229f3beb8',
      detached: false,
    });
    expect(report.upstream).toEqual({ name: 'origin/main', ahead: 1, behind: 2 });
    expect(report.files).toHaveLength(2);
    expect(report.files[0]).toMatchObject({
      path: 'name with space.txt',
      index: '.',
      worktree: 'M',
      staged: false,
      unstaged: true,
      untracked: false,
      conflicted: false,
    });
    expect(report.files[1]).toMatchObject({
      path: 'changed.txt',
      index: 'M',
      worktree: 'M',
      staged: true,
      unstaged: true,
    });
  });

  it('parses rename records: original path follows the record token', () => {
    const report = parseStatusV2(
      make([
        '# branch.oid abc',
        '# branch.head main',
        '2 RM N... 100644 100644 100644 1111111111111111111111111111111111111111 1111111111111111111111111111111111111111 R100 new name.txt',
        'old name.txt',
      ])
    );
    expect(report.files).toHaveLength(1);
    expect(report.files[0]).toMatchObject({
      path: 'new name.txt',
      origPath: 'old name.txt',
      index: 'R',
      worktree: 'M',
      staged: true,
      unstaged: true,
    });
  });

  it('parses untracked and conflicted entries', () => {
    const report = parseStatusV2(
      make([
        '# branch.oid abc',
        '# branch.head main',
        '? fresh.txt',
        'u UU N... 100644 100644 100644 100644 1111 2222 3333 both.txt',
      ])
    );
    expect(report.files[0]).toMatchObject({
      path: 'fresh.txt',
      index: '?',
      worktree: '?',
      untracked: true,
      staged: false,
      unstaged: true,
      conflicted: false,
    });
    expect(report.files[1]).toMatchObject({
      path: 'both.txt',
      index: 'U',
      worktree: 'U',
      conflicted: true,
      staged: false,
      unstaged: true,
    });
  });

  it('reports detached HEAD and unborn branches', () => {
    const detached = parseStatusV2(
      make(['# branch.oid abc', '# branch.head (detached)'])
    );
    expect(detached.head).toEqual({ branch: null, oid: 'abc', detached: true });

    const unborn = parseStatusV2(
      make(['# branch.oid (initial)', '# branch.head main', '? a.txt'])
    );
    expect(unborn.head).toEqual({ branch: 'main', oid: null, detached: false });
    expect(unborn.files).toHaveLength(1);
  });

  it('carries the in-progress operation through', () => {
    const report = parseStatusV2(
      make(['# branch.oid abc', '# branch.head main']),
      'rebase'
    );
    expect(report.operationInProgress).toBe('rebase');
  });
});
