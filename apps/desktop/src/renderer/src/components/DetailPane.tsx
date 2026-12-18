import {
  applyHunkSelection,
  openRebaseDialog,
  selectCommitFile,
  setError,
  useActiveTab,
} from '../stores/appStore';
import { formatDateTime } from '../utils';
import { ConflictView } from './ConflictView';
import { DiffView } from './DiffView';

async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // Clipboard may be unavailable in a sandboxed renderer; non-fatal.
  }
}

/**
 * Right-hand pane: commit metadata + changed-file list for a selected commit,
 * the diff header for a working-tree/commit file, or the conflict resolver,
 * followed by the matching viewer.
 */
export function DetailPane({ repoRoot }: { repoRoot: string }): React.JSX.Element | null {
  const tab = useActiveTab();
  const target = tab?.diffTarget ?? null;
  const diff = tab?.diff ?? null;
  const diffLoading = tab?.diffLoading ?? false;
  const diffError = tab?.diffError ?? null;
  const conflict = tab?.conflict ?? null;
  const conflictLoading = tab?.conflictLoading ?? false;
  const conflictError = tab?.conflictError ?? null;
  const detail = tab?.commitDetail ?? null;
  const commitLoading = tab?.commitLoading ?? false;
  const selectedCommitHash = tab?.selectedCommitHash ?? null;
  const repoId = tab?.repo.repoId ?? null;

  const openInEditor = (): void => {
    if (!target || (target.kind !== 'working' && target.kind !== 'conflict')) return;
    void window.gitdesk
      .invoke('openInEditor', { path: `${repoRoot}/${target.path}` })
      .catch((err: unknown) => {
        setError('无法打开文件', err instanceof Error ? err.message : String(err), repoId);
      });
  };

  if (!tab) return null;

  if (!target && !detail && !commitLoading && !selectedCommitHash) {
    return (
      <div className="detail-pane">
        <div className="empty-state">选择左侧的提交或文件，在此查看提交信息与文件差异。</div>
      </div>
    );
  }

  return (
    <div className="detail-pane">
      {commitLoading && <div className="list-loading">正在读取提交详情…</div>}
      {detail && (
        <div className="commit-detail">
          <div className="commit-title">{detail.subject}</div>
          <div className="commit-meta">
            <span>{detail.author}</span>
            <span>{formatDateTime(detail.timestamp)}</span>
            <span className="mono" title={detail.hash}>
              {detail.hash.slice(0, 10)}
            </span>
            {detail.parents.length > 1 && <span className="merge-badge">合并提交</span>}
            <button className="link-btn" onClick={() => void copyText(detail.hash)}>
              复制哈希
            </button>
            <button
              className="btn small"
              disabled={
                !!tab.op ||
                !!tab.status?.operationInProgress ||
                detail.parents.length > 1
              }
              title={
                detail.parents.length > 1
                  ? '当前版本不支持对包含合并提交的历史进行交互式变基'
                  : '选择提交范围并重排、压缩或改写提交'
              }
              onClick={() => openRebaseDialog(detail.hash)}
            >
              交互式变基…
            </button>
          </div>
          {detail.files.length > 0 ? (
            <div className="commit-files">
              {detail.files.map((f) => (
                <button
                  key={f.path}
                  className={`commit-file ${
                    target?.kind === 'commit' && target.path === f.path ? 'selected' : ''
                  }`}
                  title={f.oldPath ? `${f.oldPath} → ${f.path}` : f.path}
                  onClick={() => void selectCommitFile(detail.hash, f.path)}
                >
                  <span className={`file-code code-${f.status}`}>{f.status}</span>
                  <span className="commit-file-name">{f.path}</span>
                </button>
              ))}
            </div>
          ) : (
            <div className="empty-hint small">该提交没有文件变更。</div>
          )}
        </div>
      )}
      {target && (
        <>
          <div className="diff-head">
            <div className="diff-title">
              <span className="diff-path" title={target.path}>
                {target.path}
              </span>
              {target.kind === 'working' && (
                <span className={`diff-tag ${target.staged ? 'staged' : ''}`}>
                  {target.staged ? '已暂存' : '未暂存'}
                </span>
              )}
              {target.kind === 'commit' && (
                <span className="diff-tag">提交 {target.hash.slice(0, 8)}</span>
              )}
              {target.kind === 'conflict' && (
                <span className="diff-tag conflict">冲突</span>
              )}
            </div>
            {(target.kind === 'working' || target.kind === 'conflict') && (
              <button
                className="btn small"
                onClick={openInEditor}
                title="用系统默认程序打开工作区文件"
              >
                打开文件
              </button>
            )}
          </div>
          <div className="diff-body">
            {target.kind === 'conflict' ? (
              <>
                {conflictLoading && (
                  <div className="list-loading">正在读取冲突文件…</div>
                )}
                {!conflictLoading && conflictError && (
                  <div className="diff-error">{conflictError}</div>
                )}
                {!conflictLoading && !conflictError && conflict && (
                  <ConflictView conflict={conflict} busy={!!tab.op} />
                )}
                {!conflictLoading && !conflictError && !conflict && (
                  <div className="empty-state small">没有冲突信息可显示。</div>
                )}
              </>
            ) : (
              <>
                {diffLoading && <div className="list-loading">正在加载差异…</div>}
                {!diffLoading && diffError && (
                  <div className="diff-error">{diffError}</div>
                )}
                {!diffLoading &&
                  !diffError &&
                  diff &&
                  target.kind === 'working' &&
                  !diff.binary &&
                  !diff.tooLarge &&
                  diff.hunks.length > 0 &&
                  !diff.fingerprint && (
                    <div className="diff-notice">
                      未跟踪文件只支持整文件暂存，不能按行暂存。
                    </div>
                  )}
                {!diffLoading && !diffError && diff && (
                  <DiffView
                    diff={diff}
                    selectable={
                      target.kind === 'working' &&
                      !diff.binary &&
                      !diff.tooLarge &&
                      diff.hunks.length > 0 &&
                      !!diff.fingerprint
                    }
                    busy={!!tab.op}
                    actionLabel={
                      target.kind === 'working' && target.staged
                        ? '取消暂存所选行'
                        : '暂存所选行'
                    }
                    onApply={applyHunkSelection}
                  />
                )}
                {!diffLoading && !diffError && !diff && (
                  <div className="empty-state small">没有差异可显示。</div>
                )}
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}
