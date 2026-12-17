import { Hono } from 'hono';
import { z } from 'zod';
import { Chess } from 'chess.js';
import { db } from '../db.js';
import { requireAuth } from '../auth/middleware.js';
import { createAnalysisEngine, engineResources } from '../chess/engine.js';
import {
  classifyByWpDrop, refineClassification, normalizeEval, cpToWinPct,
  cpLossForPly, cpLossForAcpl, moveAccuracy, estimateElo, estimateGamePerformance, BOOK_PLIES,
  winDropForPly, SCORING_VERSION,
} from '../chess/classifier.js';
import { gameAccuracy, type MoveAccPoint } from '../chess/accuracy.js';
import { extractKeyMoments } from '../chess/keyMoments.js';
import { lookupOpeningByEpd, fenToEpd, lookupOpeningFromPgn } from '../chess/openings.js';
import { startFenOf } from '../chess/startFen.js';
import { analysisJobFor, analysisJobOfUser, runAnalysisJob } from '../analysisJobs.js';
import type { AnalysisResult, AnalyzedMove, Color, KeyMomentSummary, PhaseSplit } from '../types.js';

const router = new Hono();
router.use('*', requireAuth);

const schema = z.object({
  game_id: z.number().int().positive(),
  depth: z.number().int().min(8).max(22).default(16),
  force: z.boolean().default(false),
});

// Single-flight guard: only one analysis per user at a time. Without this, a
// double-click on "Analyze" — or two browser tabs — spawns two concurrent
// Stockfish processes against the same PGN, doubling CPU and racing inserts.
// (A second request for a game that is already being analyzed — by this route
// or in the background — joins that run instead; see analysisJobs.ts.)
const inflight = new Map<number, Promise<unknown>>();
// Same idea for ad-hoc position evals — the "Explorer" view in the frontend
// keeps the engine fed as the user clicks through moves, and we don't want
// two boards racing each other.
const positionInflight = new Map<number, Promise<unknown>>();

const positionSchema = z.object({
  fen: z.string().min(10),
  depth: z.number().int().min(8).max(22).default(16),
  lines: z.number().int().min(1).max(5).default(3),
});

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

interface GameRow {
  pgn: string;
  user_color: 'white' | 'black' | null;
  opponent_user_id: number | null;
  time_class: string | null;
  user_rating_before: number | null;
  opponent_rating_before: number | null;
  user_rd_before: number | null;
  result: 'win' | 'loss' | 'draw' | string | null;
}

export function rowToAnalysis(row: AnalysisRow): AnalysisResult {
  return {
    depth: row.depth,
    accuracy_white: row.accuracy_white,
    accuracy_black: row.accuracy_black,
    estimated_elo_white: row.estimated_elo_white,
    estimated_elo_black: row.estimated_elo_black,
    performance_white: row.performance_white,
    performance_black: row.performance_black,
    opening_eco: row.opening_eco,
    opening_name: row.opening_name,
    key_moments: row.key_moments_json ? (JSON.parse(row.key_moments_json) as KeyMomentSummary[]) : [],
    phase_split: row.phase_split_json ? (JSON.parse(row.phase_split_json) as PhaseSplit) : null,
    moves: JSON.parse(row.moves_json) as AnalyzedMove[],
  };
}

// Progress of the run on a game, whoever started it: this route, the Chess.com
// background sync or the end-of-game analysis.
router.get('/status', (c) => {
  const user = c.get('user');
  const gameIdParam = c.req.query('game_id');
  const job = gameIdParam !== undefined ? analysisJobFor(Number(gameIdParam)) : analysisJobOfUser(user.id);
  if (!job || job.userId !== user.id) return c.json({ analyzing: false });
  return c.json({ analyzing: true, game_id: job.gameId, done: job.done, total: job.total, percent: job.percent });
});

