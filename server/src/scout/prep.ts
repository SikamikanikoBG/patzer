// Preparation against a scouted player: "how do I beat what they actually play?"
//
// Walks the scouted player's book (model.ts) with Stockfish and produces, for
// each colour you might have against them:
//
//  - lines to drill: their most played moves, and at each of your turns the
//    reply you should play. Any move within PREP_TOLERANCE_CP of the engine's
//    best qualifies; among those, one that their opponents have played
//    against them wins (that keeps the line inside the positions where their
//    answers are known), and of those the one after which they scored worst.
//    Only when none has data is it simply the engine's move. Each line
//    carries branches where they sometimes play something
//    else, in the same shape as the opening trainer's lines, so the existing
//    drill (and its review queue) runs them unchanged.
//  - weaknesses: moves they play repeatedly that the engine says lose
//    material or position, each with the punishing reply and its line.
//  - weapons: lines where they score well — where you need to be careful,
//    with the engine's answer.
//
// The engine is injected (PrepEngine), so the tests run on a fake.

import { Chess } from 'chess.js';
import { fenToEpd, lookupOpeningByEpd } from '../chess/openings.js';
import type { EngineMultiEval } from '../chess/stockfish.js';
import type { Color } from '../types.js';
import { bookMoves, scoreCp, type BookMove, type OpponentModel } from './model.js';

export const PREP_VERSION = 1;
/** A reply this close to the engine's best counts as just as good. */
export const PREP_TOLERANCE_CP = 30;
/** A move of theirs that drops at least this much is a weakness. */
export const WEAKNESS_CP = 70;
/** Their moves are followed when played in at least this share of games… */
export const MIN_SHARE = 0.15;
/** …and at least this many. */
export const MIN_GAMES = 2;
/** A line of theirs scoring at least this, over WEAPON_GAMES games, is a weapon. */
export const WEAPON_SCORE = 0.65;
export const WEAPON_GAMES = 3;
export const MAX_LINES_PER_SIDE = 4;
export const MAX_BRANCHES = 4;
export const BRANCH_PLIES = 6;
/** Candidates per position: enough that the move their opponents usually
 *  play is among them when it is about as good as the engine's. */
export const PREP_MULTIPV = 5;

export interface PrepEngine {
  evaluateMulti(fen: string, depth: number, n: number): Promise<EngineMultiEval>;
}

export interface PrepOptions {
  depth?: number;
  /** Longest line, in plies from the start. */
  maxPly?: number;
  /** Most engine evaluations per colour. */
  budget?: number;
  onProgress?: (done: number, total: number) => void;
}

export interface PrepBranch { at: number; moves: string[]; games: number }
export interface PrepLine { name: string; color: Color; moves: string[]; branches: PrepBranch[]; games: number }
export interface PrepWeakness {
  color: Color;
  /** Moves before their mistake, SAN from the start. */
  moves: string[];
  their_san: string;
  games: number;
  share: number;
  /** Their average result after it (they may still win: the clock, the next mistake). */
  score: number;
  cp_loss: number;
  punish_san: string | null;
  punish_line: string[];
}
export interface PrepWeapon {
  color: Color;
  moves: string[];
  their_san: string;
  games: number;
  score: number;
  answer_san: string | null;
}
export interface PrepSide {
  /** Your colour. */
  color: Color;
  /** Games the scouted player had with the other colour. */
  games: number;
  lines: PrepLine[];
  weaknesses: PrepWeakness[];
  weapons: PrepWeapon[];
}
export interface Prep { version: number; depth: number; built_at: string; sides: PrepSide[] }

interface Evaluated { cp: number; cands: { uci: string; cp: number; pv: string[] }[] }

const other = (c: Color): Color => (c === 'white' ? 'black' : 'white');

/** UCI moves → SAN from a position; stops at the first move that doesn't parse. */
export function uciToSan(fen: string, ucis: string[], max = ucis.length): string[] {
  const chess = new Chess(fen);
  const out: string[] = [];
  for (const u of ucis.slice(0, max)) {
    try {
      const m = chess.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u.slice(4) || undefined });
      out.push(m.san);
    } catch { break; }
  }
  return out;
}

function fenAfter(moves: string[]): string {
  const c = new Chess();
  for (const m of moves) c.move(m);
  return c.fen();
}

/** "Sicilian Defense: Najdorf Variation", or the moves when no name fits. */
export function lineTitle(moves: string[]): string {
  const c = new Chess();
  let name: string | null = null;
  for (const m of moves) {
    c.move(m);
    name = lookupOpeningByEpd(fenToEpd(c.fen()))?.name ?? name;
  }
  if (name) return name;
  return moves.slice(0, 4).map((m, i) => (i % 2 === 0 ? `${i / 2 + 1}.${m}` : m)).join(' ');
}

