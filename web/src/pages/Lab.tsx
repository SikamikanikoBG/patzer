// Lab — a position sandbox with on-demand Stockfish analysis. Drop a FEN, a
// PGN or a picture of a board, shuffle pieces, click Analyze, browse top-N
// candidate lines — or let the engine work through a whole game. Designed for
// the "what does the engine think about this?" moment after a game.

import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import { Chess } from 'chess.js';
import type { Key } from 'chessground/types';
import {
  Microscope, RotateCcw, FlipVertical2, Wand2, Loader2, Swords, Sparkles, Square,
  ListOrdered, GitBranch, X, CornerDownRight,
} from 'lucide-react';
import BoardFromImage from '../components/BoardFromImage';
import ChessBoard from '../components/ChessBoard';
import EvalBar from '../components/EvalBar';
import AnalysisLayout, { StepControls } from '../components/AnalysisLayout';
import { PHONE_QUERY, REVIEW_THREE_COLUMN_QUERY, useMediaQuery } from '../lib/useMediaQuery';
import MoveList from '../components/MoveList';
import EvalGraph from '../components/EvalGraph';
import ClassificationBadge from '../components/ClassificationBadge';
import ThreatPanel from '../components/ThreatPanel';
import ExplorerPanel from '../components/ExplorerPanel';
import { api } from '../api';
import { useAuth } from '../state/auth';
import { useGameplay } from '../lib/gameplay';
import { useBoardFit } from '../lib/useBoardFit';
import { withBusyRetry } from '../lib/busyRetry';
import { cn } from '../lib/utils';
import { parseFromPosition, playFromPosition, playFromUrl } from '../lib/fromPosition';
import {
  analysisFromRow, cacheFromAnalysis, fullmoveOf, loadEnginePrefs, parseGamePgn, safeDecodeFen,
  loadAnswers, saveAnswers, saveEnginePrefs, checkOn, whiteEval, whiteToMoveIn, withAnswers, betterAnswer,
  DEPTH_MAX, DEPTH_MIN, LINES_MAX, LINES_MIN,
  loadBoard, saveBoard, placeMoves,
  branchOf, rowOf, moveNumberOf,
  type AnalysisRow, type AnalyzeLine, type AnalyzeResponse, type HistoryEntry, type HistorySource, type LabBoard, type LabLine,
} from '../lib/labGame';
import { analyzePositions, playToEnd, type RunEngine } from '../lib/labRun';
import type { AnalysisResult, AnalyzedMove } from '../types';

/** What Game Review's "Analyze" hands over (MoveExplanation). */
interface LocationState {
  pgn?: string;
  gameId?: number;
  ply?: number;
  userColor?: 'white' | 'black' | null;
  gameTitle?: string;
  analysis?: AnalysisResult | null;
}

interface GameResponse {
  game: { id: number; pgn: string; white: string; black: string; user_color: 'white' | 'black' | null };
  analysis?: AnalysisRow | null;
}

/** A run under way: "Analyze to the end" at a move, or "Analyze whole game"
 *  so many positions of how many along. */
type RunProgress = { kind: 'toEnd'; move: number } | { kind: 'game'; done: number; total: number };
type RunOutcome = { kind: 'done' } | { kind: 'error'; invalidFen: boolean };

/** The endpoint is single-flight per user: a run waits out a busy engine (the
 *  threat panel, another tab) for up to BUSY_RETRIES × BUSY_DELAY_MS. */
const BUSY_RETRIES = 60;
const BUSY_DELAY_MS = 500;
/** The board and the answers go to sessionStorage this long after the last
 *  change — a run or a held arrow key changes them many times a second — and
 *  at once when the page goes. */
const SAVE_DELAY_MS = 400;

const START_FEN = new Chess().fen();

/** React Router's key for the first page a tab loads — the same on every
 *  load, so not a key of that entry's own (the Lab gives it one). */
const FIRST_LOAD_KEY = 'default';

/** The Lab on screen, if there is one. An engine answer that lands after its
 *  own page has gone — you left the Lab and came back — goes to the page on
 *  screen, which would otherwise write over it with what it had loaded. */
let liveLab: { userId: number | null; keep: (answers: Record<string, AnalyzeResponse>) => void } | null = null;

/** The board a stored one describes, or null when it can't be set up. */
function restoredFrom(b: LabBoard, fallbackAnalysis: AnalysisResult | null) {
  try {
    const line = b.lines.find((l) => l.id === b.lineId) ?? b.lines[0]!;
    const ply = Math.max(0, Math.min(line.moves.length, b.ply));
    const fen = ply === 0 ? b.startFen : line.moves[ply - 1]!.fen;
    return {
      chess: new Chess(fen, { skipValidation: true }),
      startFen: b.startFen, lines: b.lines, lineId: line.id, ply, fenInput: fen,
      title: b.title, orientation: b.orientation, analysis: b.analysis ?? fallbackAnalysis, restored: true,
    };
  } catch {
    return null;
  }
}

/** Where the page opens. The board this very history entry had (back and
 *  forward, a reload) comes first; then what the link asks for — a game handed
 *  over from Game Review, a game id (fetched later), a FEN in the hash (#fen)
 *  or the query (?fen=); with none of those, an empty board: the Lab on its
 *  own (the menu, /lab typed in) starts afresh. */
function initialPosition(opts: {
  state: LocationState | null | undefined;
  hash: string;
  queryFen: string | null;
  locationKey: string;
  userId: number | null;
}) {
  const { state, hash, queryFen, locationKey, userId } = opts;
  const single = (moves: HistoryEntry[], source: HistorySource): LabLine[] => [{ id: 0, moves, source }];
  if (locationKey !== FIRST_LOAD_KEY) {
    const own = loadBoard(userId, locationKey);
    const restored = own && restoredFrom(own, state?.analysis ?? null);
    if (restored) return restored;
  }
  if (state?.pgn) {
    const { startFen, history, title } = parseGamePgn(state.pgn);
    const ply = state.ply != null && Number.isInteger(state.ply) ? Math.max(0, Math.min(history.length, state.ply)) : history.length;
    const fen = ply === 0 ? startFen : history[ply - 1]!.fen;
    return {
      chess: new Chess(fen, { skipValidation: true }),
      startFen, lines: single(history, history.length > 0 ? 'game' : 'none'), lineId: 0, ply, fenInput: fen,
      title: state.gameTitle ?? title ?? null,
      orientation: (state.userColor === 'black' ? 'black' : 'white') as 'white' | 'black',
      analysis: state.analysis ?? null, restored: false,
    };
  }
  const raw = safeDecodeFen(hash.slice(1) || queryFen || '');
  let chess = new Chess();
  if (raw) {
    // Made-up positions are welcome (anarchy-chess style), so no validation;
    // text that isn't a position at all leaves the normal start.
    try { chess = new Chess(raw, { skipValidation: true }); } catch { /* keep the start */ }
  }
  return {
    chess, startFen: chess.fen(), lines: single([], 'none'), lineId: 0, ply: 0, fenInput: raw,
    title: null, orientation: 'white' as 'white' | 'black', analysis: null as AnalysisResult | null, restored: false,
  };
}

