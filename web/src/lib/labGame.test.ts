// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { Chess } from 'chess.js';
import {
  analysisFromRow, betterAnswer, branchOf, cacheFromAnalysis, checkOn, fullmoveOf, lineWithMove, loadAnswers, loadBoard, moveNumberOf, newestAnswers, placeMoves, pruneLines, rowOf, sharedMoves, parseGamePgn, safeDecodeFen, saveAnswers, saveBoard, whiteEval, withAnswers,
  BOARDS_MAX,
} from './labGame';
import type { AnalyzedMove } from '../types';

const START = new Chess().fen();

describe('parseGamePgn', () => {
  it('reads bare move text, with no "? vs ?" title', () => {
    const { startFen, history, title } = parseGamePgn('1. e4 e5 2. Nf3');
    expect(startFen).toBe(START);
    expect(history.map((h) => h.uci)).toEqual(['e2e4', 'e7e5', 'g1f3']);
    expect(history[2]!.san).toBe('Nf3');
    expect(title).toBeUndefined();
  });

  it('names the players, filling in a missing one', () => {
    expect(parseGamePgn('[White "Magnus"]\n\n1. e4').title).toBe('Magnus vs Black');
    expect(parseGamePgn('[Event "Club night"]\n\n1. e4').title).toBe('Club night');
  });

  it('starts from a [FEN] tag, with or without [SetUp "1"]', () => {
    const fen = '4k3/8/8/8/8/8/8/4K2R w K - 0 40';
    for (const pgn of [`[FEN "${fen}"]\n\n40. Rh2 Kd7`, `[SetUp "1"]\n[FEN "${fen}"]\n\n40. Rh2 Kd7`]) {
      const { startFen, history } = parseGamePgn(pgn);
      expect(startFen).toBe(fen);
      expect(history.map((h) => h.san)).toEqual(['Rh2', 'Kd7']);
    }
  });

  it('keeps promotions in the UCI', () => {
    const { history } = parseGamePgn('[FEN "8/P6k/8/8/8/8/8/K7 w - - 0 1"]\n\n1. a8=Q');
    expect(history[0]!.uci).toBe('a7a8q');
  });

  it('gives no moves for text that is not a game', () => {
    expect(parseGamePgn('hello there')).toEqual({ startFen: START, history: [] });
  });
});

describe('cacheFromAnalysis', () => {
  const afterE4 = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
  const move = (over: Partial<AnalyzedMove>): AnalyzedMove => ({
    ply: 1, san: 'e4', uci: 'e2e4', fen_before: START, fen_after: afterE4,
    eval_before_cp: 20, eval_after_cp: 30, best_move_uci: 'd2d4', best_move_san: 'd4', best_pv: ['d4', 'd5'],
    centipawn_loss: 0, classification: 'good', ...over,
  });

  it("files the best move under the position it was found in, in that side's point of view", () => {
    const cache = cacheFromAnalysis([
      move({}),
      move({ ply: 2, san: 'e5', uci: 'e7e5', fen_before: afterE4, eval_before_cp: 30, best_move_uci: 'c7c5', best_move_san: 'c5', best_pv: [] }),
    ], 18);

    expect(Object.keys(cache).sort()).toEqual([START, afterE4].sort());
    expect(cache[START]!.lines).toEqual([{ uci: 'd2d4', san: 'd4', pv_san: ['d4', 'd5'], cp: 20, mate: null, multipv: 1 }]);
    // Black to move: White's +0.30 is Black's −0.30; an empty PV is at least the move.
    expect(cache[afterE4]!.lines[0]).toMatchObject({ uci: 'c7c5', pv_san: ['c5'], cp: -30, mate: null });
    expect(cache[afterE4]!.depth).toBe(18);
  });

  it('turns a mate into the side to move\'s mate, without a centipawn score', () => {
    const cache = cacheFromAnalysis([move({ fen_before: afterE4, eval_before_cp: -9990, mate_before: -1 })], 18);
    expect(cache[afterE4]!.lines[0]).toMatchObject({ cp: null, mate: 1 });
  });

  it('skips moves without a best move or a position', () => {
    expect(cacheFromAnalysis([move({ best_move_uci: null }), move({ fen_before: '' })], 18)).toEqual({});
    expect(cacheFromAnalysis(undefined, 18)).toEqual({});
  });
});

