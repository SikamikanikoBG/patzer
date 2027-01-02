import { WebSocketServer, type WebSocket } from 'ws';
import type { Server, IncomingMessage } from 'node:http';
import { Chess } from 'chess.js';
import { createPvpGamePair } from '../chess/pvpGames.js';
import { resolveTimeControl } from '../chess/timeClass.js';
import { applyTakeback } from '../chess/takeback.js';
import { clocksNow, stopClock, timeLeftMs, timeoutOutcome, watchClock } from '../chess/clock.js';
import { persistLiveBotGame, clearLiveBotGame, loadLiveBotGame, type LiveHint, type LiveHints } from '../chess/liveBotGames.js';
import { lookupUser, SESSION_COOKIE_NAME } from '../auth/sessions.js';
import { wsHandshakeAllowed } from '../auth/hostGuard.js';
import { StockfishEngine, type PlayEngine } from '../chess/stockfish.js';
import { hintBudget, searchHint, startAnalysisEngine, stopHintSearch } from '../chess/hintSearch.js';
import { db } from '../db.js';
import { botRates, findBot, type BotPlayer } from '../chess/bots.js';
import { analyzePgn, analyzePgnFull, saveAnalysis } from '../routes/analyze.js';
import { kickAutoReview } from '../autoReview.js';
import { runAnalysisJob } from '../analysisJobs.js';
import { classifyByWpDrop, refineClassification, normalizeEval, cpToWinPct, SCORING_VERSION } from '../chess/classifier.js';
import { classifyTimeControl, type TimeClass } from '../chess/timeClass.js';
import { GLICKO_DEFAULTS, inflateRd, updatePair } from '../chess/glicko.js';
import { chatStream, llmConfigured } from '../coach/llm.js';
import { coachExplain } from '../coach/explain.js';
import { HINT_LIMITS, type AuthedUser, type Difficulty, type Classification, type HintLimit } from '../types.js';
import { notifyUser } from './lobby.js';
import { getModel } from '../scout/store.js';
import {
  cloneDepth, moveShape, pickHumanMove, pickStyleMove, sampleBookMove, scoreCp, styleRates, wildMoveChance,
  type OpponentModel, type StyleRates,
} from '../scout/model.js';
import { startFromPosition, startFenOf } from '../chess/startFen.js';
import { readThinkSignals, thinkTimeMs } from '../chess/thinkTime.js';

// `Skill Level` alone produces tiers that don't match their labels — at
// `Skill 3 / depth 4`, "Beginner" already plays around 1400 Elo, so a
// chess.com 800-rated kid picking "Easy" gets crushed. We now drive tiers
// through `UCI_LimitStrength` + `UCI_Elo`, which Stockfish supports natively
// (range ~1320..3190) and which targets a real rating rather than a search
// shape. The top two tiers turn the limiter off so they play full strength.
interface DifficultyConfig {
  /** When set, enables UCI_LimitStrength + UCI_Elo at this rating. */
  uciElo: number | null;
  /** Search depth — kept low for fast bot moves on weak tiers. */
  depth: number;
  /** Move time cap; combines with depth so a long search doesn't stall play. */
  movetimeMs: number;
}

const DIFFICULTY: Record<Difficulty, DifficultyConfig> = {
  kid:        { uciElo:  196, depth: 2,  movetimeMs: 192 },  // Stockfish floor + depth 1 = many hung pieces, deliberately
  beginner:   { uciElo:  428, depth: 3,  movetimeMs: 294 },  
  easy:       { uciElo:  724, depth: 5,  movetimeMs: 348 },
  medium:     { uciElo: 1240, depth: 8,  movetimeMs: 412 },
  hard:       { uciElo: 1720, depth: 12, movetimeMs: 648 },
  master:     { uciElo: 2480, depth: 16, movetimeMs: 924 },
  stockfish:  { uciElo: null, depth: 22, movetimeMs: 1280 }, // adapt elos to be more realistic,
                                                             // depth 1 also leads to super weird moves.
                                                             // moveTimeMs will depend on session.timeControls as well,
                                                             // as seen further down. ~qrakhen 2026-08-12
};

/** The plain engine's strength; anything unknown plays as medium. */
function engineLevel(value: unknown): Difficulty {
  return typeof value === 'string' && Object.hasOwn(DIFFICULTY, value) ? (value as Difficulty) : 'medium';
}

async function applyDifficulty(engine: PlayEngine, conf: DifficultyConfig): Promise<void> {
  if (conf.uciElo !== null) {
    await engine.setOption('UCI_LimitStrength', 'true');
    await engine.setOption('UCI_Elo', conf.uciElo);
  } else {
    await engine.setOption('UCI_LimitStrength', 'false');
  }
}

const TIME_CONTROLS: Record<string, { initial: number; increment: number } | null> = {
  bullet:    { initial: 60_000,    increment: 0 },
  blitz:     { initial: 5 * 60_000, increment: 0 },
  rapid:     { initial: 10 * 60_000, increment: 0 },
  classical: { initial: 30 * 60_000, increment: 0 },
  untimed:   null,
};

/** Makes an engine that has not been started yet. */
type EngineFactory = () => PlayEngine;

// ---- BOT SESSION ----

const readHintLimit = db.prepare('SELECT hint_mode, hint_depth, hint_duration_ms FROM profiles WHERE user_id = ?');
let nextHintId = 0;

/** A bot that plays like a scouted player (scout/model.ts): their own moves
 *  while the position is in their book, Stockfish's candidates picked the
 *  way they would after that. */
interface CloneState {
  id: number;
  username: string;
  /** Null for one of our own bots (chess/bots.ts): a style and a rating, but no games behind it. */
  model: OpponentModel | null;
  rates: StyleRates;
  rating: number | null;
  /** The clone's colour. */
  color: 'white' | 'black';
}

function loadClone(userId: number, modelId: number, userColor: 'white' | 'black'): CloneState | null {
  const row = getModel(userId, modelId);
  if (!row) return null;
  return {
    id: row.id, username: row.username, model: row.model, rates: styleRates(row.model.style),
    rating: row.model.profile.rating, color: userColor === 'white' ? 'black' : 'white',
  };
}

/** One of the bots with a name: it picks its moves the way a clone does. */
function namedBot(bot: BotPlayer | null, userColor: 'white' | 'black'): CloneState | null {
  return bot && {
    id: 0, username: bot.name, model: null, rates: botRates(bot.style),
    rating: bot.rating, color: userColor === 'white' ? 'black' : 'white',
  };
}

function cloneInfo(clone: CloneState | null) {
  return clone?.model ? { id: clone.id, username: clone.username, rating: clone.rating } : null;
}

interface BotSession {
  kind: 'bot';
  user: AuthedUser;
  chess: Chess;
  engine: PlayEngine;                 // plays the bot moves at chosen skill
  analysisEngine: PlayEngine | null;  // lazy, used for hints + classification + blunder preview at full strength
  analysisQueue: Promise<void>;       // serializes evaluations on the analysis engine
  hintSearch: { requestId: number | undefined; engine: PlayEngine } | null;
  /** Hints the player saw, by the one-based ply of the move they were for. */
  liveHints: LiveHints;
  /** The latest hint sent, recorded in liveHints once the page confirms it was shown. */
  hintOffer: { id: number; ply: number; hint: LiveHint } | null;
  /** A strength of the plain engine, or the id of a bot with a name. */
  difficulty: string;
  userColor: 'white' | 'black';
  /** The preset key ('blitz', 'untimed', ...) — persisted so a resumed game
   *  comes back with the same clock, and echoed to the client on resume. */
  tcKey: string;
  timeControl: { initial: number; increment: number } | null;
  whiteTimeMs: number;
  blackTimeMs: number;
  lastMoveAt: number;
  /** Ends the game when the side to move runs out of time (chess/clock.ts). */
  flagTimer: NodeJS.Timeout | null;
  saved: boolean;
  /** Set when the game started from a position rather than the opening. */
  startFen: string | null;
  clone: CloneState | null;
  /** Set when the session is replaced or its tab closes while the bot is thinking. */
  cancelled: boolean;
  /** Wakes the think delay early when the game ends, is replaced or the tab closes. */
  cancelWait: (() => void) | null;
}

// ---- PVP SESSION ----

