/**
 * Renderer state store (Zustand) and all UI-side workflows.
 *
 * Data flow:
 *   UI action -> window.gitdesk.invoke(method, params) -> main -> worker
 *   worker events -> window.gitdesk.onEvent -> handleDesktopEvent -> store
 *
 * Multiple repositories can be open at the same time, one per tab. Each tab
 * owns an independent TabState keyed by the repository's root path (the
 * worker's repoId): status, history cursor, selection, diff, draft commit
 * message, running operation and error are all per repository. Only the
 * active tab is rendered; background tabs still react to worker events and
 * refresh themselves, so switching tabs never shows stale data.
 *
 * Concurrency rules encoded here:
 * - every async read is guarded by a per-repository monotonically increasing
 *   sequence number (status/branches/log/diff/detail), so a slow response for
 *   an older request can never overwrite newer state, and a response for a
 *   closed tab is dropped
 * - mutations rely on worker operation events + repo-changed hints to refresh
 *   the views (the worker pauses watcher hints during an operation and emits
 *   one full refresh when the queue drains)
 * - watcher hints are debounced per repository in the UI as well
 */
import { create } from 'zustand';
import type {
  BranchInfo,
  CommitDetail,
  ConflictInfo,
  ConflictResolution,
  DiffResult,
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
  RebaseStep,
  RepoInfo,
  StashEntry,
  StatusReport,
} from '@gitdesk/git-core';
import type { DesktopEvent, RecentRepo } from '@shared/ipc';
import { LOG_PAGE_LIMIT } from '../utils';

export type ViewTab = 'history' | 'changes' | 'stash';

export type DiffTarget =
  | { kind: 'working'; path: string; staged: boolean }
  | { kind: 'commit'; hash: string; path: string }
  | { kind: 'conflict'; path: string };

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

/** All state owned by one repository tab. */
export interface TabState {
  repo: RepoInfo;
  status: StatusReport | null;
  branches: BranchInfo[];
  stashes: StashEntry[];
  commits: GraphCommit[];
  logCursor: string | null;
  logHasMore: boolean;
  logLoading: boolean;
  activeTab: ViewTab;
  /** Currently running mutation for this repository (at most one at a time). */
  op: ActiveOperationUi | null;
  error: ErrorInfo | null;
  commitMessage: string;
  amend: boolean;
  pullMode: PullMode;
  selectedCommitHash: string | null;
  commitDetail: CommitDetail | null;
  commitLoading: boolean;
  diffTarget: DiffTarget | null;
  diff: DiffResult | null;
  diffLoading: boolean;
  diffError: string | null;
  /** Working-tree text and index-stage summary for the selected conflict. */
  conflict: ConflictInfo | null;
  conflictLoading: boolean;
  conflictError: string | null;
  rebaseOpen: boolean;
  rebasePlan: RebasePlan | null;
  rebaseLoading: boolean;
  rebaseError: string | null;
}

/** Global shell state: the tab strip, welcome screen and open dialog. */
export interface AppState {
  booted: boolean;
  recents: RecentRepo[];
  /** Open repository ids (absolute root paths), in tab order. */
  tabOrder: string[];
  activeRepoId: string | null;
  tabs: Record<string, TabState>;
  /** True while opening a repository (folder picker or openRepo IPC). */
  opening: boolean;
  /** Errors not tied to an open tab (e.g. the repository picker failed). */
  globalError: ErrorInfo | null;
  /** Whether the global Git command cheat-sheet dialog is open. */
  cheatsheetOpen: boolean;
}

/** localStorage key for the app-wide pull preference. */
const PULL_MODE_KEY = 'gitdesk.pullMode';

/**
 * Pull preference last chosen in the toolbar. It is app-wide (shared by new
 * tabs and kept across restarts) because "how I pull" is a personal habit
 * rather than a per-repository setting. Defaults to rebase.
 */
function loadPreferredPullMode(): PullMode {
  try {
    const raw = window.localStorage.getItem(PULL_MODE_KEY);
    if (raw === 'ff-only' || raw === 'merge' || raw === 'rebase') return raw;
  } catch {
    // Storage unavailable: fall back to the default silently.
  }
  return 'rebase';
}

function savePreferredPullMode(mode: PullMode): void {
  try {
    window.localStorage.setItem(PULL_MODE_KEY, mode);
  } catch {
    // A failed preference write must not break the pull itself.
  }
}

/** localStorage key for the repository tabs restored after a restart. */
const SESSION_KEY = 'gitdesk.session';
const SESSION_VERSION = 1;

interface PersistedSession {
  version: number;
  /** Repository root paths (the worker's repo ids), in tab order. */
  tabs: string[];
  /** Last active repository root path, if any. */
  active: string | null;
}

let restoringSession = false;

function loadPersistedSession(): PersistedSession | null {
  try {
    const raw = window.localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const record = parsed as Partial<PersistedSession>;
    if (record.version !== SESSION_VERSION || !Array.isArray(record.tabs)) return null;
    const tabs: string[] = [];
    for (const entry of record.tabs) {
      if (typeof entry !== 'string' || entry.length === 0 || tabs.includes(entry)) continue;
      tabs.push(entry);
    }
    if (tabs.length === 0) return null;
    const active =
      typeof record.active === 'string' && tabs.includes(record.active) ? record.active : null;
    return { version: SESSION_VERSION, tabs, active };
  } catch {
    return null;
  }
}

