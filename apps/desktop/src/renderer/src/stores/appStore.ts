/**
 * Renderer state store (Zustand) and all UI-side workflows.
 *
 * Data flow:
 *   UI action -> window.gitdesk.invoke(method, params) -> main -> worker
 *   worker events -> window.gitdesk.onEvent -> handleDesktopEvent -> store
 *
 * Concurrency rules encoded here:
 * - every async read is guarded by a monotonically increasing sequence number
 *   (openSeq/logSeq/diffSeq/detailSeq), so a slow response for an older
 *   request can never overwrite newer state (load-more pagination racing a
 *   refresh is the common case)
 * - mutations rely on worker operation events + repo-changed hints to refresh
 *   the views (the worker pauses watcher hints during an operation and emits
 *   one full refresh when the queue drains)
 * - watcher hints are debounced in the UI as well
 */
import { create } from 'zustand';
import type {
  BranchInfo,
  CommitDetail,
  DiffResult,
  GraphCommit,
  LogPage,
  OperationEvent,
  OperationKind,
  OperationPhase,
  OperationProgress,
  RepoInfo,
  StatusReport,
} from '@gitdesk/git-core';
import type { DesktopEvent, RecentRepo } from '@shared/ipc';
import { LOG_PAGE_LIMIT } from '../utils';

export type ViewTab = 'history' | 'changes';

export type DiffTarget =
  | { kind: 'working'; path: string; staged: boolean }
  | { kind: 'commit'; hash: string; path: string };

export interface ActiveOperationUi {
  opId: string;
  kind: OperationKind;
  phase: OperationPhase;
  progress?: OperationProgress;
}

export interface ErrorInfo {
  message: string;
  /** Optional diagnostics: git stderr tail + the command that was run. */
  detail?: string;
}

export interface AppState {
  booted: boolean;
  recents: RecentRepo[];
  repo: RepoInfo | null;
  opening: boolean;
  status: StatusReport | null;
  branches: BranchInfo[];
  commits: GraphCommit[];
  logCursor: string | null;
  logHasMore: boolean;
  logLoading: boolean;
  activeTab: ViewTab;
  /** Currently running mutation (only one at a time per repo). */
  op: ActiveOperationUi | null;
  error: ErrorInfo | null;
  commitMessage: string;
  amend: boolean;
  pullMode: 'ff-only' | 'merge';
  selectedCommitHash: string | null;
  commitDetail: CommitDetail | null;
  commitLoading: boolean;
  diffTarget: DiffTarget | null;
  diff: DiffResult | null;
  diffLoading: boolean;
  diffError: string | null;
}

function emptyRepoState(): Partial<AppState> {
  return {
    repo: null,
    status: null,
    branches: [],
    commits: [],
    logCursor: null,
    logHasMore: false,
    logLoading: false,
    activeTab: 'history',
    op: null,
    error: null,
    commitMessage: '',
    amend: false,
    selectedCommitHash: null,
    commitDetail: null,
    commitLoading: false,
    diffTarget: null,
    diff: null,
    diffLoading: false,
    diffError: null,
  };
}

export const useAppStore = create<AppState>(() => ({
  booted: false,
  recents: [],
  repo: null,
  opening: false,
  status: null,
  branches: [],
  commits: [],
  logCursor: null,
  logHasMore: false,
  logLoading: false,
  activeTab: 'history',
  op: null,
  error: null,
  commitMessage: '',
  amend: false,
  pullMode: 'ff-only',
  selectedCommitHash: null,
  commitDetail: null,
  commitLoading: false,
  diffTarget: null,
  diff: null,
  diffLoading: false,
  diffError: null,
}));

// ------------------------------------------------------------ module state

let eventRegistered = false;
let openSeq = 0;
let logSeq = 0;
let diffSeq = 0;
let detailSeq = 0;
let statusTimer: ReturnType<typeof setTimeout> | null = null;
let allTimer: ReturnType<typeof setTimeout> | null = null;

function api<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
  return window.gitdesk.invoke<T>(method, params);
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function setError(message: string, detail?: string): void {
  useAppStore.setState({ error: { message, detail } });
}

export function clearError(): void {
  useAppStore.setState({ error: null });
}

// ------------------------------------------------------------------ startup

export async function initApp(): Promise<void> {
  if (!eventRegistered) {
    eventRegistered = true;
    window.gitdesk.onEvent(handleDesktopEvent);
  }
  try {
    const recents = await api<RecentRepo[]>('listRecents');
    useAppStore.setState({ recents, booted: true });
  } catch (err) {
    useAppStore.setState({ booted: true });
    setError('读取最近仓库失败', errorMessage(err));
  }
}

export async function refreshRecents(): Promise<void> {
  try {
    useAppStore.setState({ recents: await api<RecentRepo[]>('listRecents') });
  } catch {
    // Recents are a convenience; a failure here is not worth an error banner.
  }
}

