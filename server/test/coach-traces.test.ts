import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Saved Play Coach traces hold private conversation text, so turning capture
// off has to remove what is stored, not only stop new rows.

const dir = mkdtempSync(join(tmpdir(), 'patzer-traces-'));
process.env.DB_PATH = join(dir, 'traces.db');

type Router = { request: (path: string, init?: RequestInit) => Response | Promise<Response> };
let db: typeof import('../src/db.js')['db'];
let traces: typeof import('../src/coach/traces.js');
let settings: Router;
let coach: Router;
let cookie: string;
let tablesBeforeTraces: number;
let timersFromImport: number;

beforeAll(async () => {
  ({ db } = await import('../src/db.js'));
  tablesBeforeTraces = db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'coach_traces'`).all().length;
  const timer = vi.spyOn(globalThis, 'setInterval');
  traces = await import('../src/coach/traces.js');
  timersFromImport = timer.mock.calls.length;
  timer.mockRestore();
  settings = (await import('../src/routes/settings.js')).default;
  coach = (await import('../src/routes/coach.js')).default;
  const { createSession, SESSION_COOKIE_NAME } = await import('../src/auth/sessions.js');
  db.prepare(`INSERT INTO users (id, username, password_hash, role) VALUES (1, 'ann', 'x', 'user'), (2, 'ben', 'x', 'user')`).run();
  db.prepare(`INSERT INTO profiles (user_id, display_name) VALUES (1, 'Ann'), (2, 'Ben')`).run();
  cookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(createSession(1))}`;
});

afterAll(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  db.prepare('DELETE FROM coach_traces').run();
  db.prepare('UPDATE profiles SET coach_trace_enabled = 1').run();
  db.prepare(`INSERT INTO coach_traces (user_id, payload) VALUES (1, '{}'), (1, '{}'), (2, '{}')`).run();
});

const stored = (userId: number) =>
  (db.prepare('SELECT COUNT(*) AS n FROM coach_traces WHERE user_id = ?').get(userId) as { n: number }).n;
const patch = (body: object) => settings.request('/profile', {
  method: 'PATCH', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});
const deleteTraces = () => coach.request('/traces', { method: 'DELETE', headers: { Cookie: cookie } });

describe('saved coach traces', () => {
  it('creates the table with the rest of the schema and starts no timer on import', () => {
    expect(tablesBeforeTraces).toBe(1);
    expect(timersFromImport).toBe(0);
  });

  it('deletes the player\'s stored traces, and only theirs, when capture is turned off', async () => {
    const response = await patch({ coach_trace_enabled: false });
    expect(response.status).toBe(200);
    expect((await response.json() as { profile: { coach_trace_enabled: number } }).profile.coach_trace_enabled).toBe(0);
    expect(stored(1)).toBe(0);
    expect(stored(2)).toBe(1);
  });

  it('keeps stored traces when other settings change or capture stays on', async () => {
    await patch({ sound_enabled: false });
    await patch({ coach_trace_enabled: true });
    expect(stored(1)).toBe(2);
  });

  it('requires a signed-in player to delete stored traces', async () => {
    const response = await coach.request('/traces', { method: 'DELETE' });
    expect(response.status).toBe(401);
    expect(stored(1)).toBe(2);
  });

  it('deletes the player\'s stored traces on demand, and only theirs, without turning capture off', async () => {
    const response = await deleteTraces();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(stored(1)).toBe(0);
    expect(stored(2)).toBe(1);
    expect((db.prepare('SELECT coach_trace_enabled AS enabled FROM profiles WHERE user_id = 1').get() as { enabled: number }).enabled).toBe(1);
  });

  it('does not store a reply that was running when traces were deleted, even if capture stays on', async () => {
    const user = { id: 1, profile: { coach_trace_enabled: 1 } } as Parameters<typeof traces.withCoachTrace>[0];
    const turn = (run: () => Promise<void>) => traces.withCoachTrace(user, 'a'.repeat(32), 'advice', {}, run);
    await turn(async () => {
      const response = await deleteTraces();
      expect(response.status).toBe(200);
    });
    expect(stored(1)).toBe(0);
    await turn(async () => {});
    expect(stored(1)).toBe(1);
  });

  it('does not store a reply that was still running when capture was turned off', async () => {
    const user = { id: 1, profile: { coach_trace_enabled: 1 } } as Parameters<typeof traces.withCoachTrace>[0];
    await traces.withCoachTrace(user, 'a'.repeat(32), 'advice', {}, async () => {
      await patch({ coach_trace_enabled: false });
    });
    expect(stored(1)).toBe(0);
  });

  it('does not store that reply even if capture is turned back on before it finishes', async () => {
    const user = { id: 1, profile: { coach_trace_enabled: 1 } } as Parameters<typeof traces.withCoachTrace>[0];
    const turn = (run: () => Promise<void>) => traces.withCoachTrace(user, 'a'.repeat(32), 'advice', {}, run);
    await turn(async () => {
      await patch({ coach_trace_enabled: false });
      await patch({ coach_trace_enabled: true });
    });
    expect(stored(1)).toBe(0);
    await turn(async () => {});
    expect(stored(1)).toBe(1);
  });

  it('deletes traces older than 30 days when pruning starts, then every hour', () => {
    const addOld = () => db.prepare(`INSERT INTO coach_traces (user_id, payload, created_at) VALUES (1, '{}', unixepoch() - 31 * 86400)`).run();
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      addOld();
      traces.startCoachTracePruning();
      expect(stored(1)).toBe(2);
      addOld();
      vi.advanceTimersByTime(60 * 60 * 1000);
      expect(stored(1)).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
