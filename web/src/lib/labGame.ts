// The Lab's game bookkeeping, kept out of the page so it can be tested on its
// own: reading a PGN into moves, turning Game Review's analysis into the Lab's
// per-position engine answers, and the eval arithmetic between the engine's
// side-to-move view and the board's White view.

import { Chess } from 'chess.js';
import type { AnalysisResult, AnalyzedMove, KeyMomentSummary, PhaseSplit } from '../types';

export interface AnalyzeLine {
  uci: string;
  san: string;
  pv_san: string[];
  /** Centipawns from the side to move's point of view. */
  cp: number | null;
  /** Mate in N, positive when the side to move mates. */
  mate: number | null;
  multipv: number;
}

/** POST /api/analyze/position — `fen` echoes the position asked about. */
export interface AnalyzeResponse {
  fen: string;
  depth: number;
  lines: AnalyzeLine[];
}

export interface HistoryEntry {
  fen: string;       // FEN AFTER this move
  san: string;       // the move played to reach this fen
  uci: string;       // the same move as UCI
  /** Played by the engine ("Analyze to the end"), not by the game or by you. */
  engine?: boolean;
}

const DEFAULT_FEN = new Chess().fen();

/** A FEN from the URL: percent-encoded or not, and never a thrown URIError. */
export function safeDecodeFen(raw: string): string {
  if (!raw) return '';
  try {
    return decodeURIComponent(raw);
  } catch {
    try {
      return decodeURI(raw);
    } catch {
      return raw;
    }
  }
}

// chess.js fills the Seven Tag Roster with '?' when a PGN leaves a tag out.
const named = (value: string | undefined) => (value && value !== '?' ? value : undefined);

/** A PGN (or bare move text) as the position it starts from and its moves.
 *  Text that doesn't parse gives no moves from the normal start. */
export function parseGamePgn(pgn: string): { startFen: string; history: HistoryEntry[]; title?: string } {
  try {
    const chess = new Chess();
    // Permissive: takes bare move text, and a [FEN] tag without [SetUp "1"].
    chess.loadPgn(pgn, { strict: false });
    const moves = chess.history({ verbose: true });
    const startFen = moves[0]?.before ?? chess.fen();
    const history = moves.map((m) => ({ fen: m.after, san: m.san, uci: m.lan }));
    const headers = chess.getHeaders();
    const white = named(headers.White);
    const black = named(headers.Black);
    const title = white || black ? `${white ?? 'White'} vs ${black ?? 'Black'}` : named(headers.Event);
    return { startFen, history, title };
  } catch {
    return { startFen: DEFAULT_FEN, history: [] };
  }
}

/** chess.js's game-state checks throw on some made-up positions (a pawn on
 *  the last rank). The Lab takes those, so it asks through this. */
export function tryOr<T>(check: () => T, fallback: T): T {
  try {
    return check();
  } catch {
    return fallback;
  }
}

/** A game-state check on a position, asked of a copy: on a made-up position
 *  chess.js can throw halfway through its move generation and leave the board
 *  it ran on broken (a pawn on the last rank just goes). */
export function checkOn<T>(fen: string, check: (chess: Chess) => T, fallback: T): T {
  return tryOr(() => check(new Chess(fen, { skipValidation: true })), fallback);
}

/** The fullmove number a FEN is at. */
export function fullmoveOf(fen: string): number {
  return Math.max(1, Number.parseInt(fen.split(' ')[5] ?? '1', 10) || 1);
}

export function whiteToMoveIn(fen: string): boolean {
  return fen.split(' ')[1] !== 'b';
}

/** An engine line's score for the eval bar and graph: White's point of view,
 *  a mate as ±10000 centipawns plus its move count. */
export function whiteEval(line: Pick<AnalyzeLine, 'cp' | 'mate'>, whiteToMove: boolean): { cp: number | null; mate: number | null } {
  const sign = whiteToMove ? 1 : -1;
  if (line.mate != null) return { cp: (line.mate > 0 ? 10000 : -10000) * sign, mate: line.mate * sign };
  return { cp: line.cp != null ? line.cp * sign : null, mate: null };
}

/** Game Review's analysis as the Lab's engine answers, by position. A review
 *  move's best move and its eval_before belong to the position the move was
 *  played in (fen_before), not to the one it led to. The review keeps White's
 *  point of view; engine lines are the side to move's. */