// ----------------------------------------------------------- repository flow

export async function openRepoFlow(): Promise<void> {
  if (useAppStore.getState().opening) return;
  try {
    const selected = await api<string | null>('chooseRepo');
    if (selected) await openRepoByPath(selected);
  } catch (err) {
    setError('选择仓库失败', errorMessage(err));
  }
}

export async function openRepoByPath(repoPath: string): Promise<void> {
  const seq = ++openSeq;
  const previous = useAppStore.getState().repo;
  useAppStore.setState({ opening: true, error: null });
  try {
    const info = await api<RepoInfo>('openRepo', { path: repoPath });
    if (seq !== openSeq) return;
    // Invalidate every in-flight read of the previous repository.
    logSeq++;
    diffSeq++;
    detailSeq++;
    useAppStore.setState({ ...emptyRepoState(), repo: info, opening: false });
    if (previous && previous.repoId !== info.repoId) {
      // Release the previous repo's watcher/cache; failure here is harmless.
      void api('closeRepo', { repoId: previous.repoId }).catch(() => undefined);
    }
    void refreshRecents();
    await refreshAll();
  } catch (err) {
    if (seq === openSeq) {
      useAppStore.setState({ opening: false });
      setError('打开仓库失败', errorMessage(err));
    }
  }
}

export async function closeRepo(): Promise<void> {
  const repo = useAppStore.getState().repo;
  if (!repo) return;
  openSeq++;
  logSeq++;
  diffSeq++;
  detailSeq++;
  try {
    await api('closeRepo', { repoId: repo.repoId });
  } catch {
    // Even if the worker is gone, return to the welcome screen.
  }
  const { pullMode } = useAppStore.getState();
  useAppStore.setState({ ...emptyRepoState(), opening: false, pullMode });
  void refreshRecents();
}

// ------------------------------------------------------------------- reads

export async function refreshAll(): Promise<void> {
  if (!useAppStore.getState().repo) return;
  await Promise.allSettled([refreshStatus(), refreshBranches(), refreshLog(true)]);
}

export async function refreshStatus(): Promise<void> {
  const repo = useAppStore.getState().repo;
  if (!repo) return;
  try {
    const status = await api<StatusReport>('getStatus', { repoId: repo.repoId });
    if (useAppStore.getState().repo?.repoId === repo.repoId) {
      useAppStore.setState({ status });
    }
  } catch (err) {
    if (useAppStore.getState().repo?.repoId === repo.repoId) {
      setError('读取仓库状态失败', errorMessage(err));
    }
  }
}

export async function refreshBranches(): Promise<void> {
  const repo = useAppStore.getState().repo;
  if (!repo) return;
  try {
    const branches = await api<BranchInfo[]>('listBranches', { repoId: repo.repoId });
    if (useAppStore.getState().repo?.repoId === repo.repoId) {
      useAppStore.setState({ branches });
    }
  } catch (err) {
    if (useAppStore.getState().repo?.repoId === repo.repoId) {
      setError('读取分支失败', errorMessage(err));
    }
  }
}

/**
 * Loads a page of history. `reset` replaces the list from the newest commit;
 * otherwise the next page is appended using the opaque cursor. Stale responses
 * (superseded by another request or by switching repositories) are dropped.
 */
export async function refreshLog(reset: boolean): Promise<void> {
  const state = useAppStore.getState();
  const repo = state.repo;
  if (!repo) return;
  if (!reset && (!state.logHasMore || state.logLoading || state.logCursor === null)) return;
  const seq = ++logSeq;
  const cursor = reset ? null : state.logCursor;
  useAppStore.setState({ logLoading: true });
  try {
    const page = await api<LogPage>('getLog', {
      repoId: repo.repoId,
      cursor,
      limit: LOG_PAGE_LIMIT,
    });
    const cur = useAppStore.getState();
    if (seq !== logSeq || cur.repo?.repoId !== repo.repoId) return;
    useAppStore.setState({
      commits: reset ? page.commits : [...cur.commits, ...page.commits],
      logCursor: page.nextCursor,
      logHasMore: page.hasMore,
      logLoading: false,
    });
  } catch (err) {
    if (seq === logSeq) {
      useAppStore.setState({ logLoading: false });
      setError('读取提交历史失败', errorMessage(err));
    }
  }
}

export function loadMoreLog(): void {
  void refreshLog(false);
}

