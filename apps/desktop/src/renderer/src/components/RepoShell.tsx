import type { InProgressOperation } from '@gitdesk/git-core';
import {
  abortOperation,
  continueOperation,
  setActiveTab,
  useActiveTab,
} from '../stores/appStore';
import { ChangesView } from './ChangesView';
import { DetailPane } from './DetailPane';
import { ErrorBanner } from './ErrorBanner';
import { HistoryView } from './HistoryView';
import { RebaseDialog } from './RebaseDialog';
import { Sidebar } from './Sidebar';
import { StashView } from './StashView';
import { TabBar } from './TabBar';
import { TopBar } from './TopBar';

const IN_PROGRESS_NAMES: Record<InProgressOperation, string> = {
  merge: '合并',
  rebase: '变基',
  'cherry-pick': '拣选',
  revert: '还原',
};

/**
 * Repository shell for the active tab: repository tab strip, top bar
 * (operations), left branch sidebar, center list (history or changes), right
 * detail/diff pane. While a merge/rebase/cherry-pick/revert is in progress
 * ordinary mutations stay disabled, but conflicts can be resolved and the
 * operation can be continued or aborted from the banner.
 */
export function RepoShell(): React.JSX.Element | null {
  const tab = useActiveTab();
  if (!tab) return null;
  const repo = tab.repo;
  const activeTab = tab.activeTab;
  const status = tab.status;
  const inProgress = status?.operationInProgress;
  const blocked = !!inProgress;
  const operationName = inProgress ? IN_PROGRESS_NAMES[inProgress] : '';
  const busy = !!tab.op;
  const conflictCount = status?.files.filter((f) => f.conflicted).length ?? 0;
  const changedCount = status?.files.length ?? 0;
  return (
    <div className="app">
      <TabBar />
      <TopBar />
      <ErrorBanner />
      <RebaseDialog />
      {inProgress && (
        <div className="blocked-banner op-banner" role="status">
          <span className="op-banner-text">
            {conflictCount > 0
              ? `检测到${operationName}操作正在进行，还有 ${conflictCount} 个冲突未解决。请在“更改”页逐个处理后继续，或中止该操作。`
              : `检测到${operationName}操作正在进行，冲突已全部解决，可以继续或中止。`}
          </span>
          <div className="op-banner-actions">
            <button
              className="btn small primary"
              disabled={busy || conflictCount > 0}
              onClick={continueOperation}
              title={conflictCount > 0 ? '还有未解决的冲突' : `git ${inProgress} --continue`}
            >
              继续{operationName}
            </button>
            <button
              className="btn small"
              disabled={busy}
              onClick={abortOperation}
              title={`git ${inProgress} --abort`}
            >
              中止{operationName}
            </button>
          </div>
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
            <button
              role="tab"
              aria-selected={activeTab === 'stash'}
              className={`tab ${activeTab === 'stash' ? 'active' : ''}`}
              onClick={() => setActiveTab('stash')}
            >
              Stash{tab.stashes.length > 0 ? ` (${tab.stashes.length})` : ''}
            </button>
          </div>
          {activeTab === 'stash' ? (
            <StashView blocked={blocked} />
          ) : (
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
          )}
        </div>
      </div>
    </div>
  );
}