export function cacheFromAnalysis(moves: AnalyzedMove[] | undefined, depth: number): Record<string, AnalyzeResponse> {
  const cache: Record<string, AnalyzeResponse> = {};
  for (const m of moves ?? []) {
    if (!m.fen_before || !m.best_move_san || !m.best_move_uci || m.best_move_uci.length < 4) continue;
    const sign = whiteToMoveIn(m.fen_before) ? 1 : -1;
    const mate = m.mate_before != null ? m.mate_before * sign : null;
    cache[m.fen_before] = {
      fen: m.fen_before,
      depth,
      lines: [{
        uci: m.best_move_uci,
        san: m.best_move_san,
        pv_san: m.best_pv?.length ? m.best_pv : [m.best_move_san],
        cp: mate == null && m.eval_before_cp != null ? m.eval_before_cp * sign : null,
        mate,
        multipv: 1,
      }],
    };
  }
  return cache;
}

/** Which of two answers for one position to keep: the new one, unless the old
 *  one beats it — at least as deep and with at least as many lines, and more
 *  of one of them. A shallower look never wipes out a deeper one. */
export function betterAnswer(prev: AnalyzeResponse | undefined, next: AnalyzeResponse): AnalyzeResponse {
  if (!prev) return next;
  const prevWins = prev.depth >= next.depth && prev.lines.length >= next.lines.length
    && (prev.depth > next.depth || prev.lines.length > next.lines.length);
  return prevWins ? prev : next;
}

/** The cache with these answers added, each kept only where it is the better
 *  one. A key written again moves to the end, so the oldest answers come first. */
export function withAnswers(
  cache: Record<string, AnalyzeResponse>,
  answers: Record<string, AnalyzeResponse>,
): Record<string, AnalyzeResponse> {
  const out = { ...cache };
  for (const [fen, answer] of Object.entries(answers)) {
    const kept = betterAnswer(out[fen], answer);
    delete out[fen];
    out[fen] = kept;
  }
  return out;
}

// The Lab's answers outlive the page for as long as the tab is open: back to
// Game Review and forward again, or a reload, and every position looked at is
// still analysed. Per user, oldest answers dropped first. The cap is in
// characters, not answers: five lines with their continuations make an answer
// several times the size of one line, and the boards (saveBoard) need room in
// the same few megabytes of sessionStorage.
const ANSWERS_KEY = 'patzer.lab_answers';
export const ANSWERS_MAX_CHARS = 1_500_000;
const answersKey = (userId: number | null | undefined) => `${ANSWERS_KEY}.${userId ?? 0}`;

const isAnswer = (v: unknown): v is AnalyzeResponse =>
  !!v && typeof v === 'object'
  && typeof (v as AnalyzeResponse).fen === 'string'
  && typeof (v as AnalyzeResponse).depth === 'number'
  && Array.isArray((v as AnalyzeResponse).lines);

export function loadAnswers(userId: number | null | undefined): Record<string, AnalyzeResponse> {
  try {
    const raw = sessionStorage.getItem(answersKey(userId));
    const stored: unknown = raw ? JSON.parse(raw) : null;
    if (!stored || typeof stored !== 'object') return {};
    const out: Record<string, AnalyzeResponse> = {};
    for (const [fen, answer] of Object.entries(stored)) if (isAnswer(answer)) out[fen] = answer;
    return out;
  } catch {
    return {};
  }
}

/** The newest answers that fit in `maxChars` of JSON, oldest dropped first. */
export function newestAnswers(
  cache: Record<string, AnalyzeResponse>,
  maxChars: number,
): [string, AnalyzeResponse][] {
  const entries = Object.entries(cache);
  // `{"fen":answer,…}`: the braces, and per answer its quoted key, the colon
  // and a comma — one comma fewer than answers.
  let size = 1;
  let from = entries.length;
  while (from > 0) {
    const [fen, answer] = entries[from - 1]!;
    const next = size + JSON.stringify(fen).length + JSON.stringify(answer).length + 2;
    if (next > maxChars) break;
    size = next;
    from--;
  }
  return entries.slice(from);
}

export function saveAnswers(
  userId: number | null | undefined,
  cache: Record<string, AnalyzeResponse>,
  maxChars: number = ANSWERS_MAX_CHARS,
): void {
  let entries = newestAnswers(cache, maxChars);
  // Over the browser's quota all the same: keep the newer half, and again if
  // need be.
  for (;;) {
    try {
      sessionStorage.setItem(answersKey(userId), JSON.stringify(Object.fromEntries(entries)));
      return;
    } catch {
      if (entries.length < 2) {
        try { sessionStorage.removeItem(answersKey(userId)); } catch { /* only a convenience */ }
        return;
      }
      entries = entries.slice(Math.floor(entries.length / 2));
    }
  }
}

