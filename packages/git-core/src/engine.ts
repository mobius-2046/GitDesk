/**
 * GitEngine — the transport-agnostic core of GitDesk.
 *
 * `handle(method, params)` implements the whole request/response surface used
 * by the desktop worker (and by integration tests). Mutating commands return
 * an opId immediately and report progress through EngineOptions.onEvent, so a
 * slow fetch never blocks the caller. Reads (status/log/diff/branches) are
 * plain requests with bounded output.
 *
 * Isolation guarantees:
 * - One RepoContext per repository root; repoId IS the absolute root path.
 * - Mutating operations on one repository are serialized through a promise
 *   queue, one at a time; queued operations can still be cancelled.
 * - Closing a repository cancels its operations, closes its watcher and drops
 *   its caches.
 */
import fs from 'node:fs';
import path from 'node:path';
import type {
  BranchInfo,
  CommitDetail,
  DiffHunk,
  DiffLine,
  DiffResult,
  EngineOptions,
  GitEvent,
  GraphCommit,
  InProgressOperation,
  LogPage,
  OperationEvent,
  OperationKind,
  OperationPhase,
  OperationProgress,
  PullMode,
  RepoChangeHint,
  RepoInfo,
  StatusReport,
} from './types';
import {
  GitError,
  compareVersions,
  detectGitVersion,
  runGit,
  type GitRunOptions,
  type GitRunResult,
} from './gitProcess';
import { parseStatusV2 } from './parsers/statusV2';
import { LOG_FORMAT, parseLogOutput, type RawCommit } from './parsers/log';
import { clampHunks, parseUnifiedDiff } from './parsers/diff';
import { parseBranches } from './parsers/branches';
import { parseCommitFiles } from './parsers/commitFiles';
import { buildGraphCommits } from './graphLayout';
import { createRepoWatcher, type RepoWatcher } from './watcher';
import { detectOperationInProgress } from './repoState';

/** The UI shows at most this many recent commits; deeper history is not loaded. */
export const MAX_LOG_COMMITS = 5000;
/** Maximum rendered diff lines per file before truncation is reported. */
export const MAX_DIFF_LINES = 5000;
/** Maximum untracked file bytes read for a synthetic "added" diff. */
export const MAX_DIFF_FILE_BYTES = 1024 * 1024;
const DIFF_MAX_STDOUT_BYTES = 1.5 * 1024 * 1024;
const READ_TIMEOUT_MS = 60000;
const MIN_GIT_VERSION = '2.30.0';

type Params = Record<string, unknown>;

interface LogCache {
  headOid: string;
  lanes: (string | null)[];
  commits: GraphCommit[];
  /** True once git returned fewer than requested commits (end of history). */
  complete: boolean;
}

interface ActiveOperation {
  id: string;
  repoId: string;
  kind: OperationKind;
  controller: AbortController;
  cancelled: boolean;
  started: boolean;
}

interface RepoContext {
  repoId: string;
  root: string;
  gitDir: string;
  info: RepoInfo;
  operations: Map<string, ActiveOperation>;
  /** Tail of the operation queue. Always resolves (never rejects). */
  queue: Promise<void>;
  watcher: RepoWatcher | null;
  logCache: LogCache | null;
  closed: boolean;
  /** Watcher events arrived while an operation was running. */
  pendingChange: boolean;
}

export interface GitEngine {
  /** Dispatches one request; resolves with a JSON-serializable result. */
  handle(method: string, params?: Params): Promise<unknown>;
  /** Cancels everything and releases watchers. */
  dispose(): void;
}

export function createEngine(options: EngineOptions = {}): GitEngine {
  return new GitEngineImpl(options);
}

class GitEngineImpl implements GitEngine {
  private readonly gitPath: string;
  private readonly onEvent?: (event: GitEvent) => void;
  private readonly repos = new Map<string, RepoContext>();
  private opSeq = 0;

  constructor(options: EngineOptions) {
    this.gitPath = options.gitPath ?? process.env.GITDESK_GIT ?? 'git';
    this.onEvent = options.onEvent;
  }

