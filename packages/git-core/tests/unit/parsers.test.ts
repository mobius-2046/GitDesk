import { describe, expect, it } from 'vitest';
import { parseBranches } from '../../src/parsers/branches';
import { parseCommitFiles } from '../../src/parsers/commitFiles';

describe('parseBranches', () => {
  it('parses branch rows, marks the current branch and sorts it first', () => {
    const out = [
      'feature\trefs/heads/feature\taaa\torigin/feature\t',
      'main\trefs/heads/main\tbbb\torigin/main\t*',
      'zeta\trefs/heads/zeta\tccc\t\t',
    ].join('\n');
    const branches = parseBranches(out, 'main');
    expect(branches.map((b) => b.name)).toEqual(['main', 'feature', 'zeta']);
    expect(branches[0]).toMatchObject({
      name: 'main',
      fullName: 'refs/heads/main',
      oid: 'bbb',
      current: true,
      upstream: 'origin/main',
    });
    expect(branches[1]).toMatchObject({ current: false, upstream: 'origin/feature' });
    expect(branches[2].upstream).toBeUndefined();
    expect(branches[2]).not.toHaveProperty('upstream');
  });

  it('marks current by name when the HEAD column is empty', () => {
    const branches = parseBranches(
      'dev\trefs/heads/dev\t111\t\t\nmain\trefs/heads/main\t222\t\t\n',
      'dev'
    );
    expect(branches.find((b) => b.name === 'dev')?.current).toBe(true);
  });

  it('returns an empty list for empty output', () => {
    expect(parseBranches('', 'main')).toEqual([]);
  });
});

describe('parseCommitFiles', () => {
  it('parses added/modified entries and renames with two paths', () => {
    const raw =
      'A\0feat.txt\0R100\0old.txt\0new.txt\0M\0dir/c.txt\0' + 'D\0gone.txt\0';
    expect(parseCommitFiles(raw)).toEqual([
      { status: 'A', path: 'feat.txt' },
      { status: 'R', path: 'new.txt', oldPath: 'old.txt' },
      { status: 'M', path: 'dir/c.txt' },
      { status: 'D', path: 'gone.txt' },
    ]);
  });

  it('skips the leading newline of the format output', () => {
    expect(parseCommitFiles('\nA\0a.txt\0')).toEqual([{ status: 'A', path: 'a.txt' }]);
  });
});
