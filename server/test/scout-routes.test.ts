import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Chess } from 'chess.js';

// The routes open the real database on import, so point it at a throwaway
// file first.
const dir = mkdtempSync(join(tmpdir(), 'patzer-scout-'));
process.env.DB_PATH = join(dir, 'scout.db');

type DbModule = typeof import('../src/db.js');
type JobsModule = typeof import('../src/scout/jobs.js');
type Router = { request: (path: string, init?: RequestInit) => Response | Promise<Response> };

let db: DbModule['db'];
let jobs: JobsModule;
let scout: Router;
const cookies: Record<string, string> = {};

function pgn(moves: string): string {
  const c = new Chess();
  for (const m of moves.split(' ')) c.move(m);
  return c.pgn();
}

// ---- a fake Lichess and Chess.com, serving only the routes the real ones have ----

const requested: string[] = [];

function lichessGame(i: number, moves: string, villainWhite: boolean, winner?: 'white' | 'black') {
  const villain = { user: { name: 'Villain', id: 'villain' }, rating: 1700 };
  const other = { user: { name: `opp${i}`, id: `opp${i}` }, rating: 1650 };
  return {
    id: `g${i}`, rated: true, variant: 'standard', speed: 'blitz', createdAt: 1_700_000_000_000 + i, lastMoveAt: 1_700_000_100_000 + i,
    status: winner ? 'resign' : 'draw', winner,
    players: villainWhite ? { white: villain, black: other } : { white: other, black: villain },
    clock: { initial: 300, increment: 0 }, pgn: pgn(moves),
  };
}

const LICHESS_GAMES = [
  ...Array.from({ length: 6 }, (_, i) => lichessGame(i, 'e4 c5 Nf3 d6', false, 'black')),
  ...Array.from({ length: 4 }, (_, i) => lichessGame(10 + i, 'd4 Nf6 c4 e6', false)),
  ...Array.from({ length: 5 }, (_, i) => lichessGame(20 + i, 'e4 e5 Nf3 Nc6', true, 'white')),
];

function chessComGame(i: number, moves: string) {
  return {
    url: `https://www.chess.com/game/live/${i}`, pgn: pgn(moves), time_control: '600', end_time: 1_700_000_000 + i,
    rated: true, time_class: 'rapid', rules: 'chess',
    white: { username: 'HeroCC', rating: 1500, result: 'win' },
    black: { username: `x${i}`, rating: 1500, result: 'resigned' },
  };
}

const ARCHIVE = (m: string) => `https://api.chess.com/pub/player/herocc/games/${m}`;

async function fakeFetch(input: string | URL | Request): Promise<Response> {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  requested.push(url);
  const u = new URL(url);
  // Both sites take usernames in any case.
  const path = u.pathname.toLowerCase();
  if (u.host === 'lichess.org' && path === '/api/games/user/villain') {
    expect(u.searchParams.get('pgnInJson')).toBe('true');
    const max = Number(u.searchParams.get('max'));
    return new Response(LICHESS_GAMES.slice(0, max).map((g) => JSON.stringify(g)).join('\n'), { status: 200 });
  }
  if (u.host === 'lichess.org' && path === '/api/games/user/fewgames') {
    return new Response(JSON.stringify(lichessGame(99, 'e4 e5', true, 'white')), { status: 200 });
  }
  if (u.host === 'api.chess.com' && path === '/pub/player/herocc/games/archives') {
    return Response.json({ archives: [ARCHIVE('2026/10'), ARCHIVE('2026/11')] });
  }
  if (url === ARCHIVE('2026/11')) return Response.json({ games: Array.from({ length: 4 }, (_, i) => chessComGame(i, 'e4 e5 Nf3')) });
  if (url === ARCHIVE('2026/10')) return Response.json({ games: Array.from({ length: 4 }, (_, i) => chessComGame(10 + i, 'd4 d5 c4')) });
  return new Response('not found', { status: 404 });
}

beforeAll(async () => {
  vi.stubGlobal('fetch', fakeFetch);
  ({ db } = await import('../src/db.js'));
  jobs = await import('../src/scout/jobs.js');
  // A fake engine: every position's first legal move, scored level.
  jobs.setPrepEngineFactory(async () => ({
    async evaluateMulti(fen: string) {
      const m = new Chess(fen).moves({ verbose: true })[0]!;
      return { cp: 0, mate: null, bestMoveUci: m.lan, pv: [m.lan], depth: 1, candidates: [{ cp: 0, mate: null, pv: [m.lan], multipv: 1 }] };
    },
    async quit() { /* nothing to stop */ },
  }));
  scout = (await import('../src/routes/scout.js')).default;
  const { createSession, SESSION_COOKIE_NAME } = await import('../src/auth/sessions.js');
  db.prepare(`INSERT INTO users (id, username, password_hash, role) VALUES (1, 'me', 'x', 'user'), (2, 'other', 'x', 'user')`).run();
  db.prepare(`INSERT INTO profiles (user_id, display_name) VALUES (1, 'Me'), (2, 'Other')`).run();
  cookies.me = `${SESSION_COOKIE_NAME}=${encodeURIComponent(createSession(1))}`;
  cookies.other = `${SESSION_COOKIE_NAME}=${encodeURIComponent(createSession(2))}`;
});

