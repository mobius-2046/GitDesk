import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import type { LogPage, RepoInfo, StatusReport } from '../../src/index';
import {
  call,
  commitAll,
  configureUser,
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

/**
 * Remote workflow tests run against a local bare repository (no network,
 * no credentials): origin -> push -u -> clone -> fetch/pull/push.
 */
describe('engine: remotes', () => {
  let t: TestEngine;
  let bare: string;
  let dirA: string;
  let holderB: string;
  let dirB: string;
  let repoA: string;
  let repoB: string;

  beforeEach(async () => {
    t = createTestEngine();
    bare = tempDir('gitdesk-bare-');
    git(['init', '--bare', '-q', '-b', 'main'], bare);

    dirA = initRepo('main');
    writeFile(dirA, 'a.txt', 'one\n');
    commitAll(dirA, 'initial');
    git(['remote', 'add', 'origin', bare], dirA);
    repoA = (await call<RepoInfo>(t.engine, 'openRepo', { path: dirA })).repoId;
    await runOp(t.engine, t.events, 'push', { repoId: repoA, setUpstream: true });

    holderB = tempDir('gitdesk-clone-');
    dirB = path.join(holderB, 'work');
    git(['clone', '-q', bare, dirB], holderB);
    configureUser(dirB);
    repoB = (await call<RepoInfo>(t.engine, 'openRepo', { path: dirB })).repoId;
  });

  afterEach(() => {
    t.engine.dispose();
    removeDir(bare);
    removeDir(dirA);
    removeDir(holderB);
  });

  it('sets upstream on first push, fetches, and fast-forwards on pull', async () => {
    let status = await call<StatusReport>(t.engine, 'getStatus', { repoId: repoA });
    expect(status.upstream).toEqual({ name: 'origin/main', ahead: 0, behind: 0 });

    writeFile(dirB, 'b.txt', 'from b\n');
    await runOp(t.engine, t.events, 'stage', { repoId: repoB, paths: ['b.txt'] });
    await runOp(t.engine, t.events, 'commit', { repoId: repoB, message: 'work from b' });
    await runOp(t.engine, t.events, 'push', { repoId: repoB, setUpstream: false });

    await runOp(t.engine, t.events, 'fetch', { repoId: repoA });
    status = await call<StatusReport>(t.engine, 'getStatus', { repoId: repoA });
    expect(status.upstream).toEqual({ name: 'origin/main', ahead: 0, behind: 1 });

    await runOp(t.engine, t.events, 'pull', { repoId: repoA, mode: 'ff-only' });
    status = await call<StatusReport>(t.engine, 'getStatus', { repoId: repoA });
    expect(status.upstream).toEqual({ name: 'origin/main', ahead: 0, behind: 0 });
    expect(fs.readFileSync(path.join(dirA, 'b.txt'), 'utf8').replace(/\r\n/g, '\n')).toBe(
      'from b\n'
    );
    const log = await call<LogPage>(t.engine, 'getLog', { repoId: repoA, limit: 5 });
    expect(log.commits[0].subject).toBe('work from b');
  }, 60000);

  it('refuses a diverged fast-forward pull and merges it in merge mode', async () => {
    // Remote moves ahead.
    writeFile(dirB, 'b.txt', 'b\n');
    await runOp(t.engine, t.events, 'stage', { repoId: repoB, paths: ['b.txt'] });
    await runOp(t.engine, t.events, 'commit', { repoId: repoB, message: 'remote work' });
    await runOp(t.engine, t.events, 'push', { repoId: repoB, setUpstream: false });

    // Local A commits without pulling.
    writeFile(dirA, 'a.txt', 'local\n');
    await runOp(t.engine, t.events, 'stage', { repoId: repoA, paths: ['a.txt'] });
    await runOp(t.engine, t.events, 'commit', { repoId: repoA, message: 'local work' });

    const ffOp = await startOp(t.engine, 'pull', { repoId: repoA, mode: 'ff-only' });
    const ff = await finishOp(t.events, ffOp);
    expect(ff.phase).toBe('error');

    let status = await call<StatusReport>(t.engine, 'getStatus', { repoId: repoA });
    expect(status.head.branch).toBe('main');
    expect(status.upstream).toEqual({ name: 'origin/main', ahead: 1, behind: 1 });
    expect(fs.readFileSync(path.join(dirA, 'a.txt'), 'utf8').replace(/\r\n/g, '\n')).toBe(
      'local\n'
    );

    await runOp(t.engine, t.events, 'pull', { repoId: repoA, mode: 'merge' });
    status = await call<StatusReport>(t.engine, 'getStatus', { repoId: repoA });
    expect(status.upstream).toEqual({ name: 'origin/main', ahead: 2, behind: 0 });
    const log = await call<LogPage>(t.engine, 'getLog', { repoId: repoA, limit: 5 });
    expect(log.commits[0].subject).toMatch(/^Merge/);
    expect(log.commits[0].parents).toHaveLength(2);
    expect(fs.existsSync(path.join(dirA, 'b.txt'))).toBe(true);

    await runOp(t.engine, t.events, 'push', { repoId: repoA, setUpstream: false });
    const bareHead = git(['log', '-1', '--format=%s', 'main'], bare).trim();
    expect(bareHead).toMatch(/^Merge/);
  }, 60000);

  it('rebases local commits onto the upstream in rebase mode', async () => {
    // Remote moves ahead.
    writeFile(dirB, 'b.txt', 'remote\n');
    await runOp(t.engine, t.events, 'stage', { repoId: repoB, paths: ['b.txt'] });
    await runOp(t.engine, t.events, 'commit', { repoId: repoB, message: 'remote work' });
    await runOp(t.engine, t.events, 'push', { repoId: repoB, setUpstream: false });
    const remoteCommit = git(['rev-parse', 'HEAD'], dirB).trim();

    // Local A commits without pulling, creating a divergence.
    writeFile(dirA, 'a.txt', 'one\nlocal\n');
    await runOp(t.engine, t.events, 'stage', { repoId: repoA, paths: ['a.txt'] });
    await runOp(t.engine, t.events, 'commit', { repoId: repoA, message: 'local work' });
    const localBefore = git(['rev-parse', 'HEAD'], dirA).trim();

    await runOp(t.engine, t.events, 'pull', { repoId: repoA, mode: 'rebase' });

    const status = await call<StatusReport>(t.engine, 'getStatus', { repoId: repoA });
    expect(status.head.branch).toBe('main');
    expect(status.upstream).toEqual({ name: 'origin/main', ahead: 1, behind: 0 });
    expect(status.operationInProgress).toBeUndefined();

    // The local commit was replayed on top of the remote commit: linear history, no merge commit.
    const log = await call<LogPage>(t.engine, 'getLog', { repoId: repoA, limit: 5 });
    expect(log.commits[0].subject).toBe('local work');
    expect(log.commits[0].parents).toEqual([remoteCommit]);
    expect(log.commits[1].hash).toBe(remoteCommit);
    expect(git(['rev-parse', 'HEAD'], dirA).trim()).not.toBe(localBefore);
    expect(git(['rev-list', '--count', 'HEAD'], dirA).trim()).toBe('3');
    expect(fs.readFileSync(path.join(dirA, 'a.txt'), 'utf8').replace(/\r\n/g, '\n')).toBe(
      'one\nlocal\n'
    );
    expect(fs.existsSync(path.join(dirA, 'b.txt'))).toBe(true);
  }, 60000);

  it('rejects an unknown pull mode without starting an operation', async () => {
    await expect(
      call(t.engine, 'pull', { repoId: repoA, mode: 'bogus' })
    ).rejects.toThrow(/不支持的拉取方式/);
  });

  it('requires setUpstream when a new branch has no upstream', async () => {
    await runOp(t.engine, t.events, 'createBranch', {
      repoId: repoA,
      name: 'topic',
      checkout: true,
    });
    const noUpstream = await startOp(t.engine, 'push', {
      repoId: repoA,
      setUpstream: false,
    });
    const failed = await finishOp(t.events, noUpstream);
    expect(failed.phase).toBe('error');

    await runOp(t.engine, t.events, 'push', { repoId: repoA, setUpstream: true });
    const status = await call<StatusReport>(t.engine, 'getStatus', { repoId: repoA });
    expect(status.upstream).toEqual({ name: 'origin/topic', ahead: 0, behind: 0 });
  }, 60000);
});
