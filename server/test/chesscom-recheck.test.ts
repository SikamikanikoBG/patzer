import { describe, it, expect, vi, beforeEach } from 'vitest';

// The Chess.com fetch, stood in for by a counter: each call returns whatever the
// test queues, so a "game not published yet" import can be followed by one that finds it.
const importChessComGames = vi.fn();
vi.mock('../src/chess/chesscomImport.js', () => ({
  importChessComGames: (...args: unknown[]) => importChessComGames(...args),
}));

const { scheduleChessComRecheck } = await import('../src/chess/chesscomRecheck.js');

async function waitUntil(cond: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > timeoutMs) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 2));
  }
}

const none = { imported: 0, total: 20 };
const one = { imported: 1, total: 20 };
const waits = [5, 5, 5];

beforeEach(() => {
  importChessComGames.mockReset();
});

describe('a Chess.com Import that finds nothing new', () => {
  it('looks again after a short wait and stops once a game shows up', async () => {
    importChessComGames.mockResolvedValueOnce(none).mockResolvedValueOnce(one);

    scheduleChessComRecheck(1, 'dadplays', 20, waits);
    await waitUntil(() => importChessComGames.mock.calls.length === 2);
    // Give it a moment to make sure it does not keep going after the game showed up.
    await new Promise((r) => setTimeout(r, 30));

    expect(importChessComGames).toHaveBeenCalledTimes(2);
    expect(importChessComGames).toHaveBeenLastCalledWith(1, 'dadplays', 20);
  });

  it('gives up after the last wait when nothing ever shows up', async () => {
    importChessComGames.mockResolvedValue(none);

    scheduleChessComRecheck(1, 'dadplays', 20, waits);
    await waitUntil(() => importChessComGames.mock.calls.length === waits.length);
    await new Promise((r) => setTimeout(r, 30));

    expect(importChessComGames).toHaveBeenCalledTimes(waits.length);
  });

  it('does not start a second recheck for a user while one is still waiting', async () => {
    importChessComGames.mockResolvedValue(none);

    scheduleChessComRecheck(1, 'dadplays', 20, waits);
    scheduleChessComRecheck(1, 'dadplays', 20, waits);
    await waitUntil(() => importChessComGames.mock.calls.length === waits.length);
    await new Promise((r) => setTimeout(r, 30));

    expect(importChessComGames).toHaveBeenCalledTimes(waits.length);
  });
});