router.post('/', async (c) => {
  const user = c.get('user');
  const body = await c.req.json().catch(() => null);
  const parsed = schema.safeParse(body);
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400);
  const { game_id, depth, force } = parsed.data;

  const game = db.prepare(`
    SELECT pgn, user_color, opponent_user_id, time_class,
           user_rating_before, opponent_rating_before, user_rd_before, result
      FROM games WHERE id = ? AND user_id = ?
  `).get(game_id, user.id) as GameRow | undefined;
  if (!game) return c.json({ error: 'not_found' }, 404);

  // Already being analyzed at least this deep (the background sync, the
  // end-of-game analysis, another tab): wait for that run rather than start a
  // second engine. A shallower run is not joined: runAnalysisJob waits it out.
  const running = analysisJobFor(game_id);
  if (running && running.depth >= depth) return c.json({ analysis: await running.promise, cached: false });

  if (inflight.has(user.id)) return c.json({ error: 'already_analyzing' }, 429);

  if (!force) {
    const existing = db.prepare('SELECT depth, scoring_version FROM analyses WHERE game_id = ?').get(game_id) as
      | { depth: number; scoring_version: number }
      | undefined;
    if (existing && existing.depth >= depth && existing.scoring_version >= SCORING_VERSION) {
      const cached = db.prepare(`SELECT depth, accuracy_white, accuracy_black,
                                        estimated_elo_white, estimated_elo_black,
                                        performance_white, performance_black,
                                        opening_eco, opening_name,
                                        key_moments_json, phase_split_json, moves_json
                                   FROM analyses WHERE game_id = ?`).get(game_id) as AnalysisRow;
      return c.json({ analysis: rowToAnalysis(cached), cached: true });
    }
  }

  const work = runAnalysisJob(game_id, user.id, depth, async (onProgress) => {
    const result = await analyzePgnFull(
      game.pgn,
      depth,
      {
        score: scoreFromResultForUser(game.result, game.user_color ?? 'white'),
        userColor: game.user_color ?? 'white',
        opponentRating: game.opponent_rating_before,
        // Opponent RD is not stored on the games row. Passing our own RD would
        // silently corrupt the performance-blend confidence weighting. Use null;
        // estimateGamePerformance defaults to RD=350 (low confidence).
        opponentRd: null,
      },
      onProgress,
    );
    saveAnalysis(game_id, result);
    return result;
  });

  inflight.set(user.id, work);
  try {
    const result = await work;
    return c.json({ analysis: result, cached: false });
  } finally {
    inflight.delete(user.id);
  }
});

// Ad-hoc position multi-PV. Used by the explorer / coach side panel to ask
// "what does the engine think of this FEN?" without touching games/analyses.
// We spin up a fresh Stockfish per call and always quit it in `finally` — the
// engine is cheap to start (~50 ms) and this keeps long-lived state out of
// the route. Single-flight per user prevents tab-flipping from stacking
// concurrent searches.
router.post('/position', async (c) => {
  const user = c.get('user');
  const body = await c.req.json().catch(() => null);
  const parsed = positionSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400);
  const { fen, depth, lines } = parsed.data;

  // chess.js throws on invalid FEN. We trust its parser as the FEN validator
  // since we'll need a Chess instance to convert UCI → SAN anyway.
  let probe: Chess;
  try {
    probe = new Chess(fen);
  } catch {
    return c.json({ error: 'invalid_fen' }, 400);
  }

  if (positionInflight.has(user.id)) return c.json({ error: 'already_analyzing' }, 429);

  const work = (async () => {
    const engine = createAnalysisEngine();
    try {
      await engine.start();
      // Shared engine tunables; the lighter 64 MB default suits a single position.
      const { threads, hashMb } = engineResources({ defaultHashMb: 64 });
      await engine.setOption('Threads', String(threads));
      await engine.setOption('Hash', String(hashMb));
      const result = await engine.evaluateMulti(fen, depth, lines);
      // Build the response: convert UCI → SAN by replaying the PV against a
      // fresh Chess for each candidate. Cap PV at 8 plies — beyond that the
      // engine's projection is noisy and the payload bloats.
      const linesOut = result.candidates.map((cand) => {
        const first = cand.pv[0] ?? '';
        let uci = first;
        let san: string | null = null;
        const replay = new Chess(probe.fen());
        const pvSan: string[] = [];
        for (const u of cand.pv.slice(0, 8)) {
          const m = replay.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u.slice(4) || undefined });
          if (!m) break;
          if (san === null) san = m.san;
          pvSan.push(m.san);
        }
        return {
          uci,
          san: san ?? '',
          pv_san: pvSan,
          cp: cand.cp,
          mate: cand.mate,
          multipv: cand.multipv,
        };
      });
      return {
        fen,
        depth: result.depth || depth,
        lines: linesOut,
      };
    } finally {
      await engine.quit();
    }
  })();

  positionInflight.set(user.id, work);
  try {
    const result = await work;
    return c.json(result);
  } catch (err) {
    return c.json({ error: 'engine_error', detail: err instanceof Error ? err.message : String(err) }, 500);
  } finally {
    positionInflight.delete(user.id);
  }
});

