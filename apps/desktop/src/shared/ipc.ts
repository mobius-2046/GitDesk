/**
 * Contracts shared by the main process, the preload bridge and the renderer.
 *
 * The renderer never talks to Node or Electron directly: it invokes a
 * method name + plain params object through `window.gitdesk`, and receives
 * typed events pushed by the main process.
 */
import type { GitEvent } from '@gitdesk/git-core';

export const INVOKE_CHANNEL = 'gitdesk:invoke';
export const EVENT_CHANNEL = 'gitdesk:event';

export interface RecentRepo {
  path: string;
  name: string;
  /** Unix milliseconds of the last successful open. */
  lastOpenedAt: number;
}

export type MenuAction = 'open-repo' | 'close-tab' | 'refresh' | 'open-cheatsheet';

/**
 * Everything the main process may push to the renderer:
 * - git-core events (operation progress, repo-changed hints) from the worker
 * - app-level events (worker restarted, menu commands)
 */
export type DesktopEvent =
  | GitEvent
  | { type: 'worker-restarted' }
  | { type: 'menu'; action: MenuAction };

/** API exposed on `window.gitdesk` by the preload script. */
export interface GitdeskApi {
  platform: string;
  invoke<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T>;
  /** Subscribes to pushed events; returns an unsubscribe function. */
  onEvent(listener: (event: DesktopEvent) => void): () => void;
}
