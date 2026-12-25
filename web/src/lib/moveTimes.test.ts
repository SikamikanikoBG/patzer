import { describe, expect, it } from 'vitest';
import { fmtMoveTime, timesFromPgn } from './moveTimes';

const pgn = (moves: string, tc = '300+2') => `[White "a"]\n[TimeControl "${tc}"]\n\n${moves} 1-0`;

describe('timesFromPgn', () => {
  it('takes the time between two clocks of the same side, plus the increment', () => {
    expect(timesFromPgn(pgn('1. e4 {[%clk 0:05:00]} 1... e5 {[%clk 0:04:58.5]} 2. Nf3 {[%clk 0:04:50]}'))).toEqual([2, 3.5, 12]);
  });
  it('gives up without clocks, with a clock missing, or on a daily game', () => {
    expect(timesFromPgn(pgn('1. e4 e5'))).toBeNull();
    expect(timesFromPgn(pgn('1. e4 {[%clk 0:05:00]} 1... e5 2. Nf3 {[%clk 0:04:50]}'))).toBeNull();
    expect(timesFromPgn(pgn('1. e4 {[%clk 0:05:00]} 1... e5 {[%clk 0:04:58]}', '1/86400'))).toBeNull();
  });
  it('writes seconds and minutes', () => {
    expect([3.24, 42.4, 75].map(fmtMoveTime)).toEqual(['3.2s', '42s', '1:15']);
  });
});
