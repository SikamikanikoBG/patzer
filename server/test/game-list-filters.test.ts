import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'patzer-game-filters-'));
process.env.DB_PATH = join(dir, 'filters.db');

type DbModule = typeof import('../src/db.js');
type Router = { request: (path: string, init?: RequestInit) => Response | Promise<Response> };

let db: DbModule['db'];
let games: Router;
let cookie: string;

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();

beforeAll(async () => {
  ({ db } = await import('../src/db.js'));
  games = (await import('../src/routes/games.js')).default;
  const { createSession, SESSION_COOKIE_NAME } = await import('../src/auth/sessions.js');

  db.prepare(`INSERT INTO users (id, username, password_hash, role) VALUES (1, 'me', 'x', 'user'), (2, 'other', 'x', 'user')`).run();
  db.prepare(`INSERT INTO profiles (user_id, display_name) VALUES (1, 'Me'), (2, 'Other')`).run();
  cookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(createSession(1))}`;

  const insert = db.prepare(`INSERT INTO games
    (user_id, source, external_id, pgn, white, black, result, time_control, time_class, end_time, user_color)
    VALUES (?, ?, ?, '', 'White', 'Black', ?, '600', ?, ?, ?)`);
  insert.run(1, 'chesscom', 'c1', 'win', 'blitz', daysAgo(2), 'white');
  insert.run(1, 'chesscom', 'c2', 'loss', 'rapid', daysAgo(40), 'black');
  insert.run(1, 'lichess', 'l1', 'draw', 'blitz', daysAgo(5), 'black');
  insert.run(1, 'lichess', 'l2', 'loss', 'bullet', daysAgo(400), 'white');
  insert.run(1, 'played', 'b1', 'win', 'rapid', daysAgo(1), 'black');
  insert.run(1, 'pvp', 'v1', 'draw', 'daily', daysAgo(3), 'white');
  insert.run(1, 'imported', 'g1', 'loss', 'daily', daysAgo(15), 'black');
  insert.run(2, 'lichess', 'other-user-game', 'win', 'blitz', daysAgo(1), 'white');
});

afterAll(() => {
  try { db.close(); } catch { /* ignore */ }
  rmSync(dir, { recursive: true, force: true });
});

async function list(query = ''): Promise<string[]> {
  const res = await games.request(query ? `/?${query}` : '/', {
    headers: { 'X-Requested-With': 'patzer', Cookie: cookie },
  });
  expect(res.status).toBe(200);
  const body = await res.json() as { games: { external_id: string }[] };
  return body.games.map((game) => game.external_id).sort();
}

describe('GET /api/games filters', () => {
  it('lists only the authenticated user\'s games when no filter is supplied', async () => {
    expect(await list()).toEqual(['b1', 'c1', 'c2', 'g1', 'l1', 'l2', 'v1']);
  });

  it('filters by source', async () => {
    expect(await list('source=lichess')).toEqual(['l1', 'l2']);
    expect(await list('source=chesscom')).toEqual(['c1', 'c2']);
    expect(await list('source=pvp')).toEqual(['v1']);
    expect(await list('source=imported')).toEqual(['g1']);
  });

  it('filters by the stored player-perspective result and colour', async () => {
    expect(await list('result=win')).toEqual(['b1', 'c1']);
    expect(await list('result=loss')).toEqual(['c2', 'g1', 'l2']);
    expect(await list('result=draw')).toEqual(['l1', 'v1']);
    expect(await list('color=white')).toEqual(['c1', 'l2', 'v1']);
    expect(await list('color=black')).toEqual(['b1', 'c2', 'g1', 'l1']);
  });

  it('filters by supported periods and time controls', async () => {
    expect(await list('days=7')).toEqual(['b1', 'c1', 'l1', 'v1']);
    expect(await list('days=90')).toEqual(['b1', 'c1', 'c2', 'g1', 'l1', 'v1']);
    expect(await list('time_class=blitz')).toEqual(['c1', 'l1']);
    expect(await list('time_class=daily')).toEqual(['g1', 'v1']);
  });

  it('combines every filter without exposing another user\'s games', async () => {
    expect(await list('source=lichess&result=draw&color=black&time_class=blitz&days=30')).toEqual(['l1']);
  });

  it('ignores unknown filter values instead of rejecting the request or filtering games out', async () => {
    expect(await list('source=fics&result=maybe&color=green&time_class=classical&days=13'))
      .toEqual(['b1', 'c1', 'c2', 'g1', 'l1', 'l2', 'v1']);
  });
});