function persistSession(): void {
  if (restoringSession) return;
  const state = useAppStore.getState();
  const active =
    state.activeRepoId && state.tabs[state.activeRepoId] ? state.activeRepoId : null;
  try {
    if (state.tabOrder.length === 0) {
      window.localStorage.removeItem(SESSION_KEY);
      return;
    }
    const session: PersistedSession = {
      version: SESSION_VERSION,
      tabs: state.tabOrder,
      active,
    };
    window.localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  } catch {
    // Session persistence is best-effort; never block opening or closing tabs.
  }
}

/** Builds a fresh tab state for a newly opened repository. */
function createTabState(repo: RepoInfo): TabState {
  return {
    repo,
    status: null,
    branches: [],
    stashes: [],
    commits: [],
    logCursor: null,
    logHasMore: false,
    logLoading: false,
    activeTab: 'history',
    op: null,
    error: null,
    commitMessage: '',
    amend: false,
    pullMode: loadPreferredPullMode(),
    selectedCommitHash: null,
    commitDetail: null,
    commitLoading: false,
    diffTarget: null,
    diff: null,
    diffLoading: false,
    diffError: null,
    conflict: null,
    conflictLoading: false,
    conflictError: null,
    rebaseOpen: false,
    rebasePlan: null,
    rebaseLoading: false,
    rebaseError: null,
  };
}

export const useAppStore = create<AppState>(() => ({
  booted: false,
  recents: [],
  tabOrder: [],
  activeRepoId: null,
  tabs: {},
  opening: false,
  globalError: null,
  cheatsheetOpen: false,
}));

// ------------------------------------------------------------ derived hooks

/** Returns the active tab's state, or null when no repository is open. */
export function activeTabOf(state: AppState): TabState | null {
  const id = state.activeRepoId;
  return id ? state.tabs[id] ?? null : null;
}

/**
 * Subscribes a component to the active tab. Components inside the repository
 * shell only mount while a tab is active; the null case keeps the hook safe
 * during teardown or a fast tab switch.
 */
export function useActiveTab(): TabState | null {
  return useAppStore((s) => activeTabOf(s));
}

// ------------------------------------------------------------ module state

let eventRegistered = false;

type SeqKind = 'status' | 'branches' | 'stashes' | 'log' | 'diff' | 'detail' | 'conflict';

/**
 * Per-repository sequence numbers. They are never reset when a repository is
 * closed: a late response from a previous session of the same repository
 * must not match a fresh request's sequence number after it is reopened.
 */
const seqs: Record<SeqKind, Map<string, number>> = {
  status: new Map(),
  branches: new Map(),
  stashes: new Map(),
  log: new Map(),
  diff: new Map(),
  detail: new Map(),
  conflict: new Map(),
};

/** Debounce timers, keyed by repository id. */
const statusTimers = new Map<string, ReturnType<typeof setTimeout>>();
const allTimers = new Map<string, ReturnType<typeof setTimeout>>();

function nextSeq(kind: SeqKind, repoId: string): number {
  const next = (seqs[kind].get(repoId) ?? 0) + 1;
  seqs[kind].set(repoId, next);
  return next;
}

function isCurrent(kind: SeqKind, repoId: string, seq: number): boolean {
  if ((seqs[kind].get(repoId) ?? 0) !== seq) return false;
  return !!useAppStore.getState().tabs[repoId];
}

/** Invalidates every in-flight read for a repository. */
function invalidateSeqs(repoId: string): void {
  for (const map of Object.values(seqs)) {
    map.set(repoId, (map.get(repoId) ?? 0) + 1);
  }
}

function api<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
  return window.gitdesk.invoke<T>(method, params);
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function getTab(repoId: string): TabState | null {
  return useAppStore.getState().tabs[repoId] ?? null;
}

function activeRepoId(): string | null {
  return useAppStore.getState().activeRepoId;
}

/** Applies a partial update to one tab, leaving every other tab untouched. */
function patchTab(repoId: string, patch: Partial<TabState>): void {
  const state = useAppStore.getState();
  const tab = state.tabs[repoId];
  if (!tab) return;
  useAppStore.setState({ tabs: { ...state.tabs, [repoId]: { ...tab, ...patch } } });
}

function setTabError(repoId: string, message: string, detail?: string): void {
  patchTab(repoId, { error: { message, detail } });
}

/**
 * Reports an error for a tab (defaults to the active repository). Passing
 * `null` targets the app-level banner instead — used when opening a
 * repository fails, because the failure belongs to the action rather than to
 * whichever tab happens to be active.
 */
export function setError(
  message: string,
  detail?: string,
  repoId: string | null = activeRepoId()
): void {
  if (repoId && getTab(repoId)) {
    setTabError(repoId, message, detail);
    return;
  }
  useAppStore.setState({ globalError: { message, detail } });
}

export function clearError(): void {
  const state = useAppStore.getState();
  const activeId = state.activeRepoId;
  const activeError = activeId ? state.tabs[activeId]?.error ?? null : null;
  if (!state.globalError && !activeError) return;
  const patch: Partial<AppState> = {};
  if (state.globalError) patch.globalError = null;
  if (activeId && activeError) {
    const tab = state.tabs[activeId];
    patch.tabs = { ...state.tabs, [activeId]: { ...tab, error: null } };
  }
  useAppStore.setState(patch);
}

export function openCheatsheet(): void {
  if (useAppStore.getState().cheatsheetOpen) return;
  useAppStore.setState({ cheatsheetOpen: true });
}