export default function Lab() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const gameplay = useGameplay();
  const location = useLocation();
  const navigate = useNavigate();
  const state = location.state as LocationState | null | undefined;
  const searchParams = useMemo(() => new URLSearchParams(location.search), [location.search]);
  // Only a plain id: it goes into an API path. Only a whole move number.
  const rawGameId = searchParams.get('game');
  const gameIdParam = rawGameId && /^\d+$/.test(rawGameId) ? rawGameId : null;
  const rawPly = searchParams.get('ply');
  const plyParam = rawPly && /^\d+$/.test(rawPly) ? rawPly : null;
  const queryFen = searchParams.get('fen');

  const [initial] = useState(() => initialPosition({
    state, hash: location.hash, queryFen, locationKey: location.key, userId,
  }));

  // Authoritative game state lives in a ref to avoid stale closures.
  const chessRef = useRef<Chess>(initial.chess);
  // Where the move list starts: the FEN you set, or the normal start.
  const startFenRef = useRef(initial.startFen);

  // Counter forces re-renders / ChessBoard re-sync since chess.js mutates.
  const [tick, setTick] = useState(0);
  // Every line of moves on this board: the main line (the game) first, then
  // the side lines that leave it. The board is on one of them; the steppers,
  // the keys and the runs go along that one.
  const [moveLines, setMoveLines] = useState<LabLine[]>(initial.lines);
  // The same lines, up to date at once: a run reads and adds lines between
  // renders.
  const linesRef = useRef<LabLine[]>(initial.lines);
  const [lineId, setLineId] = useState(initial.lineId);
  const nextLineIdRef = useRef(Math.max(...initial.lines.map((l) => l.id)) + 1);
  const lineIndex = Math.max(0, moveLines.findIndex((l) => l.id === lineId));
  const line = moveLines[lineIndex]!;
  const history = line.moves;
  const historySource = line.source;
  const mainLine = moveLines[0]!;
  const [historyIndex, setHistoryIndex] = useState(initial.ply); // 0 = start; N = after Nth move

  function commitLines(next: LabLine[]) {
    linesRef.current = next;
    setMoveLines(next);
  }
  const lineById = (id: number) => linesRef.current.find((l) => l.id === id);
  /** Moves for the board, put among the lines (placeMoves): along a line that
   *  has them, at the end of line `extend`, or as a new side line. */
  function place(moves: HistoryEntry[], source: HistorySource, extend?: number) {
    const placed = placeMoves(linesRef.current, moves, source, extend, nextLineIdRef.current);
    if (placed.kind === 'created') nextLineIdRef.current++;
    if (placed.kind !== 'existing') commitLines(placed.lines);
    return placed;
  }

  const [orientation, setOrientation] = useState<'white' | 'black'>(initial.orientation);
  const [gameTitle, setGameTitle] = useState<string | null>(initial.title);
  // Game Review's analysis of the game. It stays when you try moves of your
  // own: it still holds for every move of the game before them.
  const [analysis, setAnalysis] = useState<AnalysisResult | null>(initial.analysis);
  // The engine's answer for every position looked at so far, by FEN — this
  // visit's, earlier ones' in this tab (loadAnswers) and the review's. Stepping
  // through the moves shows each one again without asking the engine.
  const [analysisCache, setAnalysisCache] = useState<Record<string, AnalyzeResponse>>(
    () => withAnswers(cacheFromAnalysis(initial.analysis?.moves, initial.analysis?.depth || 16), loadAnswers(userId)),
  );
  const [fenInput, setFenInput] = useState(initial.fenInput);
  // Set once you type in the field: a run going along no longer writes over
  // what you typed. Anything you do on the board puts its FEN there again.
  const fenEditedRef = useRef(false);
  function showFen(text: string) {
    fenEditedRef.current = false;
    setFenInput(text);
  }
  const [fenError, setFenError] = useState<string | null>(null);

  const [depth, setDepth] = useState(() => loadEnginePrefs().depth);
  const [lines, setLines] = useState(() => loadEnginePrefs().lines);
  // Remember the engine-analysis prefs between visits.
  useEffect(() => { saveEnginePrefs({ depth, lines }); }, [depth, lines]);

  const [runProgress, setRunProgress] = useState<RunProgress | null>(null);
  const [runOutcome, setRunOutcome] = useState<RunOutcome | null>(null);
  // Every start, stop, new position and unmount bumps it; a run whose id is no
  // longer current stops at its next step and touches nothing.
  const runIdRef = useRef(0);
  // While "Analyze to the end" plays on: does the board go along with it?
  const followRef = useRef(false);
  // The line "Analyze to the end" is adding to, while it runs: going to its
  // last move follows it again.
  const runLineRef = useRef<number | null>(null);
  const isAnalyzingGame = runProgress != null;

  const fen = chessRef.current.fen();
  const turn = chessRef.current.turn() === 'w' ? 'white' : 'black';
  // The position on the board, for callbacks that outlive the render.
  const fenRef = useRef(fen);
  fenRef.current = fen;
  const mountedRef = useRef(false);

  // "Play from here": you play the side at the bottom of the board (the Play
  // page lets you switch).
  const playFrom = useMemo(() => {
    const positions = [{ fen: startFenRef.current }, ...history.slice(0, historyIndex)];
    const from = playFromPosition(positions, historyIndex + 1);
    return from && parseFromPosition(from.fen, from.moves.join(',')) ? from : undefined;
  }, [history, historyIndex, tick]);

  // The position goes in with the request, not from the render that made the
  // mutation: a game loaded a moment ago is not on screen yet. The engine may
  // be busy (the threat panel, a run in another tab) — wait for it, for as
  // long as the board is on that position and the page is open.
  const analyze = useMutation({
    mutationFn: (v: { fen: string; depth: number; lines: number }) =>
      withBusyRetry(() => api.post<AnalyzeResponse>('/api/analyze/position', v),
        () => !mountedRef.current || fenRef.current !== v.fen,
        { retries: BUSY_RETRIES, delayMs: BUSY_DELAY_MS }),
    // Kept here, not when the answer is on screen: step to another move
    // while the engine is still thinking and its answer still lands, ready
    // for when you step back. (The mutation's own callback runs even after
    // the page has moved on and reset it.)
    onSuccess: (answer) => keepAnswer(answer.fen, answer),
  });
  const result = analyze.data;
  function analyzeAt(atFen: string) {
    analyze.mutate({ fen: atFen, depth, lines });
  }

  function bump() { setTick((k) => k + 1); }

  function stopAnalyzeGame() {
    runIdRef.current++;
    runLineRef.current = null;
    followRef.current = false;
    setRunProgress(null);
  }

  useEffect(() => {
    mountedRef.current = true;
    const me = { userId, keep: (answers: Record<string, AnalyzeResponse>) => setAnalysisCache((prev) => withAnswers(prev, answers)) };
    liveLab = me;
    return () => {
      mountedRef.current = false;
      if (liveLab === me) liveLab = null;
      runIdRef.current++;
    };
  }, [userId]);

  /** An answer from the engine, kept for every later look at the position —
   *  also when it lands after you have left the Lab. */
  function keepAnswer(atFen: string, answer: AnalyzeResponse) {
    const answers = { [atFen]: answer };
    if (mountedRef.current) setAnalysisCache((prev) => withAnswers(prev, answers));
    else if (liveLab && liveLab.userId === userId) liveLab.keep(answers);
    else saveAnswers(userId, withAnswers(loadAnswers(userId), answers));
  }

  // Keep the board and the answers for the tab (loadBoard, loadAnswers):
  // back, forward and a reload forget nothing. The board is kept under its
  // history entry's key; the board comes first when the tab is short of room.
  const boardKeyRef = useRef(location.key);
  const pendingSaveRef = useRef({ board: false, answers: false });
  const saveTimerRef = useRef<number | undefined>(undefined);
  const flushSaveRef = useRef<() => void>(() => {});
  flushSaveRef.current = () => {
    window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = undefined;
    const pending = pendingSaveRef.current;
    pendingSaveRef.current = { board: false, answers: false };
    if (pending.board && boardKeyRef.current !== FIRST_LOAD_KEY) {
      saveBoard(userId, {
        key: boardKeyRef.current,
        startFen: startFenRef.current,
        lines: moveLines,
        lineId: line.id,
        ply: historyIndex,
        title: gameTitle,
        orientation,
        analysis,
      });
    }
    if (pending.answers) saveAnswers(userId, analysisCache);
  };
  function scheduleSave(what: 'board' | 'answers') {
    pendingSaveRef.current[what] = true;
    window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => flushSaveRef.current(), SAVE_DELAY_MS);
  }
  useEffect(() => { scheduleSave('answers'); }, [analysisCache]);
  useEffect(() => { scheduleSave('board'); }, [moveLines, line.id, historyIndex, gameTitle, orientation, analysis, tick]);
  useEffect(() => {
    const flush = () => flushSaveRef.current();
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, []);

  /** Put a board on: its lines, the move it is at, its review. Drops whatever
   *  was there, a run included. Returns the FEN now on the board; throws,
   *  touching nothing, when it can't be set up. */
  function setBoard(b: {
    startFen: string;
    lines: LabLine[];
    lineId: number;
    ply: number;
    title: string | null;
    analysis: AnalysisResult | null;
    orientation?: 'white' | 'black';
  }): string {
    const target = b.lines.find((l) => l.id === b.lineId) ?? b.lines[0]!;
    const ply = Number.isInteger(b.ply) ? Math.max(0, Math.min(target.moves.length, b.ply)) : target.moves.length;
    const atFen = ply === 0 ? b.startFen : target.moves[ply - 1]!.fen;
    const chess = new Chess(atFen, { skipValidation: true });
    stopAnalyzeGame();
    chessRef.current = chess;
    startFenRef.current = b.startFen;
    nextLineIdRef.current = Math.max(nextLineIdRef.current, ...b.lines.map((l) => l.id + 1));
    commitLines(b.lines);
    setLineId(target.id);
    setHistoryIndex(ply);
    showFen(atFen);
    setGameTitle(b.title);
    setAnalysis(b.analysis);
    if (b.orientation) setOrientation(b.orientation);
    setFenError(null);
    setRunOutcome(null);
    analyze.reset();
    bump();
    return atFen;
  }

  /** Put a position or a game on the board, as the only line. */
  function showGame(next: {
    startFen: string;
    history: HistoryEntry[];
    ply: number;
    source: HistorySource;
    title: string | null;
    analysis?: AnalysisResult | null;
  }): string {
    const id = nextLineIdRef.current;
    const atFen = setBoard({
      startFen: next.startFen,
      lines: [{ id, moves: next.history, source: next.source }],
      lineId: id,
      ply: next.ply,
      title: next.title,
      analysis: next.analysis ?? null,
    });
    nextLineIdRef.current = id + 1;
    return atFen;
  }

  // The first page of a tab has no history key of its own, and so no board to
  // come back to on a reload: give it one (the same page, a key of its own).
  useEffect(() => {
    if (location.key !== FIRST_LOAD_KEY) return;
    navigate({ pathname: location.pathname, search: location.search, hash: location.hash }, { replace: true, state: location.state });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.key]);

  // The history entry whose own board came back: its link asks for nothing —
  // but the game's review, when the tab had no room to keep it.
  const needsReview = (b: { analysis: AnalysisResult | null; lines: LabLine[] }) => !b.analysis && b.lines[0]?.source === 'game';
  const ownBoardRef = useRef<{ key: string; needsReview: boolean } | null>(
    initial.restored ? { key: location.key, needsReview: needsReview(initial) } : null,
  );
  const ownBoard = () => (ownBoardRef.current?.key === location.key ? ownBoardRef.current : null);
  // Another history entry while the Lab stays open (back, forward, a link):
  // the board it had, when the tab still has it. Else what its link asks for
  // (below); a link that asks for nothing (the menu, /lab) gets an empty
  // board, as the Lab opened on its own does.
  useEffect(() => {
    const key = location.key;
    if (key === boardKeyRef.current) return;
    // The first page of the tab taking a key of its own (above): still the
    // same page, with the same board.
    const sameEntry = boardKeyRef.current === FIRST_LOAD_KEY;
    // What the entry you are leaving had, under its own key.
    flushSaveRef.current();
    boardKeyRef.current = key;
    const own = key !== FIRST_LOAD_KEY ? loadBoard(userId, key) : null;
    if (own) {
      try {
        const restored = { ...own, analysis: own.analysis ?? state?.analysis ?? null };
        setBoard(restored);
        ownBoardRef.current = { key, needsReview: needsReview(restored) };
        return;
      } catch { /* a board that can't be set up: the link's, then */ }
    }
    const asksForNothing = !state?.pgn && !gameIdParam && !safeDecodeFen(location.hash.slice(1) || queryFen || '');
    if (!sameEntry && asksForNothing) {
      showGame({ startFen: START_FEN, history: [], ply: 0, source: 'none', title: null });
      showFen('');
      setOrientation('white');
    }
    scheduleSave('board');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.key]);

  // A game handed over without its review: look at the position straight away
  // (unless the engine has seen it already).
  const autoAnalyzedRef = useRef(false);
  useEffect(() => {
    if (autoAnalyzedRef.current || initial.restored || !state?.pgn || state.analysis || analysisCache[fen]) return;
    autoAnalyzedRef.current = true;
    analyzeAt(fen);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A link to a game (?game=&ply=) without the game in hand: fetch it — but
  // not over the board this entry had when you come back to it. Then only the
  // game's review is wanted, when the tab had no room to keep it.
  useEffect(() => {
    if (state?.pgn || !gameIdParam) return;
    const own = ownBoard();
    if (own && !own.needsReview) return;
    const restored = !!own;
    let cancelled = false;
    api.get<GameResponse>(`/api/games/${gameIdParam}`)
      .then((data) => {
        if (cancelled || !data?.game?.pgn) return;
        const full = analysisFromRow(data.analysis);
        if (full) setAnalysisCache((prev) => withAnswers(cacheFromAnalysis(full.moves, full.depth || 16), prev));
        if (restored) {
          if (full) {
            setAnalysis(full);
            ownBoardRef.current = { key: own!.key, needsReview: false };
          }
          return;
        }
        const { startFen, history: entries } = parseGamePgn(data.game.pgn);
        const atFen = showGame({
          startFen,
          history: entries,
          ply: plyParam != null ? Number(plyParam) : entries.length,
          source: 'game',
          title: `${data.game.white} vs ${data.game.black}`,
          analysis: full,
        });
        if (data.game.user_color) setOrientation(data.game.user_color);
        if (!full) analyzeAt(atFen);
      })
      .catch(() => { /* not this user's game, or gone: the board stays as it is */ });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gameIdParam, plyParam, state?.pgn]);

  // A link to another position (#fen or ?fen=) while the Lab is open.
  const positionKey = `${location.hash}|${queryFen ?? ''}`;
  const shownKeyRef = useRef(positionKey);
  useEffect(() => {
    if (positionKey === shownKeyRef.current) return;
    shownKeyRef.current = positionKey;
    if (ownBoard() || state?.pgn || gameIdParam) return;
    const raw = safeDecodeFen(location.hash.slice(1) || queryFen || '');
    if (!raw) return;
    let next: Chess;
    try { next = new Chess(raw, { skipValidation: true }); } catch { return; }
    showGame({ startFen: next.fen(), history: [], ply: 0, source: 'none', title: null });
    showFen(raw);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [positionKey]);

  function onMove(uci: string) {
    const from = uci.slice(0, 2);
    const to = uci.slice(2, 4);
    const promotion = uci.length === 5 ? uci[4] : undefined;
    try {
      // On a copy: a move chess.js chokes on in a made-up position must not
      // leave the board broken.
      const next = new Chess(chessRef.current.fen(), { skipValidation: true });
      const move = next.move({ from, to, promotion } as never);
      if (!move) return;
      chessRef.current = next;
      const moveUci = move.from + move.to + (move.promotion ?? '');
      const entry: HistoryEntry = { fen: next.fen(), san: move.san, uci: moveUci };
      const nextPly = historyIndex + 1;
      if (historyIndex < history.length && history[historyIndex]?.uci === moveUci) {
        // The line's own next move: along it — with the run again at its end.
        followRef.current = line.id === runLineRef.current && nextPly === history.length;
        setHistoryIndex(nextPly);
      } else {
        // At the end of your own (or the engine's) moves they go on; a move a
        // line already has here goes along that line; anything else — in the
        // middle of a line, or after the game's last move — starts a side
        // line, and the line you left stays as it was.
        const atEnd = historyIndex === history.length;
        const placed = place([...history.slice(0, historyIndex), entry], 'manual', atEnd ? line.id : undefined);
        if (placed.kind === 'existing') {
          followRef.current = placed.id === runLineRef.current && nextPly === (lineById(placed.id)?.moves.length ?? 0);
        } else {
          // A move of your own: a run would only write over it.
          stopAnalyzeGame();
          setRunOutcome(null);
        }
        setLineId(placed.id);
        setHistoryIndex(nextPly);
      }
      showFen(chessRef.current.fen());
      analyze.reset();
      bump();
    } catch {
      // illegal — chessground will reject via legalDests; ignore
      bump();
    }
  }

  function resetBoard() {
    showGame({ startFen: START_FEN, history: [], ply: 0, source: 'none', title: null });
  }

  function flip() {
    setOrientation((o) => (o === 'white' ? 'black' : 'white'));
  }

  /** A FEN typed in or read from a picture. Throws when chess.js won't take it. */
  function loadFen(text: string) {
    const test = new Chess(text);
    showGame({ startFen: test.fen(), history: [], ply: 0, source: 'none', title: null });
  }

  // The board turns the way it stands in the picture, so the two are easy to
  // compare. The FEN goes into its field too: that is where to correct it.
  function setFromImage(imageFen: string, bottom: 'white' | 'black', possible: boolean) {
    showFen(imageFen);
    setFenError(null);
    if (!possible) return;
    setOrientation(bottom);
    try {
      loadFen(imageFen);
    } catch {
      setFenError(t('lab.invalidFen', { defaultValue: 'Invalid FEN' }));
    }
  }

  // The field takes a FEN first, then a PGN or bare move text.
  function setFromFen() {
    const text = fenInput.trim();
    if (!text) return;
    try {
      loadFen(text);
      return;
    } catch { /* not a FEN: maybe a PGN */ }
    const { startFen, history: entries, title } = parseGamePgn(text);
    if (entries.length > 0) {
      showGame({ startFen, history: entries, ply: entries.length, source: 'game', title: title ?? null });
      return;
    }
    // A PGN with a [FEN] tag and no moves is that position.
    if (startFen !== START_FEN) {
      try {
        loadFen(startFen);
        return;
      } catch { /* fall through to the error */ }
    }
    setFenError(t('lab.invalidFenOrPgn', { defaultValue: 'Invalid FEN or PGN' }));
  }

  /** Go to the position after `index` moves of a line: the one on the board
   *  unless another is named. */
  function gotoPly(index: number, toLineId: number = line.id) {
    const target = lineById(toLineId) ?? line;
    const moves = target.moves;
    const clamped = Math.max(0, Math.min(moves.length, index));
    const targetFen = clamped === 0 ? startFenRef.current : moves[clamped - 1]!.fen;
    chessRef.current = new Chess(targetFen, { skipValidation: true });
    // Stepping back while "Analyze to the end" plays on leaves the board where
    // you put it; going to the last move picks the engine's moves up again.
    followRef.current = target.id === runLineRef.current && clamped === moves.length;
    setLineId(target.id);
    setHistoryIndex(clamped);
    showFen(targetFen);
    analyze.reset();
    bump();
  }

  function playLineMove(uci: string) {
    onMove(uci);
  }

  // "Analyze to the end" plays the engine's best moves on from the position on
  // the board — the board goes along — from a lone position, the tip of a line
  // of your own, or where the engine played the next move (again, say at a new
  // depth). Anywhere else — the game, your own moves before their end —
  // "Analyze whole game" looks at every position of the line.
  const continuesToEnd = history.length === 0
    || (historySource !== 'game' && (historyIndex === history.length || !!history[historyIndex]?.engine));

  async function startAnalyzeGame() {
    if (isAnalyzingGame) return;
    const runId = ++runIdRef.current;
    const alive = () => runIdRef.current === runId;
    analyze.reset();
    setRunOutcome(null);

    // A synchronous snapshot, so the run never reads stale React state, and
    // never takes a shallower answer for the deeper search asked for.
    const known: Record<string, AnalyzeResponse> = { ...analysisCache };
    if (result?.fen) known[result.fen] = betterAnswer(known[result.fen], result);
    let failure: unknown = null;
    // Every position gets all the lines the slider asks for, and is kept: any
    // move you step to later shows the same full analysis, without the engine.
    const engine: RunEngine = {
      alive,
      depth,
      lines,
      known,
      ask: async (atFen) => {
        try {
          return await withBusyRetry(
            () => api.post<AnalyzeResponse>('/api/analyze/position', { fen: atFen, depth, lines }),
            () => !alive(),
            { retries: BUSY_RETRIES, delayMs: BUSY_DELAY_MS },
          );
        } catch (err) {
          if (alive()) failure = err;
          return null;
        }
      },
      keep: keepAnswer,
    };

    try {
      if (continuesToEnd) {
        // The board goes along, until you step away.
        followRef.current = true;
        setRunProgress({ kind: 'toEnd', move: fullmoveOf(fen) });
        await playToEnd(engine, { fen, lineId: line.id, moves: history, ply: historyIndex }, {
          place: (moves, extend) => {
            const placed = place(moves, 'generated', extend);
            return { id: placed.id, moves: lineById(placed.id)?.moves ?? moves };
          },
          show: (atFen, atPly, atLine) => {
            if (!alive() || !followRef.current) return;
            chessRef.current = new Chess(atFen, { skipValidation: true });
            setLineId(atLine);
            setHistoryIndex(atPly);
            if (!fenEditedRef.current) setFenInput(atFen);
            bump();
          },
          onLine: (id) => { if (alive()) runLineRef.current = id; },
          progress: (move) => { if (alive()) setRunProgress({ kind: 'toEnd', move }); },
        });
      } else {
        const positions = [startFenRef.current, ...history.map((h) => h.fen)];
        setRunProgress({ kind: 'game', done: 0, total: positions.length });
        await analyzePositions(engine, positions, historyIndex, (done, total) => {
          if (alive()) setRunProgress({ kind: 'game', done, total });
        });
      }
    } finally {
      if (alive()) {
        runLineRef.current = null;
        followRef.current = false;
        setRunProgress(null);
        setRunOutcome(failure
          ? { kind: 'error', invalidFen: (failure as { message?: string })?.message === 'invalid_fen' }
          : { kind: 'done' });
      }
    }
  }

  // Keyboard navigation through moves. The handler is the latest render's, so
  // it always steps along the lines as they are now.
  const keyRef = useRef<(e: KeyboardEvent) => void>(() => {});
  keyRef.current = (e: KeyboardEvent) => {
    // Alt/Cmd + arrow is the browser's back and forward.
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const target = e.target as HTMLElement | null;
    const tag = target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) return;
    if (history.length === 0) return;

    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      gotoPly(historyIndex - 1);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      gotoPly(historyIndex + 1);
    } else if (e.key === 'Home') {
      // Home/End still scroll the column too, as in Game Review.
      gotoPly(0);
    } else if (e.key === 'End') {
      gotoPly(history.length);
    }
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keyRef.current(e);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // A new Analyze in the middle of the engine's continuation may find another
  // best move: the arrow shows it, and the continuation stays as it was played
  // — "Analyze to the end" from here plays it again with what the engine says now.
  const currentAnalysis = (result && result.fen === fen) ? result : (analysisCache[fen] ?? null);
  // Asked of a copy: on a made-up position the checks can break the board.
  const isCheckmate = checkOn(fen, (c) => c.isCheckmate(), false);
  const isDraw = checkOn(fen, (c) => c.isDraw(), false);
  const topCandidate = currentAnalysis?.lines?.[0] ?? null;

  // Active move & board indicators matching /review
  const currentHistoryEntry = historyIndex > 0 ? history[historyIndex - 1] : null;
  const lastMove: [Key, Key] | undefined = currentHistoryEntry
    ? [currentHistoryEntry.uci.slice(0, 2) as Key, currentHistoryEntry.uci.slice(2, 4) as Key]
    : undefined;
  // The review's verdict on each move, by ply, for as long as the moves are
  // the game's: after a move of your own the positions are not the review's.
  const reviewByPly = useMemo(() => reviewAlong(analysis, history), [analysis, history]);
  const mainReview = useMemo(() => reviewAlong(analysis, mainLine.moves), [analysis, mainLine.moves]);
  const reviewCoversMain = !!analysis && mainLine.moves.length > 0 && mainReview.length - 1 === mainLine.moves.length;
  const currentAnalyzedMove = historyIndex > 0 ? reviewByPly[historyIndex] : undefined;
  const currentDestSquare = currentHistoryEntry ? currentHistoryEntry.uci.slice(2, 4) : undefined;

  const { evalCp, evalMate } = useMemo(() => {
    if (isCheckmate) {
      return {
        evalCp: turn === 'white' ? -10000 : 10000,
        evalMate: turn === 'white' ? -1 : 1,
      };
    }
    if (isDraw) {
      return { evalCp: 0, evalMate: null };
    }
    // The engine's answer for this very position: one just asked for, or the
    // review's (cacheFromAnalysis), so a deeper search is never hidden.
    if (topCandidate) {
      const e = whiteEval(topCandidate, turn === 'white');
      return { evalCp: e.cp, evalMate: e.mate };
    }
    // A run has just played into this position and is still looking at it:
    // the score of the move that led here stands in, so the bar doesn't
    // drop to 0.0 between moves.
    if (isAnalyzingGame && currentHistoryEntry) {
      const prevFen = historyIndex === 1 ? startFenRef.current : history[historyIndex - 2]?.fen;
      const prevTop = prevFen ? analysisCache[prevFen]?.lines?.[0] : undefined;
      if (prevFen && prevTop && prevTop.uci === currentHistoryEntry.uci) {
        const e = whiteEval(prevTop, whiteToMoveIn(prevFen));
        return { evalCp: e.cp, evalMate: e.mate };
      }
    }
    // The review also knows the position after the game's last move.
    if (historyIndex > 0 && currentAnalyzedMove) {
      return {
        evalCp: currentAnalyzedMove.eval_after_cp,
        evalMate: currentAnalyzedMove.mate_after ?? null,
      };
    }
    const first = analysis?.moves?.[0];
    if (historyIndex === 0 && first?.eval_before_cp != null) {
      return { evalCp: first.eval_before_cp, evalMate: first.mate_before ?? null };
    }
    return { evalCp: null, evalMate: null };
  }, [isCheckmate, isDraw, historyIndex, currentAnalyzedMove, analysis, topCandidate, turn, isAnalyzingGame, currentHistoryEntry, history, analysisCache]);

  // A run will get to this position: say so rather than "Click Analyze".
  const runWillAnswer = isAnalyzingGame && !isCheckmate && !isDraw && !currentAnalysis?.lines.length;

  const arrows = useMemo(() => {
    if (!currentAnalysis || currentAnalysis.lines.length === 0) return [];
    const best = currentAnalysis.lines[0];
    if (!best || !best.uci || best.uci.length < 4) return [];
    return [{ orig: best.uci.slice(0, 2), dest: best.uci.slice(2, 4), brush: 'paleBlue' as const }];
  }, [currentAnalysis]);

  // MoveList items
  // The main line's list, with the review's verdicts on the game's moves.
  const mainMovesForList = useMemo(() => mainLine.moves.map((h, i) => ({
    ply: i + 1,
    san: h.san,
    classification: mainReview[i + 1]?.classification,
  })), [mainLine.moves, mainReview]);

  const startsBlack = !whiteToMoveIn(startFenRef.current);
  const startMoveNumber = fullmoveOf(startFenRef.current);

  // Where each side line leaves the line it came from. In that line's row it
  // is marked on the move it replaces — or, past that line's end, on its last.
  const branches = useMemo(() => {
    const info: { parent: number; from: number; at: number }[] = [{ parent: -1, from: 0, at: 0 }];
    const marks = new Map<number, Map<number, number>>();
    for (let i = 1; i < moveLines.length; i++) {
      const { parent, ply: from } = branchOf(moveLines, i);
      const at = moveLines[parent]!.moves.length > from ? from + 1 : from;
      info[i] = { parent, from, at };
      if (at > 0) {
        const m = marks.get(parent) ?? new Map<number, number>();
        m.set(at, (m.get(at) ?? 0) + 1);
        marks.set(parent, m);
      }
    }
    return { info, marks };
  }, [moveLines]);

  // The side lines, each under the line it leaves.
  const sideLines = useMemo(() => {
    const children = new Map<number, number[]>();
    for (let i = 1; i < moveLines.length; i++) {
      const { parent } = branches.info[i]!;
      children.set(parent, [...(children.get(parent) ?? []), i]);
    }
    const out: { index: number; id: number; parent: number; from: number; depth: number; moves: HistoryEntry[] }[] = [];
    const walk = (parent: number, depth: number) => {
      for (const i of children.get(parent) ?? []) {
        const l = moveLines[i]!;
        const { from } = branches.info[i]!;
        if (l.moves.length > from) out.push({ index: i, id: l.id, parent, from, depth, moves: l.moves });
        walk(i, depth + 1);
      }
    };
    walk(0, 0);
    return out;
  }, [moveLines, branches]);
  // The row that shows the position on the board: the main line's, or a side line's.
  const shownRow = rowOf(moveLines, lineIndex, historyIndex);
  // On a side line, the move each line above it was left at: outlined there.
  const departed = useMemo(() => {
    const out = new Map<number, number>();
    for (let i = shownRow; i > 0; i = branches.info[i]!.parent) out.set(branches.info[i]!.parent, branches.info[i]!.at);
    return out;
  }, [shownRow, branches]);
  /** "12." or "12…" and the move. */
  const moveText = (ply: number, san: string) => {
    const { num, white } = moveNumberOf(ply, startsBlack, startMoveNumber);
    return `${num}${white ? '.' : '…'} ${san}`;
  };

  /** Drop a side line. The board, if it was on it, goes back to the line it
   *  came from (lines that leave this one stay, under another). */
  function removeLine(id: number) {
    const all = linesRef.current;
    const idx = all.findIndex((l) => l.id === id);
    if (idx <= 0) return;
    // Only the run playing on this very line stops (runLineRef is cleared
    // when a run ends).
    if (runLineRef.current === id) stopAnalyzeGame();
    if (line.id === id) {
      const { parent, ply } = branchOf(all, idx);
      gotoPly(Math.min(historyIndex, ply), all[parent]!.id);
    }
    commitLines(all.filter((l) => l.id !== id));
  }

  // Eval graph data: the review's for the game's moves, then what the engine
  // has said about each position so far.
  const evalsForGraph = useMemo(() => {
    let hasAny = false;
    const points = history.map((h, i) => {
      const line = analysisCache[h.fen]?.lines?.[0];
      let cp = reviewByPly[i + 1]?.eval_after_cp ?? (line ? whiteEval(line, whiteToMoveIn(h.fen)).cp : null);
      if (cp == null && i === history.length - 1) {
        // The last position may be over: no engine line, but a result.
        try {
          const end = new Chess(h.fen, { skipValidation: true });
          if (end.isCheckmate()) cp = end.turn() === 'w' ? -10000 : 10000;
          else if (end.isDraw()) cp = 0;
        } catch { /* a made-up position */ }
      }
      if (cp != null) hasAny = true;
      return { ply: i + 1, cp };
    });
    return hasAny ? points : [];
  }, [reviewByPly, history, analysisCache]);

  const markersForGraph = useMemo(() => {
    return reviewByPly
      .filter((m): m is AnalyzedMove => !!m && ['blunder', 'mistake', 'inaccuracy', 'miss', 'brilliant', 'great'].includes(m.classification))
      .map((m) => ({ ply: m.ply, classification: m.classification }));
  }, [reviewByPly]);

  // On a phone the board is full width, capped so it fits the window
  // (--board-max); on a computer it is Game Review's layout (AnalysisLayout).
  const fitRef = useBoardFit();
  const isPhone = useMediaQuery(PHONE_QUERY);
  const isWide = useMediaQuery(REVIEW_THREE_COLUMN_QUERY);
  const evalBarOn = gameplay.eval_bar;
  const boardTheme = `board-theme-${user?.profile.board_theme ?? 'green'}`;

  const currentMoveIsWhite = startsBlack ? historyIndex % 2 === 0 : historyIndex % 2 === 1;

  const runError = runOutcome?.kind === 'error'
    ? (runOutcome.invalidFen
      ? t('lab.invalidFen', { defaultValue: 'Invalid FEN' })
      : t('lab.analyzeError', { defaultValue: 'Analysis failed. Is Stockfish configured?' }))
    : null;

  const evalBar = evalBarOn && <EvalBar cp={evalCp} mate={evalMate} orientation={orientation} />;
  const board = (
    <>
      <ChessBoard
        fen={fen}
        orientation={orientation}
        turnColor={turn}
        movable
        onMove={onMove}
        lastMove={lastMove}
        arrows={arrows as never}
        resetKey={tick}
      />
      {currentAnalyzedMove && currentDestSquare && (
        <ClassificationBadge
          classification={currentAnalyzedMove.classification}
          square={currentDestSquare}
          orientation={orientation}
        />
      )}
    </>
  );

  const header = (
    <div className="card p-3 sm:p-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Microscope className="h-5 w-5 text-board-dark" />
          <h1 className="text-base font-bold text-chesscom-900 dark:text-chesscom-100">
            {t('lab.title', { defaultValue: 'Lab' })}
          </h1>
        </div>
        <div className="rounded-full bg-chesscom-100 px-2 py-0.5 text-xs font-medium text-chesscom-700 dark:bg-chesscom-800 dark:text-chesscom-300">
          {turn === 'white'
            ? t('lab.whiteToMove', { defaultValue: 'White to move' })
            : t('lab.blackToMove', { defaultValue: 'Black to move' })}
        </div>
      </div>
      <p className="mt-1 text-xs text-chesscom-500 truncate" title={gameTitle ?? t('lab.subtitle', { defaultValue: 'A sandbox board with Stockfish on tap.' })}>
        {gameTitle ? gameTitle : t('lab.subtitle', { defaultValue: 'A sandbox board with Stockfish on tap.' })}
      </p>
    </div>
  );

  // The move on the board and the score, as under Game Review's moves.
  const moveBar = (
    <div className="mt-2 flex items-center justify-between rounded-lg bg-white px-3 py-2 text-sm shadow-soft dark:bg-chesscom-800">
      <div className="min-w-0 truncate text-chesscom-500">
        {currentHistoryEntry ? (
          <>
            <span className="font-medium text-chesscom-900 dark:text-chesscom-100">
              {currentMoveIsWhite ? t('review.sideShort.white', { defaultValue: 'W' }) : t('review.sideShort.black', { defaultValue: 'B' })}: {currentHistoryEntry.san}
            </span>
            {currentAnalyzedMove?.best_move_san && currentAnalyzedMove.best_move_san !== currentHistoryEntry.san && (
              <span className="ml-2 text-xs text-chesscom-400">
                {t('review.best', { san: currentAnalyzedMove.best_move_san, defaultValue: `Best: ${currentAnalyzedMove.best_move_san}` })}
              </span>
            )}
          </>
        ) : (
          <span className="italic">{t('review.startingPosition', { defaultValue: 'Starting position' })}</span>
        )}
      </div>
      <div className="font-mono text-base font-semibold tabular-nums">
        {formatEval(evalCp, evalMate)}
      </div>
    </div>
  );

  const stepControls = history.length > 0 && (
    <StepControls ply={historyIndex} total={history.length} onGo={(p) => gotoPly(p)} />
  );

  // The main line — the game — always in its list; the side lines on their own
  // below it. `fill` stretches the card to the height of the left column.
  const movesCard = (fill: boolean) => (
    <div className={cn('card overflow-hidden', fill && 'my-2 flex min-h-0 flex-1 flex-col')}>
      <div className="flex items-center gap-1.5 border-b border-chesscom-100 bg-chesscom-50/40 px-3 py-2 text-sm font-semibold dark:border-chesscom-700 dark:bg-chesscom-900/40">
        <ListOrdered className="h-4 w-4 text-chesscom-400" />
        {t('review.moves', { defaultValue: 'Moves' })}
      </div>
      <div className={cn('p-3', fill && 'flex min-h-0 flex-1 flex-col')}>
        {mainLine.moves.length > 0 ? (
          <div className={cn(fill && 'min-h-0 flex-1')}>
            <MoveList
              moves={mainMovesForList}
              current={shownRow === 0 ? historyIndex : -1}
              onSelect={(p) => gotoPly(p, mainLine.id)}
              phaseSplit={reviewCoversMain ? analysis?.phase_split : null}
              branches={branches.marks.get(0)}
              departed={departed.get(0)}
              maxHeight={fill ? '100%' : 320}
              startsBlack={startsBlack}
              startMoveNumber={startMoveNumber}
            />
          </div>
        ) : (
          <p className="py-3 text-center text-xs text-chesscom-500">
            {t('lab.noMoves', { defaultValue: 'No moves yet: play one on the board, or let the engine play on.' })}
          </p>
        )}
      </div>
    </div>
  );

  const variationsCard = (fill: boolean) => sideLines.length > 0 && (
    <div className={cn('card p-3', fill && 'mb-2 max-h-[40%] shrink-0 overflow-y-auto')} data-testid="lab-variations">
      <div className="mb-2 flex items-center gap-1.5 text-sm font-semibold">
        <GitBranch className="h-4 w-4 text-chesscom-400" />
        {t('lab.variations', { defaultValue: 'Variations' })}
        <span className="font-mono text-xs font-normal text-chesscom-400">{sideLines.length}</span>
      </div>
      <ul className="space-y-1">
        {sideLines.map((v) => (
          <li
            key={v.id}
            className={cn(
              'flex items-start gap-1 rounded-lg py-1 pl-2 pr-1',
              shownRow === v.index ? 'bg-chesscom-100 dark:bg-chesscom-700/60' : 'bg-chesscom-50/60 dark:bg-chesscom-900/40',
            )}
            style={{ marginLeft: `${v.depth * 0.75}rem` }}
          >
            <div className="min-w-0 flex-1">
              <BranchCaption
                parentMoves={moveLines[v.parent]!.moves}
                from={v.from}
                moveText={moveText}
                onGo={(ply) => gotoPly(ply, moveLines[v.parent]!.id)}
              />
              <div className="font-mono text-xs leading-6" dir="ltr">
                {v.moves.slice(v.from).map((m, j) => {
                  const ply = v.from + j + 1;
                  const { num, white } = moveNumberOf(ply, startsBlack, startMoveNumber);
                  const label = white ? `${num}.` : j === 0 ? `${num}…` : null;
                  const here = shownRow === v.index && historyIndex === ply;
                  const leaves = branches.marks.get(v.index)?.get(ply) ?? 0;
                  return (
                    <Fragment key={ply}>
                      {label && <span className="ml-1 text-chesscom-400 first:ml-0">{label}</span>}
                      <button
                        onClick={() => gotoPly(ply, v.id)}
                        aria-current={here ? 'true' : undefined}
                        // The mark after it is a picture: this says it in words.
                        title={leaves > 0 ? t('lab.variationsHere', { count: leaves, defaultValue: 'Side lines from here: {{count}}' }) : undefined}
                        className={cn(
                          'rounded px-1 text-chesscom-800 hover:bg-gold-500/20 dark:text-chesscom-100',
                          here && 'bg-gold-500/30 font-semibold',
                          !here && departed.get(v.index) === ply && 'outline-dashed outline-1 -outline-offset-1 outline-gold-500',
                        )}
                      >
                        {m.san}
                      </button>
                      {leaves > 0 && (
                        <GitBranch
                          aria-hidden="true"
                          data-testid="branch-mark"
                          className="mx-0.5 inline h-3 w-3 align-[-1px] text-gold-600 dark:text-gold-300"
                        />
                      )}
                    </Fragment>
                  );
                })}
              </div>
            </div>
            <button
              onClick={() => removeLine(v.id)}
              className="btn-ghost shrink-0 p-1 text-chesscom-400 hover:text-mistake"
              title={t('lab.removeVariation', { defaultValue: 'Remove variation' })}
              aria-label={t('lab.removeVariation', { defaultValue: 'Remove variation' })}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );

  const evalGraphCard = evalsForGraph.length > 0 && (
    <div className="card p-2">
      <EvalGraph
        evals={evalsForGraph}
        current={historyIndex}
        onClick={(p) => gotoPly(p)}
        markers={markersForGraph}
        height={80}
      />
    </div>
  );

  const engineCard = (
    <div className="card space-y-3 p-4">
      {/* The title, then the buttons: on one line when they fit, the
          buttons under the title when they don't — never a word apart. */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="whitespace-nowrap text-xs font-semibold uppercase tracking-wider text-chesscom-500">
          {t('lab.engine', { defaultValue: 'Engine analysis' })}
        </h2>
        <div className="ml-auto flex items-center gap-2 whitespace-nowrap">
          {isAnalyzingGame ? (
            <button onClick={stopAnalyzeGame} className="btn-secondary text-xs text-mistake">
              <Square className="h-3.5 w-3.5" />
              <span>{t('lab.stopAnalysis', { defaultValue: 'Stop' })}</span>
            </button>
          ) : (
            <button
              onClick={startAnalyzeGame}
              disabled={analyze.isPending}
              className="btn-secondary text-xs disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>
                {continuesToEnd
                  ? t('lab.analyzeToEnd', { defaultValue: 'Analyze to the end' })
                  : t('lab.analyzeGame', { defaultValue: 'Analyze whole game' })}
              </span>
            </button>
          )}
          <button
            onClick={() => analyzeAt(fen)}
            disabled={analyze.isPending || isAnalyzingGame}
            className="btn-primary text-sm"
          >
            {analyze.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Wand2 className="h-4 w-4" />}
            {analyze.isPending
              ? t('lab.analyzing', { defaultValue: 'Analyzing…' })
              : t('lab.analyze', { defaultValue: 'Analyze' })}
          </button>
        </div>
      </div>

      {isAnalyzingGame && (
        <div className="flex items-center gap-1.5 text-xs text-chesscom-700 dark:text-chesscom-200">
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
          <span>{t('lab.analyzingGame', { defaultValue: 'Analyzing game…' })}</span>
          {runProgress && (
            <span className="font-mono tabular-nums" data-testid="run-progress">
              {runProgress.kind === 'game'
                ? `(${Math.floor((runProgress.done * 100) / Math.max(1, runProgress.total))}%)`
                : `(${t('lab.moveNum', { num: runProgress.move, defaultValue: 'move {{num}}' })})`}
            </span>
          )}
        </div>
      )}

      {runOutcome && (
        <div role="status" className={cn('text-xs', runError ? 'text-mistake' : 'text-chesscom-500')}>
          {runError ?? t('lab.gameAnalysisDone', { defaultValue: 'Game analysis complete' })}
        </div>
      )}

      <div className="space-y-3">
        <Slider
          label={t('lab.depth', { defaultValue: 'Depth' })}
          value={depth}
          min={DEPTH_MIN}
          max={DEPTH_MAX}
          onChange={setDepth}
        />
        <Slider
          label={t('lab.lines', { defaultValue: 'Lines' })}
          value={lines}
          min={LINES_MIN}
          max={LINES_MAX}
          onChange={setLines}
        />
      </div>

      {/* What the engine has said stays while it thinks again. */}
      {(analyze.isPending || runWillAnswer) && (
        <div className="flex items-center gap-2 py-2 text-sm text-chesscom-500">
          <Loader2 className="h-4 w-4 animate-spin" />
          {t('lab.crunching', { defaultValue: 'Crunching positions…' })}
        </div>
      )}
      {currentAnalysis && currentAnalysis.lines.length > 0 ? (
        <div className="divide-y divide-chesscom-100 rounded-lg border border-chesscom-200 dark:divide-chesscom-700 dark:border-chesscom-700">
          {currentAnalysis.lines.map((line, i) => (
            <LineRow key={i} line={line} rank={i + 1} onPlay={playLineMove} />
          ))}
          <div className="px-3 py-1.5 text-right text-[11px] text-chesscom-400">
            {t('lab.depthLabel', { defaultValue: 'depth' })} {currentAnalysis.depth}
          </div>
        </div>
      ) : analyze.isPending || runWillAnswer ? null : analyze.isError ? (
        <div className="py-2 text-sm text-mistake">
          {(analyze.error as { message?: string } | null)?.message === 'invalid_fen'
            ? t('lab.invalidFen', { defaultValue: 'Invalid FEN' })
            : t('lab.analyzeError', { defaultValue: 'Analysis failed. Is Stockfish configured?' })}
        </div>
      ) : (
        <div className="py-2 text-center text-xs text-chesscom-500">
          {t('lab.idlePrompt', { defaultValue: 'Click Analyze to see what Stockfish thinks.' })}
        </div>
      )}
    </div>
  );

  const toolsCard = (
    <div className="card space-y-3 p-3 sm:p-4">
      <div className="flex items-center gap-2">
        <input
          value={fenInput}
          onChange={(e) => {
            fenEditedRef.current = true;
            setFenInput(e.target.value);
          }}
          placeholder={t('lab.fenPlaceholder', { defaultValue: 'Paste a FEN or PGN…' })}
          className="input flex-1 font-mono text-xs"
          spellCheck={false}
        />
        <button onClick={setFromFen} className="btn-secondary text-xs">
          {t('lab.setFen', { defaultValue: 'Set' })}
        </button>
      </div>
      <BoardFromImage onPosition={setFromImage} />
      {fenError && <div className="text-xs text-mistake">{fenError}</div>}
      <div className="flex flex-wrap items-center gap-2">
        <button onClick={resetBoard} className="btn-ghost text-xs">
          <RotateCcw className="h-3.5 w-3.5" />
          {t('lab.reset', { defaultValue: 'Reset' })}
        </button>
        <button onClick={flip} className="btn-ghost text-xs">
          <FlipVertical2 className="h-3.5 w-3.5" />
          {t('lab.flip', { defaultValue: 'Flip board' })}
        </button>
        <div className="ml-auto max-w-[180px] truncate font-mono text-[10px] tabular-nums text-chesscom-400" title={fen}>
          {fen}
        </div>
      </div>
      {playFrom ? (
        <Link to={playFromUrl(playFrom, orientation)} className="btn-secondary w-full text-xs">
          <Swords className="h-3.5 w-3.5" /> {t('lab.playFromHere', { defaultValue: 'Play from here against Patzer' })}
        </Link>
      ) : turn === 'black' ? (
        <div className="flex items-center text-xs text-chesscom-500">{t('lab.playFromHint')}</div>
      ) : null}
    </div>
  );

  const sidePanels = (
    <>
      {/* A run keeps the engine busy all the time: the threat waits for it. */}
      <ThreatPanel
        fen={fen}
        currentCpWhite={evalCp ?? 0}
        paused={isAnalyzingGame}
      />

      <ExplorerPanel fen={fen} />
    </>
  );

  if (isPhone) {
    return (
      <div ref={fitRef} className="flex flex-col gap-4">
        <section className="flex min-w-0 justify-center">
          <div className={cn('flex w-full items-stretch gap-2', evalBarOn ? 'max-w-[calc(var(--board-max)_+_26px)]' : 'max-w-[var(--board-max)]')}>
            {evalBar}
            <div className={cn('relative aspect-square min-w-0 flex-1', boardTheme)}>{board}</div>
          </div>
        </section>
        <div className="space-y-3">
          {header}
          {moveBar}
          {stepControls}
          {movesCard(false)}
          {variationsCard(false)}
          {engineCard}
          {evalGraphCard}
          {toolsCard}
          {sidePanels}
        </div>
      </div>
    );
  }

  return (
    <AnalysisLayout
      wide={isWide}
      left={(
        <>
          {header}
          {movesCard(true)}
          {variationsCard(true)}
          {moveBar}
          {stepControls && <div className="mt-3">{stepControls}</div>}
        </>
      )}
      evalBar={evalBar}
      boardClassName={boardTheme}
      board={board}
      rail={(
        <>
          {!isWide && (
            <>
              {header}
              <div>{moveBar}</div>
              {movesCard(false)}
              {variationsCard(false)}
            </>
          )}
          {engineCard}
          {evalGraphCard}
          {toolsCard}
          {sidePanels}
        </>
      )}
      railActions={!isWide && stepControls}
    />
  );
}

/** Where a side line comes from: after which move of the line it leaves, and
 *  instead of which — each a button to that move. */
function BranchCaption({ parentMoves, from, moveText, onGo }: {
  parentMoves: readonly HistoryEntry[];
  from: number;
  moveText: (ply: number, san: string) => string;
  onGo: (ply: number) => void;
}) {
  const { t } = useTranslation();
  const after = from > 0 ? parentMoves[from - 1] : undefined;
  const instead = parentMoves[from];
  const link = 'rounded px-0.5 font-mono font-semibold text-chesscom-700 hover:bg-gold-500/20 dark:text-chesscom-200';
  return (
    <div className="flex flex-wrap items-center gap-x-1 text-[11px] leading-5 text-chesscom-500" data-testid="branch-caption">
      <CornerDownRight className="h-3 w-3 shrink-0" aria-hidden="true" />
      {after ? (
        <>
          <span>{t('lab.after', { defaultValue: 'after' })}</span>
          <button onClick={() => onGo(from)} className={link} dir="ltr">{moveText(from, after.san)}</button>
        </>
      ) : (
        <span>{t('lab.fromStart', { defaultValue: 'from the start position' })}</span>
      )}
      {instead && (
        <>
          <span aria-hidden="true">·</span>
          <span>{t('lab.insteadOf', { defaultValue: 'instead of' })}</span>
          <button onClick={() => onGo(from + 1)} className={link} dir="ltr">{moveText(from + 1, instead.san)}</button>
        </>
      )}
    </div>
  );
}

/** The review's verdict on each move of a line, by ply, for as long as its
 *  moves are the game's: after a move of your own the positions are not the review's. */
function reviewAlong(analysis: AnalysisResult | null, moves: readonly HistoryEntry[]): (AnalyzedMove | undefined)[] {
  const out: (AnalyzedMove | undefined)[] = [];
  const reviewed = analysis?.moves ?? [];
  for (let i = 0; i < moves.length; i++) {
    const m = reviewed[i];
    if (!m || m.ply !== i + 1 || m.uci !== moves[i]!.uci) break;
    out[i + 1] = m;
  }
  return out;
}

function LineRow({ line, rank, onPlay }: { line: AnalyzeLine; rank: number; onPlay: (uci: string) => void }) {
  const evalLabel = formatEval(line.cp, line.mate);
  const evalTone =
    line.mate != null
      ? line.mate > 0
        ? 'text-board-dark'
        : 'text-mistake'
      : (line.cp ?? 0) >= 30
      ? 'text-board-dark'
      : (line.cp ?? 0) <= -30
      ? 'text-mistake'
      : 'text-chesscom-700 dark:text-chesscom-200';

  const tail = line.pv_san.slice(1);

  return (
    <div className="flex items-start gap-2 px-3 py-2 text-xs">
      <span className="mt-0.5 font-mono text-[11px] tabular-nums text-chesscom-400">{rank}.</span>
      <span className={`mt-0.5 w-12 shrink-0 font-mono text-xs tabular-nums ${evalTone}`}>
        {evalLabel}
      </span>
      <div className="min-w-0 flex-1">
        <button
          onClick={() => onPlay(line.uci)}
          className="rounded bg-chesscom-100 px-1.5 py-0.5 font-mono text-xs font-semibold text-chesscom-900 hover:bg-gold-500/20 dark:bg-chesscom-700 dark:text-chesscom-100"
          title={line.uci}
        >
          {line.san}
        </button>
        {tail.length > 0 && (
          <span className="ml-2 font-mono text-xs tabular-nums text-chesscom-500">
            {tail.join(' ')}
          </span>
        )}
      </div>
    </div>
  );
}

function Slider({ label, value, min, max, onChange }: {
  label: string; value: number; min: number; max: number; onChange: (v: number) => void;
}) {
  return (
    <div>
      <div className="mb-1 flex items-baseline justify-between text-xs">
        <span className="text-chesscom-500">{label}</span>
        <span className="font-mono tabular-nums text-chesscom-700 dark:text-chesscom-200">{value}</span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full accent-board-dark"
      />
    </div>
  );
}

function formatEval(cp: number | null, mate: number | null): string {
  if (mate != null) return `#${mate}`;
  if (cp == null) return '—';
  const pawns = cp / 100;
  const sign = pawns > 0 ? '+' : '';
  return `${sign}${pawns.toFixed(2)}`;
}
