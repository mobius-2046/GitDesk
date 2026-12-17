import {
  cancelOperation,
  fetchRemote,
  openCheatsheet,
  pullRemote,
  pushRemote,
  refreshAll,
  setPullMode,
  useActiveTab,
} from '../stores/appStore';
import { operationLabel } from '../utils';

/**
 * Top bar for the active tab: repository identity, current branch + upstream
 * drift, the remote actions (fetch / pull / push), and the live operation
 * strip with cancel.
 */
export function TopBar(): React.JSX.Element | null {
  const tab = useActiveTab();
  if (!tab) return null;
  const { repo, status, op, pullMode } = tab;
  const head = status?.head;
  const blocked = !!status?.operationInProgress;
  const busy = !!op || blocked;
  const branch = head?.branch ?? null;
  const upstream = status?.upstream;
  const progress = op?.progress;
  const branchLabel = branch ?? (head?.detached ? '分离 HEAD' : head ? '尚无提交' : '读取中…');
  return (
    <header className="topbar">
      <div className="brand">GitDesk</div>
      <div className="repo-meta" title={repo.root}>
        <div className="repo-name">{repo.name}</div>
        <div className="repo-path">{repo.root}</div>
      </div>
      <div className="branch-pill" title={branch ? `当前分支：${branch}` : branchLabel}>
        <span className="branch-pill-name">{branchLabel}</span>
        {upstream && (
          <span className="upstream-info">
            <span className="upstream-name">{upstream.name}</span>
            {upstream.ahead > 0 && <span className="ahead">↑{upstream.ahead}</span>}
            {upstream.behind > 0 && <span className="behind">↓{upstream.behind}</span>}
          </span>
        )}
      </div>
      {/* Spacer first: the repo identity and branch pill may shrink or grow,
          while the action cluster stays pinned to the right edge. */}
      <div className="topbar-spacer" />
      {op && (
        <div className="op-area" role="status" aria-live="polite">
          <span className="spinner" aria-hidden="true" />
          <span className="op-text" title={progress?.text ?? operationLabel(op.kind)}>
            {operationLabel(op.kind)}
            {progress?.percent !== undefined ? ` ${progress.percent}%` : ''}
            {progress?.text ? ` · ${progress.text}` : ''}
          </span>
          <div className="progress" aria-hidden="true">
            <div
              className={`progress-bar ${progress?.percent === undefined ? 'indeterminate' : ''}`}
              style={
                progress?.percent !== undefined ? { width: `${progress.percent}%` } : undefined
              }
            />
          </div>
          <button className="btn small" onClick={() => cancelOperation()}>
            取消
          </button>
        </div>
      )}
      <div className="topbar-actions">
        <button
          className="btn"
          disabled={busy}
          onClick={() => fetchRemote()}
          title="git fetch --all --prune"
        >
          获取
        </button>
        <button
          className="btn"
          disabled={busy}
          onClick={() => pullRemote()}
          title="拉取当前分支的上游更新"
        >
          拉取
        </button>
        <select
          className="pull-select"
          value={pullMode}
          disabled={busy}
          aria-label="拉取方式"
          title="仅快进：分叉时拒绝拉取；合并：产生 merge commit；变基：把本地提交 rebase 到远端之上（记忆所选方式）"
          onChange={(e) => {
            const value = e.target.value;
            setPullMode(value === 'merge' ? 'merge' : value === 'rebase' ? 'rebase' : 'ff-only');
          }}
        >
          <option value="ff-only">仅快进</option>
          <option value="merge">合并</option>
          <option value="rebase">变基</option>
        </select>
        <button
          className="btn"
          disabled={busy}
          onClick={() => pushRemote()}
          title="推送当前分支（无上游时会询问是否设置 upstream）"
        >
          推送
        </button>
        <button
          className="btn"
          onClick={() => void refreshAll()}
          title="重新读取状态、分支与历史"
        >
          刷新
        </button>
        <button
          className="btn"
          onClick={() => openCheatsheet()}
          title="打开 Git 命令速查 (Ctrl+/)"
        >
          Git 速查
        </button>
      </div>
    </header>
  );
}
