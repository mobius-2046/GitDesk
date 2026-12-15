/**
 * Git worker entry: runs inside an Electron utilityProcess.
 *
 * It owns a single GitEngine and translates utilityProcess messages into
 * engine requests:
 *   in : { id, method, params }
 *   out: { id, ok: true, result } | { id, ok: false, error, stderrTail }
 *   out: { event }  (pushed as operations progress and repos change)
 *
 * Because this is a separate OS process, a git command that hangs or
 * crashes cannot freeze the UI, and killing the worker leaves main intact.
 */
import { createEngine } from '@gitdesk/git-core';
import type { GitEvent } from '@gitdesk/git-core';

interface ParentPortLike {
  on(event: 'message', listener: (e: { data: unknown }) => void): void;
  postMessage(message: unknown): void;
}

interface RequestEnvelope {
  id: number;
  method: string;
  params?: Record<string, unknown>;
}

const parentPort = (process as NodeJS.Process & { parentPort?: ParentPortLike })
  .parentPort;

if (!parentPort) {
  throw new Error('git worker must run inside an Electron utilityProcess');
}

const port = parentPort;
const engine = createEngine({
  onEvent: (event: GitEvent) => {
    port.postMessage({ event });
  },
});

port.on('message', (event) => {
  const data = event.data as Partial<RequestEnvelope> | null;
  if (!data || typeof data.id !== 'number' || typeof data.method !== 'string') {
    return;
  }
  void handleRequest({
    id: data.id,
    method: data.method,
    params: data.params ?? {},
  });
});

async function handleRequest(req: RequestEnvelope): Promise<void> {
  try {
    const result = await engine.handle(req.method, req.params ?? {});
    port.postMessage({ id: req.id, ok: true, result });
  } catch (err) {
    const e = err as { message?: string; stderrTail?: string };
    port.postMessage({
      id: req.id,
      ok: false,
      error: e.message ?? String(err),
      stderrTail: e.stderrTail,
    });
  }
}
