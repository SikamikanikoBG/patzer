import { describe, it, expect, vi } from 'vitest';
import { Chess } from 'chess.js';
import { buildModel, type ScoutGame } from '../src/scout/model.js';
import { buildPrep, lineTitle, uciToSan, type PrepEngine } from '../src/scout/prep.js';
import type { EngineMultiEval } from '../src/chess/stockfish.js';

function pgn(moves: string): string {
  const c = new Chess();
  for (const m of moves.split(' ').filter(Boolean)) c.move(m);
  return c.pgn();
}
const game = (moves: string, color: 'white' | 'black', score: number): ScoutGame =>
  ({ pgn: pgn(moves), color, score, rating: 1400, timeClass: 'rapid', endTime: '2026-11-01T00:00:00.000Z' });
const times = (n: number, g: ScoutGame) => Array.from({ length: n }, () => g);

// The stand-in engine searches in chess.js: about 5 s for one test on a busy CI runner.
vi.setConfig({ testTimeout: 30_000 });

// A tiny stand-in for Stockfish: two plies of material, mates seen, and a
// fixed preference between equal moves so the walk is deterministic.
const VALUE: Record<string, number> = { p: 100, n: 300, b: 300, r: 500, q: 900, k: 0 };
function material(c: Chess): number {
  let s = 0;
  for (const row of c.board()) for (const sq of row) if (sq) s += (sq.color === c.turn() ? 1 : -1) * VALUE[sq.type]!;
  return s;
}
/** Material after the side to move's best capture (or standing pat). */
function negamax(c: Chess, depth: number): number {
  if (c.isCheckmate()) return -100_000;
  let best = material(c);
  if (depth === 0) return best;
  for (const m of c.moves({ verbose: true })) {
    if (!m.captured) continue;
    c.move(m);
    best = Math.max(best, -negamax(c, depth - 1));
    c.undo();
  }
  return best;
}
function fakeEngine(prefer: string[] | Record<string, number> = []): PrepEngine & { calls: number } {
  const bonusOf = (uci: string) => (Array.isArray(prefer) ? (prefer.includes(uci) ? 10 : 0) : prefer[uci] ?? 0);
  const engine = {
    calls: 0,
    async evaluateMulti(fen: string, _depth: number, n: number): Promise<EngineMultiEval> {
      engine.calls++;
      const c = new Chess(fen);
      const scored = c.moves({ verbose: true }).map((m) => {
        c.move(m);
        const mate = c.isCheckmate();
        const cp = mate ? 100_000 : -negamax(c, 1);
        const reply = mate ? [] : c.moves({ verbose: true }).map((r) => r.lan).slice(0, 1);
        c.undo();
        const bonus = bonusOf(m.lan);
        return { uci: m.lan, cp: cp + bonus, mate, pv: [m.lan, ...reply] };
      }).sort((a, b) => b.cp - a.cp);
      const candidates = scored.slice(0, n).map((s, i) => ({
        cp: s.mate ? null : s.cp, mate: s.mate ? 1 : null, pv: s.pv, multipv: i + 1,
      }));
      return { cp: candidates[0]?.cp ?? 0, mate: candidates[0]?.mate ?? null, bestMoveUci: scored[0]?.uci ?? null, pv: scored[0]?.pv ?? [], depth: 2, candidates };
    },
  };
  return engine;
}

// The scouted player, as Black, answers 1.e4 with Alekhine's Defence and after
// 2.e5 drops the knight on g4 four times out of six. As White they always
// open 1.e4 and mostly meet 1…c5 with 2.Nf3.
const games: ScoutGame[] = [
  ...times(4, game('e4 Nf6 e5 Ng4 Qxg4', 'black', 0)),
  ...times(2, game('e4 Nf6 e5 Nd5 d4 d6', 'black', 0.5)),
  ...times(3, game('d4 d5 c4 e6', 'black', 0.5)),
  ...times(4, game('e4 c5 Nf3 d6 d4 cxd4 Nxd4', 'white', 1)),
  ...times(2, game('e4 c5 Nc3 Nc6', 'white', 1)),
  ...times(2, game('e4 e5 Nf3 Nc6 Bc4', 'white', 0.5)),
];
const model = buildModel(games);

