import { describe, expect, it } from 'vitest';
import { Chess } from 'chess.js';
import { analyzePositions, playToEnd, usableAnswer, wholeGameOrder, type RunEngine } from './labRun';
import { placeMoves, type AnalyzeResponse, type HistoryEntry, type LabLine } from './labGame';

const START = new Chess().fen();

/** The positions after these moves, from the start. */
function play(...sans: string[]): HistoryEntry[] {
  const c = new Chess();
  return sans.map((san) => {
    const m = c.move(san);
    return { fen: c.fen(), san: m.san, uci: m.from + m.to };
  });
}

/** An engine that plays these moves, one per position (by FEN), and keeps a
 *  log of what it was asked. */
function engineFor(best: Record<string, string>, over: Partial<RunEngine> = {}) {
  const asked: string[] = [];
  const kept: string[] = [];
  const engine: RunEngine = {
    alive: () => true,
    depth: 12,
    lines: 1,
    known: {},
    ask: async (fen) => {
      asked.push(fen);
      const uci = best[fen];
      return { fen, depth: 12, lines: uci ? [{ uci, san: uci, pv_san: [uci], cp: 0, mate: null, multipv: 1 }] : [] };
    },
    keep: (fen) => { kept.push(fen); },
    ...over,
  };
  return { engine, asked, kept };
}

const answer = (fen: string, depth: number, lines: number): AnalyzeResponse => ({
  fen, depth, lines: Array.from({ length: lines }, (_, i) => ({ uci: 'e2e4', san: 'e4', pv_san: ['e4'], cp: 0, mate: null, multipv: i + 1 })),
});

describe('usableAnswer', () => {
  it('takes an answer as deep, with as many lines, with a move', () => {
    expect(usableAnswer(answer(START, 12, 3), 12, 3)).toBe(true);
    expect(usableAnswer(answer(START, 18, 3), 12, 3)).toBe(true);
    expect(usableAnswer(answer(START, 10, 3), 12, 3)).toBe(false);
    expect(usableAnswer(answer(START, 12, 1), 12, 3)).toBe(false);
    expect(usableAnswer({ fen: START, depth: 12, lines: [] }, 12, 0)).toBe(false);
    expect(usableAnswer(undefined, 12, 1)).toBe(false);
  });
});

describe('analyzePositions ("Analyze whole game")', () => {
  it('goes from the position on the board to the end, then back to the start', () => {
    expect(wholeGameOrder(5, 2)).toEqual([2, 3, 4, 1, 0]);
    expect(wholeGameOrder(3, 0)).toEqual([0, 1, 2]);
    expect(wholeGameOrder(3, 9)).toEqual([2, 1, 0]);
  });

  it('asks about every position it has no full answer for, and says how far it is, only ever further', async () => {
    const moves = play('e4', 'e5', 'Nf3');
    const positions = [START, ...moves.map((m) => m.fen)];
    const { engine, asked, kept } = engineFor(Object.fromEntries(positions.map((f) => [f, 'a2a3'])));
    engine.known[moves[0]!.fen] = answer(moves[0]!.fen, 20, 1);
    const seen: number[] = [];
    await analyzePositions(engine, positions, 2, (done, total) => { seen.push(done); expect(total).toBe(4); });

    expect(asked).toEqual([moves[1]!.fen, moves[2]!.fen, START]);
    expect(kept).toEqual(asked);
    expect(seen).toEqual([0, 1, 2, 3, 4]);
  });

  it('stops when the run is stopped, and when the engine has no answer', async () => {
    let alive = true;
    const { engine, asked } = engineFor({}, {
      alive: () => alive,
      ask: async (fen) => { asked.push(fen); alive = false; return answer(fen, 12, 1); },
    });
    await analyzePositions(engine, [START, play('e4')[0]!.fen], 0, () => {});
    expect(asked).toEqual([START]);

    const failing = engineFor({}, { ask: async () => null });
    await analyzePositions(failing.engine, [START, play('e4')[0]!.fen], 0, () => {});
    expect(failing.kept).toEqual([]);
  });
});

