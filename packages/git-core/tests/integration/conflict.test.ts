import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import type { ConflictInfo, RepoInfo, StatusReport } from '../../src/index';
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

describe('engine: conflict resolution and in-progress operations', () => {
  let t: TestEngine;
  const dirs: string[] = [];

  beforeEach(() => {
    t = createTestEngine();
  });

  afterEach(() => {
    t.engine.dispose();
    for (const dir of dirs.splice(0)) removeDir(dir);
  });

  async function open(dir: string): Promise<string> {
    const info = await call<RepoInfo>(t.engine, 'openRepo', { path: dir });
    return info.repoId;
  }

  function baseRepo(): string {
    const dir = initRepo();
    dirs.push(dir);
    writeFile(dir, 'a.txt', 'base\n');
    writeFile(dir, 'keep.txt', 'keep\n');
    commitAll(dir, 'base');
    return dir;
  }

  function mergeConflict(): string {
    const dir = baseRepo();
    git(['checkout', '-q', '-b', 'feature'], dir);
    writeFile(dir, 'a.txt', 'theirs\n');
    commitAll(dir, 'feature change');
    git(['checkout', '-q', 'main'], dir);
    writeFile(dir, 'a.txt', 'ours\n');
    commitAll(dir, 'main change');
    expect(() => git(['merge', 'feature'], dir)).toThrow();
    return dir;
  }

  async function conflictOf(repoId: string, filePath: string): Promise<ConflictInfo> {
    return call<ConflictInfo>(t.engine, 'getConflict', { repoId, path: filePath });
  }

  it('exposes the conflict and resolves it by ours before continuing the merge', async () => {
    const dir = mergeConflict();
    const repoId = await open(dir);
    const status = await call<StatusReport>(t.engine, 'getStatus', { repoId });
    expect(status.operationInProgress).toBe('merge');
    expect(status.files.find((f) => f.path === 'a.txt')?.conflicted).toBe(true);

    const conflict = await conflictOf(repoId, 'a.txt');
    expect(conflict.conflicted).toBe(true);
    expect(conflict.operation).toBe('merge');
    expect(conflict.exists).toBe(true);
    expect(conflict.hasBase && conflict.hasOurs && conflict.hasTheirs).toBe(true);
    expect(conflict.content).toContain('<<<<<<<');
    expect(conflict.content).toContain('ours');
    expect(conflict.content).toContain('theirs');

    // Continuing with unresolved paths must fail and keep the merge alive.
    const failedId = await startOp(t.engine, 'continueOperation', { repoId });
    const failed = await finishOp(t.events, failedId);
    expect(failed.phase).toBe('error');
    expect(failed.error).toContain('未解决');

    await runOp(t.engine, t.events, 'resolveConflict', {
      repoId,
      path: 'a.txt',
      resolution: 'ours',
    });
    const resolved = await conflictOf(repoId, 'a.txt');
    expect(resolved.conflicted).toBe(false);
    expect(resolved.content).toBe('ours');
    const midway = await call<StatusReport>(t.engine, 'getStatus', { repoId });
    expect(midway.operationInProgress).toBe('merge');
    expect(midway.files.some((f) => f.conflicted)).toBe(false);

    await runOp(t.engine, t.events, 'continueOperation', { repoId });
    const done = await call<StatusReport>(t.engine, 'getStatus', { repoId });
    expect(done.operationInProgress).toBeUndefined();
    expect(done.files).toHaveLength(0);
    expect(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8')).toBe('ours\n');
    expect(git(['log', '-1', '--pretty=%s'], dir).trim()).toBe("Merge branch 'feature'");
    expect(git(['log', '-1', '--pretty=%P'], dir).trim().split(' ')).toHaveLength(2);
  });

  it('keeps the chosen side, and abort restores the pre-merge worktree and index', async () => {
    const dir = mergeConflict();
    const repoId = await open(dir);
    await runOp(t.engine, t.events, 'resolveConflict', {
      repoId,
      path: 'a.txt',
      resolution: 'theirs',
    });
    let conflict = await conflictOf(repoId, 'a.txt');
    expect(conflict.conflicted).toBe(false);
    expect(conflict.content).toBe('theirs');
    expect(git(['show', ':0:a.txt'], dir)).toBe('theirs\n');

    await runOp(t.engine, t.events, 'abortOperation', { repoId });
    const status = await call<StatusReport>(t.engine, 'getStatus', { repoId });
    expect(status.operationInProgress).toBeUndefined();
    expect(status.files).toHaveLength(0);
    expect(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8')).toBe('ours\n');
    expect(git(['status', '--porcelain'], dir)).toBe('');
  });

  it('keeps both sides by union merge and finishes the merge commit', async () => {
    const dir = mergeConflict();
    const repoId = await open(dir);
    await runOp(t.engine, t.events, 'resolveConflict', {
      repoId,
      path: 'a.txt',
      resolution: 'both',
    });
    const conflict = await conflictOf(repoId, 'a.txt');
    expect(conflict.conflicted).toBe(false);
    expect(conflict.content).toContain('ours');
    expect(conflict.content).toContain('theirs');
    expect(conflict.content).not.toContain('<<<<<<<');

    await runOp(t.engine, t.events, 'continueOperation', { repoId });
    expect(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8')).toContain('ours');
    expect(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8')).toContain('theirs');
    expect(git(['log', '-1', '--pretty=%s'], dir).trim()).toBe("Merge branch 'feature'");
  });

  it('marks a manually edited file as resolved and commits it', async () => {
    const dir = mergeConflict();
    const repoId = await open(dir);
    writeFile(dir, 'a.txt', 'manually resolved\n');
    await runOp(t.engine, t.events, 'resolveConflict', {
      repoId,
      path: 'a.txt',
      resolution: 'mark-resolved',
    });
    const conflict = await conflictOf(repoId, 'a.txt');
    expect(conflict.conflicted).toBe(false);
    expect(conflict.content).toBe('manually resolved');

    await runOp(t.engine, t.events, 'continueOperation', { repoId });
    expect(git(['show', 'HEAD:a.txt'], dir)).toBe('manually resolved\n');
    expect(git(['show', 'HEAD:keep.txt'], dir)).toBe('keep\n');
    expect(git(['status', '--porcelain'], dir)).toBe('');
  });

  it('unions an add/add conflict that has no base stage', async () => {
    const dir = initRepo();
    dirs.push(dir);
    writeFile(dir, 'keep.txt', 'keep\n');
    commitAll(dir, 'base');
    git(['checkout', '-q', '-b', 'feature'], dir);
    writeFile(dir, 'both.txt', 'feature version\n');
    commitAll(dir, 'add feature file');
    git(['checkout', '-q', 'main'], dir);
    writeFile(dir, 'both.txt', 'main version\n');
    commitAll(dir, 'add main file');
    expect(() => git(['merge', 'feature'], dir)).toThrow();

    const repoId = await open(dir);
    const before = await conflictOf(repoId, 'both.txt');
    expect(before.conflicted).toBe(true);
    expect(before.hasBase).toBe(false);
    expect(before.hasOurs && before.hasTheirs).toBe(true);

    await runOp(t.engine, t.events, 'resolveConflict', {
      repoId,
      path: 'both.txt',
      resolution: 'both',
    });
    const content = fs.readFileSync(path.join(dir, 'both.txt'), 'utf8');
    expect(content).toContain('feature version');
    expect(content).toContain('main version');
    await runOp(t.engine, t.events, 'continueOperation', { repoId });
    expect(git(['log', '-1', '--pretty=%s'], dir).trim()).toBe("Merge branch 'feature'");
  });

  it('resolves a rebase conflict and continues the rebase', async () => {
    const dir = baseRepo();
    git(['checkout', '-q', '-b', 'feature'], dir);
    writeFile(dir, 'a.txt', 'feature\n');
    commitAll(dir, 'feature change');
    git(['checkout', '-q', 'main'], dir);
    writeFile(dir, 'a.txt', 'main\n');
    commitAll(dir, 'main change');
    git(['checkout', '-q', 'feature'], dir);
    expect(() => git(['rebase', 'main'], dir)).toThrow();

    const repoId = await open(dir);
    const status = await call<StatusReport>(t.engine, 'getStatus', { repoId });
    expect(status.operationInProgress).toBe('rebase');
    const conflict = await conflictOf(repoId, 'a.txt');
    expect(conflict.operation).toBe('rebase');
    expect(conflict.hasOurs && conflict.hasTheirs).toBe(true);

    await runOp(t.engine, t.events, 'resolveConflict', {
      repoId,
      path: 'a.txt',
      resolution: 'theirs',
    });
    await runOp(t.engine, t.events, 'continueOperation', { repoId });
    const done = await call<StatusReport>(t.engine, 'getStatus', { repoId });
    expect(done.operationInProgress).toBeUndefined();
    expect(done.files).toHaveLength(0);
    expect(git(['branch', '--show-current'], dir).trim()).toBe('feature');
    expect(git(['show', 'HEAD:a.txt'], dir)).toBe('feature\n');
    expect(git(['log', '-1', '--pretty=%s'], dir).trim()).toBe('feature change');
  });

  it('resolves a cherry-pick conflict and continues it', async () => {
    const dir = baseRepo();
    git(['checkout', '-q', '-b', 'feature'], dir);
    writeFile(dir, 'a.txt', 'feature pick\n');
    commitAll(dir, 'feature pick');
    const pick = git(['rev-parse', 'HEAD'], dir).trim();
    git(['checkout', '-q', 'main'], dir);
    writeFile(dir, 'a.txt', 'main later\n');
    commitAll(dir, 'main later');
    expect(() => git(['cherry-pick', pick], dir)).toThrow();

    const repoId = await open(dir);
    const status = await call<StatusReport>(t.engine, 'getStatus', { repoId });
    expect(status.operationInProgress).toBe('cherry-pick');
    const conflict = await conflictOf(repoId, 'a.txt');
    expect(conflict.operation).toBe('cherry-pick');
    expect(conflict.hasTheirs).toBe(true);

    await runOp(t.engine, t.events, 'resolveConflict', {
      repoId,
      path: 'a.txt',
      resolution: 'theirs',
    });
    await runOp(t.engine, t.events, 'continueOperation', { repoId });
    expect(git(['rev-parse', '--abbrev-ref', 'HEAD'], dir).trim()).toBe('main');
    expect(git(['log', '-1', '--pretty=%s'], dir).trim()).toBe('feature pick');
    expect(git(['show', 'HEAD:a.txt'], dir)).toBe('feature pick\n');
  });

  it('reports binary conflicts without text and refuses the union merge', async () => {
    const dir = initRepo();
    dirs.push(dir);
    fs.writeFileSync(path.join(dir, 'bin.dat'), Buffer.from([0, 1, 2, 3]));
    commitAll(dir, 'base bin');
    git(['checkout', '-q', '-b', 'feature'], dir);
    fs.writeFileSync(path.join(dir, 'bin.dat'), Buffer.from([0, 4, 5, 6]));
    commitAll(dir, 'feature bin');
    git(['checkout', '-q', 'main'], dir);
    fs.writeFileSync(path.join(dir, 'bin.dat'), Buffer.from([0, 7, 8, 9]));
    commitAll(dir, 'main bin');
    expect(() => git(['merge', 'feature'], dir)).toThrow();

    const repoId = await open(dir);
    const conflict = await conflictOf(repoId, 'bin.dat');
    expect(conflict.conflicted).toBe(true);
    expect(conflict.binary).toBe(true);
    expect(conflict.content).toBe('');

    const opId = await startOp(t.engine, 'resolveConflict', {
      repoId,
      path: 'bin.dat',
      resolution: 'both',
    });
    const event = await finishOp(t.events, opId);
    expect(event.phase).toBe('error');
    expect(event.error).toContain('二进制');
  });

  it('rejects unsafe paths and unknown resolutions before starting an operation', async () => {
    const dir = mergeConflict();
    const repoId = await open(dir);
    await expect(
      t.engine.handle('getConflict', { repoId, path: '../outside.txt' })
    ).rejects.toThrow(/非法/);
    await expect(
      t.engine.handle('getConflict', { repoId, path: '.git/config' })
    ).rejects.toThrow(/非法/);
    await expect(
      t.engine.handle('resolveConflict', { repoId, path: 'a.txt', resolution: 'nope' })
    ).rejects.toThrow(/不支持的冲突解决方式/);
    expect(t.events.events.some((e) => e.type === 'operation')).toBe(false);
  });

  it('fails continue and abort when nothing is in progress', async () => {
    const dir = baseRepo();
    const repoId = await open(dir);
    for (const method of ['continueOperation', 'abortOperation']) {
      const opId = await startOp(t.engine, method, { repoId });
      const event = await finishOp(t.events, opId);
      expect(event.phase).toBe('error');
      expect(event.error).toContain('当前没有进行中的');
    }
  });
});
