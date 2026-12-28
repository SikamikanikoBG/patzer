import type { Chess } from 'chess.js';

/** What a game with a clock keeps: each side's time as of the last move. */
export interface ClockedGame {
  chess: Chess;
  timeControl: { initial: number; increment: number } | null;
  whiteTimeMs: number;
  blackTimeMs: number;
  lastMoveAt: number;
}

/** Both clocks as they read right now: the side to move has been spending its
 *  time since the last move. */
export function clocksNow(g: ClockedGame, now = Date.now()): { whiteTimeMs: number; blackTimeMs: number } {
  const spent = g.timeControl ? Math.max(0, now - g.lastMoveAt) : 0;
  const white = g.chess.turn() === 'w';
  return {
    whiteTimeMs: Math.max(0, g.whiteTimeMs - (white ? spent : 0)),
    blackTimeMs: Math.max(0, g.blackTimeMs - (white ? 0 : spent)),
  };
}

/** What the side to move has left; Infinity without a clock. */
export function timeLeftMs(g: ClockedGame, now = Date.now()): number {
  if (!g.timeControl) return Infinity;
  const c = clocksNow(g, now);
  return g.chess.turn() === 'w' ? c.whiteTimeMs : c.blackTimeMs;
}

/** The side to move ran out of time: the other side wins — unless it has only
 *  a king, or a king with one bishop or knight, which can't mate. Then it's a
 *  draw, as on chess.com. */
export function timeoutOutcome(chess: Chess): { result: '1-0' | '0-1' | '1/2-1/2'; reason: string } {
  const winner = chess.turn() === 'w' ? 'b' : 'w';
  const army = chess.board().flat().filter((p) => p && p.color === winner && p.type !== 'k').map((p) => p!.type);
  if (army.length === 0 || (army.length === 1 && (army[0] === 'b' || army[0] === 'n'))) {
    return { result: '1/2-1/2', reason: 'insufficient_material' };
  }
  return { result: winner === 'w' ? '1-0' : '0-1', reason: 'time' };
}

/** setTimeout can't wait longer than this. */
const MAX_WAIT_MS = 2 ** 31 - 1;

/** (Re)start the timer that ends the game when the side to move runs out of
 *  time. Call it whenever the turn or a clock changes. */
export function watchClock(g: ClockedGame & { flagTimer: NodeJS.Timeout | null; saved: boolean }, onTimeout: () => void): void {
  stopClock(g);
  if (g.saved || !g.timeControl || g.chess.isGameOver()) return;
  g.flagTimer = setTimeout(() => {
    g.flagTimer = null;
    if (g.saved) return;
    if (timeLeftMs(g) > 0) { watchClock(g, onTimeout); return; }
    Object.assign(g, clocksNow(g), { lastMoveAt: Date.now() });
    onTimeout();
  }, Math.min(timeLeftMs(g), MAX_WAIT_MS));
  g.flagTimer.unref();
}

export function stopClock(g: { flagTimer: NodeJS.Timeout | null }): void {
  if (g.flagTimer) clearTimeout(g.flagTimer);
  g.flagTimer = null;
}
