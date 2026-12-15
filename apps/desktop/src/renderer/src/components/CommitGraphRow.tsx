import type { GraphRow } from '@gitdesk/git-core';
import { ROW_HEIGHT } from '../utils';

const LANE_WIDTH = 14;
const LANE_OFFSET = 10;
export const LANE_COLORS = [
  '#4c8dff',
  '#3fb950',
  '#d29922',
  '#a371f7',
  '#f778ba',
  '#39c5cf',
  '#ff7b72',
  '#8b949e',
];

function laneColor(lane: number): string {
  return LANE_COLORS[lane % LANE_COLORS.length];
}

/**
 * Local copy of the lane-width rule. The renderer must stay free of runtime
 * imports from git-core (that package is Node-only), so this is computed here
 * from the row data instead of importing the helper.
 */
function rowLaneCount(row: GraphRow): number {
  let max = row.lane;
  for (const link of row.links) {
    max = Math.max(max, link.from, link.to);
  }
  return max + 1;
}

/**
 * Draws one commit-graph row (the line segments inside this row's band and
 * the commit dot). Links of kind 'through'/'in'/'out' start at the top edge
 * (y=0), the dot (y=ROW_HEIGHT/2) or the bottom edge (y=ROW_HEIGHT), so
 * adjacent rows line up without any shared SVG state.
 */
export function CommitGraphRow({ row }: { row: GraphRow }): React.JSX.Element {
  const lanes = Math.max(1, rowLaneCount(row));
  const width = Math.max(32, LANE_OFFSET * 2 + (lanes - 1) * LANE_WIDTH);
  const x = (lane: number): number => LANE_OFFSET + lane * LANE_WIDTH;
  const mid = ROW_HEIGHT / 2;
  return (
    <svg
      className="graph"
      width={width}
      height={ROW_HEIGHT}
      viewBox={`0 0 ${width} ${ROW_HEIGHT}`}
      aria-hidden="true"
    >
      {row.links.map((link, i) => {
        const x0 = x(link.from);
        const x1 = x(link.to);
        let d: string;
        if (link.kind === 'through') {
          d = `M ${x0} 0 L ${x0} ${ROW_HEIGHT}`;
        } else if (link.kind === 'in') {
          d = `M ${x0} 0 C ${x0} ${mid * 0.65}, ${x1} ${mid * 0.35}, ${x1} ${mid}`;
        } else {
          d = `M ${x0} ${mid} C ${x0} ${mid + (ROW_HEIGHT - mid) * 0.35}, ${x1} ${
            mid + (ROW_HEIGHT - mid) * 0.65
          }, ${x1} ${ROW_HEIGHT}`;
        }
        return (
          <path
            key={i}
            d={d}
            fill="none"
            stroke={laneColor(link.from)}
            strokeWidth={1.8}
            strokeLinecap="round"
          />
        );
      })}
      <circle
        cx={x(row.lane)}
        cy={mid}
        r={4.5}
        fill={laneColor(row.lane)}
        stroke="var(--bg-panel)"
        strokeWidth={1.5}
      />
    </svg>
  );
}
