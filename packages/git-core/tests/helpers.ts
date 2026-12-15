import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createEngine,
  type GitEngine,
  type GitEvent,
  type OperationEvent,
} from '../src/index';

/** Environment shared by every git invocation in tests: deterministic, non-interactive. */
export const GIT_ENV: NodeJS.ProcessEnv = {
  ...process.env,
  GIT_TERMINAL_PROMPT: '0',
  LC_ALL: 'C',
  LANG: 'C',
};

export function git(args: string[], cwd: string): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: GIT_ENV,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

export function tempDir(prefix = 'gitdesk-test-'): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function removeDir(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

export function configureUser(dir: string): void {
  git(['config', 'user.email', 'tester@example.com'], dir);
  git(['config', 'user.name', 'GitDesk Tester'], dir);
  git(['config', 'core.autocrlf', 'false'], dir);
}

export function initRepo(branch = 'main'): string {
  const dir = tempDir();
  git(['init', '-q', '-b', branch], dir);
  configureUser(dir);
  return dir;
}

export function writeFile(dir: string, rel: string, content: string): void {
  const full = path.join(dir, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, 'utf8');
}

export function commitAll(dir: string, message: string): string {
  git(['add', '-A'], dir);
  git(['commit', '-q', '-m', message], dir);
  return git(['rev-parse', 'HEAD'], dir).trim();
}

export async function call<T>(
  engine: GitEngine,
  method: string,
  params: Record<string, unknown> = {}
): Promise<T> {
  return (await engine.handle(method, params)) as T;
}

export interface EventCollector {
  events: GitEvent[];
  waitFor(
    predicate: (event: GitEvent) => boolean,
    timeoutMs?: number
  ): Promise<GitEvent>;
  waitForPhase(opId: string, timeoutMs?: number): Promise<OperationEvent>;
  clear(): void;
}

export interface TestEngine {
  engine: GitEngine;
  events: EventCollector;
}

/** Creates an engine that records every event so tests can assert on them. */
export function createTestEngine(): TestEngine {
  const events: GitEvent[] = [];
  const waiters: Array<{
    predicate: (event: GitEvent) => boolean;
    resolve: (event: GitEvent) => void;
  }> = [];

  const engine = createEngine({
    onEvent: (event) => {
      events.push(event);
      for (let i = waiters.length - 1; i >= 0; i--) {
        if (waiters[i].predicate(event)) {
          const waiter = waiters.splice(i, 1)[0];
          waiter.resolve(event);
        }
      }
    },
  });

  const waitFor = (
    predicate: (event: GitEvent) => boolean,
    timeoutMs = 20000
  ): Promise<GitEvent> => {
    const existing = events.find(predicate);
    if (existing) return Promise.resolve(existing);
    return new Promise<GitEvent>((resolve, reject) => {
      const waiter = {
        predicate,
        resolve: (event: GitEvent): void => {
          clearTimeout(timer);
          resolve(event);
        },
      };
      const timer = setTimeout(() => {
        const index = waiters.indexOf(waiter);
        if (index >= 0) waiters.splice(index, 1);
        reject(new Error('等待 Git 事件超时'));
      }, timeoutMs);
      waiters.push(waiter);
    });
  };

  const collector: EventCollector = {
    events,
    waitFor,
    waitForPhase: async (opId, timeoutMs) => {
      const event = await waitFor(
        (e) =>
          e.type === 'operation' &&
          e.event.opId === opId &&
          (e.event.phase === 'done' ||
            e.event.phase === 'error' ||
            e.event.phase === 'cancelled'),
        timeoutMs
      );
      return (event as Extract<GitEvent, { type: 'operation' }>).event;
    },
    clear: () => {
      events.length = 0;
    },
  };

  return { engine, events: collector };
}

/** Starts an operation and resolves when it reaches a terminal phase. */
export async function startOp(
  engine: GitEngine,
  method: string,
  params: Record<string, unknown>
): Promise<string> {
  const { opId } = await call<{ opId: string }>(engine, method, params);
  return opId;
}

export async function finishOp(
  collector: EventCollector,
  opId: string
): Promise<OperationEvent> {
  return collector.waitForPhase(opId);
}

/** Starts an operation and throws if it does not finish with phase 'done'. */
export async function runOp(
  engine: GitEngine,
  events: EventCollector,
  method: string,
  params: Record<string, unknown>
): Promise<OperationEvent> {
  const opId = await startOp(engine, method, params);
  const event = await finishOp(events, opId);
  if (event.phase !== 'done') {
    throw new Error(
      `${method} failed (${event.phase}): ${event.error ?? ''}\n${event.stderrTail ?? ''}`
    );
  }
  return event;
}
