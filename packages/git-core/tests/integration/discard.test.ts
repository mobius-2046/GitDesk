import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import type { RepoInfo, StatusReport } from '../../src/index';
import {
  call,
  commitAll,
  createTestEngine,
  finishOp,
  git,
  initRepo,
  removeDir,
  runOp,
  startOp,
  writeFile,
  type TestEngine,
} from '../helpers';

describe('engine: discard unstaged changes', () => {
  let t: TestEngine;
  let dir: string;
  let repoId: string;

  beforeEach(async () => {
    t = createTestEngine();
    dir = initRepo();
    writeFile(dir, 'a.txt', 'one\ntwo\nthree\n');
    commitAll(dir, 'initial commit');
    const info = await call<RepoInfo>(t.engine, 'openRepo', { path: dir });
    repoId = info.repoId;
  });

  afterEach(() => {
    t.engine.dispose();
    removeDir(dir);
  });

  it('restores a tracked file from the index and keeps staged content', async () => {
    writeFile(dir, 'a.txt', 'one\nstaged\nthree\n');
    git(['add', 'a.txt'], dir);
    writeFile(dir, 'a.txt', 'one\nworking\nthree\n');

    await runOp(t.engine, t.events, 'discard', { repoId, path: 'a.txt' });

    expect(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8')).toBe('one\nstaged\nthree\n');
    expect(git(['show', ':a.txt'], dir).trim()).toBe('one\nstaged\nthree');
    expect(git(['diff'], dir)).toBe('');
    expect(git(['diff', '--cached', '--name-only'], dir).trim()).toBe('a.txt');
    const status = await call<StatusReport>(t.engine, 'getStatus', { repoId });
    expect(status.files.find((f) => f.path === 'a.txt')).toMatchObject({
      staged: true,
      unstaged: false,
    });
  });

  it('deletes an untracked file and an untracked directory', async () => {
    writeFile(dir, 'new.txt', 'new\n');
    writeFile(dir, 'keep.txt', 'keep\n');
    writeFile(dir, 'newdir/nested.txt', 'nested\n');

    await runOp(t.engine, t.events, 'discard', { repoId, path: 'new.txt' });
    expect(fs.existsSync(path.join(dir, 'new.txt'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'keep.txt'))).toBe(true);

    await runOp(t.engine, t.events, 'discard', { repoId, path: 'newdir/' });
    expect(fs.existsSync(path.join(dir, 'newdir'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'keep.txt'))).toBe(true);
  });

  it('rejects staged-only files and invalid paths without changing the worktree', async () => {
    writeFile(dir, 'a.txt', 'one\nSTAGED\nthree\n');
    git(['add', 'a.txt'], dir);

    const opId = await startOp(t.engine, 'discard', { repoId, path: 'a.txt' });
    const failed = await finishOp(t.events, opId);
    expect(failed.phase).toBe('error');
    expect(failed.error).toContain('没有未暂存的更改');
    expect(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8')).toBe('one\nSTAGED\nthree\n');

    await expect(
      t.engine.handle('discard', { repoId, path: '../outside.txt' })
    ).rejects.toThrow(/非法的文件路径/);
    await expect(
      t.engine.handle('discard', { repoId, path: '.git/config' })
    ).rejects.toThrow(/非法的文件路径/);
  });

  it('refuses to discard a conflicted file', async () => {
    const conflictDir = initRepo();
    try {
      writeFile(conflictDir, 'a.txt', 'one\n');
      commitAll(conflictDir, 'base');
      git(['checkout', '-q', '-b', 'feature'], conflictDir);
      writeFile(conflictDir, 'a.txt', 'feature\n');
      commitAll(conflictDir, 'feature');
      git(['checkout', '-q', 'main'], conflictDir);
      writeFile(conflictDir, 'a.txt', 'main\n');
      commitAll(conflictDir, 'main');
      expect(() => git(['merge', 'feature'], conflictDir)).toThrow();

      const info = await call<RepoInfo>(t.engine, 'openRepo', { path: conflictDir });
      const opId2 = await startOp(t.engine, 'discard', { repoId: info.repoId, path: 'a.txt' });
      const failed = await finishOp(t.events, opId2);
      expect(failed.phase).toBe('error');
      expect(failed.error).toContain('冲突文件请在冲突面板中解决');
      const status = await call<StatusReport>(t.engine, 'getStatus', { repoId: info.repoId });
      expect(status.files.find((f) => f.path === 'a.txt')?.conflicted).toBe(true);
    } finally {
      removeDir(conflictDir);
    }
  });
});
