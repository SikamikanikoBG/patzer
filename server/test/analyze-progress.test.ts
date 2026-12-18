import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Chess } from 'chess.js';
import type { EngineMultiEval } from '../src/chess/stockfish.js';

const dir = mkdtempSync(join(tmpdir(), 'patzer-analyze-progress-'));
process.env.DB_PATH = join(dir, 'analyze-progress.db');

interface DeferredEval {
  fen: string;
  resolve: (v: EngineMultiEval) => void;
  reject: (err: Error) => void;
}

const pendingEvals: DeferredEval[] = [];
const waiters: Array<() => void> = [];
let shouldFail = false;
// Every analysis run creates exactly one engine, so this counts runs.
let enginesCreated = 0;

function makeEval(fen: string): EngineMultiEval {
  const first = new Chess(fen).moves({ verbose: true })[0]!;
  const uci = first.from + first.to + (first.promotion ?? '');
  return {
    cp: 20,
    mate: null,
    bestMoveUci: uci,
    pv: [uci],
    depth: 12,
    candidates: [{ cp: 20, mate: null, pv: [uci], multipv: 1 }],
  };
}

async function nextPendingEval(): Promise<DeferredEval> {
  if (pendingEvals.length === 0) {
    await new Promise<void>((resolve) => waiters.push(resolve));
  }
  return pendingEvals.shift()!;
}

// engineResources is the real scaling math the route uses; only the engine
// factory is stood in for.
vi.mock('../src/chess/engine.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/chess/engine.js')>()),
  createAnalysisEngine: () => (enginesCreated++, {
    kind: 'local',
    start: async () => {},
    setOption: async () => {},
    newGame: async () => {},
    quit: async () => {},
    evaluateMulti: (fen: string) => {
      if (shouldFail) return Promise.reject(new Error('engine_crashed'));
      return new Promise<EngineMultiEval>((resolve, reject) => {
        pendingEvals.push({ fen, resolve, reject });
        const notify = waiters.shift();
        if (notify) notify();
      });
    },
  }),
}));

// The Chess.com sync's network fetch, stood in for by a row insert — the same
// row the real importer writes for one finished game.
vi.mock('../src/chess/chesscomImport.js', () => ({
  importChessComGames: async (userId: number) => {
    const { db: database } = await import('../src/db.js');
    const r = database.prepare(`
      INSERT INTO games (user_id, source, external_id, pgn, white, black, result, end_time, user_color, rated)
      VALUES (?, 'chesscom', 'https://www.chess.com/game/live/1', '1. e4 e5 2. Nf3 Nc6', 'dadplays', 'rival', 'win', '2026-12-05T10:00:00.000Z', 'white', 0)
      ON CONFLICT(user_id, source, external_id) DO NOTHING
    `).run(userId);
    return { imported: r.changes, total: 1 };
  },
}));

// The written review needs an LLM; not what these tests are about.
vi.mock('../src/autoReview.js', () => ({ kickAutoReview: () => {} }));

type DbModule = typeof import('../src/db.js');
type Router = { request: (path: string, init?: RequestInit) => Response | Promise<Response> };

let db: DbModule['db'];
let analyzeRouter: Router;
let user1Cookie: string;
let user2Cookie: string;
let gameId: number;

beforeAll(async () => {
  ({ db } = await import('../src/db.js'));
  analyzeRouter = (await import('../src/routes/analyze.js')).default;
  const { createSession, SESSION_COOKIE_NAME } = await import('../src/auth/sessions.js');
  db.prepare(`INSERT INTO users (id, username, password_hash, role) VALUES (1, 'dad', 'x', 'user'), (2, 'other', 'x', 'user')`).run();
  db.prepare(`INSERT INTO profiles (user_id, display_name) VALUES (1, 'Dad'), (2, 'Other')`).run();
  const res = db.prepare(`INSERT INTO games (user_id, source, pgn, user_color, result) VALUES (1, 'imported', '1. e4 e5 2. Nf3 Nc6', 'white', '1-0')`).run();
  gameId = Number(res.lastInsertRowid);
  user1Cookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(createSession(1))}`;
  user2Cookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(createSession(2))}`;
});

