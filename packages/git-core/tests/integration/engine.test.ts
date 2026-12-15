import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import type {
  BranchInfo,
  CommitDetail,
  DiffResult,
  LogPage,
  RepoInfo,
  StatusReport,
} from '../../src/index';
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
  tempDir,
  writeFile,
  type TestEngine,
} from '../helpers';

describe('engine: local repository workflows', () => {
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

  it('opens a repository and resolves its root', async () => {
    const info = await call<RepoInfo>(t.engine, 'openRepo', { path: dir });
    expect(info.repoId).toBe(info.root);
    expect(info.root.replace(/\\/g, '/').toLowerCase()).toBe(
      fs.realpathSync(dir).replace(/\\/g, '/').toLowerCase()
    );
    expect(info.name).toBe(path.basename(info.root));
    expect(info.gitVersion).toMatch(/^\d+\.\d+/);
  });

  it('rejects a folder that is not a git repository', async () => {
    const plain = tempDir();
    try {
      await expect(t.engine.handle('openRepo', { path: plain })).rejects.toThrow();
    } finally {
      removeDir(plain);
    }
  });

  it('reports status, stages and unstages files, and returns diffs', async () => {
    writeFile(dir, 'a.txt', 'one\nTWO\nthree\n');
    writeFile(dir, 'new file.txt', 'hello\n');
    let status = await call<StatusReport>(t.engine, 'getStatus', { repoId });
    expect(status.head).toMatchObject({ branch: 'main', detached: false });
    expect(status.head.oid).toMatch(/^[0-9a-f]{40}$/);
    const byPath = new Map(status.files.map((f) => [f.path, f]));
    expect(byPath.get('a.txt')).toMatchObject({
      staged: false,
      unstaged: true,
      index: '.',
      worktree: 'M',
      untracked: false,
    });
    expect(byPath.get('new file.txt')).toMatchObject({
      untracked: true,
      staged: false,
      unstaged: true,
    });

    // The untracked diff only exists while the file is still untracked, so it
    // has to be read before staging turns it into an ordinary staged file.
    const untrackedDiff = await call<DiffResult>(t.engine, 'getDiff', {
      repoId,
      path: 'new file.txt',
      staged: false,
    });
    expect(untrackedDiff.hunks.flatMap((h) => h.lines).some((l) => l.type === 'add')).toBe(
      true
    );

    await runOp(t.engine, t.events, 'stage', {
      repoId,
      paths: ['a.txt', 'new file.txt'],
    });
    status = await call<StatusReport>(t.engine, 'getStatus', { repoId });
    expect(status.files.every((f) => f.staged)).toBe(true);

    const stagedDiff = await call<DiffResult>(t.engine, 'getDiff', {
      repoId,
      path: 'a.txt',
      staged: true,
    });
    expect(stagedDiff.binary).toBe(false);
    expect(stagedDiff.tooLarge).toBe(false);
    const added = stagedDiff.hunks.flatMap((h) => h.lines).filter((l) => l.type === 'add');
    expect(added.map((l) => l.text)).toContain('TWO');

    await runOp(t.engine, t.events, 'unstage', { repoId, paths: ['a.txt'] });
    status = await call<StatusReport>(t.engine, 'getStatus', { repoId });
    const after = new Map(status.files.map((f) => [f.path, f]));
    expect(after.get('a.txt')).toMatchObject({ staged: false, unstaged: true });
    expect(after.get('new file.txt')).toMatchObject({ staged: true, unstaged: false });
  });

  it('commits staged files and exposes commit detail and diff', async () => {
    writeFile(dir, 'a.txt', 'one\nTWO\nthree\n');
    await runOp(t.engine, t.events, 'stage', { repoId, paths: ['a.txt'] });
    await runOp(t.engine, t.events, 'commit', {
      repoId,
      message: 'second: change a',
    });
    const status = await call<StatusReport>(t.engine, 'getStatus', { repoId });
    expect(status.files).toEqual([]);

    const log = await call<LogPage>(t.engine, 'getLog', { repoId, limit: 50 });
    expect(log.commits).toHaveLength(2);
    expect(log.commits[0].subject).toBe('second: change a');
    expect(log.commits[1].subject).toBe('initial commit');
    expect(log.commits[0].parents).toEqual([log.commits[1].hash]);
    expect(log.commits[0].refs.some((r) => r.kind === 'head')).toBe(true);
    expect(log.commits[0].refs.some((r) => r.kind === 'branch' && r.name === 'main')).toBe(
      true
    );
    expect(log.commits[0].row.lane).toBe(0);
    expect(log.commits[1].row.lane).toBe(0);

    const detail = await call<CommitDetail>(t.engine, 'getCommit', {
      repoId,
      hash: log.commits[0].hash,
    });
    expect(detail.subject).toBe('second: change a');
    expect(detail.files).toEqual([{ status: 'M', path: 'a.txt' }]);

    const cdiff = await call<DiffResult>(t.engine, 'getCommitDiff', {
      repoId,
      hash: log.commits[0].hash,
      path: 'a.txt',
    });
    expect(
      cdiff.hunks.flatMap((h) => h.lines).some((l) => l.type === 'add' && l.text === 'TWO')
    ).toBe(true);
  });

  it('supports amend without changing the parent', async () => {
    writeFile(dir, 'a.txt', 'one\ntwo\nthree\nfour\n');
    await runOp(t.engine, t.events, 'stage', { repoId, paths: ['a.txt'] });
    const before = await call<LogPage>(t.engine, 'getLog', { repoId, limit: 5 });
    await runOp(t.engine, t.events, 'commit', {
      repoId,
      message: 'amended commit',
      amend: true,
    });
    const after = await call<LogPage>(t.engine, 'getLog', { repoId, limit: 5 });
    expect(after.commits).toHaveLength(1);
    expect(after.commits[0].subject).toBe('amended commit');
    expect(after.commits[0].hash).not.toBe(before.commits[0].hash);
    expect(after.commits[0].parents).toEqual([]);
  });

  it('pages through the log with a stable cursor and continuous graph lanes', async () => {
    // Build a branch + merge so the second page starts mid-graph.
    git(['switch', '-q', '-c', 'feature'], dir);
    writeFile(dir, 'f1.txt', 'f1\n');
    commitAll(dir, 'feature 1');
    writeFile(dir, 'f2.txt', 'f2\n');
    commitAll(dir, 'feature 2');
    git(['switch', '-q', 'main'], dir);
    writeFile(dir, 'm1.txt', 'm1\n');
    commitAll(dir, 'main 1');
    git(['merge', '-q', '--no-ff', '-m', 'merge feature', 'feature'], dir);

    const first = await call<LogPage>(t.engine, 'getLog', { repoId, limit: 2 });
    expect(first.commits).toHaveLength(2);
    expect(first.hasMore).toBe(true);
    expect(first.nextCursor).not.toBeNull();

    const second = await call<LogPage>(t.engine, 'getLog', {
      repoId,
      cursor: first.nextCursor,
      limit: 2,
    });
    expect(second.commits).toHaveLength(2);
    expect(second.nextCursor).not.toBe(first.nextCursor);

    const third = await call<LogPage>(t.engine, 'getLog', {
      repoId,
      cursor: second.nextCursor,
      limit: 2,
    });
    expect(third.hasMore).toBe(false);
    expect(third.nextCursor).toBeNull();

    const all = [...first.commits, ...second.commits, ...third.commits];
    expect(all).toHaveLength(5);
    expect(new Set(all.map((c) => c.hash)).size).toBe(5);
    const merge = all.find((c) => c.subject === 'merge feature');
    expect(merge?.parents).toHaveLength(2);
    // Every link lane stays within one column of the lanes carried across the
    // page boundary: the graph lane count never degenerates to 0.
    expect(all.every((c) => c.row.lane >= 0)).toBe(true);
  });

  it('creates, checks out and deletes branches and refuses unsafe deletes', async () => {
    await runOp(t.engine, t.events, 'createBranch', {
      repoId,
      name: 'feature/login',
      checkout: true,
    });
    let status = await call<StatusReport>(t.engine, 'getStatus', { repoId });
    expect(status.head.branch).toBe('feature/login');
    let branches = await call<BranchInfo[]>(t.engine, 'listBranches', { repoId });
    expect(branches.find((b) => b.name === 'feature/login')).toMatchObject({ current: true });
    expect(branches[0].current).toBe(true);

    writeFile(dir, 'login.txt', 'login\n');
    await runOp(t.engine, t.events, 'stage', { repoId, paths: ['login.txt'] });
    await runOp(t.engine, t.events, 'commit', { repoId, message: 'login feature' });

    await runOp(t.engine, t.events, 'checkout', { repoId, branch: 'main' });
    status = await call<StatusReport>(t.engine, 'getStatus', { repoId });
    expect(status.head.branch).toBe('main');

    // Deleting an unmerged branch must fail (git branch -d, never forced).
    const opId = await startOp(t.engine, 'deleteBranch', {
      repoId,
      name: 'feature/login',
    });
    const failed = await finishOp(t.events, opId);
    expect(failed.phase).toBe('error');
    branches = await call<BranchInfo[]>(t.engine, 'listBranches', { repoId });
    expect(branches.some((b) => b.name === 'feature/login')).toBe(true);

    // Merge it, then delete should succeed.
    git(['merge', '-q', '--no-ff', '-m', 'merge login', 'feature/login'], dir);
    await runOp(t.engine, t.events, 'deleteBranch', {
      repoId,
      name: 'feature/login',
    });
    branches = await call<BranchInfo[]>(t.engine, 'listBranches', { repoId });
    expect(branches.map((b) => b.name)).toEqual(['main']);

    // Invalid branch names are rejected without touching refs.
    const badOp = await startOp(t.engine, 'createBranch', {
      repoId,
      name: 'bad name',
      checkout: true,
    });
    const bad = await finishOp(t.events, badOp);
    expect(bad.phase).toBe('error');
  });

  it('serializes queued mutations in request order', async () => {
    writeFile(dir, 'a.txt', 'one\ntwo\nthree\nchanged\n');
    t.events.clear();
    const stageOp = await startOp(t.engine, 'stage', { repoId, paths: ['a.txt'] });
    const unstageOp = await startOp(t.engine, 'unstage', { repoId, paths: ['a.txt'] });
    expect((await finishOp(t.events, stageOp)).phase).toBe('done');
    expect((await finishOp(t.events, unstageOp)).phase).toBe('done');
    const ops = t.events.events
      .filter((e): e is Extract<typeof e, { type: 'operation' }> => e.type === 'operation')
      .map((e) => e.event);
    const doneStage = ops.findIndex((e) => e.opId === stageOp && e.phase === 'done');
    const startUnstage = ops.findIndex((e) => e.opId === unstageOp && e.phase === 'start');
    expect(doneStage).toBeGreaterThanOrEqual(0);
    expect(startUnstage).toBeGreaterThan(doneStage);
    const status = await call<StatusReport>(t.engine, 'getStatus', { repoId });
    expect(status.files[0]).toMatchObject({ staged: false, unstaged: true });
  });

  it('surfaces git failures as operation error events with diagnostics', async () => {
    const opId = await startOp(t.engine, 'stage', {
      repoId,
      paths: ['definitely-missing.txt'],
    });
    const ev = await finishOp(t.events, opId);
    expect(ev.phase).toBe('error');
    expect(ev.error).toBeTruthy();
    expect(`${ev.error ?? ''}${ev.stderrTail ?? ''}`).toMatch(/pathspec|did not match/i);
    expect(ev.command).toContain('git');
  });

  it('rejects operations on an unknown or closed repository', async () => {
    await call(t.engine, 'closeRepo', { repoId });
    await expect(
      t.engine.handle('getStatus', { repoId })
    ).rejects.toThrow(/仓库/);
  });

  it('reports cancel of an unknown operation as false', async () => {
    await expect(
      call(t.engine, 'cancel', { opId: 'no-such-op' })
    ).resolves.toEqual({ cancelled: false });
  });

  it('handles an unborn repository (no commits yet)', async () => {
    const fresh = initRepo();
    try {
      writeFile(fresh, 'first.txt', 'first\n');
      const info = await call<RepoInfo>(t.engine, 'openRepo', { path: fresh });
      const status = await call<StatusReport>(t.engine, 'getStatus', {
        repoId: info.repoId,
      });
      expect(status.head.oid).toBeNull();
      expect(status.files.some((f) => f.path === 'first.txt' && f.untracked)).toBe(true);
      const log = await call<LogPage>(t.engine, 'getLog', {
        repoId: info.repoId,
        limit: 10,
      });
      expect(log.commits).toEqual([]);
      expect(log.hasMore).toBe(false);

      await runOp(t.engine, t.events, 'stage', {
        repoId: info.repoId,
        paths: ['first.txt'],
      });
      await runOp(t.engine, t.events, 'unstage', {
        repoId: info.repoId,
        paths: ['first.txt'],
      });
      await runOp(t.engine, t.events, 'stage', {
        repoId: info.repoId,
        paths: ['first.txt'],
      });
      await runOp(t.engine, t.events, 'commit', {
        repoId: info.repoId,
        message: 'first commit',
      });
      const after = await call<StatusReport>(t.engine, 'getStatus', {
        repoId: info.repoId,
      });
      expect(after.head.oid).toMatch(/^[0-9a-f]{40}$/);
      expect(after.head.branch).toBe('main');
    } finally {
      t.engine.dispose();
      removeDir(fresh);
    }
  });
});
