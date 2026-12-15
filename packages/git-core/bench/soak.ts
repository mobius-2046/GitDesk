/**
 * Stability soak for @gitdesk/git-core.
 *
 * Drives the same read paths the UI uses (status polling, 500-commit log
 * pages, file diffs) against the 20k-commit / 5k-file benchmark repo for a
 * long time and samples heap/RSS once a second. It fails if heap growth
 * between the first and last 10% of samples exceeds 64 MB or RSS grows by
 * more than 256 MB — the signature of a leak in caches or watchers.
 *
 * Default duration is 10 minutes. For a quick smoke run:
 *   GITDESK_SOAK_MS=30000 pnpm --filter @gitdesk/git-core soak
 */
import { performance } from 'node:perf_hooks';
import { createEngine } from '../src/index';
import type { RepoInfo } from '../src/index';
import { DEFAULT_SPEC, ensureBenchRepo, trackedPathForBench } from './gen-repo';

const HEAP_GROWTH_LIMIT_MB = 64;
const RSS_GROWTH_LIMIT_MB = 256;

interface MemSample {
  elapsedMs: number;
  heapMb: number;
  rssMb: number;
}

function average(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

async function main(): Promise<void> {
  const durationMs = Number(process.env['GITDESK_SOAK_MS'] ?? 600_000);
  if (!Number.isFinite(durationMs) || durationMs < 1_000) {
    throw new Error('GITDESK_SOAK_MS must be a number of milliseconds >= 1000');
  }
  const fresh = process.env['GITDESK_BENCH_FRESH'] === '1';
  const repo = await ensureBenchRepo(DEFAULT_SPEC, fresh);
  const engine = createEngine({});
  const info = (await engine.handle('openRepo', { path: repo })) as RepoInfo;
  const repoId = info.repoId;
  const dirtyPath = trackedPathForBench(1);

  console.log(`soak: ${(durationMs / 1000).toFixed(0)} s on ${repo}`);
  const samples: MemSample[] = [];
  const start = performance.now();
  let iterations = 0;
  let lastSampleAt = 0;
  let lastReportAt = 0;
  while (performance.now() - start < durationMs) {
    await engine.handle('getStatus', { repoId });
    if (iterations % 3 === 0) {
      await engine.handle('getLog', { repoId, limit: 500 });
    }
    if (iterations % 6 === 0) {
      await engine.handle('getDiff', { repoId, path: dirtyPath, staged: false });
    }
    iterations += 1;

    const elapsedMs = performance.now() - start;
    if (elapsedMs - lastSampleAt >= 1_000) {
      lastSampleAt = elapsedMs;
      const mem = process.memoryUsage();
      samples.push({
        elapsedMs,
        heapMb: mem.heapUsed / 1_048_576,
        rssMb: mem.rss / 1_048_576,
      });
      if (elapsedMs - lastReportAt >= 30_000) {
        lastReportAt = elapsedMs;
        console.log(
          `soak: ${(elapsedMs / 1000).toFixed(0)} s elapsed, ${iterations} iterations, ` +
            `heap ${(mem.heapUsed / 1_048_576).toFixed(1)} MB, rss ${(mem.rss / 1_048_576).toFixed(1)} MB`
        );
      }
    }
  }

  const elapsed = performance.now() - start;
  const bucket = Math.max(1, Math.floor(samples.length * 0.1));
  const head = samples.slice(0, bucket);
  const tail = samples.slice(-bucket);
  const heapStart = average(head.map((s) => s.heapMb));
  const heapEnd = average(tail.map((s) => s.heapMb));
  const rssStart = average(head.map((s) => s.rssMb));
  const rssEnd = average(tail.map((s) => s.rssMb));
  const heapGrowth = heapEnd - heapStart;
  const rssGrowth = rssEnd - rssStart;

  console.log('');
  console.log(`soak finished: ${(elapsed / 1000).toFixed(1)} s, ${iterations} iterations, ${samples.length} samples`);
  console.log(
    `heap: first-10% avg ${heapStart.toFixed(1)} MB → last-10% avg ${heapEnd.toFixed(1)} MB ` +
      `(growth ${heapGrowth.toFixed(1)} MB, limit ${HEAP_GROWTH_LIMIT_MB} MB)`
  );
  console.log(
    `rss:  first-10% avg ${rssStart.toFixed(1)} MB → last-10% avg ${rssEnd.toFixed(1)} MB ` +
      `(growth ${rssGrowth.toFixed(1)} MB, limit ${RSS_GROWTH_LIMIT_MB} MB)`
  );

  engine.dispose();
  if (heapGrowth > HEAP_GROWTH_LIMIT_MB || rssGrowth > RSS_GROWTH_LIMIT_MB) {
    console.error('soak: memory growth exceeded the limit (possible leak)');
    process.exitCode = 1;
  } else {
    console.log('soak: memory stable');
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
