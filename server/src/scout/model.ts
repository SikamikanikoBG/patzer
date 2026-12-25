// Opponent model — "play like this player" (Scout).
//
// Built from one player's public games and nothing else. Two layers:
//
//  1. A book of their own moves. Every position from the first MODEL_MAX_PLY
//     plies of every game is recorded with what was played there and how the
//     scouted player scored afterwards, split by the colour they had. In a
//     position they have reached before, the clone answers the way they did,
//     as often as they did: 7 of 10 times 2…c5 if that is their record.
//
//  2. A style profile for everything after. Out of their book, the clone asks
//     Stockfish for its top few moves and picks among them the way a player of
//     their rating would: how much evaluation they tend to give away
//     (cpTolerance) and which kind of move they like (captures, checks, which
//     piece they move, castling — styleBonus). It is behavioural cloning on a
//     budget: no neural network, nothing to train, and it works from 30 games.
//
// Everything in this file is pure — no engine, no database — so it is tested
// directly (server/test/scout-model.test.ts).

import { Chess, type Move } from 'chess.js';
import { fenToEpd, lookupOpeningByEpd } from '../chess/openings.js';
import type { Color } from '../types.js';

/** Book depth: 12 moves each. Past it, positions rarely repeat across games. */
export const MODEL_MAX_PLY = 24;
export const MODEL_VERSION = 1;

/** One game of the scouted player, from their side. */
export interface ScoutGame {
  pgn: string;
  /** The colour the scouted player had. */
  color: Color;
  /** Their result: 1 win, 0.5 draw, 0 loss. */
  score: number;
  /** Their rating at the time, when the site gave one. */
  rating: number | null;
  timeClass: string | null;
  endTime: string;
}

/** uci → [san, games, sum of the scouted player's score afterwards] */
export type MoveTable = Record<string, [string, number, number]>;

export interface StyleCounts {
  /** Moves made by the scouted player, over all games, whole games. */
  moves: number;
  captures: number;
  checks: number;
  piece: Record<'p' | 'n' | 'b' | 'r' | 'q' | 'k', number>;
  games: number;
  castledKingside: number;
  castledQueenside: number;
  /** Queen moved within their first 8 moves. */
  earlyQueen: number;
  /** Sum of game lengths in plies (for the average). */
  plies: number;
}

export interface Record3 { games: number; wins: number; draws: number; losses: number }

export interface OpeningStat { name: string; eco: string; color: Color; games: number; score: number }

export interface ModelProfile {
  asWhite: Record3;
  asBlack: Record3;
  /** Rating the clone plays at: the latest rating in their most played time class. */
  rating: number | null;
  ratingByClass: Record<string, { games: number; latest: number | null; avg: number | null }>;
  primaryTimeClass: string | null;
  openings: OpeningStat[];
  newest: string | null;
  oldest: string | null;
}

export interface OpponentModel {
  version: number;
  games: number;
  /** key: `${w|b}|${epd}` — the scouted player's colour, then the position. */
  positions: Record<string, MoveTable>;
  style: StyleCounts;
  profile: ModelProfile;
}

const PIECES = ['p', 'n', 'b', 'r', 'q', 'k'] as const;

export function positionKey(targetColor: Color, fen: string): string {
  return `${targetColor[0]}|${fenToEpd(fen)}`;
}

function emptyRecord(): Record3 { return { games: 0, wins: 0, draws: 0, losses: 0 }; }

/** Replay a PGN into verbose moves, or null when it can't be read or doesn't
 *  start from the initial position. */