export function scoreFromResultForUser(result: string | null, color: 'white' | 'black'): 0 | 0.5 | 1 | null {
  if (!result) return null;
  if (result === 'win') return 1;
  if (result === 'loss') return 0;
  if (result === 'draw') return 0.5;
  // PGN-style result strings (1-0, 0-1, ½-½) — convert to player perspective.
  if (result === '1-0') return color === 'white' ? 1 : 0;
  if (result === '0-1') return color === 'black' ? 1 : 0;
  if (result === '1/2-1/2') return 0.5;
  return null;
}

interface PerformanceContext {
  score: 0 | 0.5 | 1 | null;
  userColor: 'white' | 'black';
  opponentRating: number | null;
  opponentRd: number | null;
}

interface AnalyzeOptions {
  /** The Chess.com sync sweep — a run nobody is waiting on — gets the reduced
   *  engine resources (engineResources); everything else keeps the full
   *  configured amount. */
  background?: boolean;
}

// Backwards-compatible export: callers in ws/play.ts use this signature.
// `options.background` marks the Chess.com sync sweep — the one run nobody is
// waiting on: it gets the reduced engine resources, see engineResources.
export async function analyzePgn(
  pgn: string,
  depth: number,
  onProgress?: (done: number, total: number) => void,
  options: AnalyzeOptions = {},
): Promise<AnalysisResult> {
  return analyzePgnFull(pgn, depth, {
    score: null,
    userColor: 'white',
    opponentRating: null,
    opponentRd: null,
  }, onProgress, options);
}