/** Make room for a board: the older half of the stored answers goes. False
 *  when there were none left to drop. */
function shrinkStoredAnswers(userId: number | null | undefined): boolean {
  const entries = Object.entries(loadAnswers(userId));
  if (entries.length === 0) return false;
  try {
    if (entries.length < 2) sessionStorage.removeItem(answersKey(userId));
    else sessionStorage.setItem(answersKey(userId), JSON.stringify(Object.fromEntries(entries.slice(Math.floor(entries.length / 2)))));
  } catch {
    try { sessionStorage.removeItem(answersKey(userId)); } catch { /* nothing more to do */ }
  }
  return true;
}

/** Where the moves of a line came from: a game (PGN, Game Review), your own
 *  moves on the board, or the engine's continuation ("Analyze to the end"). */
export type HistorySource = 'none' | 'game' | 'manual' | 'generated';

/** One line of moves, the whole way from the start position. The first line
 *  is the main line — the game, when there is one; the others are side lines
 *  that leave it (or another side line) somewhere. A move that leaves a line
 *  starts a new one, so no line is ever cut short.
 *
 *  Where a side line leaves is worked out from the moves (branchOf), which
 *  holds as long as every side line has a move of its own: no side line is
 *  only moves another line has. placeMoves keeps it so, pruneLines restores it
 *  for lines kept from before. */
export interface LabLine {
  id: number;
  moves: HistoryEntry[];
  source: HistorySource;
}

/** How many moves two lines share from the start. */
export function sharedMoves(a: readonly HistoryEntry[], b: readonly HistoryEntry[]): number {
  let n = 0;
  while (n < a.length && n < b.length && a[n]!.uci === b[n]!.uci) n++;
  return n;
}

/** Where side line `index` leaves the line it came from: of the lines before
 *  it, the one it shares the most moves with (the main line on a tie). */
export function branchOf(lines: readonly LabLine[], index: number): { parent: number; ply: number } {
  let parent = 0;
  let ply = index > 0 ? sharedMoves(lines[index]!.moves, lines[0]!.moves) : 0;
  for (let j = 1; j < index; j++) {
    const n = sharedMoves(lines[index]!.moves, lines[j]!.moves);
    if (n > ply) { parent = j; ply = n; }
  }
  return { parent, ply };
}

/** The line whose row in the move lists shows the position after `ply` moves
 *  of line `index`: that line itself past its branch point, else the line it
 *  came from (and so on, down to the main line). */
export function rowOf(lines: readonly LabLine[], index: number, ply: number): number {
  let i = index;
  while (i > 0) {
    const { parent, ply: from } = branchOf(lines, i);
    if (ply > from) return i;
    i = parent;
  }
  return 0;
}

/** The line that plays `uci` after the first `prefix.length` moves of
 *  `prefix`, the main line first; -1 when none does. */
export function lineWithMove(lines: readonly LabLine[], prefix: readonly HistoryEntry[], uci: string): number {
  return lines.findIndex((l) => l.moves.length > prefix.length
    && l.moves[prefix.length]!.uci === uci
    && sharedMoves(l.moves, prefix) >= prefix.length);
}

/** Does line `a` have every move of `b`, in order from the start? */
const holds = (a: readonly HistoryEntry[], b: readonly HistoryEntry[]) =>
  a.length >= b.length && sharedMoves(a, b) === b.length;

/** Moves for the board, put among the lines: on a line that has them all
 *  already (the main line first) — `existing`; else, when they go on from the
 *  end of line `extend`, at its end — `extended`; else as a new side line —
 *  `created`, with id `nextId`. A game's moves are the game's: a line of
 *  source 'game' is never extended. */
export function placeMoves(
  lines: readonly LabLine[],
  moves: HistoryEntry[],
  source: HistorySource,
  extend: number | undefined,
  nextId: number,
): { lines: LabLine[]; id: number; kind: 'existing' | 'extended' | 'created' } {
  const has = lines.find((l) => holds(l.moves, moves));
  if (has) return { lines: lines as LabLine[], id: has.id, kind: 'existing' };
  const base = extend != null ? lines.find((l) => l.id === extend) : undefined;
  if (base && base.source !== 'game' && holds(moves, base.moves)) {
    return {
      lines: lines.map((l) => (l === base ? { ...l, moves, source: l.source === 'none' ? source : l.source } : l)),
      id: base.id,
      kind: 'extended',
    };
  }
  return { lines: [...lines, { id: nextId, moves, source }], id: nextId, kind: 'created' };
}

