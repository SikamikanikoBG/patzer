import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useDragControls, useReducedMotion } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { useParams, Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, Sparkles, Settings as SettingsIcon, Copy, Download, Check, ListOrdered, FileText, X, Star, Share2, FlipVertical2, Trash2, NotebookPen, Search, Loader2, MoreHorizontal, Play, SkipBack } from 'lucide-react';
import { Chess } from 'chess.js';
import ChessBoard from '../components/ChessBoard';
import { useGameplay } from '../lib/gameplay';
import { timesFromPgn } from '../lib/moveTimes';
import { resultText } from '../lib/gameResult';
import EvalBar from '../components/EvalBar';
import EvalGraph from '../components/EvalGraph';
import MoveList from '../components/MoveList';
import CoachPanel from '../components/CoachPanel';
import GameReportCard, { type MovePick } from '../components/GameReportCard';
import MoveExplanation from '../components/MoveExplanation';
import GameReportPanel, { type GameReviewProse } from '../components/GameReportPanel';
import KeyMomentsList from '../components/KeyMomentsList';
import ReviewTeacher, { MomentNav } from '../components/ReviewTeacher';
import { useDemo } from '../lib/useDemo';
import { tryStart, useTryMoves } from '../lib/useTryMoves';
import type { CoachMood } from '../components/CoachCharacter';
import { PHONE_QUERY, REVIEW_THREE_COLUMN_QUERY, useMediaQuery } from '../lib/useMediaQuery';
import { cn } from '../lib/utils';
import { useImmersive } from '../state/immersive';
import { adjacentMoment, fastForwardDelay, gameHeadline, moveLabel, winnerOf } from '../lib/gameStory';
import OpeningBanner from '../components/OpeningBanner';
import ClassificationBadge from '../components/ClassificationBadge';
import CapturedPieces from '../components/CapturedPieces';
import ThreatPanel from '../components/ThreatPanel';
import ExplorerPanel from '../components/ExplorerPanel';
import { soundForMove, inferMoveFlagsFromSan } from '../lib/sounds';
import { api } from '../api';
import { withBusyRetry } from '../lib/busyRetry';
import { useAuth } from '../state/auth';
import { parseFromPosition, playFromPosition, playFromUrl } from '../lib/fromPosition';
import type { AnalysisResult, AnalyzedMove, KeyMomentSummary, PhaseSplit } from '../types';

interface GameDetail {
  game: { id: number; source?: string; pgn: string; white: string; black: string; result: string; user_color: 'white' | 'black' | null; eco?: string | null; opening_name?: string | null; bookmarked?: number | null; notes?: string | null; start_fen?: string | null };
  live_hints?: Record<number, { uci: string; san: string }>;
  analysis: {
    depth: number; accuracy_white: number; accuracy_black: number;
    estimated_elo_white: number | null; estimated_elo_black: number | null;
    performance_white: number | null; performance_black: number | null;
    opening_eco: string | null; opening_name: string | null;
    key_moments_json: string | null;
    phase_split_json: string | null;
    moves_json: string;
  } | null;
  analysis_stale?: boolean;
  /** Set while an analysis of this game is already running on the server —
   *  started by the Chess.com sync, the end of the game or another tab. */
  analysis_progress?: AnalysisProgress | null;
}

interface EngineLine {
  uci: string;
  san: string;
  pv_san: string[];
  cp: number | null;
  mate: number | null;
  multipv: number;
}

interface AnalysisProgress {
  done: number;
  total: number;
  percent: number;
}

type AnalysisStatusResponse =
  | { analyzing: false }
  | ({ analyzing: true; game_id: number } & AnalysisProgress);

function fmtCp(cp: number | null | undefined): string {
  if (cp == null) return '0.00';
  if (cp >= 9000) return '#';
  if (cp <= -9000) return '-#';
  const sign = cp > 0 ? '+' : cp < 0 ? '−' : '';
  return `${sign}${(Math.abs(cp) / 100).toFixed(2)}`;
}

type Tab = 'moves' | 'moments';