describe('buildPrep', () => {
  it('finds the move they keep blundering, and how to punish it', async () => {
    const prep = await buildPrep(model, fakeEngine(['e2e4', 'e4e5']), { depth: 2, maxPly: 8, budget: 40 });
    const asWhite = prep.sides.find((s) => s.color === 'white')!;
    expect(asWhite.games).toBe(9);
    const w = asWhite.weaknesses.find((x) => x.their_san === 'Ng4');
    expect(w).toBeDefined();
    expect(w).toMatchObject({ moves: ['e4', 'Nf6', 'e5'], games: 4, punish_san: 'Qxg4', score: 0 });
    expect(w!.cp_loss).toBeGreaterThanOrEqual(250);
    // Their sound move there is not a weakness.
    expect(asWhite.weaknesses.some((x) => x.their_san === 'Nd5')).toBe(false);
  });

  it('builds drillable lines: their main moves, your replies, branches where they deviate', async () => {
    const prep = await buildPrep(model, fakeEngine(['e2e4', 'e4e5']), { depth: 2, maxPly: 8, budget: 40 });
    const asWhite = prep.sides.find((s) => s.color === 'white')!;
    const line = asWhite.lines[0]!;
    expect(line.color).toBe('white');
    expect(line.moves.slice(0, 4)).toEqual(['e4', 'Nf6', 'e5', 'Ng4']);
    // You end every line on your own move.
    expect(line.moves.length % 2).toBe(1);
    const branch = line.branches.find((b) => b.moves[b.at] === 'Nd5');
    expect(branch).toMatchObject({ at: 3, games: 2 });
    expect(branch!.moves.slice(0, 3)).toEqual(line.moves.slice(0, 3));
    // Every line and branch replays legally, in chess.js' own spelling.
    for (const seq of [line.moves, ...line.branches.map((b) => b.moves)]) {
      const c = new Chess();
      for (const m of seq) expect(c.move(m).san).toBe(m);
    }
  });

  it('prepares the other colour from their games with White', async () => {
    const prep = await buildPrep(model, fakeEngine(), { depth: 2, maxPly: 6, budget: 40 });
    const asBlack = prep.sides.find((s) => s.color === 'black')!;
    expect(asBlack.games).toBe(8);
    expect(asBlack.lines[0]!.moves[0]).toBe('e4');
    // Black's lines end on Black's move.
    for (const l of asBlack.lines) expect(l.moves.length % 2).toBe(0);
  });

  it('flags the lines they score well in as weapons', async () => {
    const prep = await buildPrep(model, fakeEngine(), { depth: 2, maxPly: 6, budget: 40 });
    const asBlack = prep.sides.find((s) => s.color === 'black')!;
    expect(asBlack.weapons.find((w) => w.their_san === 'Nf3')).toMatchObject({ moves: ['e4', 'c5'], games: 4, score: 1 });
  });

  it('prefers a reply that keeps you in their book over an equal engine move', async () => {
    // Their opponents always went 2.Nf3; the stand-in engine slightly prefers 2.c3.
    const m = buildModel([
      ...times(5, game('e4 c5 Nf3 d6 d4 cxd4', 'black', 0.5)),
      game('d4 d5', 'white', 0), game('d4 d5', 'white', 0), game('d4 d5', 'white', 0),
    ]);
    const prep = await buildPrep(m, fakeEngine({ e2e4: 10, c2c3: 10, g1f3: 5 }), { depth: 2, maxPly: 6, budget: 20 });
    const line = prep.sides.find((s) => s.color === 'white')!.lines[0]!;
    expect(line.moves.slice(0, 4)).toEqual(['e4', 'c5', 'Nf3', 'd6']);
  });

  it('reports a line they score well in once, not at every move along it', async () => {
    const m = buildModel([
      ...times(5, game('d4 d5 Bf4 Nf6 e3 e6 Nf3', 'white', 1)),
      ...times(3, game('e4 e5', 'black', 0)),
    ]);
    const prep = await buildPrep(m, fakeEngine(), { depth: 2, maxPly: 8, budget: 30 });
    const weapons = prep.sides.find((s) => s.color === 'black')!.weapons;
    expect(weapons).toHaveLength(1);
    expect(weapons[0]).toMatchObject({ moves: [], their_san: 'd4', games: 5, score: 1 });
  });

  it('skips a colour they have too few games with', async () => {
    const m = buildModel([...times(6, game('e4 e5', 'white', 1)), game('d4 d5', 'black', 0)]);
    const prep = await buildPrep(m, fakeEngine(), { depth: 2, maxPly: 4, budget: 10 });
    expect(prep.sides.map((s) => s.color)).toEqual(['black']);
  });

  it('stays within its engine budget and reports progress to the end', async () => {
    const engine = fakeEngine();
    const seen: [number, number][] = [];
    await buildPrep(model, engine, { depth: 2, maxPly: 12, budget: 5, onProgress: (d, t) => seen.push([d, t]) });
    expect(engine.calls).toBeLessThanOrEqual(10);
    expect(seen.at(-1)).toEqual([10, 10]);
  });
});

describe('helpers', () => {
  it('turns engine lines into SAN and stops at nonsense', () => {
    const start = new Chess().fen();
    expect(uciToSan(start, ['e2e4', 'e7e5', 'g1f3'])).toEqual(['e4', 'e5', 'Nf3']);
    expect(uciToSan(start, ['e2e4', 'a1a8', 'g1f3'])).toEqual(['e4']);
    expect(uciToSan(start, ['e2e4', 'e7e5', 'g1f3'], 2)).toEqual(['e4', 'e5']);
  });

  it('names a line by its opening, or by its moves', () => {
    expect(lineTitle(['e4', 'c5'])).toMatch(/Sicilian/);
    expect(lineTitle(['a3', 'h6', 'h3'])).toMatch(/^1\.a3 h6 2\.h3|Anderssen/);
  });
});