afterAll(() => {
  try { db.close(); } catch { /* ignore */ }
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  pendingEvals.length = 0;
  waiters.length = 0;
  shouldFail = false;
  db.prepare('DELETE FROM analyses WHERE game_id = ?').run(gameId);
});

async function getStatus(cookie?: string, query = '') {
  const headers: Record<string, string> = {};
  if (cookie) headers.Cookie = cookie;
  const res = await analyzeRouter.request(`/status${query}`, { method: 'GET', headers });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

describe('GET /api/analyze/status', () => {
  it('requires authentication', async () => {
    const res = await getStatus(undefined);
    expect(res.status).toBe(401);
  });

  it('returns analyzing: false when idle', async () => {
    const res = await getStatus(user1Cookie);
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ analyzing: false });
  });

  it('tracks live ply progress, isolates users/games, and clears on completion', async () => {
    const analyzePromise = analyzeRouter.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: user1Cookie },
      body: JSON.stringify({ game_id: gameId, depth: 12 }),
    });

    const initialEval = await nextPendingEval();
    const atStart = await getStatus(user1Cookie, `?game_id=${gameId}`);
    expect(atStart.status).toBe(200);
    expect(atStart.json).toEqual({
      analyzing: true,
      game_id: gameId,
      done: 0,
      total: 4,
      percent: 0,
    });

    // Other user and other game_id must not see user1's in-flight progress
    expect((await getStatus(user2Cookie)).json).toEqual({ analyzing: false });
    expect((await getStatus(user1Cookie, `?game_id=${gameId + 99}`)).json).toEqual({ analyzing: false });

    initialEval.resolve(makeEval(initialEval.fen));

    for (let ply = 1; ply <= 4; ply++) {
      const plyEval = await nextPendingEval();
      plyEval.resolve(makeEval(plyEval.fen));
      await new Promise((r) => setTimeout(r, 0));

      const mid = await getStatus(user1Cookie, `?game_id=${gameId}`);
      if (ply < 4) {
        expect(mid.json).toEqual({
          analyzing: true,
          game_id: gameId,
          done: ply,
          total: 4,
          percent: Math.round((ply / 4) * 100),
        });
      } else {
        expect(mid.json).toEqual({ analyzing: false });
      }
    }

    const doneRes = await analyzePromise;
    expect(doneRes.status).toBe(200);
    expect((await getStatus(user1Cookie, `?game_id=${gameId}`)).json).toEqual({ analyzing: false });
  });

  it('clears progress state if analysis fails mid-flight', async () => {
    shouldFail = true;
    const res = await analyzeRouter.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: user1Cookie },
      body: JSON.stringify({ game_id: gameId, depth: 12 }),
    });
    expect(res.status).toBe(500);
    expect((await getStatus(user1Cookie)).json).toEqual({ analyzing: false });
  });
});