export function closeCheatsheet(): void {
  if (!useAppStore.getState().cheatsheetOpen) return;
  useAppStore.setState({ cheatsheetOpen: false });
}

let rebaseRequestSeq = 0;

export function openRebaseDialog(hash: string): void {
  const state = useAppStore.getState();
  const repoId = state.activeRepoId;
  const tab = repoId ? state.tabs[repoId] : null;
  if (!repoId || !tab) return;
  if (tab.op || tab.status?.operationInProgress) return;
  const request = ++rebaseRequestSeq;
  patchTab(repoId, {
    rebaseOpen: true,
    rebasePlan: null,
    rebaseLoading: true,
    rebaseError: null,
  });
  void (async () => {
    try {
      const plan = await api<RebasePlan>('getRebasePlan', { repoId, from: hash });
      if (request !== rebaseRequestSeq) return;
      const cur = getTab(repoId);
      if (!cur || !cur.rebaseOpen) return;
      patchTab(repoId, { rebasePlan: plan, rebaseLoading: false, rebaseError: null });
    } catch (err) {
      if (request !== rebaseRequestSeq) return;
      const cur = getTab(repoId);
      if (!cur || !cur.rebaseOpen) return;
      patchTab(repoId, { rebaseLoading: false, rebaseError: errorMessage(err) });
    }
  })();
}

export function closeRebaseDialog(): void {
  const repoId = activeRepoId();
  if (!repoId) return;
  rebaseRequestSeq++;
  patchTab(repoId, {
    rebaseOpen: false,
    rebasePlan: null,
    rebaseLoading: false,
    rebaseError: null,
  });
}

export function startRebaseFromPlan(plan: RebasePlan, steps: RebaseStep[]): void {
  const state = useAppStore.getState();
  const repoId = state.activeRepoId;
  const tab = repoId ? state.tabs[repoId] : null;
  if (!repoId || !tab) return;
  rebaseRequestSeq++;
  patchTab(repoId, {
    rebaseOpen: false,
    rebasePlan: null,
    rebaseLoading: false,
    rebaseError: null,
  });
  void invokeOp(repoId, 'startRebase', {
    repoId,
    from: plan.from,
    head: plan.head,
    steps,
  });
}

// ------------------------------------------------------------------ startup

export async function initApp(): Promise<void> {
  if (!eventRegistered) {
    eventRegistered = true;
    window.gitdesk.onEvent(handleDesktopEvent);
  }
  try {
    const recents = await api<RecentRepo[]>('listRecents');
    useAppStore.setState({ recents });
  } catch (err) {
    setError('读取最近仓库失败', errorMessage(err), null);
  }
  try {
    await restoreSession();
  } catch (err) {
    setError('恢复标签页失败', errorMessage(err), null);
  } finally {
    useAppStore.setState({ booted: true });
  }
}

export async function refreshRecents(): Promise<void> {
  try {
    useAppStore.setState({ recents: await api<RecentRepo[]>('listRecents') });
  } catch {
    // Recents are a convenience; a failure here is not worth an error banner.
  }
}

/**
 * Reopens the repositories from the previous run, in their saved order, and
 * restores the active tab. Missing or invalid repositories are skipped (the
 * remaining tabs still open) and reported once in the error banner.
 */
async function restoreSession(): Promise<void> {
  const saved = loadPersistedSession();
  if (!saved) return;
  restoringSession = true;
  const failed: string[] = [];
  try {
    for (const repoPath of saved.tabs) {
      try {
        const info = await api<RepoInfo>('openRepo', { path: repoPath });
        const state = useAppStore.getState();
        if (state.tabs[info.repoId]) continue;
        const tab = createTabState(info);
        useAppStore.setState((s) => ({
          tabs: { ...s.tabs, [info.repoId]: tab },
          tabOrder: [...s.tabOrder, info.repoId],
        }));
        void refreshAll(info.repoId);
      } catch {
        failed.push(repoPath);
      }
    }
    const state = useAppStore.getState();
    const activeRepoId =
      (saved.active && state.tabs[saved.active] ? saved.active : null) ??
      state.tabOrder[0] ??
      null;
    useAppStore.setState({ activeRepoId });
    if (failed.length > 0) {
      setError(
        `未能恢复 ${failed.length} 个上次打开的仓库`,
        failed.map((p) => `${p}（路径不存在或不是 Git 仓库）`).join('\n'),
        null
      );
    }
  } finally {
    restoringSession = false;
    void refreshRecents();
    persistSession();
  }
}

// ----------------------------------------------------------- repository flow

/** Opens the native folder picker and adds the chosen repository as a tab. */
export async function openRepoFlow(): Promise<void> {
  if (useAppStore.getState().opening) return;
  try {
    const selected = await api<string | null>('chooseRepo');
    if (selected) await openRepoByPath(selected);
  } catch (err) {
    setError('选择仓库失败', errorMessage(err), null);
  }
}

/**
 * Opens a repository in a new tab. If it is already open (the worker's repoId
 * is the resolved repository root, so subdirectory paths resolve to the same
 * id), the existing tab is focused instead of duplicating it.
 */