  async handle(method: string, params: Params = {}): Promise<unknown> {
    switch (method) {
      case 'openRepo':
        return this.openRepo(requireString(params, 'path'));
      case 'closeRepo':
        return this.closeRepo(requireString(params, 'repoId'));
      case 'getStatus':
        return this.getStatus(requireString(params, 'repoId'));
      case 'getLog': {
        const repoId = requireString(params, 'repoId');
        return this.getLog(repoId, params.cursor, asOptionalNumber(params.limit, 500));
      }
      case 'getDiff':
        return this.getDiff(
          requireString(params, 'repoId'),
          requireString(params, 'path'),
          params.staged === true
        );
      case 'getCommit':
        return this.getCommit(requireString(params, 'repoId'), requireString(params, 'hash'));
      case 'getCommitDiff':
        return this.getCommitDiff(
          requireString(params, 'repoId'),
          requireString(params, 'hash'),
          requireString(params, 'path')
        );
      case 'listBranches':
        return this.listBranches(requireString(params, 'repoId'));
      case 'stage': {
        const ctx = this.requireRepo(requireString(params, 'repoId'));
        const paths = requireStringArray(params, 'paths');
        const opId = this.startOperation(ctx, 'stage', (op) =>
          this.runStage(ctx, op, paths)
        );
        return { opId };
      }
      case 'unstage': {
        const ctx = this.requireRepo(requireString(params, 'repoId'));
        const paths = requireStringArray(params, 'paths');
        const opId = this.startOperation(ctx, 'unstage', (op) =>
          this.runUnstage(ctx, op, paths)
        );
        return { opId };
      }
      case 'commit': {
        const ctx = this.requireRepo(requireString(params, 'repoId'));
        const message = requireString(params, 'message');
        const amend = params.amend === true;
        const opId = this.startOperation(ctx, 'commit', (op) =>
          this.runCommit(ctx, op, message, amend)
        );
        return { opId };
      }
      case 'checkout': {
        const ctx = this.requireRepo(requireString(params, 'repoId'));
        const branch = requireString(params, 'branch');
        const opId = this.startOperation(ctx, 'checkout', (op) =>
          this.runCheckout(ctx, op, branch)
        );
        return { opId };
      }
      case 'createBranch': {
        const ctx = this.requireRepo(requireString(params, 'repoId'));
        const name = requireString(params, 'name');
        const checkout = params.checkout !== false;
        const opId = this.startOperation(ctx, 'create-branch', (op) =>
          this.runCreateBranch(ctx, op, name, checkout)
        );
        return { opId };
      }
      case 'deleteBranch': {
        const ctx = this.requireRepo(requireString(params, 'repoId'));
        const name = requireString(params, 'name');
        if (params.force === true) {
          throw new GitError('当前版本不支持强制删除分支');
        }
        const opId = this.startOperation(ctx, 'delete-branch', (op) =>
          this.runDeleteBranch(ctx, op, name)
        );
        return { opId };
      }
      case 'fetch': {
        const ctx = this.requireRepo(requireString(params, 'repoId'));
        const opId = this.startOperation(ctx, 'fetch', (op) => this.runFetch(ctx, op));
        return { opId };
      }
      case 'pull': {
        const ctx = this.requireRepo(requireString(params, 'repoId'));
        const mode = requirePullMode(params);
        const opId = this.startOperation(ctx, 'pull', (op) => this.runPull(ctx, op, mode));
        return { opId };
      }
      case 'push': {
        const ctx = this.requireRepo(requireString(params, 'repoId'));
        const setUpstream = params.setUpstream === true;
        const opId = this.startOperation(ctx, 'push', (op) =>
          this.runPush(ctx, op, setUpstream)
        );
        return { opId };
      }
      case 'cancel':
        return this.cancel(requireString(params, 'opId'));
      case 'refresh': {
        const ctx = this.requireRepo(requireString(params, 'repoId'));
        if (ctx.operations.size > 0) ctx.pendingChange = true;
        else this.emit({ type: 'repo-changed', repoId: ctx.repoId, hint: 'all' });
        return { ok: true };
      }
      default:
        throw new GitError(`未知的请求方法：${method}`);
    }
  }

  dispose(): void {
    for (const repoId of [...this.repos.keys()]) this.closeRepo(repoId);
  }

  // ---------------------------------------------------------------- repos

  private requireRepo(repoId: string): RepoContext {
    const ctx = this.repos.get(repoId);
    if (!ctx || ctx.closed) throw new GitError('仓库尚未打开，请重新打开仓库');
    return ctx;
  }

  private async openRepo(inputPath: string): Promise<RepoInfo> {
    const abs = path.resolve(inputPath);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(abs);
    } catch {
      throw new GitError(`路径不存在：${abs}`);
    }
    if (!stat.isDirectory()) throw new GitError(`不是文件夹：${abs}`);

    // Version probe first: a missing git must be reported as such, not as
    // "not a repository". Cached per git binary for the process lifetime: on a
    // cold repo open every git spawn is on the first-interactive critical path.
    const versionKey = this.gitPath;
    let detected = gitVersionCache.get(versionKey);
    if (!detected) {
      detected = await detectGitVersion(this.gitPath);
      if (detected.version) gitVersionCache.set(versionKey, detected);
    }
    const { raw, version } = detected;
    if (!version) throw new GitError(`无法识别 git 版本：${raw || '空输出'}`);
    if (compareVersions(version, MIN_GIT_VERSION) < 0) {
      throw new GitError(`需要 git ${MIN_GIT_VERSION} 或更高版本，当前为 ${version}`);
    }

