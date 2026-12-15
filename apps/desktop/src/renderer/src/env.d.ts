/// <reference types="vite/client" />
import type { GitdeskApi } from '@shared/ipc';

declare global {
  interface Window {
    /** Exposed by src/preload/index.ts through contextBridge. */
    gitdesk: GitdeskApi;
  }
}

export {};
