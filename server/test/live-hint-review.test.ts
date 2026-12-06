import { afterAll, beforeAll, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { getRequestListener } from '@hono/node-server';
import { Hono } from 'hono';
import WebSocket from 'ws';

// A live hint the player saw is saved with the game, so Game Review can show
// it on that move's card. The fake engine suggests e2e4 for a depth-12 hint
// and never moves for the bot, so each game stays on White's first move.

const dir = mkdtempSync(join(tmpdir(), 'patzer-live-hint-review-'));
let server: Server;
let url: string;
let headers: Record<string, string>;
let readLiveRow: () => string | undefined;
let closeDb: () => void;
let stopEngines: () => void;

beforeAll(async () => {
  process.env.DB_PATH = join(dir, 'hints.db');
  process.env.STOCKFISH_PATH = resolve(import.meta.dirname, 'fixtures/fake-engine.mjs');
  process.env.FAKE_ENGINE_MODE = 'configurable-hint';
  const { attachPlayWebSocket } = await import('../src/ws/play.js');
  const { default: setup } = await import('../src/routes/setup.js');
  const { default: games } = await import('../src/routes/games.js');
  const { db } = await import('../src/db.js');
  const { terminateAllActiveEngines } = await import('../src/chess/stockfish.js');
  readLiveRow = () => db.prepare('SELECT live_hints_json FROM live_bot_games').pluck().get() as string | undefined;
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

async function hintsOfSavedGame(player: Awaited<ReturnType<typeof connect>>) {
  player.send('resign');
  const { game_id } = await player.receive('game_over');
  await player.close();
  const response = await fetch(`${url}/games/${game_id}`, { headers });
  return ((await response.json()) as { live_hints: unknown }).live_hints;
}

it('saves a shown hint with its move, through a reconnect, for Game Review', async () => {
  let player = await connect();
  player.send('new_game', { difficulty: 'kid', color: 'white' });
  await player.receive('game_started');
  player.send('request_hint', { request_id: 1 });
  const hint = await player.receive('hint');
  expect(hint).toMatchObject({ request_id: 1, best_uci: 'e2e4', best_san: 'e4', hint_id: expect.any(Number) });

  player.send('hint_shown', { hint_id: hint.hint_id });
  await expect.poll(readLiveRow).toBe(JSON.stringify({ 1: { uci: 'e2e4', san: 'e4' } }));

  // The tab closes and comes back: the shown hint survives the resume.
  await player.close();
  player = await connect();
  player.send('resume');
  await player.receive('game_started');
  player.send('move', { uci: 'e2e4' });
  await player.receive('move_made');

  expect(await hintsOfSavedGame(player)).toEqual({ 1: { uci: 'e2e4', san: 'e4' } });
});

it('ignores hints the page never showed, stale ids, and a hint for the turn left unplayed', async () => {
  let player = await connect();
  player.send('new_game', { difficulty: 'kid', color: 'white' });
  await player.receive('game_started');
  player.send('request_hint', { request_id: 1 });
  const unseen = await player.receive('hint');
  player.send('hint_shown', { hint_id: Number(unseen.hint_id) + 1000 });
  player.send('move', { uci: 'd2d4' });
  await player.receive('move_made');
  // Shown only after the move: the hint was for a position that is gone.
  player.send('hint_shown', { hint_id: unseen.hint_id });
  expect(await hintsOfSavedGame(player)).toEqual({});

  player = await connect();
  player.send('new_game', { difficulty: 'kid', color: 'white' });
  await player.receive('game_started');
  player.send('request_hint', { request_id: 2 });
  const shown = await player.receive('hint');
  player.send('hint_shown', { hint_id: shown.hint_id });
  await expect.poll(readLiveRow).toContain('e2e4');
  // Resigning before moving leaves no move card for that hint.
  expect(await hintsOfSavedGame(player)).toEqual({});
});
