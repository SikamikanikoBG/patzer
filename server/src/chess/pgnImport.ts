// PGN text → per-user `games` rows. A single upload can contain one game or
// a database of games, but every stored game must be standard chess from the
// initial position so Patzer's analyzer can replay it accurately.

import { createHash } from 'node:crypto';
import { Chess } from 'chess.js';
import { db } from '../db.js';
import { classifyTimeControl, type TimeClass } from './timeClass.js';

export const MAX_PGN_GAMES = 100;

export interface PgnRow {
  external_id: string;
  pgn: string;
  white: string;
  black: string;
  result: string;
  time_control: string;
  time_class: TimeClass | null;
  end_time: string;
  user_color: 'white' | 'black' | null;
}

export type SkipReason = 'invalid' | 'variant' | 'custom_position' | 'no_moves';

export function splitPgn(text: string): string[] {
  const lines = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  const games: string[] = [];
  let current: string[] = [];
  let sawMoves = false;
  const flush = () => {
    const game = current.join('\n').trim();
    if (game) games.push(game);
    current = [];
    sawMoves = false;
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('[') && sawMoves) flush();
    if (trimmed && !trimmed.startsWith('[') && !trimmed.startsWith('%')) sawMoves = true;
    current.push(line);
  }
  flush();
  return games;
}

function pgnDate(date: string | undefined, time: string | undefined): string | null {
  const match = /^(\d{4})\.(\d{2}|\?\?)\.(\d{2}|\?\?)$/.exec((date ?? '').trim());
  if (!match) return null;

  const year = Number(match[1]);
  const month = match[2] === '??' ? 1 : Number(match[2]);
  const day = match[3] === '??' ? 1 : Number(match[3]);
  if (year < 1400 || month < 1 || month > 12 || day < 1 || day > 31) return null;

  const clock = /^(\d{2}):(\d{2}):(\d{2})$/.exec((time ?? '').trim());
  const hours = clock ? Number(clock[1]) : 0;
  const minutes = clock ? Number(clock[2]) : 0;
  const seconds = clock ? Number(clock[3]) : 0;
  if (hours > 23 || minutes > 59 || seconds > 59) return null;

  const ms = Date.UTC(year, month - 1, day, hours, minutes, seconds);
  const parsed = new Date(ms);
  if (parsed.getUTCFullYear() !== year || parsed.getUTCMonth() !== month - 1 || parsed.getUTCDate() !== day) return null;
  return parsed.toISOString();
}

export function toPgnRow(pgn: string, names: string[], now = new Date()): PgnRow | SkipReason {
  const chess = new Chess();
  let stored = pgn.trim();
  try {
    chess.loadPgn(pgn, { strict: false });
  } catch {
    try {
      chess.loadPgn(pgn.replace(/\{[^}]*\}/g, ' ').replace(/;[^\n]*/g, ' ').replace(/\$\d+/g, ' '), { strict: false });
      stored = chess.pgn();
    } catch {
      return 'invalid';
    }
  }

  const headers = chess.getHeaders();
  const variant = (headers.Variant ?? '').trim().toLowerCase();
  if (variant && variant !== 'standard' && variant !== 'chess') return 'variant';
  if (headers.SetUp === '1' || headers.FEN) return 'custom_position';

  const moves = chess.history();
  if (moves.length === 0) return 'no_moves';

  const white = headers.White?.trim() && headers.White !== '?' ? headers.White.trim() : 'White';
  const black = headers.Black?.trim() && headers.Black !== '?' ? headers.Black.trim() : 'Black';
  const own = new Set(names.map((name) => name.trim().toLowerCase()).filter(Boolean));
  const userColor: 'white' | 'black' | null =
    own.has(white.toLowerCase()) ? 'white' :
    own.has(black.toLowerCase()) ? 'black' : null;

  const tag = (headers.Result ?? '*').trim();
  const side = userColor ?? 'white';
  const result =
    tag === '1/2-1/2' ? 'draw' :
    tag === '1-0' ? (side === 'white' ? 'win' : 'loss') :
    tag === '0-1' ? (side === 'black' ? 'win' : 'loss') : '*';

  const rawTimeControl = (headers.TimeControl ?? '').trim();
  const timeControl = rawTimeControl && rawTimeControl !== '-' && rawTimeControl !== '?' ? rawTimeControl : 'untimed';
  const endTime =
    pgnDate(headers.EndDate, headers.EndTime) ??
    pgnDate(headers.UTCDate, headers.UTCTime) ??
    pgnDate(headers.Date, headers.StartTime) ??
    now.toISOString();

  const externalId = 'pgn:' + createHash('sha256')
    .update([white.toLowerCase(), black.toLowerCase(), headers.Date ?? '', headers.Round ?? '', tag, moves.join(' ')].join('\n'))
    .digest('hex')
    .slice(0, 32);

  return {
    external_id: externalId,
    pgn: stored,
    white,
    black,
    result,
    time_control: timeControl,
    time_class: classifyTimeControl(timeControl),
    end_time: endTime,
    user_color: userColor,
  };
}

export interface PgnImportResult {
  imported: number;
  total: number;
  duplicates: number;
  skipped: Partial<Record<SkipReason, number>>;
  ids: number[];
}

export function importPgnGames(userId: number, text: string): PgnImportResult {
  const games = splitPgn(text);
  if (games.length > MAX_PGN_GAMES) throw new Error('too_many_games');

  const profile = db.prepare(`
    SELECT u.username, p.display_name, p.chesscom_username, p.lichess_username
    FROM users u LEFT JOIN profiles p ON p.user_id = u.id WHERE u.id = ?
  `).get(userId) as Record<string, string | null> | undefined;
  const ownNames = Object.values(profile ?? {}).filter((name): name is string => typeof name === 'string');

  const insert = db.prepare(`
    INSERT INTO games (user_id, source, external_id, pgn, white, black, result, time_control, time_class, end_time, user_color, rated)
    VALUES (?, 'imported', ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
    ON CONFLICT(user_id, source, external_id) DO NOTHING
  `);
  const findExisting = db.prepare(`
    SELECT id FROM games WHERE user_id = ? AND source = 'imported' AND external_id = ?
  `);

  const result: PgnImportResult = { imported: 0, total: games.length, duplicates: 0, skipped: {}, ids: [] };
  db.transaction(() => {
    for (const pgn of games) {
      const row = toPgnRow(pgn, ownNames);
      if (typeof row === 'string') {
        result.skipped[row] = (result.skipped[row] ?? 0) + 1;
        continue;
      }

      const inserted = insert.run(
        userId, row.external_id, row.pgn, row.white, row.black, row.result,
        row.time_control, row.time_class, row.end_time, row.user_color,
      );
      if (inserted.changes > 0) {
        result.imported++;
        result.ids.push(Number(inserted.lastInsertRowid));
      } else {
        result.duplicates++;
        const existing = findExisting.get(userId, row.external_id) as { id: number } | undefined;
        if (existing) result.ids.push(existing.id);
      }
    }
  })();

  return result;
}