/** The lines with every side line that has no move of its own left out — one
 *  an earlier line holds entirely, which would leave nothing to show apart —
 *  and which line each one left out went into. (A side line a later one goes
 *  on from has moves of its own: it stays.) */
export function pruneLines(lines: readonly LabLine[]): { lines: LabLine[]; merged: Map<number, number> } {
  const merged = new Map<number, number>();
  const kept: LabLine[] = [];
  for (const [i, own] of lines.entries()) {
    const into = i > 0 ? kept.find((earlier) => holds(earlier.moves, own.moves)) : undefined;
    if (into) merged.set(own.id, into.id);
    else kept.push(own);
  }
  return { lines: kept, merged };
}

/** "12." before White's move, "12…" before Black's: ply 1 is the first move
 *  after the start position. */
export function moveNumberOf(ply: number, startsBlack: boolean, startMoveNumber: number): { num: number; white: boolean } {
  const base = Math.max(1, startMoveNumber);
  return startsBlack
    ? { num: base + Math.floor(ply / 2), white: ply % 2 === 0 }
    : { num: base + Math.floor((ply - 1) / 2), white: ply % 2 === 1 };
}

/** What is on the Lab's board, kept for the tab like the answers: go back
 *  and forward, reload — the game, every line you and the engine played, the
 *  move you were at and the review are all there. Each history entry has a
 *  board of its own (the last BOARDS_MAX of them), so going back to an earlier
 *  Lab page brings back what it had; a new Lab page that asks for nothing (the
 *  menu, /lab typed in) starts on an empty board. */
export interface LabBoard {
  /** The history entry it belongs to (React Router's location.key). */
  key: string;
  startFen: string;
  /** The main line first. */
  lines: LabLine[];
  /** The line on the board. */
  lineId: number;
  ply: number;
  title: string | null;
  orientation: 'white' | 'black';
  analysis: AnalysisResult | null;
}

const BOARD_KEY = 'patzer.lab_board';
export const BOARDS_MAX = 10;
const SOURCES: readonly HistorySource[] = ['none', 'game', 'manual', 'generated'];
const boardKey = (userId: number | null | undefined) => `${BOARD_KEY}.${userId ?? 0}`;

const isEntry = (v: unknown): v is HistoryEntry =>
  !!v && typeof v === 'object'
  && typeof (v as HistoryEntry).fen === 'string'
  && typeof (v as HistoryEntry).san === 'string'
  && typeof (v as HistoryEntry).uci === 'string';

const isLine = (v: unknown): v is LabLine =>
  !!v && typeof v === 'object'
  && typeof (v as LabLine).id === 'number'
  && Array.isArray((v as LabLine).moves) && (v as LabLine).moves.every(isEntry);

/** The boards kept for the tab, oldest first, as stored: a list, or the one
 *  board earlier versions kept. */
function storedBoards(userId: number | null | undefined): Partial<LabBoard>[] {
  try {
    const raw = sessionStorage.getItem(boardKey(userId));
    const stored: unknown = raw ? JSON.parse(raw) : null;
    const list = Array.isArray(stored) ? stored : stored ? [stored] : [];
    return list.filter((b): b is Partial<LabBoard> => !!b && typeof b === 'object');
  } catch {
    return [];
  }
}

/** A stored board as the Lab can use it, or null when it isn't one. Side lines
 *  with no move of their own go (pruneLines); the board follows its line. */
function boardFrom(b: Partial<LabBoard>): LabBoard | null {
  if (typeof b.startFen !== 'string' || !Array.isArray(b.lines) || b.lines.length === 0 || !b.lines.every(isLine)) return null;
  const { lines, merged } = pruneLines(b.lines.map((l) => ({
    id: l.id,
    moves: l.moves.map((m) => (m.engine === true
      ? { fen: m.fen, san: m.san, uci: m.uci, engine: true }
      : { fen: m.fen, san: m.san, uci: m.uci })),
    source: SOURCES.includes(l.source) ? l.source : 'none',
  })));
  const wanted = typeof b.lineId === 'number' ? merged.get(b.lineId) ?? b.lineId : undefined;
  const line = lines.find((l) => l.id === wanted) ?? lines[0]!;
  return {
    key: typeof b.key === 'string' ? b.key : '',
    startFen: b.startFen,
    lines,
    lineId: line.id,
    ply: typeof b.ply === 'number' && Number.isInteger(b.ply) ? Math.max(0, Math.min(line.moves.length, b.ply)) : line.moves.length,
    title: typeof b.title === 'string' ? b.title : null,
    orientation: b.orientation === 'black' ? 'black' : 'white',
    analysis: b.analysis && Array.isArray(b.analysis.moves) ? b.analysis : null,
  };
}