    // One rev-parse resolves all three facts (bare? worktree root? git dir?).
    // A bare repository prints "true" and then fails on --show-toplevel, so
    // exit 128 is allowed here and stdout is inspected before the exit code.
    let probe: GitRunResult;
    try {
      probe = await this.run(
        ['rev-parse', '--is-bare-repository', '--show-toplevel', '--absolute-git-dir'],
        abs,
        { readOnly: true, timeoutMs: READ_TIMEOUT_MS, okExitCodes: [0, 128] }
      );
    } catch (err) {
      throw new GitError(`该文件夹不是 Git 仓库：${abs}`, {
        stderrTail: err instanceof GitError ? err.stderrTail : undefined,
      });
    }
    const probeLines = probe.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    if (probeLines[0] === 'true') {
      throw new GitError('不支持裸仓库，请打开包含工作区的仓库');
    }
    if (probe.code !== 0 || probeLines.length < 3 || probeLines[0] !== 'false') {
      throw new GitError(`该文件夹不是 Git 仓库：${abs}`, {
        stderrTail: probe.stderr.slice(-2000),
      });
    }
    const top = probeLines[1];
    const gitDir = path.resolve(probeLines[2]);
    if (!top) throw new GitError(`无法定位仓库根目录：${abs}`);
    const root = path.resolve(top);

    const existing = this.repos.get(root);
    if (existing) return existing.info;

