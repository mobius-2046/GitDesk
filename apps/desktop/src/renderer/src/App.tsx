import { useEffect } from 'react';
import { initApp, useAppStore } from './stores/appStore';
import { RepoShell } from './components/RepoShell';
import { Welcome } from './components/Welcome';

/**
 * Top-level view switch: welcome/recents until a repository is open, then the
 * three-pane repository shell. The window title follows the open repo.
 */
export function App(): React.JSX.Element {
  const booted = useAppStore((s) => s.booted);
  const repo = useAppStore((s) => s.repo);

  useEffect(() => {
    void initApp();
  }, []);

  useEffect(() => {
    document.title = repo ? `${repo.name} — GitDesk` : 'GitDesk';
  }, [repo]);

  if (!booted) return <div className="splash">正在启动 GitDesk…</div>;
  return repo ? <RepoShell /> : <Welcome />;
}
