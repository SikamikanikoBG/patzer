// The preparation queue. Building a prep takes a minute or two of engine time
// (scout/prep.ts: up to PREP_BUDGET evaluations per colour), so it runs in the
// background, one at a time for the whole server — it shares the CPU with
// game reviews and bot games. Progress lives in memory; the result and the
// status in the opponent_models row. A job lost to a restart is put back to
// 'pending' by db.ts and picked up again the next time someone opens it.

import { StockfishEngine } from '../chess/stockfish.js';
import { buildPrep, type PrepEngine } from './prep.js';
import { getModelById, setPrepStatus } from './store.js';

export const PREP_DEPTH = 14;
export const PREP_BUDGET = 60;

/** `again`: the player was scouted anew while this ran — the result is for
 *  the old model, so it is dropped and the job runs again. */
interface Running { id: number; done: number; total: number; again: boolean }

const queue: number[] = [];
let running: Running | null = null;

type EngineFactory = () => Promise<PrepEngine & { quit(): Promise<void> }>;

let makeEngine: EngineFactory = async () => {
  const e = new StockfishEngine();
  await e.start();
  await e.setOption('Threads', '1');
  await e.setOption('Hash', '64');
  return e;
};

/** Tests swap in a fake engine. */
export function setPrepEngineFactory(f: EngineFactory): void { makeEngine = f; }

export function enqueuePrep(id: number): void {
  if (running?.id === id) { running.again = true; return; }
  if (queue.includes(id)) return;
  queue.push(id);
  void pump();
}

export type PrepProgress =
  | { state: 'queued'; position: number }
  | { state: 'running'; done: number; total: number };

export function prepProgress(id: number): PrepProgress | null {
  if (running?.id === id) return { state: 'running', done: running.done, total: running.total };
  const i = queue.indexOf(id);
  return i >= 0 ? { state: 'queued', position: i + 1 } : null;
}

export function isPrepQueued(id: number): boolean {
  return running?.id === id || queue.includes(id);
}

/** Resolves when the queue is empty (tests). */
export async function drainPrepQueue(): Promise<void> {
  while (running || queue.length) await new Promise((r) => setTimeout(r, 20));
}

async function pump(): Promise<void> {
  if (running) return;
  const id = queue.shift();
  if (id === undefined) return;
  running = { id, done: 0, total: 1, again: false };
  let engine: Awaited<ReturnType<EngineFactory>> | null = null;
  try {
    const row = getModelById(id);
    if (!row) return;
    setPrepStatus(id, 'running');
    engine = await makeEngine();
    const prep = await buildPrep(row.model, engine, {
      depth: PREP_DEPTH,
      budget: PREP_BUDGET,
      onProgress: (done, total) => { if (running) { running.done = done; running.total = total; } },
    });
    if (running.again) queue.unshift(id);
    else if (getModelById(id)) setPrepStatus(id, 'done', prep);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn('[scout] prep failed:', msg);
    if (running?.again) queue.unshift(id);
    else setPrepStatus(id, 'error', null, msg.slice(0, 200));
  } finally {
    await engine?.quit().catch(() => { /* ignore */ });
    running = null;
    void pump();
  }
}
