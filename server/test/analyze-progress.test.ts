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

vi.mock('../src/chess/engine.js', () => ({
  createAnalysisEngine: () => ({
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

    // Initial position pre-eval (before ply loop starts)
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

    // Step through each of the 4 plies and assert monotonic progress
    for (let ply = 1; ply <= 4; ply++) {
      const plyEval = await nextPendingEval();
      plyEval.resolve(makeEval(plyEval.fen));
      await new Promise((r) => setTimeout(r, 0));

      if (ply < 4) {
        const mid = await getStatus(user1Cookie, `?game_id=${gameId}`);
        expect(mid.json).toEqual({
          analyzing: true,
          game_id: gameId,
          done: ply,
          total: 4,
          percent: Math.round((ply / 4) * 100),
        });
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
