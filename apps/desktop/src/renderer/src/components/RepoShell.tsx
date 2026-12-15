import { setActiveTab, useAppStore } from '../stores/appStore';
import { operationLabel } from '../utils';
import { ChangesView } from './ChangesView';
import { DetailPane } from './DetailPane';
import { ErrorBanner } from './ErrorBanner';
import { HistoryView } from './HistoryView';
import { Sidebar } from './Sidebar';
import { TopBar } from './TopBar';

/**
 * Repository shell: top bar (operations), left branch sidebar, center list
 * (history or changes), right detail/diff pane. While a merge/rebase is in
 * progress the mutation controls are disabled and a read-only banner explains
 * how to finish it in a terminal.
 */
export function RepoShell(): React.JSX.Element | null {
  const repo = useAppStore((s) => s.repo);
  const activeTab = useAppStore((s) => s.activeTab);
  const status = useAppStore((s) => s.status);
  if (!repo) return null;
  const inProgress = status?.operationInProgress;
  const blocked = !!inProgress;
  const changedCount = status?.files.length ?? 0;
  return (
    <div className="app">
      <TopBar />
      <ErrorBanner />
      {inProgress && (
        <div className="blocked-banner">
          检测到 {operationLabel(inProgress)} 操作正在进行。为保证数据安全，GitDesk
          在该状态下为只读；请先在终端完成或中止（git merge --abort / git rebase
          --abort）。
        </div>
      )}
      <div className="main">
        <Sidebar blocked={blocked} />
        <div className="content">
          <div className="tabs" role="tablist" aria-label="仓库视图">
            <button
              role="tab"
              aria-selected={activeTab === 'history'}
              className={`tab ${activeTab === 'history' ? 'active' : ''}`}
              onClick={() => setActiveTab('history')}
            >
              历史
            </button>
            <button
              role="tab"
              aria-selected={activeTab === 'changes'}
              className={`tab ${activeTab === 'changes' ? 'active' : ''}`}
              onClick={() => setActiveTab('changes')}
            >
              更改{changedCount > 0 ? ` (${changedCount})` : ''}
            </button>
          </div>
          <div className="split">
            <div className="list-pane">
              {activeTab === 'history' ? (
                <HistoryView />
              ) : (
                <ChangesView blocked={blocked} />
              )}
            </div>
            <DetailPane repoRoot={repo.root} />
          </div>
        </div>
      </div>
    </div>
  );
}
