import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import type { DiffLine, DiffResult, HunkSelection } from '@gitdesk/git-core';

interface FlatRow {
  key: string;
  kind: 'hunk' | 'line';
  text: string;
  type?: DiffLine['type'];
  oldLine?: number;
  newLine?: number;
  hunkIndex: number;
  lineIndex?: number;
  selectable?: boolean;
}

const DIFF_ROW_HEIGHT = 20;
const SIGN: Record<string, string> = { add: '+', del: '-', context: ' ', meta: ' ' };

/**
 * Virtualized unified-diff viewer. Hunk headers and diff lines are flattened
 * into one row array; only visible rows are rendered, so the full 5000-line
 * cap never produces 5000 DOM nodes. Binary files and truncation are surfaced
 * as explicit notices instead of silently missing content.
 */
interface DiffViewProps {
  diff: DiffResult;
  selectable?: boolean;
  busy?: boolean;
  actionLabel?: string;
  onApply?: (selections: HunkSelection[]) => void;
}

function changedLines(diff: DiffResult, hunkIndex: number): number[] {
  const hunk = diff.hunks[hunkIndex];
  if (!hunk) return [];
  const out: number[] = [];
  hunk.lines.forEach((line, li) => {
    if (line.type === 'add' || line.type === 'del') out.push(li);
  });
  return out;
}

export function DiffView({
  diff,
  selectable = false,
  busy = false,
  actionLabel = '暂存所选行',
  onApply,
}: DiffViewProps): React.JSX.Element {
  const canSelect = selectable && !!onApply && !diff.binary && !diff.tooLarge && !!diff.fingerprint;
  const [selected, setSelected] = useState<Map<number, Set<number>>>(() => new Map());

  useEffect(() => {
    setSelected(new Map());
  }, [diff.fingerprint]);

  const rows = useMemo(() => {
    const out: FlatRow[] = [];
    diff.hunks.forEach((hunk, hi) => {
      out.push({ key: `h${hi}`, kind: 'hunk', text: hunk.header, hunkIndex: hi });
      hunk.lines.forEach((line, li) => {
        out.push({
          key: `h${hi}l${li}`,
          kind: 'line',
          text: line.text,
          type: line.type,
          oldLine: line.oldLine,
          newLine: line.newLine,
          hunkIndex: hi,
          lineIndex: li,
          selectable: line.type === 'add' || line.type === 'del',
        });
      });
    });
    return out;
  }, [diff]);

  const selectedCount = useMemo(() => {
    let total = 0;
    for (const lines of selected.values()) total += lines.size;
    return total;
  }, [selected]);

  const toggleHunk = useCallback(
    (hunkIndex: number): void => {
      if (!canSelect) return;
      const changed = changedLines(diff, hunkIndex);
      setSelected((prev) => {
        const next = new Map(prev);
        const current = prev.get(hunkIndex);
        const allSelected = changed.length > 0 && changed.every((li) => current?.has(li));
        if (allSelected) next.delete(hunkIndex);
        else next.set(hunkIndex, new Set(changed));
        return next;
      });
    },
    [canSelect, diff]
  );

  const toggleLine = useCallback(
    (hunkIndex: number, lineIndex: number): void => {
      if (!canSelect) return;
      setSelected((prev) => {
        const current = new Set(prev.get(hunkIndex) ?? []);
        if (current.has(lineIndex)) current.delete(lineIndex);
        else current.add(lineIndex);
        const next = new Map(prev);
        if (current.size === 0) next.delete(hunkIndex);
        else next.set(hunkIndex, current);
        return next;
      });
    },
    [canSelect]
  );

  const apply = (): void => {
    if (!onApply || selected.size === 0) return;
    const selections: HunkSelection[] = [];
    for (const [hunkIndex, lines] of [...selected.entries()].sort((a, b) => a[0] - b[0])) {
      selections.push({
        hunk: hunkIndex,
        lines: [...lines].sort((a, b) => a - b),
      });
    }
    onApply(selections);
  };

  const parentRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => DIFF_ROW_HEIGHT,
    overscan: 20,
  });

  return (
    <div className="diff-view">
      {canSelect && (
        <div className="diff-selection-bar">
          <span>
            {selectedCount > 0
              ? `已选 ${selectedCount} 行`
              : '勾选要暂存或取消暂存的行 / 整个差异块'}
          </span>
          <button className="btn small" disabled={busy || selectedCount === 0} onClick={apply}>
            {actionLabel}
          </button>
        </div>
      )}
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
              const changed = changedLines(diff, r.hunkIndex);
              const current = selected.get(r.hunkIndex);
              const allSelected =
                changed.length > 0 && changed.every((li) => current?.has(li));
              const someSelected = !!current && current.size > 0 && !allSelected;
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
                  {canSelect &&
                    (r.kind === 'hunk' ? (
                      <input
                        type="checkbox"
                        className="diff-check"
                        aria-label={`选择 hunk ${r.hunkIndex + 1}`}
                        checked={allSelected}
                        ref={(el) => {
                          if (el) el.indeterminate = someSelected;
                        }}
                        onChange={() => toggleHunk(r.hunkIndex)}
                      />
                    ) : r.selectable ? (
                      <input
                        type="checkbox"
                        className="diff-check"
                        aria-label={`选择 hunk ${r.hunkIndex + 1} 行 ${(r.lineIndex ?? 0) + 1}`}
                        checked={!!current?.has(r.lineIndex ?? -1)}
                        onChange={() => toggleLine(r.hunkIndex, r.lineIndex ?? 0)}
                      />
                    ) : (
                      <span className="diff-check-spacer" />
                    ))}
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