describe('eval helpers', () => {
  it("turns the side to move's score into White's", () => {
    expect(whiteEval({ cp: 50, mate: null }, true)).toEqual({ cp: 50, mate: null });
    expect(whiteEval({ cp: 50, mate: null }, false)).toEqual({ cp: -50, mate: null });
    expect(whiteEval({ cp: null, mate: 3 }, false)).toEqual({ cp: -10000, mate: -3 });
    expect(whiteEval({ cp: null, mate: -2 }, true)).toEqual({ cp: -10000, mate: -2 });
  });

  it('reads the fullmove number, defaulting to 1', () => {
    expect(fullmoveOf('8/8/8/8/8/8/8/K6k b - - 3 41')).toBe(41);
    expect(fullmoveOf('8/8/8/8/8/8/8/K6k w - -')).toBe(1);
  });

  it('decodes a FEN from the URL either way', () => {
    expect(safeDecodeFen(encodeURI(START))).toBe(START);
    expect(safeDecodeFen(START)).toBe(START);
    expect(safeDecodeFen('%E0%A4%A')).toBe('%E0%A4%A');
  });

  it('asks a copy, so a made-up position stays as it is', () => {
    // A pawn on the last rank: chess.js throws halfway through its moves and
    // drops the pawn from the board it ran on.
    const madeUp = 'P3k3/8/8/8/8/8/8/4K3 w - - 0 1';
    const board = new Chess(madeUp, { skipValidation: true });
    expect(checkOn(board.fen(), (c) => c.moves().length, -1)).toBe(-1);
    expect(checkOn(board.fen(), (c) => c.isDraw(), false)).toBe(false);
    expect(board.fen()).toBe(madeUp);
  });
});

describe('analysisFromRow', () => {
  it('parses the JSON columns, and gives null for a row that will not parse', () => {
    const row = {
      depth: 18, accuracy_white: 90, accuracy_black: 80, estimated_elo_white: null, estimated_elo_black: null,
      performance_white: null, performance_black: null, opening_eco: 'C20', opening_name: "King's Pawn",
      key_moments_json: '[]', phase_split_json: null, moves_json: '[{"ply":1}]',
    };
    expect(analysisFromRow(row)).toMatchObject({ depth: 18, opening_eco: 'C20', key_moments: [], phase_split: null, moves: [{ ply: 1 }] });
    expect(analysisFromRow({ ...row, moves_json: '{nope' })).toBeNull();
    expect(analysisFromRow(null)).toBeNull();
  });
});

describe('the answers kept per position', () => {
  const answer = (depth: number, lines: number) => ({
    fen: START,
    depth,
    lines: Array.from({ length: lines }, (_, i) => ({ uci: 'e2e4', san: 'e4', pv_san: ['e4'], cp: i, mate: null, multipv: i + 1 })),
  });

  it('never lets a shallower answer, or one with fewer lines, replace a better one', () => {
    const deep = answer(22, 5);
    expect(betterAnswer(deep, answer(12, 5))).toBe(deep);
    expect(betterAnswer(deep, answer(22, 1))).toBe(deep);
    // As good or better in one way: the new one.
    const fresh = answer(22, 5);
    expect(betterAnswer(deep, fresh)).toBe(fresh);
    const moreLines = answer(12, 5);
    expect(betterAnswer(answer(22, 1), moreLines)).toBe(moreLines);
    expect(betterAnswer(undefined, deep)).toBe(deep);
  });

  it('adds answers, keeping the better one and moving it to the end', () => {
    const deep = answer(22, 5);
    const cache = withAnswers({ [START]: deep, b: answer(12, 1) }, { [START]: answer(12, 5), c: answer(12, 1) });
    expect(Object.keys(cache)).toEqual(['b', START, 'c']);
    expect(cache[START]).toBe(deep);
  });

  it('keeps them in the tab, per user, and drops what does not look like an answer', () => {
    sessionStorage.clear();
    saveAnswers(1, { [START]: answer(18, 3) });
    expect(loadAnswers(1)[START]).toEqual(answer(18, 3));
    expect(loadAnswers(2)).toEqual({});

    sessionStorage.setItem('patzer.lab_answers.3', JSON.stringify({ [START]: { depth: 'deep' }, ok: answer(8, 1) }));
    expect(Object.keys(loadAnswers(3))).toEqual(['ok']);
    sessionStorage.setItem('patzer.lab_answers.4', '{not json');
    expect(loadAnswers(4)).toEqual({});
  });

  it('keeps as many of the newest answers as fit in the room they have', () => {
    const cache = { a: answer(12, 5), b: answer(12, 5), c: answer(12, 5) };
    const one = JSON.stringify({ c: cache.c }).length;
    expect(newestAnswers(cache, one).map(([fen]) => fen)).toEqual(['c']);
    expect(newestAnswers(cache, JSON.stringify(cache).length).map(([fen]) => fen)).toEqual(['a', 'b', 'c']);
    expect(newestAnswers(cache, 10)).toEqual([]);

    sessionStorage.clear();
    saveAnswers(1, cache, JSON.stringify({ b: cache.b, c: cache.c }).length);
    expect(Object.keys(loadAnswers(1))).toEqual(['b', 'c']);
  });
});

