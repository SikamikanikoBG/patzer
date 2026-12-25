// Insights v2 — the "Beyond Chess.com" analytics surface.
// Returns six aggregates so the frontend renders one fast page:
//   - activity_heatmap   year-of-games calendar
//   - rating_trajectory  per-time-class rating points
//   - opening_repertoire top openings × side with W/D/L + accuracy
//   - mistake_taxonomy   bucketed personal mistake patterns
//   - time_class_stats   per-time-class W/D/L + accuracy
//   - accuracy_trend     last-N-games accuracy series
//   - move_quality       how often each move classification was yours,
//                        plus your most recent brilliant moves
//
// Games played from a position (games.start_fen) are left out: they never
// had an opening, and a won position would flatter the numbers.
//
// All templated (no LLM); fast page render.

import { Hono } from 'hono';
import { db } from '../db.js';
import { ratingSeries } from '../chess/gameFacts.js';
import { requireAuth } from '../auth/middleware.js';
import { SCORING_VERSION } from '../chess/classifier.js';
import type { AnalyzedMove, Classification, GamePhase, PhaseSplit, Color } from '../types.js';
import { phaseFor, hasBackRankSignature } from '../chess/phases.js';

const router = new Hono();
router.use('*', requireAuth);

interface AnalysisRow {
  game_id: number;
  user_color: Color | null;
  end_time: string | null;
  result: string | null;
  time_class: string | null;
  eco: string | null;
  opening_name: string | null;
  moves_json: string;
  phase_split_json: string | null;
  accuracy_user: number | null;
  white: string;
  black: string;
}

const CLASSIFICATIONS: Classification[] = [
  'brilliant', 'great', 'best', 'excellent', 'good', 'book', 'forced', 'inaccuracy', 'mistake', 'miss', 'blunder',
];
/** How many of your brilliant moves the page lists. */
const BRILLIANT_LIST = 10;