export async function openRepoByPath(repoPath: string): Promise<void> {
  if (useAppStore.getState().opening) return;
  // Remember which repositories were already open: if the user closes one
  // while the open request is still in flight, its late response must not
  // resurrect the tab that was just closed.
  const openBefore = new Set(Object.keys(useAppStore.getState().tabs));
  useAppStore.setState({ opening: true });
  try {
    const info = await api<RepoInfo>('openRepo', { path: repoPath });
    const state = useAppStore.getState();
    const existing = state.tabs[info.repoId];
    if (existing) {
      useAppStore.setState({ activeRepoId: info.repoId, opening: false, globalError: null });
    } else if (openBefore.has(info.repoId)) {
      // The repository was open when the request started and is gone now:
      // treat the close as the newer intent.
      useAppStore.setState({ opening: false });
      void refreshRecents();
      return;
    } else {
      const tab = createTabState(info);
      useAppStore.setState((s) => ({
        tabs: { ...s.tabs, [info.repoId]: tab },
        tabOrder: [...s.tabOrder, info.repoId],
        activeRepoId: info.repoId,
        opening: false,
        globalError: null,
      }));
    }
    persistSession();
    void refreshRecents();
    void refreshAll(info.repoId);
  } catch (err) {
    setError('打开仓库失败', errorMessage(err), null);
  } finally {
    useAppStore.setState({ opening: false });
  }
}

/** Switches the active tab without refreshing: tabs stay fresh via events. */
export function setActiveRepo(repoId: string): void {
  const state = useAppStore.getState();
  if (state.activeRepoId === repoId) return;
  if (!state.tabs[repoId]) return;
  useAppStore.setState({ activeRepoId: repoId });
  persistSession();
}

/**
 * Closes a tab and releases its worker-side repository context (watch files,
 * git cache, running operations). The neighboring tab becomes active when the
 * active tab is closed; with no tabs left the welcome screen is shown.
 */
export async function closeTab(repoId: string | null = activeRepoId()): Promise<void> {
  if (!repoId) return;
  const state = useAppStore.getState();
  const tab = state.tabs[repoId];
  if (!tab) return;
  if (tab.op) {
    const ok = window.confirm(
      `“${tab.repo.name}”有正在进行的操作，关闭标签会取消该操作。\n确定关闭吗？`
    );
    if (!ok) return;
  }

  // Invalidate in-flight reads and timers before removing the tab, so late
  // responses cannot resurrect or mutate state for a closed tab.
  invalidateSeqs(repoId);
  for (const timers of [statusTimers, allTimers]) {
    const timer = timers.get(repoId);
    if (timer) {
      clearTimeout(timer);
      timers.delete(repoId);
    }
  }

  const order = state.tabOrder;
  const index = order.indexOf(repoId);
  const nextOrder = order.filter((id) => id !== repoId);
  const nextTabs: Record<string, TabState> = {};
  for (const [id, value] of Object.entries(state.tabs)) {
    if (id !== repoId) nextTabs[id] = value;
  }
  let nextActive = state.activeRepoId;
  if (state.activeRepoId === repoId) {
    // Browser-like behavior: prefer the tab to the right, fall back to the left.
    nextActive = nextOrder[Math.min(Math.max(index, 0), nextOrder.length - 1)] ?? null;
  } else if (nextActive && !nextTabs[nextActive]) {
    nextActive = nextOrder[0] ?? null;
  }
  useAppStore.setState({ tabOrder: nextOrder, tabs: nextTabs, activeRepoId: nextActive });
  persistSession();

  try {
    await api('closeRepo', { repoId });
  } catch {
    // Even if the worker is gone, the tab is already closed in the UI.
  }
  void refreshRecents();
}

// ------------------------------------------------------------------- reads

export async function refreshAll(repoId: string | null = activeRepoId()): Promise<void> {
  if (!repoId || !getTab(repoId)) return;
  await Promise.allSettled([
    refreshStatus(repoId),
    refreshBranches(repoId),
    refreshStashes(repoId),
    refreshLog(true, repoId),
  ]);
}

export async function refreshStatus(repoId: string | null = activeRepoId()): Promise<void> {
  if (!repoId || !getTab(repoId)) return;
  const seq = nextSeq('status', repoId);
  try {
    const status = await api<StatusReport>('getStatus', { repoId });
    if (isCurrent('status', repoId, seq)) {
      patchTab(repoId, { status });
      // While a conflict file is on screen, keep its markers/content in sync
      // with external edits and with our own resolve/continue operations.
      const target = getTab(repoId)?.diffTarget;
      if (target?.kind === 'conflict') void fetchConflict(repoId, target.path, false);
      else if (target?.kind === 'working') {
        void fetchWorkingDiff(repoId, target.path, target.staged, false);
      }
    }
  } catch (err) {
    if (isCurrent('status', repoId, seq)) {
      setTabError(repoId, '读取仓库状态失败', errorMessage(err));
    }
  }
}

export async function refreshBranches(repoId: string | null = activeRepoId()): Promise<void> {
  if (!repoId || !getTab(repoId)) return;
  const seq = nextSeq('branches', repoId);
  try {
    const branches = await api<BranchInfo[]>('listBranches', { repoId });
    if (isCurrent('branches', repoId, seq)) patchTab(repoId, { branches });
  } catch (err) {
    if (isCurrent('branches', repoId, seq)) {
      setTabError(repoId, '读取分支失败', errorMessage(err));
    }
  }
}

