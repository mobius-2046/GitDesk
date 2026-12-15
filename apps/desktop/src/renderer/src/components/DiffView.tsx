import { useMemo, useRef } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import type { DiffLine, DiffResult } from '@gitdesk/git-core';

interface FlatRow {
  key: string;
  kind: 'hunk' | 'line';
  text: string;
  type?: DiffLine['type'];
  oldLine?: number;
  newLine?: number;
}

const DIFF_ROW_HEIGHT = 20;
const SIGN: Record<string, string> = { add: '+', del: '-', context: ' ', meta: ' ' };

/**
 * Virtualized unified-diff viewer. Hunk headers and diff lines are flattened
 * into one row array; only visible rows are rendered, so the full 5000-line
 * cap never produces 5000 DOM nodes. Binary files and truncation are surfaced
 * as explicit notices instead of silently missing content.
 */
export function DiffView({ diff }: { diff: DiffResult }): React.JSX.Element {
  const rows = useMemo(() => {
    const out: FlatRow[] = [];
    diff.hunks.forEach((hunk, hi) => {
      out.push({ key: `h${hi}`, kind: 'hunk', text: hunk.header });
      hunk.lines.forEach((line, li) => {
        out.push({
          key: `h${hi}l${li}`,
          kind: 'line',
          text: line.text,
          type: line.type,
          oldLine: line.oldLine,
          newLine: line.newLine,
        });
      });
    });
    return out;
  }, [diff]);

  const parentRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => DIFF_ROW_HEIGHT,
    overscan: 20,
  });

  return (
    <div className="diff-view">
      {diff.oldPath && <div className="diff-notice">重命名自 {diff.oldPath}</div>}
      {diff.binary && <div className="diff-notice">二进制文件，不显示文本差异。</div>}
      {diff.tooLarge && (
        <div className="diff-notice warning">
          差异内容过大，仅显示前 5000 行（或前 1.5MB）。
        </div>
      )}
      {!diff.binary && diff.hunks.length === 0 && (
        <div className="empty-state small">没有可显示的文本差异。</div>
      )}
      {!diff.binary && diff.hunks.length > 0 && (
        <div ref={parentRef} className="diff-scroll">
          <div className="diff-inner" style={{ height: virtualizer.getTotalSize() }}>
            {virtualizer.getVirtualItems().map((vi) => {
              const r = rows[vi.index];
              const cls =
                r.kind === 'hunk'
                  ? 'diff-row diff-hunk'
                  : `diff-row diff-${r.type ?? 'context'}`;
              return (
                <div
                  key={r.key}
                  className={cls}
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    height: DIFF_ROW_HEIGHT,
                    transform: `translateY(${vi.start}px)`,
                  }}
                >
                  <span className="diff-num">{r.oldLine ?? ''}</span>
                  <span className="diff-num">{r.newLine ?? ''}</span>
                  <span className="diff-sign">
                    {r.kind === 'hunk' ? '' : (SIGN[r.type ?? 'context'] ?? ' ')}
                  </span>
                  <span className="diff-text">{r.kind === 'hunk' ? r.text : r.text || ' '}</span>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
