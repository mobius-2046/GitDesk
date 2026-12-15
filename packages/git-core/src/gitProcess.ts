/**
 * Low-level git process runner.
 *
 * Design notes:
 * - Every git invocation uses an argument array and spawn (never a shell), so
 *   paths with spaces/quotes/unicode cannot be reinterpreted by a shell.
 * - Child processes are put in their own process group on POSIX so cancelling
 *   can kill git AND the helper processes it started (ssh, remote helpers).
 *   On Windows `taskkill /T /F` walks the process tree instead.
 * - Progress lines are parsed from stderr as they arrive; callers pass
 *   `onStderrLine`. A capped stderr tail is kept for error diagnostics.
 */
import { spawn, type ChildProcess } from 'node:child_process';

export class GitError extends Error {
  /** Tail of git's stderr; safe to show in a "details" panel. */
  readonly stderrTail?: string;
  /** The git command line that failed (display only, never executed via shell). */
  readonly command?: string;
  /** True when the operation was aborted by the user. */
  readonly cancelled: boolean;

  constructor(
    message: string,
    opts: { stderrTail?: string; command?: string; cancelled?: boolean } = {}
  ) {
    super(message);
    this.name = 'GitError';
    this.stderrTail = opts.stderrTail;
    this.command = opts.command;
    this.cancelled = opts.cancelled ?? false;
  }
}

export interface GitRunOptions {
  cwd: string;
  args: string[];
  gitPath?: string;
  /** Additional environment variables merged over process.env. */
  env?: Record<string, string>;
  /** Kill the process and reject when it exceeds this many milliseconds. */
  timeoutMs?: number;
  /** Maximum stdout bytes; exceeding it kills the process and sets truncated. */
  maxBytes?: number;
  signal?: AbortSignal;
  /**
   * Read-only commands: adds --no-optional-locks and GIT_OPTIONAL_LOCKS=0 so
   * status/diff never take index.lock or write the index behind the user's back.
   */
  readOnly?: boolean;
  /** Exit codes treated as success (default [0]). */
  okExitCodes?: number[];
  onStderrLine?: (line: string) => void;
}

export interface GitRunResult {
  code: number;
  stdout: string;
  stderr: string;
  stdoutBytes: number;
  truncated: boolean;
}

const DEFAULT_MAX_BYTES = 16 * 1024 * 1024;
const STDERR_CAP = 64 * 1024;

/** Formats a command for display in error banners. Not used for execution. */
export function formatCommand(gitPath: string, args: string[]): string {
  const quote = (a: string): string =>
    /^[A-Za-z0-9_./:@%+=,-]+$/.test(a) ? a : `"${a.replace(/"/g, '\\"')}"`;
  return [quote(gitPath), ...args.map(quote)].join(' ');
}

/** Kills a child git process and everything it spawned. */
export function killProcessTree(child: ChildProcess): void {
  const pid = child.pid;
  if (!pid) {
    try {
      child.kill();
    } catch {
      /* already gone */
    }
    return;
  }
  if (process.platform === 'win32') {
    try {
      const killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      });
      killer.on('error', () => {
        try {
          child.kill();
        } catch {
          /* already gone */
        }
      });
    } catch {
      try {
        child.kill();
      } catch {
        /* already gone */
      }
    }
    return;
  }
  const signalGroup = (signal: NodeJS.Signals): void => {
    try {
      process.kill(-pid, signal);
    } catch {
      try {
        child.kill(signal);
      } catch {
        /* already gone */
      }
    }
  };
  signalGroup('SIGTERM');
  const timer = setTimeout(() => signalGroup('SIGKILL'), 1500);
  timer.unref?.();
}

/** Picks the most informative line out of git's stderr. */
export function extractGitErrorMessage(
  stderr: string,
  code: number | null,
  signal: NodeJS.Signals | null
): string {
  const lines = stderr
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !/^\d{1,3}%/.test(l));
  const preferred = [...lines].reverse().find((l) => /^(fatal|error):/i.test(l));
  if (preferred) return preferred;
  const last = lines[lines.length - 1];
  if (last) return last;
  if (signal) return `git 被信号 ${signal} 终止`;
  return `git 退出码 ${code ?? -1}`;
}

/** Extracts "major.minor.patch" from `git version 2.55.0.windows.5`. */
export function parseGitVersion(versionOutput: string): string | null {
  const m = /(\d+)\.(\d+)(?:\.(\d+))?/.exec(versionOutput);
  if (!m) return null;
  return `${m[1]}.${m[2]}.${m[3] ?? '0'}`;
}

