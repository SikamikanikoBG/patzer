import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchRecentGames, MAX_IMPORT_GAMES } from '../src/chess/chesscom.js';

const ARCHIVE = (month: number) => `https://api.chess.com/pub/player/player/games/2026/${String(month).padStart(2, '0')}`;

function game(id: number) {
  return {
    url: `https://www.chess.com/game/live/${id}`,
    pgn: '1. e4 e5 *',
    time_control: '180',
    end_time: 1_700_000_000 + id,
    rated: true,
    time_class: 'blitz',
    rules: 'chess',
    white: { username: 'player', rating: 2000, result: 'win' },
    black: { username: 'opponent', rating: 1900, result: 'resigned' },
  };
}

afterEach(() => vi.unstubAllGlobals());

describe('Chess.com bounded history import', () => {
  it('caps All at 1,000 games and keeps the newest archive games first', async () => {
    const archives = [1, 2, 3, 4].map(ARCHIVE);
    const requested: string[] = [];
    vi.stubGlobal('fetch', async (input: Parameters<typeof fetch>[0]) => {
      const url = String(input);
      requested.push(url);
      if (url.endsWith('/games/archives')) return new Response(JSON.stringify({ archives }));
      const month = Number(url.slice(-2));
      const start = (month - 1) * 600;
      return new Response(JSON.stringify({ games: Array.from({ length: 600 }, (_, i) => game(start + i)) }));
    });

    const games = await fetchRecentGames('player', 'all');
    expect(games).toHaveLength(MAX_IMPORT_GAMES);
    expect(requested.filter((url) => url.includes('/games/2026/'))).toHaveLength(2);
    expect(games[0]!.end_time).toBeGreaterThan(games[games.length - 1]!.end_time);
  });

  it('limits All to the latest 36 monthly archives even when fewer than 1,000 games exist', async () => {
    const archives = Array.from({ length: 50 }, (_, i) => ARCHIVE(i + 1));
    const requested: string[] = [];
    vi.stubGlobal('fetch', async (input: Parameters<typeof fetch>[0]) => {
      const url = String(input);
      requested.push(url);
      if (url.endsWith('/games/archives')) return new Response(JSON.stringify({ archives }));
      const month = Number(url.slice(-2));
      return new Response(JSON.stringify({ games: [game(month)] }));
    });

    const games = await fetchRecentGames('player', 'all');
    expect(games).toHaveLength(36);
    expect(requested.filter((url) => url.includes('/games/2026/'))).toHaveLength(36);
  });
});
