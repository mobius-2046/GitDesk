import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DiffResult, RepoInfo, StatusReport } from '../../src/index';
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

describe('engine: line and hunk staging', () => {
  let t: TestEngine;
  const dirs: string[] = [];

  beforeEach(() => {
    t = createTestEngine();
  });

  afterEach(() => {
    t.engine.dispose();
    for (const dir of dirs.splice(0)) removeDir(dir);
  });

  function repoWith(content: string): string {
    const dir = initRepo();
    dirs.push(dir);
    writeFile(dir, 'a.txt', content);
    commitAll(dir, 'base');
    return dir;
  }

  async function open(dir: string): Promise<string> {
    const info = await call<RepoInfo>(t.engine, 'openRepo', { path: dir });
    return info.repoId;
  }

  function indexContent(dir: string): string {
    return git(['show', ':a.txt'], dir);
  }

  function lineIndex(diff: DiffResult, hunk: number, type: 'add' | 'del', text: string): number {
    const found = diff.hunks[hunk].lines.findIndex((l) => l.type === type && l.text === text);
    if (found < 0) throw new Error(`line not found in diff: ${type} ${text}`);
    return found;
  }

  it('stages only the selected addition from a hunk', async () => {
    const dir = repoWith('one\ntwo\nthree\nfour\nfive\n');
    writeFile(dir, 'a.txt', 'one\nTWO\nthree\nFOUR\nfive\n');
    const repoId = await open(dir);
    const diff = await call<DiffResult>(t.engine, 'getDiff', {
      repoId,
      path: 'a.txt',
      staged: false,
    });
    expect(diff.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(diff.hunks).toHaveLength(1);
    const hunk = diff.hunks[0];
    const two = lineIndex(diff, 0, 'add', 'TWO');
    // Select the +TWO line and leave -two, -four and +FOUR unstaged.
    expect(hunk.lines[two].type).toBe('add');

    await runOp(t.engine, t.events, 'stageHunks', {
      repoId,
      path: 'a.txt',
      fingerprint: diff.fingerprint,
      selections: [{ hunk: 0, lines: [two] }],
    });
    expect(indexContent(dir)).toBe('one\ntwo\nTWO\nthree\nfour\nfive\n');
    const status = await call<StatusReport>(t.engine, 'getStatus', { repoId });
    expect(status.files.find((f) => f.path === 'a.txt')).toMatchObject({
      staged: true,
      unstaged: true,
    });
  });

  it('stages a whole hunk while leaving other hunks unstaged', async () => {
    const lines = Array.from({ length: 12 }, (_, i) => `line${i + 1}`);
    const dir = repoWith(`${lines.join('\n')}\n`);
    const changed = [...lines];
    changed[1] = 'TWO';
    changed[11] = 'TWELVE';
    writeFile(dir, 'a.txt', `${changed.join('\n')}\n`);
    const repoId = await open(dir);
    const diff = await call<DiffResult>(t.engine, 'getDiff', {
      repoId,
      path: 'a.txt',
      staged: false,
    });
    expect(diff.hunks).toHaveLength(2);

    await runOp(t.engine, t.events, 'stageHunks', {
      repoId,
      path: 'a.txt',
      fingerprint: diff.fingerprint,
      selections: [{ hunk: 1 }],
    });
    const expected = [...lines];
    expected[11] = 'TWELVE';
    expect(indexContent(dir)).toBe(`${expected.join('\n')}\n`);
  });

  it('unstages only the selected addition from the index', async () => {
    const dir = repoWith('one\nthree\nfive\nseven\nnine\n');
    writeFile(dir, 'a.txt', 'one\ntwo\nthree\nfour\nfive\nseven\nnine\n');
    git(['add', 'a.txt'], dir);
    const repoId = await open(dir);
    const stagedDiff = await call<DiffResult>(t.engine, 'getDiff', {
      repoId,
      path: 'a.txt',
      staged: true,
    });
    expect(stagedDiff.hunks).toHaveLength(1);
    const two = lineIndex(stagedDiff, 0, 'add', 'two');

    await runOp(t.engine, t.events, 'unstageHunks', {
      repoId,
      path: 'a.txt',
      fingerprint: stagedDiff.fingerprint,
      selections: [{ hunk: 0, lines: [two] }],
    });
    expect(indexContent(dir)).toBe('one\nthree\nfour\nfive\nseven\nnine\n');
    const staged = await call<DiffResult>(t.engine, 'getDiff', {
      repoId,
      path: 'a.txt',
      staged: true,
    });
    expect(staged.hunks.flatMap((h) => h.lines).filter((l) => l.type === 'add').map((l) => l.text))
      .toEqual(['four']);
  });

  it('rejects a stale fingerprint without changing the index', async () => {
    const dir = repoWith('one\ntwo\nthree\n');
    writeFile(dir, 'a.txt', 'one\nTWO\nthree\n');
    const repoId = await open(dir);
    const diff = await call<DiffResult>(t.engine, 'getDiff', {
      repoId,
      path: 'a.txt',
      staged: false,
    });
    const two = lineIndex(diff, 0, 'add', 'TWO');
    writeFile(dir, 'a.txt', 'one\nTWO\nTHREE\n');

    const opId = await startOp(t.engine, 'stageHunks', {
      repoId,
      path: 'a.txt',
      fingerprint: diff.fingerprint,
      selections: [{ hunk: 0, lines: [two] }],
    });
    const event = await finishOp(t.events, opId);
    expect(event.phase).toBe('error');
    expect(event.error).toContain('差异已变化');
    expect(indexContent(dir)).toBe('one\ntwo\nthree\n');
  });

  it('validates paths and selections before starting an operation', async () => {
    const dir = repoWith('one\n');
    const repoId = await open(dir);
    await expect(
      t.engine.handle('stageHunks', {
        repoId,
        path: '../a.txt',
        fingerprint: 'x',
        selections: [{ hunk: 0 }],
      })
    ).rejects.toThrow(/非法的文件路径/);
    await expect(
      t.engine.handle('stageHunks', {
        repoId,
        path: 'a.txt',
        fingerprint: 'x',
        selections: [],
      })
    ).rejects.toThrow(/selections/);
    expect(t.events.events.filter((e) => e.type === 'operation')).toHaveLength(0);
  });
});
