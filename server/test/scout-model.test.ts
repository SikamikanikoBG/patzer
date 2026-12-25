import { describe, it, expect } from 'vitest';
import { Chess } from 'chess.js';
import {
  BASELINE, buildModel, bookMoves, cpTolerance, moveShape, pickHumanMove, pickStyleMove, positionKey, repertoire,
  sampleBookMove, scoreCp, styleBonus, styleRates, traits, wildMoveChance, type Candidate, type ScoutGame,
} from '../src/scout/model.js';
import { fromChessCom, fromLichess } from '../src/scout/fetch.js';

/** A PGN from SAN moves. */
function pgn(moves: string): string {
  const c = new Chess();
  for (const m of moves.split(' ').filter(Boolean)) c.move(m);
  return c.pgn();
}

function game(moves: string, color: 'white' | 'black', score: number, extra: Partial<ScoutGame> = {}): ScoutGame {
  return { pgn: pgn(moves), color, score, rating: 1500, timeClass: 'blitz', endTime: '2026-11-01T00:00:00.000Z', ...extra };
}

/** Deterministic rng from a list of values. */
function seq(...xs: number[]) { let i = 0; return () => xs[i++ % xs.length]!; }

const START = new Chess().fen();
function fenAfter(moves: string): string {
  const c = new Chess();
  for (const m of moves.split(' ').filter(Boolean)) c.move(m);
  return c.fen();
}

describe('buildModel', () => {
  const games = [
    game('e4 c5 Nf3 d6', 'black', 1),
    game('e4 c5 Nf3 Nc6', 'black', 0),
    game('e4 c5 Nc3', 'black', 0.5),
    game('e4 e5', 'black', 0),
    game('d4 d5 c4', 'black', 1),
    game('e4 e5 Nf3 Nc6', 'white', 1),
    game('e4 c6 d4 d5', 'white', 0),
  ];
  const model = buildModel(games);

  it('counts the games and the record by colour', () => {
    expect(model.games).toBe(7);
    expect(model.profile.asBlack).toEqual({ games: 5, wins: 2, draws: 1, losses: 2 });
    expect(model.profile.asWhite).toEqual({ games: 2, wins: 1, draws: 0, losses: 1 });
    expect(model.profile.rating).toBe(1500);
    expect(model.profile.primaryTimeClass).toBe('blitz');
  });

  it('keeps their games as White apart from their games as Black', () => {
    // 1.e4 e5: with Black they answered 1.e4 with c5 three times and e5 once.
    const asBlack = bookMoves(model, 'black', fenAfter('e4'));
    expect(asBlack.map((m) => [m.san, m.games])).toEqual([['c5', 3], ['e5', 1]]);
    // …and their own first move with White, which those games say nothing about.
    expect(bookMoves(model, 'white', START).map((m) => m.san)).toEqual(['e4']);
    expect(positionKey('white', START)).not.toBe(positionKey('black', START));
  });

  it('scores every move from the scouted player’s side', () => {
    const c5 = bookMoves(model, 'black', fenAfter('e4')).find((m) => m.san === 'c5')!;
    expect(c5.score).toBeCloseTo(0.5);
    // Their opponents' moves are in the tree too, scored the same way.
    const afterC5 = bookMoves(model, 'black', fenAfter('e4 c5'));
    expect(afterC5.find((m) => m.san === 'Nf3')).toMatchObject({ games: 2, score: 0.5 });
    expect(afterC5.find((m) => m.san === 'Nc3')).toMatchObject({ games: 1, score: 0.5 });
  });

  it('summarises the first moves for the page', () => {
    const r = repertoire(model);
    expect(r.white.map((m) => m.san)).toEqual(['e4']);
    expect(r.vsE4.map((m) => m.san)).toEqual(['c5', 'e5']);
    expect(r.vsD4.map((m) => m.san)).toEqual(['d5']);
  });

  it('skips games it cannot replay or that start from a set-up position', () => {
    const odd = buildModel([
      { ...game('e4', 'white', 1), pgn: 'not a pgn at all 1. Zz9' },
      { ...game('e4', 'white', 1), pgn: '[SetUp "1"]\n[FEN "8/8/8/8/8/8/8/K6k w - - 0 1"]\n\n1. Kb1 *' },
      game('d4 Nf6', 'white', 1),
    ]);
    expect(odd.games).toBe(1);
  });

  it('records style over whole games, not just the book', () => {
    const m = buildModel([game('e4 e5 Nf3 Nc6 Bc4 Nf6 O-O Nxe4 Bxf7+ Kxf7', 'white', 1)]);
    expect(m.style.moves).toBe(5);
    expect(m.style.captures).toBe(1);
    expect(m.style.checks).toBe(1);
    expect(m.style.castledKingside).toBe(1);
    expect(m.style.piece).toMatchObject({ p: 1, n: 1, b: 2, k: 1, r: 0 });
    expect(traits(m).find((t) => t.key === 'captures')!.value).toBeCloseTo(1 / 5);
  });
});

