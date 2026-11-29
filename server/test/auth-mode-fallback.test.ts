import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';

// AUTH_MODE must fail safe: only the exact value "none" turns sign-in off, and
// single sign-on wins over it. Without it nothing changes.
const dir = mkdtempSync(join(tmpdir(), 'patzer-auth-fallback-'));
process.env.DB_PATH = join(dir, 'fallback.db');

async function loadConfig(env: Record<string, string | undefined>) {
  for (const k of ['AUTH_MODE', 'OIDC_ISSUER', 'OIDC_CLIENT_ID']) delete process.env[k];
  Object.assign(process.env, env);
  vi.resetModules();
  return (await import('../src/config.js')).config;
}

beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => {}); });

afterAll(() => {
  vi.restoreAllMocks();
  for (const k of ['AUTH_MODE', 'OIDC_ISSUER', 'OIDC_CLIENT_ID']) delete process.env[k];
  rmSync(dir, { recursive: true, force: true });
});

describe('AUTH_MODE parsing', () => {
  it('is off when unset or set to the default "password"', async () => {
    expect((await loadConfig({})).authDisabled).toBe(false);
    expect((await loadConfig({ AUTH_MODE: 'password' })).authDisabled).toBe(false);
  });

  it('accepts "none" in any case and with stray spaces', async () => {
    expect((await loadConfig({ AUTH_MODE: ' None ' })).authDisabled).toBe(true);
  });

  it.each(['off', 'true', '0', 'disabled', 'nonee'])('keeps sign-in on for an unknown value (%s) and says so', async (value) => {
    expect((await loadConfig({ AUTH_MODE: value })).authDisabled).toBe(false);
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('unknown AUTH_MODE'));
  });

  it('is ignored when single sign-on is configured', async () => {
    const config = await loadConfig({ AUTH_MODE: 'none', OIDC_ISSUER: 'https://auth.example.com/', OIDC_CLIENT_ID: 'patzer' });
    expect(config.oidc.enabled).toBe(true);
    expect(config.authDisabled).toBe(false);
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('single sign-on is configured'));
  });
});

describe('without AUTH_MODE, sign-in works exactly as before', () => {
  it('rejects a request without a session and accepts one with', async () => {
    await loadConfig({});
    const { db } = await import('../src/db.js');
    const sessions = await import('../src/auth/sessions.js');
    const { requireAuth } = await import('../src/auth/middleware.js');
    db.prepare(`INSERT INTO users (id, username, password_hash, role) VALUES (1, 'owner', 'x', 'admin')`).run();
    db.prepare(`INSERT INTO profiles (user_id, display_name) VALUES (1, 'Owner')`).run();

    const app = new Hono();
    app.get('/user', requireAuth, (c) => c.json({ id: c.get('user').id }));
    expect((await app.request('/user')).status).toBe(401);
    expect(sessions.lookupUser(undefined)).toBeNull();

    const cookie = sessions.createSession(1);
    const res = await app.request('/user', { headers: { Cookie: `${sessions.SESSION_COOKIE_NAME}=${cookie}` } });
    expect(res.status).toBe(200);

    // The AUTH_MODE=none Origin check stays out of the way: with sign-in on the
    // SameSite=Lax cookie is the guard, as before.
    const { attachLobbyWebSocket } = await import('../src/ws/lobby.js');
    const server = createServer();
    attachLobbyWebSocket(server);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as AddressInfo).port;
    const handshake = (headers: Record<string, string>) => new Promise<'open' | number>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/lobby`, { origin: 'https://other.example', headers });
      ws.on('open', () => { ws.terminate(); resolve('open'); });
      ws.on('unexpected-response', (_req, r) => { resolve(r.statusCode ?? 0); ws.terminate(); });
      ws.on('error', reject);
    });
    expect(await handshake({ Cookie: `${sessions.SESSION_COOKIE_NAME}=${cookie}` })).toBe('open');
    expect(await handshake({})).toBe(401);
    await new Promise<void>((r) => server.close(() => r()));
    db.close();
  });
});
