import { describe, expect, it } from 'vitest';
import type { RepoInfo } from '../../src/index';
import {
  call,
  commitAll,
  createTestEngine,
  initRepo,
  removeDir,
  writeFile,
} from '../helpers';

describe('engine: workspace watcher', () => {
  it(
    'emits a debounced status hint when a working tree file changes',
    async () => {
      const { engine, events } = createTestEngine();
      const dir = initRepo();
      writeFile(dir, 'a.txt', 'one\n');
      commitAll(dir, 'initial');
      try {
        const info = await call<RepoInfo>(engine, 'openRepo', { path: dir });
        // Give fs.watch a moment to attach before triggering changes.
        await new Promise((resolve) => setTimeout(resolve, 400));
        events.clear();
        writeFile(dir, 'a.txt', 'one\ntwo\n');
        const event = await events.waitFor(
          (e) => e.type === 'repo-changed' && e.repoId === info.repoId,
          10000
        );
        expect(event).toMatchObject({ type: 'repo-changed', hint: 'status' });
      } finally {
        engine.dispose();
        removeDir(dir);
      }
    },
    20000
  );

  it(
    'asks for a full refresh when something under .git changes',
    async () => {
      const { engine, events } = createTestEngine();
      const dir = initRepo();
      writeFile(dir, 'a.txt', 'one\n');
      commitAll(dir, 'initial');
      try {
        const info = await call<RepoInfo>(engine, 'openRepo', { path: dir });
        await new Promise((resolve) => setTimeout(resolve, 400));
        events.clear();
        // A new file under .git triggers the "full refresh" hint path.
        writeFile(dir, '.git/gitdesk-watch-test', 'x\n');
        const event = await events.waitFor(
          (e) => e.type === 'repo-changed' && e.repoId === info.repoId,
          10000
        );
        expect(event).toMatchObject({ type: 'repo-changed', hint: 'all' });
      } finally {
        engine.dispose();
        removeDir(dir);
      }
    },
    20000
  );

  it('stops emitting hints after closeRepo', async () => {
    const { engine, events } = createTestEngine();
    const dir = initRepo();
    writeFile(dir, 'a.txt', 'one\n');
    commitAll(dir, 'initial');
    try {
      const info = await call<RepoInfo>(engine, 'openRepo', { path: dir });
      await call(engine, 'closeRepo', { repoId: info.repoId });
      await new Promise((resolve) => setTimeout(resolve, 400));
      events.clear();
      writeFile(dir, 'a.txt', 'changed after close\n');
      await new Promise((resolve) => setTimeout(resolve, 800));
      const hints = events.events.filter(
        (e) => e.type === 'repo-changed' && e.repoId === info.repoId
      );
      expect(hints).toEqual([]);
    } finally {
      engine.dispose();
      removeDir(dir);
    }
  }, 20000);
});
