import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The routes open the real database on import, so point it at a throwaway
// file first.
const dir = mkdtempSync(join(tmpdir(), 'patzer-appearance-'));
process.env.DB_PATH = join(dir, 'appearance.db');

type DbModule = typeof import('../src/db.js');
type Router = { request: (path: string, init?: RequestInit) => Response | Promise<Response> };

let db: DbModule['db'];
let settings: Router;
let cookie: string;

beforeAll(async () => {
  ({ db } = await import('../src/db.js'));
  settings = (await import('../src/routes/settings.js')).default;
  const { createSession, SESSION_COOKIE_NAME } = await import('../src/auth/sessions.js');
  db.prepare(`INSERT INTO users (id, username, password_hash, role) VALUES (1, 'player', 'x', 'user')`).run();
  db.prepare(`INSERT INTO profiles (user_id, display_name) VALUES (1, 'Player')`).run();
  cookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(createSession(1))}`;
});

afterAll(() => {
  try { db.close(); } catch { /* ignore */ }
  rmSync(dir, { recursive: true, force: true });
});

const savedTheme = () => (db.prepare('SELECT ui_theme FROM profiles WHERE user_id = 1').get() as { ui_theme: string }).ui_theme;

async function patchTheme(uiTheme: unknown) {
  const res = await settings.request('/profile', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ ui_theme: uiTheme }),
  });
  return res.status;
}

describe('profile theme', () => {
  it('starts on classic', () => {
    expect(savedTheme()).toBe('classic');
  });

  it('stores any well-formed id, because the web app owns the list of themes', async () => {
    expect(await patchTheme('some-new-theme-2')).toBe(200);
    expect(savedTheme()).toBe('some-new-theme-2');
  });

  it.each([['spaces', 'not a theme'], ['upper case', 'Pixel'], ['markup', '"><script>'], ['too long', 'x'.repeat(33)], ['empty', ''], ['not a string', 7]])(
    'rejects %s and keeps the saved theme',
    async (_label, value) => {
      const before = savedTheme();
      expect(await patchTheme(value)).toBe(400);
      expect(savedTheme()).toBe(before);
    },
  );
});

describe('board, pieces, bio and gameplay', () => {
  const patch = (body: object) => settings.request('/profile', {
    method: 'PATCH', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify(body),
  });
  const row = () => db.prepare('SELECT board_theme, piece_set, bio, gameplay_json FROM profiles WHERE user_id = 1').get() as Record<string, string>;

  it('stores any well-formed board and piece set', async () => {
    expect((await patch({ board_theme: 'walnut', piece_set: 'staunton' })).status).toBe(200);
    expect(row()).toMatchObject({ board_theme: 'walnut', piece_set: 'staunton' });
    expect((await patch({ piece_set: '"><script>' })).status).toBe(400);
  });
  it('merges the gameplay switches and refuses unknown ones', async () => {
    await patch({ gameplay: { auto_queen: true } });
    await patch({ gameplay: { premoves: false } });
    expect(JSON.parse(row().gameplay_json!)).toEqual({ auto_queen: true, premoves: false });
    expect((await patch({ gameplay: { cheat: true } })).status).toBe(400);
  });
  it('keeps a bio of up to 50 characters', async () => {
    expect((await patch({ bio: 'Castles late.' })).status).toBe(200);
    expect(row().bio).toBe('Castles late.');
    expect((await patch({ bio: 'x'.repeat(51) })).status).toBe(400);
  });
});

describe('profile GitHub star', () => {
  const saved = () => (db.prepare('SELECT show_github_star FROM profiles WHERE user_id = 1').get() as { show_github_star: number }).show_github_star;

  it('starts on, and can be turned off', async () => {
    expect(saved()).toBe(1);
    const res = await settings.request('/profile', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ show_github_star: false }),
    });
    expect(res.status).toBe(200);
    expect(saved()).toBe(0);
  });
});