describe('background analysis of an auto-imported Chess.com game', () => {
  it('lists the game before it is analyzed, reports the running analysis and lets Analyze join it', async () => {
    db.prepare(`UPDATE profiles SET chesscom_username = 'dadplays' WHERE user_id = 1`).run();
    const { syncOnce } = await import('../src/autoImport.js');
    const gamesRouter = (await import('../src/routes/games.js')).default as Router;
    const listGames = async () => {
      const res = await gamesRouter.request('/?limit=50', { headers: { Cookie: user1Cookie } });
      return ((await res.json()) as { games: Array<Record<string, unknown>> }).games;
    };
    const enginesBefore = enginesCreated;

    const sync = syncOnce();
    // The sync has imported the game and its analysis is waiting on the engine.
    const initialEval = await nextPendingEval();
    expect(enginesCreated).toBe(enginesBefore + 1);
    const { id: importedId } = db.prepare(`SELECT id FROM games WHERE source = 'chesscom'`).get() as { id: number };

    // Listed straight away, marked as being analyzed rather than hidden.
    expect((await listGames()).find((g) => g.id === importedId)).toMatchObject({
      analyzed: 0,
      analyzing: 1,
      analysis_percent: 0,
    });

    const detailRes = await gamesRouter.request(`/${importedId}`, { headers: { Cookie: user1Cookie } });
    const detail = (await detailRes.json()) as { analysis?: unknown; analysis_progress: unknown };
    expect(detail.analysis ?? null).toBeNull();
    expect(detail.analysis_progress).toEqual({ done: 0, total: 4, percent: 0 });

    expect((await getStatus(user1Cookie, `?game_id=${importedId}`)).json).toEqual({
      analyzing: true,
      game_id: importedId,
      done: 0,
      total: 4,
      percent: 0,
    });
    // Somebody else's game: nothing to see.
    expect((await getStatus(user2Cookie, `?game_id=${importedId}`)).json).toEqual({ analyzing: false });

    // Analyze clicked at the sync's own depth while the background run is
    // going: it joins that run.
    const joined = analyzeRouter.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: user1Cookie },
      body: JSON.stringify({ game_id: importedId, depth: 14 }),
    });
    await new Promise((r) => setTimeout(r, 0));
    expect(enginesCreated).toBe(enginesBefore + 1);

    initialEval.resolve(makeEval(initialEval.fen));
    for (let ply = 1; ply <= 4; ply++) {
      const plyEval = await nextPendingEval();
      plyEval.resolve(makeEval(plyEval.fen));
      await new Promise((r) => setTimeout(r, 0));
      if (ply < 4) {
        expect((await listGames()).find((g) => g.id === importedId)).toMatchObject({
          analyzing: 1,
          analysis_percent: Math.round((ply / 4) * 100),
        });
      }
    }

    const joinedRes = await joined;
    expect(joinedRes.status).toBe(200);
    const body = (await joinedRes.json()) as { analysis: { moves: unknown[] } };
    expect(body.analysis.moves).toHaveLength(4);
    await sync;
    expect(enginesCreated).toBe(enginesBefore + 1);

    expect((await getStatus(user1Cookie, `?game_id=${importedId}`)).json).toEqual({ analyzing: false });
    expect((await listGames()).find((g) => g.id === importedId)).toMatchObject({
      analyzed: 1,
      analyzing: 0,
      analysis_percent: null,
    });

    db.prepare('DELETE FROM games WHERE id = ?').run(importedId);
    db.prepare(`UPDATE profiles SET chesscom_username = NULL WHERE user_id = 1`).run();
  });

  it('waits out a shallower background run, then analyzes at the depth it was asked for', async () => {
    db.prepare(`UPDATE profiles SET chesscom_username = 'dadplays' WHERE user_id = 1`).run();
    const { syncOnce } = await import('../src/autoImport.js');
    const enginesBefore = enginesCreated;

    // The sync analyzes the imported game at depth 14; its first eval is waiting.
    const sync = syncOnce();
    const backgroundInitial = await nextPendingEval();
    expect(enginesCreated).toBe(enginesBefore + 1);
    const { id: importedId } = db.prepare(`SELECT id FROM games WHERE source = 'chesscom'`).get() as { id: number };

    // Analyze at depth 16 meanwhile: it must not take the depth-14 result, and
    // it must not start a second engine while the depth-14 run is going.
    const deeper = analyzeRouter.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: user1Cookie },
      body: JSON.stringify({ game_id: importedId, depth: 16 }),
    });
    await new Promise((r) => setTimeout(r, 0));
    expect(enginesCreated).toBe(enginesBefore + 1);

    // Finish the depth-14 run (initial position + 4 plies).
    backgroundInitial.resolve(makeEval(backgroundInitial.fen));
    for (let ply = 1; ply <= 4; ply++) {
      const plyEval = await nextPendingEval();
      plyEval.resolve(makeEval(plyEval.fen));
      await new Promise((r) => setTimeout(r, 0));
    }
    await sync;

    // Then the request's own depth-16 run starts on a new engine.
    const deepInitial = await nextPendingEval();
    expect(enginesCreated).toBe(enginesBefore + 2);
    deepInitial.resolve(makeEval(deepInitial.fen));
    for (let ply = 1; ply <= 4; ply++) {
      const plyEval = await nextPendingEval();
      plyEval.resolve(makeEval(plyEval.fen));
      await new Promise((r) => setTimeout(r, 0));
    }

    const res = await deeper;
    expect(res.status).toBe(200);
    expect(db.prepare('SELECT depth FROM analyses WHERE game_id = ?').get(importedId)).toEqual({ depth: 16 });

    db.prepare('DELETE FROM games WHERE id = ?').run(importedId);
    db.prepare(`UPDATE profiles SET chesscom_username = NULL WHERE user_id = 1`).run();
  });
});