interface PvpPlayer { user_id: number; ws: WebSocket | null; display_name: string; color: 'white' | 'black' }
interface PvpSession {
  kind: 'pvp';
  game_id: number;
  external_id: string;
  chess: Chess;
  white: PvpPlayer;
  black: PvpPlayer;
  timeControl: { initial: number; increment: number } | null;
  whiteTimeMs: number;
  blackTimeMs: number;
  lastMoveAt: number;
  /** Ends the game when the side to move runs out of time (chess/clock.ts). */
  flagTimer: NodeJS.Timeout | null;
  saved: boolean;
  analysisEngine: PlayEngine | null;
  analysisQueue: Promise<void>;
  // Pending offers, by the colour that made them. Cleared on any move (a draw
  // offer or takeback request only stands until the position changes).
  drawOffer: 'white' | 'black' | null;
  takebackRequest: 'white' | 'black' | null;
  // After game over: who has asked for a rematch. Both → new game pair.
  rematchOffer: 'white' | 'black' | null;
  rematchGame: { whiteGameId: number; blackGameId: number } | null;
}

// Keyed by the pair's shared external_id, NOT a games row id: each player has
// their own row (own id) for the same game, and both must land in one session.
// Keying by row id (pre-7.10) put the two players in two sessions that never
// saw each other's moves.
const pvpSessions = new Map<string, PvpSession>(); // external_id → session

// Drop PvP sessions where neither side has been connected for a long time.
// Without this, an abandoned game accumulates a Chess instance + an idle
// Stockfish analysis engine + waiter set in memory until the process exits.
// PGN + clocks are already persisted to the games row, so a returning player
// rehydrates from disk without losing state.
const PVP_IDLE_TTL_MS = 15 * 60_000;
const PVP_LONG_TTL_MS = 6 * 60 * 60_000; // even with one side connected, drop after 6h
setInterval(() => {
  const now = Date.now();
  for (const [key, s] of pvpSessions) {
    const bothGone = !s.white.ws && !s.black.ws;
    const idleFor = now - s.lastMoveAt;
    if (bothGone && idleFor > PVP_IDLE_TTL_MS) {
      if (s.analysisEngine) s.analysisEngine.quit().catch(() => { /* ignore */ });
      stopClock(s); // endTimedOutGames looks after it from here
      pvpSessions.delete(key);
    } else if (idleFor > PVP_LONG_TTL_MS) {
      if (s.analysisEngine) s.analysisEngine.quit().catch(() => { /* ignore */ });
      stopClock(s); // endTimedOutGames looks after it from here
      pvpSessions.delete(key);
    }
  }
}, 5 * 60_000).unref();

const TIMEOUT_SWEEP_MS = 60_000;
/** Now and every minute; started with the play socket. */
function startTimeoutSweep(): void {
  const sweep = () => { endTimedOutGames().catch((err) => console.error('[pvp] timeout sweep failed', err)); };
  sweep();
  setInterval(sweep, TIMEOUT_SWEEP_MS).unref();
}

function send(ws: WebSocket, type: string, data: Record<string, unknown> = {}) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type, ...data }));
}

function parseCookies(header: string | undefined): Record<string, string> {
  if (!header) return {};
  const out: Record<string, string> = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

async function ensureAnalysisEngine(holder: { analysisEngine: PlayEngine | null }, makeEngine: EngineFactory): Promise<PlayEngine> {
  // One that crashed or was written off stays in the holder; asking it again
  // would fail for the rest of the game.
  if (holder.analysisEngine?.isReady()) return holder.analysisEngine;
  const e = makeEngine();
  await startAnalysisEngine(e);
  holder.analysisEngine = e;
  return e;
}

// Serialize work on the analysis engine. Two concurrent evaluate() calls would
// interleave UCI commands and corrupt the engine's state.
function runOnAnalysisEngine<T>(holder: { analysisQueue: Promise<void> }, fn: () => Promise<T>): Promise<T> {
  let release!: () => void;
  const next = new Promise<void>((res) => { release = res; });
  const prev = holder.analysisQueue;
  holder.analysisQueue = next;
  return prev.then(async () => {
    try { return await fn(); }
    finally { release(); }
  });
}

// Quick-classify a played move: eval position before (best move + score),
// eval position after (next best for opponent), compute cp_loss + classification.
async function quickClassify(args: {
  engine: PlayEngine;
  fenBefore: string;
  fenAfter: string;
  moveUci: string;
  depth?: number;
}): Promise<{ classification: Classification; cp_loss: number; best_uci: string | null; best_san: string | null; eval_after_cp: number }> {
  const depth = args.depth ?? 10;
  const evBefore = await args.engine.evaluate(args.fenBefore, depth);
  const evAfter = await args.engine.evaluate(args.fenAfter, depth);

  const stmBefore: 'w' | 'b' = (args.fenBefore.split(' ')[1] === 'w' ? 'w' : 'b');
  const stmAfter: 'w' | 'b' = (args.fenAfter.split(' ')[1] === 'w' ? 'w' : 'b');

  const beforeWhite = normalizeEval(evBefore.cp, evBefore.mate, stmBefore);
  const afterWhite = normalizeEval(evAfter.cp, evAfter.mate, stmAfter);

  // Compute from player's POV (the side that just moved)
  const playerColor = stmBefore;
  const playerBefore = playerColor === 'w' ? beforeWhite : -beforeWhite;
  const playerAfter = playerColor === 'w' ? afterWhite : -afterWhite;

  const wpBefore = cpToWinPct(playerBefore);
  const wpAfter = cpToWinPct(playerAfter);
  const wpDrop = Math.max(0, wpBefore - wpAfter);
  const cp_loss = Math.max(0, Math.round(playerBefore - playerAfter));

  const isBest = evBefore.bestMoveUci === args.moveUci;
  const baseCls = classifyByWpDrop(wpDrop, cp_loss, isBest);
  // Live-play classify uses single-PV (no MultiPV) so we pass empty candidates
  // (Great is unreachable here) and a high ply number (Book is also unreachable
  // — book moves are only labelled in the post-game review pipeline).
  const legalMoveCount = new Chess(args.fenBefore).moves().length;
  const cls = refineClassification({
    base: baseCls,
    isBest, cpLoss: cp_loss,
    fenBefore: args.fenBefore,
    fenAfter: args.fenAfter,
    sideToMove: playerColor === 'w' ? 'white' : 'black',
    playerEvalBeforeCp: playerBefore,
    playerEvalAfterCp: playerAfter,
    ply: 99,
    legalMoveCount,
    candidatePlayerCps: [],
  });

  // Convert best UCI to SAN for display
  let best_san: string | null = null;
  if (evBefore.bestMoveUci) {
    try {
      const probe = new Chess(args.fenBefore);
      const m = probe.move({ from: evBefore.bestMoveUci.slice(0, 2), to: evBefore.bestMoveUci.slice(2, 4), promotion: evBefore.bestMoveUci.slice(4) || undefined });
      if (m) best_san = m.san;
    } catch { /* ignore */ }
  }

  return {
    classification: cls,
    cp_loss,
    best_uci: evBefore.bestMoveUci,
    best_san,
    eval_after_cp: afterWhite,
  };
}

// ---- ATTACH ----

/** `makeEngine` is there for the tests, which run on a fake. */
export function attachPlayWebSocket(server: Server, makeEngine: EngineFactory = () => new StockfishEngine()) {
  const wss = new WebSocketServer({ noServer: true });
  startTimeoutSweep();

  server.on('upgrade', (req, socket, head) => {
    if (!req.url?.startsWith('/ws/play')) return;
    if (!wsHandshakeAllowed(req)) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }
    const cookies = parseCookies(req.headers.cookie);
    const user = lookupUser(cookies[SESSION_COOKIE_NAME]);
    if (!user) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      routeConnection(ws, user, req, makeEngine);
    });
  });
}

function routeConnection(ws: WebSocket, user: AuthedUser, req: IncomingMessage, makeEngine: EngineFactory) {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const gameParam = url.searchParams.get('game');
  if (gameParam) {
    const gameId = Number(gameParam);
    if (!Number.isFinite(gameId)) {
      send(ws, 'error', { message: 'invalid game id' });
      ws.close();
      return;
    }
    handlePvpConnection(ws, user, gameId, makeEngine);
  } else {
    handleBotConnection(ws, user, makeEngine);
  }
}

// Snapshot a live bot game so a closed tab, a dead socket or a server restart
// no longer throws it away.
function snapshot(session: BotSession): void {
  persistLiveBotGame({
    user_id: session.user.id,
    difficulty: session.difficulty,
    user_color: session.userColor,
    tcKey: session.tcKey,
    pgn: session.chess.pgn(),
    liveHints: session.liveHints,
    whiteTimeMs: session.whiteTimeMs,
    blackTimeMs: session.blackTimeMs,
    lastMoveAt: session.lastMoveAt,
    opponentModelId: session.clone?.model ? session.clone.id : null,
  });
}

// ---- BOT GAME ----

