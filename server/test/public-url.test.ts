import { describe, it, expect, afterAll, beforeEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';

// Regression test for the host-header injection reported by Ugur Celik:
// publicBaseUrl() built password-reset / verification links from spoofable
// X-Forwarded-Host and Host headers whenever no public base URL was set.
const dir = mkdtempSync(join(tmpdir(), 'patzer-public-url-'));
process.env.DB_PATH = join(dir, 'test.db');

const ENV_KEYS = ['PUBLIC_BASE_URL', 'ALLOWED_HOSTS', 'COOKIE_SECURE'];

beforeEach(() => {
  for (const k of ENV_KEYS) delete process.env[k];
  vi.resetModules();
});

afterAll(() => {
  for (const k of ENV_KEYS) delete process.env[k];
  rmSync(dir, { recursive: true, force: true });
});

async function resolveWith(url: string, headers: Record<string, string>) {
  const { publicBaseUrl } = await import('../src/publicUrl.js');
  const app = new Hono();
  app.get('/t', (c) => c.json({ base: publicBaseUrl(c) }));
  const res = await app.request(url, { headers });
  return ((await res.json()) as { base: string }).base;
}

describe('publicBaseUrl', () => {
  it('ignores spoofed X-Forwarded-Host and X-Forwarded-Proto', async () => {
    const base = await resolveWith('http://localhost:8800/t', {
      Host: 'localhost:8800',
      'X-Forwarded-Host': 'attacker.example',
      'X-Forwarded-Proto': 'https',
    });
    expect(base).toBe('http://localhost:8800');
  });

  it('returns empty string for an unlisted Host when no base URL is configured', async () => {
    expect(await resolveWith('http://attacker.example/t', { Host: 'attacker.example' })).toBe('');
    expect(await resolveWith('http://192.168.1.10:8800/t', { Host: '192.168.1.10:8800' })).toBe('');
  });

  it('allows hosts explicitly listed in ALLOWED_HOSTS, https when COOKIE_SECURE', async () => {
    process.env.ALLOWED_HOSTS = 'chess.example.com';
    process.env.COOKIE_SECURE = 'true';
    const base = await resolveWith('http://chess.example.com/t', {
      Host: 'chess.example.com',
      'X-Forwarded-Host': 'attacker.example',
    });
    expect(base).toBe('https://chess.example.com');
  });

  it('prefers PUBLIC_BASE_URL over request headers', async () => {
    process.env.PUBLIC_BASE_URL = 'https://chess.example.com/';
    const base = await resolveWith('http://attacker.example/t', {
      Host: 'attacker.example',
      'X-Forwarded-Host': 'attacker.example',
    });
    expect(base).toBe('https://chess.example.com');
  });
});
