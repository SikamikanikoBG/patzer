import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';

// AUTH_MODE=none: a single-person install with sign-in turned off. The setup
// wizard still creates the admin; after that every request, with or without a
// cookie, is that admin.
const dir = mkdtempSync(join(tmpdir(), 'patzer-auth-none-'));
process.env.DB_PATH = join(dir, 'none.db');
process.env.AUTH_MODE = 'none';
delete process.env.OIDC_ISSUER;
delete process.env.OIDC_CLIENT_ID;

type Router = { request: (path: string, init?: RequestInit) => Response | Promise<Response> };
let db: typeof import('../src/db.js')['db'];
let sessions: typeof import('../src/auth/sessions.js');
let auth: Router;
let setup: Router;
let app: Hono;

beforeAll(async () => {
  ({ db } = await import('../src/db.js'));
  sessions = await import('../src/auth/sessions.js');
  auth = (await import('../src/routes/auth.js')).default;
  setup = (await import('../src/routes/setup.js')).default;
  const { requireAuth, requireAdmin } = await import('../src/auth/middleware.js');
  app = new Hono();
  app.get('/user', requireAuth, (c) => c.json({ id: c.get('user').id }));
  app.get('/admin', requireAdmin, (c) => c.json({ id: c.get('user').id }));
});

afterAll(() => {
  try { db.close(); } catch { /* ignore */ }
  rmSync(dir, { recursive: true, force: true });
  delete process.env.AUTH_MODE;
});

describe('AUTH_MODE=none', () => {
  it('before the wizard there is nobody to be, so nothing is open', async () => {
    expect(await (await setup.request('/status')).json()).toEqual({ setup_required: true });
    expect(await (await auth.request('/me')).json()).toEqual({ user: null });
    expect((await app.request('/user')).status).toBe(401);
  });

  it('the setup wizard creates the admin as usual', async () => {
    const res = await setup.request('/init', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'owner', password: 'correct horse battery', display_name: 'Owner', language: 'fr' }),
    });
    expect(res.status).toBe(200);
  });

  it('then every request is that admin, without a cookie', async () => {
    const me = (await (await auth.request('/me')).json()) as { user: { username: string; role: string; profile: { language: string } } };
    expect(me.user).toMatchObject({ username: 'owner', role: 'admin', profile: { language: 'fr' } });
    expect((await app.request('/user')).status).toBe(200);
    expect((await app.request('/admin')).status).toBe(200);
  });

  it('the WebSockets resolve the same admin (they call lookupUser with whatever cookie they got)', () => {
    expect(sessions.lookupUser(undefined)?.username).toBe('owner');
    expect(sessions.lookupUser('not.a-valid-cookie')?.username).toBe('owner');
  });

  it('is always the oldest admin, never a later account', () => {
    db.prepare(`INSERT INTO users (id, username, password_hash, role) VALUES (50, 'kid', 'x', 'user')`).run();
    db.prepare(`INSERT INTO profiles (user_id, display_name) VALUES (50, 'Kid')`).run();
    db.prepare(`INSERT INTO users (id, username, password_hash, role) VALUES (60, 'second_admin', 'x', 'admin')`).run();
    db.prepare(`INSERT INTO profiles (user_id, display_name) VALUES (60, 'Second')`).run();
    const kidSession = sessions.createSession(50);
    expect(sessions.lookupUser(kidSession)?.username).toBe('owner');
  });

  it('tells the web app, so it can hide "Log out"', async () => {
    expect(await (await auth.request('/config')).json()).toMatchObject({ auth_disabled: true });
  });
});

// With no cookie needed, a WebSocket handshake from any website would be the
// admin (cross-site WebSocket hijacking). Only this server's own Origin passes.
describe('AUTH_MODE=none WebSocket handshakes', () => {
  let server: Server;
  let port: number;

  beforeAll(async () => {
    const { attachLobbyWebSocket } = await import('../src/ws/lobby.js');
    const { attachPlayWebSocket } = await import('../src/ws/play.js');
    server = createServer();
    attachLobbyWebSocket(server);
    attachPlayWebSocket(server);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
  });

  // 'open', or the HTTP status the handshake was refused with.
  function handshake(path: string, origin?: string): Promise<'open' | number> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, origin ? { origin } : {});
      ws.on('open', () => { ws.terminate(); resolve('open'); });
      ws.on('unexpected-response', (_req, res) => { resolve(res.statusCode ?? 0); ws.terminate(); });
      ws.on('error', (err) => reject(err));
    });
  }

  it.each(['/ws/lobby', '/ws/play'])('accepts %s from the page this server serves', async (path) => {
    expect(await handshake(path, `http://127.0.0.1:${port}`)).toBe('open');
  });

  it.each(['/ws/lobby', '/ws/play'])('refuses %s from another website', async (path) => {
    expect(await handshake(path, 'https://evil.example')).toBe(403);
  });

  it('refuses a look-alike host on another port, and a missing Origin', async () => {
    expect(await handshake('/ws/lobby', `http://127.0.0.1:${port + 1}`)).toBe(403);
    expect(await handshake('/ws/lobby')).toBe(403);
  });

  it('accepts the public base URL, where a reverse proxy makes Host differ', async () => {
    expect(await handshake('/ws/lobby', 'https://chess.example.com')).toBe(403);
    db.prepare(`INSERT INTO settings (key, value) VALUES ('public_base_url', 'https://chess.example.com')`).run();
    expect(await handshake('/ws/lobby', 'https://chess.example.com')).toBe('open');
  });
});
