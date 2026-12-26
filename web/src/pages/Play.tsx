import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Flag, Lightbulb, Swords, Bot, Users as UsersIcon, Check, X, Loader2, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, Radio, Sparkles, FlipVertical2, ListOrdered, Handshake, Undo2, MoreHorizontal, RefreshCw, ScanSearch, Star, Menu, Clock } from 'lucide-react';
import { motion, AnimatePresence, useDragControls, useReducedMotion } from 'framer-motion';
import { Chess } from 'chess.js';
import ChessBoard from '../components/ChessBoard';
import ClassificationBadge from '../components/ClassificationBadge';
import { CLASS_STYLE, MoveGlyph } from '../lib/classification';
import { useTheme } from '../themes';
import CoachPanel from '../components/CoachPanel';
import type { CoachHintDraft } from '../components/CoachFollowups';
import CapturedPieces from '../components/CapturedPieces';
import PieceEmotionsOverlay from '../components/PieceEmotionsOverlay';
import Spinner from '../components/Spinner';
import CoachCharacter from '../components/CoachCharacter';
import { useAuth } from '../state/auth';
import { useLobby, useLobbyRefresh } from '../state/lobby';
import { fmtClock } from '../lib/utils';
import { PHONE_QUERY, useMediaQuery } from '../lib/useMediaQuery';
import { api } from '../api';
import { ReconnectingSocket, type SocketLike } from '../lib/reconnectingSocket';
import { soundForMove, inferMoveFlagsFromSan, playSound } from '../lib/sounds';
import type { Difficulty, Classification } from '../types';
import { parseFromPosition } from '../lib/fromPosition';
import BotPicker, { BotFace } from '../components/BotPicker';
import { findBot, lastOpponent, rememberOpponent } from '../lib/bots';
import { useGameplay } from '../lib/gameplay';
import { useFocusMode, useImmersive } from '../state/immersive';

const TIME_CONTROLS = ['untimed','bullet','blitz','rapid','classical'] as const;

interface Move { ply: number; san: string; uci: string; classification?: Classification }
interface Position { fen: string; lastFrom?: string; lastTo?: string }

const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

/** A move the player has queued up while the opponent is still thinking. */
interface Premove { uci: string; from: string; to: string; san: string }

// Generous, but not unbounded: past this the queue is fantasy rather than a
// plan, and every queued move multiplies the chance the whole thing is
// discarded when the opponent does something unexpected.
const MAX_PREMOVES = 6;
// Resign takes two taps: the first arms the button for this long, the second resigns.
const RESIGN_CONFIRM_MS = 3000;

/** Hand the turn back to us without a move, so the next premove can be picked
 *  from the same side. En passant can't survive a pass, so it's cleared. */
function passTurn(fen: string): string {
  const parts = fen.split(' ');
  if (parts.length < 4) return fen;
  parts[1] = parts[1] === 'w' ? 'b' : 'w';
  parts[3] = '-';
  return parts.join(' ');
}

/** The position as it would be with every queued move played, always with
 *  `me` to move so the board offers our own pieces. Premoving means acting on
 *  the opponent's clock, so the first thing it does is pass their turn: we are
 *  deliberately planning as if they had done nothing. Stops early if a queued
 *  move stopped being playable — the caller then simply can't queue more. */
function applyPremoves(baseFen: string, list: Premove[], me: 'white' | 'black'): string {
  let fen = baseFen;
  if ((fen.split(' ')[1] === 'w' ? 'white' : 'black') !== me) {
    const passed = passTurn(fen);
    try { new Chess(passed); fen = passed; } catch { return fen; }
  }
  for (const p of list) {
    try {
      const c = new Chess(fen);
      const m = c.move({ from: p.from, to: p.to, promotion: p.uci.slice(4) || undefined });
      if (!m) return fen;
      fen = passTurn(c.fen());
      // A premove that gives check leaves an illegal "and now it's my turn
      // again" position; chess.js rejects it, which ends the queue here.
      new Chess(fen);
    } catch {
      return fen;
    }
  }
  return fen;
}

/** Is this queued move still playable in the position that actually arrived? */
function isLegalIn(fen: string, p: Premove): boolean {
  try {
    const c = new Chess(fen);
    return !!c.move({ from: p.from, to: p.to, promotion: p.uci.slice(4) || undefined });
  } catch {
    return false;
  }
}

interface ServerMsg {
  type: string;
  fen?: string;
  san?: string;
  uci?: string;
  by?: 'user' | 'engine' | 'opponent' | 'white' | 'black';
  // pvp offers
  draw_offer?: 'white' | 'black' | null;
  takeback_request?: 'white' | 'black' | null;
  whiteTimeMs?: number;
  blackTimeMs?: number;
  result?: '1-0' | '0-1' | '1/2-1/2';
  reason?: string;
  game_id?: number;
  best_uci?: string;
  request_id?: number;
  hint_id?: number;
  reply_san?: string | null;
  pv_san?: string[];
  message?: string;
  ply?: number;
  classification?: Classification;
  cp_loss?: number;
  best_san?: string;
  // A game against a scouted player's clone (Scout): who, and — on the
  // clone's moves — how often they played that move here.
  clone?: CloneInfo | null;
  book?: { games: number; total: number } | null;
  // pvp_hello fields
  your_color?: 'white' | 'black';
  opponent?: { user_id: number; display_name: string; online: boolean };
  you?: { user_id: number; display_name: string };
  time_control?: string;
  history?: string[];
  /** Bot game from a position: the FEN it started from. */
  start_fen?: string | null;
  turn?: 'w' | 'b';
  // preview_result fields
  ok?: boolean;
  eval_after_cp?: number;
  // opponent_status
  online?: boolean;
}

interface CloneInfo { id: number; username: string; rating: number | null }

interface ResumableBot {
  opponent?: { id: number; username: string } | null;
  /** An engine level or the id of a bot (lib/bots.ts). */
  difficulty: string;
  user_color: 'white' | 'black';
  time_control: string;
  ply: number;
  updated_at: string;
}
interface ResumablePvp {
  game_id: number;
  opponent: string;
  user_color: 'white' | 'black';
  time_control: string;
  ply: number;
  updated_at: string;
}
interface LiveGames { bot: ResumableBot | null; pvp: ResumablePvp[] }

interface GameResult { result: string; reason: string; gameId?: number }

interface BlunderPreview { uci: string; classification: Classification; cp_loss: number; best_uci: string | null; best_san: string | null; eval_after_cp: number }

