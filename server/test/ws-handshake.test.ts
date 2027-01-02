import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { connect, type AddressInfo, type Socket } from 'node:net';
import WebSocket from 'ws';

// A WebSocket handshake runs outside Hono, where an exception ends the whole
// server. An uncaught one fails this file, so every case here is also a check
// that nothing escapes.
const dir = mkdtempSync(join(tmpdir(), 'patzer-ws-'));
process.env.DB_PATH = join(dir, 'ws.db');
const server = createServer((_req, res) => res.end('ok'));
let db: typeof import('../src/db.js')['db'];
let auth: typeof import('../src/routes/auth.js')['default'];
let cookie: string;
let port: number;

beforeAll(async () => {
  ({ db } = await import('../src/db.js'));
  auth = (await import('../src/routes/auth.js')).default;
  const { createSession, SESSION_COOKIE_NAME } = await import('../src/auth/sessions.js');
  const id = Number(db.prepare("INSERT INTO users (username, password_hash, role) VALUES ('ann', 'x', 'user')").run().lastInsertRowid);
  db.prepare("INSERT INTO profiles (user_id, display_name) VALUES (?, 'Ann')").run(id);
  cookie = `${SESSION_COOKIE_NAME}=${createSession(id)}`;
  (await import('../src/ws/handshake.js')).guardUpgrades(server);
  (await import('../src/ws/play.js')).attachPlayWebSocket(server);
  (await import('../src/ws/lobby.js')).attachLobbyWebSocket(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const alive = async () => expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe('ok');

/** The status a handshake is answered with. */
const handshake = (path: string, sent: string) => new Promise<number>((resolve, reject) => {
  const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, { headers: { Cookie: sent } });
  ws.on('open', () => { ws.terminate(); resolve(101); });
  ws.on('unexpected-response', (_req, res) => { res.destroy(); resolve(res.statusCode!); });
  ws.on('error', reject);
});

const player = async () => {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/play`, { headers: { Cookie: cookie } });
  ws.on('error', () => { /* cut off on purpose */ });
  await new Promise((r) => ws.once('message', r)); // hello
  return ws;
};

describe('a WebSocket handshake', () => {
  it.each(['/ws/play', '/ws/lobby'])('%s: lets a signed-in player in and nobody else', async (path) => {
    expect(await handshake(path, cookie)).toBe(101);
    expect(await handshake(path, `other=%; ${cookie}`)).toBe(101); // another app's cookie on the same host
    expect(await handshake(path, 'a=%')).toBe(401);
    expect(await handshake(path, 'chess_session=%')).toBe(401);
    expect(await handshake(path, `chess_session=x.${'z'.repeat(64)}`)).toBe(401); // as long as a signature, not hex
    await alive();
  });

  it('turns away an address nothing listens on, also when the caller has gone', async () => {
    expect(await handshake('/ws/other', cookie)).toBe(404);
    for (let i = 0; i < 10; i++) {
      const s: Socket = connect(port, '127.0.0.1');
      s.on('error', () => { /* reset on purpose */ });
      await new Promise((r) => s.once('connect', r));
      s.write('GET /ws/other HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n');
      if (i % 2) await pause(10);
      s.resetAndDestroy();
    }
    await pause(100);
    await alive();
  });
});

describe('what a signed-in player sends', () => {
  it('ignores messages that are no messages', async () => {
    const ws = await player();
    for (const m of ['null', '1', '"x"', '{', '[]', '{"type":null}']) ws.send(m);
    await pause(100);
    expect(ws.readyState).toBe(WebSocket.OPEN);
    ws.terminate();
    await alive();
  });

  it('hangs up on a broken frame and on one that is far too long', async () => {
    const broken = await player();
    (broken as unknown as { _socket: Socket })._socket.write(Buffer.from([0xff, 0xff, 0, 0, 0, 0]));
    await new Promise((r) => broken.once('close', r));
    const long = await player();
    long.send('x'.repeat(100_000));
    await new Promise((r) => long.once('close', r));
    await alive();
  });
});

describe('signing in', () => {
  const login = (username: string, password: string) => auth.request('/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password }),
  });
  it('refuses a name or password too long to be one before remembering it', async () => {
    for (let i = 0; i < 12; i++) expect((await login(`${i}${'a'.repeat(500)}`, 'x')).status).toBe(400);
    expect((await login('bob', 'x'.repeat(2000))).status).toBe(400);
    expect((await login('bob', 'x')).status).toBe(401); // not limited by any of those
  });
});
