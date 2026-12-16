import { useState } from 'react';
import {
  applyStash,
  createStash,
  dropStash,
  popStash,
  setActiveTab,
  useActiveTab,
} from '../stores/appStore';
import { formatDateTime } from '../utils';

function formatStashDate(iso: string): string {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? formatDateTime(ms / 1000) : iso;
}

/**
 * Stash management: save current changes (optionally including untracked
 * files), then apply, pop or drop existing entries.
 */
export function StashView({ blocked }: { blocked: boolean }): React.JSX.Element | null {
  const tab = useActiveTab();
  const [message, setMessage] = useState('');
  const [includeUntracked, setIncludeUntracked] = useState(false);
  if (!tab) return null;
  const { stashes, status, op } = tab;
  const busy = !!op || blocked;
  const files = status?.files ?? [];
  const hasTracked = files.some(
    (f) => !f.untracked && !f.conflicted && (f.staged || f.unstaged)
  );
  const hasUntracked = files.some((f) => f.untracked);
  const conflictCount = files.filter((f) => f.conflicted).length;
  const canCreate = !busy && (hasTracked || (includeUntracked && hasUntracked));
  const hint =
    !hasTracked && !hasUntracked
      ? '当前没有可暂存的修改。'
      : !hasTracked && hasUntracked && !includeUntracked
        ? '仅有未跟踪文件，勾选“包含未跟踪文件”后可保存。'
        : '';

  const submit = (): void => {
    if (!canCreate) return;
    createStash(message, includeUntracked);
    setMessage('');
    setIncludeUntracked(false);
  };

  return (
    <div className="stash-view">
      <form
        className="stash-create"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="stash-create-head">
          <span className="stash-create-title">保存当前修改为 Stash</span>
          {hint && <span className="stash-create-hint">{hint}</span>}
        </div>
        <div className="stash-create-row">
          <input
            className="stash-input"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            placeholder="Stash 说明（可选）"
            aria-label="Stash 说明"
            disabled={busy}
            maxLength={200}
          />
          <label className="stash-check">
            <input
              type="checkbox"
              checked={includeUntracked}
              disabled={busy}
              onChange={(e) => setIncludeUntracked(e.target.checked)}
            />
            包含未跟踪文件
          </label>
          <button type="submit" className="btn primary" disabled={!canCreate}>
            保存 Stash
          </button>
        </div>
      </form>
      {conflictCount > 0 && (
        <div className="changes-note stash-conflict-note" role="status">
          <span>还有 {conflictCount} 个冲突未解决，请在“更改”页处理。</span>
          <button className="link-btn" onClick={() => setActiveTab('changes')}>
            前往更改
          </button>
        </div>
      )}
      <div className="stash-list-scroll">
        {stashes.length === 0 ? (
          <div className="empty-state small">没有 Stash 记录</div>
        ) : (
          <ul className="stash-list" aria-label="Stash 列表">
            {stashes.map((s) => (
              <li key={s.ref} className="stash-row">
                <div className="stash-main">
                  <div className="stash-message">{s.message}</div>
                  <div className="stash-meta">
                    <span className="stash-ref">{s.ref}</span>
                    {s.branch && <span className="stash-branch">{s.branch}</span>}
                    {s.date && <span className="stash-date">{formatStashDate(s.date)}</span>}
                  </div>
                </div>
                <div className="stash-actions">
                  <button
                    className="btn small"
                    disabled={busy}
                    onClick={() => applyStash(s.index)}
                    title={`git stash apply ${s.ref}`}
                  >
                    应用
                  </button>
                  <button
                    className="btn small"
                    disabled={busy}
                    onClick={() => popStash(s.index)}
                    title={`git stash pop ${s.ref}`}
                  >
                    弹出
                  </button>
                  <button
                    className="btn small danger"
                    disabled={busy}
                    onClick={() => dropStash(s.index)}
                    title={`git stash drop ${s.ref}`}
                  >
                    删除
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