export async function analyzePgnFull(
  pgn: string,
  depth: number,
  perf: PerformanceContext,
  onProgress?: (done: number, total: number) => void,
  options: AnalyzeOptions = {},
): Promise<AnalysisResult> {
  const chess = new Chess();
  chess.loadPgn(pgn, { strict: false });
  const history = chess.history({ verbose: true });
  onProgress?.(0, history.length);

  const engine = createAnalysisEngine();
  const engineKind = engine.kind;

  // Replay through positions — from the game's own start for a game played
  // from a position.
  const replay = new Chess(startFenOf(chess));
  const moves: AnalyzedMove[] = [];

  // Depth each search actually reached. The local engine always reaches the
  // requested depth; a time-capped remote one (chess-api.com) stops short.
  const reachedDepths: number[] = [];

  // Per-side per-move accuracy + win-pct timeline for the new aggregator.
  const whitePoints: MoveAccPoint[] = [];
  const blackPoints: MoveAccPoint[] = [];
  let whiteCplSum = 0, whiteCplN = 0;
  let blackCplSum = 0, blackCplN = 0;

  // Everything that touches the engine lives in here: a throw in the move
  // loop, or a client that aborts mid-analysis, must not leave the Stockfish
  // child running — it would sit on a core and slow every later analysis down.
  try {
    await engine.start();
    await engine.setOption('Skill Level', 20);
    // Operational tunables — bigger boxes can spend more; a background run
    // gets a fraction of them (see engineResources).
    const { threads, hashMb } = engineResources({ background: options.background });
    await engine.setOption('Threads', String(threads));
    await engine.setOption('Hash', String(hashMb));
    // `ucinewgame` clears the transposition table so this analysis isn't
    // polluted by state from whatever the engine was doing last (the engine
    // is reused across plies of *this* PGN but should start fresh per game).
    await engine.newGame();

    // Pre-evaluate starting position with MultiPV=3 so we can detect "Great"
    // (only-good-move) and gap-aware "Brilliant" via the second-best candidate.
    let prevEval = await engine.evaluateMulti(replay.fen(), depth, 3);
    reachedDepths.push(prevEval.depth);
    let prevWhiteCp = normalizeEval(prevEval.cp, prevEval.mate, replay.turn());

    // ECO-based book tracking. Once a position falls out of the bundled ECO map,
    // every subsequent ply is non-book even if it transposes back into a known
    // line (chess.com's behaviour — book ends as soon as you leave theory).
    let stillInBook = true;

    for (let i = 0; i < history.length; i++) {
      const move = history[i];
      if (!move) continue;
      const sideToMove: Color = replay.turn() === 'w' ? 'white' : 'black';
      const fenBefore = replay.fen();
      const bestUci = prevEval.bestMoveUci;

      let bestSan: string | null = null;
      if (bestUci) {
        const probe = new Chess(fenBefore);
        const m = probe.move({ from: bestUci.slice(0, 2), to: bestUci.slice(2, 4), promotion: bestUci.slice(4) || undefined });
        if (m) bestSan = m.san;
      }

      const pvSan: string[] = [];
      if (prevEval.pv.length) {
        const pvProbe = new Chess(fenBefore);
        for (const u of prevEval.pv.slice(0, 6)) {
          const m = pvProbe.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u.slice(4) || undefined });
          if (!m) break;
          pvSan.push(m.san);
        }
      }

      const legalMoveCount = new Chess(fenBefore).moves().length;

      const candidatePlayerCps: number[] = prevEval.candidates.map((cand) => {
        if (cand.mate !== null) return cand.mate > 0 ? 10000 - cand.mate * 10 : -10000 - cand.mate * 10;
        return cand.cp ?? 0;
      });

      replay.move({ from: move.from, to: move.to, promotion: move.promotion });
      const fenAfter = replay.fen();

      const nextEval = await engine.evaluateMulti(fenAfter, depth, 3);
      reachedDepths.push(nextEval.depth);
      const nextWhiteCp = normalizeEval(nextEval.cp, nextEval.mate, replay.turn());

      const wpBefore = cpToWinPct(prevWhiteCp);
      const wpAfter = cpToWinPct(nextWhiteCp);

      const playerWinBefore = sideToMove === 'white' ? wpBefore : 100 - wpBefore;
      const playerWinAfter = sideToMove === 'white' ? wpAfter : 100 - wpAfter;
      // `acc` is recomputed below from wpDrop, which is mate-aware. Holding the
      // value here keeps the existing flow but the consumer uses the corrected
      // input.

      const playerEvalBeforeCp = sideToMove === 'white' ? prevWhiteCp : -prevWhiteCp;
      const playerEvalAfterCp = sideToMove === 'white' ? nextWhiteCp : -nextWhiteCp;
      const cpLoss = cpLossForPly(playerEvalBeforeCp, playerEvalAfterCp);
      // Capped variant for ACPL aggregation — a single mate-flip ply otherwise
      // adds 1000/N to the average and tanks estimated Elo by ~400.
      const cpLossAcpl = cpLossForAcpl(playerEvalBeforeCp, playerEvalAfterCp);
      // Mate-in-N (white perspective) for the eval bar / graph. The raw cp value
      // is ±~10000 when the engine sees mate; consumers need the actual M-count
      // to render "M3" instead of decoding the spike heuristically. The engine
      // returns mate in side-to-move perspective at each position.
      const mateBefore = prevEval.mate !== null
        ? (sideToMove === 'white' ? prevEval.mate : -prevEval.mate)
        : null;
      const mateAfter = nextEval.mate !== null
        ? (sideToMove === 'white' ? -nextEval.mate : nextEval.mate)
        : null;
      // Mate-aware win-drop: a "+M3 → +M2" sequence is still mating, so the
      // 0.5% drift through the sigmoid shouldn't bleed into accuracy. Spec bug #4.
      const wpDrop = winDropForPly(playerEvalBeforeCp, playerEvalAfterCp, playerWinBefore, playerWinAfter);
      const isBest = bestUci === move.from + move.to + (move.promotion ?? '');
      const baseCls = classifyByWpDrop(wpDrop, cpLoss, isBest);

      // ECO-based book: probe the position BEFORE the played move against the
      // bundled map. Once we fall out, we stay out for the rest of the game.
      let inBookEpd = false;
      if (stillInBook) {
        const epdBefore = fenToEpd(fenBefore);
        if (lookupOpeningByEpd(epdBefore)) {
          inBookEpd = true;
        } else {
          stillInBook = false;
        }
      }
      // Safety ceiling — chess.com almost never tags book past ply 20.
      if ((i + 1) > 20) inBookEpd = false;

      const cls = refineClassification({
        base: baseCls,
        isBest,
        cpLoss,
        fenBefore,
        fenAfter,
        sideToMove,
        playerEvalBeforeCp,
        playerEvalAfterCp,
        ply: i + 1,
        legalMoveCount,
        candidatePlayerCps,
        pvAfterPlayed: nextEval.pv,
        inBook: inBookEpd,
      });

      const isBookMove = cls === 'book';
      const isForcedMove = cls === 'forced';
      // Book + Forced are both excluded from the accuracy aggregate: they were
      // not the player's choice, so penalising them is unfair (chess.com same).
      const excludeFromAggregate = isBookMove || isForcedMove;
      const acc = moveAccuracy(playerWinBefore, playerWinBefore - wpDrop);
      const point: MoveAccPoint = { acc, winPct: playerWinAfter, isBook: excludeFromAggregate };
      if (sideToMove === 'white') {
        whitePoints.push(point);
        if (!excludeFromAggregate) { whiteCplSum += cpLossAcpl; whiteCplN++; }
      } else {
        blackPoints.push(point);
        if (!excludeFromAggregate) { blackCplSum += cpLossAcpl; blackCplN++; }
      }

      moves.push({
        ply: i + 1,
        san: move.san,
        uci: move.from + move.to + (move.promotion ?? ''),
        fen_before: fenBefore,
        fen_after: fenAfter,
        eval_before_cp: prevWhiteCp,
        eval_after_cp: nextWhiteCp,
        mate_before: mateBefore,
        mate_after: mateAfter,
        best_move_uci: bestUci,
        best_move_san: bestSan,
        best_pv: pvSan,
        centipawn_loss: cpLoss,
        classification: cls,
      });

      prevEval = nextEval;
      prevWhiteCp = nextWhiteCp;
      onProgress?.(i + 1, history.length);
    }
  } finally {
    await engine.quit().catch(() => { /* ignore */ });
  }

  // CAPS-style game accuracy (volatility-weighted + harmonic mean).
  const accuracy_white = Math.round(gameAccuracy(whitePoints) * 10) / 10;
  const accuracy_black = Math.round(gameAccuracy(blackPoints) * 10) / 10;
  const acplWhite = whiteCplN ? whiteCplSum / whiteCplN : 0;
  const acplBlack = blackCplN ? blackCplSum / blackCplN : 0;

  const estimated_elo_white = whitePoints.length ? estimateElo(accuracy_white, acplWhite) : null;
  const estimated_elo_black = blackPoints.length ? estimateElo(accuracy_black, acplBlack) : null;

  // Per-game performance rating (chess.com Game Review "Your performance").
  // Only computed on the user's side when we know the score + opponent rating.
  let performance_white: number | null = null;
  let performance_black: number | null = null;
  if (perf.score !== null) {
    const userPerf = estimateGamePerformance({
      accuracy: perf.userColor === 'white' ? accuracy_white : accuracy_black,
      acpl: perf.userColor === 'white' ? acplWhite : acplBlack,
      opponentRating: perf.opponentRating,
      opponentRd: perf.opponentRd,
      score: perf.score,
    });
    if (perf.userColor === 'white') performance_white = userPerf;
    else performance_black = userPerf;
  }
  // Fallback for the side without a known opponent rating: own-strength estimate.
  if (performance_white === null && whitePoints.length) {
    performance_white = estimateGamePerformance({
      accuracy: accuracy_white, acpl: acplWhite,
      opponentRating: null, opponentRd: null, score: perf.score ?? 0.5,
    });
  }
  if (performance_black === null && blackPoints.length) {
    performance_black = estimateGamePerformance({
      accuracy: accuracy_black, acpl: acplBlack,
      opponentRating: null, opponentRd: null, score: perf.score ?? 0.5,
    });
  }

  const opening = lookupOpeningFromPgn(pgn);
  const phase_split = computePhaseSplit(moves, opening?.plies ?? 0);
  const km = extractKeyMoments(moves, 5);
  const key_moments: KeyMomentSummary[] = km.map((m) => ({
    ply: m.ply,
    side: m.side,
    san: m.san,
    fen_before: m.fen_before,
    classification: m.classification,
    cp_loss: m.cp_loss,
    win_pct_delta: m.win_pct_delta,
    best_san: m.best_san,
    best_pv: m.best_pv,
  }));

  return {
    // Record what the engine really did, so the stored depth isn't a claim the
    // remote backend never met — and so switching back to local re-analyzes
    // (the cache only reuses an analysis at >= the requested depth).
    depth: engineKind === 'local' ? depth : Math.min(depth, medianDepth(reachedDepths)),
    moves,
    accuracy_white,
    accuracy_black,
    estimated_elo_white,
    estimated_elo_black,
    performance_white,
    performance_black,
    opening_eco: opening?.eco ?? null,
    opening_name: opening?.name ?? null,
    key_moments,
    phase_split,
  };
}

