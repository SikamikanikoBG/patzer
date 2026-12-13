// Fetching a scouted player's recent games from Chess.com or Lichess.
//
// Both APIs are public and unauthenticated and are the same clients the
// importers use (chess/chesscom.ts, chess/lichess.ts), with the same limits:
// Lichess requests are serialized server-wide, and Chess.com is walked one
// monthly archive at a time, newest first, for at most MAX_MONTHS months so a
// dormant account doesn't cost a request per month of its whole history.

import { getMonth, listArchives, type ChessComGame } from '../chess/chesscom.js';
import { fetchRecentGames as fetchLichess, toImportRow, type LichessGame } from '../chess/lichess.js';
import { classifyTimeControl } from '../chess/timeClass.js';
import type { Color } from '../types.js';
import type { ScoutGame } from './model.js';

export type ScoutSite = 'chesscom' | 'lichess';
export const MAX_MONTHS = 18;
export const MAX_SCOUT_GAMES = 300;

const DRAWN = new Set(['agreed', 'repetition', 'stalemate', 'insufficient', '50move', 'timevsinsufficient']);

export function fromChessCom(g: ChessComGame, username: string): ScoutGame | null {
  if (g.rules !== 'chess' || !g.pgn) return null;
  const u = username.toLowerCase();
  const color: Color | null = g.white.username.toLowerCase() === u ? 'white' : g.black.username.toLowerCase() === u ? 'black' : null;
  if (!color) return null;
  const me = color === 'white' ? g.white : g.black;
  const them = color === 'white' ? g.black : g.white;
  const score = me.result === 'win' ? 1 : them.result === 'win' ? 0 : DRAWN.has(me.result) ? 0.5 : null;
  if (score === null) return null;
  return {
    pgn: g.pgn, color, score,
    rating: typeof me.rating === 'number' ? me.rating : null,
    timeClass: g.time_class ?? classifyTimeControl(g.time_control) ?? null,
    endTime: new Date(g.end_time * 1000).toISOString(),
  };
}

export function fromLichess(g: LichessGame, username: string): ScoutGame | null {
  const row = toImportRow(g, username);
  if (!row || !row.user_color) return null;
  const rating = g.players[row.user_color].rating;
  return {
    pgn: row.pgn,
    color: row.user_color,
    score: row.result === 'win' ? 1 : row.result === 'loss' ? 0 : 0.5,
    rating: typeof rating === 'number' ? rating : null,
    timeClass: row.time_class,
    endTime: row.end_time,
  };
}

/** The player's most recent standard games, newest first, and their name as
 *  the site spells it. Throws `not_found`, `rate_limited` or an upstream error. */
export async function fetchScoutGames(site: ScoutSite, username: string, max: number): Promise<{ username: string; games: ScoutGame[] }> {
  const limit = Math.max(1, Math.min(MAX_SCOUT_GAMES, max));
  if (site === 'lichess') {
    const raw = await fetchLichess(username, { max: limit + 10 });
    const games = raw.map((g) => fromLichess(g, username)).filter((g): g is ScoutGame => !!g).slice(0, limit);
    const first = raw.find((g) => g.players.white.user?.id === username.toLowerCase() || g.players.black.user?.id === username.toLowerCase());
    const name = first
      ? (first.players.white.user?.id === username.toLowerCase() ? first.players.white.user.name : first.players.black.user!.name)
      : username;
    return { username: name, games };
  }

  const archives = await listArchives(username);
  const games: ScoutGame[] = [];
  let name = username;
  for (let i = archives.length - 1; i >= Math.max(0, archives.length - MAX_MONTHS) && games.length < limit; i--) {
    const month = await getMonth(archives[i]!);
    month.sort((a, b) => b.end_time - a.end_time);
    for (const g of month) {
      const s = fromChessCom(g, username);
      if (!s) continue;
      if (games.length === 0) name = (s.color === 'white' ? g.white.username : g.black.username) || username;
      games.push(s);
      if (games.length >= limit) break;
    }
  }
  return { username: name, games };
}