function cancelBotHint(session: BotSession): void {
  if (!session.hintSearch) return;
  const { engine } = session.hintSearch;
  session.hintSearch = null;
  stopHintSearch(engine);
}

function cancelBotWait(session: BotSession): void {
  const cancel = session.cancelWait;
  session.cancelWait = null;
  cancel?.();
}

/** Wait out the bot's think time, waking early if the session goes away. */
function waitForBotThink(session: BotSession, ms: number): Promise<void> {
  if (ms <= 0 || session.saved || session.cancelled) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      if (session.cancelWait === done) session.cancelWait = null;
      resolve();
    };
    const timer = setTimeout(done, ms);
    session.cancelWait = done;
  });
}

/** Stop everything a bot session owns when it is replaced or its tab closes. */
function disposeBotSession(session: BotSession): void {
  session.cancelled = true;
  cancelBotWait(session);
  cancelBotHint(session);
  stopClock(session);
  session.engine.quit().catch(() => { /* ignore */ });
  if (session.analysisEngine) session.analysisEngine.quit().catch(() => { /* ignore */ });
}

function botMoveTimeLeftMs(session: BotSession): number {
  return timeLeftMs(session);
}

async function requestBotHint(
  ws: WebSocket, session: BotSession | null, requestId: number | undefined, makeEngine: EngineFactory,
): Promise<void> {
  const respond = (data: Record<string, unknown>) => send(ws, 'hint', { request_id: requestId, ...data });
  if (!session || session.saved || session.chess.isGameOver() || session.chess.turn() !== session.userColor[0]) {
    respond({ best_uci: null });
    return;
  }
  if (session.hintSearch) {
    if (session.hintSearch.requestId !== requestId) respond({ best_uci: null, error: 'busy' });
    return;
  }

  const limit = (readHintLimit.get(session.user.id) as HintLimit | undefined)
    ?? { hint_mode: 'depth', hint_depth: HINT_LIMITS.defaultDepth };
  const budget = hintBudget(limit, botMoveTimeLeftMs(session));
  if (budget.movetimeMs <= 0) { respond({ best_uci: null, error: 'unavailable' }); return; }

  const fen = session.chess.fen();
  let engine: PlayEngine;
  try { engine = makeEngine(); }
  catch { respond({ best_uci: null, error: 'unavailable' }); return; }
  // A separate engine keeps move previews responsive during a timed hint.
  session.hintSearch = { requestId, engine };
  const isCurrent = () => session.hintSearch?.engine === engine && session.chess.fen() === fen;
  try {
    const result = await searchHint(engine, fen, budget);
    if (!isCurrent()) return;
    if (!result.bestMoveUci || botMoveTimeLeftMs(session) <= 0) { respond({ best_uci: null }); return; }
    const line = new Chess(fen);
    const bestSan = line.move(result.bestMoveUci).san;
    const pvSan = [bestSan];
    if (result.pv[0] === result.bestMoveUci) {
      for (const uci of result.pv.slice(1, 8)) {
        try { pvSan.push(line.move(uci).san); } catch { break; }
      }
    }
    const hintId = ++nextHintId;
    session.hintOffer = { id: hintId, ply: session.chess.history().length + 1, hint: { uci: result.bestMoveUci, san: bestSan } };
    respond({ best_uci: result.bestMoveUci, best_san: bestSan, reply_san: pvSan[1] ?? null, pv_san: pvSan, eval_cp: result.cp, hint_id: hintId });
  } catch {
    if (isCurrent()) respond({ best_uci: null, error: 'unavailable' });
  } finally {
    if (session.hintSearch?.engine === engine) session.hintSearch = null;
  }
}

// The page reports a hint once it is on screen, so a reply discarded after a
// move or a browse never counts as seen. The latest one per move is kept.
function recordShownHint(session: BotSession, hintId: unknown): void {
  const offer = session.hintOffer;
  if (!offer || offer.id !== hintId || session.saved || session.chess.isGameOver()) return;
  const ply = session.chess.history().length + 1;
  if (offer.ply !== ply || session.chess.turn() !== session.userColor[0]) return;
  session.hintOffer = null;
  session.liveHints[ply] = offer.hint;
  snapshot(session);
}

