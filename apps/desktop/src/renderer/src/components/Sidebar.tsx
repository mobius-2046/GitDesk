import { useState } from 'react';
import {
  checkoutBranch,
  createAndCheckoutBranch,
  deleteBranch,
  useAppStore,
} from '../stores/appStore';

/**
 * Branch sidebar: click a branch to check it out, "新建" creates and checks
 * out a new branch from the current HEAD, "×" deletes a non-current local
 * branch (git branch -d, never forced).
 */
export function Sidebar({ blocked }: { blocked: boolean }): React.JSX.Element {
  const branches = useAppStore((s) => s.branches);
  const status = useAppStore((s) => s.status);
  const op = useAppStore((s) => s.op);
  const busy = !!op || blocked;
  const [name, setName] = useState('');

  const submit = (): void => {
    const trimmed = name.trim();
    if (!trimmed || busy) return;
    createAndCheckoutBranch(trimmed);
    setName('');
  };

  return (
    <aside className="sidebar">
      <div className="sidebar-head">分支</div>
      <div className="new-branch">
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="新分支名称"
          disabled={busy}
          aria-label="新分支名称"
          onKeyDown={(e) => {
            if (e.key === 'Enter') submit();
          }}
        />
        <button className="btn small" onClick={submit} disabled={busy || !name.trim()}>
          新建
        </button>
      </div>
      <ul className="branch-list">
        {branches.map((b) => (
          <li key={b.fullName} className={`branch-row ${b.current ? 'current' : ''}`}>
            <button
              className="branch-main"
              disabled={b.current || busy}
              title={b.upstream ? `${b.name} → ${b.upstream}` : b.name}
              onClick={() => {
                if (!b.current && !busy) checkoutBranch(b.name);
              }}
            >
              <span className="branch-dot" aria-hidden="true">
                {b.current ? '●' : '○'}
              </span>
              <span className="branch-names">
                <span className="branch-name">{b.name}</span>
                {b.upstream && <span className="branch-upstream">{b.upstream}</span>}
              </span>
            </button>
            {!b.current && (
              <button
                className="icon-btn branch-delete"
                aria-label={`删除分支 ${b.name}`}
                title="删除本地分支"
                disabled={busy}
                onClick={() => deleteBranch(b.name)}
              >
                ×
              </button>
            )}
          </li>
        ))}
        {branches.length === 0 && <li className="empty-hint small">暂无分支</li>}
      </ul>
      {status?.head.detached && (
        <div className="detached-note">
          当前处于分离 HEAD 状态
          {status.head.oid ? `（${status.head.oid.slice(0, 8)}）` : ''}
        </div>
      )}
    </aside>
  );
}
