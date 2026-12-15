/**
 * Performance benchmark for @gitdesk/git-core.
 *
 * Runs the same engine methods the desktop UI calls against a generated
 * 20,000-commit / 5,000-file repository (50 modified tracked files, 100
 * untracked files) and fails the process when a budget is exceeded.
 *
 *   pnpm --filter @gitdesk/git-core bench
 *   GITDESK_BENCH_FRESH=1 pnpm --filter @gitdesk/git-core bench   # regenerate repo
 *
 * Budgets (see README "性能预算"):
 *  - openRepo (cold)                      <= 300 ms
 *  - getStatus (5k files)                 <= 400 ms
 *  - getLog 500 commits (first page)      <= 300 ms
 *  - getLog next 500 commits              <= 300 ms
 *  - getDiff (one modified file)          <= 200 ms
 *  - first interactive (open+status+log)  <= 1000 ms
 */
import { performance } from 'node:perf_hooks';
import { createEngine } from '../src/index';
import type { DiffResult, LogPage, RepoInfo, StatusReport } from '../src/index';
import { DEFAULT_SPEC, ensureBenchRepo, trackedPathForBench } from './gen-repo';

const BUDGETS = {
  openRepoMs: 300,
  statusMs: 400,
  logPageMs: 300,
  nextPageMs: 300,
  diffMs: 200,
  firstInteractiveMs: 1000,
};

interface Stats {
  median: number;
  min: number;
  max: number;
  runs: number;
}

function summarize(samples: number[]): Stats {
  const sorted = [...samples].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return { median, min: sorted[0], max: sorted[sorted.length - 1], runs: sorted.length };
}

async function measure<T>(fn: () => Promise<T>, runs: number): Promise<{ result: T; stats: Stats }> {
  const samples: number[] = [];
  let result: T | undefined;
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    result = await fn();
    samples.push(performance.now() - t0);
  }
  return { result: result as T, stats: summarize(samples) };
}

function line(name: string, stats: Stats, budgetMs: number): boolean {
  const ok = stats.median <= budgetMs;
  const value = stats.median.toFixed(1).padStart(8);
  console.log(
    `${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(36)} ${value} ms  ` +
      `(budget ${String(budgetMs).padStart(4)} ms, n=${stats.runs}, min ${stats.min.toFixed(1)}, max ${stats.max.toFixed(1)})`
  );
  return ok;
}

async function main(): Promise<void> {
  const fresh = process.env['GITDESK_BENCH_FRESH'] === '1';
  const ensureStart = performance.now();
  const repo = await ensureBenchRepo(DEFAULT_SPEC, fresh);
  const ensureMs = performance.now() - ensureStart;
  console.log(
    `repo ${repo} — ${DEFAULT_SPEC.commits} commits, ${DEFAULT_SPEC.files} files, ` +
      `${DEFAULT_SPEC.dirtyTracked} modified, ${DEFAULT_SPEC.untracked} untracked ` +
      `(ensure ${(ensureMs / 1000).toFixed(1)} s)`
  );

  // Cold open: fresh engine per run so no watcher/cache warms it up.
  const openSamples: number[] = [];
  for (let i = 0; i < 3; i++) {
    const engine = createEngine({});
    const t0 = performance.now();
    await engine.handle('openRepo', { path: repo });
    openSamples.push(performance.now() - t0);
    engine.dispose();
  }
  const openStats = summarize(openSamples);

  const engine = createEngine({});
  const info = (await engine.handle('openRepo', { path: repo })) as RepoInfo;
  const repoId = info.repoId;

  const status = await measure(
    () => engine.handle('getStatus', { repoId }) as Promise<StatusReport>,
    7
  );
  const log = await measure(
    () => engine.handle('getLog', { repoId, limit: 500 }) as Promise<LogPage>,
    7
  );

  // Next page: request page one first, then time the actual follow-up fetch
  // (offset >= cached length so git must be invoked again).
  const nextSamples: number[] = [];
  for (let i = 0; i < 5; i++) {
    const first = (await engine.handle('getLog', { repoId, limit: 500 })) as LogPage;
    if (!first.nextCursor) throw new Error('benchmark repo needs at least 1000 commits');
    const t0 = performance.now();
    await engine.handle('getLog', { repoId, cursor: first.nextCursor, limit: 500 });
    nextSamples.push(performance.now() - t0);
  }
  const nextStats = summarize(nextSamples);

  const dirtyPath = trackedPathForBench(1);
  const diff = await measure(
    () => engine.handle('getDiff', { repoId, path: dirtyPath, staged: false }) as Promise<DiffResult>,
    7
  );

  // What the welcome → repo switch has to do before the first useful frame.
  const interactiveSamples: number[] = [];
  for (let i = 0; i < 3; i++) {
    const e = createEngine({});
    const t0 = performance.now();
    const opened = (await e.handle('openRepo', { path: repo })) as RepoInfo;
    await e.handle('getStatus', { repoId: opened.repoId });
    await e.handle('getLog', { repoId: opened.repoId, limit: 500 });
    interactiveSamples.push(performance.now() - t0);
    e.dispose();
  }
  const interactiveStats = summarize(interactiveSamples);

  engine.dispose();

  console.log(
    `sanity: ${status.result.files.length} status entries, ` +
      `first page ${log.result.commits.length} commits, diff ${diff.result.hunks.length} hunks`
  );
  console.log('');
  const checks = [
    line('openRepo (cold)', openStats, BUDGETS.openRepoMs),
    line('getStatus', status.stats, BUDGETS.statusMs),
    line('getLog first 500 commits', log.stats, BUDGETS.logPageMs),
    line('getLog next 500 commits', nextStats, BUDGETS.nextPageMs),
    line('getDiff (one file)', diff.stats, BUDGETS.diffMs),
    line('first interactive (open+status+log)', interactiveStats, BUDGETS.firstInteractiveMs),
  ];
  const failed = checks.filter((ok) => !ok).length;
  console.log('');
  if (failed > 0) {
    console.error(`${failed} budget(s) exceeded`);
    process.exitCode = 1;
  } else {
    console.log('All performance budgets met.');
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
