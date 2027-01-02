// How long a bot waits before playing its move, so it feels like an opponent
// thinking instead of an engine answering instantly.
//
// The move itself is chosen exactly as before — this only decides the pause.
// It looks at cheap signals from the position (never a second search: many
// people run Patzer on a Raspberry Pi), the bot's clock, and the difficulty
// tier / opponent rating. The time the engine already spent on the move counts
// towards the target; the returned value is only the remaining wait.

import type { Chess } from 'chess.js';

/** Cheap position signals that make a move look harder or easier. */
export interface ThinkSignals {
  /** The side to move is in check. */
  inCheck?: boolean;
  /** Exactly one legal move. */
  onlyMove?: boolean;
  /** The opponent's last move captured, and we can capture that piece back. */
  recapture?: boolean;
  /** Opening move (or a book move already known). */
  early?: boolean;
  /** Gap in centipawns between the best and second candidate when the engine
   *  already returned both (named bots and clones outside their book). */
  candidateGapCp?: number | null;
}

export interface ThinkTimeInput {
  /** Plain-bot difficulty key ('kid' … 'stockfish'); omit for named bots and
   *  clones, which pass their `rating` instead. */
  difficulty?: string;
  /** Opponent rating for named bots and clones. */
  rating?: number | null;
  /** Time left on the bot's clock now (after the engine search), or Infinity
   *  when the game has no clock. */
  remainingMs: number;
  incrementMs?: number;
  /** Time already spent on this turn (engine search included). */
  elapsedMs?: number;
  signals?: ThinkSignals;
  /** Injected so tests are exact. Expected to return [0, 1). */
  rng: () => number;
}

const TIER_ELO: Record<string, number> = {
  kid: 200,
  beginner: 450,
  easy: 700,
  medium: 1200,
  hard: 1700,
  master: 2250,
  stockfish: 2800,
};

const DEFAULT_ELO = 1200;
const MIN_ELO = 200;
const MAX_ELO = 2350;
/** Kid and beginner bots (and the lowest named bots) stay quick. */
const QUICK_ELO = 450;
const QUICK_CAP_MS = 2_000;
const TIMED_CAP_MS = 8_000;
const UNTIMED_CAP_MS = 3_000;
const TIMED_FLOOR_MS = 200;
const UNTIMED_FLOOR_MS = 350;

function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}

function hardnessMultiplier(signals: ThinkSignals): number {
  let m = 1;
  if (signals.early) m *= 0.55;
  if (signals.onlyMove) m *= 0.5;
  if (signals.recapture) m *= 0.6;
  if (signals.inCheck) m *= 1.35;
  const gap = signals.candidateGapCp;
  if (typeof gap === 'number' && Number.isFinite(gap)) {
    if (gap <= 25) m *= 1.5;
    else if (gap <= 60) m *= 1.2;
    else if (gap >= 200) m *= 0.75;
  }
  return m;
}

/**
 * How many milliseconds the bot should still wait before applying its move.
 * 0 means the engine already took long enough (or there is no safe time left).
 */
export function thinkTimeMs(input: ThinkTimeInput): number {
  const remaining = Number.isFinite(input.remainingMs) ? Math.max(0, input.remainingMs) : Infinity;
  const timed = Number.isFinite(remaining);
  const increment = Math.max(0, input.incrementMs ?? 0);
  const elapsed = Math.max(0, input.elapsedMs ?? 0);

  const elo = clamp(input.rating ?? TIER_ELO[input.difficulty ?? ''] ?? DEFAULT_ELO, MIN_ELO, MAX_ELO);
  const strength = (elo - MIN_ELO) / (MAX_ELO - MIN_ELO);
  const quick = elo <= QUICK_ELO;

  const r = input.rng();
  const jitter = 0.75 + 0.5 * (Number.isFinite(r) ? clamp(r, 0, 1) : 0.5);
  const hardness = hardnessMultiplier(input.signals ?? {});

  let target: number;
  if (timed) {
    // A share of the time a player could spend per move, scaled by tier.
    const pace = Math.min(20_000, Math.max(0, remaining / 25 + increment * 0.5));
    target = pace * (0.04 + 0.12 * strength) * hardness * jitter;
  } else {
    // No clock: keep casual games pleasant with a per-tier base and a low cap.
    target = (350 + 500 * strength) * hardness * jitter;
  }

  let cap = timed ? TIMED_CAP_MS : UNTIMED_CAP_MS;
  if (quick) cap = Math.min(cap, QUICK_CAP_MS);
  if (timed) {
    // Never spend so much that the wait itself could flag the bot.
    const reserve = Math.min(2_000, Math.max(500, remaining * 0.02));
    cap = Math.min(cap, Math.max(0, remaining - reserve));
  }
  const floor = Math.min(timed ? TIMED_FLOOR_MS : UNTIMED_FLOOR_MS, cap);
  target = Math.min(Math.max(target, floor), cap);

  // The engine's thinking time counts: wait only for the rest of the target.
  return Math.max(0, target - elapsed);
}

/** Read the cheap position signals from the board. */
export function readThinkSignals(
  chess: Chess,
  opts: { candidateGapCp?: number | null; book?: boolean } = {},
): ThinkSignals {
  const legal = chess.moves({ verbose: true });
  const history = chess.history({ verbose: true });
  const last = history[history.length - 1];
  const recapture = !!last?.captured && legal.some((m) => !!m.captured && m.to === last.to);
  return {
    inCheck: chess.inCheck(),
    onlyMove: legal.length === 1,
    recapture,
    early: opts.book === true || history.length <= 8,
    candidateGapCp: opts.candidateGapCp ?? null,
  };
}
