/**
 * Benchmark repository generator.
 *
 * Builds a history with many commits and a large working tree using
 * `git fast-import` — 20k commits + 5k files takes a couple of seconds, versus
 * several minutes for 20k `git commit` invocations. The result is cached in
 * the OS temp directory and reused until the spec changes (or GITDESK_BENCH_FRESH=1).
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface RepoSpec {
  commits: number;
  files: number;
  dirtyTracked: number;
  untracked: number;
}

export const DEFAULT_SPEC: RepoSpec = {
  commits: 20_000,
  files: 5_000,
  dirtyTracked: 50,
  untracked: 100,
};

const GIT_ENV: Record<string, string> = {
  ...(process.env as Record<string, string>),
  GIT_TERMINAL_PROMPT: '0',
  LC_ALL: 'C',
  LANG: 'C',
};

function git(args: string[], cwd: string): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: GIT_ENV,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function benchRepoDir(spec: RepoSpec): string {
  return path.join(os.tmpdir(), `gitdesk-bench-${spec.commits}c-${spec.files}f`);
}

export async function ensureBenchRepo(spec: RepoSpec = DEFAULT_SPEC, fresh = false): Promise<string> {
  const dir = benchRepoDir(spec);
  const marker = path.join(dir, '.gitdesk-bench.json');
  if (!fresh && fs.existsSync(marker)) {
    try {
      const existing = JSON.parse(fs.readFileSync(marker, 'utf8')) as Partial<RepoSpec>;
      if (
        existing.commits === spec.commits &&
        existing.files === spec.files &&
        existing.dirtyTracked === spec.dirtyTracked &&
        existing.untracked === spec.untracked
      ) {
        return dir;
      }
    } catch {
      // Corrupt marker: fall through and regenerate.
    }
  }
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  await generateRepo(dir, spec);
  fs.writeFileSync(marker, JSON.stringify(spec), 'utf8');
  return dir;
}

function data(content: string): string {
  return `data ${Buffer.byteLength(content, 'utf8')}\n${content}\n`;
}

function trackFile(f: number): string {
  return `files/dir${f % 20}/file-${f}.txt`;
}

async function generateRepo(dir: string, spec: RepoSpec): Promise<void> {
  git(['init', '-q', '-b', 'main'], dir);
  git(['config', 'core.autocrlf', 'false'], dir);
  git(['config', 'user.email', 'bench@example.com'], dir);
  git(['config', 'user.name', 'GitDesk Bench'], dir);

  const child = spawn('git', ['fast-import', '--quiet'], {
    cwd: dir,
    env: GIT_ENV,
    stdio: ['pipe', 'ignore', 'inherit'],
  });

  let streamError: Error | null = null;
  child.stdin.on('error', (err: Error) => {
    streamError = err;
  });

  let pendingReject: ((err: Error) => void) | null = null;
  const write = (chunk: string): Promise<void> =>
    new Promise<void>((resolve, reject) => {
      if (streamError) {
        reject(streamError);
        return;
      }
      pendingReject = reject;
      child.stdin.write(chunk, 'utf8', (err) => {
        pendingReject = null;
        if (err) reject(err);
        else resolve();
      });
    });
  const closed = new Promise<void>((resolve, reject) => {
    child.once('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`git fast-import exited with code ${code}`));
    });
    child.once('error', (err) => {
      pendingReject?.(err);
      reject(err);
    });
  });

  const baseTime = 1_700_000_000;
  const body = `${'benchmark line of text for diff and status work\n'.repeat(3)}`;
  let buffer = '';
  for (let i = 1; i <= spec.commits; i++) {
    const when = `${baseTime + i} +0800`;
    buffer += `commit refs/heads/main\n`;
    buffer += `author GitDesk Bench <bench@example.com> ${when}\n`;
    buffer += `committer GitDesk Bench <bench@example.com> ${when}\n`;
    buffer += data(`benchmark commit ${i}\n`);
    if (i === 1) {
      for (let f = 1; f <= spec.files; f++) {
        buffer += `M 100644 inline ${trackFile(f)}\n`;
        buffer += data(`file ${f} revision 1\n${body}`);
      }
    } else {
      const f = ((i - 2) % spec.files) + 1;
      buffer += `M 100644 inline ${trackFile(f)}\n`;
      buffer += data(`file ${f} revision ${i}\n${body}`);
    }
    buffer += '\n';
    if (buffer.length > 350_000) {
      const chunk = buffer;
      buffer = '';
      await write(chunk);
    }
  }
  if (buffer.length > 0) await write(buffer);
  child.stdin.end();
  await closed;

  // Materialise the working tree from the imported history.
  git(['reset', '--hard', '-q', 'main'], dir);

  // Dirty the working tree: modified tracked files + untracked scratch files.
  for (let f = 1; f <= Math.min(spec.dirtyTracked, spec.files); f++) {
    fs.appendFileSync(path.join(dir, trackFile(f)), 'local dirty change\n', 'utf8');
  }
  const scratch = path.join(dir, 'scratch');
  fs.mkdirSync(scratch, { recursive: true });
  for (let n = 1; n <= spec.untracked; n++) {
    fs.writeFileSync(path.join(scratch, `untracked-${n}.txt`), `untracked file ${n}\n`, 'utf8');
  }
}

export function trackedPathForBench(f = 1): string {
  return trackFile(f);
}