describe('playToEnd ("Analyze to the end")', () => {
  /** The page's side of a run, on a list of lines. */
  function board(lines: LabLine[]) {
    const state = { lines, shown: [] as [number, number][], onLine: [] as number[], nextId: 10 };
    return {
      state,
      hooks: {
        place: (moves: HistoryEntry[], extend: number | undefined) => {
          const placed = placeMoves(state.lines, moves, 'generated', extend, state.nextId);
          if (placed.kind === 'created') state.nextId++;
          state.lines = placed.lines;
          return { id: placed.id, moves: state.lines.find((l) => l.id === placed.id)!.moves };
        },
        show: (_fen: string, ply: number, lineId: number) => { state.shown.push([lineId, ply]); },
        onLine: (id: number) => { state.onLine.push(id); },
        progress: () => {},
      },
    };
  }
  const [e4, e5, nf3] = play('e4', 'e5', 'Nf3');

  it('plays on past the end of the line, one position behind on the board, the moves marked as the engine\'s', async () => {
    const { engine } = engineFor({ [START]: 'e2e4', [e4!.fen]: 'e7e5' });
    const b = board([{ id: 0, moves: [], source: 'none' }]);
    await playToEnd(engine, { fen: START, lineId: 0, moves: [], ply: 0 }, b.hooks);

    expect(b.state.lines).toHaveLength(1);
    expect(b.state.lines[0]!.moves).toEqual([{ ...e4, engine: true }, { ...e5, engine: true }]);
    // Each position is shown once the engine has answered for it.
    expect(b.state.shown).toEqual([[0, 0], [0, 1], [0, 2]]);
  });

  it('goes along a line that has its moves instead of starting the same line again', async () => {
    // The game 1. e4 e5 2. Nf3, and the engine's 1... c5 from before.
    const c5 = { ...play('e4', 'c5')[1]!, engine: true };
    const lines: LabLine[] = [
      { id: 0, moves: [e4!, e5!, nf3!], source: 'game' },
      { id: 1, moves: [{ ...e4!, engine: true }, c5], source: 'generated' },
    ];
    const { engine } = engineFor({ [START]: 'e2e4', [e4!.fen]: 'c7c5' });
    const b = board(lines);
    await playToEnd(engine, { fen: START, lineId: 0, moves: lines[0]!.moves, ply: 0 }, b.hooks);

    expect(b.state.lines.map((l) => l.id)).toEqual([0, 1]);
    expect(b.state.onLine).toEqual([0, 1]);
    expect(b.state.shown.at(-1)).toEqual([1, 2]);
  });

  it("never adds to the game's moves: past its end the engine's moves are a side line", async () => {
    const lines: LabLine[] = [{ id: 0, moves: [e4!], source: 'game' }];
    const { engine } = engineFor({ [e4!.fen]: 'e7e5' });
    const b = board(lines);
    await playToEnd(engine, { fen: e4!.fen, lineId: 0, moves: lines[0]!.moves, ply: 1 }, b.hooks);
    expect(b.state.lines[0]!.moves).toHaveLength(1);
    expect(b.state.lines[1]!.moves.map((m) => m.san)).toEqual(['e4', 'e5']);
  });

  it('asks about a made-up position as it is', async () => {
    const madeUp = 'P3k3/8/8/8/8/8/8/4K3 w - - 0 1';
    const { engine, asked } = engineFor({});
    await playToEnd(engine, { fen: madeUp, lineId: 0, moves: [], ply: 0 }, board([{ id: 0, moves: [], source: 'none' }]).hooks);
    expect(asked).toEqual([madeUp]);
  });

  it('stops after the most moves it may play', async () => {
    const { engine } = engineFor({ [START]: 'e2e4', [e4!.fen]: 'e7e5', [e5!.fen]: 'g1f3' });
    const b = board([{ id: 0, moves: [], source: 'none' }]);
    await playToEnd(engine, { fen: START, lineId: 0, moves: [], ply: 0 }, b.hooks, 2);
    expect(b.state.lines[0]!.moves).toHaveLength(2);
  });
});
