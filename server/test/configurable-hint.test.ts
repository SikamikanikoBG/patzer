import { afterAll, beforeAll, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { getRequestListener } from '@hono/node-server';
import { Hono } from 'hono';
import WebSocket from 'ws';

const dir = mkdtempSync(join(tmpdir(), 'patzer-configurable-hint-'));
let server: Server;
let url: string;
let headers: Record<string, string>;
let closeDb: () => void;
let stopEngines: () => void;

beforeAll(async () => {
  process.env.DB_PATH = join(dir, 'hints.db');
  process.env.STOCKFISH_PATH = resolve(import.meta.dirname, 'fixtures/fake-engine.mjs');
  process.env.FAKE_ENGINE_MODE = 'configurable-hint';
  const { attachPlayWebSocket } = await import('../src/ws/play.js');
  const { default: setup } = await import('../src/routes/setup.js');
  const { default: settings } = await import('../src/routes/settings.js');
  const { db } = await import('../src/db.js');
  const { terminateAllActiveEngines } = await import('../src/chess/stockfish.js');
  closeDb = () => db.close();
  stopEngines = terminateAllActiveEngines;
  const app = new Hono();
  app.route('/', setup);
  app.route('/settings', settings);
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

it('tests draft limits without saving and uses the saved limit for the next bot hint', async () => {
  const profileUrl = `${url}/settings/profile`;
  const testUrl = `${url}/settings/hint-test`;
  const timed = { hint_mode: 'time', hint_duration_ms: 1200 };
  const benchmark = await fetch(testUrl, { method: 'POST', headers, body: JSON.stringify(timed) });
  expect(benchmark.status).toBe(200);
  expect(await benchmark.json()).toMatchObject({ depth: 19, elapsed_ms: expect.any(Number), line_plies: 2 });
  const profile = await fetch(profileUrl, { headers });
  expect(await profile.json()).toMatchObject({ profile: { hint_mode: 'depth', hint_depth: 12 } });
  const invalid = await fetch(testUrl, { method: 'POST', headers, body: JSON.stringify({ ...timed, hint_duration_ms: 5001 }) });
  expect(invalid.status).toBe(400);

  const ws = new WebSocket(`${url.replace('http:', 'ws:')}/ws/play`, { headers });
  const sendAndReceive = async (payload: Record<string, unknown>) => {
    const message = once(ws, 'message');
    ws.send(JSON.stringify(payload));
    const [reply] = await message;
    return JSON.parse(reply.toString()) as Record<string, unknown>;
  };
  try {
    await once(ws, 'message');
    expect(await sendAndReceive({ type: 'new_game', color: 'white', difficulty: 'kid' })).toMatchObject({ type: 'game_started' });
    expect(await sendAndReceive({ type: 'request_hint', request_id: 1 })).toMatchObject({ type: 'hint', request_id: 1, best_san: 'e4' });

    expect((await fetch(profileUrl, { method: 'PATCH', headers, body: JSON.stringify(timed) })).status).toBe(200);
    expect(await sendAndReceive({ type: 'request_hint', request_id: 2 })).toMatchObject({ request_id: 2, best_san: 'd4' });

    const deeper = { hint_mode: 'depth', hint_depth: 20 };
    expect((await fetch(profileUrl, { method: 'PATCH', headers, body: JSON.stringify(deeper) })).status).toBe(200);
    expect(await sendAndReceive({ type: 'request_hint', request_id: 3 })).toMatchObject({ request_id: 3, best_san: 'Nf3' });
  } finally {
    const closed = once(ws, 'close');
    ws.close();
    await closed;
  }
});
