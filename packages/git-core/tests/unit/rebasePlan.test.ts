import { describe, expect, it } from 'vitest';
import { parseRebasePlanLog } from '../../src/parsers/rebasePlan';

describe('parseRebasePlanLog', () => {
  it('parses hashes, authors, dates, subjects and messages', () => {
    const hashA = 'a'.repeat(40);
    const hashB = 'b'.repeat(40);
    const raw =
      `${hashA}\x1fAlice\x1f2026-01-02T03:04:05+08:00\x1ffirst subject\x1ffirst subject\n\nbody line 1\nbody line 2\n\x1e` +
      `\n${hashB}\x1fBob\x1f2026-02-03T04:05:06Z\x1fsecond subject\x1fsecond subject\n\x1e`;
    const commits = parseRebasePlanLog(raw);
    expect(commits).toHaveLength(2);
    expect(commits[0]).toEqual({
      hash: hashA,
      author: 'Alice',
      date: '2026-01-02T03:04:05+08:00',
      subject: 'first subject',
      message: 'first subject\n\nbody line 1\nbody line 2',
    });
    expect(commits[1]).toEqual({
      hash: hashB,
      author: 'Bob',
      date: '2026-02-03T04:05:06Z',
      subject: 'second subject',
      message: 'second subject',
    });
  });

  it('drops malformed records and empty trailing input', () => {
    const hash = 'c'.repeat(40);
    expect(parseRebasePlanLog('')).toEqual([]);
    expect(
      parseRebasePlanLog(
        `\nnot a record\x1e\n${hash}\x1fOnlyFour\x1f2026-01-01T00:00:00Z\x1fsubject\x1e\n`
      )
    ).toEqual([]);
  });
});
