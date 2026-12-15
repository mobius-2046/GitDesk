import {
  commitChanges,
  selectWorkingFile,
  setAmend,
  setCommitMessage,
  stagePaths,
  unstagePaths,
  useAppStore,
} from '../stores/appStore';
import { operationLabel } from '../utils';

/**
 * Staging + commit panel.
 *
 * A file with both staged and unstaged changes appears in both groups (the
 * checkbox always acts on the group it belongs to). All mutations are
 * disabled while an operation runs or while a merge/rebase is in progress;
 * "提交" requires a non-empty message and either staged files or amend.
 */
export function ChangesView({ blocked }: { blocked: boolean }): React.JSX.Element {
  const status = useAppStore((s) => s.status);
  const op = useAppStore((s) => s.op);
  const commitMessage = useAppStore((s) => s.commitMessage);
  const amend = useAppStore((s) => s.amend);
  const diffTarget = useAppStore((s) => s.diffTarget);
  const busy = !!op || blocked;
  const files = status?.files ?? [];
  const staged = files.filter((f) => f.staged);
  const unstaged = files.filter((f) => f.unstaged || f.untracked);
  const selectedKey =
    diffTarget?.kind === 'working'
      ? `${diffTarget.staged ? 's' : 'w'}:${diffTarget.path}`
      : null;
  const canCommit =
    !busy && commitMessage.trim().length > 0 && (staged.length > 0 || amend);
  const onCommit = (): void => {
    if (canCommit) commitChanges();
  };

  return (
    <div className="changes">
      <div className="changes-scroll">
        {status?.operationInProgress && (
          <div className="changes-note">
            仓库正处于 {operationLabel(status.operationInProgress)} 状态，暂存与提交已禁用。
          </div>
        )}
        <section className="file-section">
          <div className="section-head">
            <span>已暂存（{staged.length}）</span>
            <button
              className="link-btn"
              disabled={busy || staged.length === 0}
              onClick={() => unstagePaths(staged.map((f) => f.path))}
            >
              全部取消暂存
            </button>
          </div>
          {staged.length === 0 ? (
            <div className="empty-hint small">没有已暂存的更改</div>
          ) : (
            staged.map((f) => (
              <div
                key={`s-${f.path}`}
                className={`file-row ${selectedKey === `s:${f.path}` ? 'selected' : ''}`}
              >
                <input
                  type="checkbox"
                  checked
                  disabled={busy}
                  aria-label={`取消暂存 ${f.path}`}
                  onChange={() => unstagePaths([f.path])}
                />
                <span className={`file-code code-${f.index}`}>{f.index}</span>
                <button
                  className="file-name"
                  title={f.origPath ? `${f.origPath} → ${f.path}` : f.path}
                  onClick={() => void selectWorkingFile(f.path, true)}
                >
                  {f.path}
                </button>
              </div>
            ))
          )}
        </section>
        <section className="file-section">
          <div className="section-head">
            <span>未暂存（{unstaged.length}）</span>
            <button
              className="link-btn"
              disabled={busy || unstaged.length === 0}
              onClick={() => stagePaths(unstaged.map((f) => f.path))}
            >
              全部暂存
            </button>
          </div>
          {unstaged.length === 0 ? (
            <div className="empty-hint small">没有未暂存的更改</div>
          ) : (
            unstaged.map((f) => (
              <div
                key={`w-${f.path}`}
                className={`file-row ${selectedKey === `w:${f.path}` ? 'selected' : ''}`}
              >
                <input
                  type="checkbox"
                  checked={false}
                  disabled={busy}
                  aria-label={`暂存 ${f.path}`}
                  onChange={() => stagePaths([f.path])}
                />
                <span className={`file-code code-${f.untracked ? '?' : f.worktree}`}>
                  {f.untracked ? '?' : f.worktree}
                </span>
                <button
                  className="file-name"
                  title={f.origPath ? `${f.origPath} → ${f.path}` : f.path}
                  onClick={() => void selectWorkingFile(f.path, false)}
                >
                  {f.path}
                </button>
              </div>
            ))
          )}
        </section>
        {files.length === 0 && !status?.operationInProgress && (
          <div className="empty-state small">工作区是干净的，没有待提交的更改。</div>
        )}
      </div>
      <div className="commit-box">
        <textarea
          className="commit-input"
          placeholder="提交信息（第一行作为摘要，Ctrl+Enter 提交）"
          value={commitMessage}
          disabled={busy}
          rows={3}
          onChange={(e) => setCommitMessage(e.target.value)}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
              e.preventDefault();
              onCommit();
            }
          }}
        />
        <div className="commit-actions">
          <label className="amend-label">
            <input
              type="checkbox"
              checked={amend}
              disabled={busy}
              onChange={(e) => setAmend(e.target.checked)}
            />
            修改上一次提交（amend）
          </label>
          <button
            className="btn primary"
            disabled={!canCommit}
            onClick={onCommit}
            title="Ctrl+Enter 提交"
          >
            提交{staged.length > 0 ? ` (${staged.length})` : ''}
          </button>
        </div>
        {status && staged.length === 0 && !amend && (
          <div className="commit-hint">先勾选文件暂存，再提交。</div>
        )}
        {amend && (
          <div className="commit-hint">amend 会改写上一次提交；已推送的历史需强制推送才能同步远端。</div>
        )}
      </div>
    </div>
  );
}
