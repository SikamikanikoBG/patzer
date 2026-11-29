import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';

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