export async function refreshStashes(repoId: string | null = activeRepoId()): Promise<void> {
  if (!repoId || !getTab(repoId)) return;
  const seq = nextSeq('stashes', repoId);
  try {
    const stashes = await api<StashEntry[]>('listStashes', { repoId });
    if (isCurrent('stashes', repoId, seq)) patchTab(repoId, { stashes });
  } catch (err) {
    if (isCurrent('stashes', repoId, seq)) {
      setTabError(repoId, '读取 Stash 列表失败', errorMessage(err));
    }
  }
}

/**
 * Loads a page of history for one tab. `reset` replaces the list from the
 * newest commit; otherwise the next page is appended using the opaque cursor.
 * Stale responses (superseded by another request or by closing the tab) are
 * dropped.
 */
export async function refreshLog(
  reset: boolean,
  repoId: string | null = activeRepoId()
): Promise<void> {
  if (!repoId) return;
  const tab = getTab(repoId);
  if (!tab) return;
  if (!reset && (!tab.logHasMore || tab.logLoading || tab.logCursor === null)) return;
  const seq = nextSeq('log', repoId);
  const cursor = reset ? null : tab.logCursor;
  patchTab(repoId, { logLoading: true });
  try {
    const page = await api<LogPage>('getLog', {
      repoId,
      cursor,
      limit: LOG_PAGE_LIMIT,
    });
    if (!isCurrent('log', repoId, seq)) return;
    const cur = getTab(repoId);
    if (!cur) return;
    patchTab(repoId, {
      commits: reset ? page.commits : [...cur.commits, ...page.commits],
      logCursor: page.nextCursor,
      logHasMore: page.hasMore,
      logLoading: false,
    });
  } catch (err) {
    if (isCurrent('log', repoId, seq)) {
      patchTab(repoId, { logLoading: false });
      setTabError(repoId, '读取提交历史失败', errorMessage(err));
    }
  }
}

export function loadMoreLog(): void {
  void refreshLog(false, activeRepoId());
}

export async function selectCommit(
  hash: string,
  repoId: string | null = activeRepoId()
): Promise<void> {
  if (!repoId || !getTab(repoId)) return;
  const seq = nextSeq('detail', repoId);
  nextSeq('diff', repoId);
  nextSeq('conflict', repoId);
  patchTab(repoId, {
    selectedCommitHash: hash,
    commitDetail: null,
    commitLoading: true,
    diffTarget: null,
    diff: null,
    diffError: null,
    diffLoading: false,
    conflict: null,
    conflictLoading: false,
    conflictError: null,
    activeTab: 'history',
  });
  try {
    const detail = await api<CommitDetail>('getCommit', { repoId, hash });
    if (!isCurrent('detail', repoId, seq)) return;
    const cur = getTab(repoId);
    if (!cur) return;
    patchTab(repoId, { commitDetail: detail, commitLoading: false });
    const first = detail.files[0];
    if (first) void selectCommitFile(hash, first.path, repoId);
  } catch (err) {
    if (isCurrent('detail', repoId, seq)) {
      patchTab(repoId, { commitLoading: false });
      setTabError(repoId, '读取提交详情失败', errorMessage(err));
    }
  }
}

export async function selectCommitFile(
  hash: string,
  filePath: string,
  repoId: string | null = activeRepoId()
): Promise<void> {
  if (!repoId || !getTab(repoId)) return;
  const seq = nextSeq('diff', repoId);
  nextSeq('conflict', repoId);
  patchTab(repoId, {
    diffTarget: { kind: 'commit', hash, path: filePath },
    diff: null,
    diffLoading: true,
    diffError: null,
    conflict: null,
    conflictLoading: false,
    conflictError: null,
  });
  try {
    const diff = await api<DiffResult>('getCommitDiff', {
      repoId,
      hash,
      path: filePath,
    });
    if (!isCurrent('diff', repoId, seq)) return;
    patchTab(repoId, { diff, diffLoading: false });
  } catch (err) {
    if (isCurrent('diff', repoId, seq)) {
      patchTab(repoId, { diffLoading: false, diffError: errorMessage(err) });
    }
  }
}

export async function selectWorkingFile(
  filePath: string,
  staged: boolean,
  repoId: string | null = activeRepoId()
): Promise<void> {
  if (!repoId || !getTab(repoId)) return;
  nextSeq('conflict', repoId);
  patchTab(repoId, {
    diffTarget: { kind: 'working', path: filePath, staged },
    diff: null,
    diffLoading: true,
    diffError: null,
    conflict: null,
    conflictLoading: false,
    conflictError: null,
  });
  await fetchWorkingDiff(repoId, filePath, staged, false);
}

/**
 * Reloads the diff currently shown for a working-tree file. Called when a file
 * is selected and silently after status refreshes (including after line/hunk
 * staging, where the index changed but the working file did not).
 */
async function fetchWorkingDiff(
  repoId: string,
  filePath: string,
  staged: boolean,
  showLoading: boolean
): Promise<void> {
  if (!getTab(repoId)) return;
  const seq = nextSeq('diff', repoId);
  if (showLoading) {
    patchTab(repoId, { diff: null, diffLoading: true, diffError: null });
  }
  try {
    const diff = await api<DiffResult>('getDiff', {
      repoId,
      path: filePath,
      staged,
    });
    if (!isCurrent('diff', repoId, seq)) return;
    const cur = getTab(repoId);
    if (
      !cur ||
      cur.diffTarget?.kind !== 'working' ||
      cur.diffTarget.path !== filePath ||
      cur.diffTarget.staged !== staged
    ) {
      return;
    }
    patchTab(repoId, { diff, diffLoading: false, diffError: null });
  } catch (err) {
    if (isCurrent('diff', repoId, seq)) {
      patchTab(repoId, { diffLoading: false, diffError: errorMessage(err) });
    }
  }
}

