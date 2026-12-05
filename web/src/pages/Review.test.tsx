// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GameRow } from '../types';

const { get } = vi.hoisted(() => ({ get: vi.fn() }));

vi.mock('../api', () => ({
  api: { get, post: vi.fn(), put: vi.fn(), patch: vi.fn(), del: vi.fn() },
}));

import i18n from '../i18n';
import { useAuth } from '../state/auth';
import Review from './Review';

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
        chesscom_username: 'dadplays',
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

function gameRow(over: Partial<GameRow>): GameRow {
  return {
    id: 7,
    source: 'chesscom',
    external_id: 'https://www.chess.com/game/live/1',
    white: 'dadplays',
    black: 'rival',
    result: 'win',
    time_control: '600',
    time_class: 'rapid',
    eco: null,
    opening_name: null,
    rated: 0,
    user_rating_after: null,
    opponent_rating_after: null,
    end_time: '2026-12-05T10:00:00.000Z',
    user_color: 'white',
    analyzed: 0,
    accuracy_white: null,
    accuracy_black: null,
    performance_white: null,
    performance_black: null,
    bookmarked: 0,
    notes: null,
    analyzing: 0,
    analysis_percent: null,
    ...over,
  };
}

describe('Review → games imported in the background', () => {
  it('shows a newly imported game without a reload, marks it while it is analyzed, then shows its accuracy', async () => {
    const replies: Array<{ games: GameRow[] }> = [
      { games: [] },
      // The Chess.com sync imported a game and is analyzing it.
      { games: [gameRow({ analyzing: 1, analysis_percent: 40 })] },
      // Analysis done.
      { games: [gameRow({ analyzed: 1, accuracy_white: 90, accuracy_black: 85 })] },
    ];
    let listCalls = 0;
    get.mockImplementation(async (path: string) => {
      if (path === '/api/games?limit=100') {
        const reply = replies[Math.min(listCalls, replies.length - 1)]!;
        listCalls++;
        return reply;
      }
      return {};
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter><Review /></MemoryRouter>
      </QueryClientProvider>,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.queryByText('rival')).toBeNull();

    // Nobody clicks anything: the list refreshes by itself. (The short extra
    // step lets React Query deliver the result: it notifies on timeouts.)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(listCalls).toBe(2);
    expect(screen.getByText('rival')).toBeDefined();
    expect(screen.getByText(/Analyzing… \(40%\)/)).toBeDefined();

    // While a game is being analyzed the list refreshes often, so the result
    // shows up within seconds of the analysis finishing.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(listCalls).toBe(3);
    expect(screen.queryByText(/Analyzing…/)).toBeNull();
    expect(screen.getByText('90.0%')).toBeDefined();
    expect(screen.getByText('85.0%')).toBeDefined();
  });
});