router.get('/', (c) => {
  const me = c.get('user');
  const limit = Math.min(Number(c.req.query('limit') ?? 200), 500);
  // ?days=30 looks at the last month only; without it, everything.
  const asked = Number(c.req.query('days'));
  const days = [7, 30, 90, 365].includes(asked) ? asked : null;
  const since = days ? new Date(Date.now() - days * 86_400_000).toISOString() : '';

  // Activity heatmap — last 365 days. Aggregated server-side so the wire
  // payload is at most ~365 rows even on heavy users.
  interface DayRow { day: string; games: number; wins: number }
  const heatmap = db.prepare(`
    SELECT substr(end_time, 1, 10) AS day,
           COUNT(*) AS games,
           SUM(CASE WHEN result='win' THEN 1 ELSE 0 END) AS wins
    FROM games
    WHERE user_id = ? AND end_time IS NOT NULL AND start_fen IS NULL
      AND end_time >= datetime('now','-365 days')
    GROUP BY day
    ORDER BY day ASC
  `).all(me.id) as DayRow[];

  // Rating trajectory — per time_class series of (date, rating).
  const trajectory = ratingSeries(me.id, days);

  // Per-time-class W/D/L + average accuracy from analyses (player's side).
  interface TcRow {
    time_class: string | null;
    wins: number; draws: number; losses: number; total: number;
    avg_acc: number | null;
  }
  const tcRows = db.prepare(`
    SELECT g.time_class,
           SUM(CASE WHEN g.result='win' THEN 1 ELSE 0 END) AS wins,
           SUM(CASE WHEN g.result='draw' THEN 1 ELSE 0 END) AS draws,
           SUM(CASE WHEN g.result='loss' THEN 1 ELSE 0 END) AS losses,
           COUNT(*) AS total,
           AVG(CASE WHEN g.user_color='white' AND a.scoring_version >= ? THEN a.accuracy_white
                    WHEN g.user_color='black' AND a.scoring_version >= ? THEN a.accuracy_black
                    ELSE NULL END) AS avg_acc
    FROM games g LEFT JOIN analyses a ON a.game_id = g.id
    WHERE g.user_id = ? AND g.result IS NOT NULL AND g.start_fen IS NULL AND COALESCE(g.end_time, '') >= ?
    GROUP BY g.time_class
  `).all(SCORING_VERSION, SCORING_VERSION, me.id, since) as TcRow[];
  const time_class_stats: Record<string, { games: number; wins: number; draws: number; losses: number; avg_accuracy: number | null }> = {};
  for (const r of tcRows) {
    const k = r.time_class ?? 'other';
    time_class_stats[k] = {
      games: r.total,
      wins: r.wins,
      draws: r.draws,
      losses: r.losses,
      avg_accuracy: r.avg_acc != null ? Math.round(r.avg_acc * 10) / 10 : null,
    };
  }

  // Pull the most recent analyzed games for taxonomy + opening repertoire.
  // SCORING_VERSION gate so old analyses don't bleed v5 numbers in.
  const rows = db.prepare(`
    SELECT a.game_id, g.user_color, g.end_time, g.result, g.time_class,
           g.eco, g.opening_name, a.moves_json, a.phase_split_json, g.white, g.black,
           CASE WHEN g.user_color='white' THEN a.accuracy_white ELSE a.accuracy_black END AS accuracy_user
    FROM analyses a JOIN games g ON g.id = a.game_id
    WHERE g.user_id = ? AND a.scoring_version >= ? AND g.start_fen IS NULL AND COALESCE(g.end_time, '') >= ?
    ORDER BY g.end_time DESC, g.id DESC
    LIMIT ?
  `).all(me.id, SCORING_VERSION, since, limit) as AnalysisRow[];

  // Taxonomy buckets — every bucket counts user-side moves only.
  const tax = {
    hung_pieces: 0,
    back_rank: 0,
    missed_mate: 0,
    opening_pitfalls: 0,
    endgame_drift: 0,
    one_move_blunders: 0,
    promising_to_losing: 0,
  };

  // Opening repertoire — keyed by `${color}|${eco}`.
  interface OpEntry { eco: string; name: string; color: Color; played: number; wins: number; draws: number; losses: number; acc_sum: number; acc_n: number }
  const ops = new Map<string, OpEntry>();

  // Phase accuracy avg over the user's side
  const phaseAcc: Record<GamePhase, { sum: number; n: number }> = {
    opening: { sum: 0, n: 0 }, middlegame: { sum: 0, n: 0 }, endgame: { sum: 0, n: 0 },
  };

  // Move quality — your moves only, per classification; the brilliant ones
  // (newest game first) also as a list to jump back to.
  const quality = Object.fromEntries(CLASSIFICATIONS.map((k) => [k, 0])) as Record<Classification, number>;
  const brilliant: { game_id: number; ply: number; san: string; end_time: string | null; opponent: string }[] = [];

  // Accuracy trend — most recent N games (ascending for the chart)
  const accTrend: { t: string; acc: number; result: string | null }[] = [];

  // Skills per time control (Profile → Stats): how accurate you are in each part
  // of the game, and how many of the tactical chances you got you took.
  interface Skill { games: number; opening: number[]; middlegame: number[]; endgame: number[]; found: number; missed: number }
  const skills = new Map<string, Skill>();

  for (const r of rows) {
    const userColor: Color = r.user_color ?? 'white';
    const moves = JSON.parse(r.moves_json) as AnalyzedMove[];
    const split = r.phase_split_json ? (JSON.parse(r.phase_split_json) as PhaseSplit) : null;

    if (split?.opening) {
      const acc = userColor === 'white' ? split.opening.accuracy_white : split.opening.accuracy_black;
      phaseAcc.opening.sum += acc; phaseAcc.opening.n++;
    }
    if (split?.middlegame) {
      const acc = userColor === 'white' ? split.middlegame.accuracy_white : split.middlegame.accuracy_black;
      phaseAcc.middlegame.sum += acc; phaseAcc.middlegame.n++;
    }
    if (split?.endgame) {
      const acc = userColor === 'white' ? split.endgame.accuracy_white : split.endgame.accuracy_black;
      phaseAcc.endgame.sum += acc; phaseAcc.endgame.n++;
    }

    const pools = ['all', r.time_class ?? 'other'].map((k) => {
      if (!skills.has(k)) skills.set(k, { games: 0, opening: [], middlegame: [], endgame: [], found: 0, missed: 0 });
      return skills.get(k)!;
    });
    for (const s of pools) {
      s.games++;
      for (const phase of ['opening', 'middlegame', 'endgame'] as const) {
        const part = split?.[phase];
        if (part) s[phase].push(userColor === 'white' ? part.accuracy_white : part.accuracy_black);
      }
    }

    if (r.accuracy_user != null && r.end_time) {
      accTrend.push({ t: r.end_time, acc: r.accuracy_user, result: r.result });
    }

    // Opening repertoire
    if (r.eco) {
      const key = `${userColor}|${r.eco}`;
      let e = ops.get(key);
      if (!e) {
        e = { eco: r.eco, name: r.opening_name ?? r.eco, color: userColor, played: 0, wins: 0, draws: 0, losses: 0, acc_sum: 0, acc_n: 0 };
        ops.set(key, e);
      }
      e.played++;
      if (r.result === 'win') e.wins++;
      else if (r.result === 'draw') e.draws++;
      else if (r.result === 'loss') e.losses++;
      if (r.accuracy_user != null) { e.acc_sum += r.accuracy_user; e.acc_n++; }
    }

    // Per-move taxonomy
    let userBlundersThisGame = 0;
    for (const m of moves) {
      const side: Color = m.ply % 2 === 1 ? 'white' : 'black';
      if (side !== userColor) continue;
      if (m.classification in quality) quality[m.classification]++;
      for (const s of pools) {
        if (m.classification === 'brilliant' || m.classification === 'great') s.found++;
        else if (m.classification === 'miss') s.missed++;
      }
      if (m.classification === 'brilliant' && brilliant.length < BRILLIANT_LIST) {
        brilliant.push({ game_id: r.game_id, ply: m.ply, san: m.san, end_time: r.end_time, opponent: userColor === 'white' ? r.black : r.white });
      }
      const phase = phaseFor(m.ply, split);
      if (m.classification === 'blunder' || m.classification === 'mistake') {
        if (m.centipawn_loss >= 200) tax.hung_pieces++;
        if (m.classification === 'blunder' && hasBackRankSignature(m.fen_after, userColor)) tax.back_rank++;
        if (phase === 'opening') tax.opening_pitfalls++;
        if (phase === 'endgame') tax.endgame_drift++;
        if (m.classification === 'blunder') {
          userBlundersThisGame++;
          // "One-move blunder": cp_loss ≥ 300 and prior eval was at most slightly worse.
          if (m.centipawn_loss >= 300 && (m.eval_before_cp != null) && Math.abs(m.eval_before_cp) < 200) {
            tax.one_move_blunders++;
          }
        }
      }
      if (m.classification === 'miss') {
        // chess.com defines Miss as "you had a winning shot and didn't take it";
        // surface separately as missed-mate-or-win.
        tax.missed_mate++;
      }
      // Promising → losing flip: prior eval ≥ +150 (from user POV), now ≤ +50.
      if (m.eval_before_cp != null && m.eval_after_cp != null) {
        const sign = userColor === 'white' ? 1 : -1;
        const before = m.eval_before_cp * sign;
        const after = m.eval_after_cp * sign;
        if (before >= 150 && after <= 50) tax.promising_to_losing++;
      }
    }
    void userBlundersThisGame;
  }

  // Top openings: sort by `played` desc, keep top 10
  const opening_repertoire = Array.from(ops.values())
    .sort((a, b) => b.played - a.played)
    .slice(0, 10)
    .map((e) => ({
      eco: e.eco, name: e.name, color: e.color, played: e.played,
      wins: e.wins, draws: e.draws, losses: e.losses,
      avg_accuracy: e.acc_n > 0 ? Math.round((e.acc_sum / e.acc_n) * 10) / 10 : null,
    }));

  const mean = (v: number[]) => (v.length ? Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 10) / 10 : null);
  const skillTable = Object.fromEntries([...skills].map(([k, s]) => [k, {
    games: s.games,
    openings: mean(s.opening),
    strategy: mean(s.middlegame),
    endgames: mean(s.endgame),
    tactics: s.found + s.missed > 0 ? Math.round((s.found / (s.found + s.missed)) * 1000) / 10 : null,
    chances: s.found + s.missed,
  }]));

  return c.json({
    days,
    skills: skillTable,
    games_analyzed: rows.length,
    activity_heatmap: heatmap,
    rating_trajectory: trajectory,
    time_class_stats,
    opening_repertoire,
    mistake_taxonomy: tax,
    phase_accuracy: {
      opening: phaseAcc.opening.n ? Math.round((phaseAcc.opening.sum / phaseAcc.opening.n) * 10) / 10 : 0,
      middlegame: phaseAcc.middlegame.n ? Math.round((phaseAcc.middlegame.sum / phaseAcc.middlegame.n) * 10) / 10 : 0,
      endgame: phaseAcc.endgame.n ? Math.round((phaseAcc.endgame.sum / phaseAcc.endgame.n) * 10) / 10 : 0,
    },
    accuracy_trend: accTrend.slice(0, 50).reverse(),
    move_quality: { counts: quality, brilliant },
  });
});

export default router;
