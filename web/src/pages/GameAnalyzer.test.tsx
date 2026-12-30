// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Chess } from 'chess.js';

const { get, post, del } = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  del: vi.fn(),
}));

vi.mock('../api', () => ({
  api: { get, post, put: vi.fn(), patch: vi.fn(), del },
}));

// Motion would animate the teacher's bubble; happy-dom can't, so plain divs.
vi.mock('framer-motion', () => ({
  motion: {
    div: ({ children, className, ...rest }: { children?: React.ReactNode; className?: string; 'data-testid'?: string }) => <div className={className} data-testid={rest['data-testid']}>{children}</div>,
  },
  AnimatePresence: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  useReducedMotion: () => false,
  useDragControls: () => ({ start: () => undefined }),
}));

let board: { fen: string; movable?: boolean; onMove?: (uci: string) => void };
vi.mock('../components/ChessBoard', () => ({
  default: (p: typeof board) => { board = p; return <div data-testid="chess-board" />; },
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
        ui_theme: 'classic',
        show_github_star: 1,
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
          <Route path="/review" element={<p>Game list</p>} />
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

describe('GameAnalyzer → the teacher', () => {
  // 1.e4 e5 2.Nf3 Nc6 3.Bc4 Nd4 4.Nxe5 Qg5 5.Nxf7 Qxg2 — Black's 4…Qg5 is a
  // key moment (ply 8), White's 5.Nxf7 the next one (ply 9).
  const sans = ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Nd4', 'Nxe5', 'Qg5', 'Nxf7', 'Qxg2'];
  const cls = (ply: number) => (ply === 8 ? 'mistake' : ply === 9 ? 'blunder' : 'good');
  const moves = sans.map((san, i) => ({
    ply: i + 1, san, uci: '', fen_before: `fen-${i}`, fen_after: '',
    eval_before_cp: 0, eval_after_cp: i + 1 === 9 ? -400 : 0,
    best_move_uci: null, best_move_san: i + 1 === 9 ? 'Nxd4' : san, best_pv: i + 1 === 9 ? ['Nxd4', 'Qxg2'] : [],
    centipawn_loss: i + 1 === 9 ? 400 : 0, classification: cls(i + 1),
  }));
  const keyMoments = [
    { ply: 8, side: 'black', san: 'Qg5', fen_before: '', classification: 'mistake', cp_loss: 150, win_pct_delta: 15, best_san: 'Qe7', best_pv: [] },
    { ply: 9, side: 'white', san: 'Nxf7', fen_before: '', classification: 'blunder', cp_loss: 400, win_pct_delta: 40, best_san: 'Nxd4', best_pv: [] },
  ];

  function mockGame() {
    get.mockImplementation(async (path: string) => {
      if (path === '/api/games/1') {
        return {
          game: { id: 1, pgn: '1. e4 e5 2. Nf3 Nc6 3. Bc4 Nd4 4. Nxe5 Qg5 5. Nxf7 Qxg2', white: 'Dad', black: 'Opponent', result: '0-1', user_color: 'white' },
          analysis: {
            depth: 16, accuracy_white: 70, accuracy_black: 80,
            estimated_elo_white: null, estimated_elo_black: null, performance_white: null, performance_black: null,
            opening_eco: null, opening_name: null,
            key_moments_json: JSON.stringify(keyMoments), phase_split_json: null, moves_json: JSON.stringify(moves),
          },
        };
      }
      if (path === '/api/games/1/review') return { review: null };
      if (path === '/api/coach/status') return { configured: false };
      return {};
    });
  }

  const plyCounter = () => screen.getByText(/^\d+ \/ 10$/).textContent;
  const teacher = () => screen.getByTestId('teacher-text').textContent;

  it('sums the game up in one sentence', async () => {
    mockGame();
    renderAnalyzer();
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    // A story, not statistics: who won and where it turned.
    expect(teacher()).toBe('You lost. The game turned here: on move 5 you made a serious mistake. Let\'s see what happened.');
  });

  it('fast-forwards move by move to a key moment and explains it there', async () => {
    mockGame();
    renderAnalyzer();
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(plyCounter()).toBe('0 / 10');

    fireEvent.click(screen.getByRole('button', { name: /start review/i }));
    // The first move is on the board at once; the rest follow one at a time.
    expect(plyCounter()).toBe('1 / 10');
    expect(teacher()).toMatch(/Fast-forwarding to 4…Qg5/);
    await act(async () => { await vi.advanceTimersByTimeAsync(190); });
    expect(plyCounter()).toBe('2 / 10');
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(plyCounter()).toBe('8 / 10');
    expect(teacher()).toMatch(/^A mistake: this gives away/);

    // Next key moment is one move away: no fast-forward needed.
    fireEvent.click(screen.getByRole('button', { name: /next key moment/i }));
    expect(plyCounter()).toBe('9 / 10');
    expect(teacher()).toMatch(/^A blunder: .* Better was Nxd4\.$/);
    expect(teacher()).not.toMatch(/%|pawns/);

    // Back to the first move, then rewind the moves in between to the previous moment.
    fireEvent.click(screen.getByTitle('First'));
    expect(plyCounter()).toBe('0 / 10');
    fireEvent.click(screen.getByRole('button', { name: /start review/i }));
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    fireEvent.click(screen.getByRole('button', { name: /next key moment/i }));
    fireEvent.click(screen.getByRole('button', { name: /previous key moment/i }));
    expect(plyCounter()).toBe('8 / 10');
  });

  it('keeps the key-moment and step buttons out of the part that scrolls', async () => {
    mockGame();
    renderAnalyzer();
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    const rail = screen.getByTestId('review-rail');
    const actions = screen.getByTestId('review-actions');
    expect(rail.contains(actions)).toBe(false);
    expect(within(actions).getByTitle('Next')).toBeTruthy();

    // Scrolled down to the moves: the next key moment brings the coach back.
    rail.scrollTop = 300;
    fireEvent.click(within(actions).getByRole('button', { name: /start review/i }));
    expect(rail.scrollTop).toBe(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(within(actions).getByRole('button', { name: /next key moment/i })).toBeTruthy();
  });

  it('explains a key moment in plain words from the coach\'s facts', async () => {
    mockGame();
    post.mockImplementation(async (path: string, body: { played_san: string; own_move: boolean }) => (
      path === '/api/coach/plain' && body.played_san === 'Nxf7' && body.own_move
        ? { text: 'Left unprotected after this move: knight on f7. Better: the knight takes on d4.' }
        : {}
    ));
    renderAnalyzer();
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    fireEvent.click(screen.getByRole('button', { name: /start review/i }));
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    fireEvent.click(screen.getByRole('button', { name: /next key moment/i }));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(teacher()).toBe('Left unprotected after this move: knight on f7. Better: the knight takes on d4.');
    post.mockReset();
  });

  it('lets you try your own move against the coach, take it back, and return to the game', async () => {
    mockGame();
    renderAnalyzer();
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    fireEvent.click(screen.getByRole('button', { name: /start review/i }));
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    fireEvent.click(screen.getByRole('button', { name: /next key moment/i }));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    const inGame = board.fen;
    expect(board.movable).toBeFalsy();

    // 5.Nxf7 is on the board: you try something else instead of it.
    fireEvent.click(screen.getByRole('button', { name: 'Try it yourself' }));
    expect(teacher()).toMatch(/^Your turn/);
    const before = board.fen;
    expect(before).not.toBe(inGame);
    expect(before.split(' ')[1]).toBe('w');
    expect(board.movable).toBe(true);

    const c = new Chess(before);
    const mine = c.move('a3'); const afterMine = c.fen();
    const his = c.move('Qxe5'); const afterHis = c.fen();
    post.mockImplementation(async (path: string) => (path === '/api/coach/try' ? {
      move: { san: mine.san, from: mine.from, to: mine.to, fen: afterMine }, classification: 'blunder',
      text: 'Ouch! I play: the queen takes the knight on e5.',
      reply: { san: his.san, from: his.from, to: his.to, fen: afterHis },
      over: null, eval_cp: -500, mate: null, best_san: 'Nxd4', story: { played: null, better: null },
    } : {}));
    act(() => board.onMove!('a2a3'));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(teacher()).toMatch(/^Ouch! I play/);
    expect(board.fen).toBe(afterMine);
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    expect(board.fen).toBe(afterHis);
    expect(board.movable).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Take back' }));
    expect(board.fen).toBe(before);
    fireEvent.click(screen.getByRole('button', { name: 'Back to the game' }));
    expect(board.fen).toBe(inGame);
    expect(board.movable).toBeFalsy();
    post.mockReset();
  });

  it('plays both scenarios of a key moment on the board, and goes back', async () => {
    mockGame();
    const before = 'r1b1kbnr/pppp1ppp/8/4N1q1/2BnP3/8/PPPP1PPP/RNBQK2R w KQkq - 1 5';
    const story = (text: string, result: string) => ({
      fen: before, result,
      moves: [{ san: 'Nxf7', from: 'e5', to: 'f7', fen: before, who: 'you', text }, { san: 'Qxg2', from: 'g5', to: 'g2', fen: before, who: 'the opponent', text: 'the queen takes the pawn on g2' }],
    });
    post.mockImplementation(async (path: string, body: { played_san: string }) => (
      path === '/api/coach/plain' && body.played_san === 'Nxf7'
        ? { text: 'Plain words.', story: { played: story('the knight takes the pawn on f7', 'the opponent wins a rook'), better: story('the knight goes back', 'nobody loses a piece') } }
        : {}
    ));
    renderAnalyzer();
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    fireEvent.click(screen.getByRole('button', { name: /start review/i }));
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    fireEvent.click(screen.getByRole('button', { name: /next key moment/i }));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    fireEvent.click(screen.getByRole('button', { name: 'What happens next' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(750); });
    expect(teacher()).toBe('You: the knight takes the pawn on f7.');
    await act(async () => { await vi.advanceTimersByTimeAsync(1550); });
    expect(teacher()).toBe('The opponent wins a rook.');
    fireEvent.click(screen.getByRole('button', { name: 'The better move' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(750); });
    expect(teacher()).toBe('You: the knight goes back.');
    fireEvent.click(screen.getByRole('button', { name: 'Back to the game' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(teacher()).toBe('Plain words.');
    post.mockReset();
  });

  it('stops fast-forwarding when you step through the moves yourself', async () => {
    mockGame();
    renderAnalyzer();
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    fireEvent.click(screen.getByRole('button', { name: /start review/i }));
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    const at = plyCounter();
    fireEvent.click(screen.getByTitle('Previous'));
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(Number(plyCounter()!.split(' ')[0])).toBe(Number(at!.split(' ')[0]) - 1);
  });

  it('on a phone: one screen with the coach, the board and a bottom bar; the rest in a sheet', async () => {
    const realMatchMedia = window.matchMedia;
    window.matchMedia = ((q: string) => ({
      matches: q.includes('max-width: 1023px'), media: q,
      addEventListener: () => undefined, removeEventListener: () => undefined,
    })) as unknown as typeof window.matchMedia;
    try {
      mockGame();
      renderAnalyzer();
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(screen.getByTestId('phone-review')).toBeTruthy();
      expect(screen.getByTestId('coach-character').getAttribute('data-mood')).toBe('neutral');
      expect(teacher()).toMatch(/^You lost/);
      // The engine lines, explorer and move list are not on the page until asked for.
      expect(screen.queryByTestId('review-sheet')).toBeNull();

      fireEvent.click(screen.getByRole('button', { name: /start review/i }));
      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
      expect(teacher()).toMatch(/^A mistake: this gives away/);
      expect(screen.getByTestId('coach-character').getAttribute('data-mood')).toBe('worried');

      fireEvent.click(screen.getByRole('button', { name: 'More' }));
      const sheet = screen.getByTestId('review-sheet');
      // The move list and Key moments live in the sheet on a phone (#163).
      expect(within(sheet).getByRole('button', { name: /^Moves$/ })).toBeTruthy();
      expect(within(sheet).getByRole('button', { name: /Key moments/ })).toBeTruthy();
    } finally {
      window.matchMedia = realMatchMedia;
    }
  });
});

describe('GameAnalyzer → the teacher without an engine line', () => {
  it('names the better move without empty brackets', async () => {
    const moves = ['e4', 'e5'].map((san, i) => ({
      ply: i + 1, san, uci: '', fen_before: '', fen_after: '', eval_before_cp: 0, eval_after_cp: 0,
      best_move_uci: null, best_move_san: i === 1 ? 'c5' : san, best_pv: [], centipawn_loss: i === 1 ? 120 : 0,
      classification: i === 1 ? 'mistake' : 'book',
    }));
    get.mockImplementation(async (path: string) => {
      if (path === '/api/games/1') {
        return {
          game: { id: 1, pgn: '1. e4 e5', white: 'Dad', black: 'Opponent', result: '*', user_color: 'white' },
          analysis: {
            depth: 16, accuracy_white: 90, accuracy_black: 80, estimated_elo_white: null, estimated_elo_black: null,
            performance_white: null, performance_black: null, opening_eco: null, opening_name: null,
            key_moments_json: JSON.stringify([{ ply: 2, side: 'black', san: 'e5', fen_before: '', classification: 'mistake', cp_loss: 120, win_pct_delta: 12, best_san: 'c5', best_pv: [] }]),
            phase_split_json: null, moves_json: JSON.stringify(moves),
          },
        };
      }
      if (path === '/api/games/1/review') return { review: null };
      if (path === '/api/coach/status') return { configured: false };
      return {};
    });
    renderAnalyzer();
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    fireEvent.click(screen.getByRole('button', { name: /start review/i }));
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(screen.getByTestId('teacher-text').textContent).toMatch(/Better was c5\.$/);
  });
});

describe('GameAnalyzer → the board follows the analysis', () => {
  async function start() {
    let done = 0;
    let running = true;
    const run = { to: (n: number) => { done = n; }, end: () => { running = false; } };
    get.mockImplementation(async (path: string) => {
      if (path === '/api/games/1') {
        return {
          game: { id: 1, pgn: '1. e4 e5 2. Nf3 Nc6', white: 'Dad', black: 'Opponent', result: '1-0', user_color: 'white' },
          analysis: null,
          analysis_progress: running ? { done, total: 4, percent: 0 } : null,
        };
      }
      if (path === '/api/games/1/review') return { review: null };
      if (path === '/api/analyze/status?game_id=1') return running ? { analyzing: true, game_id: 1, done, total: 4, percent: done * 25 } : { analyzing: false };
      return {};
    });
    renderAnalyzer();
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    return run;
  }
  // In steps: React renders when each act ends, and only then does the board start walking.
  const tick = async () => {
    for (let i = 0; i < 6; i++) await act(async () => { await vi.advanceTimersByTimeAsync(500); });
  };

  it('shows the move being analyzed and goes back to the start at the end', async () => {
    const run = await start();
    await tick();
    expect(screen.getAllByText('1.e4', { selector: 'span' }).length).toBeGreaterThan(1);
    expect(screen.getByText('1 / 4')).toBeTruthy();
    run.to(2);
    await tick();
    // Under the progress bar and in the move bar.
    expect(screen.getAllByText('2.Nf3', { selector: 'span' }).length).toBeGreaterThan(1);
    expect(screen.queryByText('starting position')).toBeNull();
    expect(screen.getByText('3 / 4')).toBeTruthy();
    run.end();
    await tick();
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(screen.getByText('0 / 4')).toBeTruthy();
  });

  it('leaves the board alone once you go to a move yourself', async () => {
    const run = await start();
    run.to(1);
    await tick();
    fireEvent.keyDown(window, { key: 'End' });
    run.to(2);
    await tick();
    expect(screen.getByText('4 / 4')).toBeTruthy();
    run.end();
    await tick();
    expect(screen.getByText('4 / 4')).toBeTruthy();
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
    expect(screen.getByRole('progressbar').parentElement!.textContent).toContain('2 / 4');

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
describe('GameAnalyzer live hints on the move card', () => {
  async function showRookMove({ played, best, hint, hasAnalysis = true }: {
    played: 'Rb5' | 'Rb2'; best?: 'Rb5' | 'Rb2'; hint?: 'Rb5' | 'Rb2'; hasAnalysis?: boolean;
  }) {
    const chess = new Chess('8/7k/8/8/8/8/8/1R5K w - - 0 1');
    const move = chess.move(played);
    chess.move('Kg6');
    const rookUci = (san: string) => `b1b${san.at(-1)}`;
    const moves = [{
      ply: 1, san: played, uci: rookUci(played), fen_before: move.before, fen_after: move.after,
      best_move_san: best, best_move_uci: best && rookUci(best), best_pv: best ? [best, 'Kg6'] : [],
      eval_before_cp: -120, eval_after_cp: -240, centipawn_loss: 120, classification: 'mistake',
    }];
    const analysis = { depth: 16, accuracy_white: 90, accuracy_black: 85 };
    let analyzed = hasAnalysis;
    get.mockImplementation(async (path: string) => {
      if (path === '/api/games/1') return {
        game: { id: 1, pgn: chess.pgn(), white: 'Player', black: 'Stockfish', user_color: 'white' },
        live_hints: hint ? { 1: { san: hint, uci: rookUci(hint) } } : undefined,
        analysis: analyzed ? { ...analysis, moves_json: JSON.stringify(moves) } : null,
      };
      return {};
    });
    post.mockImplementation(async (path: string) => {
      if (path !== '/api/analyze') return {};
      analyzed = true;
      return { analysis: { ...analysis, moves, key_moments: [] }, cached: false };
    });
    renderAnalyzer();
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
  }

  it('names the latest hint without saying the earlier move followed it', async () => {
    await showRookMove({ played: 'Rb5', hint: 'Rb2', best: 'Rb2' });
    expect(screen.getByText('The live hint was Rb2.')).toBeDefined();
    expect(screen.getByText('Game Review also suggests Rb2.')).toBeDefined();
    expect(screen.queryByText(/You followed the live hint/)).toBeNull();
  });

  it('explains the review alternative with its line and the followed move’s evaluation', async () => {
    await showRookMove({ played: 'Rb2', hint: 'Rb2', best: 'Rb5' });
    expect(screen.getByText('You followed the live hint Rb2.')).toBeDefined();
    expect(screen.getByText('Game Review suggests Rb5 here.')).toBeDefined();
    expect(screen.getByText('Review line · Rb5 Kg6')).toBeDefined();
    expect(screen.getByText('From White’s perspective, Rb5 scores −1.20 versus −2.40 after Rb2.')).toBeDefined();
    expect(screen.queryByText(/deeper/i)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.queryByText(/live hint/i)).toBeNull();
  });

  it('confirms agreement and explains the disadvantage still present', async () => {
    await showRookMove({ played: 'Rb2', hint: 'Rb2', best: 'Rb2' });
    expect(screen.getByText('You followed the live hint Rb2.')).toBeDefined();
    expect(screen.getByText('Game Review also suggests Rb2.')).toBeDefined();
    expect(screen.getByText('Game Review still favors Black (−1.20 from White’s perspective).')).toBeDefined();
  });

  it('does not attribute the played move’s evaluation to the unplayed hint', async () => {
    await showRookMove({ played: 'Rb5', hint: 'Rb2', best: 'Rb5' });
    expect(screen.getByText('The live hint was Rb2.')).toBeDefined();
    expect(screen.getByText('Game Review suggests Rb5 here.')).toBeDefined();
    expect(screen.getByText('Game Review evaluates Rb5 at −1.20 from White’s perspective.')).toBeDefined();
    expect(screen.queryByText(/versus/)).toBeNull();
  });

  it('shows a saved hint before analysis is available', async () => {
    await showRookMove({ played: 'Rb2', hint: 'Rb2', hasAnalysis: false });
    expect(screen.getByText('You followed the live hint Rb2.')).toBeDefined();
    expect(screen.queryByText(/Game Review suggests/)).toBeNull();
  });

  it('keeps the usual review after analyzing an old game with no saved hint', async () => {
    await showRookMove({ played: 'Rb5', best: 'Rb2', hasAnalysis: false });
    fireEvent.click(screen.getByRole('button', { name: 'Run engine analysis' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByText('best: Rb2')).toBeDefined();
    expect(screen.queryByText(/live hint/i)).toBeNull();
  });
});

it('does not assign the scored line to a different review recommendation', async () => {
  const chess = new Chess('8/7k/8/8/8/8/8/1R5K w - - 0 1');
  const played = chess.move('Rb2');
  chess.move('Kg6');
  get.mockImplementation(async (path: string) => {
    if (path !== '/api/games/1') return {};
    return {
      game: { id: 1, pgn: chess.pgn(), white: 'Player', black: 'Stockfish', user_color: 'white' },
      live_hints: { 1: { san: 'Rb2', uci: 'b1b2' } },
      analysis: {
        depth: 16, accuracy_white: 90, accuracy_black: 85,
        moves_json: JSON.stringify([{
          ply: 1, san: 'Rb2', uci: 'b1b2', fen_before: played.before, fen_after: played.after,
          best_move_san: 'Rb5', best_move_uci: 'b1b5', best_pv: ['Rb2', 'Kg6'],
          eval_before_cp: -120, eval_after_cp: -240, centipawn_loss: 120, classification: 'mistake',
        }]),
      },
    };
  });

  renderAnalyzer();
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  fireEvent.click(screen.getByRole('button', { name: 'Next' }));

  expect(screen.getByText('Game Review suggests Rb5 here.')).toBeDefined();
  expect(screen.queryByText(/Rb5 scores|Game Review evaluates Rb5 at/)).toBeNull();
});

describe('Delete game', () => {
  const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });
  const button = () => screen.queryByRole('button', { name: 'Delete game' }) as HTMLButtonElement | null;
  const gameReads = () => get.mock.calls.filter(([path]) => path === '/api/games/1').length;

  async function showGame(source: string, analysis_progress: object | null = null, analysis: object | null = null) {
    get.mockImplementation(async (path: string) => {
      if (path === '/api/games/1') {
        return { game: { id: 1, source, pgn: '1. e4 e5', white: 'Dad', black: 'Opponent', result: '1-0', user_color: 'white' }, analysis, analysis_progress };
      }
      if (path.startsWith('/api/analyze/status')) return { analyzing: true, game_id: 1, done: 1, total: 4, percent: 25 };
      return {};
    });
    renderAnalyzer();
    await settle();
  }

  afterEach(() => vi.unstubAllGlobals());

  it.each(['chesscom', 'lichess', 'played', 'pvp'])('is not offered for a %s game', async (source) => {
    await showGame(source);
    expect(screen.getByRole('button', { name: 'Flip' })).toBeDefined();
    expect(button()).toBeNull();
  });

  it('is offered on an analyzed game too', async () => {
    await showGame('imported', null, { depth: 12, accuracy_white: 90, accuracy_black: 80, moves_json: '[]' });
    expect(screen.queryByRole('button', { name: 'Run engine analysis' })).toBeNull();
    expect(button()).not.toBeNull();
  });

  it('asks first, and keeps the game when the answer is no', async () => {
    const ask = vi.fn((_question: string) => false);
    vi.stubGlobal('confirm', ask);
    await showGame('imported');
    fireEvent.click(button()!);
    await settle();
    expect(ask.mock.calls[0]![0]).toMatch(/analysis, your notes and the puzzles/);
    expect(del).not.toHaveBeenCalled();
    expect(button()).not.toBeNull();
  });

  it('deletes an imported game, goes back to the list and does not read the game again', async () => {
    vi.stubGlobal('confirm', () => true);
    del.mockResolvedValue({ ok: true });
    await showGame('imported');
    const reads = gameReads();
    fireEvent.click(button()!);
    await settle();
    expect(del.mock.calls).toEqual([['/api/games/1']]);
    expect(screen.getByText('Game list')).toBeDefined();
    expect(gameReads()).toBe(reads);
  });

  it('says so when it fails, and stays on the game', async () => {
    vi.stubGlobal('confirm', () => true);
    del.mockRejectedValue(new Error('HTTP 500'));
    await showGame('imported');
    fireEvent.click(button()!);
    await settle();
    expect(screen.getByRole('alert').textContent).toBe('The game could not be deleted. Please try again.');
    expect(button()!.disabled).toBe(false);
  });

  it('is locked while the game is being analyzed', async () => {
    await showGame('imported', { done: 1, total: 4, percent: 25 });
    expect(button()!.disabled).toBe(true);
  });
});
