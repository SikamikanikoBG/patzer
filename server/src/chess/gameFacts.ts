// What a list of games shows besides the games row: the final position, how many
// moves, how it ended and the players' ratings. All of it is in the PGN; a site's
// headers are used where they say it, and the moves are only replayed when not.

import { Chess } from 'chess.js';
import { db } from '../db.js';
import type { TimeClass } from './timeClass.js';

/** The keys of `play.reason.*` in the web app's texts. */
export type Ending = 'checkmate' | 'resignation' | 'time' | 'agreement' | 'repetition' | 'stalemate' | 'insufficient_material' | 'fifty_move_or_draw';

export interface GameFacts {
  final_fen: string | null;
  /** Full moves: 29 for a game that ended on move 29. */
  move_count: number;
  ending: Ending | null;
  white_rating: number | null;
  black_rating: number | null;
}

const header = (pgn: string, name: string): string | null => new RegExp(`^\\[${name} "([^"]*)"\\]`, 'm').exec(pgn)?.[1] ?? null;

const rating = (value: string | null): number | null => {
  const n = Number(value);
  return value && Number.isInteger(n) && n > 0 ? n : null;
};

/** Chess.com writes "somebody won by resignation", we write the reason itself. */
function endingOf(termination: string | null): Ending | null {
  const s = (termination ?? '').toLowerCase();
  if (/checkmate/.test(s)) return 'checkmate';
  if (/resign/.test(s)) return 'resignation';
  if (/insufficient/.test(s)) return 'insufficient_material';
  if (/on time|time forfeit|^time$/.test(s)) return 'time';
  if (/agreement/.test(s)) return 'agreement';
  if (/repetition/.test(s)) return 'repetition';
  if (/stalemate/.test(s)) return 'stalemate';
  if (/50-move|fifty/.test(s)) return 'fifty_move_or_draw';
  return null;
}

export function readFacts(pgn: string): GameFacts {
  const facts: GameFacts = {
    final_fen: header(pgn, 'CurrentPosition'),
    move_count: 0,
    ending: endingOf(header(pgn, 'Termination')),
    white_rating: rating(header(pgn, 'WhiteElo')),
    black_rating: rating(header(pgn, 'BlackElo')),
  };
  const numbers = pgn.replace(/^\[.*\]\s*$/gm, '').replace(/\{[^}]*\}/g, ' ').match(/\b\d+(?=\.)/g);
  facts.move_count = numbers ? Number(numbers[numbers.length - 1]) : 0;
  if (facts.final_fen && facts.ending) return facts;
  try {
    const chess = new Chess();
    chess.loadPgn(pgn, { strict: false });
    facts.final_fen ??= chess.fen();
    facts.ending ??= chess.isCheckmate() ? 'checkmate'
      : chess.isStalemate() ? 'stalemate'
        : chess.isInsufficientMaterial() ? 'insufficient_material'
          : chess.isThreefoldRepetition() ? 'repetition' : null;
  } catch { /* a PGN chess.js can't replay: the row shows without a position */ }
  return facts;
}

// A finished game never changes, so it is read once. Cleared rather than
// evicted when full: a refill costs a few milliseconds a game.
const cache = new Map<number, GameFacts>();
const CACHE_MAX = 5000;

export function factsFor(ids: number[]): Map<number, GameFacts> {
  const missing = ids.filter((id) => !cache.has(id));
  if (cache.size + missing.length > CACHE_MAX) cache.clear();
  const read = db.prepare('SELECT pgn, end_time FROM games WHERE id = ?');
  const out = new Map<number, GameFacts>();
  for (const id of ids) {
    let facts = cache.get(id);
    if (!facts) {
      const row = read.get(id) as { pgn: string; end_time: string | null } | undefined;
      if (!row) continue;
      facts = readFacts(row.pgn);
      if (row.end_time) cache.set(id, facts); // a friend game in progress still changes
    }
    out.set(id, facts);
  }
  return out;
}

export interface RatingPoint { t: string; r: number }

/**
 * Your rating over time per time control. Rated games played in Patzer keep a
 * history of their own; without one, the ratings Chess.com and Lichess wrote
 * into your imported games are used (one site only, the one with more games:
 * their scales differ).
 */
export function ratingSeries(userId: number, days: number | null = null): Record<TimeClass, RatingPoint[]> {
  const since = days ? new Date(Date.now() - days * 86_400_000).toISOString() : '';
  const out: Record<TimeClass, RatingPoint[]> = { bullet: [], blitz: [], rapid: [], daily: [] };
  const own = db.prepare(`SELECT time_class, created_at AS t, rating_after AS r FROM rating_history
                          WHERE user_id = ? AND created_at >= ? ORDER BY created_at`)
    .all(userId, since.slice(0, 19).replace('T', ' ')) as { time_class: TimeClass; t: string; r: number }[];
  for (const p of own) out[p.time_class]?.push({ t: p.t, r: Math.round(p.r) });

  // The headers come first, so there is no need to read the moves.
  const rows = db.prepare(`SELECT source, time_class, end_time AS t, user_color, substr(pgn, 1, 1500) AS head FROM games
                           WHERE user_id = ? AND source IN ('chesscom','lichess') AND end_time >= ? AND user_color IS NOT NULL
                           ORDER BY end_time, id`)
    .all(userId, since) as { source: string; time_class: TimeClass | null; t: string; user_color: 'white' | 'black'; head: string }[];
  for (const tc of Object.keys(out) as TimeClass[]) {
    if (out[tc].length > 0) continue;
    const bySite = new Map<string, RatingPoint[]>();
    for (const row of rows) {
      if (row.time_class !== tc) continue;
      const r = rating(header(row.head, row.user_color === 'white' ? 'WhiteElo' : 'BlackElo'));
      if (r === null) continue;
      if (!bySite.has(row.source)) bySite.set(row.source, []);
      bySite.get(row.source)!.push({ t: row.t, r });
    }
    out[tc] = [...bySite.values()].sort((a, b) => b.length - a.length)[0] ?? [];
  }
  return out;
}