async function handleBotConnection(ws: WebSocket, user: AuthedUser, makeEngine: EngineFactory) {
  let session: BotSession | null = null;

  // What is resumable is answered by GET /api/games/live, before a socket is
  // opened at all; this socket's job is to resume, not to advertise.
  send(ws, 'hello', { user: { id: user.id, username: user.username, display_name: user.profile.display_name } });

  ws.on('message', async (raw) => {
    let msg: Record<string, unknown>;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    const type = msg.type as string;

    try {
      if (type === 'new_game') {
        if (session) {
          disposeBotSession(session);
          session = null;
        }
        const bot = findBot(msg.difficulty);
        const difficulty = bot?.id ?? engineLevel(msg.difficulty);
        // From a position: you play the colour you ask for (Game Review: your
        // own, from any move), else the side to move (Lab, "try this move
        // again"). When it isn't your turn, the bot moves first (below).
        const fromPosition = msg.fen === undefined ? null : startFromPosition(msg.fen, msg.moves ?? []);
        if (msg.fen !== undefined && !fromPosition) { send(ws, 'error', { message: 'invalid position' }); return; }
        const startFen = fromPosition ? new Chess(msg.fen as string).fen() : null;
        const askedColor = msg.color === 'white' || msg.color === 'black' ? msg.color : null;
        const userColor = fromPosition
          ? askedColor ?? (fromPosition.turn() === 'w' ? 'white' : 'black')
          : askedColor ?? 'white';
        const tcKey = (msg.time_control as string) ?? 'untimed';
        const tc = TIME_CONTROLS[tcKey] ?? null;
        const modelId = typeof msg.opponent_model === 'number' ? msg.opponent_model : null;
        const clone = modelId !== null ? loadClone(user.id, modelId, userColor) : namedBot(bot, userColor);
        if (modelId !== null && !clone) { send(ws, 'error', { message: 'opponent_not_found' }); return; }

        const engine = makeEngine();
        await engine.start();
        await engine.setOption('Threads', '1');
        await engine.setOption('Hash', '32');
        // A clone weakens itself by how it picks among the candidates, so its
        // engine searches at full strength.
        if (clone) await engine.setOption('UCI_LimitStrength', 'false');
        else await applyDifficulty(engine, DIFFICULTY[engineLevel(difficulty)]);
        await engine.newGame();

        session = {
          kind: 'bot', user,
          chess: fromPosition ?? new Chess(), engine, analysisEngine: null, analysisQueue: Promise.resolve(), hintSearch: null,
          liveHints: {}, hintOffer: null,
          difficulty, userColor,
          tcKey,
          timeControl: tc,
          whiteTimeMs: tc?.initial ?? 0,
          blackTimeMs: tc?.initial ?? 0,
          lastMoveAt: Date.now(),
          flagTimer: null,
          saved: false,
          startFen,
          clone,
          cancelled: false,
          cancelWait: null,
        };
        // Spelled out even for the normal start position (a black move at ply
        // 1 starts from there): the headers are what a resumed game, the
        // analyzer and Game Review read the start from.
        if (startFen) { session.chess.header('SetUp', '1'); session.chess.header('FEN', startFen); }
        // Starting a game replaces whatever was in progress — you only get one.
        snapshot(session);

        send(ws, 'game_started', {
          fen: session.chess.fen(), turn: session.chess.turn(),
          difficulty, userColor, time_control: tcKey,
          whiteTimeMs: session.whiteTimeMs, blackTimeMs: session.blackTimeMs,
          start_fen: startFen,
          history: session.chess.history(),
          clone: cloneInfo(clone),
        });

        watchBotClock(ws, session);
        if (session.chess.turn() !== userColor[0]) await playBotMove(ws, session);
      } else if (type === 'resume') {
        const row = loadLiveBotGame(user.id);
        if (!row) { send(ws, 'resume_failed', { message: 'no_game' }); return; }

        const chess = new Chess();
        try {
          if (row.pgn.trim()) chess.loadPgn(row.pgn, { strict: false });
        } catch (err) {
          console.warn('[live-bot] pgn restore failed', err);
          clearLiveBotGame(user.id);
          send(ws, 'resume_failed', { message: 'corrupt' });
          return;
        }
        if (chess.isGameOver()) {
          // Finished while we weren't looking (shouldn't happen — endBotGame
          // clears the row — but a resumed position must never be playable).
          clearLiveBotGame(user.id);
          send(ws, 'resume_failed', { message: 'no_game' });
          return;
        }

        if (session) {
          disposeBotSession(session);
          session = null;
        }

        const bot = findBot(row.difficulty);
        const difficulty = bot?.id ?? engineLevel(row.difficulty);
        const tcKey = row.time_control;
        const tc = TIME_CONTROLS[tcKey] ?? null;
        // The scouted player may have been deleted since: the game goes on
        // against the plain bot rather than not at all.
        const clone = row.opponent_model_id ? loadClone(user.id, row.opponent_model_id, row.user_color) : namedBot(bot, row.user_color);

        const engine = makeEngine();
        await engine.start();
        await engine.setOption('Threads', '1');
        await engine.setOption('Hash', '32');
        if (clone) await engine.setOption('UCI_LimitStrength', 'false');
        else await applyDifficulty(engine, DIFFICULTY[engineLevel(difficulty)]);
        await engine.newGame();

        // Clocks come back exactly as they were at the last move, and the
        // elapsed wall time is NOT charged. PvP does charge it, because over
        // there a human is sitting across the board waiting for you. Here the
        // opponent is a process that was not even running — flagging someone
        // for closing a tab would punish the very thing this release fixes.
        // Bot games are unrated, so there is nothing to protect.
        session = {
          kind: 'bot', user,
          chess, engine, analysisEngine: null, analysisQueue: Promise.resolve(), hintSearch: null,
          liveHints: JSON.parse(row.live_hints_json) as LiveHints, hintOffer: null,
          difficulty, userColor: row.user_color,
          tcKey,
          timeControl: tc,
          whiteTimeMs: row.white_time_ms ?? tc?.initial ?? 0,
          blackTimeMs: row.black_time_ms ?? tc?.initial ?? 0,
          lastMoveAt: Date.now(),
          flagTimer: null,
          saved: false,
          startFen: startFenOf(chess, row.pgn) ?? null,
          clone,
          cancelled: false,
          cancelWait: null,
        };
        // Put the headers back if chess.js dropped them on load, so the saved
        // game still reads as one from a position.
        if (session.startFen) { chess.header('SetUp', '1'); chess.header('FEN', session.startFen); }
        snapshot(session);

        send(ws, 'game_started', {
          fen: session.chess.fen(), turn: session.chess.turn(),
          difficulty, userColor: session.userColor, time_control: tcKey,
          whiteTimeMs: session.whiteTimeMs, blackTimeMs: session.blackTimeMs,
          history: session.chess.history(),
          start_fen: session.startFen,
          resumed: true,
          clone: cloneInfo(clone),
        });

        watchBotClock(ws, session);
        // You may have moved and then closed the tab before the bot replied.
        if (session.chess.turn() !== session.userColor[0]) await playBotMove(ws, session);
      } else if (type === 'move' && session) {
        const uci = msg.uci as string;
        if (!uci || uci.length < 4 || session.saved) return;
        const turn = session.chess.turn();
        const expected = session.userColor[0];
        if (turn !== expected) { send(ws, 'error', { message: 'not your turn' }); return; }

        if (session.timeControl) {
          const elapsed = Date.now() - session.lastMoveAt;
          if (turn === 'w') session.whiteTimeMs -= elapsed; else session.blackTimeMs -= elapsed;
          if ((turn === 'w' ? session.whiteTimeMs : session.blackTimeMs) <= 0) {
            const over = timeoutOutcome(session.chess);
            await endBotGame(ws, session, over.result, over.reason);
            return;
          }
          if (turn === 'w') session.whiteTimeMs += session.timeControl.increment;
          else session.blackTimeMs += session.timeControl.increment;
          session.lastMoveAt = Date.now();
        }

        const fenBefore = session.chess.fen();
        const move = session.chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci.slice(4) || undefined });
        if (!move) { send(ws, 'error', { message: 'illegal move' }); return; }
        cancelBotHint(session);
        session.hintOffer = null;

        send(ws, 'move_made', {
          fen: session.chess.fen(), san: move.san, uci, by: 'user',
          whiteTimeMs: session.whiteTimeMs, blackTimeMs: session.blackTimeMs,
        });

        // Capture the post-user-move state SYNCHRONOUSLY before the bot moves.
        // (Reading session.chess.fen() inside the async IIFE was racing with playBotMove.)
        const fenAfterUserMove = session.chess.fen();
        const userPly = session.chess.history().length;
        void runOnAnalysisEngine(session, async () => {
          try {
            const a = await ensureAnalysisEngine(session!, makeEngine);
            const result = await quickClassify({
              engine: a, fenBefore, fenAfter: fenAfterUserMove,
              moveUci: uci, depth: 10,
            });
            send(ws, 'move_classified', {
              ply: userPly, uci,
              classification: result.classification,
              cp_loss: result.cp_loss,
              best_uci: result.best_uci,
              best_san: result.best_san,
              by: 'user',
            });
            // Auto-pedagogical coach: when the user's coach_behavior is
            // `always_on_pedagogical` AND the move was a blunder/mistake,
            // fire a 2-sentence "what went wrong" stream. Gated by the coach
            // LLM being configured + user setting; never fires for routine moves.
            if (
              user.profile.coach_behavior === 'always_on_pedagogical' &&
              llmConfigured() &&
              (result.classification === 'blunder' || result.classification === 'mistake')
            ) {
              try {
                const answer = await coachExplain({
                  fen: fenBefore,
                  player: userPly % 2 === 1 ? 'White' : 'Black',
                  played_san: move.san,
                  best_san: result.best_san,
                  classification: result.classification,
                  cp_loss: result.cp_loss,
                  user_perspective: true,
                }, user.id, user.profile.language, user.profile.audience, { numPredict: 200, temperature: 0.2, purpose: 'coach_auto' });
                send(ws, 'coach_chunk', { ply: userPly, text: answer.text });
                send(ws, 'coach_done', { ply: userPly, text: answer.text, actions: answer.actions });
              } catch (err) {
                console.warn('[auto-coach] failed', err);
              }
            }
          } catch (err) {
            console.error('[classify-user-move]', err);
          }
        });

        snapshot(session);
        watchBotClock(ws, session);

        if (await checkBotGameOver(ws, session)) return;
        await playBotMove(ws, session);
      } else if (type === 'preview_move' && session) {
        // Used by kid mode — pre-evaluate before committing
        const uci = msg.uci as string;
        if (!uci || uci.length < 4) return;
        const fenBefore = session.chess.fen();
        const probe = new Chess(fenBefore);
        const m = probe.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci.slice(4) || undefined });
        if (!m) { send(ws, 'preview_result', { ok: false, message: 'illegal' }); return; }
        const fenAfter = probe.fen();
        await runOnAnalysisEngine(session, async () => {
          try {
            const a = await ensureAnalysisEngine(session!, makeEngine);
            const result = await quickClassify({
              engine: a, fenBefore, fenAfter,
              moveUci: uci, depth: 10,
            });
            send(ws, 'preview_result', { ok: true, uci, ...result });
          } catch (err) {
            send(ws, 'preview_result', { ok: false, message: (err as Error).message });
          }
        });
      } else if (type === 'resign' && session) {
        await endBotGame(ws, session, session.userColor === 'white' ? '0-1' : '1-0', 'resignation');
      } else if (type === 'request_hint') {
        await requestBotHint(ws, session, typeof msg.request_id === 'number' ? msg.request_id : undefined, makeEngine);
      } else if (type === 'cancel_hint' && session?.hintSearch && session.hintSearch.requestId === msg.request_id) {
        cancelBotHint(session);
      } else if (type === 'hint_shown' && session) {
        recordShownHint(session, msg.hint_id);
      }
    } catch (err) {
      send(ws, 'error', { message: err instanceof Error ? err.message : String(err) });
    }
  });

  ws.on('close', () => {
    if (session) {
      disposeBotSession(session);
    }
  });
}

/** The clone's move: from the book if this position is in it, otherwise one
 *  of Stockfish's candidates picked the scouted player's way. `book` says
 *  how often they chose it here, for the "their move in 7 of 10 games" line.
 *  `gapCp` is the gap between the best two candidates when there are two, for
 *  the think delay; null from the book, a wild move, or a single candidate. */
