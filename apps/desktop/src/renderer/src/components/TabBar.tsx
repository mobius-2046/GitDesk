import { closeTab, openRepoFlow, setActiveRepo, useAppStore } from '../stores/appStore';

/** Parent folder name, used to disambiguate tabs of same-named repositories. */
function parentName(fullPath: string): string {
  const parts = fullPath.split(/[\\/]/).filter(Boolean);
  return parts.length >= 2 ? parts[parts.length - 2] : '';
}

/**
 * Repository tab strip: one tab per open repository, in the order they were
 * opened (SourceTree-like fixed order). Clicking a tab switches to it, the
 * "×" button (or a middle-click) closes it without touching the repository on
 * disk, and "+" opens the native folder picker in a new tab. Tabs with a
 * running operation and tabs with uncommitted changes show a small indicator
 * so background repositories still communicate activity.
 */
export function TabBar(): React.JSX.Element {
  const tabOrder = useAppStore((s) => s.tabOrder);
  const tabs = useAppStore((s) => s.tabs);
  const activeRepoId = useAppStore((s) => s.activeRepoId);
  const opening = useAppStore((s) => s.opening);

  // Count names so duplicate repository names get a parent-folder suffix.
  const nameCounts = new Map<string, number>();
  for (const id of tabOrder) {
    const name = tabs[id]?.repo.name;
    if (!name) continue;
    nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
  }

  return (
    <div className="repo-tabs" role="tablist" aria-label="打开的仓库">
      {tabOrder.map((id) => {
        const tab = tabs[id];
        if (!tab) return null;
        const active = id === activeRepoId;
        const changed = tab.status?.files.length ?? 0;
        const duplicate = (nameCounts.get(tab.repo.name) ?? 0) > 1;
        const parent = duplicate ? parentName(tab.repo.root) : '';
        const label = parent ? `${tab.repo.name} (${parent})` : tab.repo.name;
        return (
          <div
            key={id}
            className={`repo-tab ${active ? 'active' : ''}`}
            onAuxClick={(e) => {
              if (e.button === 1) {
                e.preventDefault();
                void closeTab(id);
              }
            }}
          >
            <button
              role="tab"
              aria-selected={active}
              className="repo-tab-main"
              title={tab.repo.root}
              onClick={() => setActiveRepo(id)}
            >
              <span className="repo-tab-name">{label}</span>
              {tab.op && (
                <span className="repo-tab-op" title="操作进行中" aria-hidden="true">
                  ●
                </span>
              )}
              {changed > 0 && (
                <span className="repo-tab-badge" title={`${changed} 个未提交更改`}>
                  {changed}
                </span>
              )}
            </button>
            <button
              className="icon-btn repo-tab-close"
              aria-label={`关闭标签 ${label}`}
              title="关闭标签（不会删除仓库或更改任何文件）"
              onClick={() => void closeTab(id)}
            >
              ×
            </button>
          </div>
        );
      })}
      <button
        className="repo-tab-add"
        aria-label="在新标签页中打开仓库"
        title="在新标签页中打开仓库…"
        disabled={opening}
        onClick={() => void openRepoFlow()}
      >
        +
      </button>
    </div>
  );
}
