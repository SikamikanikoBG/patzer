import { HINT_LIMITS, type HintLimit } from '../types.js';
import { StockfishEngine } from './stockfish.js';

const STARTUP_MS = 1_000;
const DELIVERY_MS = 100;
const QUICK_SEARCH_MS = 100;

export async function startAnalysisEngine(engine: StockfishEngine): Promise<void> {
  await engine.start();
  await engine.setOption('Skill Level', 20);
  await engine.setOption('Threads', '1');
  await engine.setOption('Hash', '32');
}

export function stopHintSearch(engine: StockfishEngine): void {
  const quitting = engine.quit();
  engine.killNow();
  void quitting.catch(() => { /* ignore */ });
}

export function hintBudget(limit: HintLimit, clockMs = Infinity) {
  const depth = limit.hint_mode === 'depth' ? limit.hint_depth : undefined;
  const desiredMs = limit.hint_mode === 'time' ? limit.hint_duration_ms : HINT_LIMITS.maxMs;
  const availableMs = clockMs - DELIVERY_MS;
  // Leave room for a quick search even when there is less than a second on the clock.
  const startupMs = Math.min(STARTUP_MS, Math.max(0, availableMs - QUICK_SEARCH_MS));
  const movetimeMs = Math.min(desiredMs, availableMs - startupMs);
  return { depth, movetimeMs, deadlineMs: movetimeMs + startupMs };
}

export async function searchHint(engine: StockfishEngine, fen: string, budget: ReturnType<typeof hintBudget>) {
  const deadline = setTimeout(() => stopHintSearch(engine), budget.deadlineMs);
  try {
    await startAnalysisEngine(engine);
    const start = performance.now();
    const result = await engine.evaluate(fen, budget);
    return { ...result, elapsed_ms: Math.round(performance.now() - start) };
  } finally {
    clearTimeout(deadline);
    void engine.quit().catch(() => { /* ignore */ });
  }
}