async function cloneMove(session: BotSession, clone: CloneState): Promise<{ uci: string; book: { games: number; total: number } | null; gapCp: number | null } | null> {
  const fen = session.chess.fen();
  const book = clone.model && sampleBookMove(clone.model, clone.color, fen);
  if (book) {
    return { uci: book.uci, book: { games: book.games, total: book.total }, gapCp: null };
  }
  if (Math.random() < wildMoveChance(clone.rating)) {
    const wild = pickStyleMove(fen, clone.rates);
    if (wild) return { uci: wild, book: null, gapCp: null };
  }
  const ev = await session.engine.evaluateMulti(fen, cloneDepth(clone.rating), 5);
  const scores = ev.candidates.map((c) => scoreCp(c.cp, c.mate)).sort((a, b) => b - a);
  const gapCp = scores.length >= 2 ? scores[0]! - scores[1]! : null;
  const probe = new Chess(fen);
  const cands = [];
  for (const c of ev.candidates) {
    const uci = c.pv[0];
    if (!uci) continue;
    try {
      const m = probe.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci.slice(4) || undefined });
      probe.undo();
      cands.push({ uci, cp: scoreCp(c.cp, c.mate), shape: moveShape(m) });
    } catch { /* a line the engine reported from a stale position */ }
  }
  const uci = pickHumanMove(cands, clone.rates, clone.rating) ?? ev.bestMoveUci;
  return uci ? { uci, book: null, gapCp } : null;
}

async function playBotMove(ws: WebSocket, session: BotSession) {
  const turnStart = session.lastMoveAt;
  const fenBefore = session.chess.fen();

  let picked: { uci: string; book: { games: number; total: number } | null; gapCp: number | null } | null;
  if (session.clone) {
    picked = await cloneMove(session, session.clone);
  } else {
    const conf = DIFFICULTY[engineLevel(session.difficulty)];
    // Strength is now baked in via UCI_LimitStrength/UCI_Elo at session start —
    // we only pass the search budget here.
    const timeMod = session.timeControl ?
      Math.pow(session.timeControl.initial, .48) :
      conf.movetimeMs * 1.28; // give the bot some more time in longer games,
                              // or perhaps simply wait idle until we play the move.
                              // it feels odd if every move by a 'kid' comes faster
                              // than a human can comprehend.
    const uci = await session.engine.bestMove(fenBefore, {
      movetimeMs: (conf.movetimeMs * .72) + (Math.random() * timeMod),
      depth: conf.depth
    });
    picked = uci ? { uci, book: null, gapCp: null } : null;
  }
  if (!picked) return;
  // The game may have been resigned, replaced, resumed or disconnected while
  // the engine was searching: its move must never land on the new position.
  if (session.saved || session.cancelled || session.chess.fen() !== fenBefore) return;

  const elapsedMs = Math.max(0, Date.now() - turnStart);
  const signals = readThinkSignals(session.chess, {
    candidateGapCp: picked.gapCp,
    book: !!picked.book,
  });
  const waitMs = thinkTimeMs({
    difficulty: session.clone ? undefined : session.difficulty,
    rating: session.clone?.rating ?? null,
    remainingMs: session.timeControl ? timeLeftMs(session) : Infinity,
    incrementMs: session.timeControl?.increment ?? 0,
    elapsedMs,
    signals,
    rng: Math.random,
  });
  await waitForBotThink(session, waitMs);
  if (session.saved || session.cancelled || session.chess.fen() !== fenBefore) return;
  return applyBotMove(ws, session, picked.uci, picked.book);
}

async function applyBotMove(ws: WebSocket, session: BotSession, uci: string, book: { games: number; total: number } | null) {
  if (session.saved || session.cancelled) return; // over while the bot was thinking
  if (session.timeControl) {
    const elapsed = Date.now() - session.lastMoveAt;
    const turn = session.chess.turn();
    if (turn === 'w') session.whiteTimeMs -= elapsed; else session.blackTimeMs -= elapsed;
    session.lastMoveAt = Date.now();
    if ((turn === 'w' ? session.whiteTimeMs : session.blackTimeMs) <= 0) {
      const over = timeoutOutcome(session.chess);
      await endBotGame(ws, session, over.result, over.reason);
      return;
    }
  }
  const move = session.chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci.slice(4) || undefined });
  if (!move) return;
  send(ws, 'move_made', {
    fen: session.chess.fen(), san: move.san, uci, by: 'engine',
    whiteTimeMs: session.whiteTimeMs, blackTimeMs: session.blackTimeMs,
    book,
  });
  snapshot(session);
  watchBotClock(ws, session);
  await checkBotGameOver(ws, session);
}

function watchBotClock(ws: WebSocket, session: BotSession): void {
  watchClock(session, () => {
    const over = timeoutOutcome(session.chess);
    endBotGame(ws, session, over.result, over.reason).catch((err) => console.error('[bot] timeout failed', err));
  });
}

async function checkBotGameOver(ws: WebSocket, session: BotSession): Promise<boolean> {
  if (!session.chess.isGameOver()) return false;
  let result: '1-0' | '0-1' | '1/2-1/2' = '1/2-1/2';
  let reason: string = 'draw';
  if (session.chess.isCheckmate()) {
    result = session.chess.turn() === 'w' ? '0-1' : '1-0';
    reason = 'checkmate';
  } else if (session.chess.isStalemate()) reason = 'stalemate';
  else if (session.chess.isThreefoldRepetition()) reason = 'repetition';
  else if (session.chess.isInsufficientMaterial()) reason = 'insufficient_material';
  else if (session.chess.isDraw()) reason = 'fifty_move_or_draw';
  await endBotGame(ws, session, result, reason);
  return true;
}

