import { useEffect } from 'react';
import { activeTabOf, initApp, useAppStore } from './stores/appStore';
import { RepoShell } from './components/RepoShell';
import { Welcome } from './components/Welcome';

/**
 * Top-level view switch: welcome/recents until at least one repository tab is
 * open, then the repository shell for the active tab. Keying the shell by
 * repository id resets per-tab view state (scroll position, virtualized list
 * offsets, local input fields) on every tab switch.
 */
export function App(): React.JSX.Element {
  const booted = useAppStore((s) => s.booted);
  const activeRepo = useAppStore((s) => activeTabOf(s)?.repo ?? null);

  useEffect(() => {
    void initApp();
  }, []);

  useEffect(() => {
    document.title = activeRepo ? `${activeRepo.name} — GitDesk` : 'GitDesk';
  }, [activeRepo]);

  if (!booted) return <div className="splash">正在启动 GitDesk…</div>;
  return activeRepo ? <RepoShell key={activeRepo.repoId} /> : <Welcome />;
}