function medianDepth(depths: number[]): number {
  // Terminal positions (mate / stalemate) report depth 0 — they aren't searches.
  const d = depths.filter((x) => x > 0).sort((a, b) => a - b);
  return d.length ? d[Math.floor(d.length / 2)]! : 0;
}

/** Upsert a full analysis row for a game, and backfill the game's opening so
 *  list endpoints can show it without joining `analyses`. */
export function saveAnalysis(gameId: number, result: AnalysisResult): void {
  db.prepare(`
    INSERT INTO analyses (game_id, depth, accuracy_white, accuracy_black,
      estimated_elo_white, estimated_elo_black,
      performance_white, performance_black,
      opening_eco, opening_name,
      key_moments_json, phase_split_json,
      moves_json, scoring_version)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(game_id) DO UPDATE SET
      depth = excluded.depth,
      accuracy_white = excluded.accuracy_white, accuracy_black = excluded.accuracy_black,
      estimated_elo_white = excluded.estimated_elo_white, estimated_elo_black = excluded.estimated_elo_black,
      performance_white = excluded.performance_white, performance_black = excluded.performance_black,
      opening_eco = excluded.opening_eco, opening_name = excluded.opening_name,
      key_moments_json = excluded.key_moments_json, phase_split_json = excluded.phase_split_json,
      moves_json = excluded.moves_json, scoring_version = excluded.scoring_version,
      created_at = datetime('now')
  `).run(
    gameId, result.depth,
    result.accuracy_white, result.accuracy_black,
    result.estimated_elo_white, result.estimated_elo_black,
    result.performance_white, result.performance_black,
    result.opening_eco, result.opening_name,
    JSON.stringify(result.key_moments),
    result.phase_split ? JSON.stringify(result.phase_split) : null,
    JSON.stringify(result.moves), SCORING_VERSION,
  );
  if (result.opening_eco || result.opening_name) {
    db.prepare(`UPDATE games SET eco = ?, opening_name = ? WHERE id = ?`)
      .run(result.opening_eco, result.opening_name, gameId);
  }
}