    const info: RepoInfo = {
      repoId: root,
      root,
      name: path.basename(root) || root,
      gitVersion: version,
    };
    const ctx: RepoContext = {
      repoId: root,
      root,
      gitDir,
      info,
      operations: new Map(),
      queue: Promise.resolve(),
      watcher: null,
      logCache: null,
      closed: false,
      pendingChange: false,
    };
    ctx.watcher = createRepoWatcher({
      root,
      gitDir,
      onChange: (hint) => this.onRepoChanged(ctx, hint),
    });
    this.repos.set(root, ctx);
    return info;
  }

  private closeRepo(repoId: string): { ok: true } {
    const ctx = this.repos.get(repoId);
    if (!ctx) return { ok: true };
    ctx.closed = true;
    ctx.watcher?.close();
    ctx.watcher = null;
    for (const op of ctx.operations.values()) {
      op.cancelled = true;
      op.controller.abort();
    }
    // Operations that never started will never reach their queue slot's try
    // block; report them as cancelled right away.
    for (const [id, op] of [...ctx.operations]) {
      if (!op.started) {
        ctx.operations.delete(id);
        this.emit({
          type: 'operation',
          event: { opId: id, repoId, kind: op.kind, phase: 'cancelled' },
        });
      }
    }
    ctx.logCache = null;
    this.repos.delete(repoId);
    return { ok: true };
  }

  // ---------------------------------------------------------------- reads

  private async getStatus(repoId: string): Promise<StatusReport> {
    const ctx = this.requireRepo(repoId);
    const res = await this.run(
      ['status', '--porcelain=v2', '--branch', '-z'],
      ctx.root,
      { readOnly: true, timeoutMs: READ_TIMEOUT_MS }
    );
    return parseStatusV2(res.stdout, detectOperationInProgress(ctx.gitDir));
  }

  private async listBranches(repoId: string): Promise<BranchInfo[]> {
    const ctx = this.requireRepo(repoId);
    const [status, refs] = await Promise.all([
      this.getStatus(repoId),
      this.run(
        [
          'for-each-ref',
          '--format=%(refname:short)\t%(refname)\t%(objectname)\t%(upstream:short)\t%(HEAD)',
          'refs/heads',
        ],
        ctx.root,
        { readOnly: true, timeoutMs: READ_TIMEOUT_MS }
      ),
    ]);
    return parseBranches(refs.stdout, status.head.branch);
  }

  private async fetchLog(ctx: RepoContext, skip: number, count: number): Promise<RawCommit[]> {
    if (count <= 0) return [];
    const args = [
      'log',
      '--date-order',
      '--decorate=full',
      `--max-count=${count}`,
      `--skip=${skip}`,
      `--pretty=format:${LOG_FORMAT}`,
    ];
    const res = await this.run(args, ctx.root, {
      readOnly: true,
      timeoutMs: READ_TIMEOUT_MS,
      maxBytes: 64 * 1024 * 1024,
    });
    return parseLogOutput(res.stdout);
  }

  /**
   * Offset-paginated history with an incremental lane-layout cache keyed by
   * the current HEAD oid. Any HEAD change or out-of-order cursor rebuilds the
   * cache, so the returned graph always covers commits 0..offset contiguously.
   */
  private async getLog(repoId: string, rawCursor: unknown, rawLimit: number): Promise<LogPage> {
    const ctx = this.requireRepo(repoId);
    const limit = clampInt(rawLimit, 1, 2000, 500);
    let offset = 0;
    if (
      rawCursor !== null &&
      rawCursor !== undefined &&
      rawCursor !== '' &&
      rawCursor !== 0 &&
      rawCursor !== '0'
    ) {
      const n = typeof rawCursor === 'number' ? rawCursor : Number(rawCursor);
      if (!Number.isFinite(n) || n < 0) throw new GitError('无效的分页游标');
      offset = Math.trunc(n);
    }
    if (offset >= MAX_LOG_COMMITS) {
      return { commits: [], nextCursor: null, hasMore: false };
    }

    // Read HEAD straight from .git on the common path (loose or packed refs,
    // linked worktrees included). That saves one git spawn per page: with
    // --date-order git already spends ~200 ms walking a 20k-commit history.
    // Unusual ref storage (reftable, unborn branch) falls back to git.
    let headOid = readHeadOidFromFiles(ctx.gitDir);
    if (headOid === null) {
      const head = await this.run(['rev-parse', '--verify', '--quiet', 'HEAD'], ctx.root, {
        readOnly: true,
        timeoutMs: READ_TIMEOUT_MS,
        okExitCodes: [0, 1],
      });
      // Unborn branch (no commits yet): an empty history, not an error.
      if (head.code !== 0) return { commits: [], nextCursor: null, hasMore: false };
      headOid = head.stdout.trim();
    }

    let cache = ctx.logCache;
    if (!cache || cache.headOid !== headOid) {
      cache = null;
      ctx.logCache = null;
    }

    if (offset === 0) {
      const count = Math.min(limit, MAX_LOG_COMMITS);
      const fetched = await this.fetchLog(ctx, 0, count);
      const built = buildGraphCommits(fetched, []);
      const complete = fetched.length < count;
      ctx.logCache = {
        headOid,
        lanes: built.lanes,
        commits: built.commits,
        complete,
      } satisfies LogCache;
      const hasMore = !complete && built.commits.length < MAX_LOG_COMMITS;
      return {
        // Detach the page from the cache: later pages push into cache.commits,
        // and callers must keep the snapshot they were handed.
        commits: built.commits.slice(),
        nextCursor: hasMore ? String(built.commits.length) : null,
        hasMore,
      };
    }

    if (cache) {
      if (offset < cache.commits.length) {
        const slice = cache.commits.slice(offset, offset + limit);
        const end = offset + slice.length;
        const hasMore =
          end < MAX_LOG_COMMITS && (!cache.complete || end < cache.commits.length);
        return {
          commits: slice,
          nextCursor: hasMore ? String(end) : null,
          hasMore,
        };
      }
      if (offset === cache.commits.length) {
        if (cache.complete || cache.commits.length >= MAX_LOG_COMMITS) {
          return { commits: [], nextCursor: null, hasMore: false };
        }
        const count = Math.min(limit, MAX_LOG_COMMITS - cache.commits.length);
        const fetched = await this.fetchLog(ctx, offset, count);
        const built = buildGraphCommits(fetched, cache.lanes);
        cache.commits.push(...built.commits);
        cache.lanes = built.lanes;
        if (fetched.length < count) cache.complete = true;
        const newLength = cache.commits.length;
        const hasMore = fetched.length === count && newLength < MAX_LOG_COMMITS;
        return {
          commits: built.commits,
          nextCursor: hasMore ? String(newLength) : null,
          hasMore,
        };
      }
    }

    // No usable cache, or the cursor skipped ahead: rebuild contiguously from 0.
    const need = Math.min(offset + limit, MAX_LOG_COMMITS);
    const fetched = await this.fetchLog(ctx, 0, need);
    const built = buildGraphCommits(fetched, []);
    ctx.logCache = {
      headOid,
      lanes: built.lanes,
      commits: built.commits,
      complete: fetched.length < need,
    };
    const slice = built.commits.slice(offset, offset + limit);
    const end = offset + slice.length;
    const hasMore = fetched.length === need && end < MAX_LOG_COMMITS;
    return {
      commits: slice,
      nextCursor: hasMore ? String(end) : null,
      hasMore,
    };
  }

  private async getCommit(repoId: string, hash: string): Promise<CommitDetail> {
    const ctx = this.requireRepo(repoId);
    const cleanHash = requireHash(hash);
    const [headerRes, filesRes] = await Promise.all([
      this.run(
        ['show', '-s', '--decorate=full', `--format=${LOG_FORMAT}`, cleanHash],
        ctx.root,
        { readOnly: true, timeoutMs: READ_TIMEOUT_MS }
      ),
      this.run(
        [
          'show',
          '--first-parent',
          '--format=',
          '--name-status',
          '-z',
          '--find-renames',
          cleanHash,
        ],
        ctx.root,
        { readOnly: true, timeoutMs: READ_TIMEOUT_MS }
      ),
    ]);
    const parsed = parseLogOutput(headerRes.stdout);
    if (parsed.length === 0) throw new GitError(`找不到提交：${cleanHash}`);
    const c = parsed[0];
    return {
      hash: c.hash,
      parents: c.parents,
      author: c.author,
      email: c.email,
      timestamp: c.timestamp,
      subject: c.subject,
      refs: c.refs,
      files: parseCommitFiles(filesRes.stdout),
    } satisfies CommitDetail;
  }

  private async getCommitDiff(
    repoId: string,
    hash: string,
    filePath: string
  ): Promise<DiffResult> {
    const ctx = this.requireRepo(repoId);
    const cleanHash = requireHash(hash);
    if (!filePath) throw new GitError('缺少文件路径');
    const res = await this.run(
      [
        'show',
        '--first-parent',
        '--format=',
        '--no-color',
        '--no-ext-diff',
        '--no-textconv',
        cleanHash,
        '--',
        filePath,
      ],
      ctx.root,
      {
        readOnly: true,
        timeoutMs: READ_TIMEOUT_MS,
        maxBytes: DIFF_MAX_STDOUT_BYTES,
      }
    );
    const parsed = parseUnifiedDiff(res.stdout);
    const clamped = clampHunks(parsed.hunks, MAX_DIFF_LINES);
    return {
      path: filePath,
      oldPath: parsed.oldPath,
      binary: parsed.binary,
      tooLarge: res.truncated || clamped.truncated,
      hunks: clamped.hunks,
    };
  }

  private async getDiff(repoId: string, filePath: string, staged: boolean): Promise<DiffResult> {
    const ctx = this.requireRepo(repoId);
    if (!filePath) throw new GitError('缺少文件路径');
    const res = await this.run(
      [
        'diff',
        ...(staged ? ['--cached'] : []),
        '--no-color',
        '--no-ext-diff',
        '--no-textconv',
        '--',
        filePath,
      ],
      ctx.root,
      {
        readOnly: true,
        timeoutMs: READ_TIMEOUT_MS,
        maxBytes: DIFF_MAX_STDOUT_BYTES,
      }
    );
    const parsed = parseUnifiedDiff(res.stdout);
    // Untracked files never appear in `git diff`. Only when the diff came back
    // empty do we ask the index whether the path is tracked; running a full
    // `git status` up front made every diff pay for the whole worktree.
    if (!staged && !res.truncated && !parsed.binary && parsed.hunks.length === 0) {
      const tracked = await this.run(['ls-files', '--error-unmatch', '--', filePath], ctx.root, {
        readOnly: true,
        timeoutMs: READ_TIMEOUT_MS,
        okExitCodes: [0, 1],
      });
      if (tracked.code !== 0) return synthesizeUntrackedDiff(ctx.root, filePath);
    }
    const clamped = clampHunks(parsed.hunks, MAX_DIFF_LINES);
    return {
      path: filePath,
      oldPath: parsed.oldPath,
      binary: parsed.binary,
      tooLarge: res.truncated || clamped.truncated,
      hunks: clamped.hunks,
    };
  }

  // ------------------------------------------------------------ operations

  private startOperation(
    ctx: RepoContext,
    kind: OperationKind,
    run: (op: ActiveOperation) => Promise<void>
  ): string {
    const id = `op-${++this.opSeq}`;
    const op: ActiveOperation = {
      id,
      repoId: ctx.repoId,
      kind,
      controller: new AbortController(),
      cancelled: false,
      started: false,
    };
    ctx.operations.set(id, op);

    ctx.queue = ctx.queue
      .then(async () => {
        // Cancelled before start (cancel() already reported it) or repo closed.
        if (ctx.closed || !ctx.operations.has(id)) return;
        if (op.cancelled) {
          ctx.operations.delete(id);
          this.emit({
            type: 'operation',
            event: { opId: id, repoId: ctx.repoId, kind, phase: 'cancelled' },
          });
          this.afterOperationsMaybeIdle(ctx, false);
          return;
        }
        op.started = true;
        this.emitOp(ctx, op, 'start');
        try {
          await run(op);
          if (op.cancelled) throw new GitError('已取消', { cancelled: true });
          this.emitOp(ctx, op, 'done');
        } catch (err) {
          if (op.cancelled || (err instanceof GitError && err.cancelled)) {
            this.emitOp(ctx, op, 'cancelled');
          } else {
            this.emit({
              type: 'operation',
              event: {
                opId: id,
                repoId: ctx.repoId,
                kind,
                phase: 'error',
                error: err instanceof Error ? err.message : String(err),
                stderrTail: err instanceof GitError ? err.stderrTail : undefined,
                command: err instanceof GitError ? err.command : undefined,
              },
            });
          }
        } finally {
          ctx.operations.delete(id);
          if (ctx.operations.size === 0) this.afterOperationsMaybeIdle(ctx, true);
        }
      })
      .catch(() => {
        // The queue tail must never reject, or later operations would never run.
      });

    return id;
  }

  private emitOp(
    ctx: RepoContext,
    op: ActiveOperation,
    phase: OperationPhase,
    progress?: OperationProgress
  ): void {
    const event: OperationEvent = {
      opId: op.id,
      repoId: ctx.repoId,
      kind: op.kind,
      phase,
    };
    if (progress) event.progress = progress;
    this.emit({ type: 'operation', event });
  }

  private cancel(opId: string): { cancelled: boolean } {
    for (const ctx of this.repos.values()) {
      const op = ctx.operations.get(opId);
      if (!op) continue;
      op.cancelled = true;
      op.controller.abort();
      if (!op.started) {
        // The queue slot checks ctx.operations and will return silently.
        ctx.operations.delete(opId);
        this.emit({
          type: 'operation',
          event: { opId, repoId: ctx.repoId, kind: op.kind, phase: 'cancelled' },
        });
        this.afterOperationsMaybeIdle(ctx, false);
      }
      return { cancelled: true };
    }
    return { cancelled: false };
  }

  /** Parses git progress from stderr, coalescing repeated redraw lines. */
  private progressHandler(ctx: RepoContext, op: ActiveOperation): (line: string) => void {
    let lastText = '';
    let lastPercent: number | undefined;
    return (line: string) => {
      const text = line.trim();
      if (!text) return;
      const m = /(\d{1,3})%/.exec(text);
      let percent: number | undefined;
      if (m) {
        const n = Number(m[1]);
        if (n >= 0 && n <= 100) percent = n;
      }
      if (text === lastText && percent === lastPercent) return;
      lastText = text;
      lastPercent = percent;
      this.emitOp(
        ctx,
        op,
        'progress',
        percent !== undefined ? { text, percent } : { text }
      );
    };
  }

  private opRun(ctx: RepoContext, op: ActiveOperation, args: string[]): Promise<GitRunResult> {
    return this.run(args, ctx.root, {
      signal: op.controller.signal,
      onStderrLine: this.progressHandler(ctx, op),
    });
  }

  private async runStage(
    ctx: RepoContext,
    op: ActiveOperation,
    paths: string[]
  ): Promise<void> {
    await this.opRun(ctx, op, ['add', '--', ...paths]);
  }

  private async runUnstage(
    ctx: RepoContext,
    op: ActiveOperation,
    paths: string[]
  ): Promise<void> {
    const hasHead = await this.hasHead(ctx, op);
    const args = hasHead
      ? ['reset', '-q', 'HEAD', '--', ...paths]
      : // Unborn branch: nothing to reset against; remove from the index only.
        ['rm', '--cached', '-r', '-q', '--', ...paths];
    await this.opRun(ctx, op, args);
  }

  private async runCommit(
    ctx: RepoContext,
    op: ActiveOperation,
    message: string,
    amend: boolean
  ): Promise<void> {
    const msg = message.trim();
    if (!msg) throw new GitError('提交信息不能为空');
    await this.opRun(ctx, op, ['commit', ...(amend ? ['--amend'] : []), '-m', msg]);
  }

  private async runCheckout(
    ctx: RepoContext,
    op: ActiveOperation,
    branch: string
  ): Promise<void> {
    await this.validateExistingBranch(ctx, op, branch);
    await this.opRun(ctx, op, ['switch', branch]);
  }

  private async runCreateBranch(
    ctx: RepoContext,
    op: ActiveOperation,
    rawName: string,
    checkout: boolean
  ): Promise<void> {
    const name = await this.validateNewBranchName(ctx, op, rawName);
    await this.opRun(ctx, op, checkout ? ['switch', '-c', name] : ['branch', name]);
  }

  private async runDeleteBranch(
    ctx: RepoContext,
    op: ActiveOperation,
    branch: string
  ): Promise<void> {
    await this.validateExistingBranch(ctx, op, branch);
    // -d (not -D): git refuses to delete unmerged branches. No force in MVP.
    await this.opRun(ctx, op, ['branch', '-d', branch]);
  }

  private async runFetch(ctx: RepoContext, op: ActiveOperation): Promise<void> {
    await this.opRun(ctx, op, ['fetch', '--all', '--prune', '--progress']);
  }

  private async runPull(
    ctx: RepoContext,
    op: ActiveOperation,
    mode: PullMode
  ): Promise<void> {
    let args: string[];
    if (mode === 'ff-only') {
      args = ['pull', '--ff-only', '--progress'];
    } else if (mode === 'rebase') {
      args = ['pull', '--rebase', '--progress'];
    } else {
      args = ['pull', '--no-rebase', '--no-edit', '--progress'];
    }
    await this.opRun(ctx, op, args);
  }

  private async runPush(
    ctx: RepoContext,
    op: ActiveOperation,
    setUpstream: boolean
  ): Promise<void> {
    const status = await this.getStatus(ctx.repoId);
    const branch = status.head.branch;
    if (!branch) {
      throw new GitError('当前处于分离 HEAD 状态，无法推送；请先切换到本地分支');
    }
    const args = setUpstream
      ? ['push', '--progress', '--set-upstream', 'origin', branch]
      : ['push', '--progress'];
    await this.opRun(ctx, op, args);
  }

  private async hasHead(ctx: RepoContext, op?: ActiveOperation): Promise<boolean> {
    const res = await this.run(
      ['rev-parse', '--verify', '--quiet', 'HEAD'],
      ctx.root,
      {
        readOnly: !op,
        timeoutMs: 10000,
        signal: op?.controller.signal,
        okExitCodes: [0, 1],
      }
    );
    return res.code === 0;
  }

  /**
   * Validates a branch name with git's own rules (not a hand-rolled regex) and
   * rejects the shorthand forms that --branch would expand (e.g. @{-1}).
   */
  private async validateBranchName(
    ctx: RepoContext,
    op: ActiveOperation,
    raw: string
  ): Promise<string> {
    const name = raw.trim();
    if (!name || name.startsWith('-') || /\s/.test(name) || name.startsWith('@{')) {
      throw new GitError(`无效的分支名：${raw}`);
    }
    try {
      const res = await this.run(['check-ref-format', '--branch', name], ctx.root, {
        timeoutMs: 10000,
        signal: op.controller.signal,
      });
      if (res.stdout.trim() !== name) throw new Error('expanded');
    } catch (err) {
      if (err instanceof GitError && err.cancelled) throw err;
      throw new GitError(`无效的分支名：${raw}`, {
        stderrTail: err instanceof GitError ? err.stderrTail : undefined,
      });
    }
    return name;
  }

  private async validateNewBranchName(
    ctx: RepoContext,
    op: ActiveOperation,
    raw: string
  ): Promise<string> {
    const name = await this.validateBranchName(ctx, op, raw);
    const exists = await this.run(
      ['show-ref', '--verify', '--quiet', `refs/heads/${name}`],
      ctx.root,
      { timeoutMs: 10000, signal: op.controller.signal, okExitCodes: [0, 1] }
    );
    if (exists.code === 0) throw new GitError(`分支已存在：${name}`);
    return name;
  }

  private async validateExistingBranch(
    ctx: RepoContext,
    op: ActiveOperation,
    raw: string
  ): Promise<string> {
    const name = await this.validateBranchName(ctx, op, raw);
    const exists = await this.run(
      ['show-ref', '--verify', '--quiet', `refs/heads/${name}`],
      ctx.root,
      { timeoutMs: 10000, signal: op.controller.signal, okExitCodes: [0, 1] }
    );
    if (exists.code !== 0) throw new GitError(`本地分支不存在：${name}`);
    return name;
  }

  // -------------------------------------------------------------- plumbing

  private run(
    args: string[],
    cwd: string,
    opts: Omit<GitRunOptions, 'cwd' | 'args'> = {}
  ): Promise<GitRunResult> {
    return runGit({ ...opts, cwd, args, gitPath: this.gitPath });
  }

  private emit(event: GitEvent): void {
    try {
      this.onEvent?.(event);
    } catch {
      // A broken listener must never take the engine down.
    }
  }

  private onRepoChanged(ctx: RepoContext, hint: RepoChangeHint): void {
    if (ctx.closed) return;
    if (ctx.operations.size > 0) {
      // Pause refreshes during operations; a full refresh follows when idle.
      ctx.pendingChange = true;
      return;
    }
    this.emit({ type: 'repo-changed', repoId: ctx.repoId, hint });
  }

  private afterOperationsMaybeIdle(ctx: RepoContext, operationJustEnded: boolean): void {
    if (ctx.closed) return;
    if (ctx.operations.size > 0) return;
    if (operationJustEnded || ctx.pendingChange) {
      ctx.pendingChange = false;
      this.emit({ type: 'repo-changed', repoId: ctx.repoId, hint: 'all' });
    }
  }
}

