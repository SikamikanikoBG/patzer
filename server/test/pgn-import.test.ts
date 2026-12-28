import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'patzer-pgn-import-'));
process.env.DB_PATH = join(dir, 'pgn.db');

type PgnModule = typeof import('../src/chess/pgnImport.js');
type DbModule = typeof import('../src/db.js');
type Router = { request: (path: string, init?: RequestInit) => Response | Promise<Response> };

let pgn: PgnModule;
let db: DbModule['db'];
let games: Router;
let cookie: string;
let otherCookie: string;

const FIRST = `[Event "Training game"]
[Date "2026.12.01"]
[White "MagnusOnChessCom"]
[Black "Opponent"]
[Result "1-0"]
[TimeControl "300+0"]

1. e4 e5 2. Nf3 Nc6 1-0`;

const SECOND = `[Event "Imported game"]
[Date "2026.12.02"]
[White "Opponent"]
[Black "DrNykterstein"]
[Result "0-1"]
[TimeControl "180+0"]

1. d4 d5 2. c4 e6 0-1`;

const VARIANT = `[Event "Variant game"]
[Variant "Chess960"]
[White "A"]
[Black "B"]
[Result "1-0"]

1. e4 e5 1-0`;

beforeAll(async () => {
  ({ db } = await import('../src/db.js'));
  pgn = await import('../src/chess/pgnImport.js');
  games = (await import('../src/routes/games.js')).default;
  const { createSession, SESSION_COOKIE_NAME } = await import('../src/auth/sessions.js');

  db.prepare(`INSERT INTO users (id, username, password_hash, role) VALUES (1, 'magnus', 'x', 'user'), (2, 'other', 'x', 'user')`).run();
  db.prepare(`
    INSERT INTO profiles (user_id, display_name, chesscom_username, lichess_username)
    VALUES (1, 'Magnus', 'MagnusOnChessCom', 'DrNykterstein'), (2, 'Other', NULL, NULL)
  `).run();

  cookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(createSession(1))}`;
  otherCookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(createSession(2))}`;
});

afterAll(() => {
  try { db.close(); } catch { /* ignore */ }
  rmSync(dir, { recursive: true, force: true });
});

afterEach(() => vi.unstubAllGlobals());

async function call(method: string, path: string, body?: string, session = cookie) {
  const response = await games.request(path, {
    method,
    headers: {
      'Content-Type': 'text/plain',
      'X-Requested-With': 'patzer',
      Cookie: session,
    },
    body,
  });
  return { status: response.status, json: await response.json() as Record<string, unknown> };
}

describe('splitPgn', () => {
  it('splits a database into games across Windows line endings and a BOM', () => {
    const parts = pgn.splitPgn(`\uFEFF${FIRST.replace(/\n/g, '\r\n')}\r\n\r\n${SECOND.replace(/\n/g, '\r\n')}`);
    expect(parts).toHaveLength(2);
    expect(parts[0]).toContain('MagnusOnChessCom');
    expect(parts[1]).toContain('DrNykterstein');
  });

  it('keeps untagged movetext and ignores empty input', () => {
    expect(pgn.splitPgn('1. e4 e5 2. Nf3 Nc6')).toEqual(['1. e4 e5 2. Nf3 Nc6']);
    expect(pgn.splitPgn('  \n\n ')).toEqual([]);
  });
});

describe('PGN import route', () => {
  it('imports valid games, skips unsupported variants, and deduplicates repeat uploads', async () => {
    const text = `${FIRST}\n\n${SECOND}\n\n${VARIANT}`;
    const first = await call('POST', '/import/pgn', text);
    expect(first.status).toBe(200);
    expect(first.json).toMatchObject({ imported: 2, total: 3, duplicates: 0, skipped: { variant: 1 } });
    expect(first.json.ids).toHaveLength(2);

    const repeated = await call('POST', '/import/pgn', text);
    expect(repeated.status).toBe(200);
    expect(repeated.json).toMatchObject({ imported: 0, duplicates: 2 });
    expect(repeated.json.ids).toEqual(first.json.ids);

    const stored = db.prepare(`
      SELECT source, rated, user_color, result FROM games
      WHERE user_id = 1 AND source = 'imported' ORDER BY id
    `).all();
    expect(stored).toEqual([
      { source: 'imported', rated: 0, user_color: 'white', result: 'win' },
      { source: 'imported', rated: 0, user_color: 'black', result: 'win' },
    ]);

    const otherUser = await call('GET', '/?limit=200', undefined, otherCookie);
    expect(otherUser.status).toBe(200);
    expect(otherUser.json.games).toEqual([]);
  });

  it('rejects empty or unparseable uploads with clear errors', async () => {
    expect((await call('POST', '/import/pgn', '')).json.error).toBe('invalid_input');
    expect((await call('POST', '/import/pgn', 'not a PGN')).json.error).toBe('no_valid_games');
  });

  it('rejects a request body larger than 10 MB before parsing it', async () => {
    const response = await call('POST', '/import/pgn', 'x'.repeat(10_000_001));
    expect(response.status).toBe(413);
    expect(response.json.error).toBe('too_large');
  });

  it('rejects uploads containing more than 100 games', async () => {
    const game = (n: number) => `[Event "Game ${n}"]\n[White "A"]\n[Black "B"]\n[Result "*"]\n\n1. e4 e5 *`;
    const response = await call('POST', '/import/pgn', Array.from({ length: 101 }, (_, i) => game(i)).join('\n\n'));
    expect(response.status).toBe(413);
    expect(response.json.error).toBe('too_many_games');
  });
});

describe('deleting an imported game', () => {
  const THIRD = FIRST.replace('2026.12.01', '2026.12.03').replace('Nf3 Nc6', 'Bc4 Bc5');
  const count = (table: string, id: number) =>
    (db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${table === 'games' ? 'id' : 'game_id'} = ?`).get(id) as { n: number }).n;

  it('is refused for a game of someone else, and takes the analysis along for your own', async () => {
    const imported = await call('POST', '/import/pgn', THIRD);
    const [id] = imported.json.ids as number[];
    db.prepare(`INSERT INTO analyses (game_id, depth, accuracy_white, accuracy_black, moves_json) VALUES (?, 12, 90, 80, '[]')`).run(id!);

    const other = await call('DELETE', `/${id}`, undefined, otherCookie);
    expect(other).toEqual({ status: 404, json: { error: 'not_found' } });
    expect([count('games', id!), count('analyses', id!)]).toEqual([1, 1]);

    expect((await call('DELETE', `/${id}`)).status).toBe(200);
    expect([count('games', id!), count('analyses', id!)]).toEqual([0, 0]);
  });
});
