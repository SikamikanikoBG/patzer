import { readFileSync } from 'node:fs';
import { db, setSetting, userCount } from '../db.js';
import { config } from '../config.js';
import { hashPassword } from './passwords.js';

// Admin half of #132: ADMIN_USERNAME + ADMIN_PASSWORD (or
// ADMIN_PASSWORD_FILE for Docker secrets) seed the first admin on a fresh
// install, so the setup wizard is skipped. The env is only read while the
// database has no users; after that it is ignored, so a password left in
// compose can never silently reset an account on a restart. In SSO-only mode
// there is no password login, so the env is ignored there too — the first
// SSO login is the admin (see prepareSsoOnlyFirstRun in oidc.ts).
export async function seedAdminFromEnv(): Promise<boolean> {
  const username = (process.env.ADMIN_USERNAME ?? '').trim();
  const passwordFile = (process.env.ADMIN_PASSWORD_FILE ?? '').trim();
  let password = (process.env.ADMIN_PASSWORD ?? '').trim();
  if (passwordFile) {
    try {
      password = readFileSync(passwordFile, 'utf8').trim();
    } catch {
      console.warn(`[admin] could not read ADMIN_PASSWORD_FILE="${passwordFile}", skipping admin seed`);
      return false;
    }
  }
  if (!username && !password) return false;
  if (!username || !password) {
    console.warn('[admin] ADMIN_USERNAME and ADMIN_PASSWORD (or ADMIN_PASSWORD_FILE) must be set together; skipping admin seed');
    return false;
  }
  // Same limits as the setup wizard (setupSchema in routes/setup.ts).
  if (username.length < 2 || username.length > 40) {
    console.warn('[admin] ADMIN_USERNAME must be 2–40 characters; skipping admin seed');
    return false;
  }
  if (password.length < 10) {
    console.warn('[admin] ADMIN_PASSWORD must be at least 10 characters; skipping admin seed');
    return false;
  }
  if (config.oidc.only) {
    console.warn('[admin] ADMIN_USERNAME is ignored in SSO-only mode (OIDC_ONLY=true); sign in with SSO instead');
    return false;
  }
  if (userCount() > 0) return false;

  const passwordHash = await hashPassword(password);
  try {
    db.transaction(() => {
      // Re-check inside the transaction: two processes starting against the
      // same fresh database must not both seed (same guard as /init).
      if (userCount() > 0) throw new Error('already_initialized');
      const result = db
        .prepare(`INSERT INTO users (username, password_hash, role) VALUES (?, ?, 'admin')`)
        .run(username, passwordHash);
      const id = Number(result.lastInsertRowid);
      db.prepare(
        `INSERT INTO profiles (user_id, display_name, language, audience, coach_behavior) VALUES (?, ?, ?, 'intermediate', 'on_demand')`,
      ).run(id, username, 'en');
      setSetting('default_language', 'en');
    })();
  } catch (err) {
    if ((err as Error).message === 'already_initialized') return false;
    throw err;
  }
  console.log(`[admin] seeded the first admin "${username}" from the environment; the setup wizard is skipped`);
  return true;
}