describe('the board kept for the tab', () => {
  const AFTER_E4 = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
  const AFTER_D4 = 'rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq - 0 1';
  const board = {
    key: 'k', startFen: START,
    lines: [
      { id: 0, moves: [{ fen: AFTER_E4, san: 'e4', uci: 'e2e4' }], source: 'game' as const },
      { id: 3, moves: [{ fen: AFTER_D4, san: 'd4', uci: 'd2d4' }], source: 'manual' as const },
    ],
    lineId: 3, ply: 1, title: 'A game', orientation: 'black' as const, analysis: null,
  };

  it('comes back as it was left, every line, per user', () => {
    sessionStorage.clear();
    saveBoard(1, board);
    expect(loadBoard(1)).toEqual(board);
    expect(loadBoard(2)).toBeNull();
  });

  it('takes nothing that does not look like a board, and keeps the move inside its line', () => {
    sessionStorage.clear();
    sessionStorage.setItem('patzer.lab_board.1', JSON.stringify({ ...board, lines: [{ id: 0, moves: [{ fen: 1 }] }] }));
    expect(loadBoard(1)).toBeNull();
    sessionStorage.setItem('patzer.lab_board.1', JSON.stringify({ ...board, lines: [] }));
    expect(loadBoard(1)).toBeNull();
    sessionStorage.setItem('patzer.lab_board.1', '{not json');
    expect(loadBoard(1)).toBeNull();
    sessionStorage.setItem('patzer.lab_board.1', JSON.stringify({
      ...board, lineId: 42, ply: 9, orientation: 'x', lines: [{ ...board.lines[0], source: 'x' }],
    }));
    expect(loadBoard(1)).toMatchObject({ lineId: 0, ply: 1, orientation: 'white', lines: [{ source: 'none' }] });
  });

  it('leaves the review out when the tab is out of room', () => {
    sessionStorage.clear();
    const setItem = vi.spyOn(sessionStorage, 'setItem').mockImplementationOnce(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    const reviewed = { ...board, analysis: { moves: [] } as never };
    saveBoard(1, reviewed);
    setItem.mockRestore();
    expect(loadBoard(1)).toEqual({ ...board, analysis: null });
  });

  it('keeps a board per history entry, the last ones only, and reads the one board kept before', () => {
    sessionStorage.clear();
    saveBoard(1, { ...board, key: 'a', ply: 0 });
    saveBoard(1, { ...board, key: 'b' });
    expect(loadBoard(1, 'a')).toMatchObject({ key: 'a', ply: 0 });
    expect(loadBoard(1, 'b')).toMatchObject({ key: 'b', ply: 1 });
    expect(loadBoard(1, 'c')).toBeNull();
    // Without a key: the one saved last; saving one again makes it the last.
    expect(loadBoard(1)!.key).toBe('b');
    saveBoard(1, { ...board, key: 'a', ply: 0 });
    expect(loadBoard(1)!.key).toBe('a');

    for (let i = 0; i < BOARDS_MAX + 2; i++) saveBoard(1, { ...board, key: `k${i}` });
    expect(loadBoard(1, 'a')).toBeNull();
    expect(loadBoard(1, 'k2')).not.toBeNull();
    expect(JSON.parse(sessionStorage.getItem('patzer.lab_board.1')!)).toHaveLength(BOARDS_MAX);

    sessionStorage.setItem('patzer.lab_board.1', JSON.stringify(board));
    expect(loadBoard(1, 'k')).toEqual(board);
  });

  it("makes room for the board: the other boards' reviews first, then the oldest answers", () => {
    sessionStorage.clear();
    const reviewed = { ...board, analysis: { moves: [] } as never };
    saveBoard(1, { ...reviewed, key: 'old' });
    saveAnswers(1, { [START]: { fen: START, depth: 12, lines: [] }, [AFTER_E4]: { fen: AFTER_E4, depth: 12, lines: [] } });

    // Room for one more board only without the old board's review.
    const real = sessionStorage.setItem.bind(sessionStorage);
    const setItem = vi.spyOn(sessionStorage, 'setItem').mockImplementation((k: string, v: string) => {
      if (k === 'patzer.lab_board.1' && (JSON.parse(v) as { analysis: unknown }[])[0]!.analysis) throw new DOMException('full', 'QuotaExceededError');
      real(k, v);
    });
    saveBoard(1, { ...reviewed, key: 'new' });
    expect(loadBoard(1, 'new')!.analysis).toEqual({ moves: [] });
    expect(loadBoard(1, 'old')!.analysis).toBeNull();

    // No room for a board at all until the answers make way.
    setItem.mockImplementation((k: string, v: string) => {
      if (k === 'patzer.lab_board.1' && sessionStorage.getItem('patzer.lab_answers.1')?.includes(START)) {
        throw new DOMException('full', 'QuotaExceededError');
      }
      real(k, v);
    });
    saveBoard(1, { ...board, key: 'newer' });
    setItem.mockRestore();
    expect(loadBoard(1, 'newer')).not.toBeNull();
    expect(Object.keys(loadAnswers(1))).toEqual([AFTER_E4]);
  });

  it('leaves out side lines with no move of their own, and keeps the move inside a whole number of moves', () => {
    sessionStorage.clear();
    const twice = { id: 4, moves: board.lines[1]!.moves, source: 'generated' as const };
    sessionStorage.setItem('patzer.lab_board.1', JSON.stringify([{ ...board, lines: [...board.lines, twice], lineId: 4, ply: 0.5 }]));
    const b = loadBoard(1)!;
    expect(b.lines.map((l) => l.id)).toEqual([0, 3]);
    expect(b.lineId).toBe(3);
    expect(b.ply).toBe(1);
  });

  it("keeps which moves the engine played, and nothing else that isn't a move", () => {
    sessionStorage.clear();
    const lines = [{ id: 0, source: 'generated', moves: [{ fen: AFTER_E4, san: 'e4', uci: 'e2e4', engine: true, extra: 1 }] }];
    sessionStorage.setItem('patzer.lab_board.1', JSON.stringify([{ ...board, lines, lineId: 0 }]));
    expect(loadBoard(1)!.lines[0]!.moves).toEqual([{ fen: AFTER_E4, san: 'e4', uci: 'e2e4', engine: true }]);
  });
});

describe('lines of moves', () => {
  // 1. e4 e5 2. Nf3 (the game), 1. e4 c5 (a side line), 1. e4 c5 2. c3 (off that one).
  const play = (...sans: string[]) => {
    const c = new Chess();
    return sans.map((san) => { const m = c.move(san); return { fen: c.fen(), san: m.san, uci: m.from + m.to }; });
  };
  const lines = [
    { id: 0, moves: play('e4', 'e5', 'Nf3'), source: 'game' as const },
    { id: 1, moves: play('e4', 'c5'), source: 'manual' as const },
    { id: 2, moves: play('e4', 'c5', 'c3', 'd5'), source: 'manual' as const },
  ];

  it('knows where each side line leaves the line it came from', () => {
    expect(sharedMoves(lines[0]!.moves, lines[1]!.moves)).toBe(1);
    expect(branchOf(lines, 1)).toEqual({ parent: 0, ply: 1 });
    expect(branchOf(lines, 2)).toEqual({ parent: 1, ply: 2 });
  });

  it('shows each position in the row of the line that has it on its own', () => {
    expect(rowOf(lines, 2, 4)).toBe(2); // 2... d5: the second side line
    expect(rowOf(lines, 2, 2)).toBe(1); // 1... c5: the first side line has it
    expect(rowOf(lines, 2, 1)).toBe(0); // 1. e4: the game
    expect(rowOf(lines, 0, 3)).toBe(0);
  });

  it('finds the line that plays a move after the same moves, the game first', () => {
    const afterE4 = lines[0]!.moves.slice(0, 1);
    expect(lineWithMove(lines, afterE4, 'e7e5')).toBe(0);
    expect(lineWithMove(lines, afterE4, 'c7c5')).toBe(1);
    expect(lineWithMove(lines, afterE4, 'd7d5')).toBe(-1);
    expect(lineWithMove(lines, lines[1]!.moves, 'c2c3')).toBe(2);
  });

  it('puts moves on a line that has them, at the end of the line they go on from, or in a new side line', () => {
    // Along the game: nothing changes.
    const along = placeMoves(lines, play('e4', 'e5'), 'manual', undefined, 9);
    expect(along).toMatchObject({ id: 0, kind: 'existing' });
    expect(along.lines).toBe(lines);
    // 1. e4 c5 2. c3 is the second side line's already, even when asked to go on from the first.
    expect(placeMoves(lines, play('e4', 'c5', 'c3'), 'manual', 1, 9)).toMatchObject({ id: 2, kind: 'existing' });
    // On from the end of your own moves: the line goes on.
    const on = placeMoves(lines, play('e4', 'c5', 'Nf3'), 'manual', 1, 9);
    expect(on).toMatchObject({ id: 1, kind: 'extended' });
    expect(on.lines[1]!.moves.map((m) => m.san)).toEqual(['e4', 'c5', 'Nf3']);
    expect(on.lines).toHaveLength(3);
    // Somewhere else: a side line of its own.
    const off = placeMoves(lines, play('d4'), 'manual', undefined, 9);
    expect(off).toMatchObject({ id: 9, kind: 'created' });
    expect(off.lines.at(-1)).toEqual({ id: 9, moves: play('d4'), source: 'manual' });
  });

  it("never adds to the game's own moves, and fills an empty line with the moves' source", () => {
    const past = placeMoves(lines, play('e4', 'e5', 'Nf3', 'Nc6'), 'manual', 0, 9);
    expect(past).toMatchObject({ id: 9, kind: 'created' });
    expect(past.lines[0]!.moves).toHaveLength(3);
    const empty = [{ id: 0, moves: [], source: 'none' as const }];
    expect(placeMoves(empty, play('e4'), 'generated', 0, 1).lines[0]).toMatchObject({ source: 'generated', moves: play('e4') });
  });

  it('leaves out side lines another line holds entirely, saying which line each went into', () => {
    const twice = { id: 5, moves: play('e4', 'c5'), source: 'generated' as const };
    const short = { id: 6, moves: play('e4', 'c5', 'c3'), source: 'manual' as const };
    const { lines: kept, merged } = pruneLines([...lines, twice, short]);
    expect(kept.map((l) => l.id)).toEqual([0, 1, 2]);
    expect(merged).toEqual(new Map([[5, 1], [6, 2]]));
    // The main line stays, even when a side line goes on past its end.
    const game = { id: 0, moves: play('e4'), source: 'game' as const };
    const longer = { id: 1, moves: play('e4', 'e5'), source: 'manual' as const };
    expect(pruneLines([game, longer]).lines).toHaveLength(2);
    // A side line a later one goes on from has a move of its own: it stays.
    const first = { id: 1, moves: play('d4'), source: 'manual' as const };
    const later = { id: 2, moves: play('d4', 'd5'), source: 'manual' as const };
    expect(pruneLines([game, first, later]).lines).toHaveLength(3);
  });

  it('numbers the moves the way the move list does', () => {
    expect(moveNumberOf(1, false, 1)).toEqual({ num: 1, white: true });
    expect(moveNumberOf(2, false, 1)).toEqual({ num: 1, white: false });
    expect(moveNumberOf(3, false, 1)).toEqual({ num: 2, white: true });
    // A position with Black to move at move 12: ply 1 is 12... , ply 2 is 13.
    expect(moveNumberOf(1, true, 12)).toEqual({ num: 12, white: false });
    expect(moveNumberOf(2, true, 12)).toEqual({ num: 13, white: true });
  });
});