/** The board kept for history entry `key`; without a key, the one saved last. */
export function loadBoard(userId: number | null | undefined, key?: string): LabBoard | null {
  const boards = storedBoards(userId);
  const b = key == null ? boards[boards.length - 1] : boards.find((s) => s.key === key);
  return b ? boardFrom(b) : null;
}

/** Keep the board for its history entry, as the newest. Short of room, the
 *  reviews of the other boards go first (Game Review has them), then this
 *  one's, then the other boards, and then the oldest answers. */
export function saveBoard(userId: number | null | undefined, board: LabBoard): void {
  const others = storedBoards(userId).filter((b) => b.key !== board.key).slice(-(BOARDS_MAX - 1));
  const bare = (b: Partial<LabBoard>) => ({ ...b, analysis: null });
  const tries = [
    [...others, board],
    [...others.map(bare), board],
    [...others.map(bare), bare(board)],
    [bare(board)],
  ].map((list) => JSON.stringify(list));
  let last = '';
  for (const json of tries) {
    if (json === last) continue;
    last = json;
    try {
      sessionStorage.setItem(boardKey(userId), json);
      return;
    } catch { /* try with less */ }
  }
  // Still no room: the answers make way for the board, half at a time.
  while (shrinkStoredAnswers(userId)) {
    try {
      sessionStorage.setItem(boardKey(userId), last);
      return;
    } catch { /* drop more */ }
  }
}

/** The analyses row GET /api/games/:id sends (JSON columns still strings). */
export interface AnalysisRow {
  depth: number;
  accuracy_white: number;
  accuracy_black: number;
  estimated_elo_white: number | null;
  estimated_elo_black: number | null;
  performance_white: number | null;
  performance_black: number | null;
  opening_eco: string | null;
  opening_name: string | null;
  key_moments_json: string | null;
  phase_split_json: string | null;
  moves_json: string;
}

/** The row as an AnalysisResult; null when there is none or it doesn't parse. */
export function analysisFromRow(row: AnalysisRow | null | undefined): AnalysisResult | null {
  if (!row?.moves_json) return null;
  try {
    return {
      depth: row.depth,
      accuracy_white: row.accuracy_white,
      accuracy_black: row.accuracy_black,
      estimated_elo_white: row.estimated_elo_white,
      estimated_elo_black: row.estimated_elo_black,
      performance_white: row.performance_white ?? null,
      performance_black: row.performance_black ?? null,
      opening_eco: row.opening_eco,
      opening_name: row.opening_name,
      key_moments: row.key_moments_json ? (JSON.parse(row.key_moments_json) as KeyMomentSummary[]) : [],
      phase_split: row.phase_split_json ? (JSON.parse(row.phase_split_json) as PhaseSplit) : null,
      moves: JSON.parse(row.moves_json) as AnalyzedMove[],
    };
  } catch {
    return null;
  }
}

// Engine-analysis prefs (depth & lines) persist between visits, like the theme
// and the games view. One small JSON blob, clamped to the slider ranges.
export const ENGINE_PREFS_KEY = 'patzer.lab_engine';
export const DEPTH_MIN = 8;
export const DEPTH_MAX = 22;
export const LINES_MIN = 1;
export const LINES_MAX = 5;

export interface EnginePrefs {
  depth: number;
  lines: number;
}

function clampInt(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value)));
}

export function loadEnginePrefs(): EnginePrefs {
  try {
    const raw = localStorage.getItem(ENGINE_PREFS_KEY);
    if (raw) {
      const stored = JSON.parse(raw) as { depth?: unknown; lines?: unknown };
      const depth = Number(stored.depth);
      const lines = Number(stored.lines);
      if (Number.isFinite(depth) && Number.isFinite(lines)) {
        return { depth: clampInt(depth, DEPTH_MIN, DEPTH_MAX), lines: clampInt(lines, LINES_MIN, LINES_MAX) };
      }
    }
  } catch { /* only a convenience */ }
  return { depth: 12, lines: 5 };
}

export function saveEnginePrefs(prefs: EnginePrefs): void {
  try {
    localStorage.setItem(ENGINE_PREFS_KEY, JSON.stringify(prefs));
  } catch { /* only a convenience */ }
}
