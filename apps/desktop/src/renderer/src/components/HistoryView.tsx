import { useEffect, useRef } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { loadMoreLog, selectCommit, useActiveTab } from '../stores/appStore';
import { formatRelativeTime, ROW_HEIGHT } from '../utils';
import { CommitGraphRow } from './CommitGraphRow';

/**
 * Virtualized commit history. Only the visible rows (plus overscan) exist in
 * the DOM, so a 5000-commit history still scrolls smoothly. Reaching within
 * 30 rows of the end requests the next page from the worker.
 */
export function HistoryView(): React.JSX.Element | null {
  const tab = useActiveTab();
  const commits = tab?.commits ?? [];
  const selected = tab?.selectedCommitHash ?? null;
  const loading = tab?.logLoading ?? false;
  const hasMore = tab?.logHasMore ?? false;
  const parentRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: commits.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 12,
  });
  const virtualItems = virtualizer.getVirtualItems();
  const lastIndex = virtualItems.length > 0 ? virtualItems[virtualItems.length - 1].index : -1;

  useEffect(() => {
    if (hasMore && !loading && commits.length > 0 && lastIndex >= commits.length - 30) {
      loadMoreLog();
    }
  }, [lastIndex, hasMore, loading, commits.length]);

  if (!tab) return null;

  if (commits.length === 0) {
    return (
      <div className="history">
        {loading ? (
          <div className="list-loading">正在读取提交历史…</div>
        ) : (
          <div className="empty-state">
            还没有提交。切换到“更改”页，暂存文件并创建第一个提交。
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="history">
      <div ref={parentRef} className="history-scroll">
        <div className="history-inner" style={{ height: virtualizer.getTotalSize() }}>
          {virtualItems.map((vi) => {
            const c = commits[vi.index];
            return (
              <div
                key={c.hash}
                className={`commit-row ${selected === c.hash ? 'selected' : ''}`}
                style={{
                  position: 'absolute',
                  top: 0,
                  left: 0,
                  right: 0,
                  height: ROW_HEIGHT,
                  transform: `translateY(${vi.start}px)`,
                }}
                onClick={() => void selectCommit(c.hash)}
                title={`${c.hash}\n${c.author} <${c.email}>`}
              >
                <CommitGraphRow row={c.row} />
                <span className="commit-subject">{c.subject}</span>
                <span className="commit-refs">
                  {c.refs.slice(0, 4).map((r, i) => (
                    <span key={`${r.kind}-${r.name}-${i}`} className={`ref ref-${r.kind}`}>
                      {r.name}
                    </span>
                  ))}
                </span>
                <span className="commit-author">{c.author}</span>
                <span className="commit-time">{formatRelativeTime(c.timestamp)}</span>
              </div>
            );
          })}
        </div>
        {loading && <div className="list-loading">正在加载更多提交…</div>}
        {!hasMore && (
          <div className="list-end">已加载全部历史（最多 5000 条），共 {commits.length} 条</div>
        )}
      </div>
    </div>
  );
}