// ------------------------------------------------------------- helper fns

type DetectedGitVersion = Awaited<ReturnType<typeof detectGitVersion>>;
/** `git --version` never changes for a binary inside one process. */
const gitVersionCache = new Map<string, DetectedGitVersion>();

const HEX_OID = /^[0-9a-f]{40,64}$/i;

/**
 * Resolves HEAD without spawning git. Returns null when the ref cannot be
 * resolved from files (unborn branch, reftable ref storage, ...), so the
 * caller can fall back to `git rev-parse`.
 */
function readHeadOidFromFiles(gitDir: string): string | null {
  let head: string;
  try {
    head = fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf8').trim();
  } catch {
    return null;
  }
  if (!head) return null;
  if (!head.startsWith('ref:')) return HEX_OID.test(head) ? head : null;
  const refName = head.slice(4).trim();
  let commonDir = gitDir;
  try {
    const common = fs.readFileSync(path.join(gitDir, 'commondir'), 'utf8').trim();
    if (common) commonDir = path.resolve(gitDir, common);
  } catch {
    // Not a linked worktree: refs live next to HEAD.
  }
  try {
    const loose = fs.readFileSync(path.join(commonDir, ...refName.split('/')), 'utf8').trim();
    if (HEX_OID.test(loose)) return loose;
  } catch {
    // Packed refs or an unborn branch.
  }
  try {
    const packed = fs.readFileSync(path.join(commonDir, 'packed-refs'), 'utf8');
    for (const line of packed.split(/\r?\n/)) {
      if (!line || line.startsWith('#') || line.startsWith('^')) continue;
      const sp = line.indexOf(' ');
      if (sp > 0 && line.slice(sp + 1).trim() === refName) {
        const oid = line.slice(0, sp).trim();
        if (HEX_OID.test(oid)) return oid;
      }
    }
  } catch {
    // No packed-refs file.
  }
  return null;
}