async function endBotGame(ws: WebSocket, session: BotSession, result: '1-0' | '0-1' | '1/2-1/2', reason: string) {
  if (session.saved) return;
  cancelBotHint(session);
  cancelBotWait(session);
  stopClock(session);
  session.saved = true;
  // The game is about to become a `games` row; there is nothing left to resume.
  clearLiveBotGame(session.user.id);

  const userId = session.user.id;
  const botName = session.clone ? (session.clone.model ? `${session.clone.username} (clone)` : `${session.clone.username} (bot)`) : `Stockfish (${session.difficulty})`;
  // The named bot this game is against (Play → Bots crowns); a clone or the
  // plain engine is not one of them.
  const botId = session.clone?.model ? null : findBot(session.difficulty)?.id ?? null;
  const white = session.userColor === 'white' ? session.user.profile.display_name : botName;
  const black = session.userColor === 'black' ? session.user.profile.display_name : botName;
  const event = session.clone?.model ? 'Local game vs clone' : 'Local game vs bot';

  session.chess.header('Event', session.startFen ? `${event}, from a position` : event);
  session.chess.header('White', white);
  session.chess.header('Black', black);
  session.chess.header('Result', result);
  session.chess.header('Termination', reason);
  session.chess.header('Date', new Date().toISOString().slice(0, 10).replace(/-/g, '.'));
  const pgn = session.chess.pgn();

  const tcString = session.timeControl
    ? `${session.timeControl.initial / 1000}+${session.timeControl.increment / 1000}`
    : 'untimed';
  const tcClass = classifyTimeControl(tcString);
  // A hint for the unplayed turn before a resignation or timeout has no move card.
  const { [session.chess.history().length + 1]: _unplayed, ...playedHints } = session.liveHints;
  const r = db.prepare(`
    INSERT INTO games (user_id, source, external_id, pgn, white, black, result, time_control, end_time, user_color, rated, time_class, start_fen, live_hints_json, bot_id)
    VALUES (?, 'played', ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)
  `).run(
    userId,
    `local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    pgn, white, black,
    result === '1-0' && session.userColor === 'white' || result === '0-1' && session.userColor === 'black' ? 'win'
      : result === '1/2-1/2' ? 'draw' : 'loss',
    tcString,
    new Date().toISOString(),
    session.userColor,
    tcClass,
    session.startFen,
    JSON.stringify(playedHints),
    botId,
  );
  const gameId = Number(r.lastInsertRowid);
  // Saved first, announced second, with the id on the announcement: the page
  // closes a bot socket as soon as the game is over, and a separate
  // `game_saved` sent after `game_over` was regularly lost that way — the
  // game-over card then spun on "Saving game…" forever. `game_saved` is kept
  // for older clients.
  send(ws, 'game_over', { result, reason, fen: session.chess.fen(), game_id: gameId });
  send(ws, 'game_saved', { game_id: gameId });

  session.engine.quit().catch(() => { /* ignore */ });
  // Through the analysis queue: the last move's classification may still be
  // running on this engine ("engine not started" in the log otherwise).
  void runOnAnalysisEngine(session, async () => {
    await session.analysisEngine?.quit().catch(() => { /* ignore */ });
  });
  setImmediate(async () => {
    try {
      // As the game's analysis run: opening the game right away shows it as
      // running (with progress) rather than offering a second Analyze.
      await runAnalysisJob(gameId, userId, 14, async (onProgress) => {
        const analysis = await analyzePgn(pgn, 14, onProgress);
        // The full row — key moments and phase split included — so the written
        // Game Review has what it needs without a second analysis.
        saveAnalysis(gameId, analysis);
        return analysis;
      });
      kickAutoReview();
    } catch (err) {
      console.error('[auto-analyze]', err);
    }
  });
}

// ---- PVP GAME ----

interface GameDbRow {
  id: number; user_id: number; opponent_user_id: number | null;
  white: string; black: string;
  user_color: 'white' | 'black'; time_control: string;
  external_id: string; pgn: string;
  white_time_ms: number | null; black_time_ms: number | null; last_move_at: string | null;
  rated: number | null; time_class: string | null; end_time: string | null;
}

// Persist clocks + last-move timestamp on every PvP move so a refresh / server
// restart can rehydrate the session without rolling clocks back to "initial"
// or, worse, gifting the opponent the time elapsed since their last move.
function persistPvpClocks(session: PvpSession): void {
  db.prepare(`UPDATE games SET white_time_ms = ?, black_time_ms = ?, last_move_at = ?, pgn = ?
              WHERE external_id = ?`)
    .run(session.whiteTimeMs, session.blackTimeMs, new Date(session.lastMoveAt).toISOString(),
         session.chess.pgn(), session.external_id);
}

/** A PvP game from its row: either player's, both hold the same game. */
function restorePvpSession(row: GameDbRow): PvpSession | null {
  // Find paired (opponent's) game row to discover opponent user id
  const opponentId = row.opponent_user_id ?? null;
  if (!opponentId) return null;
  // The row holds a "<base>+<inc>" seconds string (or 'untimed'), never a
  // preset keyword — resolveTimeControl handles both.
  const tc = resolveTimeControl(row.time_control);
  // Hydrate chess state from saved PGN if present (lets us resume after
  // a server restart or a F5 refresh in the middle of a game).
  const chess = new Chess();
  if (row.pgn && row.pgn.trim()) {
    try { chess.loadPgn(row.pgn, { strict: false }); } catch (err) { console.warn('[pvp] pgn restore failed', err); }
  }
  // Restore the running clocks so a refresh doesn't reset the game to its
  // initial time control. Charge the side-to-move for any wall time elapsed
  // since the last move was persisted — otherwise a player who refreshes
  // mid-think would gift their opponent that span. If the game has no saved
  // state yet (first connection on a fresh challenge), fall back to initial.
  let whiteMs = row.white_time_ms;
  let blackMs = row.black_time_ms;
  let lastMoveAt = row.last_move_at ? Date.parse(row.last_move_at) : NaN;
  if (whiteMs == null || blackMs == null || !Number.isFinite(lastMoveAt)) {
    whiteMs = tc?.initial ?? 0;
    blackMs = tc?.initial ?? 0;
    lastMoveAt = Date.now();
  } else if (tc && row.end_time === null) {
    const elapsed = Math.max(0, Date.now() - lastMoveAt);
    if (chess.turn() === 'w') whiteMs = Math.max(0, whiteMs - elapsed);
    else                       blackMs = Math.max(0, blackMs - elapsed);
    lastMoveAt = Date.now();
  }
  return {
    kind: 'pvp',
    game_id: row.id,
    external_id: row.external_id,
    chess,
    white: row.user_color === 'white'
      ? { user_id: row.user_id, ws: null, display_name: row.white, color: 'white' }
      : { user_id: opponentId, ws: null, display_name: row.white, color: 'white' },
    black: row.user_color === 'black'
      ? { user_id: row.user_id, ws: null, display_name: row.black, color: 'black' }
      : { user_id: opponentId, ws: null, display_name: row.black, color: 'black' },
    timeControl: tc,
    whiteTimeMs: whiteMs,
    blackTimeMs: blackMs,
    lastMoveAt,
    flagTimer: null,
    // A finished game can be looked at and offered a rematch, never played on.
    saved: row.end_time !== null,
    analysisEngine: null,
    analysisQueue: Promise.resolve(),
    drawOffer: null,
    takebackRequest: null,
    rematchOffer: null,
    rematchGame: null,
  };
}

async function handlePvpConnection(ws: WebSocket, user: AuthedUser, gameId: number, makeEngine: EngineFactory) {
  // Resolve game (this user's perspective row)
  const row = db.prepare(`SELECT * FROM games WHERE id = ? AND user_id = ?`).get(gameId, user.id) as GameDbRow | undefined;
  if (!row) {
    send(ws, 'error', { message: 'game_not_found' });
    ws.close();
    return;
  }

  let session = pvpSessions.get(row.external_id);
  if (!session) {
    session = restorePvpSession(row) ?? undefined;
    if (!session) {
      send(ws, 'error', { message: 'no_opponent' });
      ws.close();
      return;
    }
    pvpSessions.set(row.external_id, session);
  }

  const myColor: 'white' | 'black' = row.user_color;
  const me: PvpPlayer = myColor === 'white' ? session.white : session.black;
  me.ws = ws;
  const opp: PvpPlayer = myColor === 'white' ? session.black : session.white;

  send(ws, 'pvp_hello', {
    game_id: gameId,
    fen: session.chess.fen(),
    your_color: myColor,
    you: { user_id: me.user_id, display_name: me.display_name },
    opponent: { user_id: opp.user_id, display_name: opp.display_name, online: !!opp.ws },
    time_control: row.time_control,
    ...(session.saved ? { whiteTimeMs: session.whiteTimeMs, blackTimeMs: session.blackTimeMs } : clocksNow(session)),
    history: session.chess.history(),
    turn: session.chess.turn(),
    draw_offer: session.drawOffer,
    takeback_request: session.takebackRequest,
  });
  if (opp.ws) send(opp.ws, 'opponent_status', { online: true });
  if (session.saved) {
    const { Result, Termination } = session.chess.getHeaders();
    send(ws, 'game_over', { result: Result, reason: Termination ?? '', fen: session.chess.fen(), game_id: gameId });
  } else {
    watchPvpClock(session);
  }

  ws.on('message', async (raw) => {
    let msg: Record<string, unknown>;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    const type = msg.type as string;

    if (!session) return;

    try {
      if (type === 'move') {
        const uci = msg.uci as string;
        if (!uci || uci.length < 4 || session.saved) return;
        const turn = session.chess.turn();
        if ((turn === 'w' && me !== session.white) || (turn === 'b' && me !== session.black)) {
          send(ws, 'error', { message: 'not your turn' });
          return;
        }

        if (session.timeControl) {
          const elapsed = Date.now() - session.lastMoveAt;
          if (turn === 'w') session.whiteTimeMs -= elapsed; else session.blackTimeMs -= elapsed;
          if ((turn === 'w' ? session.whiteTimeMs : session.blackTimeMs) <= 0) {
            const over = timeoutOutcome(session.chess);
            await endPvpGame(session, over.result, over.reason);
            return;
          }
          if (turn === 'w') session.whiteTimeMs += session.timeControl.increment;
          else session.blackTimeMs += session.timeControl.increment;
          session.lastMoveAt = Date.now();
        }

        const move = session.chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci.slice(4) || undefined });
        if (!move) { send(ws, 'error', { message: 'illegal move' }); return; }
        // A move answers any standing offer: the position it referred to is gone.
        session.drawOffer = null;
        session.takebackRequest = null;

        const payload = {
          type: 'move_made',
          fen: session.chess.fen(), san: move.san, uci, by: 'opponent',
          whiteTimeMs: session.whiteTimeMs, blackTimeMs: session.blackTimeMs,
        };
        // To opponent: the move came from "opponent". To self: came from "user".
        if (opp.ws) opp.ws.send(JSON.stringify(payload));
        send(ws, 'move_made', { ...payload, by: 'user' });

        // Persist clocks + PGN so a refresh on either side picks up exactly
        // here, charging only wall time elapsed since this update.
        try { persistPvpClocks(session); } catch (err) { console.warn('[pvp] persist failed', err); }
        watchPvpClock(session);

        if (await checkPvpGameOver(session)) return;
      } else if (type === 'preview_move') {
        const uci = msg.uci as string;
        if (!uci || uci.length < 4) return;
        const fenBefore = session.chess.fen();
        const probe = new Chess(fenBefore);
        const m = probe.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci.slice(4) || undefined });
        if (!m) { send(ws, 'preview_result', { ok: false, message: 'illegal' }); return; }
        const fenAfter = probe.fen();
        await runOnAnalysisEngine(session, async () => {
          try {
            const a = await ensureAnalysisEngine(session!, makeEngine);
            const result = await quickClassify({
              engine: a, fenBefore, fenAfter,
              moveUci: uci, depth: 10,
            });
            send(ws, 'preview_result', { ok: true, uci, ...result });
          } catch (err) {
            send(ws, 'preview_result', { ok: false, message: (err as Error).message });
          }
        });
      } else if (type === 'resign') {
        await endPvpGame(session, myColor === 'white' ? '0-1' : '1-0', 'resignation');

      // ---- Draw offers ------------------------------------------------------
      } else if (type === 'offer_draw') {
        if (session.saved) return;
        if (session.drawOffer === opp.color) {
          // Both sides want it: that's an acceptance.
          await endPvpGame(session, '1/2-1/2', 'agreement');
          return;
        }
        session.drawOffer = myColor;
        send(ws, 'draw_offered', { by: myColor });
        if (opp.ws) send(opp.ws, 'draw_offered', { by: myColor });
      } else if (type === 'accept_draw') {
        if (session.saved || session.drawOffer !== opp.color) return;
        await endPvpGame(session, '1/2-1/2', 'agreement');
      } else if (type === 'decline_draw') {
        if (session.drawOffer !== opp.color) return;
        session.drawOffer = null;
        send(ws, 'draw_declined', { by: myColor });
        if (opp.ws) send(opp.ws, 'draw_declined', { by: myColor });

      // ---- Takebacks ---------------------------------------------------------
      } else if (type === 'request_takeback') {
        if (session.saved) return;
        // Nothing of mine to take back yet.
        const mine = session.chess.history().length >= (session.chess.turn() === myColor[0] ? 2 : 1);
        if (!mine) return;
        if (session.takebackRequest === opp.color) return; // theirs is pending; answer it instead
        session.takebackRequest = myColor;
        send(ws, 'takeback_requested', { by: myColor });
        if (opp.ws) send(opp.ws, 'takeback_requested', { by: myColor });
      } else if (type === 'accept_takeback') {
        if (session.saved || session.takebackRequest !== opp.color) return;
        applyTakeback(session, opp.color);
        session.takebackRequest = null;
        session.drawOffer = null;
        const payload = {
          fen: session.chess.fen(), history: session.chess.history(), turn: session.chess.turn(),
          whiteTimeMs: session.whiteTimeMs, blackTimeMs: session.blackTimeMs, by: opp.color,
        };
        send(ws, 'takeback_applied', payload);
        if (opp.ws) send(opp.ws, 'takeback_applied', payload);
        try { persistPvpClocks(session); } catch (err) { console.warn('[pvp] persist failed', err); }
        watchPvpClock(session);
      } else if (type === 'decline_takeback') {
        if (session.takebackRequest !== opp.color) return;
        session.takebackRequest = null;
        send(ws, 'takeback_declined', { by: myColor });
        if (opp.ws) send(opp.ws, 'takeback_declined', { by: myColor });

      // ---- Rematch (only once the game is over) ------------------------------
      } else if (type === 'offer_rematch' || type === 'accept_rematch') {
        if (!session.saved) return;
        if (session.rematchGame) {
          send(ws, 'rematch_start', { game_id: myColor === 'white' ? session.rematchGame.blackGameId : session.rematchGame.whiteGameId });
          return;
        }
        if (session.rematchOffer === opp.color) {
          // Colours swap: last game's white plays black.
          const pair = createPvpGamePair({
            externalId: `pvp-r${session.game_id}-${Date.now()}`,
            whiteUserId: session.black.user_id,
            blackUserId: session.white.user_id,
            whiteName: session.black.display_name,
            blackName: session.white.display_name,
            timeControl: session.timeControl ? `${session.timeControl.initial / 1000}+${session.timeControl.increment / 1000}` : 'untimed',
          });
          session.rematchGame = pair;
          // Old white is the new black, and vice versa.
          if (session.white.ws) send(session.white.ws, 'rematch_start', { game_id: pair.blackGameId });
          if (session.black.ws) send(session.black.ws, 'rematch_start', { game_id: pair.whiteGameId });
          return;
        }
        if (type === 'accept_rematch') return; // nothing to accept
        session.rematchOffer = myColor;
        send(ws, 'rematch_offered', { by: myColor });
        if (opp.ws) send(opp.ws, 'rematch_offered', { by: myColor });
      } else if (type === 'decline_rematch') {
        if (session.rematchOffer !== opp.color) return;
        session.rematchOffer = null;
        send(ws, 'rematch_declined', { by: myColor });
        if (opp.ws) send(opp.ws, 'rematch_declined', { by: myColor });

      } else if (type === 'request_hint') {
        const turn = session.chess.turn();
        const isMyTurn = (turn === 'w' && me === session.white) || (turn === 'b' && me === session.black);
        if (!isMyTurn) { send(ws, 'hint', { best_uci: null, error: 'not_your_turn' }); return; }
        const fen = session.chess.fen();
        await runOnAnalysisEngine(session, async () => {
          try {
            const a = await ensureAnalysisEngine(session!, makeEngine);
            const ev = await a.evaluate(fen, 12);
            send(ws, 'hint', { best_uci: ev.bestMoveUci, eval_cp: ev.cp });
          } catch (err) {
            send(ws, 'hint', { best_uci: null, error: (err as Error).message });
          }
        });
      }
    } catch (err) {
      send(ws, 'error', { message: err instanceof Error ? err.message : String(err) });
    }
  });

  ws.on('close', () => {
    if (!session) return;
    if (me.ws === ws) me.ws = null;
    if (opp.ws) send(opp.ws, 'opponent_status', { online: false });
    // If neither side is connected, drop the analysis engine now instead of
    // letting it idle until the 15-minute sweep. Reconnecting players get a
    // fresh one from ensureAnalysisEngine on demand.
    //
    // Through the analysis queue, like the bot path: a hint or blunder preview
    // may still be running on this engine, and killing it underneath its own
    // evaluate() both fails that request and lets a reconnecting player start a
    // replacement engine while this one is still winding down.
    if (!me.ws && !opp.ws && session.analysisEngine) {
      const dying = session;
      void runOnAnalysisEngine(dying, async () => {
        // Somebody came back while we waited our turn — keep their engine.
        if (dying.white.ws || dying.black.ws) return;
        await dying.analysisEngine?.quit().catch(() => { /* ignore */ });
        dying.analysisEngine = null;
      });
    }
  });
}

function watchPvpClock(session: PvpSession): void {
  watchClock(session, () => {
    // Opened, never played and left again: nobody lost that game.
    if (!session.white.ws && !session.black.ws && session.chess.history().length === 0) return;
    const over = timeoutOutcome(session.chess);
    endPvpGame(session, over.result, over.reason).catch((err) => console.error('[pvp] timeout failed', err));
  });
}

/** Time also runs out in games nobody has open — both players left, or the
 *  server was restarted — and the one who waited should find a win, not a game
 *  still "in progress". Only games recent enough to be listed as current. */
export async function endTimedOutGames(): Promise<void> {
  const rows = db.prepare(`SELECT * FROM games
    WHERE source = 'pvp' AND user_color = 'white' AND end_time IS NULL
      AND time_control != 'untimed' AND last_move_at > datetime('now', '-14 days')`).all() as GameDbRow[];
  for (const row of rows) {
    if (pvpSessions.has(row.external_id)) continue; // open: its own timer decides
    const session = restorePvpSession(row);
    if (!session || timeLeftMs(session) > 0 || session.chess.isGameOver()) continue;
    const over = timeoutOutcome(session.chess);
    await endPvpGame(session, over.result, over.reason);
  }
}

async function checkPvpGameOver(session: PvpSession): Promise<boolean> {
  if (!session.chess.isGameOver()) return false;
  let result: '1-0' | '0-1' | '1/2-1/2' = '1/2-1/2';
  let reason: string = 'draw';
  if (session.chess.isCheckmate()) {
    result = session.chess.turn() === 'w' ? '0-1' : '1-0';
    reason = 'checkmate';
  } else if (session.chess.isStalemate()) reason = 'stalemate';
  else if (session.chess.isThreefoldRepetition()) reason = 'repetition';
  else if (session.chess.isInsufficientMaterial()) reason = 'insufficient_material';
  else if (session.chess.isDraw()) reason = 'fifty_move_or_draw';
  await endPvpGame(session, result, reason);
  return true;
}

async function endPvpGame(session: PvpSession, result: '1-0' | '0-1' | '1/2-1/2', reason: string) {
  if (session.saved) return;
  stopClock(session);
  session.saved = true;
  const payload = { type: 'game_over', result, reason, fen: session.chess.fen() };
  if (session.white.ws) session.white.ws.send(JSON.stringify(payload));
  if (session.black.ws) session.black.ws.send(JSON.stringify(payload));

  session.chess.header('Event', 'Local PvP game');
  session.chess.header('White', session.white.display_name);
  session.chess.header('Black', session.black.display_name);
  session.chess.header('Result', result);
  session.chess.header('Termination', reason);
  session.chess.header('Date', new Date().toISOString().slice(0, 10).replace(/-/g, '.'));
  const pgn = session.chess.pgn();

  // Update both DB rows (one per user) with PGN + result
  function userResult(color: 'white' | 'black'): 'win' | 'loss' | 'draw' {
    if (result === '1/2-1/2') return 'draw';
    if (result === '1-0') return color === 'white' ? 'win' : 'loss';
    return color === 'black' ? 'win' : 'loss';
  }
  const endTime = new Date().toISOString();
  // The clocks as the game ended, so a game lost on time reads 0:00 later on.
  session.whiteTimeMs = Math.max(0, session.whiteTimeMs);
  session.blackTimeMs = Math.max(0, session.blackTimeMs);
  persistPvpClocks(session);
  db.prepare(`UPDATE games SET pgn = ?, result = ?, end_time = ? WHERE external_id = ? AND user_color = 'white'`)
    .run(pgn, userResult('white'), endTime, session.external_id);
  db.prepare(`UPDATE games SET pgn = ?, result = ?, end_time = ? WHERE external_id = ? AND user_color = 'black'`)
    .run(pgn, userResult('black'), endTime, session.external_id);

  // Notify both with their personal game id so they can navigate to review
  for (const color of ['white', 'black'] as const) {
    const player = color === 'white' ? session.white : session.black;
    const row = db.prepare(`SELECT id FROM games WHERE external_id = ? AND user_color = ?`).get(session.external_id, color) as { id: number } | undefined;
    if (player.ws && row) send(player.ws, 'game_saved', { game_id: row.id });
  }

  if (session.analysisEngine) session.analysisEngine.quit().catch(() => { /* ignore */ });
  pvpSessions.delete(session.external_id);

  // Apply Glicko-1 rating updates if the game was rated.
  applyRatedUpdate(session, result);

  // Post-game analysis for both rows (full engine resources — the players watch it)
  setImmediate(async () => {
    try {
      // Look up the games row (any color) to get rating + opponent context for the
      // performance-rating estimator. The rating-before columns were stamped by
      // applyRatedUpdate above (or remain null for unrated games).
      const ids = db.prepare(`SELECT id, user_id, user_color, opponent_rating_before, user_rd_before FROM games WHERE external_id = ?`).all(session.external_id) as { id: number; user_id: number; user_color: 'white' | 'black' | null; opponent_rating_before: number | null; user_rd_before: number | null }[];
      for (const r of ids) {
        const score = scoreFor(result, r.user_color ?? 'white');
        await runAnalysisJob(r.id, r.user_id, 14, async (onProgress) => {
          const analysis = await analyzePgnFull(pgn, 14, {
            score,
            userColor: r.user_color ?? 'white',
            opponentRating: r.opponent_rating_before,
            opponentRd: r.user_rd_before,
          }, onProgress);
          saveAnalysis(r.id, analysis);
          return analysis;
        });
      }
      kickAutoReview();
      // Notify the still-connected sockets that analysis is ready
      for (const color of ['white', 'black'] as const) {
        const player = color === 'white' ? session.white : session.black;
        if (player.ws) send(player.ws, 'analysis_ready', {});
      }
    } catch (err) {
      console.error('[pvp-auto-analyze]', err);
    }
  });
}

function scoreFor(result: '1-0' | '0-1' | '1/2-1/2', color: 'white' | 'black'): 0 | 0.5 | 1 {
  if (result === '1/2-1/2') return 0.5;
  if (result === '1-0') return color === 'white' ? 1 : 0;
  return color === 'black' ? 1 : 0;
}

interface RatingRowDb { rating: number; rd: number; games_played: number; last_played_at: string | null }

/** Glicko-1 update for a finished rated PvP game. Idempotent — safe to call
 *  twice; the second invocation no-ops because `games.user_rating_after` is
 *  already populated. */
function applyRatedUpdate(session: PvpSession, result: '1-0' | '0-1' | '1/2-1/2'): void {
  // Look up both rows + the rating context.
  const rows = db.prepare(`
    SELECT id, user_id, user_color, opponent_user_id, time_class, rated, user_rating_after
    FROM games WHERE external_id = ?
  `).all(session.external_id) as { id: number; user_id: number; user_color: 'white' | 'black'; opponent_user_id: number | null; time_class: string | null; rated: number | null; user_rating_after: number | null }[];

  if (rows.length === 0) return;
  // Already updated? Skip.
  if (rows.some((r) => r.user_rating_after != null)) return;
  // Pull the rated flag + time class from any row (they're equal across the pair).
  const sample = rows[0]!;
  if (sample.rated !== 1) return;
  const tc = (sample.time_class as TimeClass | null) ?? classifyTimeControl(null);
  if (!tc) return;

  // Identify white + black rows.
  const whiteRow = rows.find((r) => r.user_color === 'white');
  const blackRow = rows.find((r) => r.user_color === 'black');
  if (!whiteRow || !blackRow) return;
  if (!whiteRow.user_id || !blackRow.user_id) return;

  // Load (or create at defaults) ratings for both users in this time class.
  const whiteRating = loadOrInitRating(whiteRow.user_id, tc);
  const blackRating = loadOrInitRating(blackRow.user_id, tc);

  // Inflate RDs by idle days first.
  const now = Date.now();
  const wDays = whiteRating.last_played_at ? Math.max(0, (now - Date.parse(whiteRating.last_played_at)) / 86_400_000) : 0;
  const bDays = blackRating.last_played_at ? Math.max(0, (now - Date.parse(blackRating.last_played_at)) / 86_400_000) : 0;
  const whiteRdInflated = inflateRd(whiteRating.rd, wDays);
  const blackRdInflated = inflateRd(blackRating.rd, bDays);

  const update = updatePair({
    whiteR: whiteRating.rating, whiteRd: whiteRdInflated,
    blackR: blackRating.rating, blackRd: blackRdInflated,
    result,
  });

  const nowIso = new Date(now).toISOString();
  // Persist rating snapshots on both games rows + bump the per-pool ratings table.
  const tx = db.transaction(() => {
    db.prepare(`UPDATE games SET
        user_rating_before = ?, user_rating_after = ?,
        opponent_rating_before = ?, opponent_rating_after = ?,
        user_rd_before = ?, user_rd_after = ?
      WHERE id = ?`).run(
      whiteRating.rating, update.white.newR,
      blackRating.rating, update.black.newR,
      whiteRdInflated, update.white.newRd,
      whiteRow.id,
    );
    db.prepare(`UPDATE games SET
        user_rating_before = ?, user_rating_after = ?,
        opponent_rating_before = ?, opponent_rating_after = ?,
        user_rd_before = ?, user_rd_after = ?
      WHERE id = ?`).run(
      blackRating.rating, update.black.newR,
      whiteRating.rating, update.white.newR,
      blackRdInflated, update.black.newRd,
      blackRow.id,
    );
    upsertRating(whiteRow.user_id, tc, update.white.newR, update.white.newRd, nowIso);
    upsertRating(blackRow.user_id, tc, update.black.newR, update.black.newRd, nowIso);
    db.prepare(`INSERT INTO rating_history (game_id, user_id, time_class, rating_before, rating_after, rd_before, rd_after)
                VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(whiteRow.id, whiteRow.user_id, tc, whiteRating.rating, update.white.newR, whiteRdInflated, update.white.newRd);
    db.prepare(`INSERT INTO rating_history (game_id, user_id, time_class, rating_before, rating_after, rd_before, rd_after)
                VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(blackRow.id, blackRow.user_id, tc, blackRating.rating, update.black.newR, blackRdInflated, update.black.newRd);
  });
  tx();
}

function loadOrInitRating(userId: number, tc: TimeClass): RatingRowDb {
  const row = db.prepare(`SELECT rating, rd, games_played, last_played_at
                          FROM ratings WHERE user_id = ? AND time_class = ?`)
    .get(userId, tc) as RatingRowDb | undefined;
  if (row) return row;
  return { rating: GLICKO_DEFAULTS.rating, rd: GLICKO_DEFAULTS.rd, games_played: 0, last_played_at: null };
}

function upsertRating(userId: number, tc: TimeClass, rating: number, rd: number, lastIso: string): void {
  db.prepare(`INSERT INTO ratings (user_id, time_class, rating, rd, games_played, last_played_at)
              VALUES (?, ?, ?, ?, 1, ?)
              ON CONFLICT(user_id, time_class) DO UPDATE SET
                rating = excluded.rating,
                rd = excluded.rd,
                games_played = ratings.games_played + 1,
                last_played_at = excluded.last_played_at
            `).run(userId, tc, rating, rd, lastIso);
}
