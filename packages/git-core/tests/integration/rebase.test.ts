import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type {
  RebasePlan,
  RebaseStep,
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
  writeFile,
  type TestEngine,
} from '../helpers';

describe('engine: interactive rebase', () => {
  let t: TestEngine;
  const dirs: string[] = [];

  beforeEach(() => {
    t = createTestEngine();
  });

  afterEach(() => {
    t.engine.dispose();
    for (const dir of dirs.splice(0)) removeDir(dir);
  });

  /** Four linear commits, each on its own file, so reordering never conflicts. */
  function linearRepo(): { dir: string; commits: string[] } {
    const dir = initRepo();
    dirs.push(dir);
    writeFile(dir, 'base.txt', 'base\n');
    const c1 = commitAll(dir, 'base commit');
    writeFile(dir, 'two.txt', 'two\n');
    const c2 = commitAll(dir, 'add two');
    writeFile(dir, 'three.txt', 'three\n');
    const c3 = commitAll(dir, 'add three');
    writeFile(dir, 'four.txt', 'four\n');
    const c4 = commitAll(dir, 'add four');
    return { dir, commits: [c1, c2, c3, c4] };
  }

  /** Two commits that both change a.txt, plus independent files for each commit. */
  function conflictRepo(): { dir: string; commits: string[] } {
    const dir = initRepo();
    dirs.push(dir);
    writeFile(dir, 'base.txt', 'base\n');
    writeFile(dir, 'a.txt', 'one\n');
    const c1 = commitAll(dir, 'base commit');
    writeFile(dir, 'a.txt', 'two\n');
    writeFile(dir, 'b.txt', 'b\n');
    const c2 = commitAll(dir, 'add two');
    writeFile(dir, 'a.txt', 'three\n');
    writeFile(dir, 'c.txt', 'c\n');
    const c3 = commitAll(dir, 'add three');
    return { dir, commits: [c1, c2, c3] };
  }

  async function open(dir: string): Promise<string> {
    const info = await call<RepoInfo>(t.engine, 'openRepo', { path: dir });
    return info.repoId;
  }

  function subjects(dir: string, range: string): string[] {
    return git(['log', '--reverse', '--format=%s', range], dir)
      .trim()
      .split('\n')
      .filter(Boolean);
  }

  function pick(hash: string): RebaseStep {
    return { hash, action: 'pick' };
  }

  async function failedRebase(
    repoId: string,
    params: Record<string, unknown>
  ): Promise<string> {
    const opId = await startOp(t.engine, 'startRebase', params);
    const event = await finishOp(t.events, opId);
    expect(event.phase).toBe('error');
    return event.error ?? '';
  }

  it('reads the replan range for a middle commit and for a root commit', async () => {
    const { dir, commits } = linearRepo();
    const repoId = await open(dir);
    const plan = await call<RebasePlan>(t.engine, 'getRebasePlan', {
      repoId,
      from: commits[1],
    });
    expect(plan.from).toBe(commits[1]);
    expect(plan.base).toBe(commits[0]);
    expect(plan.head).toBe(commits[3]);
    expect(plan.commits.map((c) => c.hash)).toEqual(commits.slice(1));
    expect(plan.commits.map((c) => c.subject)).toEqual([
      'add two',
      'add three',
      'add four',
    ]);
    expect(plan.commits[0].author).toBe('GitDesk Tester');
    expect(plan.commits[0].date).not.toBe('');
    expect(plan.commits[0].message).toContain('add two');

    const rootPlan = await call<RebasePlan>(t.engine, 'getRebasePlan', {
      repoId,
      from: commits[0],
    });
    expect(rootPlan.base).toBeNull();
    expect(rootPlan.commits.map((c) => c.hash)).toEqual(commits);
  });

  it('reorders commits and rewrites a commit message', async () => {
    const { dir, commits } = linearRepo();
    const repoId = await open(dir);
    const steps: RebaseStep[] = [
      pick(commits[2]),
      { hash: commits[1], action: 'reword', message: 'second rewritten' },
      pick(commits[3]),
    ];
    await runOp(t.engine, t.events, 'startRebase', {
      repoId,
      from: commits[1],
      head: commits[3],
      steps,
    });
    expect(subjects(dir, `${commits[0]}..HEAD`)).toEqual([
      'add three',
      'second rewritten',
      'add four',
    ]);
    expect(subjects(dir, `${commits[0]}..HEAD`)).not.toContain('add two');
    expect(git(['log', '-1', '--format=%s'], dir).trim()).toBe('add four');
  });

  it('squashes and fixups commits into one', async () => {
    const { dir, commits } = linearRepo();
    const repoId = await open(dir);
    await runOp(t.engine, t.events, 'startRebase', {
      repoId,
      from: commits[1],
      head: commits[3],
      steps: [
        pick(commits[1]),
        { hash: commits[2], action: 'squash' },
        { hash: commits[3], action: 'fixup' },
      ],
    });
    expect(subjects(dir, `${commits[0]}..HEAD`)).toHaveLength(1);
    expect(subjects(dir, `${commits[0]}..HEAD`)[0]).toContain('add two');
  });

  it('drops commits and rebases a root commit', async () => {
    const { dir, commits } = linearRepo();
    const repoId = await open(dir);
    await runOp(t.engine, t.events, 'startRebase', {
      repoId,
      from: commits[1],
      head: commits[3],
      steps: [
        pick(commits[1]),
        { hash: commits[2], action: 'drop' },
        pick(commits[3]),
      ],
    });
    expect(subjects(dir, `${commits[0]}..HEAD`)).toEqual(['add two', 'add four']);
    expect(git(['log', '--format=%s'], dir)).not.toContain('add three');

    const headBeforeRoot = git(['rev-parse', 'HEAD'], dir).trim();
    const rootPlan = await call<RebasePlan>(t.engine, 'getRebasePlan', {
      repoId,
      from: commits[0],
    });
    await runOp(t.engine, t.events, 'startRebase', {
      repoId,
      from: commits[0],
      head: headBeforeRoot,
      steps: rootPlan.commits.map((c) => pick(c.hash)),
    });
    expect(subjects(dir, 'HEAD')).toEqual(['base commit', 'add two', 'add four']);
    const status = await call<StatusReport>(t.engine, 'getStatus', { repoId });
    expect(status.operationInProgress).toBeUndefined();
    expect(status.files).toEqual([]);
  });

  it('rejects an empty todo, a first squash, and an empty reword message', async () => {
    const { dir, commits } = linearRepo();
    const repoId = await open(dir);
    const dropAllError = await failedRebase(repoId, {
      repoId,
      from: commits[1],
      head: commits[3],
      steps: commits.slice(1).map((hash) => ({ hash, action: 'drop' })),
    });
    expect(dropAllError).toContain('至少保留一个提交');

    const firstSquashError = await failedRebase(repoId, {
      repoId,
      from: commits[1],
      head: commits[3],
      steps: [
        { hash: commits[1], action: 'squash' },
        pick(commits[2]),
        pick(commits[3]),
      ],
    });
    expect(firstSquashError).toContain('第一个提交不能使用 squash 或 fixup');

    const emptyRewordError = await failedRebase(repoId, {
      repoId,
      from: commits[1],
      head: commits[3],
      steps: [
        pick(commits[1]),
        { hash: commits[2], action: 'reword', message: '   ' },
        pick(commits[3]),
      ],
    });
    expect(emptyRewordError).toContain('reword 提交信息不能为空');
    expect(git(['rev-parse', 'HEAD'], dir).trim()).toBe(commits[3]);
  });

  it('rejects invalid steps and a stale head before starting git', async () => {
    const { dir, commits } = linearRepo();
    const repoId = await open(dir);
    await expect(
      call(t.engine, 'startRebase', {
        repoId,
        from: commits[1],
        head: commits[3],
        steps: [],
      })
    ).rejects.toThrow('参数 steps 必须是非空数组');
    await expect(
      call(t.engine, 'startRebase', {
        repoId,
        from: commits[1],
        head: commits[3],
        steps: [{ hash: commits[1], action: 'unlink' }],
      })
    ).rejects.toThrow('不支持的变基操作');

    const staleError = await failedRebase(repoId, {
      repoId,
      from: commits[1],
      head: '0'.repeat(40),
      steps: commits.slice(1).map((hash) => pick(hash)),
    });
    expect(staleError).toContain('提交历史已变化，请重新打开交互式变基');
    expect(git(['rev-parse', 'HEAD'], dir).trim()).toBe(commits[3]);
  });

  it('resolves a reorder conflict and continues the rebase', async () => {
    const { dir, commits } = conflictRepo();
    const repoId = await open(dir);
    const opId = await startOp(t.engine, 'startRebase', {
      repoId,
      from: commits[1],
      head: commits[2],
      steps: [pick(commits[2]), pick(commits[1])],
    });
    const event = await finishOp(t.events, opId);
    expect(event.phase).toBe('error');

    const conflicted = await call<StatusReport>(t.engine, 'getStatus', { repoId });
    expect(conflicted.operationInProgress).toBe('rebase');
    expect(conflicted.files.find((f) => f.path === 'a.txt')?.conflicted).toBe(true);

    await runOp(t.engine, t.events, 'resolveConflict', {
      repoId,
      path: 'a.txt',
      resolution: 'ours',
    });
    await runOp(t.engine, t.events, 'continueOperation', { repoId });

    const status = await call<StatusReport>(t.engine, 'getStatus', { repoId });
    expect(status.operationInProgress).toBeUndefined();
    expect(status.files).toEqual([]);
    expect(git(['status', '--porcelain'], dir).trim()).toBe('');
    expect(subjects(dir, `${commits[0]}..HEAD`)).toEqual([
      'add three',
      'add two',
    ]);
    expect(git(['show', 'HEAD:a.txt'], dir)).toBe('two\n');
    expect(git(['show', 'HEAD:c.txt'], dir)).toBe('c\n');
  });

  it('aborts a conflicted rebase and restores the original head', async () => {
    const { dir, commits } = conflictRepo();
    const repoId = await open(dir);
    const opId = await startOp(t.engine, 'startRebase', {
      repoId,
      from: commits[1],
      head: commits[2],
      steps: [pick(commits[2]), pick(commits[1])],
    });
    const event = await finishOp(t.events, opId);
    expect(event.phase).toBe('error');

    await runOp(t.engine, t.events, 'abortOperation', { repoId });
    const status = await call<StatusReport>(t.engine, 'getStatus', { repoId });
    expect(status.operationInProgress).toBeUndefined();
    expect(status.files).toEqual([]);
    expect(git(['rev-parse', 'HEAD'], dir).trim()).toBe(commits[2]);
    expect(git(['status', '--porcelain'], dir).trim()).toBe('');
  });
});
