import { describe, expect, it } from 'vitest';
import { Chess } from 'chess.js';
import { readThinkSignals, thinkTimeMs, type ThinkSignals } from '../src/chess/thinkTime.js';

const fixed = (value: number) => () => value;

function wait(overrides: Partial<Parameters<typeof thinkTimeMs>[0]> = {}): number {
  return thinkTimeMs({
    difficulty: 'medium',
    remainingMs: 600_000,
    incrementMs: 0,
    elapsedMs: 0,
    signals: {},
    rng: fixed(0.5),
    ...overrides,
  });
}

describe('thinkTimeMs', () => {
  it('is exact with a fixed random source', () => {
    expect(wait()).toBeCloseTo(1916.28, 1);
    expect(wait({ rating: 1800, remainingMs: Infinity })).toBeCloseTo(722.09, 1);
    expect(wait({ elapsedMs: 1000 })).toBeCloseTo(916.28, 1);
  });

  it('never loses on time because of the wait', () => {
    for (const remainingMs of [0, 50, 300, 500, 600, 1000, 2000, 5000, 60_000, 600_000]) {
      for (const rng of [fixed(0), fixed(0.5), fixed(1)]) {
        for (const elapsedMs of [0, 100, 900]) {
          const ms = wait({
            remainingMs, elapsedMs, rng,
            signals: { inCheck: true, candidateGapCp: 5 },
          });
          expect(ms).toBeGreaterThanOrEqual(0);
          expect(ms).toBeLessThanOrEqual(remainingMs);
          // Even with almost no time left, the wait leaves a safe reserve.
          expect(remainingMs - ms).toBeGreaterThanOrEqual(Math.min(500, remainingMs));
        }
      }
    }
    expect(wait({ remainingMs: 0 })).toBe(0);
  });

  it('counts the engine time already spent instead of adding on top', () => {
    const target = wait({ remainingMs: 600_000, rng: fixed(0.5) });
    expect(wait({ remainingMs: 600_000, elapsedMs: target / 2, rng: fixed(0.5) }))
      .toBeCloseTo(target / 2, 4);
    expect(wait({ remainingMs: 600_000, elapsedMs: target + 1, rng: fixed(0.5) })).toBe(0);
    expect(wait({ remainingMs: Infinity, rating: 1800, elapsedMs: 10_000 })).toBe(0);
  });

  it('keeps kid and beginner bots quick, 2 s at most', () => {
    for (const difficulty of ['kid', 'beginner']) {
      for (const remainingMs of [Infinity, 60_000, 600_000, 1_800_000]) {
        const ms = wait({
          difficulty, remainingMs, rng: fixed(1),
          signals: { inCheck: true, candidateGapCp: 0 },
        });
        expect(ms).toBeLessThanOrEqual(2000);
      }
    }
    expect(wait({ difficulty: 'kid' })).toBeLessThan(wait({ difficulty: 'medium' }));
  });

  it('caps untimed games at 3 s and timed games at 8 s', () => {
    for (const rng of [fixed(0.5), fixed(1)]) {
      expect(wait({
        difficulty: 'stockfish', remainingMs: Infinity, rng,
        signals: { inCheck: true, candidateGapCp: 0 },
      })).toBeLessThanOrEqual(3000);
      expect(wait({
        difficulty: 'stockfish', remainingMs: 600_000, rng,
        signals: { inCheck: true, candidateGapCp: 0 },
      })).toBeLessThanOrEqual(8000);
    }
  });

  it('thinks longer on harder positions and shorter on obvious moves', () => {
    const base = wait();
    const early = wait({ signals: { early: true } });
    const onlyMove = wait({ signals: { onlyMove: true } });
    const recapture = wait({ signals: { recapture: true } });
    const checked = wait({ signals: { inCheck: true } });
    const closeGap = wait({ signals: { candidateGapCp: 10 } });
    const midGap = wait({ signals: { candidateGapCp: 40 } });
    const wideGap = wait({ signals: { candidateGapCp: 300 } });

    expect(early).toBeLessThan(base);
    expect(onlyMove).toBeLessThan(base);
    expect(recapture).toBeLessThan(base);
    expect(checked).toBeGreaterThan(base);
    expect(closeGap).toBeGreaterThan(midGap);
    expect(midGap).toBeGreaterThan(base);
    expect(wideGap).toBeLessThan(base);
  });

  it('scales with the difficulty tier and falls back to medium when unknown', () => {
    const tiers = ['kid', 'beginner', 'easy', 'medium', 'hard', 'master', 'stockfish'];
    const times = tiers.map((difficulty) => wait({ difficulty, remainingMs: Infinity }));
    for (let i = 1; i < times.length; i++) {
      expect(times[i]!).toBeGreaterThanOrEqual(times[i - 1]!);
    }
    expect(wait({ difficulty: 'not-a-tier' })).toBe(wait({ difficulty: 'medium' }));
    expect(wait({ rating: 250 })).toBeLessThan(wait({ rating: 2200 }));
  });

  it('stays within the ballpark for 10+0 and 1+0', () => {
    expect(wait({ remainingMs: 600_000 })).toBeGreaterThan(1500);
    expect(wait({ remainingMs: 600_000 })).toBeLessThan(3000);
    expect(wait({ remainingMs: 60_000 })).toBeGreaterThanOrEqual(200);
    expect(wait({ remainingMs: 60_000 })).toBeLessThanOrEqual(800);
    expect(wait({ difficulty: 'stockfish', remainingMs: 60_000, signals: { inCheck: true }, rng: fixed(1) }))
      .toBeLessThanOrEqual(1000);
  });
});

describe('readThinkSignals', () => {
  it('flags the opening moves as early', () => {
    const chess = new Chess();
    chess.move('e4');
    expect(readThinkSignals(chess)).toMatchObject({
      early: true, inCheck: false, onlyMove: false, recapture: false, candidateGapCp: null,
    });
  });

  it('sees a forced reply in check', () => {
    const chess = new Chess('7k/8/8/8/8/8/1q6/K7 w - - 0 1');
    expect(readThinkSignals(chess)).toMatchObject({ inCheck: true, onlyMove: true });
  });

  it('sees a recapture on the square of the last capture', () => {
    const chess = new Chess('4k3/8/8/3p4/4P3/8/8/4R1K1 b - - 0 1');
    chess.move({ from: 'd5', to: 'e4' });
    expect(readThinkSignals(chess).recapture).toBe(true);
  });

  it('passes through the engine candidate gap and book flag', () => {
    const chess = new Chess();
    const signals: ThinkSignals = readThinkSignals(chess, { candidateGapCp: 18, book: true });
    expect(signals).toMatchObject({ early: true, candidateGapCp: 18 });
  });
});