describe('sampleBookMove', () => {
  const model = buildModel([
    ...Array.from({ length: 7 }, () => game('e4 c5', 'black', 0.5)),
    ...Array.from({ length: 3 }, () => game('e4 e6', 'black', 0.5)),
  ]);
  const fen = fenAfter('e4');

  it('plays their moves as often as they played them', () => {
    expect(sampleBookMove(model, 'black', fen, seq(0.0))!.san).toBe('c5');
    expect(sampleBookMove(model, 'black', fen, seq(0.69))!.san).toBe('c5');
    expect(sampleBookMove(model, 'black', fen, seq(0.71))!.san).toBe('e6');
    expect(sampleBookMove(model, 'black', fen, seq(0.999))).toMatchObject({ san: 'e6', games: 3, total: 10 });
  });

  it('has nothing out of book, or when it is not their turn', () => {
    expect(sampleBookMove(model, 'black', fenAfter('d4'))).toBeNull();
    expect(sampleBookMove(model, 'black', START)).toBeNull();
    // Their book as Black is not consulted when the clone has White.
    expect(sampleBookMove(model, 'white', fen)).toBeNull();
  });

  it('never returns an illegal move, whatever the stored data says', () => {
    const bad = structuredClone(model);
    const key = positionKey('black', fen);
    bad.positions[key] = { a1a8: ['Ra8', 50, 25], c7c5: ['c5', 1, 0] };
    for (let r = 0; r < 1; r += 0.1) expect(sampleBookMove(bad, 'black', fen, seq(r))!.san).toBe('c5');
  });
});

