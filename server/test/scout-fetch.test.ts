import { describe, it, expect, afterEach, vi } from 'vitest';
import { Chess } from 'chess.js';
import { fetchScoutGames } from '../src/scout/fetch.js';

// A fake Chess.com that serves only the real routes, and can be told to be slow.

function pgn(moves: string): string {
  const c = new Chess();
  for (const m of moves.split(' ')) c.move(m);
  return c.pgn();
}

function game(i: number) {
  return {
    url: `https://www.chess.com/game/live/${i}`, pgn: pgn('e4 e5 Nf3'), time_control: '600', end_time: 1_700_000_000 + i,
    rated: true, time_class: 'rapid', rules: 'chess',
    white: { username: 'SlowOne', rating: 1500, result: 'win' },
    black: { username: `x${i}`, rating: 1500, result: 'resigned' },
  };
}

const ARCHIVE = (m: string) => `https://api.chess.com/pub/player/slowone/games/${m}`;

/** Resolves after `ms`, or rejects like fetch does when the request's signal aborts. */
function slow<T>(ms: number, value: T, signal?: AbortSignal | null): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => resolve(value), ms);
    signal?.addEventListener('abort', () => { clearTimeout(t); reject(signal.reason ?? new Error('aborted')); });
  });
}

function fakeChessCom(delays: Record<string, number>) {
  const requested: string[] = [];
  const impl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    requested.push(url);
    const path = new URL(url).pathname.toLowerCase();
    let body: unknown;
    if (path === '/pub/player/slowone/games/archives') body = { archives: [ARCHIVE('2026/09'), ARCHIVE('2026/10'), ARCHIVE('2026/11')] };
    else if (url === ARCHIVE('2026/11')) body = { games: Array.from({ length: 4 }, (_, i) => game(i)) };
    else if (url === ARCHIVE('2026/10')) body = { games: Array.from({ length: 4 }, (_, i) => game(10 + i)) };
    else if (url === ARCHIVE('2026/09')) body = { games: Array.from({ length: 4 }, (_, i) => game(20 + i)) };
    else return new Response('not found', { status: 404 });
    const key = path.endsWith('/archives') ? 'archives' : url.slice(-7);
    return slow(delays[key] ?? 0, Response.json(body), init?.signal);
  };
  return { requested, impl };
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('fetchScoutGames on Chess.com', () => {
  it('reads months newest first until it has enough games', async () => {
    const fake = fakeChessCom({});
    vi.stubGlobal('fetch', fake.impl);
    const r = await fetchScoutGames('chesscom', 'SlowOne', 6);
    expect(r.games).toHaveLength(6);
    expect(r.username).toBe('SlowOne');
    expect(fake.requested.slice(1)).toEqual([ARCHIVE('2026/11'), ARCHIVE('2026/10')]);
  });

  it('keeps the games it has when the time budget runs out mid-walk', async () => {
    // The second month takes far longer than the whole budget.
    const fake = fakeChessCom({ '2026/10': 5_000 });
    vi.stubGlobal('fetch', fake.impl);
    const started = Date.now();
    const r = await fetchScoutGames('chesscom', 'SlowOne', 50, { budgetMs: 300 });
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(r.games).toHaveLength(4);
    // It stopped there: the third month was never asked for.
    expect(fake.requested).not.toContain(ARCHIVE('2026/09'));
  });

  it('is an error when even the archive list does not arrive in time', async () => {
    const fake = fakeChessCom({ archives: 5_000 });
    vi.stubGlobal('fetch', fake.impl);
    await expect(fetchScoutGames('chesscom', 'SlowOne', 50, { budgetMs: 300 })).rejects.toThrow('import_deadline_exceeded');
  });

  it('still counts as out of time when the timer fires a moment before the clock says so', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
    vi.stubGlobal('fetch', async () => { throw new DOMException('The operation was aborted due to timeout', 'TimeoutError'); });
    await expect(fetchScoutGames('chesscom', 'SlowOne', 50, { budgetMs: 300 })).rejects.toThrow('import_deadline_exceeded');
  });
});
