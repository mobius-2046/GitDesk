import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import type { RepoInfo, StashEntry, StatusReport } from '../../src/index';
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

describe('engine: stash management', () => {
  let t: TestEngine;
  const dirs: string[] = [];

  beforeEach(() => {
    t = createTestEngine();
  });

  afterEach(() => {
    t.engine.dispose();
    for (const dir of dirs.splice(0)) removeDir(dir);
  });

  function baseRepo(): string {
    const dir = initRepo();
    dirs.push(dir);
    writeFile(dir, 'a.txt', 'base\n');
    commitAll(dir, 'base');
    return dir;
  }

  async function open(dir: string): Promise<string> {
    const info = await call<RepoInfo>(t.engine, 'openRepo', { path: dir });
    return info.repoId;
  }

  async function stashes(repoId: string): Promise<StashEntry[]> {
    return call<StashEntry[]>(t.engine, 'listStashes', { repoId });
  }

  async function status(repoId: string): Promise<StatusReport> {
    return call<StatusReport>(t.engine, 'getStatus', { repoId });
  }

  it('stashes tracked changes with a message and applies them without dropping', async () => {
    const dir = baseRepo();
    writeFile(dir, 'a.txt', 'work in progress\n');
    const repoId = await open(dir);
    expect(await stashes(repoId)).toEqual([]);

    await runOp(t.engine, t.events, 'createStash', {
      repoId,
      message: 'work in progress',
      includeUntracked: false,
    });
    expect((await status(repoId)).files).toHaveLength(0);
    const list = await stashes(repoId);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      index: 0,
      ref: 'stash@{0}',
      branch: 'main',
      message: 'work in progress',
    });
    expect(list[0].hash).toMatch(/^[0-9a-f]{40}$/);
    expect(list[0].date).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    await runOp(t.engine, t.events, 'applyStash', { repoId, index: 0 });
    const applied = (await status(repoId)).files.find((f) => f.path === 'a.txt');
    expect(applied?.unstaged).toBe(true);
    expect(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8')).toBe('work in progress\n');
    expect(await stashes(repoId)).toHaveLength(1);
  });

  it('pops a stash with git default message and removes it from the list', async () => {
    const dir = baseRepo();
    writeFile(dir, 'a.txt', 'changed\n');
    const repoId = await open(dir);

    await runOp(t.engine, t.events, 'createStash', { repoId });
    const list = await stashes(repoId);
    expect(list).toHaveLength(1);
    expect(list[0].branch).toBe('main');
    expect(list[0].message.startsWith('WIP: ')).toBe(true);

    await runOp(t.engine, t.events, 'popStash', { repoId, index: 0 });
    expect(await stashes(repoId)).toEqual([]);
    expect((await status(repoId)).files.find((f) => f.path === 'a.txt')?.unstaged).toBe(true);
    expect(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8')).toBe('changed\n');
  });

  it('includes untracked files only when requested', async () => {
    const dir = baseRepo();
    writeFile(dir, 'new.txt', 'untracked\n');
    const repoId = await open(dir);

    const failedId = await startOp(t.engine, 'createStash', { repoId });
    const failed = await finishOp(t.events, failedId);
    expect(failed.phase).toBe('error');
    expect(failed.error).toContain('包含未跟踪文件');
    expect(await stashes(repoId)).toEqual([]);

    await runOp(t.engine, t.events, 'createStash', { repoId, includeUntracked: true });
    expect((await status(repoId)).files).toHaveLength(0);
    expect(fs.existsSync(path.join(dir, 'new.txt'))).toBe(false);
    expect(await stashes(repoId)).toHaveLength(1);

    await runOp(t.engine, t.events, 'applyStash', { repoId, index: 0 });
    expect(fs.readFileSync(path.join(dir, 'new.txt'), 'utf8')).toBe('untracked\n');
  });

  it('rejects creating a stash without local changes and invalid indexes', async () => {
    const dir = baseRepo();
    const repoId = await open(dir);

    const failedId = await startOp(t.engine, 'createStash', { repoId, message: 'empty' });
    const failed = await finishOp(t.events, failedId);
    expect(failed.phase).toBe('error');
    expect(failed.error).toContain('没有可暂存的本地修改');
    expect(await stashes(repoId)).toEqual([]);

    await expect(
      call(t.engine, 'applyStash', { repoId, index: -1 })
    ).rejects.toThrow('index 必须是非负整数');
    await expect(
      call(t.engine, 'dropStash', { repoId, index: 1.5 })
    ).rejects.toThrow('index 必须是非负整数');
  });

  it('reports conflicts when applying a stash and keeps the stash entry', async () => {
    const dir = baseRepo();
    writeFile(dir, 'a.txt', 'stashed version\n');
    const repoId = await open(dir);
    await runOp(t.engine, t.events, 'createStash', { repoId, message: 'conflicting work' });

    writeFile(dir, 'a.txt', 'committed on main\n');
    commitAll(dir, 'main changed the same file');
    await runOp(t.engine, t.events, 'applyStash', { repoId, index: 0 });

    const conflicted = (await status(repoId)).files.find((f) => f.path === 'a.txt');
    expect(conflicted?.conflicted).toBe(true);
    expect(await stashes(repoId)).toHaveLength(1);

    await runOp(t.engine, t.events, 'resolveConflict', {
      repoId,
      path: 'a.txt',
      resolution: 'ours',
    });
    expect((await status(repoId)).files.some((f) => f.conflicted)).toBe(false);
    expect(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8').trim()).toBe('committed on main');
    expect(await stashes(repoId)).toHaveLength(1);
  });

  it('fails without touching the worktree when applying would overwrite local changes', async () => {
    const dir = baseRepo();
    writeFile(dir, 'a.txt', 'stashed version\n');
    const repoId = await open(dir);
    await runOp(t.engine, t.events, 'createStash', { repoId, message: 'saved work' });
    writeFile(dir, 'a.txt', 'local uncommitted version\n');

    const failedId = await startOp(t.engine, 'applyStash', { repoId, index: 0 });
    const failed = await finishOp(t.events, failedId);
    expect(failed.phase).toBe('error');
    expect(failed.error).toContain('无法应用 stash@{0}');
    expect(failed.stderrTail).toContain('would be overwritten');
    expect(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8')).toBe('local uncommitted version\n');
    expect(await stashes(repoId)).toHaveLength(1);
  });

  it('lists stashes newest first and drops one by index', async () => {
    const dir = baseRepo();
    const repoId = await open(dir);
    writeFile(dir, 'a.txt', 'first\n');
    await runOp(t.engine, t.events, 'createStash', { repoId, message: 'first stash' });
    writeFile(dir, 'a.txt', 'second\n');
    await runOp(t.engine, t.events, 'createStash', { repoId, message: 'second stash' });

    const list = await stashes(repoId);
    expect(list.map((s) => [s.index, s.message])).toEqual([
      [0, 'second stash'],
      [1, 'first stash'],
    ]);
    expect(git(['stash', 'list', '--format=%gd'], dir).trim().split('\n')).toEqual([
      'stash@{0}',
      'stash@{1}',
    ]);

    await runOp(t.engine, t.events, 'dropStash', { repoId, index: 0 });
    const remaining = await stashes(repoId);
    expect(remaining.map((s) => s.message)).toEqual(['first stash']);
    expect(remaining[0].index).toBe(0);
  });
});