export default function Play() {
  const { t } = useTranslation();
  const isDesktop = !useMediaQuery(PHONE_QUERY);
  const { user } = useAuth();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const pvpGameId = Number(params.get('game') ?? 0) || null;
  // /play?clone=ID — set up a game against a scouted player's clone.
  const cloneParam = Number(params.get('clone') ?? 0) || null;
  const colorParam = params.get('color');
  const fromPos = useMemo(() => parseFromPosition(params.get('fen'), params.get('moves'), params.get('color')), [params]);

  const [phase, setPhase] = useState<'setup' | 'playing' | 'over'>('setup');
  // During a game the phone's action bar replaces the app's tab bar.
  useImmersive(phase !== 'setup');
  // On a computer a game hides the sidebar; the button by the board brings it back.
  const [showSidebar, setShowSidebar] = useState(false);
  const gameplay = useGameplay();
  useFocusMode(gameplay.focus_mode && phase !== 'setup' && !showSidebar);
  const [setupTab, setSetupTab] = useState<'bot' | 'friend'>(params.get('tab') === 'friend' ? 'friend' : 'bot');

  const [difficulty, setDifficulty] = useState<string>(lastOpponent);
  const [color, setColor] = useState<'white' | 'black' | 'random'>(
    colorParam === 'black' || colorParam === 'random' ? colorParam : 'white');
  // The clone offered on the setup screen, and the one in the game being played.
  const [cloneSetup, setCloneSetup] = useState<CloneInfo | null>(null);
  const [clone, setClone] = useState<CloneInfo | null>(null);
  const [bookNote, setBookNote] = useState<{ san: string; games: number; total: number } | null>(null);
  // From a position the link suggests your colour; you can still switch it.
  const [fromColor, setFromColor] = useState<'white' | 'black'>('white');
  useEffect(() => { if (fromPos) setFromColor(fromPos.color); }, [fromPos]);
  const [tc, setTc] = useState<typeof TIME_CONTROLS[number]>(
    TIME_CONTROLS.find((k) => k === params.get('tc')) ?? 'untimed');

  const [fen, setFen] = useState(START_FEN);
  const [moves, setMoves] = useState<Move[]>([]);
  // Per-ply positions, used both for the last-move highlight and the rewind UI.
  const [positions, setPositions] = useState<Position[]>([{ fen: START_FEN }]);
  // null = at the live position; otherwise an index into `positions` (read-only browse mode).
  const [browseIndex, setBrowseIndex] = useState<number | null>(null);
  const [userColor, setUserColor] = useState<'white' | 'black'>('white');
  // Board flip + the phone-only moves sheet (see the sticky bottom bar).
  const [flipped, setFlipped] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  // True between the first and second tap on Resign, so one stray tap can't end the game.
  const [resignArmed, setResignArmed] = useState(false);
  const reduceMotion = useReducedMotion();
  const sheetDragControls = useDragControls();
  const movesTouchStartY = useRef<number | null>(null);
  // PvP negotiation state: who has a standing offer, from my point of view.
  type Offer = 'me' | 'them' | null;
  const [drawOffer, setDrawOffer] = useState<Offer>(null);
  const [takeback, setTakeback] = useState<Offer>(null);
  const [rematch, setRematch] = useState<Offer>(null);
  const [rematchDeclined, setRematchDeclined] = useState(false);
  const userColorRef = useRef<'white' | 'black'>('white');
  useEffect(() => { userColorRef.current = userColor; }, [userColor]);
  const homeSide = gameplay.white_bottom ? 'white' : userColor;
  const orientation: 'white' | 'black' = flipped ? (homeSide === 'white' ? 'black' : 'white') : homeSide;
  // Settings → Gameplay → Confirm each move: the move on the board, not sent yet.
  const [confirming, setConfirming] = useState<string | null>(null);
  const [whiteMs, setWhiteMs] = useState(0);
  const [blackMs, setBlackMs] = useState(0);
  const [result, setResult] = useState<GameResult | null>(null);
  const [coachConfigured, setCoachConfigured] = useState(false);
  const [hint, setHint] = useState<{ from: string; to: string; san?: string; reply?: string | null; hintId?: number; pv?: string[] } | null>(null);
  const [hintDraft, setHintDraft] = useState<CoachHintDraft | null>(null);
  const [hintLoading, setHintLoading] = useState(false);
  const [hintFailed, setHintFailed] = useState(false);
  const [botReady, setBotReady] = useState(false);
  const nextHintRequestId = useRef(0);
  const pendingHintRequestId = useRef<number | null>(null);
  const [opponent, setOpponent] = useState<{ display_name: string; online: boolean } | null>(null);
  const [blunder, setBlunder] = useState<BlunderPreview | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [gameOverDismissed, setGameOverDismissed] = useState(false);
  const [lastClassifiedMove, setLastClassifiedMove] = useState<{ ply: number; san: string; uci: string; classification: Classification; cp_loss: number; best_san: string | null; fen_before: string } | null>(null);
  const [boardArrows, setBoardArrows] = useState<{ orig: string; dest: string; brush: string }[]>([]);
  // Queued premoves, in the order they'll be played. chessground has its own
  // premove but it holds exactly one, so the queue is ours: the board shows the
  // position as if every queued move had been played, with an arrow per move,
  // and each one is validated against reality the moment the opponent moves.
  const [premoves, setPremoves] = useState<Premove[]>([]);
  // handleMessage is installed on the socket once, so it closes over the first
  // render's state. Anything it touches has to come from a ref.
  const premovesRef = useRef<Premove[]>([]);
  premovesRef.current = premoves;
  const [boardKey, setBoardKey] = useState(0);
  const forceBoardSync = () => setBoardKey((k) => k + 1);
  // The move we just played, shown on the board before the server confirms
  // it. Without it the board's position stayed the pre-move one for a round
  // trip, and the next drag (a premove, in bullet) was offered from a
  // position where it was still our turn.
  const [pending, setPending] = useState<{ fen: string; from: string; to: string } | null>(null);
  // uci of our move whose sound already played on the drop; its echo stays quiet.
  const soundedRef = useRef<string | null>(null);

  const tickRef = useRef<number | null>(null);
  const fenBeforeMoveRef = useRef<string>(fen);

  // Connection state. `connected` drives the UI; `connectedRef` is read from
  // the clock tick, which outlives the render it was created in.
  const [connected, setConnected] = useState(true);
  const connectedRef = useRef(true);
  const [live, setLive] = useState<LiveGames | null>(null);
  const resultRef = useRef<GameResult | null>(null);
  const socketRef = useRef<ReconnectingSocket | null>(null);
  function socket(): ReconnectingSocket {
    if (!socketRef.current) {
      socketRef.current = new ReconnectingSocket({
        open: (url) => new WebSocket(url) as unknown as SocketLike,
        // Via refs, so a message arriving after a reconnect never lands in the
        // closure from the render that happened to open the socket.
        onMessage: (ev) => handleMessageRef.current(ev),
        onStatusChange: (up) => {
          setConnected(up);
          connectedRef.current = up;
          if (!up) {
            setBotReady(false);
            clearHint();
          }
        },
      });
    }
    return socketRef.current;
  }

  useEffect(() => {
    if (!cloneParam) { setCloneSetup(null); return; }
    let alive = true;
    api.get<{ opponent: { id: number; username: string }; profile: { rating: number | null } }>(`/api/scout/${cloneParam}`)
      .then((r) => { if (alive) setCloneSetup({ id: r.opponent.id, username: r.opponent.username, rating: r.profile.rating }); })
      .catch(() => { if (alive) setCloneSetup(null); });
    return () => { alive = false; };
  }, [cloneParam]);

  useEffect(() => {
    api.get<{ configured: boolean }>('/api/coach/status')
      .then((s) => setCoachConfigured(s.configured))
      .catch(() => setCoachConfigured(false));
  }, []);

  // Once a bot game is over and saved there is nothing left to hold a socket
  // open for — and the server has already deleted the snapshot, so a
  // reconnect would only find nothing. Not before it's saved, though: closing
  // on the result alone dropped the `game_saved` that used to follow
  // `game_over`, and the card spun on "Saving game…" forever. A PvP socket
  // stays up: rematch is negotiated over it.
  useEffect(() => {
    resultRef.current = result;
    if (result?.gameId && !pvpGameId) socketRef.current?.disconnect();
  }, [result, pvpGameId]);

  // What can I walk back into? Asked on the setup screen, and again whenever we
  // land back on it, so finishing a game doesn't leave a stale "resume" card.
  useEffect(() => {
    if (phase !== 'setup' || pvpGameId) return;
    let alive = true;
    api.get<LiveGames>('/api/games/live')
      .then((l) => { if (alive) setLive(l); })
      .catch(() => { if (alive) setLive(null); });
    return () => { alive = false; };
  }, [phase, pvpGameId]);

  // A phone doesn't tell the page it went to sleep — it just stops running it,
  // and the socket is dead by the time you look again. These three events are
  // what actually fire on the way back, so each one gets an immediate retry
  // rather than waiting out the backoff.
  useEffect(() => {
    function wake() {
      if (document.visibilityState !== 'visible') return;
      socketRef.current?.wake();
    }
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('online', wake);
    window.addEventListener('pageshow', wake);
    return () => {
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('online', wake);
      window.removeEventListener('pageshow', wake);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Leaving the page must not leave a reconnect loop running behind it.
  useEffect(() => () => { socketRef.current?.disconnect(); }, []);

  // PvP: auto-connect when arriving with ?game=ID
  useEffect(() => {
    if (pvpGameId && phase === 'setup') connectPvp(pvpGameId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pvpGameId]);

  // Refresh users + challenges when entering friend tab
  useLobbyRefresh(setupTab === 'friend');

  // Local clock tick during play.
  //
  // Counts real elapsed time instead of assuming the interval fired on
  // schedule. A backgrounded tab throttles timers to once a second or stops
  // them altogether, so "subtract 100ms per tick" drifted badly on exactly the
  // phone case this release is about. The clock also freezes while the socket
  // is down: we have no idea what it's really doing until the server says so,
  // and a display that keeps counting a game you aren't connected to is a lie.
  useEffect(() => {
    if (phase !== 'playing' || tc === 'untimed') return;
    const turn = fen.split(' ')[1] === 'w' ? 'white' : 'black';
    let last = Date.now();
    const id = window.setInterval(() => {
      const now = Date.now();
      const dt = now - last;
      last = now;
      if (!connectedRef.current) return;
      if (turn === 'white') setWhiteMs((m) => Math.max(0, m - dt));
      else setBlackMs((m) => Math.max(0, m - dt));
    }, 100);
    tickRef.current = id;
    return () => { if (tickRef.current) clearInterval(tickRef.current); };
  }, [phase, fen, tc]);

  // Show suggested-move arrow when hint arrives
  useEffect(() => {
    setBoardArrows(hint ? [{ orig: hint.from, dest: hint.to, brush: 'green' }] : []);
  }, [hint]);

  // ---- CONNECTION ----
  //
  // The socket dies whenever a phone sleeps, the browser backgrounds the tab,
  // or the network blinks. Until v7.14.0 `onclose` was literally
  // `/* ignore */`: the game went on looking alive, the clock kept counting
  // down, and nothing you did reached the server ever again. Now the socket
  // reconnects, and the server keeps the game so there is something to
  // reconnect *to*.
  const wsUrl = (gameId: number | null) => {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    return gameId === null
      ? `${proto}://${location.host}/ws/play`
      : `${proto}://${location.host}/ws/play?game=${gameId}`;
  };

  function startBot() {
    if (!cloneSetup) rememberOpponent(difficulty);
    const finalColor = fromPos ? fromColor : color === 'random' ? (Math.random() < 0.5 ? 'white' : 'black') : color;
    setUserColor(finalColor);
    userColorRef.current = finalColor;
    resetGameState();
    setPhase('playing');
    if (fromPos) {
      socket().connect(
        wsUrl(null),
        { type: 'new_game', difficulty, time_control: tc, fen: fromPos.fen, moves: fromPos.moves, color: fromColor },
        { type: 'resume' },
      );
      return;
    }
    // Opening means "new game"; every reconnection after it means "resume" —
    // otherwise coming back from a locked phone would wipe the game and deal a
    // fresh one, which is the bug with extra steps.
    socket().connect(
      wsUrl(null),
      { type: 'new_game', difficulty, color: finalColor, time_control: tc, ...(cloneSetup ? { opponent_model: cloneSetup.id } : {}) },
      { type: 'resume' },
    );
  }

  /** Walk back into the bot game the server kept for us. */
  function resumeBot(from: ResumableBot) {
    setDifficulty(from.difficulty);
    setUserColor(from.user_color);
    userColorRef.current = from.user_color;
    resetGameState();
    setPhase('playing');
    socket().connect(wsUrl(null), { type: 'resume' });
  }

  function connectPvp(gameId: number) {
    resetGameState();
    setPhase('playing');
    // PvP needs no opening message: the server hands the socket its whole
    // state in `pvp_hello`, on the first connection and on every one after.
    socket().connect(wsUrl(gameId), null);
  }

  async function discardBotGame() {
    try { await api.del('/api/games/live/bot'); } catch { /* ignore */ }
    setLive((l) => l ? { ...l, bot: null } : l);
  }

  function clearPremoves() {
    premovesRef.current = [];
    setPremoves([]);
  }

  function resetGameState() {
    resultRef.current = null;
    setBotReady(false);
    setFen(START_FEN);
    clearHint();
    setMoves([]); setResult(null); setLastClassifiedMove(null);
    setOpponent(null); setBoardArrows([]);
    setPositions([{ fen: START_FEN }]);
    setBrowseIndex(null);
    setGameOverDismissed(false);
    setDrawOffer(null); setTakeback(null); setRematch(null); setRematchDeclined(false);
    setMoreOpen(false); setSheetOpen(false);
    setPending(null);
    setBookNote(null);
    clearPremoves();
  }

  /** Rebuild the per-ply position list + move list from a SAN history. Used
   *  on (re)connect and after an accepted takeback. */
  function loadHistory(history: string[] | undefined, startFen: string, from?: string | null) {
    if (history && history.length > 0) {
      // A game from a position replays from where it started.
      const replay = new Chess(from ?? undefined);
      const positionsFromHistory: Position[] = [{ fen: replay.fen() }];
      const movesFromHistory: Move[] = [];
      for (let i = 0; i < history.length; i++) {
        const san = history[i]!;
        const m = replay.move(san, { strict: false });
        if (!m) break;
        positionsFromHistory.push({ fen: replay.fen(), lastFrom: m.from, lastTo: m.to });
        movesFromHistory.push({ ply: i + 1, san: m.san, uci: m.from + m.to + (m.promotion ?? '') });
      }
      setPositions(positionsFromHistory);
      setMoves(movesFromHistory);
    } else {
      setPositions([{ fen: startFen }]);
      setMoves([]);
    }
    setBrowseIndex(null);
  }

  const mine = (by: string | undefined): Offer => (by ? (by === userColorRef.current ? 'me' : 'them') : null);

  function handleMessage(ev: MessageEvent) {
    const msg = JSON.parse(ev.data) as ServerMsg;
    switch (msg.type) {
      case 'game_started':
      case 'pvp_hello': {
        if (msg.type === 'game_started') setBotReady(true);
        // A reconnect that lands on a game we already saw finish must not put
        // the result away and hand the board back — the server replays the
        // position either way, and a checkmate is still a checkmate.
        const alreadyOver = !!resultRef.current;
        setPhase(alreadyOver ? 'over' : 'playing');
        const startFen = msg.fen ?? START_FEN;
        setPending(null);
        if (msg.fen) setFen(msg.fen);
        if (msg.your_color) setUserColor(msg.your_color);
        if (msg.opponent) setOpponent({ display_name: msg.opponent.display_name, online: msg.opponent.online });
        setClone(msg.clone ?? null);
        if (msg.whiteTimeMs !== undefined) setWhiteMs(msg.whiteTimeMs);
        if (msg.blackTimeMs !== undefined) setBlackMs(msg.blackTimeMs);
        if (msg.time_control) setTc(msg.time_control as typeof TIME_CONTROLS[number]);
        if (msg.your_color) userColorRef.current = msg.your_color;
        // Rebuild the position list from the SAN history (PvP reconnect can land mid-game).
        loadHistory(msg.history, startFen, msg.start_fen);
        setDrawOffer(mine(msg.draw_offer ?? undefined));
        setTakeback(mine(msg.takeback_request ?? undefined));
        if (!alreadyOver) playSound('game_start');
        break;
      }
      // ---- PvP negotiation ----
      case 'draw_offered':
        setDrawOffer(mine(msg.by));
        if (msg.by !== userColorRef.current) playSound('game_start');
        break;
      case 'draw_declined':
        setDrawOffer(null);
        break;
      case 'takeback_requested':
        setTakeback(mine(msg.by));
        if (msg.by !== userColorRef.current) playSound('game_start');
        break;
      case 'takeback_declined':
        setTakeback(null);
        break;
      case 'takeback_applied': {
        setTakeback(null); setDrawOffer(null); clearPremoves(); setPending(null);
        if (msg.fen) setFen(msg.fen);
        loadHistory(msg.history, msg.fen ?? START_FEN);
        if (msg.whiteTimeMs !== undefined) setWhiteMs(msg.whiteTimeMs);
        if (msg.blackTimeMs !== undefined) setBlackMs(msg.blackTimeMs);
        clearHint(); setLastClassifiedMove(null); setBlunder(null); setPreviewing(false);
        forceBoardSync();
        break;
      }
      case 'rematch_offered':
        setRematch(mine(msg.by));
        setRematchDeclined(false);
        if (msg.by !== userColorRef.current) { setGameOverDismissed(false); playSound('game_start'); }
        break;
      case 'rematch_declined':
        setRematch(null);
        setRematchDeclined(true);
        break;
      case 'rematch_start':
        if (msg.game_id) {
          socketRef.current?.disconnect();
          setPhase('setup');
          resetGameState();
          nav(`/play?game=${msg.game_id}`);
        }
        break;
      case 'opponent_status':
        setOpponent((o) => o ? { ...o, online: !!msg.online } : o);
        break;
      case 'move_made': {
        if (msg.by === 'engine') setBookNote(msg.book && msg.san ? { san: msg.san, ...msg.book } : null);
        setPending(null);
        if (msg.fen) setFen(msg.fen);
        if (msg.san && msg.uci) {
          // Our own move already made its sound when it was dropped.
          if (soundedRef.current === msg.uci) soundedRef.current = null;
          else soundForMove(inferMoveFlagsFromSan(msg.san));
          setMoves((m) => [...m, { ply: m.length + 1, san: msg.san!, uci: msg.uci! }]);
        }
        if (msg.fen && msg.uci) {
          const from = msg.uci.slice(0, 2);
          const to = msg.uci.slice(2, 4);
          setPositions((p) => [...p, { fen: msg.fen!, lastFrom: from, lastTo: to }]);
        }
        if (msg.whiteTimeMs !== undefined) setWhiteMs(msg.whiteTimeMs);
        if (msg.blackTimeMs !== undefined) setBlackMs(msg.blackTimeMs);
        clearHint();
        setDrawOffer(null); setTakeback(null);
        // A move landed — if it's now our turn and we have moves queued, play
        // the next one. It has to be re-checked against the real position:
        // the opponent may have captured the piece, blocked the square, or
        // given check. If it no longer works, the whole queue is dropped —
        // silently keeping some of it is how you lose a game you thought you
        // had planned.
        if (msg.fen && premovesRef.current.length > 0) {
          const nowTurn = msg.fen.split(' ')[1] === 'w' ? 'white' : 'black';
          if (nowTurn === userColorRef.current) {
            const [next, ...rest] = premovesRef.current;
            if (next && isLegalIn(msg.fen, next)) {
              premovesRef.current = rest;
              setPremoves(rest);
              playLocally(msg.fen, next.uci, true);
              commitMove(next.uci);
            } else {
              clearPremoves();
              forceBoardSync();
            }
          }
        }
        break;
      }
      case 'move_classified': {
        if (msg.ply !== undefined && msg.classification) {
          setMoves((m) => m.map((x) => x.ply === msg.ply ? { ...x, classification: msg.classification } : x));
          // For coach: only set lastClassifiedMove if THIS was the user's move (in bot mode, by:'user')
          if (msg.by === 'user') {
            setMoves((m) => {
              const target = m[msg.ply! - 1];
              if (target) {
                setLastClassifiedMove({
                  ply: msg.ply!,
                  san: target.san,
                  uci: target.uci,
                  classification: msg.classification!,
                  cp_loss: msg.cp_loss ?? 0,
                  best_san: msg.best_san ?? null,
                  fen_before: fenBeforeMoveRef.current,
                });
              }
              return m;
            });
          }
        }
        break;
      }
      case 'preview_result': {
        setPreviewing(false);
        if (!msg.ok) { setBlunder(null); setPending(null); forceBoardSync(); break; }
        const cls = msg.classification!;
        // If kid mode AND it's a mistake/blunder/miss, prompt
        if ((cls === 'mistake' || cls === 'blunder' || cls === 'miss') && user?.profile.blunder_warning) {
          setBlunder({
            uci: msg.uci!,
            classification: cls,
            cp_loss: msg.cp_loss ?? 0,
            best_uci: msg.best_uci ?? null,
            best_san: msg.best_san ?? null,
            eval_after_cp: msg.eval_after_cp ?? 0,
          });
        } else {
          // No warning needed — commit the move
          commitMove(msg.uci!);
        }
        break;
      }
      case 'game_over':
        clearHint();
        setBotReady(false);
        clearPremoves();
        setPending(null);
        setPhase('over');
        playSound('game_end');
        if (msg.result) setResult({ result: msg.result, reason: msg.reason ?? '', gameId: msg.game_id });
        break;
      case 'game_saved':
        if (msg.game_id) setResult((r) => r ? { ...r, gameId: msg.game_id } : { result: '?', reason: '?', gameId: msg.game_id });
        break;
      case 'hint':
        if (!pvpGameId && (pendingHintRequestId.current === null || msg.request_id !== pendingHintRequestId.current)) break;
        pendingHintRequestId.current = null;
        setHintLoading(false);
        if (msg.best_uci) {
          setHint({ from: msg.best_uci.slice(0, 2), to: msg.best_uci.slice(2, 4), san: msg.best_san, reply: msg.reply_san, hintId: msg.hint_id, pv: msg.pv_san });
        } else if (!pvpGameId) {
          setHintFailed(true);
        }
        break;
      case 'analysis_ready':
        // PvP analysis is ready — could refresh UI; for now just no-op
        break;
      case 'resume_failed':
        // The stored game is gone or unplayable. Say so and go back to setup
        // rather than leaving someone staring at an empty board.
        socketRef.current?.disconnect();
        setPhase('setup');
        resetGameState();
        setLive((l) => l ? { ...l, bot: null } : l);
        break;
      case 'error':
        // Server rejected something (illegal move etc) — re-sync the board and
        // drop the queue: whatever we thought the position was, it isn't.
        clearPremoves();
        setPending(null); soundedRef.current = null;
        forceBoardSync();
        setPreviewing(false);
        break;
    }
  }

  // The socket is opened once but the handler is rebuilt every render; route
  // messages through a ref so a reconnect never lands in a stale closure.
  const handleMessageRef = useRef(handleMessage);
  useEffect(() => { handleMessageRef.current = handleMessage; });

  /** Board move handler. Plays immediately when it's our turn and nothing is
   *  queued; otherwise adds to the premove queue. */
  function onBoardMove(uci: string) {
    const myTurnNow = boardTurn === userColor && premoves.length === 0;
    if (myTurnNow) {
      if (gameplay.confirm_move) { playLocally(fen, uci, false); setConfirming(uci); }
      else attemptMove(uci);
      return;
    }
    if (!gameplay.premoves || phase !== 'playing' || isBrowsing || blunder || previewing) return;
    const from = uci.slice(0, 2), to = uci.slice(2, 4);
    const promotion = uci.slice(4) || undefined;
    let san = '';
    try {
      const c = new Chess(shadowFen);
      const m = c.move({ from, to, promotion });
      if (!m) return;
      san = m.san;
    } catch { return; }
    const next = [...premoves, { uci, from, to, san }];
    premovesRef.current = next;
    setPremoves(next);
  }

  function attemptMove(uci: string) {
    const enableWarning = !!user?.profile.blunder_warning;
    fenBeforeMoveRef.current = fen;
    if (enableWarning) {
      // Shown, but not sounded: the warning may still take it back.
      playLocally(fen, uci, false);
      setPreviewing(true);
      socket().send({ type: 'preview_move', uci });
    } else {
      playLocally(fen, uci, true);
      commitMove(uci);
    }
  }

  /** Put our move on the board (and play its sound) now, not when the server
   *  echoes it back — `move_made` then only confirms it. */
  function playLocally(baseFen: string, uci: string, sound: boolean) {
    try {
      const c = new Chess(baseFen);
      const m = c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci.slice(4) || undefined });
      if (!m) return;
      if (!pvpGameId) cancelHint();
      setPending({ fen: c.fen(), from: m.from, to: m.to });
      if (sound) { soundForMove(inferMoveFlagsFromSan(m.san)); soundedRef.current = uci; }
    } catch { /* illegal here — the server will say so and the board re-syncs */ }
  }

  function commitMove(uci: string) {
    setBlunder(null);
    socket().send({ type: 'move', uci });
  }

  function confirmMove() {
    if (!confirming) return;
    setConfirming(null);
    attemptMove(confirming);
  }

  function tryAnotherMove() {
    setBlunder(null);
    setConfirming(null);
    setPending(null);
    forceBoardSync(); // roll back the chessground visual to the authoritative FEN
  }

  function resign() { clearHint(); socket().send({ type: 'resign' }); }
  /** First tap arms Resign, second tap (while armed) actually resigns. */
  function handleResignClick() {
    if (gameplay.confirm_resign && !resignArmed) { setResignArmed(true); return; }
    setResignArmed(false);
    resign();
  }
  useEffect(() => {
    if (!resignArmed) return;
    const id = window.setTimeout(() => setResignArmed(false), RESIGN_CONFIRM_MS);
    return () => window.clearTimeout(id);
  }, [resignArmed]);
  // A move or the game ending disarms it, so a stale first tap never carries over.
  useEffect(() => { setResignArmed(false); setConfirming(null); }, [phase, moves.length]);
  // One warning per game when your clock runs low: at 30 s, in bullet at 10 s.
  const lowTimeWarned = useRef(false);
  const myMs = userColor === 'white' ? whiteMs : blackMs;
  useEffect(() => {
    if (phase !== 'playing') { lowTimeWarned.current = false; return; }
    if (tc === 'untimed' || lowTimeWarned.current || myMs <= 0 || myMs > (tc === 'bullet' ? 10_000 : 30_000)) return;
    lowTimeWarned.current = true;
    if (gameplay.low_time_warning) playSound('low_time');
  }, [phase, tc, myMs, gameplay.low_time_warning]);
  const resignLabel = resignArmed ? t('play.resignConfirm') : t('play.resign');
  const sendType = (type: string) => socket().send({ type });
  const offerDraw = () => sendType('offer_draw');
  const acceptDraw = () => sendType('accept_draw');
  const declineDraw = () => sendType('decline_draw');
  const requestTakeback = () => sendType('request_takeback');
  const acceptTakeback = () => sendType('accept_takeback');
  const declineTakeback = () => sendType('decline_takeback');
  const offerRematch = () => sendType('offer_rematch');
  const acceptRematch = () => sendType('accept_rematch');
  const declineRematch = () => sendType('decline_rematch');
  function clearHint() {
    pendingHintRequestId.current = null;
    setHint(null);
    setHintDraft(null);
    setHintLoading(false);
    setHintFailed(false);
  }

  function cancelHint() {
    const requestId = pendingHintRequestId.current;
    if (requestId !== null) socketRef.current?.send({ type: 'cancel_hint', request_id: requestId });
    clearHint();
  }

  function requestHint() {
    if (pvpGameId) {
      setHintLoading(socket().send({ type: 'request_hint' }));
      return;
    }
    if (!canRequestBotHint || pendingHintRequestId.current !== null) return;
    const requestId = ++nextHintRequestId.current;
    const sent = socket().send({ type: 'request_hint', request_id: requestId });
    pendingHintRequestId.current = sent ? requestId : null;
    setHint(null);
    setHintDraft(null);
    setHintLoading(sent);
    setHintFailed(!sent);
  }

  function startSheetDrag(event: React.PointerEvent<HTMLElement>) {
    if (!reduceMotion) sheetDragControls.start(event);
  }

  function handleMovesPointerDown(event: React.PointerEvent<HTMLButtonElement>) {
    if (reduceMotion || event.pointerType === 'mouse') return;
    movesTouchStartY.current = event.clientY;
  }

  function handleMovesPointerUp(event: React.PointerEvent<HTMLButtonElement>) {
    const startY = movesTouchStartY.current;
    movesTouchStartY.current = null;
    if (reduceMotion || startY === null) return;
    if (startY - event.clientY > 48) setSheetOpen(true);
  }

  const turn = fen.split(' ')[1] === 'w' ? 'white' : 'black';
  // Browse / live state
  const liveIndex = positions.length - 1;
  const isBrowsing = browseIndex !== null && browseIndex !== liveIndex;
  const displayedPos = positions[browseIndex ?? liveIndex] ?? positions[0]!;
  // The board shows the queue already played, which is the "trace" — you see
  // where your pieces will be, not just arrows.
  // The board runs on our move already played; the clocks and the rest of the
  // page wait for the server's `fen`.
  const boardFen = pending?.fen ?? fen;
  const boardTurn = boardFen.split(' ')[1] === 'w' ? 'white' : 'black';
  const shadowFen = applyPremoves(boardFen, premoves, userColor);
  const displayedFen = isBrowsing ? displayedPos.fen : shadowFen;
  const displayedLastMove: [string, string] | undefined = pending && !isBrowsing
    ? [pending.from, pending.to]
    : displayedPos.lastFrom && displayedPos.lastTo
      ? [displayedPos.lastFrom, displayedPos.lastTo]
      : undefined;
  // Premoving means the board stays live on the opponent's clock. The shadow
  // position always has us to move, so chessground offers our own pieces.
  const premoveArrows = premoves.map((p) => ({ orig: p.from, dest: p.to, brush: 'yellow' }));
  const shadowTurn = shadowFen.split(' ')[1] === 'w' ? 'white' : 'black';
  // Only offer more premoves while the shadow still has us to move — a queued
  // move that gives check leaves a position chess.js won't continue from, and
  // guessing past that point is fiction.
  const canQueueMore = gameplay.premoves && shadowTurn === userColor && premoves.length < MAX_PREMOVES;
  const movable = phase === 'playing' && !blunder && !previewing && !confirming && !isBrowsing
    && (boardTurn === userColor ? true : canQueueMore);
  const canRequestBotHint = phase === 'playing' && botReady && connected && turn === userColor && !isBrowsing && !pending;
  // Game Review records a hint only once it is on screen for the live position;
  // a reply cleared by a move or a browse before React commits it never counts.
  const shownHintId = !pvpGameId && canRequestBotHint ? hint?.hintId : undefined;
  useEffect(() => {
    if (shownHintId !== undefined) socketRef.current?.send({ type: 'hint_shown', hint_id: shownHintId });
  }, [shownHintId]);
  function browseTo(index: number) {
    if (!pvpGameId && index < liveIndex && index !== browseIndex) cancelHint();
    setBrowseIndex(index < liveIndex ? index : null);
  }
  const goToLive = () => setBrowseIndex(null);
  const stepBack = () => browseTo(Math.max(0, (browseIndex ?? liveIndex) - 1));
  const stepForward = () => browseTo((browseIndex ?? liveIndex) + 1);

  // Keyboard nav for the browse rewind (skip when typing in inputs)
  useEffect(() => {
    if (phase !== 'playing') return;
    function onKey(e: KeyboardEvent) {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'ArrowLeft') { e.preventDefault(); stepBack(); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); stepForward(); }
      else if (e.key === 'Home') { e.preventDefault(); browseTo(0); }
      else if (e.key === 'End') { e.preventDefault(); goToLive(); }
      else if (e.key === 'Escape' && premovesRef.current.length > 0) {
        e.preventDefault(); clearPremoves(); forceBoardSync();
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, liveIndex]);

  // ---- SETUP screen ----
  if (phase === 'setup' && !pvpGameId) {
    return (
      <div className="flex justify-center gap-6 lg:h-[calc(100vh-2.75rem)] lg:min-h-[26rem]">
        {/* As on chess.com: the board you are about to play on, and the choices beside it. */}
        {isDesktop && (
          <div className="flex min-w-0 max-w-[calc(100vh-11rem)] flex-1 flex-col justify-center">
            <SetupPlayer name={cloneSetup && !fromPos ? cloneSetup.username : setupTab === 'friend' ? t('play.tabFriend') : opponentName(difficulty, t)}>
              {setupTab === 'friend' ? <UsersIcon className="h-5 w-5" /> : <BotFace bot={cloneSetup && !fromPos ? null : findBot(difficulty)} className="h-8 w-8 text-xl" />}
            </SetupPlayer>
            <div className={`board-theme-${user?.profile.board_theme ?? 'green'}`} data-testid="setup-board">
              <ChessBoard fen={fromPos?.at ?? START_FEN} orientation={fromPos ? fromColor : color === 'black' ? 'black' : 'white'} movable={false} />
            </div>
            <SetupPlayer name={user?.profile.display_name ?? ''}>{user?.profile.avatar_emoji ?? '♟'}</SetupPlayer>
          </div>
        )}
        <div className="flex w-full max-w-3xl flex-col gap-4 lg:max-w-[460px] lg:shrink-0 lg:gap-0 lg:overflow-hidden lg:rounded-lg lg:bg-white lg:shadow-soft lg:dark:bg-chesscom-800 lg:dark:shadow-none">
        <header className="lg:hidden">
          <h1 className="page-h1">{t('play.newGame')}</h1>
          <p className="page-sub">{t('play.subtitle')}</p>
        </header>
        <div className="grid shrink-0 grid-cols-3 gap-2 lg:gap-0">
          <TabButton active={setupTab === 'bot'} onClick={() => setSetupTab('bot')} icon={Bot}>{t('play.tabBot')}</TabButton>
          <TabButton active={setupTab === 'friend'} onClick={() => setSetupTab('friend')} icon={UsersIcon}>{t('play.tabFriend')}</TabButton>
          <TabButton active={false} onClick={() => nav('/scout')} icon={ScanSearch}>{t('scout.nav')}</TabButton>
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-4 lg:overflow-y-auto lg:p-4">
        {/* Games you walked away from. Before v7.14.0 there was no way back into
            one at all — a bot game was simply destroyed, and a friend game could
            only be reached if you still had its URL. */}
        {live && (live.bot || live.pvp.length > 0) && (
          <div className="card space-y-3 p-4 sm:p-5 lg:bg-chesscom-100 lg:p-3 lg:dark:bg-chesscom-900/60">
            <div className="label">{t('play.resume.title', { defaultValue: 'Continue where you left off' })}</div>
            {live.bot && (
              <div className="flex flex-wrap items-center gap-3">
                <Bot className="h-5 w-5 shrink-0 text-chesscom-500" />
                <div className="min-w-0 flex-1 text-sm">
                  <div className="font-medium">
                    {live.bot.opponent
                      ? t('play.resume.clone', { name: live.bot.opponent.username })
                      : t('play.resume.bot', {
                        difficulty: opponentName(live.bot.difficulty, t),
                        defaultValue: 'Against {{difficulty}}',
                      })}
                  </div>
                  <div className="text-xs text-ink-500">
                    {t('play.resume.detail', {
                      moves: Math.ceil(live.bot.ply / 2),
                      color: t(`play.${live.bot.user_color}`),
                      defaultValue: '{{moves}} moves in, you are {{color}}',
                    })}
                  </div>
                </div>
                <button onClick={() => resumeBot(live.bot!)} className="btn-primary shrink-0">
                  <Swords className="h-4 w-4" />{t('play.resume.action', { defaultValue: 'Resume' })}
                </button>
                <button onClick={discardBotGame} className="btn-ghost shrink-0 text-xs text-ink-500">
                  {t('play.resume.discard', { defaultValue: 'Discard' })}
                </button>
              </div>
            )}
            {live.pvp.map((g) => (
              <div key={g.game_id} className="flex flex-wrap items-center gap-3">
                <UsersIcon className="h-5 w-5 shrink-0 text-chesscom-500" />
                <div className="min-w-0 flex-1 text-sm">
                  <div className="truncate font-medium">{g.opponent}</div>
                  <div className="text-xs text-ink-500">
                    {t('play.resume.detail', {
                      moves: Math.ceil(g.ply / 2),
                      color: t(`play.${g.user_color}`),
                      defaultValue: '{{moves}} moves in, you are {{color}}',
                    })}
                  </div>
                </div>
                <button onClick={() => nav(`/play?game=${g.game_id}`)} className="btn-primary shrink-0">
                  <Swords className="h-4 w-4" />{t('play.resume.action', { defaultValue: 'Resume' })}
                </button>
              </div>
            ))}
          </div>
        )}

        {setupTab === 'bot' && fromPos && (
          <div className="card flex flex-col gap-4 p-4 sm:flex-row sm:items-center sm:p-5">
            <div className={`w-40 shrink-0 self-center lg:hidden board-theme-${user?.profile.board_theme ?? 'green'}`}>
              <ChessBoard fen={fromPos.at} orientation={fromColor} movable={false} />
            </div>
            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="text-sm font-semibold">{t('play.fromPosition.title')}</div>
              <p className="text-xs text-chesscom-500">{t('play.fromPosition.desc', { color: t(`play.${fromColor}`) })}</p>
              <button onClick={() => nav('/play')} className="btn-ghost px-0 text-xs text-chesscom-500">{t('play.fromPosition.normal')}</button>
            </div>
          </div>
        )}

        {setupTab === 'bot' && (
          <div className="card space-y-6 p-5 sm:p-6 lg:space-y-5 lg:border-0 lg:bg-transparent lg:p-0 lg:shadow-none">
            {cloneSetup && !fromPos ? (
              <div>
                <div className="label mb-2">{t('play.clone.title')}</div>
                <div className="flex flex-wrap items-center gap-3 rounded-md border border-green-500 bg-green-500/10 p-3">
                  <ScanSearch className="h-5 w-5 shrink-0 text-green-600" />
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-semibold">
                      {t('play.clone.label', { name: cloneSetup.username })}
                      {cloneSetup.rating !== null && <span className="ms-2 font-mono text-xs text-chesscom-500">{cloneSetup.rating}</span>}
                    </div>
                    <div className="mt-1 text-xs text-chesscom-500">{t('play.clone.desc', { name: cloneSetup.username })}</div>
                  </div>
                  <button onClick={() => nav('/play')} className="btn-ghost shrink-0 text-xs">{t('play.clone.normalBot')}</button>
                </div>
              </div>
            ) : (
            <div>
              <BotPicker value={difficulty} onPick={setDifficulty} />
              {!fromPos && (
                <Link to="/scout" className="btn-ghost mt-2 text-xs lg:hidden">
                  <ScanSearch className="h-4 w-4" /> {t('play.clone.scout')}
                </Link>
              )}
            </div>
            )}
          </div>
        )}

        {setupTab === 'friend' && <FriendTab onChallengeAccepted={(gid) => connectPvp(gid)} />}
        </div>
        {/* Always in reach: under the panel's choices, and on a phone above the tab bar. */}
        {setupTab === 'bot' && (
          <div className="sticky bottom-[calc(4.75rem+env(safe-area-inset-bottom))] z-10 shrink-0 lg:static lg:p-4 lg:pt-2">
            <div className="mb-3 flex items-center gap-2 rounded-md bg-white p-1 lg:bg-transparent lg:p-0 dark:bg-chesscom-800 lg:dark:bg-transparent">
              <label className="relative min-w-0 flex-1">
                <span className="sr-only">{t('play.timeControl')}</span>
                <Clock className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-chesscom-500" />
                <select value={tc} onChange={(e) => setTc(e.target.value as typeof tc)} className="h-11 w-full cursor-pointer appearance-none rounded-md border-0 bg-chesscom-100 pe-3 ps-9 text-sm font-bold dark:bg-white/[0.08] dark:[&>option]:bg-chesscom-800">
                  {TIME_CONTROLS.map((k) => <option key={k} value={k}>{t(`play.tc.${k}`)}</option>)}
                </select>
              </label>
              {(fromPos ? (['white', 'black'] as const) : (['white', 'random', 'black'] as const)).map((c) => {
                const on = (fromPos ? fromColor : color) === c;
                return (
                  <button key={c} type="button" onClick={() => (fromPos ? setFromColor(c as 'white' | 'black') : setColor(c))} aria-pressed={on} aria-label={t(`play.${c}`)} title={t(`play.${c}`)}
                    className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-md border-2 text-xl font-extrabold ${on ? 'border-green-400' : 'border-transparent opacity-80 hover:opacity-100'}
                      ${c === 'white' ? 'bg-white text-[#312e2b] ring-1 ring-black/10' : c === 'black' ? 'bg-[#262421] text-white' : 'bg-[linear-gradient(90deg,#fff_50%,#262421_50%)] bg-origin-border text-[#8b8987]'}`}>
                    {c === 'random' ? <span className="text-white mix-blend-difference">?</span> : <span aria-hidden>{c === 'white' ? '♔' : '♚'}</span>}
                  </button>
                );
              })}
            </div>
            <button onClick={startBot} className="btn-primary h-14 w-full text-xl"><Swords className="h-5 w-5" />{t('play.start')}</button>
          </div>
        )}
        </div>
      </div>
    );
  }

  if (phase === 'setup' && pvpGameId) {
    return (
      <div className="mx-auto max-w-md py-12 text-center">
        <Spinner size="lg" label={t('play.connecting')} />
      </div>
    );
  }

  // ---- PLAYING / OVER ----
  const showAlwaysCoach = user?.profile.coach_behavior === 'always_on_pedagogical' && coachConfigured;
  const lastMoveOnBoard = moves.length > 0 ? moves[moves.length - 1] : null;
  const lastMoveDestSquare = lastMoveOnBoard?.uci?.slice(2, 4);

  // Coach context: explain user's last classified move if available, else give a hint
  const moveSans = moves.map((m) => m.san);
  const coachReq = lastClassifiedMove ? () => ({
    url: '/api/coach/explain',
    body: {
      fen: lastClassifiedMove.fen_before,
      player: ((lastClassifiedMove.ply % 2) === 1 ? 'White' : 'Black'),
      played_san: lastClassifiedMove.san,
      best_san: lastClassifiedMove.best_san,
      classification: lastClassifiedMove.classification,
      cp_loss: lastClassifiedMove.cp_loss,
      pv_san: [],
      history: moveSans.slice(0, lastClassifiedMove.ply - 1),
      user_perspective: true,
    },
  }) : (turn === userColor && coachConfigured ? () => ({
    url: '/api/coach/hint',
    body: { fen, history: moveSans },
  }) : null);

  const oppLabel = opponent ? opponent.display_name
    : clone ? t('play.clone.label', { name: clone.username })
    : pvpGameId ? (userColor === 'white' ? t('play.black') : t('play.white'))
    : findBot(difficulty)?.name ?? t(`play.diff.${difficulty}`);
  const oppBot = pvpGameId || clone ? null : findBot(difficulty);
  const isPvP = !!pvpGameId;
  const oppDisconnected = isPvP && opponent && !opponent.online;
  const hintDisabled = hintLoading || (isPvP ? isBrowsing : !canRequestBotHint);
  const hintStatus = hintLoading ? t('play.hintPending')
    : hintFailed ? t('play.hintFailed')
    : hint?.san && hint.reply ? t('play.hintLine', { move: hint.san, reply: hint.reply })
    : hint?.san ? t('play.hintMove', { move: hint.san }) : null;
  const hintDiscussion = !isPvP && canRequestBotHint && coachConfigured && hint?.san ? {
    fen,
    pv_san: hint.pv ?? (hint.reply ? [hint.san, hint.reply] : [hint.san]),
  } : null;
  const activeHintDraft = hintDiscussion ? hintDraft : null;
  const autoCoach = showAlwaysCoach ? coachReq : null;
  const hintSummary = (
    <>
      <span role="status">{hintStatus}</span>
      {hintDiscussion && (
        <button
          type="button"
          className="btn-ghost text-xs"
          onClick={() => setHintDraft(hintDiscussion)}
        >
          <Sparkles className="h-3.5 w-3.5" />
          {t('coach.followup.askAboutHint')}
        </button>
      )}
    </>
  );

  const statusNode = isBrowsing ? <span className="font-medium text-amber-600">{t('play.browsingPast')}</span>
    : previewing ? <Spinner inline label={t('play.checking')} />
    : turn === userColor ? <span className="font-semibold text-accent-600 dark:text-green-400">{t('play.yourTurn')}</span>
    : <span className="text-ink-500">{t('play.thinking')}</span>;

  const noticesNode = (
    <>
      {/* Say it plainly rather than letting a dead socket look like a live
          game. The clock is frozen behind this and the game is safe on the
          server — which is the reassurance worth giving. */}
      {!connected && phase === 'playing' && (
        <div className="mb-2 flex items-center gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-700 dark:text-amber-300">
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
          {t('play.reconnecting', { defaultValue: 'Reconnecting… your game is saved.' })}
        </div>
      )}
      {oppDisconnected && (
        <div className="mb-2 flex items-center gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-700 dark:text-amber-300">
          <span className="inline-flex h-2 w-2 animate-pulse rounded-full bg-amber-500" />
          {t('play.opponentGone', { name: opponent?.display_name ?? '' })}
        </div>
      )}
      {isPvP && (drawOffer === 'them' || takeback === 'them' || (rematch === 'them' && phase === 'over')) && (
        <div className="mb-2 flex flex-wrap items-center gap-2 rounded-xl border border-accent-500/40 bg-accent-500/10 px-3 py-2 text-sm">
          <span className="min-w-0 flex-1">
            {drawOffer === 'them' ? t('play.drawOfferedBy', { name: oppLabel })
              : takeback === 'them' ? t('play.takebackRequestedBy', { name: oppLabel })
              : t('play.rematchOfferedBy', { name: oppLabel })}
          </span>
          <button onClick={drawOffer === 'them' ? acceptDraw : takeback === 'them' ? acceptTakeback : acceptRematch} className="btn-primary h-9 px-3 text-sm"><Check className="h-4 w-4" />{t('challenge.accept')}</button>
          <button onClick={drawOffer === 'them' ? declineDraw : takeback === 'them' ? declineTakeback : declineRematch} className="btn-secondary h-9 px-3 text-sm"><X className="h-4 w-4" />{t('challenge.decline')}</button>
        </div>
      )}
      {isPvP && phase === 'playing' && (drawOffer === 'me' || takeback === 'me') && (
        <div className="mb-2 flex items-center gap-2 rounded-xl border border-ink-200 bg-ink-50 px-3 py-2 text-sm text-ink-500 dark:border-ink-700 dark:bg-ink-800/60">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          {drawOffer === 'me' ? t('play.drawOffered', { name: oppLabel }) : t('play.takebackRequested')}
        </div>
      )}
    </>
  );
  const premovesNode = (
    <>
      {confirming && (
        <div className="mt-2 flex gap-2">
          <button onClick={confirmMove} className="btn-primary h-11 flex-1"><Check className="h-5 w-5" />{t('play.confirmMove')}</button>
          <button onClick={tryAnotherMove} className="btn-secondary h-11 px-4" aria-label={t('common.cancel')} title={t('common.cancel')}><X className="h-5 w-5" /></button>
        </div>
      )}
      {phase === 'playing' && clone && bookNote && (
        <div className="mt-2 text-center text-xs text-chesscom-500">
          {t('play.clone.book', { name: clone.username, san: bookNote.san, games: bookNote.games, total: bookNote.total })}
        </div>
      )}

      {premoves.length > 0 && (
        <div className="mt-2 flex items-center justify-center gap-2">
          <button
            onClick={() => { clearPremoves(); forceBoardSync(); }}
            className="flex items-center gap-2 rounded-full border border-gold-500/50 bg-gold-500/15 px-3 py-1 text-xs font-medium text-chesscom-800 hover:bg-gold-500/25 dark:text-chesscom-100"
            title={t('play.premoveClear', { defaultValue: 'Cancel premoves (Esc)' })}
          >
            <span className="font-mono">{premoves.map((p) => p.san).join(' → ')}</span>
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </>
  );
  // On a computer the players and their clocks have a column left of the board.
  const oppColor = userColor === 'white' ? 'black' : 'white';
  const sidePlayer = (side: 'white' | 'black', name: string, avatar: React.ReactNode) => (
    <div className="flex flex-col items-center gap-2 text-center">
      <span className="flex h-20 w-20 items-center justify-center rounded bg-black/10 text-5xl leading-none dark:bg-black/30 xl:h-24 xl:w-24">{avatar}</span>
      <span className="w-full truncate text-base font-bold">{name}</span>
      <CapturedPieces fen={fen} side={side} />
    </div>
  );
  // Whoever's pieces are at the bottom of the board is at the bottom beside it too.
  const topColor = orientation === 'white' ? 'black' : 'white';
  const nameOf = (side: 'white' | 'black') => (side === oppColor ? oppLabel : user?.profile.display_name ?? t(`play.${side}`));
  const player = (side: 'white' | 'black') => (side === oppColor
    ? sidePlayer(oppColor, oppLabel, isPvP ? '♟' : <BotFace bot={oppBot} className="h-full w-full text-6xl" />)
    : sidePlayer(userColor, nameOf(userColor), user?.profile.avatar_emoji ?? '♟'));
  const timeOf = (side: 'white' | 'black') => (side === 'white' ? whiteMs : blackMs);
  const sideClock = (side: 'white' | 'black') => tc !== 'untimed' && <SideClock color={side} timeMs={timeOf(side)} active={phase === 'playing' && turn === side} />;
  const topClock = <ClockBar timeMs={timeOf(topColor)} active={turn === topColor} label={nameOf(topColor)} flip />;
  const bottomClock = <ClockBar timeMs={timeOf(orientation)} active={turn === orientation} label={nameOf(orientation)} />;
  const topCaptured = <div className="my-1"><CapturedPieces fen={fen} side={topColor} /></div>;
  const bottomCaptured = <div className="my-1"><CapturedPieces fen={fen} side={orientation} /></div>;

  return (
    <div className="pb-24 lg:pb-0">
      {/* On lg+ the board is as large as in Game Review: the height of the
          window, with the clocks, coach, moves and buttons in the rail beside it.
          On a phone the clocks sit above and below a full-width board. */}
      <div className="flex flex-col gap-4 lg:h-[calc(100vh-2.75rem)] lg:min-h-[26rem] lg:flex-row">
        {isDesktop && (
          <div className="flex w-[130px] shrink-0 flex-col justify-between xl:w-[190px]" data-testid="players-column">
            <div>
              {gameplay.focus_mode && <button onClick={() => setShowSidebar((v) => !v)} className="btn-ghost mb-2 h-9 w-9 p-0" title={t('common.menu', { defaultValue: 'Menu' })} aria-label={t('common.menu', { defaultValue: 'Menu' })} aria-pressed={showSidebar}>
                <Menu className="h-5 w-5" />
              </button>}
              {player(topColor)}
            </div>
            <div className="mx-auto w-full max-w-[140px] space-y-4 text-center text-sm">
              {sideClock(topColor)}
              {phase === 'playing' && <div>{statusNode}</div>}
              {sideClock(orientation)}
            </div>
            {player(orientation)}
          </div>
        )}
        <div className="w-full min-w-0 lg:flex-1">
          {!isDesktop && <>{topClock}{noticesNode}{topCaptured}</>}
          <div className="my-2 flex justify-center lg:my-0">
            <div
              className={`relative aspect-square w-full min-w-0 board-theme-${user?.profile.board_theme ?? 'wood'} lg:max-w-[calc(100vh-2.75rem)]`}
            >
              <ChessBoard
                fen={displayedFen}
                orientation={orientation}
                movable={movable}
                turnColor={movable ? userColor : turn}
                onMove={onBoardMove}
                lastMove={displayedLastMove as never}
                arrows={isBrowsing ? [] : ([...boardArrows, ...premoveArrows] as never[])}
                resetKey={boardKey}
                autoQueen={gameplay.auto_queen}
              />
              {/* Living pieces (kid mode) — emoji moods over each of the
                  viewer's pieces. Gated on profile flag + audience='kid' so
                  it only activates for accounts set up for kids. Hidden
                  during browse mode to avoid confusing "are these the moods
                  for past-position or current?". */}
              {user?.profile.audience === 'kid' && user?.profile.kid_piece_emotions && !isBrowsing && (
                <PieceEmotionsOverlay
                  fen={displayedFen}
                  viewerColor={userColor}
                  orientation={orientation}
                />
              )}
              {/* Classification badge for the last classified user move (bot mode only).
                  Hidden while browsing past positions. */}
              {!isBrowsing && lastClassifiedMove && lastMoveDestSquare === lastClassifiedMove.uci.slice(2, 4) && (
                <ClassificationBadge classification={lastClassifiedMove.classification} square={lastClassifiedMove.uci.slice(2, 4)} orientation={orientation} />
              )}
              {/* Subtle "browsing past position" overlay tag */}
              {isBrowsing && (
                <div className="pointer-events-none absolute left-1/2 top-3 z-20 -translate-x-1/2 rounded-full bg-amber-500/90 px-3 py-1 text-xs font-semibold text-white shadow-lift">
                  {t('play.browsingPast')}
                </div>
              )}
            </div>
          </div>
          {!isDesktop && (
            <>
              {bottomCaptured}
              {bottomClock}
              {/* One-line status under the board; everything else lives in the sticky bar. */}
              {phase === 'playing' && <div className="mt-2 text-center text-sm">{statusNode}</div>}
              {premovesNode}
            </>
          )}
        </div>

        {/* SIDE PANEL — on phones the move list moves into the bottom sheet;
            the coach and the post-game pill stay in the flow. */}
        <div className="flex min-h-0 flex-col gap-3 lg:w-[330px] lg:shrink-0 lg:overflow-y-auto lg:pr-1 xl:w-[380px]">
          {isDesktop && noticesNode}

          {(autoCoach || activeHintDraft) && (
            <CoachPanel
              systemConfigured={coachConfigured}
              request={autoCoach}
              autoPlay={!!autoCoach}
              hintDraft={activeHintDraft}
              fitViewport
              triggerKey={`${lastClassifiedMove?.ply ?? 'h'}-${moves.length}`}
              debounceMs={500}
            />
          )}

          {isDesktop && (
            <div className="card min-h-[7rem] flex-1 overflow-auto p-4">
              <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-chesscom-500">{t('review.moves')}</h3>
              <MovesList moves={moves} />
            </div>
          )}

          {/* Compact pill in side panel after the user dismisses the modal — lets
              them re-open it later without having to leave the page. */}
          <AnimatePresence>
            {phase === 'over' && result && gameOverDismissed && (
              <motion.button
                initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}
                onClick={() => setGameOverDismissed(false)}
                className="card-hover w-full p-3 text-left"
              >
                <div className="flex items-center justify-between gap-3 text-sm">
                  <span className="font-semibold">
                    {result.result === '1/2-1/2' ? `½ ½ ${t('play.result.draw')}`
                      : (result.result === '1-0' && userColor === 'white') || (result.result === '0-1' && userColor === 'black') ? `🏆 ${t('play.result.win')}`
                      : `🤝 ${t('play.result.loss')}`}
                  </span>
                  <span className="text-xs text-ink-500">{t('play.showResult')}</span>
                </div>
              </motion.button>
            )}
          </AnimatePresence>

          {isDesktop && (
            <div className="shrink-0 space-y-2">
              {premovesNode}
              {/* Rewind nav — visible once at least one move has been played */}
              {phase !== 'setup' && positions.length > 1 && (
                <div className="flex items-center justify-center gap-1.5 sm:gap-2" dir="ltr">
                  <button onClick={() => browseTo(0)} disabled={(browseIndex ?? liveIndex) === 0} className="btn-secondary h-10 w-10 p-0 sm:h-11 sm:w-11" title={t('play.rewindFirst')}><ChevronsLeft className="h-5 w-5" /></button>
                  <button onClick={stepBack} disabled={(browseIndex ?? liveIndex) === 0} className="btn-secondary h-10 w-10 p-0 sm:h-11 sm:w-11" title={t('play.rewindPrev')}><ChevronLeft className="h-5 w-5" /></button>
                  <div className="flex h-10 min-w-[5rem] items-center justify-center rounded-xl bg-ink-100 px-3 font-mono text-sm tabular-nums dark:bg-ink-800 sm:h-11 sm:min-w-[5.5rem]">
                    {(browseIndex ?? liveIndex)} / {liveIndex}
                  </div>
                  <button onClick={stepForward} disabled={!isBrowsing} className="btn-secondary h-10 w-10 p-0 sm:h-11 sm:w-11" title={t('play.rewindNext')}><ChevronRight className="h-5 w-5" /></button>
                  <button onClick={goToLive} disabled={!isBrowsing} className={`h-10 px-3 text-sm sm:h-11 sm:px-4 ${isBrowsing ? 'btn-primary' : 'btn-secondary'}`} title={t('play.rewindLive')}>
                    {isBrowsing ? <><Radio className="h-4 w-4" />{t('play.rewindLive')}</> : <ChevronsRight className="h-5 w-5" />}
                  </button>
                </div>
              )}
              {phase === 'playing' && (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  {/* Resign sits on the far left, away from Hint, which gets pressed constantly. */}
                  <div className="flex items-center gap-3">
                    <button onClick={handleResignClick} className="btn-danger h-11 px-3 text-sm sm:px-4" aria-live="polite"><Flag className="h-4 w-4" />{resignLabel}</button>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button onClick={() => setFlipped((f) => !f)} className="btn-secondary h-11 px-3 text-sm sm:px-4" title={t('play.flip', { defaultValue: 'Flip board' })}>
                      <FlipVertical2 className="h-4 w-4" />
                    </button>
                    {isPvP && (
                      <>
                        <button onClick={offerDraw} disabled={drawOffer !== null} className="btn-secondary h-11 px-3 text-sm sm:px-4" title={t('play.offerDraw')}>
                          <Handshake className="h-4 w-4" />{t('play.offerDraw')}
                        </button>
                        <button onClick={requestTakeback} disabled={takeback !== null || moves.length === 0} className="btn-secondary h-11 px-3 text-sm sm:px-4" title={t('play.takeback')}>
                          <Undo2 className="h-4 w-4" />{t('play.takeback')}
                        </button>
                      </>
                    )}
                    <button onClick={requestHint} disabled={hintDisabled} aria-busy={hintLoading} className="btn-secondary h-11 px-3 text-sm sm:px-4">
                      {hintLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Lightbulb className="h-4 w-4" />}
                      {t('play.hint')}
                    </button>
                  </div>
                </div>
              )}
              {!isPvP && phase === 'playing' && <div className="flex flex-wrap items-center justify-end gap-x-2 text-sm">{hintSummary}</div>}
            </div>
          )}
        </div>
      </div>

      {/* PHONE ACTION BAR — sticky, safe-area aware. Holds everything a
          thumb needs mid-game so the board can take the full width above. */}
      {phase !== 'setup' && (
        <div className="fixed inset-x-0 bottom-0 z-40 border-t border-ink-200 bg-white/95 backdrop-blur dark:border-ink-700 dark:bg-ink-900/95 lg:hidden"
             style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}>
          {!isPvP && phase === 'playing' && (
            <div className={hintStatus ? 'flex flex-wrap items-center justify-center gap-x-2 px-2 pt-2 text-sm' : undefined}>{hintSummary}</div>
          )}
          <div className="mx-auto flex max-w-7xl items-center gap-1.5 px-2 py-2">
            <button onClick={stepBack} disabled={(browseIndex ?? liveIndex) === 0} className="btn-secondary h-11 w-11 shrink-0 p-0" title={t('play.rewindPrev')}><ChevronLeft className="h-5 w-5" /></button>
            <button onClick={isBrowsing ? stepForward : goToLive} disabled={!isBrowsing} className={`h-11 w-11 shrink-0 p-0 ${isBrowsing ? 'btn-primary' : 'btn-secondary'}`} title={isBrowsing ? t('play.rewindNext') : t('play.rewindLive')}>
              {isBrowsing ? <ChevronRight className="h-5 w-5" /> : <Radio className="h-4 w-4" />}
            </button>
            <button
              onClick={() => setSheetOpen(true)}
              onPointerDown={handleMovesPointerDown}
              onPointerUp={handleMovesPointerUp}
              onPointerCancel={() => { movesTouchStartY.current = null; }}
              className="btn-secondary h-11 min-w-0 flex-1 px-2 text-sm"
              title={reduceMotion ? undefined : t('play.swipeMoves', { defaultValue: 'Swipe up to open moves' })}
            >
              <ListOrdered className="h-4 w-4 shrink-0" />
              <span className="truncate">{t('review.moves')}</span>
              <span className="ml-1 rounded-full bg-ink-100 px-1.5 text-[11px] tabular-nums dark:bg-ink-800">{moves.length}</span>
            </button>
            {phase === 'playing' && (
              <button onClick={requestHint} disabled={hintDisabled} aria-busy={hintLoading} className="btn-secondary h-11 w-11 shrink-0 p-0" title={t('play.hint')}>
                {hintLoading ? <Loader2 className="h-5 w-5 animate-spin" /> : <Lightbulb className="h-5 w-5" />}
              </button>
            )}
            {isPvP && phase === 'playing' ? (
              <div className="relative shrink-0">
                <button onClick={() => setMoreOpen((o) => !o)} className="btn-secondary h-11 w-11 p-0" title={t('play.more', { defaultValue: 'More' })}><MoreHorizontal className="h-5 w-5" /></button>
                {moreOpen && (
                  <>
                    <div className="fixed inset-0 z-[41]" onClick={() => setMoreOpen(false)} />
                    <div className="absolute bottom-full right-0 z-[42] mb-2 w-52 space-y-1 rounded-xl border border-ink-200 bg-white p-1.5 shadow-lift dark:border-ink-700 dark:bg-ink-900">
                      <button onClick={() => { setMoreOpen(false); setFlipped((f) => !f); }} className="btn-ghost h-10 w-full justify-start px-3 text-sm"><FlipVertical2 className="h-4 w-4" />{t('play.flip')}</button>
                      <button onClick={() => { setMoreOpen(false); offerDraw(); }} disabled={drawOffer !== null} className="btn-ghost h-10 w-full justify-start px-3 text-sm"><Handshake className="h-4 w-4" />{t('play.offerDraw')}</button>
                      <button onClick={() => { setMoreOpen(false); requestTakeback(); }} disabled={takeback !== null || moves.length === 0} className="btn-ghost h-10 w-full justify-start px-3 text-sm"><Undo2 className="h-4 w-4" />{t('play.takeback')}</button>
                      <button onClick={() => { if (resignArmed) setMoreOpen(false); handleResignClick(); }} className="btn-ghost h-10 w-full justify-start px-3 text-sm text-bad" aria-live="polite"><Flag className="h-4 w-4" />{resignLabel}</button>
                    </div>
                  </>
                )}
              </div>
            ) : (
              <>
                <button onClick={() => setFlipped((f) => !f)} className="btn-secondary h-11 w-11 shrink-0 p-0" title={t('play.flip', { defaultValue: 'Flip board' })}><FlipVertical2 className="h-5 w-5" /></button>
                {phase === 'playing' && (
                  <div className="relative shrink-0">
                    {/* The flag keeps its size when armed, so nothing slides under the finger;
                        the confirm prompt floats above it instead. */}
                    {resignArmed && (
                      <span role="status" className="pointer-events-none absolute bottom-full right-0 mb-2 whitespace-nowrap rounded-lg bg-bad px-2.5 py-1.5 text-xs font-semibold text-white shadow-lg">
                        {t('play.resignConfirm')}
                      </span>
                    )}
                    <button onClick={handleResignClick} className={`btn-danger h-11 w-11 p-0 ${resignArmed ? 'ring-2 ring-bad ring-offset-2 ring-offset-white dark:ring-offset-ink-900' : ''}`} title={resignLabel} aria-label={resignLabel}>
                      <Flag className="h-5 w-5" />
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {/* PHONE MOVES SHEET — tap or swipe to open; drag the handle/header down to dismiss. */}
      <AnimatePresence>
        {sheetOpen && (
          <>
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="fixed inset-0 z-[45] bg-black/40 lg:hidden"
              onClick={() => setSheetOpen(false)}
            />
            <motion.div
              initial={{ y: reduceMotion ? 0 : '100%' }}
              animate={{ y: 0 }}
              exit={{ y: reduceMotion ? 0 : '100%' }}
              transition={reduceMotion ? { duration: 0 } : { type: 'spring', stiffness: 380, damping: 36 }}
              drag={reduceMotion ? false : 'y'}
              dragControls={sheetDragControls}
              dragListener={false}
              dragConstraints={{ top: 0, bottom: 0 }}
              dragElastic={{ top: 0, bottom: 0.45 }}
              onDragEnd={(_, info) => {
                if (info.offset.y > 80 || info.velocity.y > 500) setSheetOpen(false);
              }}
              className="fixed inset-x-0 bottom-0 z-[46] max-h-[70vh] rounded-t-2xl bg-white shadow-lift dark:bg-ink-900 lg:hidden"
              style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
            >
              <button
                onClick={() => setSheetOpen(false)}
                onPointerDown={(event) => startSheetDrag(event)}
                className="flex w-full flex-col items-center pt-2 touch-none"
                aria-label={t('common.close', { defaultValue: 'Close' })}
              >
                <span className="h-1.5 w-10 rounded-full bg-ink-300 dark:bg-ink-600" />
              </button>

              <div
                className="flex items-center justify-between px-4 pb-2 pt-1 touch-none"
                onPointerDown={(event) => {
                  if (!(event.target as HTMLElement).closest('button')) startSheetDrag(event);
                }}
              >
                <h3 className="text-xs font-semibold uppercase tracking-wide text-chesscom-500">{t('review.moves')}</h3>
                <button
                  onClick={() => setSheetOpen(false)}
                  onPointerDown={(event) => event.stopPropagation()}
                  className="btn-ghost h-8 px-2 text-xs"
                >
                  {t('common.close', { defaultValue: 'Close' })}
                </button>
              </div>

              <div className="max-h-[calc(70vh-4rem)] overflow-y-auto px-4 pb-4">
                <MovesList moves={moves} />
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>

      {/* BLUNDER WARNING MODAL */}
      <AnimatePresence>
        {blunder && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
            className="fixed inset-0 z-[55] flex items-end justify-center bg-black/40 p-4 sm:items-center">
            <motion.div initial={{ y: 20, scale: 0.95 }} animate={{ y: 0, scale: 1 }} exit={{ y: 20, scale: 0.95 }}
              className="card w-full max-w-md overflow-hidden shadow-lift">
              <div className="flex items-center gap-3 border-b border-ink-100 bg-bad/10 px-5 py-3 dark:border-ink-700">
                <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-bad/15 text-bad">
                  <X className="h-4 w-4" />
                </div>
                <div className="font-semibold">{t(`play.warn.${blunder.classification}`, { defaultValue: t('play.warn.mistake') })}</div>
              </div>
              <div className="space-y-3 p-5 text-sm">
                <p>{t('play.warnHelp')}</p>
                {blunder.best_san && <p className="text-ink-500">{t('play.warnHint', { move: blunder.best_san })}</p>}
                <div className="flex gap-2">
                  <button onClick={tryAnotherMove} className="btn-primary flex-1">{t('play.tryAnother')}</button>
                  <button onClick={() => commitMove(blunder.uci)} className="btn-secondary flex-1">{t('play.playAnyway')}</button>
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* GAME OVER MODAL */}
      <AnimatePresence>
        {phase === 'over' && result && !gameOverDismissed && (() => {
          const isDraw = result.result === '1/2-1/2';
          const isWin = (result.result === '1-0' && userColor === 'white') || (result.result === '0-1' && userColor === 'black');
          const headline = isDraw ? t('play.result.draw') : isWin ? t('play.result.win') : t('play.result.loss');
          return (
            <motion.div
              initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
              onClick={() => setGameOverDismissed(true)}
              className="fixed inset-0 z-[60] flex items-end justify-center bg-black/50 p-4 sm:items-center"
            >
              {isWin && <Confetti />}
              <motion.div
                initial={{ y: 24, scale: 0.92, opacity: 0 }}
                animate={{ y: 0, scale: 1, opacity: 1, transition: { type: 'spring', stiffness: 280, damping: 26 } }}
                exit={{ y: 24, scale: 0.92, opacity: 0 }}
                onClick={(e) => e.stopPropagation()}
                className="card relative w-full max-w-[460px] p-5 shadow-lift"
              >
                <button
                  onClick={() => setGameOverDismissed(true)}
                  className="absolute right-3 top-3 inline-flex h-8 w-8 items-center justify-center rounded-lg text-ink-500 hover:bg-black/5 dark:hover:bg-white/10"
                  title={t('common.cancel')}
                ><X className="h-5 w-5" /></button>
                <div className="px-8 text-center">
                  <h2 className="font-display flex items-center justify-center gap-3 text-3xl font-extrabold leading-tight">
                    <span aria-hidden>{isDraw ? '🤝' : isWin ? '🏆' : '♟'}</span>{headline}
                  </h2>
                  <div className="mt-1 text-sm font-semibold text-chesscom-500">{t(`play.reason.${result.reason}`, { defaultValue: result.reason })}</div>
                </div>
                <div className="mt-5 space-y-3">
                  <div className="flex items-end gap-2">
                    <CoachCharacter mood={isWin ? 'happy' : 'neutral'} size={64} className="shrink-0" />
                    <p className="mb-4 flex-1 rounded-lg bg-white px-4 py-3 text-[15px] font-medium text-[#312e2b] ring-1 ring-black/10">{t('play.overPrompt')}</p>
                  </div>
                  {result.gameId ? (
                    <button onClick={() => nav(`/review/${result.gameId}`)} className="btn-primary h-16 w-full text-xl">
                      <Star className="h-6 w-6 fill-white" />{t('play.review')}
                    </button>
                  ) : (
                    <button disabled className="btn-primary h-16 w-full text-xl" title={t('play.saving')}>
                      <Loader2 className="h-5 w-5 animate-spin" />{t('play.saving')}
                    </button>
                  )}
                  <div className="flex gap-3">
                    {isPvP && (
                      rematch === 'them' ? (
                        <button onClick={acceptRematch} className="btn-secondary h-14 flex-1 text-base">
                          <RefreshCw className="h-4 w-4" />{t('play.acceptRematch')}
                        </button>
                      ) : rematch === 'me' ? (
                        <button disabled className="btn-secondary h-14 flex-1 text-base">
                          <Loader2 className="h-4 w-4 animate-spin" />{t('play.rematchOffered')}
                        </button>
                      ) : (
                        <button onClick={offerRematch} className="btn-secondary h-14 flex-1 text-base" title={rematchDeclined ? t('play.rematchDeclined') : undefined}>
                          <RefreshCw className="h-4 w-4" />{t('play.rematch')}
                        </button>
                      )
                    )}
                    <button
                      onClick={() => {
                        if (isPvP) socketRef.current?.disconnect();
                        setPhase('setup'); resetGameState();
                        if (isPvP) nav('/play');
                      }}
                      className="btn-secondary h-14 flex-1 text-base"
                    >
                      <Swords className="h-4 w-4" />{t('play.playAgain')}
                    </button>
                  </div>
                  {isPvP && rematchDeclined && rematch === null && (
                    <p className="text-center text-xs text-ink-500">{t('play.rematchDeclined')}</p>
                  )}
                  <button
                    onClick={() => setGameOverDismissed(true)}
                    className="btn-ghost w-full text-xs text-ink-500"
                  >
                    {t('play.keepLooking')}
                  </button>
                </div>
              </motion.div>
            </motion.div>
          );
        })()}
      </AnimatePresence>
    </div>
  );
}

function TabButton({ active, onClick, icon: Icon, children }: { active: boolean; onClick: () => void; icon: React.ElementType; children: React.ReactNode }) {
  return (
    <button onClick={onClick} aria-pressed={active} className={`flex min-w-0 flex-col items-center gap-1.5 rounded-md px-1 py-3 text-xs font-semibold transition-colors lg:rounded-none
      ${active ? 'bg-white text-chesscom-900 shadow-soft dark:bg-chesscom-800 dark:text-white lg:shadow-none' : 'bg-chesscom-200 text-chesscom-600 hover:text-chesscom-900 dark:bg-chesscom-900 dark:text-white/65 dark:hover:text-white'}`}>
      <Icon className="h-6 w-6" /> <span className="max-w-full truncate">{children}</span>
    </button>
  );
}

/** "Kiki (1150)", or the engine at its level. */
function opponentName(id: string, t: (key: string) => string): string {
  const bot = findBot(id);
  return bot ? `${bot.name} (${bot.rating})` : `Stockfish · ${t(`play.diff.${id}`)}`;
}

/** Who sits on each side of the board while you choose a game. */
function SetupPlayer({ name, children }: { name: string; children: React.ReactNode }) {
  return (
    <div className="flex shrink-0 items-center gap-2.5 py-1.5">
      <span className="flex h-8 w-8 items-center justify-center rounded bg-black/10 text-xl leading-none dark:bg-black/30">{children}</span>
      <span className="truncate text-sm font-bold">{name}</span>
    </div>
  );
}

const CONFETTI = Array.from({ length: 28 }, (_, i) => ({
  left: `${(i * 37) % 100}%`,
  background: ['#81b64c', '#ffc934', '#4fb9ea', '#f27a45', '#ffffff'][i % 5],
  animationDelay: `${(i % 7) * 0.12}s`,
}));
function Confetti() {
  return <div className="confetti" aria-hidden>{CONFETTI.map((style, i) => <i key={i} style={style} />)}</div>;
}

/** The clock beside the board: in the colour of its pieces, dimmed while the
 *  other side thinks. Under 30 s it turns red, under 10 s it pulses. */
function SideClock({ color, timeMs, active }: { color: 'white' | 'black'; timeMs: number; active: boolean }) {
  const urgent = active && timeMs > 0 && timeMs <= 30_000;
  const critical = active && timeMs > 0 && timeMs < 10_000;
  return (
    <div
      className={`rounded py-2.5 text-center text-3xl font-bold tabular-nums transition-opacity xl:text-4xl
        ${urgent ? 'bg-bad text-white' : color === 'white' ? 'bg-white text-[#262421] ring-1 ring-black/10' : 'bg-[#262421] text-white'}
        ${critical ? 'animate-pulse-soft' : ''} ${active ? 'border-b-4 border-green-400' : 'border-b-4 border-transparent opacity-50'}`}
      aria-live={critical ? 'assertive' : 'off'}
    >
      {fmtClock(timeMs)}
    </div>
  );
}

function FriendTab({ onChallengeAccepted }: { onChallengeAccepted: (gameId: number) => void }) {
  const { t } = useTranslation();
  const lobby = useLobby();
  const { user } = useAuth();
  const [color, setColor] = useState<'white' | 'black' | 'random'>('random');
  const [tc, setTc] = useState<typeof TIME_CONTROLS[number]>('rapid');
  const [target, setTarget] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  // Sort: online first, then by name
  const users = useMemo(() => {
    const onlineSet = lobby.online;
    return [...lobby.users].sort((a, b) => {
      const ao = onlineSet.has(a.id) ? 1 : 0; const bo = onlineSet.has(b.id) ? 1 : 0;
      if (ao !== bo) return bo - ao;
      return a.display_name.localeCompare(b.display_name);
    });
  }, [lobby.users, lobby.online]);

  async function sendChallenge() {
    if (!target) return;
    setBusy(true);
    try {
      await api.post('/api/challenges', { to_user_id: target, color, time_control: tc });
      await lobby.refreshChallenges();
    } finally { setBusy(false); }
  }
  async function cancel(id: number) {
    await api.del(`/api/challenges/${id}`);
    await lobby.refreshChallenges();
  }
  async function accept(id: number) {
    const r = await api.post<{ game_id: number }>(`/api/challenges/${id}/accept`);
    await lobby.refreshChallenges();
    onChallengeAccepted(r.game_id);
  }
  async function decline(id: number) {
    await api.post(`/api/challenges/${id}/decline`);
    await lobby.refreshChallenges();
  }

  return (
    <div className="space-y-4">
      {lobby.incoming.length > 0 && (
        <div className="card overflow-hidden">
          <div className="section-header">
            <div className="section-icon bg-accent-500/15 text-accent-600"><Swords className="h-4 w-4" /></div>
            <div><div className="section-title">{t('challenge.incomingList')}</div></div>
          </div>
          <div className="divide-y divide-ink-100 dark:divide-ink-700">
            {lobby.incoming.map((c) => (
              <div key={c.id} className="flex items-center gap-3 p-3 text-sm">
                <span className="text-2xl">{c.from.avatar_emoji}</span>
                <div className="flex-1 min-w-0">
                  <div className="truncate font-medium">{c.from.display_name}</div>
                  <div className="text-xs text-ink-500">{t(`play.${c.color}`)} · {t(`play.tc.${c.time_control}`)}</div>
                </div>
                <button onClick={() => decline(c.id)} className="btn-ghost p-2"><X className="h-4 w-4" /></button>
                <button onClick={() => accept(c.id)} className="btn-primary text-xs"><Check className="h-4 w-4" />{t('challenge.accept')}</button>
              </div>
            ))}
          </div>
        </div>
      )}

      {lobby.outgoing.length > 0 && (
        <div className="card overflow-hidden">
          <div className="section-header">
            <div className="section-icon bg-amber-500/15 text-amber-600"><Loader2 className="h-4 w-4 animate-spin" /></div>
            <div><div className="section-title">{t('challenge.waiting')}</div></div>
          </div>
          <div className="divide-y divide-ink-100 dark:divide-ink-700">
            {lobby.outgoing.map((c) => (
              <div key={c.id} className="flex items-center gap-3 p-3 text-sm">
                <span className="text-2xl">{c.to.avatar_emoji}</span>
                <div className="flex-1 min-w-0">
                  <div className="truncate font-medium">{c.to.display_name}</div>
                  <div className="text-xs text-ink-500">{t(`play.${c.color}`)} · {t(`play.tc.${c.time_control}`)}</div>
                </div>
                <button onClick={() => cancel(c.id)} className="btn-secondary text-xs">{t('common.cancel')}</button>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="card overflow-hidden">
        <div className="section-header">
          <div className="section-icon bg-purple-500/15 text-purple-600"><UsersIcon className="h-4 w-4" /></div>
          <div>
            <div className="section-title">{t('challenge.players')}</div>
            <div className="section-desc">{t('challenge.playersDesc')}</div>
          </div>
        </div>
        <div className="space-y-3 p-5">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <div className="label mb-1">{t('challenge.opponentColor')}</div>
              <div className="grid grid-cols-3 gap-1">
                {(['white','random','black'] as const).map((c) => (
                  <button key={c} onClick={() => setColor(c)} className={`btn text-xs ${color === c ? 'btn-primary' : 'btn-secondary'}`}>{t(`play.${c}`)}</button>
                ))}
              </div>
            </div>
            <div>
              <div className="label mb-1">{t('play.timeControl')}</div>
              <select className="input" value={tc} onChange={(e) => setTc(e.target.value as typeof TIME_CONTROLS[number])}>
                {TIME_CONTROLS.map((tt) => <option key={tt} value={tt}>{t(`play.tc.${tt}`)}</option>)}
              </select>
            </div>
          </div>
          {users.length === 0 ? (
            <div className="rounded-xl bg-ink-100 p-4 text-center text-sm text-ink-500 dark:bg-ink-800">
              {t('challenge.noPlayers')}
            </div>
          ) : (
            <div className="max-h-72 space-y-1 overflow-auto">
              {users.map((u) => (
                <button key={u.id} onClick={() => setTarget(u.id)}
                  className={`flex w-full items-center gap-3 rounded-md px-3 py-2 text-left transition-colors
                    ${target === u.id ? 'bg-chesscom-900 text-white dark:bg-chesscom-100 dark:text-chesscom-900' : 'hover:bg-chesscom-100 dark:hover:bg-chesscom-800'}`}>
                  <span className="text-xl">{u.avatar_emoji}</span>
                  <div className="flex-1">
                    <div className="text-sm font-medium">{u.display_name}</div>
                    <div className="text-xs opacity-70">@{u.username}</div>
                  </div>
                  <span className={`h-2.5 w-2.5 rounded-full ${u.online ? 'bg-green-500' : 'bg-chesscom-400/60'}`} title={u.online ? 'online' : 'offline'} />
                </button>
              ))}
            </div>
          )}
          <button onClick={sendChallenge} disabled={!target || busy} className="btn-primary w-full">
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Swords className="h-4 w-4" />}
            {t('challenge.send')}
          </button>
        </div>
      </div>

      {void user}
    </div>
  );
}

function ClockBar({ timeMs, active, label, flip }: { timeMs: number; active: boolean; label: string; flip?: boolean }) {
  // Under 30s the clock is the thing you need to read at a glance, so it grows
  // and the row grows with it; under 10s it also goes red and pulses. Only for
  // the side actually on the clock — a big number on the idle side is noise.
  const urgent = active && timeMs > 0 && timeMs <= 30_000;
  const critical = active && timeMs > 0 && timeMs < 10_000;
  return (
    <div className={`flex items-center justify-between rounded-md px-4 transition-all
      ${urgent ? 'py-2.5' : 'py-2'}
      ${active
        ? (critical ? 'bg-bad text-white animate-pulse-soft' : 'bg-green-500 text-white')
        : 'bg-chesscom-100 text-chesscom-500 dark:bg-chesscom-800 dark:text-chesscom-300'} ${flip ? '' : ''}`}>
      <span className="text-xs font-semibold uppercase tracking-wide">{label}</span>
      <span
        className={`font-mono font-bold tabular-nums transition-all ${urgent ? 'text-3xl leading-none tracking-tight sm:text-4xl' : 'text-lg'}`}
        aria-live={critical ? 'assertive' : 'off'}
      >
        {fmtClock(timeMs)}
      </span>
    </div>
  );
}

function MovesList({ moves }: { moves: Move[] }) {
  const rows: { num: number; w?: Move; b?: Move }[] = [];
  for (let i = 0; i < moves.length; i += 2) rows.push({ num: i / 2 + 1, w: moves[i], b: moves[i + 1] });
  if (rows.length === 0) return <div className="text-sm text-chesscom-400">—</div>;
  return (
    <div className="grid grid-cols-[auto,1fr,1fr] gap-x-3 gap-y-1 text-sm">
      {/* `data-ply` is a stable hook for the browser tests, which need to count
          what is really on the board rather than scrape SAN out of the DOM. */}
      {rows.flatMap((r) => [
        <span key={`n${r.num}`} className="text-chesscom-400">{r.num}.</span>,
        <span key={`w${r.num}`} data-ply={r.w?.ply}>{r.w?.san ?? ''}{r.w?.classification && <ClsGlyph c={r.w.classification} />}</span>,
        <span key={`b${r.num}`} data-ply={r.b?.ply}>{r.b?.san ?? ''}{r.b?.classification && <ClsGlyph c={r.b.classification} />}</span>,
      ])}
    </div>
  );
}

function ClsGlyph({ c }: { c: Classification }) {
  const { glyph, textClass } = CLASS_STYLE[c];
  if (useTheme().moveGlyphs) {
    return (
      <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" className={`ml-1 inline-block align-[-2px] ${textClass}`}>
        <MoveGlyph kind={glyph} />
      </svg>
    );
  }
  const map: Record<Classification, string> = {
    brilliant: '!!', great: '!', best: '★', excellent: '✓', good: '·', book: '📖',
    forced: '🔒', inaccuracy: '?!', mistake: '?', blunder: '??', miss: '✗',
  };
  return <span className={`ml-1 text-[11px] font-bold ${textClass}`}>{map[c]}</span>;
}