/**
 * Fetches the working-tree content and unmerged-stage summary for one path.
 * Used both when selecting a conflict and silently after status refreshes.
 */
async function fetchConflict(
  repoId: string,
  filePath: string,
  showLoading: boolean
): Promise<void> {
  if (!getTab(repoId)) return;
  const seq = nextSeq('conflict', repoId);
  if (showLoading) {
    patchTab(repoId, { conflict: null, conflictLoading: true, conflictError: null });
  }
  try {
    const conflict = await api<ConflictInfo>('getConflict', { repoId, path: filePath });
    if (!isCurrent('conflict', repoId, seq)) return;
    const cur = getTab(repoId);
    if (!cur || cur.diffTarget?.kind !== 'conflict' || cur.diffTarget.path !== filePath) return;
    patchTab(repoId, { conflict, conflictLoading: false, conflictError: null });
  } catch (err) {
    if (!isCurrent('conflict', repoId, seq)) return;
    patchTab(repoId, { conflictLoading: false, conflictError: errorMessage(err) });
  }
}

/** Opens one conflicted path in the detail pane (changes tab). */
export async function selectConflictFile(
  filePath: string,
  repoId: string | null = activeRepoId()
): Promise<void> {
  if (!repoId || !getTab(repoId)) return;
  nextSeq('diff', repoId);
  patchTab(repoId, {
    diffTarget: { kind: 'conflict', path: filePath },
    diff: null,
    diffLoading: false,
    diffError: null,
    conflict: null,
    conflictLoading: true,
    conflictError: null,
    activeTab: 'changes',
  });
  await fetchConflict(repoId, filePath, true);
}

// --------------------------------------------------------------- mutations

/**
 * Sends a write request. Errors that arrive before the worker accepts the
 * operation (invalid arguments, worker down) are shown on the originating
 * tab; later failures arrive as an `operation` event with phase `error`.
 */
async function invokeOp(
  repoId: string,
  method: string,
  params: Record<string, unknown>
): Promise<void> {
  try {
    await api(method, params);
  } catch (err) {
    setTabError(repoId, '操作请求失败', errorMessage(err));
  }
}

export function stagePaths(paths: string[]): void {
  const repoId = activeRepoId();
  if (!repoId || paths.length === 0) return;
  void invokeOp(repoId, 'stage', { repoId, paths });
}

export function unstagePaths(paths: string[]): void {
  const repoId = activeRepoId();
  if (!repoId || paths.length === 0) return;
  void invokeOp(repoId, 'unstage', { repoId, paths });
}

/** Restores a tracked file's unstaged changes, or deletes an untracked entry. */
export function discardPath(filePath: string): void {
  const state = useAppStore.getState();
  const repoId = state.activeRepoId;
  if (!repoId || !filePath) return;
  const tab = state.tabs[repoId];
  const file = tab?.status?.files.find((f) => f.path === filePath && !f.conflicted);
  if (!file || (!file.unstaged && !file.untracked)) return;
  let message: string;
  if (file.untracked) {
    message = filePath.endsWith('/')
      ? `删除未跟踪的目录 ${filePath} 及其中所有文件？\n此操作不可撤销。`
      : `删除未跟踪的文件 ${filePath}？\n此操作不可撤销。`;
  } else {
    message =
      `还原 ${filePath} 的未暂存更改？\n` +
      (file.staged ? '已暂存的更改会保留。\n' : '') +
      '此操作不可撤销。';
  }
  if (!window.confirm(message)) return;
  void invokeOp(repoId, 'discard', { repoId, path: filePath });
}

/** Stages or unstages only the selected hunks/lines of the inspected file. */
export function applyHunkSelection(selections: HunkSelection[]): void {
  const state = useAppStore.getState();
  const repoId = state.activeRepoId;
  const tab = repoId ? state.tabs[repoId] : null;
  const target = tab?.diffTarget;
  const fingerprint = tab?.diff?.fingerprint;
  if (!repoId || !tab || !target || target.kind !== 'working' || !fingerprint) return;
  if (selections.length === 0) return;
  void invokeOp(repoId, target.staged ? 'unstageHunks' : 'stageHunks', {
    repoId,
    path: target.path,
    fingerprint,
    selections,
  });
}

/** Saves the current worktree/index changes (and optionally untracked files). */
export function createStash(message: string, includeUntracked: boolean): void {
  const repoId = activeRepoId();
  if (!repoId) return;
  const trimmed = message.trim();
  void invokeOp(repoId, 'createStash', {
    repoId,
    ...(trimmed ? { message: trimmed } : {}),
    includeUntracked,
  });
}

/** Applies a stash but leaves it in the stash list. */
export function applyStash(index: number): void {
  const repoId = activeRepoId();
  if (!repoId) return;
  void invokeOp(repoId, 'applyStash', { repoId, index });
}

/** Applies a stash and removes it from the list on success. */
export function popStash(index: number): void {
  const repoId = activeRepoId();
  if (!repoId) return;
  void invokeOp(repoId, 'popStash', { repoId, index });
}