describe('style and human-like choice', () => {
  const shape = (fen: string, san: string) => {
    const c = new Chess(fen);
    return moveShape(c.move(san));
  };

  it('pulls rates toward the baseline when there is little data', () => {
    const r = styleRates({ moves: 2, captures: 2, checks: 0, piece: { p: 0, n: 2, b: 0, r: 0, q: 0, k: 0 }, games: 1, castledKingside: 0, castledQueenside: 0, earlyQueen: 0, plies: 4 });
    expect(r.capture).toBeGreaterThan(BASELINE.capture);
    expect(r.capture).toBeLessThan(0.25);
  });

  it('gives an aggressive player a bonus for captures and a penalty for quiet moves', () => {
    const r = { ...BASELINE, capture: 0.4 };
    const fen = fenAfter('e4 d5');
    expect(styleBonus(r, shape(fen, 'exd5'))).toBeGreaterThan(0);
    expect(styleBonus(r, shape(fen, 'Nf3'))).toBeLessThan(0);
    // An average player is neutral.
    expect(Math.abs(styleBonus(BASELINE, shape(fen, 'exd5')))).toBeLessThan(1e-9);
  });

  it('lets stronger players give away less', () => {
    expect(cpTolerance(2400)).toBeLessThan(cpTolerance(1600));
    expect(cpTolerance(1600)).toBeLessThan(cpTolerance(800));
    expect(wildMoveChance(2000)).toBe(0);
    expect(wildMoveChance(700)).toBeGreaterThan(0);
    expect(wildMoveChance(100)).toBeLessThanOrEqual(0.2);
  });

  const quiet = { piece: 'n', capture: false, check: false, castle: null } as const;
  const cands: Candidate[] = [
    { uci: 'g1f3', cp: 40, shape: quiet },
    { uci: 'b1c3', cp: 0, shape: quiet },
    { uci: 'f2f3', cp: -150, shape: { ...quiet, piece: 'p' } },
  ];

  it('a 2600 almost always plays the best move', () => {
    let best = 0;
    for (let i = 0; i < 100; i++) if (pickHumanMove(cands, BASELINE, 2600, seq((i + 0.5) / 100)) === 'g1f3') best++;
    expect(best).toBeGreaterThanOrEqual(95);
  });

  it('an 800 spreads its choices but still prefers the better moves', () => {
    const counts: Record<string, number> = {};
    for (let i = 0; i < 100; i++) {
      const u = pickHumanMove(cands, BASELINE, 800, seq((i + 0.5) / 100))!;
      counts[u] = (counts[u] ?? 0) + 1;
    }
    expect(counts.g1f3!).toBeGreaterThan(counts.b1c3!);
    expect(counts.b1c3!).toBeGreaterThan(5);
    expect(counts.g1f3!).toBeLessThan(80);
  });

  it('never steps into a mate the engine sees when a sane move exists', () => {
    const withMate: Candidate[] = [
      { uci: 'a2a3', cp: scoreCp(null, -1), shape: quiet },
      { uci: 'h2h3', cp: -400, shape: quiet },
    ];
    for (let r = 0; r < 1; r += 0.05) expect(pickHumanMove(withMate, BASELINE, 400, seq(r))).toBe('h2h3');
  });

  it('a style-only move is always legal', () => {
    const fen = fenAfter('e4 e5 Nf3 Nc6 Bc4');
    const legal = new Chess(fen).moves({ verbose: true }).map((m) => m.lan);
    for (let r = 0; r < 1; r += 0.05) expect(legal).toContain(pickStyleMove(fen, BASELINE, seq(r)));
  });
});

describe('site rows', () => {
  it('reads a Chess.com game from the scouted player’s side', () => {
    const g = fromChessCom({
      url: 'https://www.chess.com/game/live/1', pgn: pgn('e4 e5'), time_control: '180', end_time: 1_700_000_000,
      rated: true, time_class: 'blitz', rules: 'chess',
      white: { username: 'Someone', rating: 1400, result: 'resigned' },
      black: { username: 'Villain', rating: 1610, result: 'win' },
    }, 'villain');
    expect(g).toMatchObject({ color: 'black', score: 1, rating: 1610, timeClass: 'blitz' });
  });

  it('skips variants and games the player isn’t in', () => {
    const base = {
      url: 'u', pgn: pgn('e4'), time_control: '60', end_time: 1, rated: true, time_class: 'bullet',
      white: { username: 'a', rating: 1, result: 'win' }, black: { username: 'b', rating: 1, result: 'checkmated' },
    };
    expect(fromChessCom({ ...base, rules: 'chess960' }, 'a')).toBeNull();
    expect(fromChessCom({ ...base, rules: 'chess' }, 'c')).toBeNull();
    expect(fromChessCom({ ...base, rules: 'chess' }, 'b')).toMatchObject({ color: 'black', score: 0 });
  });

  it('reads a Lichess game from the scouted player’s side', () => {
    const g = fromLichess({
      id: 'abc', rated: true, variant: 'standard', speed: 'rapid', createdAt: 1, lastMoveAt: 2, status: 'draw',
      players: { white: { user: { name: 'Villain', id: 'villain' }, rating: 1900 }, black: { user: { name: 'X', id: 'x' }, rating: 1800 } },
      clock: { initial: 600, increment: 0 }, pgn: pgn('d4 d5'),
    }, 'Villain');
    expect(g).toMatchObject({ color: 'white', score: 0.5, rating: 1900, timeClass: 'rapid' });
  });
});