export async function selectCommit(hash: string): Promise<void> {
  const repo = useAppStore.getState().repo;
  if (!repo) return;
  const seq = ++detailSeq;
  diffSeq++;
  useAppStore.setState({
    selectedCommitHash: hash,
    commitDetail: null,
    commitLoading: true,
    diffTarget: null,
    diff: null,
    diffError: null,
    diffLoading: false,
    activeTab: 'history',
  });
  try {
    const detail = await api<CommitDetail>('getCommit', { repoId: repo.repoId, hash });
    if (seq !== detailSeq || useAppStore.getState().repo?.repoId !== repo.repoId) return;
    useAppStore.setState({ commitDetail: detail, commitLoading: false });
    const first = detail.files[0];
    if (first) void selectCommitFile(hash, first.path);
  } catch (err) {
    if (seq === detailSeq) {
      useAppStore.setState({ commitLoading: false });
      setError('读取提交详情失败', errorMessage(err));
    }
  }
}

export async function selectCommitFile(hash: string, filePath: string): Promise<void> {
  const repo = useAppStore.getState().repo;
  if (!repo) return;
  const seq = ++diffSeq;
  useAppStore.setState({
    diffTarget: { kind: 'commit', hash, path: filePath },
    diff: null,
    diffLoading: true,
    diffError: null,
  });
  try {
    const diff = await api<DiffResult>('getCommitDiff', {
      repoId: repo.repoId,
      hash,
      path: filePath,
    });
    if (seq !== diffSeq || useAppStore.getState().repo?.repoId !== repo.repoId) return;
    useAppStore.setState({ diff, diffLoading: false });
  } catch (err) {
    if (seq === diffSeq) {
      useAppStore.setState({ diffLoading: false, diffError: errorMessage(err) });
    }
  }
}

export async function selectWorkingFile(filePath: string, staged: boolean): Promise<void> {
  const repo = useAppStore.getState().repo;
  if (!repo) return;
  const seq = ++diffSeq;
  useAppStore.setState({
    diffTarget: { kind: 'working', path: filePath, staged },
    diff: null,
    diffLoading: true,
    diffError: null,
  });
  try {
    const diff = await api<DiffResult>('getDiff', {
      repoId: repo.repoId,
      path: filePath,
      staged,
    });
    if (seq !== diffSeq || useAppStore.getState().repo?.repoId !== repo.repoId) return;
    useAppStore.setState({ diff, diffLoading: false });
  } catch (err) {
    if (seq === diffSeq) {
      useAppStore.setState({ diffLoading: false, diffError: errorMessage(err) });
    }
  }
}

// --------------------------------------------------------------- mutations

async function invokeOp(method: string, params: Record<string, unknown>): Promise<void> {
  try {
    await api(method, params);
  } catch (err) {
    setError('操作请求失败', errorMessage(err));
  }
}

function repoIdOrNull(): string | null {
  return useAppStore.getState().repo?.repoId ?? null;
}

export function stagePaths(paths: string[]): void {
  const repoId = repoIdOrNull();
  if (!repoId || paths.length === 0) return;
  void invokeOp('stage', { repoId, paths });
}

export function unstagePaths(paths: string[]): void {
  const repoId = repoIdOrNull();
  if (!repoId || paths.length === 0) return;
  void invokeOp('unstage', { repoId, paths });
}

export function commitChanges(): void {
  const state = useAppStore.getState();
  const repoId = state.repo?.repoId ?? null;
  if (!repoId) return;
  const message = state.commitMessage.trim();
  if (!message) {
    setError('请输入提交信息');
    return;
  }
  const staged = state.status ? state.status.files.filter((f) => f.staged).length : 0;
  if (staged === 0 && !state.amend) {
    setError('没有已暂存的更改可提交');
    return;
  }
  if (state.amend) {
    const ok = window.confirm('确定要修改（amend）上一次提交吗？\n这会改写提交历史，已推送的提交需要强制推送才能更新远端。');
    if (!ok) return;
  }
  void invokeOp('commit', { repoId, message, amend: state.amend });
}

export function checkoutBranch(branch: string): void {
  const repoId = repoIdOrNull();
  if (!repoId || !branch) return;
  void invokeOp('checkout', { repoId, branch });
}

export function createAndCheckoutBranch(name: string): void {
  const repoId = repoIdOrNull();
  const trimmed = name.trim();
  if (!repoId) return;
  if (!trimmed) {
    setError('请输入分支名');
    return;
  }
  void invokeOp('createBranch', { repoId, name: trimmed, checkout: true });
}

export function deleteBranch(name: string): void {
  const repoId = repoIdOrNull();
  if (!repoId || !name) return;
  const ok = window.confirm(`删除本地分支 ${name}？\n只会删除已合并的分支（git branch -d），未合并的分支不会被删除。`);
  if (!ok) return;
  void invokeOp('deleteBranch', { repoId, name });
}

export function fetchRemote(): void {
  const repoId = repoIdOrNull();
  if (repoId) void invokeOp('fetch', { repoId });
}

export function pullRemote(): void {
  const state = useAppStore.getState();
  const repoId = state.repo?.repoId ?? null;
  if (repoId) void invokeOp('pull', { repoId, mode: state.pullMode });
}

