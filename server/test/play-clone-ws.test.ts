import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Chess } from 'chess.js';
import WebSocket from 'ws';
import type { EngineEval, EngineMultiEval, PlayEngine } from '../src/chess/stockfish.js';

// Everything from src that is more than a type is imported in beforeAll: the
// config reads DB_PATH as soon as it loads, and would open the real database.

// A scouted player's clone, played over the real socket on a fake engine:
// what reaches the board has to be the move picked their way, not the
// engine's first choice.

const dir = mkdtempSync(join(tmpdir(), 'patzer-clone-ws-'));
const USER = 1;
const FRIEND = 2;
const RATING = 1800; // above 1300 a clone never plays a random move

// The fake's own favourite is not among its candidates, and the other
// candidate walks into mate, so only pickHumanMove ends up on e7e5.
const ENGINE_BEST = 'a7a6';
const HUMAN_PICK = 'e7e5';
const PLAIN_BOT_MOVE = 'g8f6';

class FakeEngine implements PlayEngine {
  started = false;
  options: Record<string, string | number> = {};
  multiCalls: { fen: string; depth: number; n: number }[] = [];
  bestMoveCalls = 0;

  async start() { this.started = true; }
  async setOption(name: string, value: string | number) { this.options[name] = value; }
  async newGame() { /* nothing to reset */ }
  isReady() { return this.started; }
  async quit() { this.started = false; }
  killNow() { this.started = false; }

  async evaluate(): Promise<EngineEval> {
    return { cp: 20, mate: null, bestMoveUci: 'e2e4', pv: ['e2e4'], depth: 1 };
  }

  async evaluateMulti(fen: string, depth: number, n: number): Promise<EngineMultiEval> {
    this.multiCalls.push({ fen, depth, n });
    return {
      cp: 20, mate: null, bestMoveUci: ENGINE_BEST, pv: [ENGINE_BEST], depth,
      candidates: [
        { cp: 20, mate: null, pv: [HUMAN_PICK], multipv: 1 },
        { cp: null, mate: -1, pv: ['f7f6'], multipv: 2 },
      ],
    };
  }

  async bestMove() { this.bestMoveCalls++; return PLAIN_BOT_MOVE; }
}

type Message = Record<string, unknown> & { type: string };

let server: Server;
let origin: string;
let headers: Record<string, string>;
let db: typeof import('../src/db.js')['db'];
let live: typeof import('../src/chess/liveBotGames.js');
let store: typeof import('../src/scout/store.js');
let scout: typeof import('../src/scout/model.js');
let createPvpGamePair: typeof import('../src/chess/pvpGames.js')['createPvpGamePair'];
let modelId: number;
let engines: FakeEngine[] = [];

function pgn(sans: string[]): string {
  const chess = new Chess();
  for (const san of sans) chess.move(san);
  return chess.pgn();
}

/** Someone who always answers 1.e4 with the Sicilian and never met 1.d4. */
function scoutSicilianPlayer(): number {
  const model = scout.buildModel([1, 2, 3].map((day) => ({
    pgn: pgn(['e4', 'c5', 'Nf3', 'd6']), color: 'black' as const, score: 1, rating: RATING,
    timeClass: 'blitz', endTime: `2026-01-0${day}T12:00:00Z`,
  })));
  return store.upsertModel(USER, 'lichess', 'Sicilian', model);
}

/** Run one conversation; `next` waits for the first unread message of a type. */
async function withSocket(
  query: string,
  talk: (send: (msg: Record<string, unknown>) => void, next: (type: string) => Promise<Message>) => Promise<void>,
): Promise<void> {
  const ws = new WebSocket(`${origin}/ws/play${query}`, { headers });
  const unread: Message[] = [];
  ws.on('message', (raw) => { unread.push(JSON.parse(raw.toString()) as Message); });
  const next = async (type: string): Promise<Message> => {
    for (;;) {
      const at = unread.findIndex((m) => m.type === type || m.type === 'error');
      if (at < 0) { await once(ws, 'message'); continue; }
      const [found] = unread.splice(at, 1);
      if (found!.type !== type) throw new Error(`waiting for ${type}, got ${JSON.stringify(found)}`);
      return found!;
    }
  };
  try {
    await once(ws, 'open');
    await talk((msg) => ws.send(JSON.stringify(msg)), next);
  } finally {
    const closed = once(ws, 'close');
    ws.close();
    await closed;
  }
}

beforeAll(async () => {
  process.env.DB_PATH = join(dir, 'clone.db');
  ({ db } = await import('../src/db.js'));
  live = await import('../src/chess/liveBotGames.js');
  store = await import('../src/scout/store.js');
  scout = await import('../src/scout/model.js');
  ({ createPvpGamePair } = await import('../src/chess/pvpGames.js'));
  const { attachPlayWebSocket } = await import('../src/ws/play.js');
  const { createSession, SESSION_COOKIE_NAME } = await import('../src/auth/sessions.js');

  for (const [id, name] of [[USER, 'player'], [FRIEND, 'friend']] as const) {
    db.prepare(`INSERT INTO users (id, username, password_hash, role) VALUES (?, ?, 'x', 'user')`).run(id, name);
    db.prepare(`INSERT INTO profiles (user_id, display_name) VALUES (?, ?)`).run(id, name);
  }
  headers = { Cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(createSession(USER))}` };

  server = createServer();
  attachPlayWebSocket(server, () => {
    const engine = new FakeEngine();
    engines.push(engine);
    return engine;
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected a TCP server');
  origin = `ws://127.0.0.1:${address.port}`;
});

