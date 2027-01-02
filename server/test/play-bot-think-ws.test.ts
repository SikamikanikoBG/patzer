import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Chess } from 'chess.js';
import WebSocket from 'ws';
import type { EngineEval, EngineMultiEval, PlayEngine } from '../src/chess/stockfish.js';

// The think delay over the real socket: the move still arrives, the bot's clock
// pays for it, and a game that ends, restarts or closes while the bot is
// "thinking" never sees the old move land.

vi.setConfig({ testTimeout: 20_000 });

const dir = mkdtempSync(join(tmpdir(), 'patzer-bot-think-ws-'));
const USER = 1;
const BOT_MOVE = 'e7e5';

class FakeEngine implements PlayEngine {
  started = false;
  options: Record<string, string | number> = {};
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

  async evaluateMulti(_fen: string, depth: number): Promise<EngineMultiEval> {
    return {
      cp: 20, mate: null, bestMoveUci: BOT_MOVE, pv: [BOT_MOVE], depth,
      candidates: [{ cp: 20, mate: null, pv: [BOT_MOVE], multipv: 1 }],
    };
  }

  async bestMove() { this.bestMoveCalls++; return BOT_MOVE; }
}

type Message = Record<string, unknown> & { type: string };
interface Client {
  send(msg: Record<string, unknown>): void;
  next(type: string): Promise<Message>;
  wait(ms: number): Promise<void>;
  unread: Message[];
  close(): Promise<void>;
}

let server: Server;
let origin: string;
let headers: Record<string, string>;
let db: typeof import('../src/db.js')['db'];
let live: typeof import('../src/chess/liveBotGames.js');
let engines: FakeEngine[] = [];

function pgn(sans: string[]): string {
  const chess = new Chess();
  for (const san of sans) chess.move(san);
  return chess.pgn();
}

async function openClient(): Promise<Client> {
  const ws = new WebSocket(`${origin}/ws/play`, { headers });
  const unread: Message[] = [];
  ws.on('message', (raw) => { unread.push(JSON.parse(raw.toString()) as Message); });
  await once(ws, 'open');
  return {
    unread,
    send: (msg) => ws.send(JSON.stringify(msg)),
    next: async (type) => {
      for (;;) {
        const at = unread.findIndex((m) => m.type === type || m.type === 'error');
        if (at < 0) { await once(ws, 'message'); continue; }
        const [found] = unread.splice(at, 1);
        if (found!.type !== type) throw new Error(`waiting for ${type}, got ${JSON.stringify(found)}`);
        return found!;
      }
    },
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    close: async () => {
      if (ws.readyState === WebSocket.CLOSED) return;
      const closed = once(ws, 'close');
      ws.close();
      await closed;
    },
  };
}

async function withClient(talk: (client: Client) => Promise<void>): Promise<void> {
  const client = await openClient();
  try {
    await talk(client);
  } finally {
    await client.close();
  }
}

beforeAll(async () => {
  process.env.DB_PATH = join(dir, 'think.db');
  ({ db } = await import('../src/db.js'));
  live = await import('../src/chess/liveBotGames.js');
  const { attachPlayWebSocket } = await import('../src/ws/play.js');
  const { createSession, SESSION_COOKIE_NAME } = await import('../src/auth/sessions.js');

  db.prepare(`INSERT INTO users (id, username, password_hash, role) VALUES (?, 'player', 'x', 'user')`).run(USER);
  db.prepare(`INSERT INTO profiles (user_id, display_name) VALUES (?, 'player')`).run(USER);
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
  live.clearLiveBotGame(USER);
});

afterAll(async () => {
  if (server?.listening) await new Promise<void>((done) => server.close(() => done()));
  db?.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('bot think time over the socket', () => {
  it('waits a little, then plays, and charges that time to the bot clock', async () => {
    await withClient(async (client) => {
      client.send({ type: 'new_game', difficulty: 'medium', color: 'white', time_control: 'rapid' });
      expect(await client.next('game_started')).toMatchObject({
        time_control: 'rapid', whiteTimeMs: 600_000, blackTimeMs: 600_000,
      });

      const started = Date.now();
      client.send({ type: 'move', uci: 'e2e4' });
      expect(await client.next('move_made')).toMatchObject({ by: 'user', uci: 'e2e4' });
      const reply = await client.next('move_made');
      const took = Date.now() - started;

      expect(reply).toMatchObject({ by: 'engine', uci: BOT_MOVE });
      expect(took).toBeGreaterThanOrEqual(500);
      expect(took).toBeLessThanOrEqual(3500);
      const blackMs = Number(reply.blackTimeMs);
      expect(blackMs).toBeLessThanOrEqual(600_000 - 500);
      expect(blackMs).toBeGreaterThan(600_000 - 4000);
    });
  });

  it('does not let the clock kill the bot when very little time is left', async () => {
    live.persistLiveBotGame({
      user_id: USER, difficulty: 'medium', user_color: 'white', tcKey: 'bullet',
      pgn: pgn(['d4']), whiteTimeMs: 60_000, blackTimeMs: 800, lastMoveAt: Date.now(),
    });
    await withClient(async (client) => {
      client.send({ type: 'resume' });
      expect(await client.next('game_started')).toMatchObject({ resumed: true, time_control: 'bullet' });
      const reply = await client.next('move_made');
      expect(reply).toMatchObject({ by: 'engine', uci: BOT_MOVE });
      expect(Number(reply.blackTimeMs)).toBeGreaterThan(0);
      expect(client.unread.some((m) => m.type === 'game_over')).toBe(false);
    });
  });

  it('never plays the old move after a new game starts', async () => {
    await withClient(async (client) => {
      client.send({ type: 'new_game', difficulty: 'medium', color: 'white', time_control: 'rapid' });
      await client.next('game_started');
      client.send({ type: 'move', uci: 'e2e4' });
      await client.next('move_made');

      client.send({ type: 'new_game', difficulty: 'medium', color: 'white', time_control: 'rapid' });
      await client.next('game_started');
      await client.wait(1700);

      expect(client.unread.some((m) => m.type === 'move_made' && m.by === 'engine')).toBe(false);
    });
  });

  it('never plays the old move after resigning', async () => {
    await withClient(async (client) => {
      client.send({ type: 'new_game', difficulty: 'medium', color: 'white', time_control: 'rapid' });
      await client.next('game_started');
      client.send({ type: 'move', uci: 'e2e4' });
      await client.next('move_made');

      client.send({ type: 'resign' });
      expect(await client.next('game_over')).toMatchObject({ result: '0-1', reason: 'resignation' });
      await client.wait(1700);

      expect(client.unread.some((m) => m.type === 'move_made' && m.by === 'engine')).toBe(false);
    });
  });

  it('never plays the old move after the tab closes mid-think', async () => {
    const client = await openClient();
    client.send({ type: 'new_game', difficulty: 'medium', color: 'white', time_control: 'rapid' });
    await client.next('game_started');
    client.send({ type: 'move', uci: 'e2e4' });
    await client.next('move_made');
    await client.close();
    await new Promise((resolve) => setTimeout(resolve, 1700));

    const row = live.loadLiveBotGame(USER);
    expect(row).not.toBeNull();
    const saved = new Chess();
    saved.loadPgn(row!.pgn, { strict: false });
    expect(saved.history()).toEqual(['e4']);
  });
});
