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
        hint_mode: 'depth',
        hint_depth: 12,
        hint_duration_ms: 2500,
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
    let resolveStatus!: (value: unknown) => void;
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
        if (statusIdx === 0) {
          statusIdx++;
          return new Promise((resolve) => { resolveStatus = resolve; });
        }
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

    const view = renderAnalyzer();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    const runBtn = screen.getByRole('button', { name: /run engine analysis/i });
    fireEvent.click(runBtn);

    expect(screen.getByRole('button', { name: /Analyzing… \(…%\)/ })).toBeDefined();
    expect(screen.queryByRole('progressbar')).toBeNull();

    await act(async () => {
      resolveStatus(statusReplies[0]);
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(screen.getByRole('button', { name: /Analyzing… \(50%\)/ })).toBeDefined();
    const bar50 = screen.getByRole('progressbar');
    expect(bar50.getAttribute('aria-valuenow')).toBe('50');
    expect(screen.getByText(/2 \/ 4/)).toBeDefined();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });

    expect(screen.getByRole('button', { name: /Analyzing… \(75%\)/ })).toBeDefined();
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('75');
    expect(screen.getByText(/3 \/ 4/)).toBeDefined();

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

    view.unmount();
  });

  it('stops polling when unmounted mid-analysis', async () => {
    const neverResolves = new Promise(() => {});
    get.mockImplementation(async (path: string) => {
      if (path === '/api/games/1') {
        return {
          game: { id: 1, pgn: '1. e4 e5', white: 'Dad', black: 'Opponent', result: '1-0', user_color: 'white' },
          analysis: null,
        };
      }
      if (path === '/api/games/1/review') return { review: null };
      if (path === '/api/coach/status') return { configured: false };
      if (path === '/api/analyze/status?game_id=1') {
        return { analyzing: true, game_id: 1, done: 1, total: 2, percent: 50 };
      }
      return {};
    });
    post.mockImplementation(async (path: string) => (path === '/api/analyze' ? neverResolves : {}));

    const view = renderAnalyzer();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    fireEvent.click(screen.getByRole('button', { name: /run engine analysis/i }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    const callsBeforeUnmount = get.mock.calls.filter(([p]) => String(p).startsWith('/api/analyze/status')).length;
    view.unmount();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    const callsAfterUnmount = get.mock.calls.filter(([p]) => String(p).startsWith('/api/analyze/status')).length;
    expect(callsAfterUnmount).toBe(callsBeforeUnmount);
  });
});

describe('GameAnalyzer → analysis already running on the server', () => {
  it('shows the background run with its progress, keeps Analyze locked, and loads the result when it ends', async () => {
    let finished = false;
    const statusReplies = [
      { analyzing: true, game_id: 1, done: 2, total: 4, percent: 50 },
      { analyzing: false },
    ];
    let statusIdx = 0;

    get.mockImplementation(async (path: string) => {
      if (path === '/api/games/1') {
        return {
          game: { id: 1, pgn: '1. e4 e5 2. Nf3 Nc6', white: 'Dad', black: 'Opponent', result: '1-0', user_color: 'white' },
          analysis: finished
            ? {
                depth: 14, accuracy_white: 90, accuracy_black: 85,
                estimated_elo_white: 1500, estimated_elo_black: 1400,
                performance_white: 1500, performance_black: 1400,
                opening_eco: 'C44', opening_name: 'King Knight Opening',
                key_moments_json: '[]', phase_split_json: null, moves_json: '[]',
              }
            : null,
          // The Chess.com sync started this analysis, not this page.
          analysis_progress: finished ? null : { done: 1, total: 4, percent: 25 },
        };
      }
      if (path === '/api/games/1/review') return { review: null };
      if (path === '/api/coach/status') return { configured: false };
      if (path === '/api/analyze/status?game_id=1') {
        const reply = statusReplies[Math.min(statusIdx, statusReplies.length - 1)]!;
        statusIdx++;
        if (!reply.analyzing) finished = true;
        return reply;
      }
      return {};
    });

    renderAnalyzer();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    // No "Run engine analysis" to click: the button says it is analyzing and is locked.
    expect(screen.queryByRole('button', { name: /run engine analysis/i })).toBeNull();
    const busyBtn = screen.getByRole('button', { name: /Analyzing… \(50%\)/ }) as HTMLButtonElement;
    expect(busyBtn.disabled).toBe(true);
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('50');
    expect(screen.getByText(/2 \/ 4/)).toBeDefined();

    fireEvent.click(busyBtn);
    expect(post).not.toHaveBeenCalled();

    // The run ends: the page fetches the game again and shows the analysis.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(screen.queryByRole('button', { name: /Analyzing…/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /run engine analysis/i })).toBeNull();
    expect(get.mock.calls.filter(([p]) => p === '/api/games/1').length).toBe(2);
    expect(post).not.toHaveBeenCalled();

    // Polling stops once the run is over.
    const callsAtEnd = get.mock.calls.filter(([p]) => String(p).startsWith('/api/analyze/status')).length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(get.mock.calls.filter(([p]) => String(p).startsWith('/api/analyze/status')).length).toBe(callsAtEnd);
  });
});
