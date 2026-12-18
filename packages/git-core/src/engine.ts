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
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  BranchInfo,
  CommitDetail,
  ConflictInfo,
  ConflictResolution,
  DiffHunk,
  DiffLine,
  DiffResult,
  EngineOptions,
  GitEvent,
  GraphCommit,
  HunkSelection,
  InProgressOperation,
  LogPage,
  OperationEvent,
  OperationKind,
  OperationPhase,
  OperationProgress,
  PullMode,
  RebasePlan,
  RebasePlanCommit,
  RebaseStep,
  RepoChangeHint,
  RepoInfo,
  StashEntry,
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
import { buildHunkPatch } from './parsers/hunkPatch';
import { parseBranches } from './parsers/branches';
import { parseCommitFiles } from './parsers/commitFiles';
import { parseStashList, STASH_FORMAT } from './parsers/stashes';
import { parseRebasePlanLog, REBASE_PLAN_FORMAT } from './parsers/rebasePlan';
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
const CONFLICT_MAX_BLOB_BYTES = 1024 * 1024;
const CONFLICT_UNION_MAX_BYTES = CONFLICT_MAX_BLOB_BYTES * 2 + 64 * 1024;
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

interface UnmergedStages {
  conflicted: boolean;
  hasBase: boolean;
  hasOurs: boolean;
  hasTheirs: boolean;
  baseOid?: string;
  oursOid?: string;
  theirsOid?: string;
  oursMode?: string;
  theirsMode?: string;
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
      case 'getConflict':
        return this.getConflict(requireString(params, 'repoId'), requireString(params, 'path'));
      case 'getRebasePlan':
        return this.getRebasePlan(
          requireString(params, 'repoId'),
          requireString(params, 'from')
        );
      case 'startRebase': {
        const ctx = this.requireRepo(requireString(params, 'repoId'));
        const from = requireHash(requireString(params, 'from'));
        const head = requireHash(requireString(params, 'head'));
        const steps = requireRebaseSteps(params);
        const opId = this.startOperation(ctx, 'rebase', (op) =>
          this.runInteractiveRebase(ctx, op, from, head, steps)
        );
        return { opId };
      }
      case 'listBranches':
        return this.listBranches(requireString(params, 'repoId'));
      case 'listStashes':
        return this.listStashes(requireString(params, 'repoId'));
      case 'createStash': {
        const ctx = this.requireRepo(requireString(params, 'repoId'));
        const message = optionalString(params, 'message');
        const includeUntracked = params.includeUntracked === true;
        const opId = this.startOperation(ctx, 'stash', (op) =>
          this.runCreateStash(ctx, op, message, includeUntracked)
        );
        return { opId };
      }
      case 'applyStash': {
        const ctx = this.requireRepo(requireString(params, 'repoId'));
        const index = requireStashIndex(params);
        const opId = this.startOperation(ctx, 'stash', (op) =>
          this.runApplyOrPopStash(ctx, op, index, false)
        );
        return { opId };
      }
      case 'popStash': {
        const ctx = this.requireRepo(requireString(params, 'repoId'));
        const index = requireStashIndex(params);
        const opId = this.startOperation(ctx, 'stash', (op) =>
          this.runApplyOrPopStash(ctx, op, index, true)
        );
        return { opId };
      }
      case 'dropStash': {
        const ctx = this.requireRepo(requireString(params, 'repoId'));
        const index = requireStashIndex(params);
        const opId = this.startOperation(ctx, 'stash', (op) =>
          this.runDropStash(ctx, op, index)
        );
        return { opId };
      }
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
      case 'discard': {
        const ctx = this.requireRepo(requireString(params, 'repoId'));
        const rawPath = requireString(params, 'path');
        // Untracked directories are reported with a trailing slash by git.
        const trimmedPath =
          process.platform === 'win32'
            ? rawPath.replace(/[\\/]+$/, '')
            : rawPath.replace(/\/+$/, '');
        const filePath = this.requireRepoPath(ctx.root, trimmedPath);
        const opId = this.startOperation(ctx, 'discard', (op) =>
          this.runDiscard(ctx, op, filePath)
        );
        return { opId };
      }
      case 'stageHunks': {
        const ctx = this.requireRepo(requireString(params, 'repoId'));
        const filePath = this.requireRepoPath(ctx.root, requireString(params, 'path'));
        const selections = requireHunkSelections(params);
        const fingerprint = requireString(params, 'fingerprint');
        const opId = this.startOperation(ctx, 'stage', (op) =>
          this.runHunkSelection(ctx, op, filePath, selections, fingerprint, false)
        );
        return { opId };
      }
      case 'unstageHunks': {
        const ctx = this.requireRepo(requireString(params, 'repoId'));
        const filePath = this.requireRepoPath(ctx.root, requireString(params, 'path'));
        const selections = requireHunkSelections(params);
        const fingerprint = requireString(params, 'fingerprint');
        const opId = this.startOperation(ctx, 'unstage', (op) =>
          this.runHunkSelection(ctx, op, filePath, selections, fingerprint, true)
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
      case 'resolveConflict': {
        const ctx = this.requireRepo(requireString(params, 'repoId'));
        const filePath = this.requireRepoPath(ctx.root, requireString(params, 'path'));
        const resolution = requireConflictResolution(params);
        const opId = this.startOperation(ctx, 'resolve-conflict', (op) =>
          this.runResolveConflict(ctx, op, filePath, resolution)
        );
        return { opId };
      }
      case 'continueOperation': {
        const ctx = this.requireRepo(requireString(params, 'repoId'));
        const opId = this.startOperation(ctx, 'continue-operation', (op) =>
          this.runContinueOperation(ctx, op)
        );
        return { opId };
      }
      case 'abortOperation': {
        const ctx = this.requireRepo(requireString(params, 'repoId'));
        const opId = this.startOperation(ctx, 'abort-operation', (op) =>
          this.runAbortOperation(ctx, op)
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

  /**
   * Returns what the conflict pane needs for one path: whether the index still
   * has unmerged stages, which stages exist, and the work-tree text with any
   * conflict markers git left behind.
   */
  private async getConflict(repoId: string, rawPath: string): Promise<ConflictInfo> {
    const ctx = this.requireRepo(repoId);
    const rel = this.requireRepoPath(ctx.root, rawPath);
    const stages = await this.readUnmergedStages(ctx, rel);
    const operation = detectOperationInProgress(ctx.gitDir);
    const info: ConflictInfo = {
      path: rel,
      conflicted: stages.conflicted,
      exists: false,
      binary: false,
      tooLarge: false,
      hasBase: stages.hasBase,
      hasOurs: stages.hasOurs,
      hasTheirs: stages.hasTheirs,
      content: '',
    };
    if (operation) info.operation = operation;
    // Gitlinks and symlinks are not plain text and cannot be merged as text.
    if (isSpecialMode(stages.oursMode) || isSpecialMode(stages.theirsMode)) {
      info.binary = true;
      return info;
    }
    const full = this.fullRepoPath(ctx.root, rel);
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(full);
    } catch {
      return info;
    }
    if (stat.isSymbolicLink()) {
      info.exists = true;
      info.binary = true;
      return info;
    }
    if (!stat.isFile()) return info;
    this.assertInsideRealRoot(ctx.root, full);
    info.exists = true;
    let fd: number | undefined;
    try {
      fd = fs.openSync(full, 'r');
      const readSize = Math.min(stat.size, CONFLICT_MAX_BLOB_BYTES + 1);
      const buf = Buffer.alloc(readSize);
      const bytes = fs.readSync(fd, buf, 0, readSize, 0);
      const data = buf.subarray(0, bytes);
      const probe = data.subarray(0, Math.min(data.length, 8000));
      if (probe.includes(0)) {
        info.binary = true;
        info.tooLarge = stat.size > CONFLICT_MAX_BLOB_BYTES;
        return info;
      }
      let tooLarge = stat.size > CONFLICT_MAX_BLOB_BYTES;
      const textBytes =
        data.length > CONFLICT_MAX_BLOB_BYTES
          ? data.subarray(0, CONFLICT_MAX_BLOB_BYTES)
          : data;
      let lines = textBytes.toString('utf8').split('\n');
      if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
      if (lines.length > MAX_DIFF_LINES) {
        lines = lines.slice(0, MAX_DIFF_LINES);
        tooLarge = true;
      }
      info.content = lines.map((line) => line.replace(/\r$/, '')).join('\n');
      info.tooLarge = tooLarge;
    } catch {
      info.content = '';
    } finally {
      if (fd !== undefined) {
        try {
          fs.closeSync(fd);
        } catch {
          /* ignore */
        }
      }
    }
    return info;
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

  private async listStashes(repoId: string): Promise<StashEntry[]> {
    const ctx = this.requireRepo(repoId);
    const res = await this.run(['stash', 'list', `--format=${STASH_FORMAT}`], ctx.root, {
      readOnly: true,
      timeoutMs: READ_TIMEOUT_MS,
      maxBytes: 1024 * 1024,
    });
    return parseStashList(res.stdout);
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
      fingerprint: createHash('sha256').update(res.stdout).digest('hex'),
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
      fingerprint: createHash('sha256').update(res.stdout).digest('hex'),
    };
  }

  private async getRebasePlan(repoId: string, fromRaw: string): Promise<RebasePlan> {
    const ctx = this.requireRepo(repoId);
    return this.readRebasePlan(ctx, requireHash(fromRaw));
  }

  /**
   * Resolves the commits an interactive rebase starting at `from` would
   * replay. Merge commits are rejected so the todo list is a simple linear
   * sequence; root commits use `git rebase -i --root`.
   */
  private async readRebasePlan(ctx: RepoContext, fromRaw: string): Promise<RebasePlan> {
    const fromHint = requireHash(fromRaw);
    const verified = await this.run(
      ['rev-parse', '--verify', '--quiet', `${fromHint}^{commit}`],
      ctx.root,
      { readOnly: true, timeoutMs: READ_TIMEOUT_MS, okExitCodes: [0, 1] }
    );
    if (verified.code !== 0) throw new GitError('找不到开始变基的提交');
    const from = verified.stdout.trim();
    const headRes = await this.run(
      ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'],
      ctx.root,
      { readOnly: true, timeoutMs: READ_TIMEOUT_MS, okExitCodes: [0, 1] }
    );
    if (headRes.code !== 0) throw new GitError('当前分支还没有提交，无法进行交互式变基');
    const head = headRes.stdout.trim();
    const ancestor = await this.run(['merge-base', '--is-ancestor', from, head], ctx.root, {
      readOnly: true,
      timeoutMs: READ_TIMEOUT_MS,
      okExitCodes: [0, 1],
    });
    if (ancestor.code !== 0) {
      throw new GitError('只能从当前历史中的提交开始交互式变基');
    }
    const parentRes = await this.run(
      ['rev-parse', '--verify', '--quiet', `${from}^`],
      ctx.root,
      { readOnly: true, timeoutMs: READ_TIMEOUT_MS, okExitCodes: [0, 1] }
    );
    const base = parentRes.code === 0 ? parentRes.stdout.trim() : null;
    const range = base ? `${base}..${head}` : head;
    const merges = await this.run(['rev-list', '--merges', '--count', range], ctx.root, {
      readOnly: true,
      timeoutMs: READ_TIMEOUT_MS,
    });
    const mergeCount = Number(merges.stdout.trim() || '0');
    if (!Number.isFinite(mergeCount) || mergeCount > 0) {
      throw new GitError('当前版本不支持对包含合并提交的历史进行交互式变基');
    }
    const log = await this.run(
      ['log', '--reverse', '--no-color', `--format=${REBASE_PLAN_FORMAT}`, range],
      ctx.root,
      { readOnly: true, timeoutMs: READ_TIMEOUT_MS, maxBytes: 8 * 1024 * 1024 }
    );
    if (log.truncated) throw new GitError('提交历史过大，无法生成变基计划');
    const commits: RebasePlanCommit[] = parseRebasePlanLog(log.stdout);
    if (commits.length === 0) throw new GitError('没有可以变基的提交');
    return { from, base, head, commits };
  }

  private rebaseTempDir(ctx: RepoContext): string {
    const key = createHash('sha256').update(ctx.repoId).digest('hex').slice(0, 16);
    return path.join(os.tmpdir(), `gitdesk-rebase-${key}`);
  }

  private cleanupRebaseTemp(ctx: RepoContext): void {
    fs.rmSync(this.rebaseTempDir(ctx), { recursive: true, force: true });
  }

  private async runInteractiveRebase(
    ctx: RepoContext,
    op: ActiveOperation,
    from: string,
    head: string,
    steps: RebaseStep[]
  ): Promise<void> {
    if (!/^[0-9a-f]{40,64}$/i.test(head)) {
      throw new GitError('变基计划已失效，请重新打开后重试');
    }
    const plan = await this.readRebasePlan(ctx, from);
    if (plan.head !== head) {
      throw new GitError('提交历史已变化，请重新打开交互式变基');
    }
    if (steps.length !== plan.commits.length) {
      throw new GitError('变基计划与当前提交历史不一致，请重新打开后重试');
    }
    const byHash = new Map(plan.commits.map((c) => [c.hash.toLowerCase(), c]));
    const seen = new Set<string>();
    for (const step of steps) {
      const key = step.hash.toLowerCase();
      if (!byHash.has(key) || seen.has(key)) {
        throw new GitError('变基计划与当前提交历史不一致，请重新打开后重试');
      }
      seen.add(key);
    }
    const kept = steps.filter((s) => s.action !== 'drop');
    if (kept.length === 0) throw new GitError('至少保留一个提交');
    if (kept[0].action === 'squash' || kept[0].action === 'fixup') {
      throw new GitError('第一个提交不能使用 squash 或 fixup');
    }
    for (const step of kept) {
      if (step.action === 'reword' && !(step.message ?? '').trim()) {
        throw new GitError('reword 提交信息不能为空');
      }
    }

    const status = await this.getStatus(ctx.repoId);
    if (status.operationInProgress) {
      throw new GitError('当前有进行中的操作，请先继续或中止后再开始交互式变基');
    }
    if (status.head.detached) {
      throw new GitError('分离 HEAD 状态下不支持交互式变基，请先切换到分支');
    }
    if (status.files.length > 0) {
      throw new GitError('请先提交、暂存或储藏所有更改后再开始交互式变基');
    }

    const tmpDir = this.rebaseTempDir(ctx);
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.mkdirSync(tmpDir, { recursive: true });
    let keepFiles = false;
    try {
      const todo: string[] = [];
      let messageIndex = 0;
      for (const step of steps) {
        if (step.action === 'drop') continue;
        const commit = byHash.get(step.hash.toLowerCase());
        if (!commit) continue;
        if (step.action === 'reword') {
          const message = (step.message ?? '').trim();
          const file = path.join(tmpDir, `message-${messageIndex++}.txt`);
          fs.writeFileSync(file, `${message}\n`, 'utf8');
          todo.push(`pick ${commit.hash}`);
          todo.push(
            `exec ${shellQuote(toShellPath(this.gitPath))} commit --amend -F ${shellQuote(
              toShellPath(file)
            )}`
          );
        } else {
          todo.push(`${step.action} ${commit.hash}`);
        }
      }
      const todoPath = path.join(tmpDir, 'todo.txt');
      fs.writeFileSync(todoPath, `${todo.join('\n')}\n`, 'utf8');
      const args = [
        'rebase',
        '-i',
        '--empty=drop',
        ...(plan.base ? [plan.base] : ['--root']),
      ];
      await this.opRun(ctx, op, args, {
        GIT_SEQUENCE_EDITOR: 'cp "$GITDESK_REBASE_TODO"',
        GITDESK_REBASE_TODO: toShellPath(todoPath),
        GIT_EDITOR: 'true',
      });
    } catch (err) {
      // A conflict stops git with the rebase in progress. Remaining todo lines
      // (including reword `exec` commands) still point at these message files,
      // so keep them until a later continue/abort finishes the operation.
      keepFiles = detectOperationInProgress(ctx.gitDir) === 'rebase';
      throw err;
    } finally {
      if (!keepFiles) this.cleanupRebaseTemp(ctx);
    }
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

  private opRun(
    ctx: RepoContext,
    op: ActiveOperation,
    args: string[],
    env?: Record<string, string>
  ): Promise<GitRunResult> {
    return this.run(args, ctx.root, {
      signal: op.controller.signal,
      onStderrLine: this.progressHandler(ctx, op),
      ...(env ? { env } : {}),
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

  /**
   * Discards only the unstaged part of one path. Tracked files are restored
   * from the index (staged content stays); untracked files or directories are
   * removed with `git clean`, which never touches ignored paths.
   */
  private async runDiscard(
    ctx: RepoContext,
    op: ActiveOperation,
    rel: string
  ): Promise<void> {
    const res = await this.run(['status', '--porcelain=v2', '-z', '--', rel], ctx.root, {
      readOnly: true,
      timeoutMs: READ_TIMEOUT_MS,
      signal: op.controller.signal,
    });
    const report = parseStatusV2(res.stdout);
    const file = report.files.find((f) => f.path === rel || f.path === `${rel}/`);
    if (!file) throw new GitError(`该文件没有未暂存的更改：${rel}`);
    if (file.conflicted) throw new GitError('冲突文件请在冲突面板中解决');
    if (file.untracked) {
      await this.opRun(ctx, op, ['clean', '-f', '-d', '--', rel]);
      return;
    }
    if (!file.unstaged) throw new GitError(`该文件没有未暂存的更改：${rel}`);
    await this.opRun(ctx, op, ['restore', '--worktree', '--', rel]);
  }

  private async runHunkSelection(
    ctx: RepoContext,
    op: ActiveOperation,
    rel: string,
    selections: HunkSelection[],
    fingerprint: string,
    reverse: boolean
  ): Promise<void> {
    const res = await this.run(
      [
        'diff',
        ...(reverse ? ['--cached'] : []),
        '--no-color',
        '--no-ext-diff',
        '--no-textconv',
        '--',
        rel,
      ],
      ctx.root,
      {
        readOnly: true,
        timeoutMs: READ_TIMEOUT_MS,
        maxBytes: DIFF_MAX_STDOUT_BYTES,
        signal: op.controller.signal,
      }
    );
    if (res.truncated) {
      throw new GitError('差异过大，暂不支持按行暂存，请使用整文件暂存');
    }
    const actual = createHash('sha256').update(res.stdout).digest('hex');
    if (actual !== fingerprint) {
      throw new GitError('差异已变化，请刷新后重试');
    }
    const patch = buildHunkPatch(res.stdout, selections, reverse);
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gitdesk-hunk-'));
    const patchPath = path.join(tempDir, 'selection.patch');
    try {
      fs.writeFileSync(patchPath, patch, 'utf8');
      await this.opRun(ctx, op, [
        'apply',
        '--cached',
        '--whitespace=nowarn',
        '--recount',
        ...(reverse ? ['--reverse'] : []),
        patchPath,
      ]);
    } catch (err) {
      if (err instanceof GitError && !err.cancelled) {
        throw new GitError(reverse ? '无法取消暂存所选行，请刷新后重试' : '无法暂存所选行，请刷新后重试', {
          stderrTail: err.stderrTail,
          command: err.command,
        });
      }
      throw err;
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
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

  private async runCreateStash(
    ctx: RepoContext,
    op: ActiveOperation,
    message: string,
    includeUntracked: boolean
  ): Promise<void> {
    const status = await this.getStatus(ctx.repoId);
    if (status.operationInProgress) {
      throw new GitError('仓库有进行中的合并、变基、拣选或还原操作，无法创建 Stash');
    }
    const hasTrackedChanges = status.files.some(
      (f) => !f.untracked && !f.conflicted && (f.staged || f.unstaged)
    );
    const hasUntracked = status.files.some((f) => f.untracked);
    if (!hasTrackedChanges && !(includeUntracked && hasUntracked)) {
      throw new GitError(
        hasUntracked
          ? '没有可暂存的已跟踪修改；如需包含未跟踪文件，请勾选“包含未跟踪文件”'
          : '没有可暂存的本地修改'
      );
    }
    const args = ['stash', 'push'];
    if (includeUntracked) args.push('--include-untracked');
    const text = message.trim();
    if (text) args.push('-m', text);
    await this.opRun(ctx, op, args);
  }

  /**
   * Applies or pops one stash. git exits with code 1 when the patch conflicts;
   * that is not a failure from the user's point of view — the unmerged entries
   * show up in status and can be resolved with the conflict tools. Other exit
   * code 1 failures (e.g. local changes would be overwritten) still throw.
   */
  private async runApplyOrPopStash(
    ctx: RepoContext,
    op: ActiveOperation,
    index: number,
    pop: boolean
  ): Promise<void> {
    const ref = `stash@{${index}}`;
    const args = pop ? ['stash', 'pop', ref] : ['stash', 'apply', ref];
    const res = await this.run(args, ctx.root, {
      signal: op.controller.signal,
      okExitCodes: [0, 1],
    });
    if (res.code === 1 && !/(?:^|\n)CONFLICT \(/.test(`${res.stderr}\n${res.stdout}`)) {
      throw new GitError(`无法${pop ? '弹出' : '应用'} ${ref}`, { stderrTail: res.stderr });
    }
  }

  private async runDropStash(
    ctx: RepoContext,
    op: ActiveOperation,
    index: number
  ): Promise<void> {
    await this.opRun(ctx, op, ['stash', 'drop', `stash@{${index}}`]);
  }

  private async runResolveConflict(
    ctx: RepoContext,
    op: ActiveOperation,
    rel: string,
    resolution: ConflictResolution
  ): Promise<void> {
    const stages = await this.readUnmergedStages(ctx, rel);
    if (!stages.conflicted) throw new GitError(`文件没有未解决的冲突：${rel}`);
    if (resolution === 'mark-resolved') {
      await this.opRun(ctx, op, ['add', '--', rel]);
      return;
    }
    if (resolution === 'ours' || resolution === 'theirs') {
      const hasSide = resolution === 'ours' ? stages.hasOurs : stages.hasTheirs;
      if (!hasSide) {
        // The chosen side deleted the file: drop the work-tree copy and every stage.
        await this.opRun(ctx, op, ['rm', '-f', '--ignore-unmatch', '--', rel]);
        return;
      }
      await this.opRun(ctx, op, ['checkout', `--${resolution}`, '--', rel]);
      await this.opRun(ctx, op, ['add', '--', rel]);
      return;
    }
    // 'both': keep ours followed by theirs using git's union merge, so the
    // result never contains conflict markers and needs no manual editing.
    if (!stages.hasOurs || !stages.hasTheirs || !stages.oursOid || !stages.theirsOid) {
      throw new GitError('该冲突只有一方存在，无法保留双方版本');
    }
    if (isSpecialMode(stages.oursMode) || isSpecialMode(stages.theirsMode)) {
      throw new GitError('二进制或特殊文件冲突，无法自动保留双方版本');
    }
    const [ours, theirs, base] = await Promise.all([
      this.readConflictBlob(ctx, op, stages.oursOid),
      this.readConflictBlob(ctx, op, stages.theirsOid),
      stages.hasBase && stages.baseOid
        ? this.readConflictBlob(ctx, op, stages.baseOid)
        : Promise.resolve(''),
    ]);
    if (isBinaryText(ours) || isBinaryText(theirs) || isBinaryText(base)) {
      throw new GitError('二进制文件冲突，无法自动保留双方版本');
    }
    const full = this.fullRepoPath(ctx.root, rel);
    this.assertInsideRealRoot(ctx.root, full);
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gitdesk-merge-'));
    let merged: GitRunResult;
    try {
      const oursPath = path.join(tmpDir, 'ours');
      const basePath = path.join(tmpDir, 'base');
      const theirsPath = path.join(tmpDir, 'theirs');
      fs.writeFileSync(oursPath, ours, 'utf8');
      fs.writeFileSync(basePath, base, 'utf8');
      fs.writeFileSync(theirsPath, theirs, 'utf8');
      merged = await this.run(
        ['merge-file', '--union', '-p', oursPath, basePath, theirsPath],
        ctx.root,
        {
          signal: op.controller.signal,
          timeoutMs: READ_TIMEOUT_MS,
          maxBytes: CONFLICT_UNION_MAX_BYTES,
        }
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
    if (merged.truncated) {
      throw new GitError('合并后的内容过大，无法保留双方版本；请手动编辑后标记为已解决');
    }
    fs.writeFileSync(full, merged.stdout, 'utf8');
    await this.opRun(ctx, op, ['add', '--', rel]);
  }

  private async runContinueOperation(ctx: RepoContext, op: ActiveOperation): Promise<void> {
    const current = detectOperationInProgress(ctx.gitDir);
    if (!current) throw new GitError('当前没有进行中的合并、变基、拣选或还原操作');
    const unmerged = await this.run(['ls-files', '-u', '-z'], ctx.root, {
      readOnly: true,
      timeoutMs: READ_TIMEOUT_MS,
      signal: op.controller.signal,
    });
    if (unmerged.stdout.length > 0) {
      throw new GitError('仍有未解决的冲突，请先解决全部冲突');
    }
    await this.opRun(ctx, op, inProgressArgs(current, '--continue'));
    if (!detectOperationInProgress(ctx.gitDir)) this.cleanupRebaseTemp(ctx);
  }

  private async runAbortOperation(ctx: RepoContext, op: ActiveOperation): Promise<void> {
    const current = detectOperationInProgress(ctx.gitDir);
    if (!current) throw new GitError('当前没有进行中的合并、变基、拣选或还原操作');
    await this.opRun(ctx, op, inProgressArgs(current, '--abort'));
    if (!detectOperationInProgress(ctx.gitDir)) this.cleanupRebaseTemp(ctx);
  }

  /** Reads the unmerged index stages (1=base, 2=ours, 3=theirs) for one path. */
  private async readUnmergedStages(ctx: RepoContext, rel: string): Promise<UnmergedStages> {
    const res = await this.run(['ls-files', '-u', '-z', '--', rel], ctx.root, {
      readOnly: true,
      timeoutMs: READ_TIMEOUT_MS,
    });
    const stages: UnmergedStages = {
      conflicted: false,
      hasBase: false,
      hasOurs: false,
      hasTheirs: false,
    };
    for (const token of res.stdout.split('\0')) {
      if (!token) continue;
      const tab = token.indexOf('\t');
      if (tab < 0 || token.slice(tab + 1) !== rel) continue;
      const parts = token.slice(0, tab).split(' ');
      if (parts.length < 3) continue;
      const mode = parts[0];
      const oid = parts[1];
      const stage = Number(parts[2]);
      if (stage === 1) {
        stages.hasBase = true;
        stages.baseOid = oid;
      } else if (stage === 2) {
        stages.hasOurs = true;
        stages.oursOid = oid;
        stages.oursMode = mode;
      } else if (stage === 3) {
        stages.hasTheirs = true;
        stages.theirsOid = oid;
        stages.theirsMode = mode;
      }
    }
    stages.conflicted = stages.hasBase || stages.hasOurs || stages.hasTheirs;
    return stages;
  }

  private async readConflictBlob(
    ctx: RepoContext,
    op: ActiveOperation,
    oid: string
  ): Promise<string> {
    const res = await this.run(['cat-file', 'blob', oid], ctx.root, {
      readOnly: true,
      timeoutMs: READ_TIMEOUT_MS,
      signal: op.controller.signal,
      maxBytes: CONFLICT_MAX_BLOB_BYTES,
    });
    if (res.truncated) {
      throw new GitError('文件过大，无法自动保留双方版本；请手动编辑后标记为已解决');
    }
    return res.stdout;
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

  /**
   * Validates a work-tree-relative path supplied by the renderer and returns
   * it in git's forward-slash form. Anything absolute, parent-escaping or
   * inside `.git` is rejected before it can reach a git command or fs call.
   */
  private requireRepoPath(root: string, raw: string): string {
    if (!raw || raw.includes('\0')) throw new GitError('非法的文件路径');
    const unix = process.platform === 'win32' ? raw.replace(/\\/g, '/') : raw;
    if (unix.startsWith('/') || /^[A-Za-z]:/.test(unix)) {
      throw new GitError('非法的文件路径');
    }
    const normalized = path.posix.normalize(unix);
    if (normalized === '.' || normalized === '..' || normalized.startsWith('../')) {
      throw new GitError('非法的文件路径');
    }
    const segments = normalized.split('/');
    if (segments.some((s) => s === '' || s === '.' || s === '..' || s === '.git')) {
      throw new GitError('非法的文件路径');
    }
    const full = path.resolve(root, ...segments);
    if (!full.startsWith(path.resolve(root) + path.sep)) {
      throw new GitError('非法的文件路径');
    }
    return normalized;
  }

  private fullRepoPath(root: string, rel: string): string {
    return path.resolve(root, ...rel.split('/'));
  }

  /** Refuses a path that resolves (through symlinks) outside the repository. */
  private assertInsideRealRoot(root: string, full: string): void {
    try {
      const realRoot = fs.realpathSync(root);
      const real = fs.realpathSync(full);
      if (real !== realRoot && !real.startsWith(realRoot + path.sep)) {
        throw new GitError('非法的文件路径');
      }
    } catch (err) {
      if (err instanceof GitError) throw err;
      // Missing files are reported through `exists: false` instead.
    }
  }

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

function optionalString(params: Params, key: string): string {
  const v = params[key];
  if (v === undefined) return '';
  if (typeof v !== 'string') throw new GitError(`参数 ${key} 必须是字符串`);
  return v;
}

function requireStashIndex(params: Params): number {
  const v = params.index;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) {
    throw new GitError('参数 index 必须是非负整数');
  }
  return v;
}

function requireHunkSelections(params: Params): HunkSelection[] {
  const raw = params.selections;
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new GitError('参数 selections 必须是非空数组');
  }
  const out: HunkSelection[] = [];
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) {
      throw new GitError('差异选择格式无效');
    }
    const obj = item as Record<string, unknown>;
    const hunk = obj.hunk;
    if (typeof hunk !== 'number' || !Number.isInteger(hunk) || hunk < 0) {
      throw new GitError('差异块索引无效');
    }
    const lines = obj.lines;
    if (lines === undefined) {
      out.push({ hunk });
      continue;
    }
    if (!Array.isArray(lines) || lines.length === 0) {
      throw new GitError('请选择要暂存的新增或删除行');
    }
    const nums: number[] = [];
    for (const li of lines) {
      if (typeof li !== 'number' || !Number.isInteger(li) || li < 0) {
        throw new GitError('差异行索引无效');
      }
      nums.push(li);
    }
    out.push({ hunk, lines: nums });
  }
  return out;
}

function requireRebaseSteps(params: Params): RebaseStep[] {
  const raw = params.steps;
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new GitError('参数 steps 必须是非空数组');
  }
  const out: RebaseStep[] = [];
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) {
      throw new GitError('变基计划格式无效');
    }
    const obj = item as Record<string, unknown>;
    const hash = obj.hash;
    if (typeof hash !== 'string' || !/^[0-9a-fA-F]{4,64}$/.test(hash)) {
      throw new GitError('变基提交哈希无效');
    }
    const action = obj.action;
    if (
      action !== 'pick' &&
      action !== 'reword' &&
      action !== 'squash' &&
      action !== 'fixup' &&
      action !== 'drop'
    ) {
      throw new GitError(`不支持的变基操作：${String(action)}`);
    }
    const message = obj.message;
    if (message !== undefined && typeof message !== 'string') {
      throw new GitError('参数 message 必须是字符串');
    }
    out.push({
      hash,
      action,
      ...(message !== undefined ? { message } : {}),
    });
  }
  return out;
}

function toShellPath(p: string): string {
  return p.replace(/\\/g, '/');
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

/** Validates the optional pull strategy; omitting it keeps the safe ff-only default. */
function requirePullMode(params: Params): PullMode {
  const v = params.mode;
  if (v === undefined || v === 'ff-only') return 'ff-only';
  if (v === 'merge' || v === 'rebase') return v;
  throw new GitError(`不支持的拉取方式：${String(v)}`);
}

function requireConflictResolution(params: Params): ConflictResolution {
  const v = params.resolution;
  if (v === 'ours' || v === 'theirs' || v === 'both' || v === 'mark-resolved') return v;
  throw new GitError(`不支持的冲突解决方式：${String(v)}`);
}

function isRegularFileMode(mode: string | undefined): boolean {
  return mode === '100644' || mode === '100755';
}

/** Gitlinks and symlinks cannot be merged or displayed as plain text. */
function isSpecialMode(mode: string | undefined): boolean {
  return mode !== undefined && !isRegularFileMode(mode);
}

function isBinaryText(text: string): boolean {
  return text.includes('\0');
}

/** Maps an in-progress multi-step operation to its git subcommand. */
function inProgressArgs(kind: InProgressOperation, action: '--continue' | '--abort'): string[] {
  if (kind === 'merge') return ['merge', action];
  if (kind === 'rebase') return ['rebase', action];
  if (kind === 'cherry-pick') return ['cherry-pick', action];
  return ['revert', action];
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
