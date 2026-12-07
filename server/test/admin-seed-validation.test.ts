import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Validation paths of the admin seed (#132, admin half). Each case must leave
// the database untouched so a bad deploy never half-creates an admin.
const dir = mkdtempSync(join(tmpdir(), 'patzer-admin-seed-validation-'));
process.env.DB_PATH = join(dir, 'validation.db');
delete process.env.OIDC_ISSUER;
delete process.env.OIDC_CLIENT_ID;

let db: typeof import('../src/db.js')['db'];
let userCount: typeof import('../src/db.js')['userCount'];
let seedAdminFromEnv: typeof import('../src/auth/adminSeed.js')['seedAdminFromEnv'];
let verifyPassword: typeof import('../src/auth/passwords.js')['verifyPassword'];

beforeAll(async () => {
  ({ db, userCount } = await import('../src/db.js'));
  ({ seedAdminFromEnv } = await import('../src/auth/adminSeed.js'));
  ({ verifyPassword } = await import('../src/auth/passwords.js'));
});

afterAll(async () => {
  try { db.close(); } catch { /* ignore */ }
  rmSync(dir, { recursive: true, force: true });
  for (const k of ['DB_PATH', 'ADMIN_USERNAME', 'ADMIN_PASSWORD', 'ADMIN_PASSWORD_FILE']) delete process.env[k];
});

function setEnv(username?: string, password?: string, passwordFile?: string): void {
  if (username === undefined) delete process.env.ADMIN_USERNAME; else process.env.ADMIN_USERNAME = username;
  if (password === undefined) delete process.env.ADMIN_PASSWORD; else process.env.ADMIN_PASSWORD = password;
  if (passwordFile === undefined) delete process.env.ADMIN_PASSWORD_FILE; else process.env.ADMIN_PASSWORD_FILE = passwordFile;
}

describe('seedAdminFromEnv validation', () => {
  it('an unreadable password file seeds nothing', async () => {
    setEnv('owner', undefined, join(dir, 'does-not-exist'));
    expect(await seedAdminFromEnv()).toBe(false);
    expect(userCount()).toBe(0);
  });

  it('half-set env (username without a password) seeds nothing', async () => {
    setEnv('owner');
    expect(await seedAdminFromEnv()).toBe(false);
    expect(userCount()).toBe(0);
  });

  it('half-set env (password without a username) seeds nothing', async () => {
    setEnv(undefined, 'correct horse battery');
    expect(await seedAdminFromEnv()).toBe(false);
    expect(userCount()).toBe(0);
  });

  it('a short password is rejected', async () => {
    setEnv('owner', 'short');
    expect(await seedAdminFromEnv()).toBe(false);
    expect(userCount()).toBe(0);
  });

  it('a too-short username is rejected', async () => {
    setEnv('x', 'correct horse battery');
    expect(await seedAdminFromEnv()).toBe(false);
    expect(userCount()).toBe(0);
  });

  it('ADMIN_PASSWORD_FILE is read (Docker secrets), trailing newline trimmed', async () => {
    const secretFile = join(dir, 'admin-password');
    writeFileSync(secretFile, 'correct horse battery\n', { mode: 0o600 });
    setEnv('owner', undefined, secretFile);
    expect(await seedAdminFromEnv()).toBe(true);
    expect(userCount()).toBe(1);
    const user = db.prepare('SELECT password_hash FROM users WHERE username = ?').get('owner') as { password_hash: string };
    expect(await verifyPassword('correct horse battery', user.password_hash)).toBe(true);
  });

  it('the env is ignored once a user exists', async () => {
    setEnv('someone-else', 'correct horse battery');
    expect(await seedAdminFromEnv()).toBe(false);
    expect(userCount()).toBe(1);
    expect(db.prepare('SELECT COUNT(*) as c FROM users WHERE username = ?').get('someone-else') as { c: number }).toMatchObject({ c: 0 });
  });
});
