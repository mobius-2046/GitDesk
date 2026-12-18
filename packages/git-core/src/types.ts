/**
 * Public data contracts of the GitDesk core engine.
 *
 * Everything here is plain JSON-serializable data: the desktop app transfers
 * these objects across the renderer <-> main <-> utilityProcess boundary, so
 * no class instances, functions or Buffers may leak into them.
 */

export type OperationKind =
  | 'stage'
  | 'unstage'
  | 'commit'
  | 'checkout'
  | 'create-branch'
  | 'delete-branch'
  | 'fetch'
  | 'pull'
  | 'push'
  | 'resolve-conflict'
  | 'continue-operation'
  | 'abort-operation'
  | 'stash'
  | 'rebase'
  | 'discard';

/**
 * Pull strategy used by `pull`:
 * - 'ff-only': refuse to pull when local and upstream have diverged
 * - 'merge': integrate upstream with a merge commit (--no-rebase --no-edit)
 * - 'rebase': replay local commits on top of upstream (--rebase)
 */
export type PullMode = 'ff-only' | 'merge' | 'rebase';

export type OperationPhase = 'start' | 'progress' | 'done' | 'error' | 'cancelled';

export interface OperationProgress {
  /** 0-100 when git reports a percentage; undefined for free-form progress lines. */
  percent?: number;
  /** Human-readable progress text, already trimmed from git's stderr. */
  text: string;
}

export interface OperationEvent {
  opId: string;
  repoId: string;
  kind: OperationKind;
  phase: OperationPhase;
  progress?: OperationProgress;
  /** User-facing message for phase === 'error'. */
  error?: string;
  /** Tail of git's stderr for phase === 'error' (copyable diagnostics). */
  stderrTail?: string;
  /** The actual git command line that was run, for diagnostics. */
  command?: string;
}

export interface RepoInfo {
  /** Stable id of an open repository: its absolute root path. */
  repoId: string;
  root: string;
  name: string;
  gitVersion: string;
}

export interface UpstreamInfo {
  name: string;
  ahead: number;
  behind: number;
}

export interface HeadInfo {
  /** Current branch name, or null when detached / unborn. */
  branch: string | null;
  /** HEAD commit oid, or null for an unborn branch (no commits yet). */
  oid: string | null;
  detached: boolean;
}

export interface FileStatus {
  /** Path relative to the repository root (forward slashes on Windows). */
  path: string;
  /** Previous path for renames/copies. */
  origPath?: string;
  /** Index (staged) status code, e.g. 'M', 'A', 'R', '.', '?'. */
  index: string;
  /** Working tree status code, e.g. 'M', 'D', '.', '?'. */
  worktree: string;
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
  conflicted: boolean;
}

export type InProgressOperation = 'merge' | 'rebase' | 'cherry-pick' | 'revert';

export interface StatusReport {
  head: HeadInfo;
  upstream?: UpstreamInfo;
  files: FileStatus[];
  /** Set when a merge/rebase/cherry-pick/revert is in progress. */
  operationInProgress?: InProgressOperation;
}

/** How a conflicted path should be resolved by `resolveConflict`. */
export type ConflictResolution = 'ours' | 'theirs' | 'both' | 'mark-resolved';

/**
 * Everything the conflict pane needs for one unmerged path.
 *
 * `content` is the working-tree file as git left it (usually containing
 * `<<<<<<<` / `=======` / `>>>>>>>` markers). It is empty for binary files,
 * missing files and files larger than the read limit.
 */
export interface ConflictInfo {
  path: string;
  /** True while the index still has unmerged entries for this path. */
  conflicted: boolean;
  /** The multi-step operation that is in progress, if any. */
  operation?: InProgressOperation;
  /** False when the file was deleted on one side and is absent from the worktree. */
  exists: boolean;
  binary: boolean;
  /** Content was cut at the byte or line limit. */
  tooLarge: boolean;
  hasBase: boolean;
  hasOurs: boolean;
  hasTheirs: boolean;
  /** Working-tree text (without the trailing newline); empty when not readable. */
  content: string;
}

export type RefKind = 'head' | 'branch' | 'remote' | 'tag' | 'other';

export interface RefLabel {
  kind: RefKind;
  name: string;
}