/** Builds an all-added diff for an untracked file (git diff ignores those). */
function synthesizeUntrackedDiff(root: string, relPath: string): DiffResult {
  const full = path.resolve(root, relPath);
  const base = path.resolve(root) + path.sep;
  if (!full.startsWith(base)) throw new GitError('非法的文件路径');
  let stat: fs.Stats;
  try {
    stat = fs.statSync(full);
  } catch {
    return { path: relPath, binary: false, tooLarge: false, hunks: [] };
  }
  if (!stat.isFile()) {
    return { path: relPath, binary: false, tooLarge: false, hunks: [] };
  }
  let fd: number | undefined;
  try {
    fd = fs.openSync(full, 'r');
    const readLength = Math.min(stat.size, MAX_DIFF_FILE_BYTES + 1);
    const buf = Buffer.alloc(readLength);
    const bytes = fs.readSync(fd, buf, 0, readLength, 0);
    const data = buf.subarray(0, bytes);
    const tooLarge = stat.size > MAX_DIFF_FILE_BYTES;
    const probe = data.subarray(0, Math.min(data.length, 8000));
    if (probe.includes(0)) {
      return { path: relPath, binary: true, tooLarge, hunks: [] };
    }
    const text = data.subarray(0, Math.min(data.length, MAX_DIFF_FILE_BYTES)).toString('utf8');
    let lines = text.split('\n');
    if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
    lines = lines.map((l) => l.replace(/\r$/, ''));
    let truncated = false;
    if (lines.length > MAX_DIFF_LINES) {
      lines = lines.slice(0, MAX_DIFF_LINES);
      truncated = true;
    }
    const diffLines: DiffLine[] = lines.map((line, i) => ({
      type: 'add',
      text: line,
      newLine: i + 1,
    }));
    const hunk: DiffHunk = {
      header: `@@ -0,0 +1,${diffLines.length} @@`,
      oldStart: 0,
      oldLines: 0,
      newStart: 1,
      newLines: diffLines.length,
      lines: diffLines,
    };
    return {
      path: relPath,
      binary: false,
      tooLarge: tooLarge || truncated,
      hunks: diffLines.length > 0 ? [hunk] : [],
    };
  } catch {
    return { path: relPath, binary: false, tooLarge: false, hunks: [] };
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        /* ignore */
      }
    }
  }
}

function requireString(params: Params, key: string): string {
  const v = params[key];
  if (typeof v !== 'string' || v.length === 0) {
    throw new GitError(`参数 ${key} 必须是非空字符串`);
  }
  return v;
}

/** Validates the optional pull strategy; omitting it keeps the safe ff-only default. */
function requirePullMode(params: Params): PullMode {
  const v = params.mode;
  if (v === undefined || v === 'ff-only') return 'ff-only';
  if (v === 'merge' || v === 'rebase') return v;
  throw new GitError(`不支持的拉取方式：${String(v)}`);
}

function requireStringArray(params: Params, key: string): string[] {
  const v = params[key];
  if (
    !Array.isArray(v) ||
    v.length === 0 ||
    !v.every((x) => typeof x === 'string' && x.length > 0)
  ) {
    throw new GitError(`参数 ${key} 必须是非空字符串数组`);
  }
  return v as string[];
}

function requireHash(v: string): string {
  if (!/^[0-9a-fA-F]{4,64}$/.test(v)) throw new GitError('无效的提交哈希');
  return v;
}

function asOptionalNumber(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function clampInt(v: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(v)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(v)));
}
