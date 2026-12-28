import { Chess } from 'chess.js';
import { describe, expect, it } from 'vitest';
import { applyPremoves, boardMoves, tryMove, type Premove } from './premoves';

const premove = (uci: string): Premove => ({ uci, from: uci.slice(0, 2), to: uci.slice(2, 4), san: '' });

// A real game (2026-12-28): after 12. Nxd5 White queued Ne7+, and then took the king on g8.
const AFTER_NXD5 = (() => {
  const c = new Chess();
  c.loadPgn('1. h4 e5 2. g4 Bc5 3. f4 e4 4. d4 Bb6 5. c4 d5 6. b4 Bxg4 7. c5 Bxc5 8. bxc5 Nc6 9. Nc3 Nf6 10. Nf3 O-O 11. Ng1 e3 12. Nxd5 *');
  return c.fen();
})();

describe('premoves', () => {
  it('shows a queued move played, with us to move again', () => {
    const fen = applyPremoves(AFTER_NXD5, [premove('d5e7')], 'white');
    expect(fen).toContain('ppp1Nppp');
    expect(fen.split(' ')[1]).toBe('w');
  });

  it('never offers the king as a capture after a premove that gives check', () => {
    const fen = applyPremoves(AFTER_NXD5, [premove('d5e7')], 'white');
    const knight = boardMoves(fen).filter((m) => m.from === 'e7').map((m) => m.to);
    expect(knight).toContain('c6');
    expect(knight).not.toContain('g8');
    expect(tryMove(fen, 'e7g8')).toBeNull();
  });

  it('always returns a position that loads, even when a queued move takes the king', () => {
    const fen = applyPremoves(AFTER_NXD5, [premove('d5e7'), premove('e7g8')], 'white');
    expect(() => new Chess(fen)).not.toThrow();
    expect(fen).toMatch(/k/);
  });

  it('does not offer the king when the opponent is in check on the board', () => {
    const c = new Chess();
    c.loadPgn('1. e4 f5 2. Qh5+ *');
    const dests = boardMoves(applyPremoves(c.fen(), [], 'white')).filter((m) => m.from === 'h5').map((m) => m.to);
    expect(dests).toContain('f5');
    expect(dests).not.toContain('e8');
  });

  it('offers nothing, instead of throwing, for a position without a king', () => {
    expect(boardMoves('r2q1rN1/ppp2ppp/2n2n2/2P5/3P1PbP/4p3/P3P3/R1BQKBNR w KQ - 0 12')).toEqual([]);
  });
});