// Phase split: opening = first N plies (ECO depth, fallback BOOK_PLIES);
// endgame = first ply where total non-pawn material ≤ 12 AND queens absent
// or material ≤ ~23 (roughly: a rook + minor on each side or less).
// Each phase gets per-side accuracy + ACPL. Phases shorter than 4 plies
// are returned as null (chess.com hides them).
function computePhaseSplit(moves: AnalyzedMove[], openingPlies: number): PhaseSplit {
  const totalPlies = moves.length;
  if (totalPlies === 0) {
    return { opening: null, middlegame: null, endgame: null };
  }
  const openingTo = Math.min(totalPlies, Math.max(BOOK_PLIES, openingPlies || BOOK_PLIES));

  // Find endgame start: first ply where non-pawn material totals ≤ 13 AND
  // either side has lost their queen (or both sides have ≤ 1 minor + rook).
  let endgameFrom = totalPlies + 1; // sentinel "no endgame"
  for (let i = 0; i < moves.length; i++) {
    const fen = moves[i]!.fen_after.split(' ')[0] ?? '';
    let whiteMin = 0, whiteRook = 0, whiteQueen = 0;
    let blackMin = 0, blackRook = 0, blackQueen = 0;
    for (const ch of fen) {
      if (ch === '/' || /\d/.test(ch)) continue;
      if (ch === 'N' || ch === 'B') whiteMin++;
      else if (ch === 'R') whiteRook++;
      else if (ch === 'Q') whiteQueen++;
      else if (ch === 'n' || ch === 'b') blackMin++;
      else if (ch === 'r') blackRook++;
      else if (ch === 'q') blackQueen++;
    }
    const nonPawnMaterial =
      (whiteMin * 3 + whiteRook * 5 + whiteQueen * 9) +
      (blackMin * 3 + blackRook * 5 + blackQueen * 9);
    const noQueens = whiteQueen === 0 && blackQueen === 0;
    if (nonPawnMaterial <= 26 && (noQueens || nonPawnMaterial <= 16)) {
      endgameFrom = i + 1;
      break;
    }
  }

  const middleFrom = openingTo + 1;
  const middleTo = Math.min(totalPlies, endgameFrom - 1);

  function summarize(fromPly: number, toPly: number) {
    if (fromPly > toPly) return null;
    const slice = moves.filter((m) => m.ply >= fromPly && m.ply <= toPly);
    if (slice.length < 4) return null;
    const wPoints: MoveAccPoint[] = [];
    const bPoints: MoveAccPoint[] = [];
    let wAcpl = 0, wN = 0, bAcpl = 0, bN = 0;
    for (const m of slice) {
      const isWhite = m.ply % 2 === 1;
      const isBook = m.classification === 'book';
      const wpBeforeWhite = cpToWinPct(m.eval_before_cp ?? 0);
      const wpAfterWhite = cpToWinPct(m.eval_after_cp ?? 0);
      const wpBefore = isWhite ? wpBeforeWhite : 100 - wpBeforeWhite;
      const wpAfter = isWhite ? wpAfterWhite : 100 - wpAfterWhite;
      // Mate-aware: skip the sigmoid drift on "+M3 → +M2" sequences.
      const playerEvalBefore = isWhite ? (m.eval_before_cp ?? 0) : -(m.eval_before_cp ?? 0);
      const playerEvalAfter = isWhite ? (m.eval_after_cp ?? 0) : -(m.eval_after_cp ?? 0);
      const wpDrop = winDropForPly(playerEvalBefore, playerEvalAfter, wpBefore, wpAfter);
      const acc = moveAccuracy(wpBefore, wpBefore - wpDrop);
      const point: MoveAccPoint = { acc, winPct: wpAfter, isBook };
      if (isWhite) {
        wPoints.push(point);
        if (!isBook) { wAcpl += m.centipawn_loss; wN++; }
      } else {
        bPoints.push(point);
        if (!isBook) { bAcpl += m.centipawn_loss; bN++; }
      }
    }
    return {
      from_ply: fromPly,
      to_ply: toPly,
      accuracy_white: Math.round(gameAccuracy(wPoints) * 10) / 10,
      accuracy_black: Math.round(gameAccuracy(bPoints) * 10) / 10,
      acpl_white: wN ? Math.round(wAcpl / wN) : 0,
      acpl_black: bN ? Math.round(bAcpl / bN) : 0,
    };
  }

  return {
    opening: summarize(1, openingTo),
    middlegame: summarize(middleFrom, middleTo),
    endgame: endgameFrom <= totalPlies ? summarize(endgameFrom, totalPlies) : null,
  };
}

export default router;
