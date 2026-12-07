import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Admin half of #132: ADMIN_USERNAME + ADMIN_PASSWORD seed the first admin
// on a fresh install, so the setup wizard is skipped.
const dir = mkdtempSync(join(tmpdir(), 'patzer-admin-seed-'));
process.env.DB_PATH = join(dir, 'seed.db');
process.env.ADMIN_USERNAME = 'owner';
process.env.ADMIN_PASSWORD = 'correct horse battery';
delete process.env.ADMIN_PASSWORD_FILE;
delete process.env.OIDC_ISSUER;
delete process.env.OIDC_CLIENT_ID;

let db: typeof import('../src/db.js')['db'];
let userCount: typeof import('../src/db.js')['userCount'];
let seedAdminFromEnv: typeof import('../src/auth/adminSeed.js')['seedAdminFromEnv'];
let verifyPassword: typeof import('../src/auth/passwords.js')['verifyPassword'];
let setup: { request: (path: string, init?: RequestInit) => Response | Promise<Response> };

beforeAll(async () => {
  ({ db, userCount } = await import('../src/db.js'));
  ({ seedAdminFromEnv } = await import('../src/auth/adminSeed.js'));
  ({ verifyPassword } = await import('../src/auth/passwords.js'));
  setup = (await import('../src/routes/setup.js')).default;
});

afterAll(async () => {
  try { db.close(); } catch { /* ignore */ }
  rmSync(dir, { recursive: true, force: true });
  for (const k of ['DB_PATH', 'ADMIN_USERNAME', 'ADMIN_PASSWORD', 'ADMIN_PASSWORD_FILE']) delete process.env[k];
});

describe('seedAdminFromEnv', () => {
  it('seeds the first admin on a fresh database', async () => {
    expect(await seedAdminFromEnv()).toBe(true);
    expect(userCount()).toBe(1);
    const user = db.prepare('SELECT username, password_hash, role FROM users').get() as {
      username: string; password_hash: string; role: string;
    };
    expect(user.username).toBe('owner');
    expect(user.role).toBe('admin');
    expect(await verifyPassword('correct horse battery', user.password_hash)).toBe(true);
    expect(await verifyPassword('wrong password', user.password_hash)).toBe(false);
    const profile = db.prepare('SELECT display_name, language, audience, coach_behavior FROM profiles WHERE user_id = ?').get(1) as {
      display_name: string; language: string; audience: string; coach_behavior: string;
    };
    expect(profile).toMatchObject({ display_name: 'owner', language: 'en', audience: 'intermediate', coach_behavior: 'on_demand' });
  });

  it('the setup wizard is skipped once seeded', async () => {
    expect(await (await setup.request('/status')).json()).toEqual({ setup_required: false });
    const res = await setup.request('/init', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'intruder', password: 'correct horse battery', display_name: 'Intruder', language: 'en' }),
    });
    expect(res.status).toBe(409);
    expect(userCount()).toBe(1);
  });

  it('a second call is a no-op', async () => {
    process.env.ADMIN_USERNAME = 'someone-else';
    expect(await seedAdminFromEnv()).toBe(false);
    expect(userCount()).toBe(1);
    expect(db.prepare('SELECT COUNT(*) as c FROM users WHERE username = ?').get('someone-else') as { c: number }).toMatchObject({ c: 0 });
  });
});
