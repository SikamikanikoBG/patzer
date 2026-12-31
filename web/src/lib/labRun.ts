// The Lab's two runs, kept out of the page so they can be tested on their own:
// "Analyze whole game" looks at every position of a line, "Analyze to the end"
// plays the engine's best moves on from a position. The page supplies the
// engine (asking, keeping answers, being stopped) and what happens on screen.

import { Chess } from 'chess.js';
import { betterAnswer, checkOn, fullmoveOf, type AnalyzeResponse, type HistoryEntry } from './labGame';

/** "Analyze to the end" stops after this many engine moves. */
export const MAX_GENERATED_PLIES = 120;

export interface RunEngine {
  /** False once the run has been stopped (a new position, Stop, the page gone). */
  alive: () => boolean;
  depth: number;
  /** Lines asked for in every position. */
  lines: number;
  /** What the engine has said so far, by FEN; the run adds its own answers. */
  known: Record<string, AnalyzeResponse>;
  /** The engine's answer, or null when there is none (stopped, or it failed). */
  ask: (fen: string) => Promise<AnalyzeResponse | null>;
  /** Every answer the engine gives, also one that lands after a stop: it is
   *  still right for its position. */
  keep: (fen: string, answer: AnalyzeResponse) => void;
}

/** An answer as good as a search at `depth` with `needed` lines. */
export function usableAnswer(r: AnalyzeResponse | undefined, depth: number, needed: number): r is AnalyzeResponse {
  return !!r && r.depth >= depth && r.lines.length >= needed && (r.lines[0]?.uci.length ?? 0) >= 4;
}

/** The answer for a position: a good enough one already known, else the
 *  engine's. Null when the run should end here. */
async function answerFor(engine: RunEngine, fen: string, needed: number): Promise<AnalyzeResponse | null> {
  const have = engine.known[fen];
  if (usableAnswer(have, engine.depth, needed)) return have;
  const fetched = await engine.ask(fen);
  if (fetched) {
    engine.known[fen] = betterAnswer(engine.known[fen], fetched);
    engine.keep(fen, fetched);
  }
  return fetched && engine.alive() ? fetched : null;
}

/** Positions in the order "Analyze whole game" takes them: from the one on
 *  the board to the end, then back to the start. */
export function wholeGameOrder(count: number, from: number): number[] {
  const at = Math.max(0, Math.min(count - 1, from));
  const order: number[] = [];
  for (let i = at; i < count; i++) order.push(i);
  for (let i = at - 1; i >= 0; i--) order.push(i);
  return order;
}

/** "Analyze whole game": every position gets all the lines asked for — but
 *  one that is over, or that chess.js can't judge. `progress` says how many
 *  of them are done, which only ever goes up. */
export async function analyzePositions(
  engine: RunEngine,
  positions: readonly string[],
  from: number,
  progress: (done: number, total: number) => void,
): Promise<void> {
  const order = wholeGameOrder(positions.length, from);
  for (let done = 0; done < order.length; done++) {
    if (!engine.alive()) return;
    progress(done, order.length);
    const fen = positions[order[done]!]!;
    let legal: number;
    try {
      const probe = new Chess(fen, { skipValidation: true });
      if (probe.isGameOver()) continue;
      legal = probe.moves().length;
    } catch {
      continue;
    }
    if (!(await answerFor(engine, fen, Math.min(engine.lines, legal)))) return;
  }
  if (engine.alive()) progress(order.length, order.length);
}

export interface PlayHooks {
  /** Put the moves played so far among the lines: the line they are on now
   *  and its moves (placeMoves — along a line that has them, at the end of
   *  `extend`, or a new side line). */
  place: (moves: HistoryEntry[], extend: number | undefined) => { id: number; moves: HistoryEntry[] };
  /** A position the engine has answered for, `ply` moves along line `lineId`:
   *  on the board, if the board goes along. */
  show: (fen: string, ply: number, lineId: number) => void;
  /** The line the run plays on, from now on. */
  onLine: (lineId: number) => void;
  /** The move number the run has got to. */
  progress: (move: number) => void;
}

/** "Analyze to the end": the engine's best moves from `ply` moves along a
 *  line. Where it plays the line's own next move the line stays as it is;
 *  where it plays another, its moves go where placeMoves puts them; past the
 *  end of the line, the line goes on. The board is one position behind the
 *  engine: each position is shown with its answer — the arrow for the move
 *  about to be played — until the next one is ready. */
export async function playToEnd(
  engine: RunEngine,
  start: { fen: string; lineId: number; moves: HistoryEntry[]; ply: number },
  hooks: PlayHooks,
  maxPlies: number = MAX_GENERATED_PLIES,
): Promise<void> {
  let lineId = start.lineId;
  let moves = start.moves;
  let ply = start.ply;
  const sim = new Chess(start.fen, { skipValidation: true });
  hooks.onLine(lineId);
  hooks.progress(fullmoveOf(start.fen));
  // Asked of a copy: on a made-up position the checks can break `sim`.
  const over = () => checkOn(sim.fen(), (c) => c.isGameOver(), false);
  // A made-up position chess.js can't judge goes to the engine as it is; the
  // server says whether it will take it.
  while (engine.alive() && ply - start.ply < maxPlies && !over()) {
    const atFen = sim.fen();
    const res = await answerFor(engine, atFen, Math.min(engine.lines, Math.max(1, checkOn(atFen, (c) => c.moves().length, 1))));
    if (!res) break;
    hooks.show(atFen, ply, lineId);
    const best = res.lines[0];
    if (!best || best.uci.length < 4) break;
    let move;
    try {
      move = sim.move({ from: best.uci.slice(0, 2), to: best.uci.slice(2, 4), promotion: best.uci[4] });
    } catch {
      break;
    }
    const entry: HistoryEntry = { fen: sim.fen(), san: move.san, uci: move.from + move.to + (move.promotion ?? ''), engine: true };
    if (moves[ply]?.uci !== entry.uci) {
      const placed = hooks.place([...moves.slice(0, ply), entry], ply === moves.length ? lineId : undefined);
      lineId = placed.id;
      moves = placed.moves;
      hooks.onLine(lineId);
    }
    ply++;
    hooks.progress(fullmoveOf(entry.fen));
  }
  // A game that is over ends on its last position: mate or a draw is the
  // verdict there. Otherwise the last position looked at stays.
  if (engine.alive() && over()) hooks.show(sim.fen(), ply, lineId);
}
