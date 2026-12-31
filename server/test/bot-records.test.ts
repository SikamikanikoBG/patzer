import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BotGameRow } from '../src/chess/botRecords.js';

// The crowns in Play → Bots: what counts as a clean win against a named bot,
// how a player's games fold into one record per bot, and how the older games
// get their bot stamped from the PGN name. The route test at the end reads the
// same rules through GET /api/bots/records.
//
// Every module from src is imported inside beforeAll: these files pull in
// config.ts, which captures DB_PATH as soon as it loads.

const dir = mkdtempSync(join(tmpdir(), 'patzer-bot-records-'));

type DbModule = typeof import('../src/db.js');
type Router = { request: (path: string, init?: RequestInit) => Response | Promise<Response> };
type BotRecordsModule = typeof import('../src/chess/botRecords.js');

let db: DbModule['db'];
let bots: Router;
let br: BotRecordsModule;
let cookie: string;

const row = (over: Partial<BotGameRow> = {}): BotGameRow => ({
  bot_id: 'bot-kiki', result: 'win', start_fen: null, live_hints_json: '{}', ...over,
});
const HINT = JSON.stringify({ 1: { uci: 'e2e4', san: 'e4' } });

beforeAll(async () => {
  // Set the path right before the imports: the env is process-wide and another
  // test file in the same worker may have pointed it at its own database.
  process.env.DB_PATH = join(dir, 'records.db');
  br = await import('../src/chess/botRecords.js');
  ({ db } = await import('../src/db.js'));
  bots = (await import('../src/routes/bots.js')).default;
  const { createSession, SESSION_COOKIE_NAME } = await import('../src/auth/sessions.js');
  db.prepare(`INSERT INTO users (id, username, password_hash, role) VALUES (1, 'me', 'x', 'user')`).run();
  db.prepare(`INSERT INTO profiles (user_id, display_name) VALUES (1, 'Me')`).run();
  cookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(createSession(1))}`;
});

afterAll(() => {
  try { db.close(); } catch { /* ignore */ }
  rmSync(dir, { recursive: true, force: true });
});

describe('crowns for one game', () => {
  it('gives three to a win from the opening with no hint used', () => {
    expect(br.crownsFor(row())).toBe(3);
    expect(br.crownsFor(row({ live_hints_json: null }))).toBe(3);
  });

  it('drops to two when a hint was shown', () => {
    expect(br.crownsFor(row({ live_hints_json: HINT }))).toBe(2);
  });

  it('caps a win from a position at one crown, hints or not', () => {
    expect(br.crownsFor(row({ start_fen: '8/8/8/8/8/8/K7/7k w - - 0 1' }))).toBe(1);
    expect(br.crownsFor(row({ start_fen: '8/8/8/8/8/8/K7/7k w - - 0 1', live_hints_json: HINT }))).toBe(1);
  });

  it('gives none for a draw, a loss or a game without a result', () => {
    for (const result of ['draw', 'loss', null]) expect(br.crownsFor(row({ result }))).toBe(0);
  });

  it('reads an unreadable or shapeless hint blob as no hints', () => {
    expect(br.hintCount(null)).toBe(0);
    expect(br.hintCount('')).toBe(0);
    expect(br.hintCount('not json')).toBe(0);
    expect(br.hintCount('[]')).toBe(0);
    expect(br.hintCount('null')).toBe(0);
    expect(br.hintCount(HINT)).toBe(1);
  });
});

describe('records per bot', () => {
  it('folds wins / draws / losses and keeps the best win', () => {
    const out = br.summariseRecords([
      row({ result: 'loss' }),
      row({ result: 'draw' }),
      row({ live_hints_json: HINT }), // two crowns
      row(),                          // three crowns
      row({ bot_id: 'bot-pip', result: 'loss' }),
    ]);
    expect(out['bot-kiki']).toEqual({ wins: 2, draws: 1, losses: 1, crowns: 3 });
    expect(out['bot-pip']).toEqual({ wins: 0, draws: 0, losses: 1, crowns: 0 });
  });

  it('ignores rows without a bot', () => {
    expect(br.summariseRecords([row({ bot_id: '' }), row({ bot_id: 'bot-pip' })])).toEqual({
      'bot-pip': { wins: 1, draws: 0, losses: 0, crowns: 3 },
    });
  });
});

describe('the bot name in a saved PGN', () => {
  it('is the name with " (bot)" after it', () => {
    expect(br.botOpponentName('bot-kiki')).toBe('Kiki (bot)');
    expect(br.botOpponentName('bot-trot')).toBe('Sir Trot (bot)');
    expect(br.botOpponentName('bot-nobody')).toBeNull();
  });

  it('reads the bot id back, and leaves the plain engine and clones alone', () => {
    expect(br.botIdFromOpponentName('Kiki (bot)')).toBe('bot-kiki');
    expect(br.botIdFromOpponentName('Sir Trot (bot)')).toBe('bot-trot');
    expect(br.botIdFromOpponentName('Stockfish (medium)')).toBeNull();
    expect(br.botIdFromOpponentName('Sicilian (clone)')).toBeNull();
    expect(br.botIdFromOpponentName(null)).toBeNull();
  });
});

describe('backfill of games saved before bot_id existed', () => {
  it('stamps only bot games, from the name in White/Black', () => {
    const insert = db.prepare(`INSERT INTO games
      (user_id, source, external_id, pgn, white, black, result, end_time, user_color, start_fen, live_hints_json)
      VALUES (1, ?, ?, '', ?, ?, ?, ?, ?, ?, ?)`);
    // An old win against Kiki: no bot_id yet, read from Black.
    insert.run('played', 'old-kiki', 'Me', 'Kiki (bot)', 'win', '2026-01-01T10:00:00Z', 'white', null, '{}');
    // The plain engine and a scouted clone are not named bots.
    insert.run('played', 'old-engine', 'Me', 'Stockfish (medium)', 'loss', '2026-01-01T10:05:00Z', 'white', null, '{}');
    insert.run('played', 'old-clone', 'Sicilian (clone)', 'Me', 'draw', '2026-01-01T10:10:00Z', 'black', null, '{}');
    // A PvP game is never a bot one, even if a display name looks like it.
    insert.run('pvp', 'old-pvp', 'Me', 'Kiki (bot)', 'win', '2026-01-01T10:15:00Z', 'white', null, '{}');
    // A win with a hint shown: two crowns, and the backfilled row counts.
    insert.run('played', 'old-hinted', 'Kiki (bot)', 'Me', 'win', '2026-01-02T10:00:00Z', 'black', null, HINT);

    expect(br.backfillBotIds(db)).toBe(2);

    const stamped = db.prepare(`SELECT external_id, bot_id FROM games WHERE bot_id IS NOT NULL ORDER BY external_id`).all() as { external_id: string; bot_id: string }[];
    expect(stamped).toEqual([
      { external_id: 'old-hinted', bot_id: 'bot-kiki' },
      { external_id: 'old-kiki', bot_id: 'bot-kiki' },
    ]);
  });
});

describe('GET /api/bots/records', () => {
  it('answers the records of the signed-in player, folded from the games', async () => {
    // A newer win, clean: it lifts Kiki's best to three crowns.
    db.prepare(`INSERT INTO games (user_id, source, external_id, pgn, white, black, result, end_time, user_color, bot_id)
      VALUES (1, 'played', 'new-kiki', '', 'Me', 'Kiki (bot)', 'win', '2026-02-01T10:00:00Z', 'white', 'bot-kiki')`).run();
    db.prepare(`INSERT INTO games (user_id, source, external_id, pgn, white, black, result, end_time, user_color, bot_id)
      VALUES (1, 'played', 'new-pip', '', 'Me', 'Pip (bot)', 'loss', '2026-02-01T10:00:00Z', 'white', 'bot-pip')`).run();

    const res = await bots.request('/records', { headers: { 'X-Requested-With': 'patzer', Cookie: cookie } });
    expect(res.status).toBe(200);
    const body = await res.json() as { records: Record<string, { wins: number; draws: number; losses: number; crowns: number }> };
    expect(body.records['bot-kiki']).toEqual({ wins: 3, draws: 0, losses: 0, crowns: 3 });
    expect(body.records['bot-pip']).toEqual({ wins: 0, draws: 0, losses: 1, crowns: 0 });
  });

  it('refuses a request without a session', async () => {
    const res = await bots.request('/records', { headers: { 'X-Requested-With': 'patzer' } });
    expect(res.status).toBe(401);
  });
});
