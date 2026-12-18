// The background Chess.com sync analyzes its games on 20% of the configured
// Stockfish threads/hash (rounded, never below 1 thread / the 16 MB floor), so
// the sweep competes less with the engine people are waiting on. Every run the
// player watches keeps the full amount — the Analyze button and the automatic
// post-game analysis in ws/play.ts. This suite pins the scaling math
// (engineResources) and the wiring of both sides.

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Chess } from 'chess.js';
import type { EngineMultiEval } from '../src/chess/stockfish.js';

const dir = mkdtempSync(join(tmpdir(), 'patzer-bg-resources-'));
process.env.DB_PATH = join(dir, 'bg-resources.db');

// Every option an analysis sets on its engine, in order.
const engineOptions: Array<{ name: string; value: string | number }> = [];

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

// Keep the real engineResources — the scaling math under test — and stand in
// for the engine factory, so no Stockfish process is spawned.
vi.mock('../src/chess/engine.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/chess/engine.js')>()),
  createAnalysisEngine: () => ({
    kind: 'local',
    start: async () => {},
    setOption: async (name: string, value: string | number) => { engineOptions.push({ name, value }); },
    newGame: async () => {},
    quit: async () => {},
    evaluateMulti: async (fen: string) => makeEval(fen),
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
type EngineModule = typeof import('../src/chess/engine.js');
type Router = { request: (path: string, init?: RequestInit) => Response | Promise<Response> };

let db: DbModule['db'];
let analyzeRouter: Router;
let engineResources: EngineModule['engineResources'];
let user1Cookie: string;
let gameId: number;

// The host environment may already configure Stockfish (a Nix devshell exports
// both variables); every test that cares sets its own values and this restores
// the originals at the end.
const savedEnv = {
  threads: process.env.STOCKFISH_THREADS,
  hash: process.env.STOCKFISH_HASH,
};

beforeAll(async () => {
  ({ db } = await import('../src/db.js'));
  // Through the mock's importOriginal spread: the real engineResources, the
  // mocked createAnalysisEngine.
  ({ engineResources } = await import('../src/chess/engine.js'));
  const analyze = await import('../src/routes/analyze.js');
  analyzeRouter = analyze.default as Router;
  const { createSession, SESSION_COOKIE_NAME } = await import('../src/auth/sessions.js');
  db.prepare(`INSERT INTO users (id, username, password_hash, role) VALUES (1, 'dad', 'x', 'user')`).run();
  db.prepare(`INSERT INTO profiles (user_id, display_name) VALUES (1, 'Dad')`).run();
  const res = db.prepare(`INSERT INTO games (user_id, source, pgn, user_color, result) VALUES (1, 'imported', '1. e4 e5 2. Nf3 Nc6', 'white', '1-0')`).run();
  gameId = Number(res.lastInsertRowid);
  user1Cookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(createSession(1))}`;
});

afterAll(() => {
  if (savedEnv.threads === undefined) delete process.env.STOCKFISH_THREADS;
  else process.env.STOCKFISH_THREADS = savedEnv.threads;
  if (savedEnv.hash === undefined) delete process.env.STOCKFISH_HASH;
  else process.env.STOCKFISH_HASH = savedEnv.hash;
  try { db.close(); } catch { /* ignore */ }
  rmSync(dir, { recursive: true, force: true });
});

function resourceCalls(): Array<[string, string | number]> {
  return engineOptions
    .filter((o) => o.name === 'Threads' || o.name === 'Hash')
    .map(({ name, value }) => [name, value]);
}

describe('engineResources()', () => {
  beforeEach(() => {
    delete process.env.STOCKFISH_THREADS;
    delete process.env.STOCKFISH_HASH;
  });

  it('gives the foreground run the full configured amount', () => {
    expect(engineResources()).toEqual({ threads: 2, hashMb: 128 });
  });

  it('gives a background run a fifth of the defaults', () => {
    // 20% of 2 threads is 0.4 — under the floor, so it stays at exactly 1 CPU.
    // 20% of 128 MB is 25.6 MB, above the 16 MB floor.
    expect(engineResources({ background: true })).toEqual({ threads: 1, hashMb: 26 });
  });

  it('takes the hash default from the caller (single-position searches ask for 64)', () => {
    expect(engineResources({ defaultHashMb: 64 })).toEqual({ threads: 2, hashMb: 64 });
    // The env still wins over the caller's default.
    process.env.STOCKFISH_HASH = '512';
    expect(engineResources({ defaultHashMb: 64 })).toEqual({ threads: 2, hashMb: 512 });
  });

  it('scales a bigger configured amount, floors and ceilings intact', () => {
    process.env.STOCKFISH_THREADS = '8';
    process.env.STOCKFISH_HASH = '512';
    expect(engineResources()).toEqual({ threads: 8, hashMb: 512 });
    expect(engineResources({ background: true })).toEqual({ threads: 2, hashMb: 102 });
  });

  it('never drops a background run below 1 thread or the 16 MB floor', () => {
    process.env.STOCKFISH_THREADS = '2';
    process.env.STOCKFISH_HASH = '16'; // already the floor: 20% of it is still 16
    expect(engineResources({ background: true })).toEqual({ threads: 1, hashMb: 16 });
  });

  it('still respects the 16-thread ceiling', () => {
    process.env.STOCKFISH_THREADS = '100';
    expect(engineResources().threads).toBe(16);
    // 20% of the clamped 16 is 3.2 → 3, not 20% of the absurd configured 100.
    expect(engineResources({ background: true }).threads).toBe(3);
  });
});

describe('the runs themselves', () => {
  beforeEach(() => {
    // Pin the configuration so the expectations do not depend on the host.
    process.env.STOCKFISH_THREADS = '8';
    process.env.STOCKFISH_HASH = '512';
    engineOptions.length = 0;
  });

  it('the Chess.com sync sweep analyzes on 20% of the configuration', async () => {
    db.prepare(`UPDATE profiles SET chesscom_username = 'dadplays' WHERE user_id = 1`).run();
    const { syncOnce } = await import('../src/autoImport.js');

    await syncOnce();

    const { id: importedId } = db.prepare(`SELECT id FROM games WHERE source = 'chesscom'`).get() as { id: number };
    // The sweep really did analyze the imported game — just lean.
    expect(db.prepare('SELECT COUNT(*) AS n FROM analyses WHERE game_id = ?').get(importedId)).toEqual({ n: 1 });
    expect(resourceCalls()).toEqual([
      ['Threads', '2'],
      ['Hash', '102'],
    ]);

    db.prepare('DELETE FROM analyses WHERE game_id = ?').run(importedId);
    db.prepare('DELETE FROM games WHERE id = ?').run(importedId);
    db.prepare(`UPDATE profiles SET chesscom_username = NULL WHERE user_id = 1`).run();
  });

  it('the Analyze button still gets the full configuration', async () => {
    const res = await analyzeRouter.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: user1Cookie },
      body: JSON.stringify({ game_id: gameId, depth: 12 }),
    });
    expect(res.status).toBe(200);
    expect(resourceCalls()).toEqual([
      ['Threads', '8'],
      ['Hash', '512'],
    ]);
  });
});

// The player watches the post-game analysis' progress right after the game, so
// it must keep the full resources: endBotGame and endPvpGame in ws/play.ts call
// analyzePgn/analyzePgnFull without the background flag. Both are private to
// the module and a finished game only exists after a whole WebSocket session
// (e2e territory), so — the same way Game Review pins its withBusyRetry calls —
// the regression net is a scan of the source.
describe('the post-game analysis in ws/play.ts keeps full resources', () => {
  it('every analyzePgn/analyzePgnFull call there ends at onProgress — no flag', () => {
    const src = readFileSync(fileURLToPath(new URL('../src/ws/play.ts', import.meta.url)), 'utf8');
    const calls: string[] = [];
    const re = /\banalyzePgn(?:Full)?\s*\(/g;
    for (let m = re.exec(src); m; m = re.exec(src)) {
      // Take the whole call, parenthesis-balanced, so multi-line PvP calls work.
      let depth = 1;
      let end = m.index + m[0].length;
      while (end < src.length && depth > 0) {
        if (src[end] === '(') depth++;
        else if (src[end] === ')') depth--;
        end++;
      }
      calls.push(src.slice(m.index, end));
    }
    // endBotGame (the bot game) and endPvpGame (both rows of a PvP game).
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(call.replace(/\s+/g, '')).toMatch(/^analyzePgn(Full)?\(.*onProgress\)$/);
    }
  });
});