export function pushRemote(): void {
  const state = useAppStore.getState();
  const repoId = state.repo?.repoId ?? null;
  if (!repoId || !state.status) return;
  const branch = state.status.head.branch;
  if (!branch) {
    setError('当前处于分离 HEAD 状态，无法推送；请先切换到本地分支');
    return;
  }
  if (!state.status.upstream) {
    const ok = window.confirm(`当前分支 ${branch} 没有上游分支。\n是否推送到 origin/${branch} 并设置上游？`);
    if (!ok) return;
    void invokeOp('push', { repoId, setUpstream: true });
  } else {
    void invokeOp('push', { repoId, setUpstream: false });
  }
}

export function cancelOperation(): void {
  const op = useAppStore.getState().op;
  if (!op) return;
  void api('cancel', { opId: op.opId }).catch((err: unknown) => {
    setError('取消操作失败', errorMessage(err));
  });
}

// ----------------------------------------------------------------- UI state

export function setActiveTab(tab: ViewTab): void {
  useAppStore.setState({ activeTab: tab });
}

export function setCommitMessage(value: string): void {
  useAppStore.setState({ commitMessage: value });
}

export function setAmend(value: boolean): void {
  const state = useAppStore.getState();
  const patch: Partial<AppState> = { amend: value };
  if (value && !state.commitMessage.trim() && state.commits.length > 0) {
    // Convenience: amending an empty message box reuses the HEAD subject.
    patch.commitMessage = state.commits[0].subject;
  }
  useAppStore.setState(patch);
}

export function setPullMode(mode: 'ff-only' | 'merge'): void {
  useAppStore.setState({ pullMode: mode });
}

// -------------------------------------------------------------------- events

function handleOperationEvent(ev: OperationEvent): void {
  const state = useAppStore.getState();
  if (!state.repo || ev.repoId !== state.repo.repoId) return;
  switch (ev.phase) {
    case 'start':
      useAppStore.setState({
        op: { opId: ev.opId, kind: ev.kind, phase: 'start' },
      });
      return;
    case 'progress': {
      const cur = useAppStore.getState();
      if (cur.op && cur.op.opId === ev.opId) {
        useAppStore.setState({
          op: { ...cur.op, phase: 'progress', progress: ev.progress },
        });
      }
      return;
    }
    case 'done': {
      const cur = useAppStore.getState();
      const patch: Partial<AppState> = {};
      if (cur.op && cur.op.opId === ev.opId) patch.op = null;
      if (ev.kind === 'commit') {
        patch.commitMessage = '';
        patch.amend = false;
      }
      useAppStore.setState(patch);
      // Views refresh via the repo-changed ('all') hint the worker emits when
      // the operation queue drains; no explicit refresh is needed here.
      return;
    }
    case 'cancelled': {
      const cur = useAppStore.getState();
      if (cur.op && cur.op.opId === ev.opId) useAppStore.setState({ op: null });
      return;
    }
    case 'error': {
      const cur = useAppStore.getState();
      const detail = [ev.stderrTail, ev.command ? `$ ${ev.command}` : '']
        .filter((x): x is string => !!x)
        .join('\n\n');
      const patch: Partial<AppState> = {
        error: { message: ev.error ?? '操作失败', detail: detail || undefined },
      };
      if (cur.op && cur.op.opId === ev.opId) patch.op = null;
      useAppStore.setState(patch);
      return;
    }
  }
}

function scheduleStatusRefresh(): void {
  if (statusTimer) clearTimeout(statusTimer);
  statusTimer = setTimeout(() => {
    statusTimer = null;
    void refreshStatus();
  }, 120);
}

function scheduleAllRefresh(): void {
  if (allTimer) clearTimeout(allTimer);
  allTimer = setTimeout(() => {
    allTimer = null;
    if (statusTimer) {
      clearTimeout(statusTimer);
      statusTimer = null;
    }
    void refreshAll();
  }, 120);
}

function handleDesktopEvent(event: DesktopEvent): void {
  if (event.type === 'operation') {
    handleOperationEvent(event.event);
    return;
  }
  if (event.type === 'repo-changed') {
    const state = useAppStore.getState();
    if (!state.repo || state.repo.repoId !== event.repoId) return;
    if (event.hint === 'all') scheduleAllRefresh();
    else scheduleStatusRefresh();
    return;
  }
  if (event.type === 'worker-restarted') {
    // Main has already re-opened the tracked repos in the new worker.
    useAppStore.setState({ op: null });
    if (useAppStore.getState().repo) void refreshAll();
    void refreshRecents();
    return;
  }
  if (event.type === 'menu') {
    if (event.action === 'open-repo') void openRepoFlow();
    else if (event.action === 'refresh') void refreshAll();
  }
}
