/**
 * Commit-graph lane layout.
 *
 * Runs in the worker process (never on the UI thread) and produces a
 * row-local description that virtualized list rows can draw independently:
 * each row is one horizontal band [0, 1] and links connect the top edge,
 * the commit dot at y=0.5, and the bottom edge.
 *
 * State is just `lanes`: for every lane column, the hash of the commit that is
 * expected to appear next in that lane. Walking commits newest -> oldest:
 *  - every lane whose expected hash equals this commit converges into the dot;
 *  - the first parent continues in the dot's lane;
 *  - additional parents (merge edges) open/reuse other lanes;
 *  - unrelated lanes pass straight through.
 * Lanes after the last row are carried into the next page by the engine, so
 * paginated commits keep continuous merge lines.
 */
import type { GraphCommit, GraphLink, GraphRow } from './types';
import type { RawCommit } from './parsers/log';

export interface LayoutStep {
  row: GraphRow;
  lanes: (string | null)[];
}

/** Advances the lane state by one commit. Pure function. */
export function layoutNext(
  lanes: (string | null)[],
  commit: { hash: string; parents: string[] }
): LayoutStep {
  const before = lanes.slice();
  const after = lanes.slice();

  // Lanes whose expected commit is this commit (children above converging in).
  const incoming: number[] = [];
  for (let i = 0; i < before.length; i++) {
    if (before[i] === commit.hash) incoming.push(i);
  }

  let dotLane: number;
  if (incoming.length > 0) {
    dotLane = incoming[0];
  } else {
    // A branch tip with no visible child starts a new lane; reuse a free slot.
    dotLane = after.indexOf(null);
    if (dotLane < 0) {
      dotLane = after.length;
      after.push(null);
    }
  }

  // Consume the expectations that this commit satisfies.
  for (const i of incoming) after[i] = null;

  // Place parents into lanes. The first parent stays in the dot's lane.
  const usedLanes: number[] = [];
  commit.parents.forEach((parent, idx) => {
    let lane: number;
    if (idx === 0) {
      lane = dotLane;
    } else {
      lane = after.findIndex((v, i) => v === null && i !== dotLane);
      if (lane < 0) {
        lane = after.length;
        after.push(null);
      }
    }
    after[lane] = parent;
    usedLanes.push(lane);
  });

  const links: GraphLink[] = [];
  // Incoming edges: top edge at each child lane -> dot.
  for (const i of incoming) links.push({ from: i, to: dotLane, kind: 'in' });
  // A branch tip gets a short stub from the top edge into its dot.
  if (incoming.length === 0) links.push({ from: dotLane, to: dotLane, kind: 'in' });
  // Outgoing edges: dot -> parent lanes at the bottom edge.
  for (const lane of usedLanes) links.push({ from: dotLane, to: lane, kind: 'out' });

  // Lanes unrelated to this commit pass straight through.
  const width = Math.max(before.length, after.length);
  for (let i = 0; i < width; i++) {
    if (i === dotLane) continue;
    const b = before[i] ?? null;
    const a = after[i] ?? null;
    if (b !== null && a === b) links.push({ from: i, to: i, kind: 'through' });
  }

  while (after.length > 0 && after[after.length - 1] === null) after.pop();
  return { row: { lane: dotLane, links }, lanes: after };
}

/**
 * Lays out a batch of parsed commits, optionally continuing from a previous
 * batch's lane state. Returns commits with their rows and the next lane state.
 */
export function buildGraphCommits(
  raw: RawCommit[],
  lanes: (string | null)[]
): { commits: GraphCommit[]; lanes: (string | null)[] } {
  const commits: GraphCommit[] = [];
  let current = lanes;
  for (const commit of raw) {
    const step = layoutNext(current, { hash: commit.hash, parents: commit.parents });
    commits.push({ ...commit, row: step.row });
    current = step.lanes;
  }
  return { commits, lanes: current };
}

/** Highest lane index referenced by a row (used for sizing the graph column). */
export function rowLaneCount(row: GraphRow): number {
  let max = row.lane;
  for (const link of row.links) {
    if (link.from > max) max = link.from;
    if (link.to > max) max = link.to;
  }
  return max + 1;
}
