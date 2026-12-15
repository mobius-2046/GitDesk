import { describe, expect, it } from 'vitest';
import {
  LOG_RECORD,
  LOG_UNIT,
  parseLogOutput,
  parseRefs,
} from '../../src/parsers/log';

function record(fields: string[]): string {
  return fields.join(LOG_UNIT) + LOG_RECORD;
}

describe('parseRefs', () => {
  it('expands HEAD -> branch into a head marker and a branch label', () => {
    expect(
      parseRefs('HEAD -> refs/heads/main, refs/remotes/origin/main, tag: refs/tags/v1')
    ).toEqual([
      { kind: 'head', name: 'HEAD' },
      { kind: 'branch', name: 'main' },
      { kind: 'remote', name: 'origin/main' },
      { kind: 'tag', name: 'v1' },
    ]);
  });

  it('handles short decorations and deduplicates', () => {
    expect(parseRefs('origin/main, feature/x, HEAD, HEAD')).toEqual([
      { kind: 'remote', name: 'origin/main' },
      { kind: 'branch', name: 'feature/x' },
      { kind: 'head', name: 'HEAD' },
    ]);
    expect(parseRefs('')).toEqual([]);
  });
});

describe('parseLogOutput', () => {
  it('parses multiple records, parents and subjects with separators', () => {
    const raw =
      record([
        'hash1',
        '',
        'Alice',
        'a@example.com',
        '1700000000',
        'HEAD -> refs/heads/main, tag: refs/tags/v1',
        'first commit',
      ]) +
      '\n' +
      record([
        'hash2',
        'hash1 hash3',
        'Bob',
        'b@example.com',
        '1700000100',
        'refs/heads/feature, refs/remotes/origin/main',
        'second, with comma | and pipe',
      ]);
    const commits = parseLogOutput(raw);
    expect(commits).toHaveLength(2);
    expect(commits[0]).toMatchObject({
      hash: 'hash1',
      parents: [],
      author: 'Alice',
      email: 'a@example.com',
      timestamp: 1700000000,
      subject: 'first commit',
    });
    expect(commits[0].refs).toEqual([
      { kind: 'head', name: 'HEAD' },
      { kind: 'branch', name: 'main' },
      { kind: 'tag', name: 'v1' },
    ]);
    expect(commits[1]).toMatchObject({
      hash: 'hash2',
      parents: ['hash1', 'hash3'],
      subject: 'second, with comma | and pipe',
    });
    expect(commits[1].refs).toEqual([
      { kind: 'branch', name: 'feature' },
      { kind: 'remote', name: 'origin/main' },
    ]);
  });

  it('skips malformed chunks', () => {
    expect(parseLogOutput('\n' + LOG_RECORD + 'garbage')).toEqual([]);
  });
});
