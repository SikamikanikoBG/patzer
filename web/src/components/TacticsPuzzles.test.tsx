// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('../api', () => ({ api: { get, post } }));
vi.mock('../lib/sounds', () => ({ soundForMove: vi.fn(), inferMoveFlagsFromSan: vi.fn() }));
vi.mock('framer-motion', () => ({
  motion: { div: ({ children, className }: { children?: React.ReactNode; className?: string }) => <div className={className}>{children}</div> },
  AnimatePresence: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
}));
let board: { fen: string; movable?: boolean; onMove?: (uci: string) => void };
vi.mock('./ChessBoard', () => ({ default: (p: typeof board) => { board = p; return <div />; } }));

import i18n from '../i18n';
import TacticsPuzzles from './TacticsPuzzles';

// Black blunders with …Nf6, White mates on f7.
const PUZZLE = { id: 'abc', fen: 'r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 3 3', moves: ['g8f6', 'h5f7'], rating: 900, themes: ['mate'] };
const BEFORE = 'r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4';
const story = (san: string, result: string) => ({ fen: BEFORE, result, moves: [{ san, from: 'h5', to: 'e5', fen: BEFORE, who: 'you', text: 'the queen takes the pawn on e5' }] });
const wrongAnswer = (classification: string) => ({
  classification, text: "That's not a good idea. I play: the knight takes the queen on e5.",
  best_san: 'Qxf7#', story: { played: story('Qxe5+', 'I win a queen'), better: story('Qxf7#', 'you give checkmate') },
});
const says = () => screen.getByTestId('teacher-text').textContent;
const flush = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

async function start(classification = 'blunder') {
  get.mockImplementation(async (path: string) => (path.includes('/stats')
    ? { rating: 1000, provisional: false, best: 1000, played: 1, solved: 1, recent: [], total: 10 } : { puzzle: PUZZLE }));
  post.mockImplementation(async (path: string) => (path === '/api/coach/try' ? wrongAnswer(classification)
    : path === '/api/coach/plain' ? { text: 'It gives checkmate.', story: { played: story('Qxf7#', 'you give checkmate'), better: null } }
      : { rated: true, rating_before: 1000, rating_after: 990 }));
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TacticsPuzzles /></QueryClientProvider>);
  await flush();
  await flush(800);
}

beforeEach(async () => { vi.useFakeTimers(); await i18n.changeLanguage('en'); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.clearAllMocks(); });

describe('TacticsPuzzles → the Game Review coach', () => {
  it('sets the task, and says why a wrong move fails without giving the answer away', async () => {
    await start();
    expect(screen.getByTestId('coach-character')).toBeTruthy();
    expect(says()).toBe('White to move. Find the best move!');
    act(() => board.onMove!('h5e5'));
    await flush();
    expect(post).toHaveBeenCalledWith('/api/coach/try', expect.objectContaining({ fen: BEFORE, uci: 'h5e5', previous: { fen: PUZZLE.fen, san: 'Nf6' } }));
    expect(says()).toMatch(/^That's not a good idea/);
    expect(screen.queryByRole('button', { name: 'The better move' })).toBeNull();
    // The refutation on the board: no moving meanwhile, and back to the puzzle.
    fireEvent.click(screen.getByRole('button', { name: 'What happens next' }));
    expect(board.movable).toBe(false);
    await flush(800);
    expect(says()).toBe('I win a queen.');
    fireEvent.click(screen.getByRole('button', { name: 'Back to the puzzle' }));
    expect(board.movable).toBe(true);
  });

  it('does not praise a sound move that is not the solution', async () => {
    await start('good');
    act(() => board.onMove!('h5e5'));
    await flush();
    expect(says()).toMatch(/something stronger/);
    expect(screen.queryByRole('button', { name: 'What happens next' })).toBeNull();
  });

  it('explains the solution once it is found', async () => {
    await start();
    act(() => board.onMove!('h5f7'));
    await flush();
    expect(says()).toBe('It gives checkmate.');
    expect(screen.getByText('Solved!')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'What happens next' })).toBeTruthy();
  });
});
