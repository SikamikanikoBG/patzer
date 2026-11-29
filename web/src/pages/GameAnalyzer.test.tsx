// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { get, post } = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
}));

vi.mock('../api', () => ({
  api: { get, post, put: vi.fn(), patch: vi.fn(), del: vi.fn() },
}));

vi.mock('../components/ChessBoard', () => ({
  default: () => <div data-testid="chess-board" />,
}));

import i18n from '../i18n';
import { useAuth } from '../state/auth';
import GameAnalyzer from './GameAnalyzer';

beforeAll(async () => {
  await i18n.changeLanguage('en');
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  useAuth.setState({
    loading: false,
    setupRequired: false,
    user: {
      id: 1,
      username: 'dad',
      role: 'user',
      created_at: '2026-11-29 12:00:00',
      profile: {
        user_id: 1,
        display_name: 'Dad',
        avatar_emoji: '♟',
        language: 'en',
        audience: 'intermediate',
        chesscom_username: 'mrs97',
        lichess_username: null,
        coach_behavior: 'on_demand',
        tts_enabled: 0,
        tts_voice: null,
        tts_rate: 1,
        tts_pitch: 1,
        board_theme: 'wood',
        piece_set: 'cburnett',
        site_theme: 'auto',
        blunder_warning: 1,
        sound_enabled: 0,
        sound_set: 'classic',
        move_sound_set: 'classic',
        kid_piece_emotions: 0,
      },
    },
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  useAuth.setState({ user: null });
});

function renderAnalyzer() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/review/1']}>
        <Routes>
          <Route path="/review/:id" element={<GameAnalyzer />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('GameAnalyzer → live analysis progress', () => {
  it('polls /api/analyze/status while analyzing, updates % and progress bar, and stops on completion', async () => {
    let resolveAnalyze!: (value: unknown) => void;
    const analyzePromise = new Promise((resolve) => {
      resolveAnalyze = resolve;
    });

    const statusReplies = [
      { analyzing: true, game_id: 1, done: 2, total: 4, percent: 50 },
      { analyzing: true, game_id: 1, done: 3, total: 4, percent: 75 },
    ];
    let statusIdx = 0;

    get.mockImplementation(async (path: string) => {
      if (path === '/api/games/1') {
        return {
          game: {
            id: 1,
            pgn: '1. e4 e5 2. Nf3 Nc6',
            white: 'Dad',
            black: 'Opponent',
            result: '1-0',
            user_color: 'white',
          },
          analysis: null,
        };
      }
      if (path === '/api/games/1/review') return { review: null };
      if (path === '/api/coach/status') return { configured: false };
      if (path === '/api/analyze/status?game_id=1') {
        const reply = statusReplies[Math.min(statusIdx, statusReplies.length - 1)];
        statusIdx++;
        return reply;
      }
      return {};
    });

    post.mockImplementation(async (path: string) => {
      if (path === '/api/analyze') return analyzePromise;
      return {};
    });

    renderAnalyzer();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    const runBtn = screen.getByRole('button', { name: /run engine analysis/i });
    fireEvent.click(runBtn);

    // Flush the immediate status poll
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(screen.getByRole('button', { name: /Analyzing… \(50%\)/ })).toBeDefined();
    const bar50 = screen.getByRole('progressbar');
    expect(bar50.getAttribute('aria-valuenow')).toBe('50');
    expect(screen.getByText(/2 \/ 4/)).toBeDefined();

    // Advance one polling interval (500ms) -> 75%
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });

    expect(screen.getByRole('button', { name: /Analyzing… \(75%\)/ })).toBeDefined();
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('75');
    expect(screen.getByText(/3 \/ 4/)).toBeDefined();

    // Resolve analysis -> progressbar disappears and polling stops
    const callsAtFinish = get.mock.calls.filter(([p]) => String(p).startsWith('/api/analyze/status')).length;
    await act(async () => {
      resolveAnalyze({
        analysis: {
          depth: 16,
          accuracy_white: 90,
          accuracy_black: 85,
          estimated_elo_white: 1500,
          estimated_elo_black: 1400,
          performance_white: 1500,
          performance_black: 1400,
          opening_eco: 'C44',
          opening_name: 'King Knight Opening',
          key_moments: [],
          phase_split: null,
          moves: [],
        },
        cached: false,
      });
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(screen.queryByRole('progressbar')).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    const callsAfter = get.mock.calls.filter(([p]) => String(p).startsWith('/api/analyze/status')).length;
    expect(callsAfter).toBe(callsAtFinish);
  });
});