/** One horizontal band of the commit graph. */
export interface GraphLink {
  /** Lane index at the top edge of the row (or at the dot for 'out'). */
  from: number;
  /** Lane index at the bottom edge of the row (or at the dot for 'in'). */
  to: number;
  /**
   * 'through': straight line top -> bottom at lane `from`.
   * 'in': top at lane `from` curves into the dot at lane `to`.
   * 'out': leaves the dot at lane `from` and curves to the bottom at lane `to`.
   */
  kind: 'through' | 'in' | 'out';
}

export interface GraphRow {
  /** Lane of this commit's dot. */
  lane: number;
  links: GraphLink[];
}

export interface GraphCommit {
  hash: string;
  parents: string[];
  author: string;
  email: string;
  /** Unix seconds. */
  timestamp: number;
  subject: string;
  refs: RefLabel[];
  row: GraphRow;
}

export interface LogPage {
  commits: GraphCommit[];
  /** Opaque offset cursor for the next page, or null when there is no more. */
  nextCursor: string | null;
  hasMore: boolean;
}

export interface DiffLine {
  type: 'context' | 'add' | 'del' | 'meta';
  /** Line content WITHOUT the leading ' ', '+' or '-' marker. */
  text: string;
  oldLine?: number;
  newLine?: number;
}

export interface DiffHunk {
  /** Raw '@@ ... @@' header line. */
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: DiffLine[];
}

export interface DiffResult {
  path: string;
  oldPath?: string;
  binary: boolean;
  /** Set when the diff was truncated by size or line limits. */
  tooLarge: boolean;
  hunks: DiffHunk[];
  /**
   * Opaque fingerprint of the raw diff that produced `hunks`. Pass it back to
   * stageHunks/unstageHunks so a stale selection is rejected instead of
   * applying to changed content. Absent for synthetic untracked diffs.
   */
  fingerprint?: string;
}

export type RebaseStepAction = 'pick' | 'reword' | 'squash' | 'fixup' | 'drop';

/** One commit in an interactive rebase plan, oldest first. */
export interface RebasePlanCommit {
  hash: string;
  author: string;
  /** Author date in ISO 8601 form. */
  date: string;
  subject: string;
  /** Full commit message, used to prefill a reword editor. */
  message: string;
}

/**
 * Commits that an interactive rebase starting at `from` will replay.
 * `base` is the parent of `from`, or null when `from` is the root commit.
 */
export interface RebasePlan {
  from: string;
  base: string | null;
  head: string;
  commits: RebasePlanCommit[];
}

/** One user-edited step of the interactive rebase todo list. */
export interface RebaseStep {
  hash: string;
  action: RebaseStepAction;
  /** Replacement message; required for `reword`, ignored otherwise. */
  message?: string;
}

/**
 * Part of a unified diff selected by the user for a line/hunk stage operation.
 * `hunk` indexes `DiffResult.hunks`; `lines` indexes that hunk's `lines` and
 * may only contain add/del lines. Omit `lines` to select the whole hunk.
 */
export interface HunkSelection {
  hunk: number;
  lines?: number[];
}

export interface BranchInfo {
  name: string;
  fullName: string;
  oid: string;
  current: boolean;
  upstream?: string;
}

/** One entry of `git stash list`, newest first (index 0). */
export interface StashEntry {
  /** Position in the stash reflog, i.e. `stash@{index}`. */
  index: number;
  /** Full stash ref, e.g. `stash@{0}`. */
  ref: string;
  /** Commit oid of the stash. */
  hash: string;
  /** Branch recorded in git's stash subject, when present. */
  branch?: string;
  /** Custom message, or git's default description with branch stripped. */
  message: string;
  /** Committer date in ISO 8601 form (empty when git provided none). */
  date: string;
}

export interface CommitFile {
  path: string;
  oldPath?: string;
  /** Single-letter status (A/M/D/R/C/T) with rename score stripped. */
  status: string;
}

export interface CommitDetail {
  hash: string;
  parents: string[];
  author: string;
  email: string;
  timestamp: number;
  subject: string;
  refs: RefLabel[];
  files: CommitFile[];
}

export type RepoChangeHint = 'status' | 'all';

export type GitEvent =
  | { type: 'operation'; event: OperationEvent }
  | { type: 'repo-changed'; repoId: string; hint: RepoChangeHint };

export interface EngineOptions {
  /** Path to the git executable. Defaults to 'git' (resolved via PATH). */
  gitPath?: string;
  /** Called for every operation progress event and repository change hint. */
  onEvent?: (event: GitEvent) => void;
}

export interface EngineDeps {
  /** Overridable for tests; defaults to the real filesystem. */
  now?: () => number;
}