export function replayPgn(pgn: string): Move[] | null {
  if (/\[SetUp\s+"1"\]/i.test(pgn) || /\[FEN\s+"/i.test(pgn)) return null;
  const chess = new Chess();
  try {
    chess.loadPgn(pgn, { strict: false });
  } catch {
    return null;
  }
  const moves = chess.history({ verbose: true });
  return moves.length ? moves : null;
}

export function buildModel(games: ScoutGame[]): OpponentModel {
  const positions: Record<string, MoveTable> = {};
  const style: StyleCounts = {
    moves: 0, captures: 0, checks: 0,
    piece: { p: 0, n: 0, b: 0, r: 0, q: 0, k: 0 },
    games: 0, castledKingside: 0, castledQueenside: 0, earlyQueen: 0, plies: 0,
  };
  const asWhite = emptyRecord();
  const asBlack = emptyRecord();
  const byClass = new Map<string, { games: number; sum: number; rated: number; latest: number | null; latestAt: string }>();
  const openings = new Map<string, OpeningStat>();
  let used = 0;
  let newest: string | null = null;
  let oldest: string | null = null;

  for (const g of games) {
    const moves = replayPgn(g.pgn);
    if (!moves) continue;
    used++;
    const tc = g.color[0];
    const rec = g.color === 'white' ? asWhite : asBlack;
    rec.games++;
    if (g.score === 1) rec.wins++; else if (g.score === 0) rec.losses++; else rec.draws++;
    if (!newest || g.endTime > newest) newest = g.endTime;
    if (!oldest || g.endTime < oldest) oldest = g.endTime;

    const cls = g.timeClass ?? 'unknown';
    const c = byClass.get(cls) ?? { games: 0, sum: 0, rated: 0, latest: null, latestAt: '' };
    c.games++;
    if (g.rating) {
      c.sum += g.rating; c.rated++;
      if (g.endTime >= c.latestAt) { c.latest = g.rating; c.latestAt = g.endTime; }
    }
    byClass.set(cls, c);

    style.games++;
    style.plies += moves.length;
    let own = 0;
    let castled = false;
    let queenEarly = false;
    let opening: { eco: string; name: string } | null = null;

    for (let i = 0; i < moves.length; i++) {
      const m = moves[i]!;
      const mine = m.color === tc;
      if (i < MODEL_MAX_PLY) {
        const key = `${tc}|${fenToEpd(m.before)}`;
        const table = (positions[key] ??= {});
        const entry = (table[m.lan] ??= [m.san, 0, 0]);
        entry[1]++;
        entry[2] += g.score;
        const named = lookupOpeningByEpd(fenToEpd(m.after));
        if (named) opening = named;
      }
      if (!mine) continue;
      own++;
      style.moves++;
      style.piece[m.piece]++;
      if (m.captured) style.captures++;
      if (/[+#]/.test(m.san)) style.checks++;
      if (!castled && m.isKingsideCastle()) { style.castledKingside++; castled = true; }
      if (!castled && m.isQueensideCastle()) { style.castledQueenside++; castled = true; }
      if (!queenEarly && own <= 8 && m.piece === 'q') { style.earlyQueen++; queenEarly = true; }
    }

    if (opening) {
      const k = `${g.color}|${opening.name}`;
      const o = openings.get(k) ?? { name: opening.name, eco: opening.eco, color: g.color, games: 0, score: 0 };
      o.games++;
      o.score += g.score;
      openings.set(k, o);
    }
  }

  const ratingByClass: ModelProfile['ratingByClass'] = {};
  let primary: string | null = null;
  for (const [cls, c] of byClass) {
    ratingByClass[cls] = { games: c.games, latest: c.latest, avg: c.rated ? Math.round(c.sum / c.rated) : null };
    if (!primary || c.games > byClass.get(primary)!.games) primary = cls;
  }
  const primaryStats = primary ? ratingByClass[primary] : undefined;
  const anyRating = Object.values(ratingByClass).find((r) => r.latest !== null)?.latest ?? null;

  return {
    version: MODEL_VERSION,
    games: used,
    positions,
    style,
    profile: {
      asWhite, asBlack,
      rating: primaryStats?.latest ?? primaryStats?.avg ?? anyRating,
      ratingByClass,
      primaryTimeClass: primary,
      openings: [...openings.values()]
        .sort((a, b) => b.games - a.games)
        .slice(0, 12)
        .map((o) => ({ ...o, score: Math.round((o.score / o.games) * 100) / 100 })),
      newest, oldest,
    },
  };
}

// ---- reading the book --------------------------------------------------------

export interface BookMove { uci: string; san: string; games: number; score: number; share: number }

/** What the scouted player (playing `targetColor`) — or their opponents, when
 *  it is the other side's turn — played in this position, most played first.
 *  `score` is always the scouted player's average result afterwards. */
export function bookMoves(model: OpponentModel, targetColor: Color, fen: string): BookMove[] {
  const table = model.positions[positionKey(targetColor, fen)];
  if (!table) return [];
  const total = Object.values(table).reduce((s, e) => s + e[1], 0);
  return Object.entries(table)
    .map(([uci, [san, games, sum]]) => ({ uci, san, games, score: sum / games, share: games / total }))
    .sort((a, b) => b.games - a.games || a.san.localeCompare(b.san));
}

export type Rng = () => number;

/** A move the scouted player would play here, drawn in proportion to how
 *  often they played each one; null out of their book or when it isn't their
 *  turn. Moves are checked for legality — a book entry that doesn't parse in
 *  this position (it can't, but the model is data from outside) is skipped. */
export function sampleBookMove(
  model: OpponentModel, targetColor: Color, fen: string, rng: Rng = Math.random,
): (BookMove & { total: number }) | null {
  if (fen.split(' ')[1] !== targetColor[0]) return null;
  const chess = new Chess(fen);
  const legal = bookMoves(model, targetColor, fen).filter((m) => {
    try { return !!chess.move(m.uci, { strict: false }) && (chess.undo(), true); } catch { return false; }
  });
  if (!legal.length) return null;
  const total = legal.reduce((s, m) => s + m.games, 0);
  let r = rng() * total;
  for (const m of legal) {
    r -= m.games;
    if (r < 0) return { ...m, total };
  }
  return { ...legal[legal.length - 1]!, total };
}

// ---- style -------------------------------------------------------------------

export interface StyleRates {
  capture: number;
  check: number;
  piece: Record<'p' | 'n' | 'b' | 'r' | 'q' | 'k', number>;
  castleKingside: number;
  castleQueenside: number;
  earlyQueen: number;
  avgMoves: number;
}

// Rough figures for an average club player's moves (ballpark, not a measured
// dataset — worth re-fitting from a Lichess dump one day). Only used as the
// denominator of styleBonus: a player who captures more often than this
// leans to captures, so the absolute values matter less than the ratios.
export const BASELINE: StyleRates = {
  capture: 0.2,
  check: 0.06,
  piece: { p: 0.27, n: 0.16, b: 0.15, r: 0.16, q: 0.14, k: 0.12 },
  castleKingside: 0.7,
  castleQueenside: 0.08,
  earlyQueen: 0.25,
  avgMoves: 38,
};

/** Rates with a light prior toward BASELINE, so 3 games can't make a style. */
export function styleRates(s: StyleCounts): StyleRates {
  const PRIOR_MOVES = 150;
  const PRIOR_GAMES = 5;
  const mix = (count: number, n: number, base: number, prior: number) => (count + base * prior) / (n + prior);
  const piece = {} as StyleRates['piece'];
  for (const p of PIECES) piece[p] = mix(s.piece[p], s.moves, BASELINE.piece[p], PRIOR_MOVES);
  return {
    capture: mix(s.captures, s.moves, BASELINE.capture, PRIOR_MOVES),
    check: mix(s.checks, s.moves, BASELINE.check, PRIOR_MOVES),
    piece,
    castleKingside: mix(s.castledKingside, s.games, BASELINE.castleKingside, PRIOR_GAMES),
    castleQueenside: mix(s.castledQueenside, s.games, BASELINE.castleQueenside, PRIOR_GAMES),
    earlyQueen: mix(s.earlyQueen, s.games, BASELINE.earlyQueen, PRIOR_GAMES),
    avgMoves: s.games ? s.plies / s.games / 2 : BASELINE.avgMoves,
  };
}

/** The bits of a move that style looks at. */
export interface MoveShape { piece: 'p' | 'n' | 'b' | 'r' | 'q' | 'k'; capture: boolean; check: boolean; castle: 'k' | 'q' | null }

export function moveShape(m: Move): MoveShape {
  return {
    piece: m.piece,
    capture: !!m.captured,
    check: /[+#]/.test(m.san),
    castle: m.isKingsideCastle() ? 'k' : m.isQueensideCastle() ? 'q' : null,
  };
}

/** How much more (positive) or less (negative) this player likes a move of
 *  this shape than an average player does, as a log-likelihood ratio. */
export function styleBonus(r: StyleRates, m: MoveShape): number {
  const lr = (p: number, base: number) => Math.log(Math.max(p, 1e-3) / Math.max(base, 1e-3));
  let b = lr(r.piece[m.piece], BASELINE.piece[m.piece]);
  b += m.capture ? lr(r.capture, BASELINE.capture) : lr(1 - r.capture, 1 - BASELINE.capture);
  b += m.check ? lr(r.check, BASELINE.check) : lr(1 - r.check, 1 - BASELINE.check);
  if (m.castle === 'k') b += lr(r.castleKingside, BASELINE.castleKingside);
  if (m.castle === 'q') b += lr(r.castleQueenside, BASELINE.castleQueenside);
  return Math.max(-1.5, Math.min(1.5, b));
}

// ---- playing like them out of book ------------------------------------------

/** How many centipawns a player of this rating gives away in a typical
 *  move choice — the softmax temperature over Stockfish's candidates. */
const TOLERANCE: [number, number][] = [[600, 230], [1000, 160], [1400, 95], [1800, 55], [2200, 28], [2600, 12], [3000, 6]];

function interpolate(table: [number, number][], x: number): number {
  if (x <= table[0]![0]) return table[0]![1];
  for (let i = 1; i < table.length; i++) {
    const [x1, y1] = table[i]!;
    const [x0, y0] = table[i - 1]!;
    if (x <= x1) return y0 + ((x - x0) / (x1 - x0)) * (y1 - y0);
  }
  return table[table.length - 1]![1];
}

export function cpTolerance(rating: number | null): number {
  return interpolate(TOLERANCE, rating ?? 1500);
}

/** Search depth for the candidate list: strong players' candidates need to be right. */
export function cloneDepth(rating: number | null): number {
  return Math.round(interpolate([[800, 8], [1600, 10], [2000, 12], [2400, 14]], rating ?? 1500));
}

/** A weak player sometimes plays a move the engine never considered at all —
 *  the hung piece. Chance per move, for ratings under 1300. */
export function wildMoveChance(rating: number | null): number {
  const r = rating ?? 1500;
  return Math.max(0, Math.min(0.2, (1300 - r) / 3000));
}

/** Stockfish scores from the mover's side, with mates folded in. */
export function scoreCp(cp: number | null, mate: number | null): number {
  if (mate !== null) return mate > 0 ? 100_000 - mate * 100 : -100_000 - mate * 100;
  return cp ?? 0;
}

export interface Candidate { uci: string; cp: number; shape: MoveShape }

/** Weighted draw over Stockfish's candidates: the further a move is from the
 *  best, the less likely, scaled by the player's tolerance; their style tilts
 *  the odds toward the kind of move they play. */
export function pickHumanMove(cands: Candidate[], rates: StyleRates, rating: number | null, rng: Rng = Math.random): string | null {
  if (!cands.length) return null;
  const best = Math.max(...cands.map((c) => c.cp));
  const T = cpTolerance(rating);
  // Never walk into a forced mate the engine can see when a sane move exists.
  const safe = cands.filter((c) => c.cp > -50_000 || best <= -50_000);
  const weights = safe.map((c) => Math.exp(-Math.min(best - c.cp, 2000) / T + styleBonus(rates, c.shape)));
  const sum = weights.reduce((s, w) => s + w, 0);
  let r = rng() * sum;
  for (let i = 0; i < safe.length; i++) {
    r -= weights[i]!;
    if (r < 0) return safe[i]!.uci;
  }
  return safe[safe.length - 1]!.uci;
}

/** Any legal move, drawn by style alone (for wildMoveChance). */
export function pickStyleMove(fen: string, rates: StyleRates, rng: Rng = Math.random): string | null {
  const moves = new Chess(fen).moves({ verbose: true });
  if (!moves.length) return null;
  const weights = moves.map((m) => Math.exp(styleBonus(rates, moveShape(m))));
  const sum = weights.reduce((s, w) => s + w, 0);
  let r = rng() * sum;
  for (let i = 0; i < moves.length; i++) {
    r -= weights[i]!;
    if (r < 0) return moves[i]!.lan;
  }
  return moves[moves.length - 1]!.lan;
}

// ---- summaries for the page --------------------------------------------------

export interface Trait { key: 'captures' | 'checks' | 'earlyQueen' | 'castleKingside' | 'castleQueenside' | 'length'; value: number; baseline: number }

/** The style numbers the page shows next to an average player's. */
export function traits(model: OpponentModel): Trait[] {
  const r = styleRates(model.style);
  const s = model.style;
  const raw = (n: number, d: number) => (d ? n / d : 0);
  return [
    { key: 'captures', value: raw(s.captures, s.moves), baseline: BASELINE.capture },
    { key: 'checks', value: raw(s.checks, s.moves), baseline: BASELINE.check },
    { key: 'earlyQueen', value: raw(s.earlyQueen, s.games), baseline: BASELINE.earlyQueen },
    { key: 'castleKingside', value: raw(s.castledKingside, s.games), baseline: BASELINE.castleKingside },
    { key: 'castleQueenside', value: raw(s.castledQueenside, s.games), baseline: BASELINE.castleQueenside },
    { key: 'length', value: Math.round(r.avgMoves), baseline: BASELINE.avgMoves },
  ];
}

/** First moves: theirs as White, their answers to 1.e4 and 1.d4 as Black. */
export function repertoire(model: OpponentModel): { white: BookMove[]; vsE4: BookMove[]; vsD4: BookMove[] } {
  const start = new Chess();
  const after = (san: string) => { const c = new Chess(); c.move(san); return c.fen(); };
  return {
    white: bookMoves(model, 'white', start.fen()).slice(0, 5),
    vsE4: bookMoves(model, 'black', after('e4')).slice(0, 5),
    vsD4: bookMoves(model, 'black', after('d4')).slice(0, 5),
  };
}
