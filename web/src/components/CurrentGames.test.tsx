// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('../api', () => ({ api: { get } }));

import i18n from '../i18n';
import CurrentGames from './CurrentGames';
import ErrorBoundary from './ErrorBoundary';

const FEN = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
const game = { user_color: 'black' as const, time_control: 'untimed', ply: 1, fen: FEN, updated_at: '2026-12-28' };

function show() {
  return render(
    <QueryClientProvider client={new QueryClient()}><MemoryRouter><CurrentGames /></MemoryRouter></QueryClientProvider>,
  );
}

beforeAll(async () => { await i18n.changeLanguage('en'); });
afterEach(cleanup);

describe('CurrentGames', () => {
  it('lists every game in progress, your move first, each with its way back', async () => {
    get.mockResolvedValue({
      bot: { ...game, difficulty: 'easy', your_turn: true },
      pvp: [{ ...game, game_id: 7, opponent: 'Teddy', your_turn: false }],
    });
    show();
    const links = await screen.findAllByRole('link');
    expect(links.map((l) => l.getAttribute('href'))).toEqual(['/play?resume=bot', '/play?game=7']);
    expect(links[0]!.textContent).toContain('Your turn');
    expect(links[1]!.textContent).toContain('Teddy');
    expect(links[1]!.textContent).toContain('Waiting for their move');
  });

  it('takes no room when there is nothing to continue', async () => {
    get.mockResolvedValue({ bot: null, pvp: [] });
    const { container } = show();
    await vi.waitFor(() => expect(get).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(container.innerHTML).toBe('');
  });
});

describe('ErrorBoundary', () => {
  it('offers a reload instead of an empty page', () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const Broken = () => { throw new Error('Invalid FEN: missing black king'); };
    render(<ErrorBoundary><Broken /></ErrorBoundary>);
    expect(screen.getByRole('alert').textContent).toContain('saved on the server');
    expect(screen.getByRole('button', { name: 'Reload the page' })).toBeTruthy();
    quiet.mockRestore();
  });
});