export function dropStash(index: number): void {
  const state = useAppStore.getState();
  const repoId = state.activeRepoId;
  const tab = repoId ? state.tabs[repoId] : null;
  if (!repoId || !tab) return;
  const entry = tab.stashes.find((s) => s.index === index);
  const label = entry ? `${entry.ref}「${entry.message}」` : `stash@{${index}}`;
  const ok = window.confirm(`删除 ${label}？\n删除后无法恢复。`);
  if (!ok) return;
  void invokeOp(repoId, 'dropStash', { repoId, index });
}

export function commitChanges(): void {
  const state = useAppStore.getState();
  const repoId = state.activeRepoId;
  if (!repoId) return;
  const tab = state.tabs[repoId];
  if (!tab) return;
  const message = tab.commitMessage.trim();
  if (!message) {
    setTabError(repoId, '请输入提交信息');
    return;
  }
  const staged = tab.status ? tab.status.files.filter((f) => f.staged).length : 0;
  if (staged === 0 && !tab.amend) {
    setTabError(repoId, '没有已暂存的更改可提交');
    return;
  }
  if (tab.amend) {
    const ok = window.confirm(
      '确定要修改（amend）上一次提交吗？\n这会改写提交历史，已推送的提交需要强制推送才能更新远端。'
    );
    if (!ok) return;
  }
  void invokeOp(repoId, 'commit', { repoId, message, amend: tab.amend });
}

export function checkoutBranch(branch: string): void {
  const repoId = activeRepoId();
  if (!repoId || !branch) return;
  void invokeOp(repoId, 'checkout', { repoId, branch });
}

export function createAndCheckoutBranch(name: string): void {
  const repoId = activeRepoId();
  const trimmed = name.trim();
  if (!repoId) return;
  if (!trimmed) {
    setTabError(repoId, '请输入分支名');
    return;
  }
  void invokeOp(repoId, 'createBranch', { repoId, name: trimmed, checkout: true });
}

export function deleteBranch(name: string): void {
  const repoId = activeRepoId();
  if (!repoId || !name) return;
  const ok = window.confirm(
    `删除本地分支 ${name}？\n只会删除已合并的分支（git branch -d），未合并的分支不会被删除。`
  );
  if (!ok) return;
  void invokeOp(repoId, 'deleteBranch', { repoId, name });
}

export function fetchRemote(): void {
  const repoId = activeRepoId();
  if (repoId) void invokeOp(repoId, 'fetch', { repoId });
}

export function pullRemote(): void {
  const state = useAppStore.getState();
  const repoId = state.activeRepoId;
  const tab = repoId ? state.tabs[repoId] : null;
  if (repoId && tab) void invokeOp(repoId, 'pull', { repoId, mode: tab.pullMode });
}

export function pushRemote(): void {
  const state = useAppStore.getState();
  const repoId = state.activeRepoId;
  if (!repoId) return;
  const tab = state.tabs[repoId];
  if (!tab || !tab.status) return;
  const branch = tab.status.head.branch;
  if (!branch) {
    setTabError(repoId, '当前处于分离 HEAD 状态，无法推送；请先切换到本地分支');
    return;
  }
  if (!tab.status.upstream) {
    const ok = window.confirm(
      `当前分支 ${branch} 没有上游分支。\n是否推送到 origin/${branch} 并设置上游？`
    );
    if (!ok) return;
    void invokeOp(repoId, 'push', { repoId, setUpstream: true });
  } else {
    void invokeOp(repoId, 'push', { repoId, setUpstream: false });
  }
}

/** Resolves the conflict currently shown in the detail pane. */
export function resolveConflict(resolution: ConflictResolution): void {
  const state = useAppStore.getState();
  const repoId = state.activeRepoId;
  const tab = repoId ? state.tabs[repoId] : null;
  const target = tab?.diffTarget;
  if (!repoId || !tab || !target || target.kind !== 'conflict') return;
  if (resolution !== 'mark-resolved') {
    const choice =
      resolution === 'ours'
        ? '采用 Ours（当前一侧）'
        : resolution === 'theirs'
          ? '采用 Theirs（传入一侧）'
          : '保留双方版本';
    const ok = window.confirm(
      `${choice}会覆盖工作区中的 ${target.path}，未保存的修改会丢失。\n继续？`
    );
    if (!ok) return;
  }
  void invokeOp(repoId, 'resolveConflict', {
    repoId,
    path: target.path,
    resolution,
  });
}

/** Continues the in-progress merge/rebase/cherry-pick/revert. */
export function continueOperation(): void {
  const repoId = activeRepoId();
  if (repoId) void invokeOp(repoId, 'continueOperation', { repoId });
}

/** Aborts the in-progress operation and restores the pre-operation state. */
export function abortOperation(): void {
  const state = useAppStore.getState();
  const repoId = state.activeRepoId;
  const tab = repoId ? state.tabs[repoId] : null;
  if (!repoId || !tab) return;
  const kind = tab.status?.operationInProgress;
  const names: Record<InProgressOperation, string> = {
    merge: '合并',
    rebase: '变基',
    'cherry-pick': '拣选',
    revert: '还原',
  };
  const name = kind ? names[kind] : '进行中的';
  const ok = window.confirm(
    `中止${name}操作？\n已解决的冲突和工作区修改会恢复到操作开始前。`
  );
  if (!ok) return;
  void invokeOp(repoId, 'abortOperation', { repoId });
}

export function cancelOperation(): void {
  const state = useAppStore.getState();
  const repoId = state.activeRepoId;
  const op = repoId ? state.tabs[repoId]?.op ?? null : null;
  if (!repoId || !op) return;
  void api('cancel', { opId: op.opId }).catch((err: unknown) => {
    setTabError(repoId, '取消操作失败', errorMessage(err));
  });
}

