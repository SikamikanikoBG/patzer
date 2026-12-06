import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { getRequestListener } from '@hono/node-server';
import { createServer, request as httpRequest } from 'node:http';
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

// One real HTTP server for the whole file, listening before the config is
// loaded so its own address can be on the host list, as an operator's
// ALLOWED_HOSTS=192.168.1.10:8800 would be.
const server = createServer();
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const port = (server.address() as AddressInfo).port;
const self = `127.0.0.1:${port}`;
process.env.ALLOWED_HOSTS = `${self}, Chess.LAN`;
process.env.PUBLIC_BASE_URL = 'https://chess.example.com/';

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

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  try { db.close(); } catch { /* ignore */ }
  rmSync(dir, { recursive: true, force: true });
  for (const k of ['AUTH_MODE', 'ALLOWED_HOSTS', 'PUBLIC_BASE_URL']) delete process.env[k];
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
// admin (cross-site WebSocket hijacking), and a website that rebinds its own
// name to this server's address would be the admin over plain HTTP too (DNS
// rebinding). Only the hosts the operator listed get an answer.
describe('AUTH_MODE=none host and origin checks', () => {
  beforeAll(async () => {
    const { attachLobbyWebSocket } = await import('../src/ws/lobby.js');
    const { attachPlayWebSocket } = await import('../src/ws/play.js');
    const { hostGuard } = await import('../src/auth/hostGuard.js');
    const api = new Hono();
    api.use('*', hostGuard);
    api.use('/api/*', async (c, next) => {
      if (c.req.method === 'GET' || c.req.header('X-Requested-With') === 'patzer') return next();
      return c.json({ error: 'csrf_required' }, 403);
    });
    api.get('/api/health', (c) => c.json({ ok: true }));
    api.route('/api/auth', auth as unknown as Hono);
    server.on('request', getRequestListener(api.fetch));
    attachLobbyWebSocket(server);
    attachPlayWebSocket(server);
  });

  // 'open', or the HTTP status the handshake was refused with. `host` stands
  // in for the name the browser used: a rebound evil.example still connects
  // to this server's address, but says `Host: evil.example`.
  function handshake(path: string, origin?: string, host?: string): Promise<'open' | number> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://${self}${path}`, {
        ...(origin ? { origin } : {}),
        ...(host ? { headers: { Host: host } } : {}),
      });
      ws.on('open', () => { ws.terminate(); resolve('open'); });
      ws.on('unexpected-response', (_req, res) => { resolve(res.statusCode ?? 0); ws.terminate(); });
      ws.on('error', (err) => reject(err));
    });
  }

  function get(path: string, host: string, init: { method?: string; headers?: Record<string, string> } = {}): Promise<{ status: number; body: string }> {
    return new Promise((resolve, reject) => {
      const req = httpRequest({ host: '127.0.0.1', port, path, method: init.method ?? 'GET', headers: { Host: host, ...init.headers } }, (res) => {
        let body = '';
        res.on('data', (d) => { body += d; });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
      });
      req.on('error', reject);
      req.end();
    });
  }

  it.each(['/ws/lobby', '/ws/play'])('accepts %s from the page this server serves', async (path) => {
    expect(await handshake(path, `http://${self}`)).toBe('open');
  });

  it.each(['/ws/lobby', '/ws/play'])('refuses %s from another website', async (path) => {
    expect(await handshake(path, 'https://evil.example')).toBe(403);
  });

  it('refuses a look-alike host on another port, and a missing Origin', async () => {
    expect(await handshake('/ws/lobby', `http://127.0.0.1:${port + 1}`)).toBe(403);
    expect(await handshake('/ws/lobby')).toBe(403);
  });

  it.each(['/ws/lobby', '/ws/play'])('refuses %s from a rebound name, whose Origin matches its Host', async (path) => {
    expect(await handshake(path, 'http://evil.example', 'evil.example')).toBe(403);
    expect(await handshake(path, `http://evil.example:${port}`, `evil.example:${port}`)).toBe(403);
  });

  it('accepts every listed host: ALLOWED_HOSTS (any case) and the public base URL', async () => {
    expect(await handshake('/ws/lobby', 'http://chess.lan', 'chess.lan')).toBe('open');
    expect(await handshake('/ws/lobby', 'https://chess.example.com', 'chess.example.com')).toBe('open');
    // Behind a TLS proxy the page is https:// while the handshake reaches us over http.
    expect(await handshake('/ws/lobby', 'https://chess.lan', 'chess.lan')).toBe('open');
  });

  it('ignores the Admin → System public base URL: the list is fixed at boot', async () => {
    db.prepare(`INSERT INTO settings (key, value) VALUES ('public_base_url', 'https://later.example')`).run();
    expect(await handshake('/ws/lobby', 'https://later.example', 'later.example')).toBe(403);
    expect((await get('/api/auth/me', 'later.example')).status).toBe(403);
  });

  it('answers HTTP on a listed host, and is the admin there', async () => {
    for (const host of [self, 'chess.lan', 'chess.example.com']) {
      const res = await get('/api/auth/me', host);
      expect(res.status).toBe(200);
      expect(JSON.parse(res.body)).toMatchObject({ user: { username: 'owner' } });
    }
  });

  it('refuses HTTP from a rebound name, even with the CSRF header a same-origin page can set', async () => {
    const me = await get('/api/auth/me', 'evil.example');
    expect(me.status).toBe(403);
    expect(me.body).not.toContain('owner');
    const post = await get('/api/auth/logout', 'evil.example', { method: 'POST', headers: { 'X-Requested-With': 'patzer' } });
    expect(post.status).toBe(403);
  });

  it('still answers the container healthcheck on localhost', async () => {
    expect((await get('/api/health', 'localhost:8800')).status).toBe(200);
  });
});
