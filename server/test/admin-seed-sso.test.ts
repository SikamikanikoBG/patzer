import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// In SSO-only mode there is no password login, so the admin env seed is
// ignored — the first SSO login is the admin (#132, admin half).
const dir = mkdtempSync(join(tmpdir(), 'patzer-admin-seed-sso-'));
process.env.DB_PATH = join(dir, 'sso.db');
process.env.OIDC_ISSUER = 'https://auth.example.com/';
process.env.OIDC_CLIENT_ID = 'test-client';
process.env.OIDC_ONLY = 'true';
process.env.ADMIN_USERNAME = 'owner';
process.env.ADMIN_PASSWORD = 'correct horse battery';

let db: typeof import('../src/db.js')['db'];
let userCount: typeof import('../src/db.js')['userCount'];
let seedAdminFromEnv: typeof import('../src/auth/adminSeed.js')['seedAdminFromEnv'];

beforeAll(async () => {
  ({ db, userCount } = await import('../src/db.js'));
  ({ seedAdminFromEnv } = await import('../src/auth/adminSeed.js'));
});

afterAll(async () => {
  try { db.close(); } catch { /* ignore */ }
  rmSync(dir, { recursive: true, force: true });
  for (const k of ['DB_PATH', 'OIDC_ISSUER', 'OIDC_CLIENT_ID', 'OIDC_ONLY', 'ADMIN_USERNAME', 'ADMIN_PASSWORD']) delete process.env[k];
});

describe('seedAdminFromEnv in SSO-only mode', () => {
  it('ignores the admin env and seeds nobody', async () => {
    expect(await seedAdminFromEnv()).toBe(false);
    expect(userCount()).toBe(0);
  });
});