export default function GameAnalyzer() {
  const { id } = useParams<{ id: string }>();
  const { t } = useTranslation();
  const { user } = useAuth();
  const gameId = Number(id);

  const { data, refetch, isLoading } = useQuery({
    queryKey: ['game', gameId],
    queryFn: () => api.get<GameDetail>(`/api/games/${gameId}`),
    enabled: !!gameId,
  });

  const [analyzing, setAnalyzing] = useState(false);
  // Following a run this page did not start (see GameDetail.analysis_progress):
  // same progress bar and locked Analyze button, but the result comes from
  // re-reading the game when the run ends, not from our own request.
  const [watching, setWatching] = useState(false);
  const busy = analyzing || watching;
  const [analyzeProgress, setAnalyzeProgress] = useState<AnalysisProgress | null>(null);
  const [analysis, setAnalysis] = useState<AnalysisResult | null>(null);
  const [coachConfigured, setCoachConfigured] = useState(false);
  const [requestedDepth, setRequestedDepth] = useState(16);
  const [showDepthControl, setShowDepthControl] = useState(false);
  const [reviewProse, setReviewProse] = useState<GameReviewProse | null>(null);
  const [tab, setTab] = useState<Tab>('moves');
  // A category picked in the Game Report table (e.g. Black's misses): those
  // moves stand out in the move list and the arrows below step through them.
  const [pick, setPick] = useState<MovePick | null>(null);
  const tabsRef = useRef<HTMLDivElement | null>(null);
  const railRef = useRef<HTMLDivElement>(null);
  // Local UI state for new features.
  const [flipped, setFlipped] = useState(false);
  const [linkCopied, setLinkCopied] = useState(false);
  const [searchParams, setSearchParams] = useSearchParams();

  useEffect(() => {
    if (!data) return;
    if (data.analysis) {
      const a = data.analysis;
      setAnalysis({
        depth: a.depth,
        accuracy_white: a.accuracy_white,
        accuracy_black: a.accuracy_black,
        estimated_elo_white: a.estimated_elo_white,
        estimated_elo_black: a.estimated_elo_black,
        performance_white: a.performance_white ?? null,
        performance_black: a.performance_black ?? null,
        opening_eco: a.opening_eco,
        opening_name: a.opening_name,
        key_moments: a.key_moments_json ? (JSON.parse(a.key_moments_json) as KeyMomentSummary[]) : [],
        phase_split: a.phase_split_json ? (JSON.parse(a.phase_split_json) as PhaseSplit) : null,
        moves: JSON.parse(a.moves_json) as AnalyzedMove[],
      });
      setRequestedDepth(Math.max(16, a.depth));
    } else {
      setAnalysis(null);
    }
    if (!analyzing) {
      if (!data.analysis && data.analysis_progress) {
        // Already being analyzed on the server: follow that run rather than
        // offer (or auto-fire) a second one.
        setWatching(true);
        setAnalyzeProgress(data.analysis_progress.total > 0 ? data.analysis_progress : null);
      } else if (data.analysis_stale) {
        void analyze(16, true);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);

  // Load any cached AI prose for this game
  useEffect(() => {
    if (!gameId) return;
    api.get<{ review: GameReviewProse | null }>(`/api/games/${gameId}/review`)
      .then((r) => setReviewProse(r.review))
      .catch(() => setReviewProse(null));
  }, [gameId]);

  useEffect(() => {
    api.get<{ configured: boolean }>('/api/coach/status')
      .then((s) => setCoachConfigured(s.configured))
      .catch(() => setCoachConfigured(false));
  }, []);

  const gameplay = useGameplay();
  const moveTimes = useMemo(() => (data && gameplay.move_times ? timesFromPgn(data.game.pgn) : null), [data, gameplay.move_times]);

  const positions = useMemo(() => {
    if (!data) return [];
    const chess = new Chess();
    chess.loadPgn(data.game.pgn, { strict: false });
    const history = chess.history({ verbose: true });
    // A game played from a position starts there, not at the opening.
    const headers = chess.getHeaders();
    const replay = new Chess(headers.SetUp === '1' && headers.FEN ? headers.FEN : undefined);
    const list: { fen: string; san?: string; from?: string; to?: string; uci?: string }[] = [{ fen: replay.fen() }];
    for (const m of history) {
      replay.move({ from: m.from, to: m.to, promotion: m.promotion });
      list.push({ fen: replay.fen(), san: m.san, from: m.from, to: m.to, uci: m.from + m.to + (m.promotion ?? '') });
    }
    return list;
  }, [data]);

  // Read initial ?ply= from the URL so deep-links to a specific position
  // open at that move on first render. After that we keep them in sync.
  const initialPly = (() => {
    const v = Number(searchParams.get('ply'));
    return Number.isFinite(v) && v >= 0 ? v : 0;
  })();
  const [ply, setPly] = useState(initialPly);

  useEffect(() => { setPly(initialPly); /* eslint-disable-line react-hooks/exhaustive-deps */ }, [gameId]);

  // The coach on the board: a scenario played move by move, and your own moves
  // against it ("Try it yourself").
  const { demo, show: showDemo, board: demoBoard } = useDemo();
  const { tryout, begin: beginTrying, stop: stopTrying } = useTryMoves();

  // Fast-forward / rewind: the teacher's key-moment buttons walk the board
  // through every move in between instead of jumping, so you see how the game
  // got there. Any manual navigation stops it where it is.
  const reduceMotion = useReducedMotion();
  const plyRef = useRef(ply);
  plyRef.current = ply;
  const travelTimer = useRef<number | null>(null);
  const travelTarget = useRef<number | null>(null);
  const [travel, setTravel] = useState<{ target: number; dir: 1 | -1 } | null>(null);
  const stopTravel = useCallback(() => {
    if (travelTimer.current != null) window.clearTimeout(travelTimer.current);
    travelTimer.current = null;
    travelTarget.current = null;
    setTravel(null);
  }, []);
  // A new game (or leaving the page) stops a fast-forward in progress.
  useEffect(() => stopTravel, [gameId, stopTravel]);
  const walkTo = useCallback((target: number) => {
    stopTravel();
    const from = plyRef.current;
    const dist = target - from;
    if (Math.abs(dist) <= 1 || reduceMotion) { setPly(target); return; }
    const dir: 1 | -1 = dist > 0 ? 1 : -1;
    const delay = fastForwardDelay(dist);
    travelTarget.current = target;
    setTravel({ target, dir });
    let cur = from;
    const step = () => {
      cur += dir;
      if (cur === target) {
        travelTimer.current = null;
        travelTarget.current = null;
        setTravel(null);
        setPly(cur);
        return;
      }
      setPly(cur);
      travelTimer.current = window.setTimeout(step, delay);
    };
    step();
  }, [stopTravel, reduceMotion]);

  // While the engine works the board plays along to the move being analyzed,
  // so there is something to watch, and goes back to where it was at the end.
  // Any move you go to yourself ends that for the run. Holds the ply to return to.
  const followFrom = useRef<number | null>(null);
  const analyzingPly = busy && analyzeProgress && positions.length > 1
    ? Math.min(analyzeProgress.done + 1, positions.length - 1) : null;
  useEffect(() => {
    if (!busy) return;
    followFrom.current = plyRef.current;
    return () => {
      if (followFrom.current == null) return;
      stopTravel();
      setPly(followFrom.current);
      followFrom.current = null;
    };
  }, [busy, gameId, stopTravel]);
  useEffect(() => {
    if (analyzingPly != null && followFrom.current != null) walkTo(analyzingPly);
  }, [analyzingPly, walkTo]);

  const travelTo = useCallback((target: number) => { followFrom.current = null; walkTo(target); }, [walkTo]);
  /** Manual navigation: stops a fast-forward in progress. */
  const nav = useCallback((v: number | ((p: number) => number)) => { followFrom.current = null; stopTravel(); showDemo(null); stopTrying(); setPly(v); }, [stopTravel, showDemo, stopTrying]);

  // Going to any other move ends what the coach is showing, and trying moves.
  useEffect(() => { showDemo(null); stopTrying(); }, [ply, gameId, showDemo, stopTrying]);

  // Keep ?ply= in the URL so refresh + share work. Replace, don't push.
  useEffect(() => {
    if (followFrom.current != null) return;
    const next = new URLSearchParams(searchParams);
    if (ply > 0) next.set('ply', String(ply)); else next.delete('ply');
    if (next.toString() !== searchParams.toString()) setSearchParams(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ply]);

  const prevPlyRef = useRef(ply);
  useEffect(() => {
    if (ply === prevPlyRef.current) return;
    // While fast-forwarding only the last move makes a sound; following the engine, none.
    if (ply > 0 && positions[ply]?.san && travelTarget.current == null && followFrom.current == null) {
      const flags = inferMoveFlagsFromSan(positions[ply]!.san!);
      soundForMove(flags);
    }
    prevPlyRef.current = ply;
  }, [ply, positions]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'ArrowLeft') nav((p) => Math.max(0, p - 1));
      else if (e.key === 'ArrowRight') nav((p) => Math.min(positions.length - 1, p + 1));
      else if (e.key === 'Home') nav(0);
      else if (e.key === 'End') nav(positions.length - 1);
      else if (e.key === 'f' || e.key === 'F') setFlipped((f) => !f);
      else if (e.key === 's' || e.key === 'S') {
        const url = window.location.href;
        navigator.clipboard?.writeText(url).then(() => {
          setLinkCopied(true);
          setTimeout(() => setLinkCopied(false), 1400);
        }).catch(() => undefined);
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [positions.length, nav]);

  async function analyze(depth: number, force = false) {
    setAnalyzing(true);
    try {
      const r = await api.post<{ analysis: AnalysisResult; cached: boolean }>('/api/analyze', { game_id: gameId, depth, force });
      setAnalysis(r.analysis);
      setAnalyzeProgress(null);
      await refetch();
    } finally {
      setAnalyzing(false);
    }
  }

  useEffect(() => {
    if (!busy || !gameId) {
      setAnalyzeProgress(null);
      return;
    }
    let cancelled = false;
    let timerId = 0;
    const poll = () => {
      api.get<AnalysisStatusResponse>(`/api/analyze/status?game_id=${gameId}`)
        .then((r) => {
          if (cancelled) return;
          if (r.analyzing && r.total > 0) {
            setAnalyzeProgress({ done: r.done, total: r.total, percent: r.percent });
          } else if (!r.analyzing) {
            setAnalyzeProgress(null);
            // A run we were only following has ended: its analysis is saved
            // with the game now (or it failed, and Analyze comes back). Our own
            // request can outlive a run it waited for: the server then starts
            // its own deeper run, so keep polling until that request returns.
            if (watching) {
              window.clearInterval(timerId);
              setWatching(false);
              void refetch();
            }
          }
        })
        .catch(() => { /* ignore transient poll errors */ });
    };
    poll();
    timerId = window.setInterval(poll, 500);
    return () => {
      cancelled = true;
      window.clearInterval(timerId);
    };
  }, [busy, watching, gameId, refetch]);

  // Top engine lines panel (multiPV) — fetched on demand, debounced when enabled.
  // These hooks live BEFORE the loading early-return below so hook order stays
  // stable across the loading → loaded transition (React error #310).
  const [linesEnabled, setLinesEnabled] = useState(false);
  const [lines, setLines] = useState<EngineLine[]>([]);
  const [linesLoading, setLinesLoading] = useState(false);
  const [linesError, setLinesError] = useState(false);
  const [linesHover, setLinesHover] = useState<EngineLine | null>(null);
  const [explorerHover, setExplorerHover] = useState<string | null>(null);
  const pos = data ? (positions[ply] ?? positions[0]) : undefined;
  const currentFen = pos?.fen ?? '';
  useEffect(() => {
    if (!linesEnabled || !currentFen) return;
    let cancelled = false;
    setLinesError(false);
    setLinesLoading(true);
    const handle = window.setTimeout(() => {
      // Single-flight per user: the threat panel may hold the engine — retry a 429 (#89).
      withBusyRetry(() => api.post<{ fen: string; depth: number; lines: EngineLine[] }>('/api/analyze/position', { fen: currentFen, depth: 18, lines: 3 }), () => cancelled)
        .then((r) => { if (!cancelled) { setLines(r.lines ?? []); setLinesLoading(false); } })
        .catch(() => { if (!cancelled) { setLinesError(true); setLinesLoading(false); setLines([]); } });
    }, 400);
    return () => { cancelled = true; window.clearTimeout(handle); };
  }, [linesEnabled, currentFen]);

  // Phones and tablets get an app screen that never scrolls: coach, board and
  // a bottom bar; everything else is in a sheet pulled up from the bottom.
  const isPhone = useMediaQuery(PHONE_QUERY);
  const isWide = useMediaQuery(REVIEW_THREE_COLUMN_QUERY);
  useImmersive(isPhone, true);
  const [sheetOpen, setSheetOpen] = useState(false);
  const sheetDrag = useDragControls();
  // Picking a move or a moment in the sheet shows it on the board.
  useEffect(() => { setSheetOpen(false); }, [ply]);

  if (isLoading || !data) return <AnalyzerSkeleton />;

  const move: AnalyzedMove | undefined = analysis?.moves[ply - 1];
  const liveHint = data.live_hints?.[ply];
  const hasLiveHints = Object.keys(data.live_hints ?? {}).length > 0;
  const played = positions[ply];
  const liveHintCard = liveHint && played?.uci
    ? <LiveHintExplanation hint={liveHint} playedUci={played.uci} move={move} userColor={data.game.user_color} />
    : null;
  const userColor = data.game.user_color ?? 'white';
  // "Play from here" (in the move card): the position on the board, at any
  // move — you keep your colour and Patzer takes the other side. To redo a
  // slip, you pick the move before it. Not once the game is over.
  const playOnFrom = playFromPosition(positions, ply + 1);
  const playOnColor = data.game.user_color ?? undefined;
  const playOn = playOnFrom && parseFromPosition(playOnFrom.fen, playOnFrom.moves.join(','), playOnColor ?? null)
    ? playFromUrl(playOnFrom, playOnColor) : null;
  const orientation: 'white' | 'black' = flipped
    ? (userColor === 'white' ? 'black' : 'white')
    : userColor;
  const currentEvalCp = move?.eval_after_cp ?? 0;

  const historySoFar = analysis?.moves.slice(0, ply - 1).map((m) => m.san) ?? [];
  const coachReq = move ? () => ({
    url: '/api/coach/explain',
    body: {
      fen: move.fen_before,
      player: ply % 2 === 1 ? 'White' : 'Black',
      played_san: move.san,
      best_san: move.best_move_san,
      classification: move.classification,
      cp_loss: move.centipawn_loss,
      // Sending eval before/after lets the server build win-probability and
      // a natural-language eval state into FACTS — strong grounding so a
      // small local model stops inventing winning attacks from training data.
      eval_before_cp: move.eval_before_cp,
      eval_after_cp: move.eval_after_cp,
      pv_san: move.best_pv,
      history: historySoFar,
      // Your own moves get "you" and your history (past mistakes of the same
      // kind, weakest phase, the opening trainer); the opponent's get neither.
      user_perspective: !!data.game.user_color && (ply % 2 === 1 ? 'white' : 'black') === data.game.user_color,
      // The same surroundings the teacher gets, so the coach tells the same story.
      player_color: data.game.user_color,
      reply_pv: (analysis?.moves[ply]?.best_pv ?? []).slice(0, 20),
      previous: ply > 1 && analysis?.moves[ply - 2] ? { fen: analysis.moves[ply - 2]!.fen_before, san: analysis.moves[ply - 2]!.san } : null,
    },
  }) : null;

  const baseArrow = move?.best_move_uci && move.best_move_uci !== move.uci ? [{
    orig: move.best_move_uci.slice(0, 2) as never,
    dest: move.best_move_uci.slice(2, 4) as never,
    brush: 'paleBlue',
  }] : [];
  const hoverUci = linesHover?.uci ?? explorerHover;
  const hoverArrow = hoverUci ? [{
    orig: hoverUci.slice(0, 2) as never,
    dest: hoverUci.slice(2, 4) as never,
    brush: 'paleGreen',
  }] : [];
  const arrow = [...baseArrow, ...hoverArrow];

  const pickedPlies = pick && analysis
    ? analysis.moves
      .filter((m) => m.classification === pick.classification && (pick.side === 'both' || (m.ply % 2 === 1 ? 'white' : 'black') === pick.side))
      .map((m) => m.ply)
    : [];
  const pickedSet = pick ? new Set(pickedPlies) : null;
  const pickIndex = pickedPlies.indexOf(ply);
  const stepPick = (dir: 1 | -1) => {
    if (pickedPlies.length === 0) return;
    // From a move outside the category, go to the nearest one in that direction.
    const next = dir === 1
      ? (pickedPlies.find((p) => p > ply) ?? pickedPlies[0]!)
      : ([...pickedPlies].reverse().find((p) => p < ply) ?? pickedPlies[pickedPlies.length - 1]!);
    nav(next);
  };
  const onPick = (p: MovePick) => {
    if (pick && pick.classification === p.classification && pick.side === p.side) { setPick(null); return; }
    setPick(p);
    setTab('moves');
    const first = analysis?.moves.find((m) => m.classification === p.classification && (p.side === 'both' || (m.ply % 2 === 1 ? 'white' : 'black') === p.side));
    if (first) nav(first.ply);
    // Bring the move list into view inside the right rail.
    requestAnimationFrame(() => tabsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };

  // The teacher: one sentence about the game, or the key moment on the board.
  const momentPlies = analysis ? analysis.key_moments.map((m) => m.ply).sort((a, b) => a - b) : [];
  const keyMoment = travel ? undefined : analysis?.key_moments.find((m) => m.ply === ply);
  const momentProse = keyMoment ? reviewProse?.key_moments.find((p) => p.ply === keyMoment.ply) : undefined;
  const headline = analysis ? gameHeadline({
    result: data.game.result,
    userColor: data.game.user_color,
    white: data.game.white,
    black: data.game.black,
    accuracyWhite: analysis.accuracy_white,
    accuracyBlack: analysis.accuracy_black,
    moments: analysis.key_moments,
    aiSummary: reviewProse?.summary,
  }, (k, o) => String(t(k, o as never))) : '';
  const prevMoment = adjacentMoment(momentPlies, ply, -1);
  const nextMoment = adjacentMoment(momentPlies, ply, 1);

  const eco = analysis?.opening_eco ?? data.game.eco ?? null;
  const openingName = analysis?.opening_name ?? data.game.opening_name ?? null;
  const analyzingMove = analyzingPly != null && positions[analyzingPly]?.san
    ? moveLabel({ ply: analyzingPly, san: positions[analyzingPly]!.san! }) : undefined;
  const analyzingLabel = t('review.analyzing', {
    progress: analyzeProgress ? String(analyzeProgress.percent) : '…',
  });

  // What the board shows: the coach's scenario, the moves you are trying, or the game.
  const offGame = demoBoard ?? tryout;
  const boardFen = offGame?.fen ?? pos?.fen ?? 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const boardLastMove = offGame ? offGame.lastMove : pos?.from && pos?.to ? [pos.from, pos.to] : undefined;
  const boardProps = {
    fen: boardFen,
    orientation,
    lastMove: boardLastMove as never,
    arrows: (offGame ? [] : arrow) as never[],
    ...(tryout && !demo ? { movable: tryout.yourTurn, turnColor: tryout.turn, onMove: tryout.move, resetKey: tryout.resetKey } : {}),
  };
  // The mark on the square: the game's move, or the one you have just tried.
  const tried = tryout?.last && !tryout.thinking && !(tryout.replied && tryout.last.reply) ? tryout.last : null;
  const boardBadge = demo ? null
    : tryout ? (tried && { classification: tried.classification, square: tried.move.to })
      : move && pos?.to ? { classification: move.classification, square: pos.to } : null;
  const shownEvalCp = tryout?.last ? tryout.last.eval_cp : currentEvalCp;
  const start = analysis ? tryStart(positions, ply, data.game.user_color) : null;

  const toolbar = (
    <GameMetaToolbar
      gameId={gameId}
      bookmarked={!!data.game.bookmarked}
      notes={data.game.notes ?? ''}
      imported={data.game.source === 'imported'}
      busy={busy}
      onFlip={() => setFlipped((f) => !f)}
      linkCopied={linkCopied}
      onShare={() => {
        const url = window.location.href;
        navigator.clipboard?.writeText(url).then(() => {
          setLinkCopied(true);
          setTimeout(() => setLinkCopied(false), 1400);
        }).catch(() => undefined);
      }}
    />
  );

  // The coach leads the rail: back to it, if you had scrolled down to the moves.
  const showCoach = () => { if (railRef.current) railRef.current.scrollTop = 0; };
  const teacherProps = analysis ? {
    headline: headline,
    moment: keyMoment && move ? {
                  move,
                  prose: momentProse?.prose,
                  title: momentProse?.title,
                  mine: data.game.user_color ? keyMoment.side === data.game.user_color : undefined,
                  context: { previous: analysis.moves[ply - 2], next: analysis.moves[ply], playerColor: data.game.user_color },
                } : null,
    demo,
    onDemo: showDemo,
    tryout,
    onTry: start && (() => { stopTravel(); showDemo(null); beginTrying(start); }),
    onTryEnd: () => { showDemo(null); stopTrying(); },
    momentIndex: momentPlies.indexOf(ply),
    momentCount: momentPlies.length,
    travelling: travel ? { to: analysis.moves[travel.target - 1] ?? null, dir: travel.dir } : null,
    hasPrev: prevMoment != null,
    hasNext: nextMoment != null,
    atStart: momentPlies.length > 0 && ply < momentPlies[0]!,
    onPrev: () => { if (prevMoment != null) { showCoach(); travelTo(prevMoment); } },
    onNext: () => { if (nextMoment != null) { showCoach(); travelTo(nextMoment); } },
    coachConfigured: coachConfigured,
    coachRequest: coachReq,
  } : null;
  // Moves / Key moments: where the player is in the game, with the coach's
  // note on the selected move above the list. `fill` stretches the card to
  // the height of the left column; otherwise the list keeps a fixed cap.
  const movesCard = (fill: boolean) => analysis && (
          <div ref={tabsRef} className={cn('card overflow-hidden scroll-mt-2', fill && 'my-2 flex min-h-0 flex-1 flex-col')}>
            <div className="flex items-center gap-0.5 border-b border-chesscom-100 bg-chesscom-50/40 px-1 dark:border-chesscom-700 dark:bg-chesscom-900/40 sm:gap-1 sm:px-2">
              <TabBtn active={tab === 'moves'} onClick={() => setTab('moves')} icon={ListOrdered} label={t('review.moves', { defaultValue: 'Moves' })} />
              <TabBtn active={tab === 'moments'} onClick={() => setTab('moments')} icon={Sparkles} label={t('review.keyMoments', { defaultValue: 'Key moments' })} />
              <button onClick={() => setShowDepthControl((s) => !s)} className="btn-ghost ml-auto p-1.5" title={t('review.depth')}>
                <SettingsIcon className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className={cn('p-3', fill && 'flex min-h-0 flex-1 flex-col')}>
              {tab === 'moves' && pick && (
                <div className="mb-2 flex items-center gap-1.5 rounded-lg border border-gold-500/40 bg-gold-50/60 px-2 py-1.5 text-xs dark:bg-gold-700/10">
                  <span className="min-w-0 flex-1 truncate">
                    <span className="font-semibold">{t(`classification.${pick.classification}`)}</span>
                    <span className="text-chesscom-500"> · {pick.side === 'both' ? t('review.pickBoth', { defaultValue: 'both sides' }) : t(`review.${pick.side}`)}</span>
                  </span>
                  <span className="font-mono tabular-nums text-chesscom-500">{pickIndex >= 0 ? pickIndex + 1 : '–'}/{pickedPlies.length}</span>
                  <button onClick={() => stepPick(-1)} className="btn-ghost p-1" title={t('review.prev')}><ChevronLeft className="h-4 w-4" /></button>
                  <button onClick={() => stepPick(1)} className="btn-ghost p-1" title={t('review.next')}><ChevronRight className="h-4 w-4" /></button>
                  <button onClick={() => setPick(null)} className="btn-ghost p-1" title={t('common.close', { defaultValue: 'Close' })}><X className="h-4 w-4" /></button>
                </div>
              )}
              {tab === 'moves' && move && (
                <div className={cn(fill && 'max-h-[45%] shrink-0 overflow-y-auto')}>
                  <MoveExplanation
                    move={move}
                    userColor={data.game.user_color}
                    coachConfigured={coachConfigured}
                    coachRequest={coachReq}
                    playFrom={playOn ?? undefined}
                    context={{ previous: analysis.moves[ply - 2], next: analysis.moves[ply], playerColor: data.game.user_color }}
                  />
                </div>
              )}
              {tab === 'moves' && (
                <div className={cn(fill && 'min-h-0 flex-1')}>
                <MoveList
                  moves={analysis.moves.map((m) => ({ ply: m.ply, san: m.san, classification: m.classification }))}
                  current={ply}
                  onSelect={nav}
                  phaseSplit={analysis.phase_split}
                  highlight={pickedSet}
                  times={moveTimes}
                  maxHeight={fill ? '100%' : typeof window !== 'undefined' && window.innerWidth < 768 ? 320 : 460}
                />
                </div>
              )}
              {tab === 'moments' && (
                <div className={cn(fill && 'min-h-0 flex-1 overflow-y-auto')}>
                <KeyMomentsList
                  items={analysis.key_moments.map((m) => {
                    const proseHit = reviewProse?.key_moments.find((p) => p.ply === m.ply);
                    return {
                      ply: m.ply,
                      side: m.side,
                      san: m.san,
                      classification: m.classification,
                      cp_loss: m.cp_loss,
                      win_pct_delta: m.win_pct_delta,
                      best_san: m.best_san,
                      title: proseHit?.title,
                      prose: proseHit?.prose,
                      mine: data.game.user_color ? m.side === data.game.user_color : undefined,
                    };
                  })}
                  current={ply}
                  onSelect={travelTo}
                />
                </div>
              )}
            </div>
          </div>
  );
  const details = analysis ? (
    <>
          <OpeningBanner eco={eco} name={openingName} prose={reviewProse?.opening?.prose} />

          {/* Eval graph lives here (moved from below the board) so the
              board column stays short enough to fit the fold. */}
          <div className="card p-2">
            <EvalGraph
              evals={analysis.moves.map((m) => ({ ply: m.ply, cp: m.eval_after_cp }))}
              current={ply}
              onClick={(p) => nav(p)}
              markers={analysis.moves
                .filter((m) => ['blunder','mistake','inaccuracy','miss','brilliant','great'].includes(m.classification))
                .map((m) => ({ ply: m.ply, classification: m.classification }))}
            />
          </div>

          <GameReportCard
            whiteName={data.game.white}
            blackName={data.game.black}
            accuracyW={analysis.accuracy_white}
            accuracyB={analysis.accuracy_black}
            eloW={analysis.estimated_elo_white}
            eloB={analysis.estimated_elo_black}
            perfW={analysis.performance_white}
            perfB={analysis.performance_black}
            moves={analysis.moves}
            phaseSplit={analysis.phase_split}
            userColor={userColor}
            onPick={onPick}
            picked={pick}
          />

          {showDepthControl && (
            <div className="card p-4">
              <div className="mb-2 flex items-center justify-between">
                <label className="label">{t('review.depth')}</label>
                <span className="font-mono text-sm font-semibold tabular-nums">{requestedDepth}</span>
              </div>
              <input
                type="range" min={8} max={22} step={1}
                value={requestedDepth}
                onChange={(e) => setRequestedDepth(Number(e.target.value))}
                className="w-full"
              />
              <div className="mt-1 flex justify-between text-[11px] text-chesscom-400">
                <span>{t('review.depthFast')}</span>
                <span>{t('review.depthQuality')}</span>
                <span>{t('review.depthDeep')}</span>
              </div>
              <button
                onClick={() => analyze(requestedDepth, true)}
                disabled={busy}
                className="btn-primary mt-3 w-full text-sm"
              >
                <Sparkles className="h-4 w-4" />
                {busy ? analyzingLabel : `${t('review.reanalyze')} (depth ${requestedDepth})`}
              </button>
              {busy && analyzeProgress && <AnalysisProgressBar progress={analyzeProgress} move={analyzingMove} className="mt-2" />}
            </div>
          )}

          {/* The AI report is its own card in the rail (it was a tab next to Moves). */}
          <div className="card p-3">
            <div className="mb-2 flex items-center gap-1.5 text-sm font-semibold">
              <FileText className="h-4 w-4 text-chesscom-400" />
              {t('review.gameReport', { defaultValue: 'AI report' })}
            </div>
            <GameReportPanel
              gameId={gameId}
              initial={reviewProse}
              onMomentJump={travelTo}
              onGenerated={setReviewProse}
              userColor={data.game.user_color}
            />
          </div>

          <LinesPanel
            enabled={linesEnabled}
            onToggle={() => setLinesEnabled((s) => !s)}
            lines={lines}
            loading={linesLoading}
            error={linesError}
            playedUci={positions[ply + 1] ? (positions[ply + 1]!.from ?? '') + (positions[ply + 1]!.to ?? '') : null}
            onAdvance={() => nav((p) => Math.min(positions.length - 1, p + 1))}
            onHover={setLinesHover}
          />

          <ThreatPanel fen={currentFen} currentCpWhite={currentEvalCp} />

          <ExplorerPanel fen={currentFen} onPreview={setExplorerHover} />

          {toolbar}

          <ExportRow
            pgn={data.game.pgn}
            fen={pos?.fen ?? ''}
            fileBase={`${(data.game.white || 'white').replace(/[^A-Za-z0-9]+/g, '_')}_vs_${(data.game.black || 'black').replace(/[^A-Za-z0-9]+/g, '_')}`}
          />
    </>
  ) : null;


  const userColor0 = data.game.user_color;
  const r0 = data.game.result;
  const summaryMood: CoachMood = userColor0 && winnerOf(r0, userColor0) === userColor0 ? 'happy' : 'neutral';

  if (isPhone) {
    const step = 'btn-secondary h-12 w-11 shrink-0 p-0';
    const reviewing = !!teacherProps && teacherProps.momentCount > 0;
    return (
      <div className="flex h-full flex-col" data-testid="phone-review">
        <div className="shrink-0">
          {teacherProps ? (
            <ReviewTeacher {...teacherProps} summaryMood={summaryMood} variant="strip" />
          ) : (
            <div className="space-y-2 p-3">
              <button onClick={() => analyze(requestedDepth, false)} disabled={busy} className="btn-primary h-12 w-full">
                <Sparkles className="h-4 w-4" />
                {busy ? analyzingLabel : t('review.runEngine', { defaultValue: 'Run engine analysis' })}
              </button>
              {busy && analyzeProgress && <AnalysisProgressBar progress={analyzeProgress} move={analyzingMove} />}
            </div>
          )}
        </div>
        {/* Players and board as one block in whatever height is left; the
            board is the largest square that fits both ways (container units;
            two player rows ≈ 84px). */}
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-1 [container-type:size]">
          <div style={{ width: 'min(100cqw, calc(100cqh - 84px + 22px))' }}>
            <div className="px-1">
              <PlayerHeader
                name={orientation === 'white' ? data.game.black : data.game.white}
                accuracy={orientation === 'white' ? analysis?.accuracy_black : analysis?.accuracy_white}
                elo={orientation === 'white' ? analysis?.estimated_elo_black : analysis?.estimated_elo_white}
                side={orientation === 'white' ? 'black' : 'white'}
                fen={boardFen}
              />
            </div>
            <div className="my-0.5 flex items-stretch gap-1">
              {gameplay.eval_bar && <EvalBar cp={shownEvalCp} orientation={orientation} />}
              <div className={`relative aspect-square min-w-0 flex-1 board-theme-${user?.profile.board_theme ?? 'green'}`}>
                <ChessBoard {...boardProps} />
                {boardBadge && (
                  <ClassificationBadge {...boardBadge} orientation={orientation} />
                )}
              </div>
            </div>
            <div className="px-1">
              <PlayerHeader
                name={orientation === 'white' ? data.game.white : data.game.black}
                accuracy={orientation === 'white' ? analysis?.accuracy_white : analysis?.accuracy_black}
                elo={orientation === 'white' ? analysis?.estimated_elo_white : analysis?.estimated_elo_black}
                side={orientation}
                fen={boardFen}
              />
            </div>
          </div>
        </div>

        {/* Bottom bar: everything a thumb needs. */}
        <div className="shrink-0 border-t border-chesscom-200 bg-white px-2 pt-2 dark:border-black/40 dark:bg-chesscom-800" style={{ paddingBottom: 'calc(env(safe-area-inset-bottom) + 0.5rem)' }}>
          <div className="flex items-center gap-1.5">
            <button onClick={() => setSheetOpen(true)} className={step} title={t('play.more')} aria-label={t('play.more')}>
              <MoreHorizontal className="h-5 w-5" />
            </button>
            {reviewing && (
              <button onClick={teacherProps!.onPrev} disabled={!teacherProps!.hasPrev || !!travel} className={step} title={t('review.teacher.prevMoment')} aria-label={t('review.teacher.prevMoment')}>
                <SkipBack className="h-5 w-5" />
              </button>
            )}
            <button onClick={() => nav((p) => Math.max(0, p - 1))} className={step} title={t('review.prev')}><ChevronLeft className="h-6 w-6" /></button>
            {reviewing ? (
              teacherProps!.atStart ? (
                <button onClick={teacherProps!.onNext} disabled={!!travel} className="btn-primary h-12 min-w-0 flex-1 px-2 text-sm leading-tight">
                  <Play className="h-5 w-5 shrink-0 fill-white" /> <span className="line-clamp-2">{t('review.teacher.start')}</span>
                </button>
              ) : (
                <button onClick={teacherProps!.onNext} disabled={!teacherProps!.hasNext || !!travel} className="btn-primary h-12 min-w-0 flex-1 px-2 text-sm leading-tight" title={t('review.teacher.nextMoment')}>
                  <span className="line-clamp-2">{t('review.teacher.nextMoment')}</span>
                  <span className="shrink-0 font-mono text-xs opacity-80">{teacherProps!.momentIndex >= 0 ? teacherProps!.momentIndex + 1 : '–'}/{teacherProps!.momentCount}</span>
                </button>
              )
            ) : (
              <div className="flex h-12 min-w-0 flex-1 items-center justify-center rounded-xl bg-chesscom-100 font-mono text-sm tabular-nums dark:bg-black/30">
                {ply} / {positions.length - 1}
              </div>
            )}
            <button onClick={() => nav((p) => Math.min(positions.length - 1, p + 1))} className={step} title={t('review.next')}><ChevronRight className="h-6 w-6" /></button>
          </div>
        </div>

        {/* Details sheet: the whole desktop right rail, scrolling inside. */}
        <AnimatePresence>
          {sheetOpen && (
            <>
              <motion.div
                initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
                className="fixed inset-0 z-[45] bg-black/50"
                onClick={() => setSheetOpen(false)}
              />
              <motion.div
                initial={{ y: reduceMotion ? 0 : '100%' }}
                animate={{ y: 0 }}
                exit={{ y: reduceMotion ? 0 : '100%' }}
                transition={reduceMotion ? { duration: 0 } : { type: 'spring', stiffness: 380, damping: 36 }}
                drag={reduceMotion ? false : 'y'}
                dragControls={sheetDrag}
                dragListener={false}
                dragConstraints={{ top: 0, bottom: 0 }}
                dragElastic={{ top: 0, bottom: 0.5 }}
                onDragEnd={(_, info) => { if (info.offset.y > 80 || info.velocity.y > 500) setSheetOpen(false); }}
                className="fixed inset-x-0 bottom-0 z-[46] flex max-h-[85dvh] flex-col rounded-t-2xl bg-panel shadow-lift dark:bg-chesscom-950"
                style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
                data-testid="review-sheet"
              >
                <div className="shrink-0 touch-none" onPointerDown={(e) => { if (!(e.target as HTMLElement).closest('a,button')) sheetDrag.start(e); }}>
                  <div className="flex justify-center pt-2"><span className="h-1.5 w-10 rounded-full bg-chesscom-300 dark:bg-white/20" /></div>
                  <div className="flex items-center gap-2 px-3 pb-2 pt-1">
                    <Link to="/review" className="btn-ghost h-9 shrink-0 px-2 text-sm"><ChevronLeft className="h-4 w-4" />{t('common.back')}</Link>
                    <div className="min-w-0 flex-1 truncate text-center text-sm font-bold">
                      {data.game.white} – {data.game.black} <span className="font-normal text-chesscom-500">· {resultText(data.game.result, t)}</span>
                    </div>
                    <button onClick={() => setSheetOpen(false)} className="btn-ghost h-9 w-9 shrink-0 p-0" aria-label={t('common.close', { defaultValue: 'Close' })}><X className="h-5 w-5" /></button>
                  </div>
                </div>
                <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-3 pb-4">
                  {liveHintCard && (
                    <div className="card px-3 py-2 text-sm">
                      <p className="font-medium text-chesscom-900 dark:text-chesscom-100">{ply % 2 === 1 ? t('review.sideShort.white') : t('review.sideShort.black')}: {played?.san}</p>
                      {liveHintCard}
                    </div>
                  )}
                  {/* The phone sheet keeps the move list and Key moments (as on the
                      desktop's left column or rail), then the rest of the panels. */}
                  {analysis ? <>{movesCard(false)}{details}</> : toolbar}
                </div>
              </motion.div>
            </>
          )}
        </AnimatePresence>
      </div>
    );
  }

  // Desktop: everything but the board leaves the board column, so the board
  // can use the full height of the workspace. On wide screens
  // (REVIEW_THREE_COLUMN_QUERY) the players, moves and step controls get a
  // column of their own on the left; on laptops the players follow the coach in
  // the right rail and the step controls join the bar under it.
  // Phones have their own layout above.
  const backRow = (
    <div className="mb-3 flex items-center justify-between gap-3">
      <Link to="/review" className="btn-ghost text-sm shrink-0"><ChevronLeft className="h-4 w-4" />{t('common.back')}</Link>
      <div className="min-w-0 truncate text-right text-sm text-chesscom-500">
        <span className="font-medium text-chesscom-900 dark:text-chesscom-100">{data.game.white}</span> vs{' '}
        <span className="font-medium text-chesscom-900 dark:text-chesscom-100">{data.game.black}</span>
        <span className="ml-2">· {resultText(data.game.result, t)}</span>
        {data.game.start_fen && <span className="ml-2 rounded-full bg-chesscom-100 px-2 py-0.5 text-[11px] dark:bg-chesscom-800">{t('review.fromPosition')}</span>}
      </div>
    </div>
  );
  const topPlayer = (
    <PlayerHeader
      name={orientation === 'white' ? data.game.black : data.game.white}
      accuracy={orientation === 'white' ? analysis?.accuracy_black : analysis?.accuracy_white}
      elo={orientation === 'white' ? analysis?.estimated_elo_black : analysis?.estimated_elo_white}
      side={orientation === 'white' ? 'black' : 'white'}
      fen={boardFen}
    />
  );
  const bottomPlayer = (
    <PlayerHeader
      name={orientation === 'white' ? data.game.white : data.game.black}
      accuracy={orientation === 'white' ? analysis?.accuracy_white : analysis?.accuracy_black}
      elo={orientation === 'white' ? analysis?.estimated_elo_white : analysis?.estimated_elo_black}
      side={orientation}
      fen={boardFen}
      highlighted
    />
  );
  const moveBar = (
    <div className="mt-2 rounded-lg bg-white px-3 py-2 text-sm shadow-soft dark:bg-chesscom-800">
      <div className="flex items-center justify-between">
        <div className="min-w-0 truncate text-chesscom-500">
          {move || liveHintCard ? (
            <>
              <span className="font-medium text-chesscom-900 dark:text-chesscom-100">{ply % 2 === 1 ? t('review.sideShort.white') : t('review.sideShort.black')}: {move?.san ?? played?.san}</span>
              {!liveHintCard && move?.best_move_san && move.best_move_san !== move.san && (
                <span className="ml-2 text-xs text-chesscom-400">{t('review.best', { san: move.best_move_san })}</span>
              )}
            </>
          ) : pos?.san ? (
            <span className="font-medium text-chesscom-900 dark:text-chesscom-100">{moveLabel({ ply, san: pos.san })}</span>
          ) : <span className="italic">{t('review.startingPosition')}</span>}
        </div>
        {(!liveHintCard || move?.eval_after_cp != null) && (
          <div className="font-mono text-base font-semibold tabular-nums">
            {fmtCp(currentEvalCp)}
          </div>
        )}
      </div>
      {liveHintCard}
    </div>
  );
  const stepControls = (
    <div className="flex items-center justify-center gap-1.5 sm:gap-2" dir="ltr">
      <button onClick={() => nav(0)} className="btn-secondary h-12 flex-1 p-0" title={t('review.first')}><ChevronsLeft className="h-5 w-5" /></button>
      <button onClick={() => nav((p) => Math.max(0, p - 1))} className="btn-secondary h-12 flex-1 p-0" title={t('review.prev')}><ChevronLeft className="h-5 w-5" /></button>
      <div className="flex h-12 min-w-[5rem] items-center justify-center rounded-xl bg-chesscom-100 px-3 text-sm font-mono tabular-nums dark:bg-chesscom-800">
        {ply} / {positions.length - 1}
      </div>
      <button onClick={() => nav((p) => Math.min(positions.length - 1, p + 1))} className="btn-secondary h-12 flex-1 p-0" title={t('review.next')}><ChevronRight className="h-5 w-5" /></button>
      <button onClick={() => nav(positions.length - 1)} className="btn-secondary h-12 flex-1 p-0" title={t('review.last')}><ChevronsRight className="h-5 w-5" /></button>
    </div>
  );

  return (
    <div className="flex h-[calc(100vh-2.75rem)] min-h-[26rem] gap-4">
      {/* LEFT COLUMN (REVIEW_THREE_COLUMN_QUERY and up): players, moves and step controls. */}
      {isWide && (
        <div className="flex min-h-0 w-[300px] shrink-0 flex-col 2xl:w-[340px]">
          {backRow}
          {topPlayer}
          {movesCard(true) || <div className="flex-1" />}
          {moveBar}
          <div className="mt-3">{stepControls}</div>
          <div className="mt-3">{bottomPlayer}</div>
        </div>
      )}

      {/* BOARD COLUMN: the eval bar and the board, as large as the height and
          the side columns allow (`aspect-square` keeps it square). */}
      <div className="flex min-w-0 flex-1 items-start justify-center">
        <div className="relative flex w-full items-stretch justify-center gap-2">
          {gameplay.eval_bar && <EvalBar cp={shownEvalCp} orientation={orientation} />}
          <div
            className={`relative aspect-square w-full min-w-0 board-theme-${user?.profile.board_theme ?? 'green'} max-w-[calc(100vh-2.75rem)]`}
          >
            <ChessBoard {...boardProps} />
            {boardBadge && (
              <ClassificationBadge {...boardBadge} orientation={orientation} />
            )}
          </div>
        </div>
      </div>

      {/* RIGHT RAIL: coach, opening, eval graph, report, engine and tools.
          Scrolls inside itself so the page stays put; the buttons below it
          don't scroll, so they are always in the same place. */}
      <div className={cn('flex min-h-0 min-w-0 shrink-0 flex-col', isWide ? 'w-[340px] 2xl:w-[400px]'
        // Laptops: also the width a square board can't use at this window height.
        : 'w-[clamp(380px,calc(100vw-100vh-14rem),480px)]')}>
        <div ref={railRef} className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1" data-testid="review-rail">
          {!isWide && backRow}
          {analysis && teacherProps && <ReviewTeacher {...teacherProps} summaryMood={summaryMood} heading={isWide} />}
          {!isWide && <div>{topPlayer}{moveBar}<div className="mt-2">{bottomPlayer}</div></div>}
          {!analysis && (
            <div className="space-y-2">
              <button onClick={() => analyze(requestedDepth, false)} disabled={busy} className="btn-primary w-full">
                <Sparkles className="h-4 w-4" />
                {busy
                  ? analyzingLabel
                  : t('review.runEngine', { defaultValue: 'Run engine analysis' })}
              </button>
              {busy && analyzeProgress && <AnalysisProgressBar progress={analyzeProgress} move={analyzingMove} />}
              {toolbar}
            </div>
          )}

          {analysis && (
            <>
              {!isWide && movesCard(false)}

              {details}
            </>
          )}
        </div>
        {(!isWide || (teacherProps && teacherProps.momentCount > 0)) && (
          <div className="shrink-0 space-y-2 pt-3" data-testid="review-actions">
            {!isWide && stepControls}
            {teacherProps && <MomentNav {...teacherProps} />}
          </div>
        )}
      </div>
    </div>
  );
}

function LiveHintExplanation({ hint, playedUci, move, userColor }: {
  hint: { uci: string; san: string };
  playedUci: string;
  move: AnalyzedMove | undefined;
  userColor: 'white' | 'black' | null;
}) {
  const { t } = useTranslation();
  const best = move?.best_move_san;
  const bestUci = move?.best_move_uci;
  const agrees = bestUci ? bestUci === hint.uci : best === hint.san;
  const followed = playedUci === hint.uci;
  const line = best && move?.best_pv?.[0] === best ? move.best_pv.join(' ') : null;
  // The engine's score comes from its best line, which can differ from its final recommendation.
  const before = !move?.best_pv?.length || line ? move?.eval_before_cp : undefined;
  const after = move?.eval_after_cp;
  const disadvantaged = before != null && ((userColor === 'white' && before < 0) || (userColor === 'black' && before > 0));

  return (
    <div className="mt-2 space-y-0.5 border-t border-chesscom-200 pt-2 text-xs text-chesscom-700 dark:border-chesscom-700 dark:text-chesscom-200">
      <p className="font-medium">{t(followed ? 'review.liveHint.followed' : 'review.liveHint.shown', { hint: hint.san })}</p>
      {best && <p>{t(agrees ? 'review.liveHint.agrees' : 'review.liveHint.suggests', { best })}</p>}
      {best && !agrees && line && <p>{t('review.liveHint.line', { line })}</p>}
      {best && !agrees && before != null && (
        <p>{followed && after != null
          ? t('review.liveHint.evaluation', { best, played: hint.san, before: fmtCp(before), after: fmtCp(after) })
          : t('review.liveHint.bestEvaluation', { best, evaluation: fmtCp(before) })}</p>
      )}
      {best && agrees && disadvantaged && (
        <p>{t('review.liveHint.disadvantage', { side: t(userColor === 'white' ? 'review.black' : 'review.white'), evaluation: fmtCp(before) })}</p>
      )}
    </div>
  );
}

function GameMetaToolbar({ gameId, bookmarked, notes, imported, busy, onFlip, onShare, linkCopied }: { gameId: number; bookmarked: boolean; notes: string; imported: boolean; busy: boolean; onFlip: () => void; onShare: () => void; linkCopied: boolean }) {
  const { t } = useTranslation();
  const [showNotes, setShowNotes] = useState(false);
  const [draft, setDraft] = useState(notes);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  useEffect(() => { setDraft(notes); }, [notes]);

  const star = useMutation({
    mutationFn: (next: boolean) => api.patch(`/api/games/${gameId}/bookmark`, { bookmarked: next }),
  });
  const [isStarred, setStarred] = useState(bookmarked);
  useEffect(() => { setStarred(bookmarked); }, [bookmarked]);

  const saveNotes = useMutation({
    mutationFn: (text: string) => api.patch(`/api/games/${gameId}/notes`, { notes: text }),
    onSuccess: () => { setSavedAt(Date.now()); setTimeout(() => setSavedAt(null), 1400); },
  });

  const qc = useQueryClient();
  const navigate = useNavigate();
  const deleteGame = useMutation({
    mutationFn: () => api.del(`/api/games/${gameId}`),
    onSuccess: () => {
      navigate('/review', { replace: true });
      // The game counts in lists, stats, puzzles and insights: refresh them all,
      // but don't ask for the game that is gone.
      qc.removeQueries({ queryKey: ['game', gameId] });
      void qc.invalidateQueries();
    },
  });

  return (
    <div className="card overflow-hidden">
      <div className="flex flex-wrap items-center gap-1 px-2 py-1.5">
        <button
          onClick={() => { const next = !isStarred; setStarred(next); star.mutate(next); }}
          className={`btn-ghost px-2 py-1 text-xs ${isStarred ? 'text-gold-600 dark:text-gold-400' : ''}`}
          title={t('shortcuts.bookmark', { defaultValue: 'Toggle bookmark' })}
        >
          <Star className={`h-3.5 w-3.5 ${isStarred ? 'fill-gold-500' : ''}`} />
          {isStarred ? t('review.starred', { defaultValue: 'Starred' }) : t('review.star', { defaultValue: 'Star' })}
        </button>
        <button onClick={onFlip} className="btn-ghost px-2 py-1 text-xs" title={t('shortcuts.flipBoard', { defaultValue: 'Flip board' })}>
          <FlipVertical2 className="h-3.5 w-3.5" /> {t('review.flip', { defaultValue: 'Flip' })}
        </button>
        <button onClick={onShare} className="btn-ghost px-2 py-1 text-xs" title={t('shortcuts.share', { defaultValue: 'Copy link to position' })}>
          {linkCopied ? <Check className="h-3.5 w-3.5 text-board-dark" /> : <Share2 className="h-3.5 w-3.5" />}
          {linkCopied ? t('common.copied') : t('review.share', { defaultValue: 'Share position' })}
        </button>
        {/* Only pasted PGNs: the next sync would bring a Chess.com or Lichess game back. */}
        {imported && (
          <button
            onClick={() => { if (confirm(t('review.deleteGameConfirm'))) deleteGame.mutate(); }}
            // A running analysis still has to save its result to this game.
            disabled={busy || deleteGame.isPending}
            className="btn-ghost px-2 py-1 text-xs"
          >
            <Trash2 className="h-3.5 w-3.5" /> {t('review.deleteGame')}
          </button>
        )}
        <button
          onClick={() => setShowNotes((s) => !s)}
          className={`btn-ghost ml-auto px-2 py-1 text-xs ${showNotes ? 'text-chesscom-900 dark:text-chesscom-100' : ''}`}
          title={t('review.notes', { defaultValue: 'Notes' })}
        >
          <NotebookPen className="h-3.5 w-3.5" />
          {t('review.notes', { defaultValue: 'Notes' })}
          {notes && !showNotes && <span className="ml-0.5 inline-block h-1.5 w-1.5 rounded-full bg-gold-500" />}
        </button>
      </div>
      {deleteGame.isError && (
        <p role="alert" className="border-t border-chesscom-200 px-3 py-2 text-xs text-red-600 dark:border-chesscom-700 dark:text-red-400">
          {t('review.deleteGameFailed')}
        </p>
      )}
      {showNotes && (
        <div className="border-t border-chesscom-200 p-2 dark:border-chesscom-700">
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={() => { if (draft !== notes) saveNotes.mutate(draft); }}
            placeholder={t('review.notesPlaceholder', { defaultValue: 'Your private notes on this game…' })}
            className="input min-h-[88px] w-full resize-y text-sm"
          />
          <div className="mt-1 flex items-center justify-between text-[11px] text-chesscom-400">
            <span>{t('review.notesPrivate', { defaultValue: 'Only you can see this.' })}</span>
            <span>{savedAt ? t('common.saved', { defaultValue: 'Saved' }) : (draft !== notes ? t('review.notesUnsaved', { defaultValue: 'Click outside to save' }) : '')}</span>
          </div>
        </div>
      )}
    </div>
  );
}

function PlayerHeader({ name, accuracy, elo, side, fen }: { name: string; accuracy?: number; elo?: number | null; side: 'white' | 'black'; fen: string; highlighted?: boolean }) {
  // chess.com style: no box, just a square avatar, the name and rating, and
  // the captured pieces, straight on the page.
  return (
    <div className="flex items-center justify-between gap-2 px-0.5 py-1 text-chesscom-900 dark:text-white">
      <div className="flex min-w-0 items-center gap-2">
        <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded text-lg leading-none ${side === 'white' ? 'bg-white text-chesscom-900 ring-1 ring-black/10' : 'bg-chesscom-900 text-white dark:bg-black/60'}`}>
          {side === 'white' ? '♔' : '♚'}
        </span>
        <span className="truncate text-sm font-bold">{name}</span>
        {elo != null && <span className="text-sm text-chesscom-500 dark:text-white/60">({elo})</span>}
        <CapturedPieces fen={fen} side={side} />
      </div>
      {accuracy != null && (
        <span className="rounded bg-chesscom-100 px-2 py-0.5 font-mono text-sm font-bold tabular-nums dark:bg-black/30">{accuracy.toFixed(1)}<span className="text-xs opacity-70">%</span></span>
      )}
    </div>
  );
}

function TabBtn({ active, onClick, icon: Icon, label }: { active: boolean; onClick: () => void; icon: React.ElementType; label: string }) {
  return (
    <button
      onClick={onClick}
      title={label}
      aria-label={label}
      className={`relative flex items-center gap-1 px-2 py-2 text-xs font-medium transition-colors sm:gap-1.5 sm:px-3 ${active ? 'text-chesscom-900 dark:text-chesscom-100' : 'text-chesscom-500 hover:text-chesscom-900 dark:hover:text-chesscom-100'}`}
    >
      <Icon className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
      <span className="hidden sm:inline">{label}</span>
      {active && <span className="absolute inset-x-1 -bottom-px h-0.5 rounded-full bg-gold-500 sm:inset-x-2" />}
    </button>
  );
}

function ExportRow({ pgn, fen, fileBase }: { pgn: string; fen: string; fileBase: string }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState<'fen' | 'pgn' | null>(null);

  async function copy(kind: 'fen' | 'pgn', text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(kind);
      setTimeout(() => setCopied(null), 1400);
    } catch {
      // Clipboard API may be denied; silently no-op.
    }
  }

  function downloadPgn() {
    const blob = new Blob([pgn], { type: 'application/x-chess-pgn' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `${fileBase}.pgn`; a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="card flex flex-wrap items-center gap-2 p-2 text-xs">
      <button onClick={() => copy('fen', fen)} className="btn-ghost px-2 py-1 text-xs" title={t('review.copyFenTitle')}>
        {copied === 'fen' ? <Check className="h-3.5 w-3.5 text-board-dark" /> : <Copy className="h-3.5 w-3.5" />}
        {copied === 'fen' ? t('common.copied') : `${t('common.copy')} FEN`}
      </button>
      <button onClick={() => copy('pgn', pgn)} className="btn-ghost px-2 py-1 text-xs" title={t('review.copyPgnTitle')}>
        {copied === 'pgn' ? <Check className="h-3.5 w-3.5 text-board-dark" /> : <Copy className="h-3.5 w-3.5" />}
        {copied === 'pgn' ? t('common.copied') : `${t('common.copy')} PGN`}
      </button>
      <button onClick={downloadPgn} className="btn-ghost px-2 py-1 text-xs" title={t('review.downloadPgnTitle')}>
        <Download className="h-3.5 w-3.5" />
        {t('common.download')}
      </button>
    </div>
  );
}

function LinesPanel({ enabled, onToggle, lines, loading, error, playedUci, onAdvance, onHover }: {
  enabled: boolean;
  onToggle: () => void;
  lines: EngineLine[];
  loading: boolean;
  error: boolean;
  playedUci: string | null;
  onAdvance: () => void;
  onHover: (l: EngineLine | null) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="card overflow-hidden">
      <div className="flex items-center gap-1 border-b border-chesscom-100 bg-chesscom-50/40 px-3 py-2 dark:border-chesscom-700 dark:bg-chesscom-900/40">
        <Search className="h-3.5 w-3.5 text-chesscom-500" />
        <span className="text-xs font-semibold uppercase tracking-wider text-chesscom-500 dark:text-chesscom-300">
          {t('review.lines', { defaultValue: 'Engine lines' })}
        </span>
        <button
          onClick={onToggle}
          className={`btn-ghost ml-auto px-2 py-1 text-xs ${enabled ? 'text-board-dark' : ''}`}
        >
          {enabled
            ? t('review.linesHide', { defaultValue: 'Hide' })
            : t('review.linesShow', { defaultValue: 'Show top engine lines' })}
        </button>
      </div>
      {enabled && (
        <div className="space-y-1 p-2">
          {loading && lines.length === 0 && (
            <div className="flex items-center gap-2 px-2 py-3 text-xs text-chesscom-500">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> {t('review.linesFetching', { defaultValue: 'fetching…' })}
            </div>
          )}
          {!loading && !error && lines.length === 0 && (
            <div className="px-2 py-3 text-xs text-chesscom-400">—</div>
          )}
          {error && (
            <div className="px-2 py-3 text-xs text-chesscom-400">—</div>
          )}
          {lines.map((l) => {
            const isPlayed = playedUci != null && playedUci.length >= 4 && l.uci.slice(0, 4) === playedUci.slice(0, 4);
            const pv = l.pv_san.slice(0, 6).join(' ');
            return (
              <button
                key={l.multipv}
                onClick={() => { if (isPlayed) onAdvance(); }}
                onMouseEnter={() => onHover(l)}
                onMouseLeave={() => onHover(null)}
                className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors ${
                  isPlayed
                    ? 'cursor-pointer bg-board-dark/10 hover:bg-board-dark/15'
                    : 'cursor-default hover:bg-chesscom-50 dark:hover:bg-chesscom-900/40'
                }`}
              >
                <span className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-bold ${
                  l.multipv === 1 ? 'bg-gold-500/20 text-gold-600' : 'bg-chesscom-100 text-chesscom-500 dark:bg-chesscom-800'
                }`}>{l.multipv}</span>
                <span className="w-12 shrink-0 font-mono text-xs font-semibold tabular-nums">
                  {l.mate != null ? (l.mate > 0 ? `#${l.mate}` : `-#${Math.abs(l.mate)}`) : fmtCp(l.cp)}
                </span>
                <span className="w-12 shrink-0 truncate font-mono font-semibold text-chesscom-900 dark:text-chesscom-100">{l.san}</span>
                <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-chesscom-500">{pv}</span>
                {isPlayed && <span className="shrink-0 text-[10px] uppercase text-board-dark">{t('review.linesPlayed', { defaultValue: 'played' })}</span>}
              </button>
            );
          })}
          {loading && lines.length > 0 && (
            <div className="flex items-center gap-2 px-2 pt-1 text-[11px] text-chesscom-400">
              <Loader2 className="h-3 w-3 animate-spin" /> {t('review.linesRefreshing', { defaultValue: 'refreshing…' })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function AnalysisProgressBar({ progress, move, className = '' }: { progress: AnalysisProgress; /** The move being analyzed, e.g. "12… Nf6". */ move?: string; className?: string }) {
  return (
    <div className={`space-y-1 ${className}`}>
      <div
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={progress.percent}
        className="h-2 w-full overflow-hidden rounded-full bg-chesscom-200 dark:bg-chesscom-700"
      >
        <div
          className="h-full rounded-full bg-accent-500 transition-[width] duration-300"
          style={{ width: `${progress.percent}%` }}
        />
      </div>
      <div className="flex items-baseline justify-between font-mono text-[11px] tabular-nums text-chesscom-500">
        <span className="text-sm font-bold text-chesscom-800 dark:text-chesscom-100">{move}</span>
        <span>{progress.done} / {progress.total}</span>
      </div>
    </div>
  );
}

function AnalyzerSkeleton() {
  return (
    <div className="mx-auto max-w-7xl animate-pulse">
      <div className="mb-4 h-7 w-40 rounded bg-chesscom-200/70 dark:bg-chesscom-700/70" />
      <div className="flex flex-col gap-4 lg:flex-row lg:gap-6">
        <div className="lg:flex-1 lg:max-w-[760px]">
          <div className="aspect-square w-full rounded-xl bg-chesscom-200/70 dark:bg-chesscom-700/70" />
          <div className="mt-3 h-12 rounded-xl bg-chesscom-200/70 dark:bg-chesscom-700/70" />
        </div>
        <div className="space-y-3 lg:w-[380px]">
          <div className="h-24 rounded-xl bg-chesscom-200/70 dark:bg-chesscom-700/70" />
          <div className="h-32 rounded-xl bg-chesscom-200/70 dark:bg-chesscom-700/70" />
          <div className="h-48 rounded-xl bg-chesscom-200/70 dark:bg-chesscom-700/70" />
        </div>
      </div>
    </div>
  );
}
