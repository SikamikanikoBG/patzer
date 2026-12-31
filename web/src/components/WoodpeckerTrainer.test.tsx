// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('../api', () => ({ api: { get, post } }));
vi.mock('../lib/sounds', () => ({ soundForMove: vi.fn(), inferMoveFlagsFromSan: vi.fn() }));
let board: { movable?: boolean; onMove?: (uci: string) => void };
vi.mock('./ChessBoard', () => ({ default: (p: typeof board) => { board = p; return <div data-testid="board" />; } }));

import i18n from '../i18n';
import WoodpeckerTrainer from './WoodpeckerTrainer';

// A blunder puzzle: no setup move, the player is to move at once.
const PUZZLE = {
  id: 'blunder:1', has_setup_move: false, rating: null, themes: [],
  fen: 'r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 2 4', moves: ['h5f7'],
};
const next = (puzzleElapsedMs: number, mode: 'strict' | 'practice') => ({
  is_cycle_finished: false,
  puzzle: PUZZLE,
  progress: {
    current_index: 0, total: 20, cycle_number: 1, cycle_time_spent_sec: 0,
    target_duration_sec: null, mode, puzzle_elapsed_ms: puzzleElapsedMs,
  },
});
const flush = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

async function open(puzzleElapsedMs = 0, mode: 'strict' | 'practice' = 'strict') {
  get.mockResolvedValue(next(puzzleElapsedMs, mode));
  post.mockResolvedValue({});
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <WoodpeckerTrainer programId={7} programTitle="Drill" targetCycles={6} onBack={() => {}} onCycleFinished={() => {}} />
    </QueryClientProvider>,
  );
  await flush();
}

beforeEach(async () => { vi.useFakeTimers(); await i18n.changeLanguage('en'); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.clearAllMocks(); });

describe('WoodpeckerTrainer', () => {
  it('hides only the board while paused, not the dialog with the focused Resume button', async () => {
    await open();
    expect(screen.getByTestId('board').closest('[aria-hidden="true"]')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    await flush();

    expect(post).toHaveBeenCalledWith('/api/woodpecker/programs/7/pause', {});
    // getByRole skips anything under aria-hidden, as a screen reader does.
    const dialog = screen.getByRole('dialog', { name: 'Training session paused' });
    const resume = within(dialog).getByRole('button', { name: 'Resume' });
    expect(document.activeElement).toBe(resume);
    expect(screen.getByTestId('board').closest('[aria-hidden="true"]')).not.toBeNull();
    expect(dialog.closest('[aria-hidden="true"]')).toBeNull();
  });

  it('says a wrong move in Practice mode in one sentence, with no engine move it would have to name', async () => {
    await open(0, 'practice');
    act(() => board.onMove!('h5e5')); // Qxe5+, not the mate on f7
    await flush();

    expect(post).toHaveBeenCalledWith('/api/woodpecker/programs/7/attempt', expect.objectContaining({ outcome: 'retry_mistake', played_moves: ['h5e5'] }));
    expect(screen.getByTestId('woodpecker-wrong').textContent).toBe('Not this move. Try again to find the winning move.');
    expect(screen.queryByText(/engine prefers/)).toBeNull();
    expect(board.movable).toBe(true); // and the player tries again
  });

  it('starts the puzzle clock from the time the server already counted', async () => {
    await open(65_000);
    const clock = screen.getByText('Puzzle Clock').nextElementSibling!;
    expect(clock.textContent).toBe('1:05');
    await flush(1000);
    expect(clock.textContent).toBe('1:06');
  });
});
