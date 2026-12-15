/**
 * Main-process owner of the git utilityProcess.
 *
 * The worker hosts @gitdesk/git-core, so git commands, graph layout and
 * status parsing never block Electron's main thread (and therefore never
 * block the window). Responsibilities here:
 * - request/response correlation by id, with a reject for every in-flight
 *   request if the worker dies (no promise is left hanging)
 * - automatic restart with exponential backoff (max 8s)
 * - re-opening previously opened repositories after a restart so a worker
 *   crash only costs a refresh, not the user's session
 */
import { utilityProcess, type UtilityProcess } from 'electron';
import type { DesktopEvent } from '../shared/ipc';

interface WorkerResponse {
  id: number;
  ok: boolean;
  result?: unknown;
  error?: string;
  stderrTail?: string;
}

interface WorkerEventMessage {
  event: DesktopEvent;
}

type IncomingMessage = WorkerResponse | WorkerEventMessage;

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

export class GitWorkerClient {
  private child: UtilityProcess | null = null;
  private ready: Promise<void> | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, PendingRequest>();
  /** Repository root paths currently open in the UI. */
  private readonly trackedRepos = new Set<string>();
  private restartTimer: NodeJS.Timeout | null = null;
  private crashCount = 0;
  private disposed = false;

  constructor(
    private readonly workerPath: string,
    private readonly emitEvent: (event: DesktopEvent) => void
  ) {}

  trackRepo(root: string): void {
    this.trackedRepos.add(root);
  }

  untrackRepo(root: string): void {
    this.trackedRepos.delete(root);
  }

  async request<T = unknown>(
    method: string,
    params: Record<string, unknown> = {}
  ): Promise<T> {
    await this.ensureStarted();
    const child = this.child;
    if (!child) throw new Error('Git 后台进程不可用');
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
      });
      try {
        child.postMessage({ id, method, params });
      } catch (err) {
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  dispose(): void {
    this.disposed = true;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    this.rejectAllPending('应用正在退出');
    const child = this.child;
    this.child = null;
    this.ready = null;
    try {
      child?.kill();
    } catch {
      /* already gone */
    }
  }

  // -------------------------------------------------------------- internal

  private ensureStarted(): Promise<void> {
    if (this.ready) return this.ready;
    this.ready = new Promise<void>((resolve, reject) => {
      let child: UtilityProcess;
      try {
        child = utilityProcess.fork(this.workerPath, [], {
          serviceName: 'GitDesk Git Worker',
        });
      } catch (err) {
        this.ready = null;
        reject(err instanceof Error ? err : new Error(String(err)));
        return;
      }
      this.child = child;
      let spawned = false;
      child.once('spawn', () => {
        spawned = true;
        resolve();
      });
      child.on('message', (message: unknown) => {
        this.onMessage(message as IncomingMessage);
      });
      child.once('exit', (code: number) => {
        if (!spawned) {
          this.ready = null;
          reject(new Error(`Git 后台进程启动失败（退出码 ${code}）`));
        }
        this.onChildExit(child);
      });
    });
    return this.ready;
  }

  private onChildExit(child: UtilityProcess): void {
    if (this.child !== child) return;
    this.child = null;
    this.ready = null;
    this.rejectAllPending('Git 后台进程异常退出，正在重启…');
    if (this.disposed) return;
    this.scheduleRestart();
  }

  private scheduleRestart(): void {
    if (this.disposed || this.restartTimer) return;
    const delay = Math.min(500 * 2 ** Math.min(this.crashCount, 4), 8000);
    this.crashCount++;
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      void this.restart();
    }, delay);
  }

  private async restart(): Promise<void> {
    if (this.disposed) return;
    try {
      await this.ensureStarted();
    } catch {
      // ensureStarted also rejects on a failed spawn; onChildExit schedules
      // the next retry, and this guard covers a synchronous fork failure.
      if (!this.child) this.scheduleRestart();
      return;
    }
    // Re-open every repository the user still has open and tell the renderer
    // to refresh its views. Repository ids are absolute root paths, so the
    // renderer's state stays valid across the restart.
    for (const root of [...this.trackedRepos]) {
      try {
        await this.request('openRepo', { path: root });
      } catch {
        this.trackedRepos.delete(root);
      }
    }
    this.emitEvent({ type: 'worker-restarted' });
  }

  private onMessage(message: IncomingMessage): void {
    if (!message || typeof message !== 'object') return;
    if ('event' in message) {
      this.emitEvent(message.event);
      return;
    }
    if (typeof message.id !== 'number') return;
    const pending = this.pending.get(message.id);
    if (!pending) return;
    this.pending.delete(message.id);
    if (message.ok) {
      this.crashCount = 0;
      pending.resolve(message.result);
      return;
    }
    const text = message.error ?? '未知错误';
    const full = message.stderrTail ? `${text}\n${message.stderrTail}` : text;
    pending.reject(new Error(full));
  }

  private rejectAllPending(reason: string): void {
    const pending = [...this.pending.values()];
    this.pending.clear();
    for (const p of pending) p.reject(new Error(reason));
  }
}
