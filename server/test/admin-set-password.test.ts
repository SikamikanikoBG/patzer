import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The routes open the real database on import, so point it at a throwaway file.
const dir = mkdtempSync(join(tmpdir(), 'patzer-set-password-'));
process.env.DB_PATH = join(dir, 'pw.db');

type Router = { request: (path: string, init?: RequestInit) => Response | Promise<Response> };
let db: typeof import('../src/db.js')['db'];
let auth: Router;
let admin: Router;
let session: (userId: number) => string;
const SLOW = 30_000;

beforeAll(async () => {
  ({ db } = await import('../src/db.js'));
  auth = (await import('../src/routes/auth.js')).default;
  admin = (await import('../src/routes/admin.js')).default;
  const { createSession, SESSION_COOKIE_NAME } = await import('../src/auth/sessions.js');
  const { hashPassword } = await import('../src/auth/passwords.js');
  session = (id) => `${SESSION_COOKIE_NAME}=${encodeURIComponent(createSession(id))}`;
  const old = await hashPassword('the-old-password');
  const add = db.prepare('INSERT INTO users (id, username, password_hash, role) VALUES (?, ?, ?, ?)');
  add.run(1, 'boss', old, 'admin'); add.run(2, 'kiddo', old, 'user'); add.run(3, 'other', old, 'user');
  db.prepare(`INSERT INTO profiles (user_id, display_name) VALUES (1, 'Boss'), (2, 'Kiddo'), (3, 'Other')`).run();
}, SLOW);
afterAll(() => { try { db.close(); } catch { /* ignore */ } rmSync(dir, { recursive: true, force: true }); });

const setPassword = (id: number, password: string, cookie: string) => admin.request(`/users/${id}`, {
  method: 'PATCH', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify({ password }),
});
let ip = 0;
const login = async (username: string, password: string) => (await auth.request('/login', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': `10.1.0.${++ip}` },
  body: JSON.stringify({ username, password }),
})).status;
const sessions = (id: number) => (db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?').get(id) as { n: number }).n;

describe('an admin sets a new password', () => {
  it('replaces the old one and signs that user out everywhere, and nobody else', async () => {
    session(2); session(2); session(3);
    expect((await setPassword(2, 'a-brand-new-one', session(1))).status).toBe(200);
    expect(sessions(2)).toBe(0);
    expect(sessions(3)).toBe(1);
    expect(await login('kiddo', 'the-old-password')).toBe(401);
    expect(await login('kiddo', 'a-brand-new-one')).toBe(200);
  }, SLOW);

  it('keeps the admin signed in where they change their own', async () => {
    const here = session(1);
    session(1);
    expect((await setPassword(1, 'my-own-new-password', here)).status).toBe(200);
    expect(sessions(1)).toBe(1);
    expect((await admin.request('/users', { headers: { Cookie: here } })).status).toBe(200);
  }, SLOW);

  it('refuses a short password and anyone who is not an admin', async () => {
    expect((await setPassword(2, 'short', session(1))).status).toBe(400);
    expect((await setPassword(1, 'taking-over-now', session(3))).status).toBe(403);
  }, SLOW);
});
