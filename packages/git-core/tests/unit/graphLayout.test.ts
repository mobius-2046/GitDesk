import { describe, expect, it } from 'vitest';
import { layoutNext, rowLaneCount } from '../../src/graphLayout';

describe('layoutNext', () => {
  it('lays out a linear history in lane 0', () => {
    const a = layoutNext([], { hash: 'A', parents: ['B'] });
    expect(a.row).toEqual({
      lane: 0,
      links: [
        { from: 0, to: 0, kind: 'in' },
        { from: 0, to: 0, kind: 'out' },
      ],
    });
    expect(a.lanes).toEqual(['B']);

    const b = layoutNext(a.lanes, { hash: 'B', parents: [] });
    expect(b.row).toEqual({ lane: 0, links: [{ from: 0, to: 0, kind: 'in' }] });
    expect(b.lanes).toEqual([]);
  });

  it('assigns a merge second parent to another lane and converges later', () => {
    // M merges A and B; A and B both have parent R.
    const m = layoutNext([], { hash: 'M', parents: ['A', 'B'] });
    expect(m.row.lane).toBe(0);
    expect(m.lanes).toEqual(['A', 'B']);
    expect(m.row.links).toContainEqual({ from: 0, to: 1, kind: 'out' });

    const a = layoutNext(m.lanes, { hash: 'A', parents: ['R'] });
    expect(a.row.lane).toBe(0);
    expect(a.lanes).toEqual(['R', 'B']);
    expect(a.row.links).toContainEqual({ from: 1, to: 1, kind: 'through' });

    const b = layoutNext(a.lanes, { hash: 'B', parents: ['R'] });
    expect(b.row.lane).toBe(1);
    expect(b.lanes).toEqual(['R', 'R']);
    expect(b.row.links).toContainEqual({ from: 0, to: 0, kind: 'through' });
    expect(b.row.links).toContainEqual({ from: 1, to: 1, kind: 'in' });

    const r = layoutNext(b.lanes, { hash: 'R', parents: [] });
    expect(r.row.lane).toBe(0);
    expect(r.row.links).toEqual([
      { from: 0, to: 0, kind: 'in' },
      { from: 1, to: 0, kind: 'in' },
    ]);
    expect(r.lanes).toEqual([]);
  });

  it('starts an unrelated branch tip in a new lane and keeps others passing through', () => {
    const step = layoutNext(['A'], { hash: 'T', parents: [] });
    expect(step.row.lane).toBe(1);
    expect(step.row.links).toContainEqual({ from: 0, to: 0, kind: 'through' });
    expect(step.row.links).toContainEqual({ from: 1, to: 1, kind: 'in' });
    expect(step.lanes).toEqual(['A']);
  });

  it('opens fresh lanes for extra octopus parents when none are free', () => {
    const lanes = ['M', 'P1', 'P2'];
    const step = layoutNext(lanes, { hash: 'M', parents: ['A', 'B', 'C'] });
    expect(step.row.lane).toBe(0);
    // P1 and P2 are still expected commits of other lanes, so they are not free;
    // the second and third parents open new lanes 3 and 4.
    expect(step.lanes).toEqual(['A', 'P1', 'P2', 'B', 'C']);
    expect(step.row.links.filter((l) => l.kind === 'out')).toEqual([
      { from: 0, to: 0, kind: 'out' },
      { from: 0, to: 3, kind: 'out' },
      { from: 0, to: 4, kind: 'out' },
    ]);
    expect(step.row.links.filter((l) => l.kind === 'through')).toEqual([
      { from: 1, to: 1, kind: 'through' },
      { from: 2, to: 2, kind: 'through' },
    ]);
  });

  it('trims trailing empty lanes', () => {
    const step = layoutNext(['A'], { hash: 'A', parents: [] });
    expect(step.lanes).toEqual([]);
  });
});

describe('rowLaneCount', () => {
  it('accounts for the dot and every link endpoint', () => {
    expect(rowLaneCount({ lane: 0, links: [] })).toBe(1);
    expect(
      rowLaneCount({
        lane: 0,
        links: [{ from: 0, to: 3, kind: 'out' }],
      })
    ).toBe(4);
    expect(
      rowLaneCount({
        lane: 2,
        links: [{ from: 0, to: 0, kind: 'through' }],
      })
    ).toBe(3);
  });
});