afterAll(() => {
  vi.unstubAllGlobals();
  try { db.close(); } catch { /* ignore */ }
  rmSync(dir, { recursive: true, force: true });
});

async function call(as: string, method: string, path: string, body?: unknown) {
  const res = await scout.request(path, {
    method,
    headers: { 'Content-Type': 'application/json', Cookie: cookies[as]! },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as any };
}

describe('scouting a Lichess player', () => {
  let id = 0;

  it('fetches their games, builds the model and queues the preparation', async () => {
    const r = await call('me', 'POST', '/', { site: 'lichess', username: 'Villain', games: 50 });
    expect(r.status).toBe(200);
    expect(r.json.games).toBe(15);
    id = r.json.id;
    expect(requested.some((u) => u.startsWith('https://lichess.org/api/games/user/Villain?'))).toBe(true);

    const list = await call('me', 'GET', '/');
    expect(list.json.opponents).toHaveLength(1);
    expect(list.json.opponents[0]).toMatchObject({ id, site: 'lichess', username: 'Villain', games: 15, rating: 1700 });
  });

  it('describes them: record, repertoire, style', async () => {
    const r = await call('me', 'GET', `/${id}`);
    expect(r.status).toBe(200);
    expect(r.json.profile.asBlack).toEqual({ games: 10, wins: 6, draws: 4, losses: 0 });
    expect(r.json.profile.asWhite).toMatchObject({ games: 5, wins: 5 });
    expect(r.json.repertoire.vsE4[0]).toMatchObject({ san: 'c5', games: 6 });
    expect(r.json.repertoire.vsD4[0]).toMatchObject({ san: 'Nf6', games: 4 });
    expect(r.json.traits.map((t: { key: string }) => t.key)).toContain('captures');
  });

  it('finishes the preparation in the background', async () => {
    await jobs.drainPrepQueue();
    const r = await call('me', 'GET', `/${id}`);
    expect(r.json.opponent.prep_status).toBe('done');
    expect(r.json.prep.sides.map((s: { color: string }) => s.color).sort()).toEqual(['black', 'white']);
  });

  it('walks their tree from your side of the board', async () => {
    const asWhite = await call('me', 'GET', `/${id}/position?color=white&moves=e4`);
    expect(asWhite.json.their_turn).toBe(true);
    expect(asWhite.json.replies[0]).toMatchObject({ san: 'c5', games: 6, share: 1, score: 1 });
    // As Black you face their White games.
    const asBlack = await call('me', 'GET', `/${id}/position?color=black&moves=`);
    expect(asBlack.json.their_turn).toBe(true);
    expect(asBlack.json.replies[0]).toMatchObject({ san: 'e4', games: 5 });
    const bad = await call('me', 'GET', `/${id}/position?color=white&moves=e4,e4`);
    expect(bad.status).toBe(400);
  });

  it('is private to the profile that scouted them', async () => {
    expect((await call('other', 'GET', `/${id}`)).status).toBe(404);
    expect((await call('other', 'DELETE', `/${id}`)).status).toBe(404);
    expect((await call('other', 'GET', '/')).json.opponents).toEqual([]);
  });

  it('scouting them again refreshes the same entry', async () => {
    const r = await call('me', 'POST', '/', { site: 'lichess', username: 'villain' });
    expect(r.json.id).toBe(id);
    expect((await call('me', 'GET', '/')).json.opponents).toHaveLength(1);
    await jobs.drainPrepQueue();
  });

  it('can be deleted', async () => {
    expect((await call('me', 'DELETE', `/${id}`)).status).toBe(200);
    expect((await call('me', 'GET', `/${id}`)).status).toBe(404);
  });
});

describe('scouting a Chess.com player', () => {
  it('walks their monthly archives newest first', async () => {
    requested.length = 0;
    const r = await call('me', 'POST', '/', { site: 'chesscom', username: 'HeroCC', games: 6 });
    expect(r.status).toBe(200);
    expect(r.json.games).toBe(6);
    expect(requested).toEqual([
      'https://api.chess.com/pub/player/HeroCC/games/archives',
      ARCHIVE('2026/11'),
      ARCHIVE('2026/10'),
    ]);
    await jobs.drainPrepQueue();
  });
});

describe('what can go wrong', () => {
  it('a player who does not exist', async () => {
    const r = await call('me', 'POST', '/', { site: 'chesscom', username: 'nobody_here' });
    expect(r.status).toBe(404);
    expect(r.json.error).toBe('user_not_found');
  });

  it('a player with too few games to model', async () => {
    const r = await call('me', 'POST', '/', { site: 'lichess', username: 'fewgames' });
    expect(r.status).toBe(422);
    expect(r.json.error).toBe('too_few_games');
  });

  it('a username that isn’t one', async () => {
    expect((await call('me', 'POST', '/', { site: 'lichess', username: '../etc' })).status).toBe(400);
  });
});
