/**
 * Best-effort repository watcher.
 *
 * Watches the worktree recursively and (when it lives outside the worktree,
 * e.g. linked worktrees/submodules) the git dir. Events are coalesced with a
 * debounce so editor save storms, build output and `git`'s own index writes
 * collapse into a single refresh request.
 *
 * The watcher is deliberately non-fatal: on platforms or filesystems where
 * recursive fs.watch is unavailable it silently does nothing and the UI's
 * manual refresh still works. Operations also pause refreshes (handled by the
 * engine), so a long fetch never triggers a status storm.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { RepoChangeHint } from './types';

export interface RepoWatcher {
  close(): void;
}

export interface RepoWatcherOptions {
  root: string;
  gitDir: string;
  debounceMs?: number;
  onChange: (hint: RepoChangeHint) => void;
}

export function createRepoWatcher(options: RepoWatcherOptions): RepoWatcher {
  const debounceMs = options.debounceMs ?? 300;
  const watchers: fs.FSWatcher[] = [];
  let timer: NodeJS.Timeout | null = null;
  let pendingHint: RepoChangeHint = 'status';
  let closed = false;

  const schedule = (hint: RepoChangeHint): void => {
    if (closed) return;
    if (hint === 'all') pendingHint = 'all';
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      const hintToSend = pendingHint;
      pendingHint = 'status';
      options.onChange(hintToSend);
    }, debounceMs);
    timer.unref?.();
  };

  const isGitMetaPath = (name: string): boolean => {
    const normalized = name.replace(/\\/g, '/');
    return (
      normalized === '.git' ||
      normalized.startsWith('.git/') ||
      normalized.endsWith('/.git') ||
      normalized.includes('/.git/')
    );
  };

  const watchDir = (
    dir: string,
    recursive: boolean,
    mapHint: (filename: string | null) => RepoChangeHint
  ): void => {
    try {
      const watcher = fs.watch(dir, { recursive, persistent: false }, (_event, filename) => {
        // Node types expose the filename as string | null (encoding: 'utf8').
        const name: string | null = typeof filename === 'string' ? filename : null;
        schedule(mapHint(name));
      });
      watcher.on('error', () => {
        try {
          watcher.close();
        } catch {
          /* ignore */
        }
      });
      watchers.push(watcher);
    } catch {
      // Recursive watching unsupported or permission denied: manual refresh
      // remains available, so this is not fatal.
    }
  };

  // Worktree changes affect the working status; anything touching .git may
  // change refs/HEAD, so it asks for a full refresh.
  watchDir(options.root, true, (name) =>
    name && isGitMetaPath(name) ? 'all' : 'status'
  );

  // Linked worktree / submodule: the git dir may live outside the worktree.
  const rootResolved = path.resolve(options.root);
  const gitResolved = path.resolve(options.gitDir);
  if (
    gitResolved !== rootResolved &&
    !gitResolved.startsWith(rootResolved + path.sep)
  ) {
    watchDir(gitResolved, true, () => 'all');
  }

  return {
    close(): void {
      closed = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      for (const watcher of watchers) {
        try {
          watcher.close();
        } catch {
          /* ignore */
        }
      }
      watchers.length = 0;
    },
  };
}