/** Numeric semver comparison (returns <0, 0, >0). */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** Runs `git --version` without any extra config flags. */
export function detectGitVersion(gitPath = 'git'): Promise<{ raw: string; version: string | null }> {
  return new Promise((resolve, reject) => {
    let child: ChildProcess;
    try {
      child = spawn(gitPath, ['--version'], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      reject(
        new GitError(
          `无法启动 git（${gitPath}）：${err instanceof Error ? err.message : String(err)}`
        )
      );
      return;
    }
    let out = '';
    let err = '';
    child.stdout?.on('data', (d: Buffer) => {
      out += d.toString('utf8');
    });
    child.stderr?.on('data', (d: Buffer) => {
      err += d.toString('utf8');
    });
    child.on('error', (e) => {
      reject(new GitError(`无法启动 git（${gitPath}）：${e.message}`));
    });
    child.on('close', (code) => {
      if (code !== 0) {
        reject(
          new GitError(`无法获取 git 版本${err.trim() ? `：${err.trim()}` : ''}`)
        );
        return;
      }
      const raw = out.trim();
      resolve({ raw, version: parseGitVersion(raw) });
    });
  });
}

/**
 * Runs one git command.
 *
 * Rejects with GitError on spawn failure, timeout, abort, or a non-ok exit
 * code. When stdout exceeds maxBytes the process is killed and the (possibly
 * partial) output is returned with `truncated: true` instead of rejecting.
 */
export function runGit(options: GitRunOptions): Promise<GitRunResult> {
  const gitPath = options.gitPath ?? 'git';
  // Global options must come before the subcommand.
  const args = [
    '-c',
    'core.quotepath=false',
    '-c',
    'color.ui=false',
    ...(options.readOnly ? ['--no-optional-locks'] : []),
    ...options.args,
  ];
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    // Never let git block forever waiting for a terminal prompt.
    GIT_TERMINAL_PROMPT: '0',
    LC_ALL: 'C',
    LANG: 'C',
    GIT_EDITOR: 'true',
    ...(options.readOnly ? { GIT_OPTIONAL_LOCKS: '0' } : {}),
    ...options.env,
  };
  const command = formatCommand(gitPath, args);
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;

  return new Promise<GitRunResult>((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new GitError('已取消', { command, cancelled: true }));
      return;
    }
    let child: ChildProcess;
    try {
      child = spawn(gitPath, args, {
        cwd: options.cwd,
        env,
        windowsHide: true,
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      reject(
        new GitError(
          `无法启动 git：${err instanceof Error ? err.message : String(err)}`,
          { command }
        )
      );
      return;
    }

    const stdoutChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let truncated = false;
    let stderr = '';
    let stderrPartial = '';
    let settled = false;
    let timedOut = false;
    let timer: NodeJS.Timeout | undefined;

    const detach = (): void => {
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      options.signal?.removeEventListener('abort', onAbort);
    };
    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      detach();
      fn();
    };
    function onAbort(): void {
      killProcessTree(child);
      finish(() =>
        reject(new GitError('已取消', { command, stderrTail: stderr, cancelled: true }))
      );
    }
    const emitStderrLine = (line: string): void => {
      if (line.length > 0) options.onStderrLine?.(line);
    };
    const flushPartial = (): void => {
      if (stderrPartial) {
        emitStderrLine(stderrPartial);
        stderrPartial = '';
      }
    };

    options.signal?.addEventListener('abort', onAbort, { once: true });

    if (options.timeoutMs && options.timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        killProcessTree(child);
        finish(() =>
          reject(new GitError('Git 命令超时，已终止', { command, stderrTail: stderr }))
        );
      }, options.timeoutMs);
      timer.unref?.();
    }

    child.stdout?.on('data', (chunk: Buffer) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes > maxBytes) {
        truncated = true;
        killProcessTree(child);
        return;
      }
      stdoutChunks.push(chunk);
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      stderr = (stderr + text).slice(-STDERR_CAP);
      if (!options.onStderrLine) return;
      stderrPartial += text;
      // git progress uses '\r' to redraw a line; treat \r and \n as separators.
      const parts = stderrPartial.split(/\r\n|\n|\r/);
      stderrPartial = parts.pop() ?? '';
      for (const line of parts) emitStderrLine(line);
    });

    child.on('error', (err) => {
      finish(() => reject(new GitError(`无法启动 git：${err.message}`, { command })));
    });

    child.on('close', (code, signal) => {
      flushPartial();
      finish(() => {
        const stdout = Buffer.concat(stdoutChunks).toString('utf8');
        if (options.signal?.aborted) {
          reject(new GitError('已取消', { command, stderrTail: stderr, cancelled: true }));
          return;
        }
        if (timedOut) {
          reject(new GitError('Git 命令超时，已终止', { command, stderrTail: stderr }));
          return;
        }
        if (truncated) {
          resolve({
            code: code ?? 1,
            stdout,
            stderr,
            stdoutBytes,
            truncated: true,
          });
          return;
        }
        const okCodes = options.okExitCodes ?? [0];
        if (code === null || !okCodes.includes(code)) {
          reject(
            new GitError(extractGitErrorMessage(stderr, code, signal), {
              command,
              stderrTail: stderr,
            })
          );
          return;
        }
        resolve({ code: code ?? 0, stdout, stderr, stdoutBytes, truncated: false });
      });
    });
  });
}