export async function buildPrep(model: OpponentModel, engine: PrepEngine, opts: PrepOptions = {}): Promise<Prep> {
  const depth = opts.depth ?? 14;
  const maxPly = opts.maxPly ?? 16;
  const budget = opts.budget ?? 60;
  const sideColors: Color[] = (['white', 'black'] as Color[]).filter((c) => {
    const rec = c === 'white' ? model.profile.asBlack : model.profile.asWhite;
    return rec.games >= 3;
  });
  const total = budget * sideColors.length;
  let done = 0;

  const sides: PrepSide[] = [];
  for (const color of sideColors) {
    const target = other(color);
    const cache = new Map<string, Evaluated>();
    let used = 0;

    const evaluate = async (fen: string): Promise<Evaluated | null> => {
      const key = fenToEpd(fen);
      const hit = cache.get(key);
      if (hit) return hit;
      if (used >= budget) return null;
      used++;
      const ev = await engine.evaluateMulti(fen, depth, PREP_MULTIPV);
      done++;
      opts.onProgress?.(done, total);
      const cands = ev.candidates
        .filter((c) => c.pv.length > 0)
        .map((c) => ({ uci: c.pv[0]!, cp: scoreCp(c.cp, c.mate), pv: c.pv }));
      if (!cands.length && ev.bestMoveUci) cands.push({ uci: ev.bestMoveUci, cp: scoreCp(ev.cp, ev.mate), pv: ev.pv });
      const out = { cp: cands[0]?.cp ?? scoreCp(ev.cp, ev.mate), cands };
      cache.set(key, out);
      return out;
    };

    const theirChoices = (fen: string): BookMove[] =>
      bookMoves(model, target, fen).filter((m) => m.games >= MIN_GAMES && m.share >= MIN_SHARE).slice(0, 3);

    /** Your reply. Among the moves within PREP_TOLERANCE_CP of the engine's
     *  best, one their opponents have played against them before wins — the
     *  point of preparing is to stay where you know their answers — and of
     *  those, the one after which they scored worst. With no data on any of
     *  them, the engine's move. */
    const ourReply = async (fen: string): Promise<string | null> => {
      const ev = await evaluate(fen);
      if (!ev?.cands.length) return null;
      const best = ev.cands[0]!;
      const data = new Map(bookMoves(model, target, fen).map((m) => [m.uci, m]));
      let pick = best;
      let pickScore = Infinity;
      for (const c of ev.cands) {
        if (best.cp - c.cp > PREP_TOLERANCE_CP) continue;
        const d = data.get(c.uci);
        if (!d || d.games < MIN_GAMES) continue;
        // Their score, nudged toward an even result when there is little data.
        const shrunk = (d.score * d.games + 0.5 * 2) / (d.games + 2);
        if (shrunk < pickScore) { pick = c; pickScore = shrunk; }
      }
      return uciToSan(fen, [pick.uci])[0] ?? null;
    };

    /** Extend a line: their most played move at their turns, your reply at yours. */
    const follow = async (start: string[], limit: number): Promise<string[]> => {
      const moves = [...start];
      while (moves.length < limit) {
        const fen = fenAfter(moves);
        const theirTurn = fen.split(' ')[1] === target[0];
        const next = theirTurn ? theirChoices(fen)[0]?.san ?? null : await ourReply(fen);
        if (!next) break;
        moves.push(next);
      }
      // End on one of your moves: a line that ends on theirs leaves you nothing to find.
      while (moves.length && (moves.length - 1) % 2 === (target === 'white' ? 0 : 1)) moves.pop();
      return moves;
    };

    // As White you choose the first move: each good one their opponents have
    // tried against them (most played first), or the engine's when none has.
    const openings: string[][] = [];
    if (target === 'black') {
      const start = new Chess().fen();
      const ev = await evaluate(start);
      const data = new Map(bookMoves(model, target, start).map((m) => [m.uci, m]));
      const tried = (ev?.cands ?? [])
        .filter((c) => ev!.cands[0]!.cp - c.cp <= PREP_TOLERANCE_CP && (data.get(c.uci)?.games ?? 0) >= MIN_GAMES)
        .sort((a, b) => data.get(b.uci)!.games - data.get(a.uci)!.games)
        .slice(0, 2);
      const firsts = tried.length ? tried.map((c) => c.uci) : ev?.cands[0] ? [ev.cands[0].uci] : [];
      for (const u of firsts) openings.push(uciToSan(start, [u]));
    } else {
      openings.push([]);
    }

    const lines: PrepLine[] = [];
    for (const opening of openings) {
      for (const choice of theirChoices(fenAfter(opening))) {
        const main = await follow([...opening, choice.san], maxPly);
        if (main.length <= opening.length + 1) continue;
        const branches: PrepBranch[] = [];
        for (let at = opening.length + 1; at < main.length; at++) {
          if (at % 2 !== (target === 'white' ? 0 : 1)) continue;
          const fen = fenAfter(main.slice(0, at));
          for (const alt of theirChoices(fen)) {
            if (alt.san === main[at]) continue;
            const moves = await follow([...main.slice(0, at), alt.san], Math.min(at + 1 + BRANCH_PLIES, maxPly));
            if (moves.length > at + 1) branches.push({ at, moves, games: alt.games });
          }
        }
        branches.sort((a, b) => b.games - a.games);
        lines.push({ name: lineTitle(main), color, moves: main, branches: branches.slice(0, MAX_BRANCHES), games: choice.games });
      }
    }
    lines.sort((a, b) => b.games - a.games);
    lines.splice(MAX_LINES_PER_SIDE);

    // Weaknesses and weapons: every position of theirs these lines pass through.
    const weaknesses: PrepWeakness[] = [];
    const weapons: PrepWeapon[] = [];
    const seen = new Set<string>();
    const prefixes: string[][] = [];
    for (const l of lines) {
      for (const seq of [l.moves, ...l.branches.map((b) => b.moves)]) {
        for (let i = 0; i < seq.length; i++) if (i % 2 === (target === 'white' ? 0 : 1)) prefixes.push(seq.slice(0, i));
      }
    }
    // Then the rest of their book that people actually reach — your lines
    // avoid their best weapons, but you should know where those are.
    prefixes.push(...bookPrefixes(model, target, maxPly));
    for (const prefix of prefixes) {
      const fen = fenAfter(prefix);
      const key = fenToEpd(fen);
      if (seen.has(key)) continue;
      seen.add(key);
      const before = await evaluate(fen);
      for (const m of theirChoices(fen)) {
        const afterFen = fenAfter([...prefix, m.san]);
        const after = before ? await evaluate(afterFen) : null;
        if (before && after) {
          const lost = Math.max(0, before.cp - -after.cp);
          if (lost >= WEAKNESS_CP && Math.abs(before.cp) < 50_000) {
            const pv = after.cands[0]?.pv ?? [];
            weaknesses.push({
              color, moves: prefix, their_san: m.san, games: m.games, share: round2(m.share), score: round2(m.score),
              cp_loss: Math.min(Math.round(lost), 2000),
              punish_san: uciToSan(afterFen, pv, 1)[0] ?? null,
              punish_line: uciToSan(afterFen, pv, 5),
            });
          }
        }
        if (m.games >= WEAPON_GAMES && m.score >= WEAPON_SCORE) {
          const pv = after?.cands[0]?.pv ?? [];
          weapons.push({ color, moves: prefix, their_san: m.san, games: m.games, score: round2(m.score), answer_san: uciToSan(afterFen, pv, 1)[0] ?? null });
        }
      }
    }
    weaknesses.sort((a, b) => b.games * b.cp_loss - a.games * a.cp_loss);
    // A line they score well in makes every move along it look like a
    // weapon; keep the first, and further ones only where they do clearly better.
    weapons.sort((a, b) => a.moves.length - b.moves.length);
    const keptWeapons: PrepWeapon[] = [];
    for (const w of weapons) {
      const path = [...w.moves];
      const covered = keptWeapons.some((k) => {
        const kp = [...k.moves, k.their_san];
        return kp.length <= path.length && kp.every((m, i) => path[i] === m) && w.score - k.score < 0.1;
      });
      if (!covered) keptWeapons.push(w);
    }
    keptWeapons.sort((a, b) => b.games * b.score - a.games * a.score);

    const rec = color === 'white' ? model.profile.asBlack : model.profile.asWhite;
    sides.push({ color, games: rec.games, lines, weaknesses: weaknesses.slice(0, 8), weapons: keptWeapons.slice(0, 6) });
    // Whatever the budget didn't need still counts as done for the progress bar.
    done += budget - used;
    opts.onProgress?.(done, total);
  }

  return { version: PREP_VERSION, depth, built_at: new Date().toISOString(), sides };
}

/** Positions where it is their move, reached in at least MIN_GAMES of their
 *  games, breadth-first (so the most common first), at most `cap`. */
export function bookPrefixes(model: OpponentModel, target: Color, maxPly: number, cap = 40): string[][] {
  const out: string[][] = [];
  const queue: string[][] = [[]];
  while (queue.length && out.length < cap) {
    const moves = queue.shift()!;
    if (moves.length >= maxPly) continue;
    const fen = fenAfter(moves);
    const replies = bookMoves(model, target, fen).filter((m) => m.games >= MIN_GAMES).slice(0, 3);
    if (!replies.length) continue;
    if (fen.split(' ')[1] === target[0]) out.push(moves);
    for (const r of replies) queue.push([...moves, r.san]);
  }
  return out;
}

function round2(x: number): number { return Math.round(x * 100) / 100; }
