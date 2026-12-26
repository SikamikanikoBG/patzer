import { describe, expect, it } from 'vitest';
import { boardMax } from './useBoardFit';

describe('boardMax', () => {
  it('fills the window from where the board starts to the page padding', () => {
    // A 15" laptop with the tabs of the Tactics page above the board.
    expect(boardMax(66, 730)).toBe(640);
    expect(66 + boardMax(66, 730)).toBeLessThan(730);
  });
  it('fits the window on its own further down a long page', () => {
    expect(boardMax(500, 730)).toBe(642);
  });
  it('never gets uselessly small', () => {
    expect(boardMax(0, 200)).toBe(240);
  });
});
