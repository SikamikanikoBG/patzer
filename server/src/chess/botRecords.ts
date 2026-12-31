// The crowns on the bots you beat (Play → Bots).
//
// Chess.com marks every bot with the crowns of your best win: three when you
// beat it without taking a move back, fewer when you needed help. A bot game
// here has no takeback (that is a PvP offer only) — what it does have is hints,
// recorded per ply in `games.live_hints_json`. So the clean win against a bot
// is one played from the normal starting position without a single hint:
//
//   3 crowns — won from the opening, no hint used
//   2 crowns — won from the opening, at least one hint shown
//   1 crown  — won from a position you set up (practice; one crown at most)
//   0        — never beaten
//
// Everything in this file is pure — no engine, no database — so the rules are
// tested directly (server/test/bot-records.test.ts).

import type Database from 'better-sqlite3';
import { BOTS } from './bots.js';

/** The columns these rules look at on a saved `games` row. */
export interface BotGameRow {
  bot_id: string;
  result: string | null;
  start_fen: string | null;
  live_hints_json: string | null;
}

export interface BotRecord {
  wins: number;
  draws: number;
  losses: number;
  /** The best win against this bot (0 when never beaten). */
  crowns: number;
}

/** How many hints a saved game carries. Anything unreadable reads as none. */
export function hintCount(json: string | null | undefined): number {
  if (!json) return 0;
  try {
    const parsed = JSON.parse(json) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return 0;
    return Object.keys(parsed).length;
  } catch {
    return 0;
  }
}

export function crownsFor(row: Pick<BotGameRow, 'result' | 'start_fen' | 'live_hints_json'>): number {
  if (row.result !== 'win') return 0;
  if (row.start_fen) return 1;
  return hintCount(row.live_hints_json) > 0 ? 2 : 3;
}

/** Fold a player's bot games into one record per bot. */
export function summariseRecords(rows: BotGameRow[]): Record<string, BotRecord> {
  const out: Record<string, BotRecord> = {};
  for (const row of rows) {
    if (!row.bot_id) continue;
    const rec = out[row.bot_id] ?? (out[row.bot_id] = { wins: 0, draws: 0, losses: 0, crowns: 0 });
    if (row.result === 'win') rec.wins += 1;
    else if (row.result === 'draw') rec.draws += 1;
    else if (row.result === 'loss') rec.losses += 1;
    rec.crowns = Math.max(rec.crowns, crownsFor(row));
  }
  return out;
}

/** The PGN name a named bot plays under: `Kiki (bot)`. */
export function botOpponentName(botId: string): string | null {
  const bot = BOTS.find((b) => b.id === botId);
  return bot ? `${bot.name} (bot)` : null;
}

/** The bot a game was against, read from its PGN `White`/`Black` header value. */
export function botIdFromOpponentName(name: string | null | undefined): string | null {
  if (!name) return null;
  const bot = BOTS.find((b) => `${b.name} (bot)` === name);
  return bot?.id ?? null;
}

/**
 * Stamp `bot_id` on the saved bot games that predate the column, read from the
 * name in their PGN. Runs on startup like the other idempotent migrations; a
 * game already stamped (or against the plain engine or a clone) is left alone.
 */
export function backfillBotIds(db: Database.Database): number {
  const rows = db.prepare(
    `SELECT id, white, black FROM games
      WHERE bot_id IS NULL AND source = 'played' AND (white LIKE '% (bot)' OR black LIKE '% (bot)')`,
  ).all() as { id: number; white: string | null; black: string | null }[];
  let stamped = 0;
  for (const row of rows) {
    const botId = botIdFromOpponentName(row.white) ?? botIdFromOpponentName(row.black);
    if (!botId) continue;
    db.prepare('UPDATE games SET bot_id = ? WHERE id = ?').run(botId, row.id);
    stamped += 1;
  }
  return stamped;
}
