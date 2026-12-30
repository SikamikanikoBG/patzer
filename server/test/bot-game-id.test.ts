import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { getRequestListener } from '@hono/node-server';
import { Hono } from 'hono';
import { Chess } from 'chess.js';
import WebSocket from 'ws';

// A finished game against a named bot (Play → Bots) saves which bot it was
// against in `games.bot_id`, so the crowns can be read later. The plain engine
// and a scouted player's clone leave it NULL. The fake engine never moves for
// the bot, so every game is resigned on White's first move.

const dir = mkdtempSync(join(tmpdir(), 'patzer-bot-game-id-'));
let server: Server;
let url: string;
let headers: Record<string, string>;
let closeDb: () => void;
let stopEngines: () => void;
let db: typeof import('../src/db.js')['db'];
let scout: typeof import('../src/scout/model.js');
let store: typeof import('../src/scout/store.js');

function pgn(sans: string[]): string {
  const chess = new Chess();
  for (const san of sans) chess.move(san);
  return chess.pgn();
}

beforeAll(async () => {
  process.env.DB_PATH = join(dir, 'botid.db');
  process.env.STOCKFISH_PATH = resolve(import.meta.dirname, 'fixtures/fake-engine.mjs');
  process.env.FAKE_ENGINE_MODE = 'configurable-hint';
  const { attachPlayWebSocket } = await import('../src/ws/play.js');
  const { default: setup } = await import('../src/routes/setup.js');
  const { default: games } = await import('../src/routes/games.js');
  ({ db } = await import('../src/db.js'));
  const { terminateAllActiveEngines } = await import('../src/chess/stockfish.js');
  scout = await import('../src/scout/model.js');
  store = await import('../src/scout/store.js');
  closeDb = () => db.close();
  stopEngines = terminateAllActiveEngines;
  const app = new Hono();
  app.route('/', setup);
  app.route('/games', games);
  server = createServer(getRequestListener(app.fetch));
  attachPlayWebSocket(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected a TCP server');
  url = `http://127.0.0.1:${address.port}`;
  const response = await fetch(`${url}/init`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'player', password: 'practice-password', display_name: 'Practice Player' }),
  });
  expect(response.status).toBe(200);
  headers = { Cookie: response.headers.get('set-cookie')!.split(';')[0]!, 'Content-Type': 'application/json' };
});

afterAll(async () => {
  if (server?.listening) await new Promise<void>((done) => server.close(() => done()));
  stopEngines?.();
  closeDb?.();
  rmSync(dir, { recursive: true, force: true });
});

async function connect() {
  const ws = new WebSocket(`${url.replace('http:', 'ws:')}/ws/play`, { headers });
  const inbox: Record<string, unknown>[] = [];
  const waiters: (() => void)[] = [];
  ws.on('message', (raw) => {
    inbox.push(JSON.parse(raw.toString()) as Record<string, unknown>);
    waiters.splice(0).forEach((wake) => wake());
  });
  await once(ws, 'open');
  return {
    send: (type: string, data: Record<string, unknown> = {}) => ws.send(JSON.stringify({ type, ...data })),
    async receive(type: string): Promise<Record<string, unknown>> {
      for (;;) {
        const i = inbox.findIndex((m) => m.type === type);
        if (i >= 0) return inbox.splice(i, 1)[0]!;
        await new Promise<void>((wake) => waiters.push(wake));
      }
    },
    async close() {
      const closed = once(ws, 'close');
      ws.close();
      await closed;
    },
  };
}

/** Start a bot game, resign at once and return the bot_id stamped on the saved game. */
async function botIdOfResignedGame(start: Record<string, unknown>): Promise<string | null> {
  const player = await connect();
  player.send('new_game', { color: 'white', ...start });
  await player.receive('game_started');
  player.send('resign');
  const { game_id } = await player.receive('game_over');
  await player.close();
  return db.prepare('SELECT bot_id FROM games WHERE id = ?').pluck().get(game_id) as string | null;
}

describe('the bot a saved game was against', () => {
  it('is saved for a named bot', async () => {
    expect(await botIdOfResignedGame({ difficulty: 'bot-kiki' })).toBe('bot-kiki');
  });

  it('is left NULL for the plain engine', async () => {
    expect(await botIdOfResignedGame({ difficulty: 'kid' })).toBeNull();
  });

  it('is left NULL for a scouted player\'s clone, even with a bot selected', async () => {
    const model = scout.buildModel([1, 2, 3].map((day) => ({
      pgn: pgn(['e4', 'c5', 'Nf3', 'd6']), color: 'black' as const, score: 1, rating: 1800,
      timeClass: 'blitz', endTime: `2026-01-0${day}T12:00:00Z`,
    })));
    const modelId = store.upsertModel(1, 'lichess', 'Sicilian', model);
    expect(await botIdOfResignedGame({ difficulty: 'bot-kiki', opponent_model: modelId })).toBeNull();
  });
});
