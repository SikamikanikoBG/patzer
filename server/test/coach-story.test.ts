import { describe, expect, it } from 'vitest';
import { netCaptures, tellStory } from '../src/coach/story.js';
import type { Language } from '../src/types.js';

// Positions from a real game whose review said "your rook was left unprotected
// and the opponent won material" about a plain rook trade.
const TRADE = 'r3rk2/1pq2pp1/p1n2b1p/3p4/2pP2b1/P1P2NN1/1PQ2PPP/RB2R1K1 w - - 7 19';

describe('tellStory', () => {
  it('calls a rook trade a trade', () => {
    const s = tellStory({ fen: TRADE, line: ['Rxe8+', 'Rxe8', 'Qh7'], player: 'w' }, 'en', 'beginner')!;
    expect(s.result).toBe('the pieces are traded evenly');
    expect(s.gain).toEqual({ w: 0, b: 0 });
    expect(s.moves.map((m) => m.who)).toEqual(['you', 'the opponent', 'you']);
  });

  it('does not stop in the middle of a trade', () => {
    // Cut off after the first capture, nothing certain can be said.
    expect(tellStory({ fen: TRADE, line: ['Rxe8+'], player: 'w' }, 'en', 'beginner')).toBeNull();
    const s = tellStory({ fen: TRADE, line: ['Rxe8+', 'Rxe8', 'Qh7', 'Bxf3'], player: 'w' }, 'en', 'beginner')!;
    expect(s.moves).toHaveLength(3);
  });

  it('says which piece is lost, from either side', () => {
    const fen = '4k3/8/8/3p4/8/4N3/8/4K3 w - - 0 1';
    const line = ['Nc4', 'dxc4', 'Kd2'];
    expect(tellStory({ fen, line, player: 'w' }, 'bg', 'beginner')!.result).toBe('противникът ти взема кон');
    expect(tellStory({ fen, line, player: 'b' }, 'en', 'beginner')!.result).toBe('you win a knight');
    expect(tellStory({ fen, line, player: null }, 'en', 'beginner')!.result).toBe('Black wins a knight');
  });

  it('knows a move that takes back is the second half of a trade', () => {
    const before = '8/kpq3p1/p6p/2Q2Nb1/2pP4/P1P2P2/1P3P1P/4R1K1 b - - 0 30';
    const fen = '8/kp4p1/p6p/2q2Nb1/2pP4/P1P2P2/1P3P1P/4R1K1 w - - 0 31';
    const line = ['dxc5', 'Kb8'];
    expect(tellStory({ fen, line, player: 'w' }, 'en', 'beginner')!.result).toBe('you win a queen');
    expect(tellStory({ fen, line, player: 'w', previous: { fen: before, san: 'Qxc5' } }, 'en', 'beginner')!.result).toBe('the pieces are traded evenly');
  });

  it('ends with the checkmate when there is one', () => {
    const fen = 'r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4';
    const s = tellStory({ fen, line: ['Qxf7#'], player: 'b' }, 'en', 'beginner')!;
    expect(s.result).toBe('the opponent gives checkmate');
    expect(s.gain.b).toBeLessThan(0);
  });

  it('has words for every language, and says where it leaves the player', () => {
    for (const lang of ['en', 'bg', 'es', 'de', 'ru', 'fr', 'uk', 'ar', 'fa'] as Language[]) {
      const s = tellStory({ fen: TRADE, line: ['Rxe8+', 'Rxe8', 'Qh7'], player: 'w', playerCp: 0 }, lang, 'beginner')!;
      expect(s.result).toContain('; ');
      expect(s.result).not.toMatch(/undefined|null/);
    }
  });
});

describe('netCaptures', () => {
  it('cancels like for like, and a bishop for a knight', () => {
    expect(netCaptures(['r', 'n', 'p'], ['r', 'b'])).toEqual([['p'], []]);
    expect(netCaptures(['r'], ['b', 'p'])).toEqual([['r'], ['b', 'p']]);
  });
});

describe('an exchange that is still going on', () => {
  it('is followed to its end instead of being cut at six moves', () => {
    // The Elephant trap: after six plies the queen is still "won"; the king takes it back next.
    const fen = 'r1bqkb1r/pppn1ppp/5n2/3p2B1/3P4/2N5/PP2PPPP/R2QKBNR w KQkq - 0 6';
    const s = tellStory({ fen, line: ['Nxd5', 'Nxd5', 'Bxd8', 'Bb4+', 'Qd2', 'Bxd2+', 'Kxd2', 'Kxd8'], player: 'w', coachPlays: true }, 'en', 'beginner')!;
    expect(s.moves).toHaveLength(8);
    expect(s.gain.w).toBeLessThan(0);
    expect(s.result).toMatch(/^I win/);
  });
});

describe('a line that ends the game in a draw', () => {
  it('says it is stalemate, and that nothing was won', () => {
    const fen = '7k/8/8/6Q1/8/8/8/K7 w - - 0 1';
    const s = tellStory({ fen, line: ['Qg6', 'Kg8'], player: 'w', playerCp: 0 }, 'en', 'beginner')!;
    expect(s.moves.map((m) => m.san)).toEqual(['Qg6']);
    expect(s.result).toMatch(/^the game ends in a draw by stalemate/);
  });

  it('stops there after a capture that cannot be taken back', () => {
    // The queen on b6 is protected: the king attacks it but may not take it.
    const fen = 'k7/8/1r6/2K5/8/8/8/1Q6 w - - 0 1';
    const s = tellStory({ fen, line: ['Qxb6'], player: 'w' }, 'en', 'beginner')!;
    expect(s.result).toMatch(/stalemate/);
    expect(s.gain).toEqual({ w: 0, b: 0 });
  });

  it('knows too few pieces and the fifty-move rule', () => {
    expect(tellStory({ fen: '8/8/8/8/8/2k5/3p4/3K4 w - - 0 1', line: ['Ke2', 'Kc2'], player: 'w' }, 'en', 'beginner')!.result).not.toMatch(/draw/);
    expect(tellStory({ fen: '8/8/8/4k3/8/8/3p4/3K4 w - - 0 1', line: ['Kxd2'], player: 'w' }, 'en', 'beginner')!.result).toMatch(/enough pieces/);
    expect(tellStory({ fen: '8/8/8/3KP3/8/7Q/8/6k1 w - - 99 90', line: ['Qg4+', 'Kf1'], player: 'w' }, 'en', 'beginner')!.result).toMatch(/fifty moves/);
  });

  it('has its own words in every language', () => {
    const fen = '7k/8/8/6Q1/8/8/8/K7 w - - 0 1';
    const said = (['en', 'bg', 'es', 'de', 'ru', 'fr', 'uk', 'ar', 'fa'] as Language[]).map((lang) => tellStory({ fen, line: ['Qg6'], player: 'w' }, lang, 'beginner')!.result);
    expect(new Set(said).size).toBe(9);
  });
});