beforeEach(() => {
  engines = [];
  modelId = scoutSicilianPlayer();
});

afterAll(async () => {
  if (server?.listening) await new Promise<void>((done) => server.close(() => done()));
  db?.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('playing a scouted player over the socket', () => {
  it('plays the move picked their way once the game leaves their book', async () => {
    await withSocket('', async (send, next) => {
      send({ type: 'new_game', color: 'white', opponent_model: modelId });
      expect(await next('game_started')).toMatchObject({ clone: { id: modelId, username: 'Sicilian', rating: RATING } });

      send({ type: 'move', uci: 'd2d4' });
      expect(await next('move_made')).toMatchObject({ by: 'user', uci: 'd2d4' });
      expect(await next('move_made')).toMatchObject({ by: 'engine', uci: HUMAN_PICK, san: 'e5', book: null });
    });

    const engine = engines[0]!;
    const afterD4 = new Chess();
    afterD4.move('d4');
    expect(engine.multiCalls).toEqual([{ fen: afterD4.fen(), depth: scout.cloneDepth(RATING), n: 5 }]);
    expect(engine.bestMoveCalls).toBe(0);
    // It weakens itself by what it picks, so the search is at full strength.
    expect(engine.options.UCI_LimitStrength).toBe('false');
    // The move is part of the saved game, not only of the message.
    expect(live.loadLiveBotGame(USER)).toMatchObject({ pgn: expect.stringContaining('1. d4 e5'), opponent_model_id: modelId });
  });

  it('answers from their book without asking the engine', async () => {
    await withSocket('', async (send, next) => {
      send({ type: 'new_game', color: 'white', opponent_model: modelId });
      await next('game_started');
      send({ type: 'move', uci: 'e2e4' });
      await next('move_made');
      expect(await next('move_made')).toMatchObject({ by: 'engine', uci: 'c7c5', book: { games: 3, total: 3 } });
    });
    expect(engines[0]!.multiCalls).toEqual([]);
  });

  /** You moved and closed the tab before the answer came. */
  function leaveAfterD4(): void {
    live.persistLiveBotGame({
      user_id: USER, difficulty: 'medium', user_color: 'white', tcKey: 'untimed', pgn: pgn(['d4']),
      whiteTimeMs: 0, blackTimeMs: 0, lastMoveAt: Date.now(), opponentModelId: modelId,
    });
  }

  it('is still that player after a resume', async () => {
    leaveAfterD4();
    await withSocket('', async (send, next) => {
      send({ type: 'resume' });
      expect(await next('game_started')).toMatchObject({ resumed: true, history: ['d4'], clone: { id: modelId } });
      expect(await next('move_made')).toMatchObject({ by: 'engine', uci: HUMAN_PICK, book: null });
    });
    expect(engines).toHaveLength(1);
    expect(engines[0]!.options.UCI_LimitStrength).toBe('false');
  });

  it('goes on against the plain bot when the scouted player was deleted', async () => {
    leaveAfterD4();
    store.deleteModel(USER, modelId);
    await withSocket('', async (send, next) => {
      send({ type: 'resume' });
      expect(await next('game_started')).toMatchObject({ resumed: true, clone: null });
      expect(await next('move_made')).toMatchObject({ by: 'engine', uci: PLAIN_BOT_MOVE });
    });
    expect(engines[0]!.multiCalls).toEqual([]);
    expect(engines[0]!.options.UCI_LimitStrength).toBe('true');
  });
});

describe('the other engines of the play socket', () => {
  it('come from the same factory in a bot game: hint and move preview', async () => {
    await withSocket('', async (send, next) => {
      send({ type: 'new_game', color: 'white', opponent_model: modelId });
      await next('game_started');
      send({ type: 'request_hint', request_id: 1 });
      expect(await next('hint')).toMatchObject({ request_id: 1, best_san: 'e4' });
      expect(engines).toHaveLength(2);
      send({ type: 'preview_move', uci: 'e2e4' });
      expect(await next('preview_result')).toMatchObject({ ok: true, best_uci: 'e2e4' });
      expect(engines).toHaveLength(3);
    });
  });

  it('come from the same factory in a game against a friend', async () => {
    const { whiteGameId } = createPvpGamePair({
      externalId: 'pvp-factory', whiteUserId: USER, blackUserId: FRIEND,
      whiteName: 'player', blackName: 'friend', timeControl: 'untimed',
    });
    await withSocket(`?game=${whiteGameId}`, async (send, next) => {
      await next('pvp_hello');
      send({ type: 'preview_move', uci: 'e2e4' });
      expect(await next('preview_result')).toMatchObject({ ok: true, best_uci: 'e2e4' });
    });
    expect(engines).toHaveLength(1);
  });
});