// ----------------------------------------------------------------- UI state

export function setActiveTab(tab: ViewTab): void {
  const repoId = activeRepoId();
  if (repoId) patchTab(repoId, { activeTab: tab });
}

export function setCommitMessage(value: string): void {
  const repoId = activeRepoId();
  if (repoId) patchTab(repoId, { commitMessage: value });
}

export function setAmend(value: boolean): void {
  const state = useAppStore.getState();
  const repoId = state.activeRepoId;
  if (!repoId) return;
  const tab = state.tabs[repoId];
  if (!tab) return;
  const patch: Partial<TabState> = { amend: value };
  if (value && !tab.commitMessage.trim() && tab.commits.length > 0) {
    // Convenience: amending an empty message box reuses the HEAD subject.
    patch.commitMessage = tab.commits[0].subject;
  }
  patchTab(repoId, patch);
}

export function setPullMode(mode: PullMode): void {
  savePreferredPullMode(mode);
  const repoId = activeRepoId();
  if (repoId) patchTab(repoId, { pullMode: mode });
}

// -------------------------------------------------------------------- events

function handleOperationEvent(ev: OperationEvent): void {
  if (!getTab(ev.repoId)) return;
  switch (ev.phase) {
    case 'start':
      patchTab(ev.repoId, {
        op: { opId: ev.opId, kind: ev.kind, phase: 'start' },
      });
      return;
    case 'progress': {
      const cur = getTab(ev.repoId);
      if (cur && cur.op && cur.op.opId === ev.opId) {
        patchTab(ev.repoId, {
          op: { ...cur.op, phase: 'progress', progress: ev.progress },
        });
      }
      return;
    }
    case 'done': {
      const cur = getTab(ev.repoId);
      if (!cur) return;
      // A successful operation means whatever failed earlier is no longer the
      // current state (for example a rebase conflict resolved by the user).
      const patch: Partial<TabState> = { error: null };
      if (cur.op && cur.op.opId === ev.opId) patch.op = null;
      if (ev.kind === 'commit') {
        patch.commitMessage = '';
        patch.amend = false;
      }
      if (
        (ev.kind === 'continue-operation' || ev.kind === 'abort-operation') &&
        cur.diffTarget?.kind === 'conflict'
      ) {
        // The operation is over: its conflict view no longer applies.
        patch.diffTarget = null;
        patch.conflict = null;
        patch.conflictLoading = false;
        patch.conflictError = null;
      }
      patchTab(ev.repoId, patch);
      // Views refresh via the repo-changed ('all') hint the worker emits when
      // the operation queue drains; no explicit refresh is needed here.
      return;
    }
    case 'cancelled': {
      const cur = getTab(ev.repoId);
      if (cur && cur.op && cur.op.opId === ev.opId) patchTab(ev.repoId, { op: null });
      return;
    }
    case 'error': {
      const cur = getTab(ev.repoId);
      if (!cur) return;
      const detail = [ev.stderrTail, ev.command ? `$ ${ev.command}` : '']
        .filter((x): x is string => !!x)
        .join('\n\n');
      const patch: Partial<TabState> = {
        error: { message: ev.error ?? '操作失败', detail: detail || undefined },
      };
      if (cur.op && cur.op.opId === ev.opId) patch.op = null;
      patchTab(ev.repoId, patch);
      return;
    }
  }
}

function scheduleStatusRefresh(repoId: string): void {
  const existing = statusTimers.get(repoId);
  if (existing) clearTimeout(existing);
  statusTimers.set(
    repoId,
    setTimeout(() => {
      statusTimers.delete(repoId);
      void refreshStatus(repoId);
    }, 120)
  );
}

function scheduleAllRefresh(repoId: string): void {
  const existing = allTimers.get(repoId);
  if (existing) clearTimeout(existing);
  allTimers.set(
    repoId,
    setTimeout(() => {
      allTimers.delete(repoId);
      const statusTimer = statusTimers.get(repoId);
      if (statusTimer) {
        clearTimeout(statusTimer);
        statusTimers.delete(repoId);
      }
      void refreshAll(repoId);
    }, 120)
  );
}

function handleDesktopEvent(event: DesktopEvent): void {
  if (event.type === 'operation') {
    handleOperationEvent(event.event);
    return;
  }
  if (event.type === 'repo-changed') {
    if (!getTab(event.repoId)) return;
    if (event.hint === 'all') scheduleAllRefresh(event.repoId);
    else scheduleStatusRefresh(event.repoId);
    return;
  }
  if (event.type === 'worker-restarted') {
    // Main has already re-opened every tracked repository in the new worker;
    // worker-side caches are gone, so every tab refreshes from scratch.
    const state = useAppStore.getState();
    for (const id of state.tabOrder) {
      if (state.tabs[id]?.op) patchTab(id, { op: null });
    }
    for (const id of state.tabOrder) {
      if (state.tabs[id]) void refreshAll(id);
    }
    void refreshRecents();
    return;
  }
  if (event.type === 'menu') {
    if (event.action === 'open-repo') void openRepoFlow();
    else if (event.action === 'refresh') void refreshAll();
    else if (event.action === 'close-tab') void closeTab();
    else if (event.action === 'open-cheatsheet') openCheatsheet();
  }
}
