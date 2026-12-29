import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Chess } from 'chess.js';
import { clocksNow, stopClock, timeLeftMs, timeoutOutcome, watchClock } from '../src/chess/clock.js';

function game(moves: string[] = [], initial: number | null = 60_000) {
  const chess = new Chess();
  for (const m of moves) chess.move(m);
  return {
    chess, timeControl: initial === null ? null : { initial, increment: 0 },
    whiteTimeMs: initial ?? 0, blackTimeMs: initial ?? 0,
    lastMoveAt: Date.now(), flagTimer: null as NodeJS.Timeout | null, saved: false,
  };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('clocks', () => {
  it('only the side to move spends time, and never below zero', () => {
    const g = game(['e4']);
    vi.advanceTimersByTime(20_000);
    expect(clocksNow(g)).toEqual({ whiteTimeMs: 60_000, blackTimeMs: 40_000 });
    vi.advanceTimersByTime(90_000);
    expect(timeLeftMs(g)).toBe(0);
  });

  it('a game without a clock never runs out', () => {
    const g = game([], null);
    const onTimeout = vi.fn();
    watchClock(g, onTimeout);
    vi.advanceTimersByTime(90 * 86_400_000);
    expect(timeLeftMs(g)).toBe(Infinity);
    expect(onTimeout).not.toHaveBeenCalled();
  });

  it('fires once, when the time of the side to move is up', () => {
    const g = game(['e4']);
    const onTimeout = vi.fn();
    watchClock(g, onTimeout);
    vi.advanceTimersByTime(59_000);
    expect(onTimeout).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2_000);
    expect(onTimeout).toHaveBeenCalledTimes(1);
    expect(g.blackTimeMs).toBe(0);
  });

  it('starts over after a move and stops when told to', () => {
    const g = game();
    const onTimeout = vi.fn();
    watchClock(g, onTimeout);
    vi.advanceTimersByTime(50_000);
    Object.assign(g, clocksNow(g), { lastMoveAt: Date.now() });
    g.chess.move('e4');
    watchClock(g, onTimeout);
    vi.advanceTimersByTime(50_000);
    expect(onTimeout).not.toHaveBeenCalled();
    stopClock(g);
    vi.advanceTimersByTime(50_000);
    expect(onTimeout).not.toHaveBeenCalled();
  });
});

describe('timeoutOutcome', () => {
  it('the other side wins', () => {
    expect(timeoutOutcome(new Chess())).toEqual({ result: '0-1', reason: 'time' });
    expect(timeoutOutcome(game(['e4']).chess)).toEqual({ result: '1-0', reason: 'time' });
  });
  it('unless it has nothing to mate with', () => {
    const draw = { result: '1/2-1/2', reason: 'insufficient_material' };
    expect(timeoutOutcome(new Chess('4k3/8/8/8/8/8/8/QQ2K3 w - - 0 1'))).toEqual(draw);
    expect(timeoutOutcome(new Chess('4k1n1/8/8/8/8/8/8/QQ2K3 w - - 0 1'))).toEqual(draw);
    expect(timeoutOutcome(new Chess('4k3/p7/8/8/8/8/8/QQ2K3 w - - 0 1'))).toEqual({ result: '0-1', reason: 'time' });
  });
});
