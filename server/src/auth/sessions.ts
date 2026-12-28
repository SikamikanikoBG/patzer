import { randomBytes, createHmac, timingSafeEqual } from 'node:crypto';
import { db } from '../db.js';
import { config } from '../config.js';
import type { AuthedUser, Profile, Role } from '../types.js';

const SESSION_COOKIE = 'chess_session';
const SESSION_DAYS = 30;
// Idle window — a session that hasn't been used in this many days is rejected
// even though the absolute expiry hasn't fired yet. Limits the window in
// which a stolen 30-day cookie can be quietly used.
const SESSION_IDLE_DAYS = 7;

interface SessionRow {
  token: string;
  user_id: number;
  expires_at: string;
}

interface UserRow {
  id: number;
  username: string;
  role: Role;
  created_at: string;
}

function sign(token: string): string {
  return createHmac('sha256', config.sessionSecret).update(token).digest('hex');
}

function verifySigned(signed: string): string | null {
  const parts = signed.split('.');
  if (parts.length !== 2) return null;
  const [token, sig] = parts;
  if (!token || !sig) return null;
  // Compared as bytes: a signature that isn't hex decodes to fewer of them, and
  // timingSafeEqual throws on different lengths.
  const given = Buffer.from(sig, 'hex');
  const expected = Buffer.from(sign(token), 'hex');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  return token;
}

export function createSession(userId: number, opts: { oidcIdToken?: string } = {}): string {
  const token = randomBytes(32).toString('hex');
  const now = new Date().toISOString();
  const expires = new Date(Date.now() + SESSION_DAYS * 86400_000).toISOString();
  db.prepare('INSERT INTO sessions (token, user_id, expires_at, last_active_at, oidc_id_token) VALUES (?, ?, ?, ?, ?)')
    .run(token, userId, expires, now, opts.oidcIdToken ?? null);
  return `${token}.${sign(token)}`;
}

// The ID token an SSO session was opened with, or null for a password login
// (or a cookie that doesn't verify). Read before destroySession on logout.
export function sessionOidcIdToken(signed: string): string | null {
  const token = verifySigned(signed);
  if (!token) return null;
  const row = db.prepare('SELECT oidc_id_token FROM sessions WHERE token = ?').get(token) as
    | { oidc_id_token: string | null }
    | undefined;
  return row?.oidc_id_token ?? null;
}

/** Signs a user out everywhere; `keep` is the cookie of a session to spare. */
export function destroyUserSessions(userId: number, keep?: string): void {
  const token = keep ? verifySigned(keep) : null;
  db.prepare('DELETE FROM sessions WHERE user_id = ? AND token IS NOT ?').run(userId, token);
}

export function destroySession(signed: string): void {
  const token = verifySigned(signed);
  if (!token) return;
  db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
}

// AUTH_MODE=none (see config.ts): the oldest admin account, or null until the
// setup wizard has created one. Every caller that resolves "who is this" —
// HTTP middleware, /api/auth/me, the lobby and play WebSockets — goes through
// lookupUser, so this one branch covers them all.
function firstAdmin(): AuthedUser | null {
  const user = db
    .prepare("SELECT id, username, role, created_at FROM users WHERE role = 'admin' ORDER BY id LIMIT 1")
    .get() as UserRow | undefined;
  if (!user) return null;
  const profile = db.prepare('SELECT * FROM profiles WHERE user_id = ?').get(user.id) as Profile | undefined;
  if (!profile) return null;
  return { ...user, profile };
}

export function lookupUser(signed: string | undefined): AuthedUser | null {
  if (config.authDisabled) return firstAdmin();
  if (!signed) return null;
  const token = verifySigned(signed);
  if (!token) return null;
  const session = db
    .prepare(`SELECT token, user_id, expires_at FROM sessions
              WHERE token = ?
                AND expires_at > datetime('now')
                AND last_active_at > datetime('now', ?)`)
    .get(token, `-${SESSION_IDLE_DAYS} days`) as SessionRow | undefined;
  if (!session) return null;
  const user = db
    .prepare('SELECT id, username, role, created_at FROM users WHERE id = ?')
    .get(session.user_id) as UserRow | undefined;
  if (!user) return null;
  const profile = db.prepare('SELECT * FROM profiles WHERE user_id = ?').get(user.id) as Profile | undefined;
  if (!profile) return null;
  // Touch last_active_at so an active session keeps rolling. We rate-limit the
  // write to once per minute per session so /api/me polling doesn't beat the
  // sessions table to death.
  db.prepare(`UPDATE sessions SET last_active_at = datetime('now')
              WHERE token = ? AND last_active_at < datetime('now','-1 minute')`).run(token);
  return { ...user, profile };
}

export const SESSION_COOKIE_NAME = SESSION_COOKIE;
export const SESSION_MAX_AGE_SECONDS = SESSION_DAYS * 86400;
