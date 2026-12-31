// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigate, type NavigateFunction } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Chess } from 'chess.js';
import { Chessground } from 'chessground';
import { useAuth, type User } from '../state/auth';

const cgApi = {
  set: vi.fn(),
  setShapes: vi.fn(),
  redrawAll: vi.fn(),
  destroy: vi.fn(),
};
vi.mock('chessground', () => ({ Chessground: vi.fn(() => cgApi) }));

const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('../api', () => ({ api: { get, post } }));

vi.mock('framer-motion', () => ({
  motion: {
    div: ({ children, className, style }: { children?: React.ReactNode; className?: string; style?: React.CSSProperties }) => (
      <div className={className} style={style}>{children}</div>
    ),
  },
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, options?: { defaultValue?: string; [key: string]: unknown }) => {
      let value = options?.defaultValue ?? _key;
      for (const [k, replacement] of Object.entries(options ?? {})) {
        if (k !== 'defaultValue') value = value.replace(`{{${k}}}`, String(replacement));
      }
      return value;
    },
  }),
}));

import Lab from './Lab';

function renderLab(initialEntry: string | { pathname?: string; search?: string; hash?: string; state?: unknown } = '/lab') {
  const qc = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[initialEntry as never]}>
        <Lab />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  post.mockReset();
  get.mockReset();
  // Lab remembers its engine-analysis prefs and, for the tab, its answers;
  // every test starts from defaults and an engine that has seen nothing.
  localStorage.clear();
  sessionStorage.clear();
});

afterEach(cleanup);

describe('Lab position analysis bar (EvalBar)', () => {
  it('renders Lab with an eval bar showing 0.0 initially', async () => {
    renderLab();
    expect(screen.getByText('Lab')).toBeTruthy();
    // Neutral eval bar chip
    expect(screen.getByText('0.0')).toBeTruthy();
    // Flip and Reset controls
    expect(screen.getByRole('button', { name: 'Flip board' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reset' })).toBeTruthy();
  });

  it('updates eval bar with centipawn evaluation when White is ahead', async () => {
    const startFen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
    post.mockResolvedValueOnce({
      fen: startFen,
      depth: 12,
      lines: [
        { uci: 'e2e4', san: 'e4', pv_san: ['e4', 'e5'], cp: 150, mate: null, multipv: 1 },
      ],
    });

    renderLab();
    const analyzeBtn = screen.getByRole('button', { name: 'Analyze' });
    await act(async () => {
      fireEvent.click(analyzeBtn);
    });

    expect(post).toHaveBeenCalledWith('/api/analyze/position', expect.objectContaining({
      fen: startFen,
      depth: 12,
      lines: 5,
    }));

    // +1.5 for White
    expect(await screen.findByText('+1.5')).toBeTruthy();
    expect(screen.getByText('e4')).toBeTruthy();
  });

  it('inverts centipawn evaluation for Black to move to preserve White perspective', async () => {
    // Black to move: 1. e4 e5. Black's best move has cp: 80 (meaning Black is +0.80)
    const fenBlackToMove = 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
    post.mockResolvedValueOnce({
      fen: fenBlackToMove,
      depth: 12,
      lines: [
        { uci: 'g8f6', san: 'Nf6', pv_san: ['Nf6', 'b1c3'], cp: 80, mate: null, multipv: 1 },
      ],
    });

    renderLab();
    const fenInput = screen.getByPlaceholderText(/Paste a FEN/i);
    fireEvent.change(fenInput, { target: { value: fenBlackToMove } });
    fireEvent.click(screen.getByRole('button', { name: 'Set' }));

    const analyzeBtn = screen.getByRole('button', { name: 'Analyze' });
    await act(async () => {
      fireEvent.click(analyzeBtn);
    });

    // White perspective is -0.8
    expect(await screen.findByText('−0.8')).toBeTruthy();
  });

  it('displays mate on eval bar when engine finds mate', async () => {
    const startFen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
    post.mockResolvedValueOnce({
      fen: startFen,
      depth: 12,
      lines: [
        { uci: 'd1h5', san: 'Qh5#', pv_san: ['Qh5#'], cp: null, mate: 1, multipv: 1 },
      ],
    });

    renderLab();
    const analyzeBtn = screen.getByRole('button', { name: 'Analyze' });
    await act(async () => {
      fireEvent.click(analyzeBtn);
    });

    expect(await screen.findByText('M1')).toBeTruthy();
  });

  it('immediately shows mate for checkmate positions without engine call', async () => {
    // Fool's mate: 1. f3 e5 2. g4 Qh4# (White is checkmated)
    const foolsMate = 'rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3';
    renderLab();

    const fenInput = screen.getByPlaceholderText(/Paste a FEN/i);
    fireEvent.change(fenInput, { target: { value: foolsMate } });
    fireEvent.click(screen.getByRole('button', { name: 'Set' }));

    // White is checkmated -> Black has mate (M1)
    expect(screen.getByText('M1')).toBeTruthy();
    expect(post).not.toHaveBeenCalled();
  });

  it('flips the board and eval bar orientation', async () => {
    renderLab();
    const flipBtn = screen.getByRole('button', { name: 'Flip board' });
    fireEvent.click(flipBtn);
    expect(screen.getByText('0.0')).toBeTruthy();
  });

  it('shows 0.0 eval on stalemate positions', async () => {
    // Stalemate: Black king at a8 has no legal moves and is not in check
    const stalemateFen = 'k7/8/1Q6/8/8/8/8/7K b - - 0 1';
    renderLab();

    const fenInput = screen.getByPlaceholderText(/Paste a FEN/i);
    fireEvent.change(fenInput, { target: { value: stalemateFen } });
    fireEvent.click(screen.getByRole('button', { name: 'Set' }));

    expect(screen.getByText('0.0')).toBeTruthy();
  });

  it('restores cached evaluation when navigating back through moves', async () => {
    const startFen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
    post.mockResolvedValueOnce({
      fen: startFen,
      depth: 12,
      lines: [
        { uci: 'e2e4', san: 'e4', pv_san: ['e4', 'e5'], cp: 40, mate: null, multipv: 1 },
      ],
    });

    renderLab();
    // 1. Analyze initial position
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Analyze' }));
    });
    expect(await screen.findByText('+0.4')).toBeTruthy();

    // 2. Play e4 from line button
    fireEvent.click(screen.getByRole('button', { name: 'e4' }));

    // Board moved to e4, new position is unanalyzed
    expect(screen.getByText('0.0')).toBeTruthy();

    // 3. Step back to the start in the moves history
    fireEvent.click(screen.getByRole('button', { name: 'First' }));

    // Cached evaluation for start position should be immediately restored (+0.4)
    expect(screen.getByText('+0.4')).toBeTruthy();
  });

  it('renders Analyze button in Engine analysis panel and Play from here under the board', async () => {
    renderLab();
    const analyzeBtn = screen.getByRole('button', { name: 'Analyze' });
    expect(analyzeBtn).toBeTruthy();
    // There is also the play from here link
    expect(screen.getByRole('link', { name: /Play from here/i })).toBeTruthy();
  });

  it('loads initial position from URL hash', async () => {
    const customFen = 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3';
    renderLab(`/lab#${encodeURI(customFen)}`);
    expect(screen.getByText(customFen)).toBeTruthy();
  });

  it('loads full game from state, positions at target ply, and triggers auto-analysis', async () => {
    post.mockResolvedValue({
      fen: 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3',
      depth: 12,
      lines: [
        { uci: 'f1b5', san: 'Bb5', pv_san: ['Bb5', 'a6'], cp: 25, mate: null, multipv: 1 },
      ],
    });

    renderLab({
      pathname: '/lab',
      search: '?game=42&ply=3',
      state: {
        gameId: 42,
        pgn: '1. e4 e5 2. Nf3 Nc6',
        ply: 3,
        userColor: 'black',
        gameTitle: 'PlayerA vs PlayerB',
      },
    });

    // Subtitle shows gameTitle
    expect(screen.getByText('PlayerA vs PlayerB')).toBeTruthy();
    // Navigation shows ply 3 / 4
    expect(screen.getByText('3 / 4')).toBeTruthy();
    // Auto-analysis was called on the position after move 3 (Nf3)
    await waitFor(() => {
      expect(post).toHaveBeenCalledWith('/api/analyze/position', expect.objectContaining({
        depth: 12,
        lines: 5,
      }));
    });
  });

  it('analyzes whole game starting from the specific position', async () => {
    const fensCalled: string[] = [];
    post.mockImplementation((url, body: { fen: string }) => {
      if (url === '/api/analyze/position') {
        fensCalled.push(body.fen);
        return Promise.resolve({
          fen: body.fen,
          depth: 12,
          lines: [{ uci: 'e2e4', san: 'e4', pv_san: ['e4'], cp: 20, mate: null, multipv: 1 }],
        });
      }
      return Promise.reject(new Error('not handled'));
    });

    renderLab({
      pathname: '/lab',
      state: {
        pgn: '1. e4 e5 2. Nf3', // 3 plies: 1. e4 (ply 1), 1... e5 (ply 2), 2. Nf3 (ply 3)
        ply: 2, // starting from move 2 (1... e5)
      },
    });

    // Wait for initial auto-analyze to fire and finish
    await waitFor(() => expect(fensCalled.length).toBe(1));
    fensCalled.length = 0; // Clear auto-analyze call

    const analyzeGameBtn = screen.getAllByRole('button', { name: /Analyze whole game/i })[0];
    await act(async () => {
      fireEvent.click(analyzeGameBtn);
    });

    // The order must start from ply 2, then ply 3, then ply 1, then start position (ply 0)!
    expect(fensCalled.length).toBe(4);
    // Move 2 FEN: 1. e4 e5
    expect(fensCalled[0]).toContain('rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq');
    // Move 3 FEN: 1. e4 e5 2. Nf3
    expect(fensCalled[1]).toContain('rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq');
    // Move 1 FEN: 1. e4
    expect(fensCalled[2]).toContain('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq');
    // Start FEN:
    expect(fensCalled[3]).toContain('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq');
  });

  it('fetches game fallback from query param when state is absent', async () => {
    get.mockResolvedValueOnce({
      game: {
        id: 99,
        pgn: '1. d4 d5',
        white: 'WhitePlayer',
        black: 'BlackPlayer',
        user_color: 'white',
      },
      analysis: null,
    });
    post.mockResolvedValue({
      fen: 'rnbqkbnr/ppp1pppp/8/3p4/3P4/8/PPP1PPPP/RNBQKBNR w KQkq - 0 2',
      depth: 12,
      lines: [],
    });

    renderLab({
      pathname: '/lab',
      search: '?game=99&ply=2',
    });

    expect(get).toHaveBeenCalledWith('/api/games/99');
    expect(await screen.findByText('WhitePlayer vs BlackPlayer')).toBeTruthy();
    expect(await screen.findByText('2 / 2')).toBeTruthy();
  });

  it('navigates through moves using next/prev buttons and arrow keys', async () => {
    post.mockResolvedValue({
      fen: 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2',
      depth: 12,
      lines: [],
    });

    renderLab({
      pathname: '/lab',
      state: {
        pgn: '1. e4 e5 2. Nf3',
        ply: 2,
      },
    });

    expect(screen.getByText('2 / 3')).toBeTruthy();

    // Click Previous
    const prevBtn = screen.getByRole('button', { name: 'Previous' });
    fireEvent.click(prevBtn);
    expect(screen.getByText('1 / 3')).toBeTruthy();

    // Click Next
    const nextBtn = screen.getByRole('button', { name: 'Next' });
    fireEvent.click(nextBtn);
    expect(screen.getByText('2 / 3')).toBeTruthy();

    // Keyboard ArrowRight
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(screen.getByText('3 / 3')).toBeTruthy();

    // Keyboard ArrowLeft
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(screen.getByText('2 / 3')).toBeTruthy();
  });

  it('renders full AnalysisResult from router state with MoveList, classification glyphs, and phase split', async () => {
    post.mockResolvedValue({
      fen: 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3',
      depth: 16,
      lines: [],
    });

    const mockAnalysis = {
      depth: 16,
      accuracy_white: 85.5,
      accuracy_black: 78.2,
      estimated_elo_white: 1600,
      estimated_elo_black: 1550,
      performance_white: 1620,
      performance_black: 1530,
      opening_eco: 'C44',
      opening_name: "King's Knight Opening",
      key_moments: [],
      phase_split: {
        opening: { from_ply: 1, to_ply: 4 },
        middlegame: { from_ply: 5, to_ply: 10 },
      },
      moves: [
        {
          ply: 1,
          san: 'e4',
          uci: 'e2e4',
          classification: 'book',
          eval_after_cp: 20,
          fen_after: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1',
        },
        {
          ply: 2,
          san: 'e5',
          uci: 'e7e5',
          classification: 'best',
          eval_after_cp: 15,
          fen_after: 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2',
        },
        {
          ply: 3,
          san: 'Nf3',
          uci: 'g1f3',
          classification: 'great',
          eval_after_cp: 30,
          best_move_san: 'Nf3',
          fen_after: 'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2',
        },
        {
          ply: 4,
          san: 'Nc6',
          uci: 'b8c6',
          classification: 'inaccuracy',
          eval_after_cp: 45,
          fen_after: 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3',
        },
      ],
    };

    renderLab({
      pathname: '/lab',
      state: {
        pgn: '1. e4 e5 2. Nf3 Nc6',
        ply: 3,
        analysis: mockAnalysis,
      },
    });

    // MoveList has White and Black headers
    expect(screen.getByText('review.white')).toBeTruthy();
    expect(screen.getByText('review.black')).toBeTruthy();

    // Check phase split rendered in MoveList
    expect(screen.getByText('review.opening')).toBeTruthy();

    // Moves e4, e5, Nf3, Nc6 are displayed in MoveList
    expect(screen.getByRole('button', { name: 'e4' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'e5' })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Nf3' })[0]).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Nc6' })).toBeTruthy();

    // Clicking move in MoveList navigates to that ply
    fireEvent.click(screen.getByRole('button', { name: 'e4' }));
    expect(screen.getByText('1 / 4')).toBeTruthy();
  });

  it('preserves stable White-perspective evaluation and mate on EvalBar when stepping through moves', async () => {
    const mockAnalysis = {
      depth: 16,
      accuracy_white: 75,
      accuracy_black: 80,
      estimated_elo_white: null,
      estimated_elo_black: null,
      performance_white: null,
      performance_black: null,
      opening_eco: null,
      opening_name: null,
      key_moments: [],
      moves: [
        {
          ply: 1,
          san: 'e4',
          uci: 'e2e4',
          eval_after_cp: 20,
          fen_after: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1',
          classification: 'book' as const,
          centipawn_loss: 0,
        },
        {
          ply: 2,
          san: 'e5',
          uci: 'e7e5',
          eval_after_cp: 15,
          fen_after: 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2',
          classification: 'book' as const,
          centipawn_loss: 0,
        },
        {
          ply: 3,
          san: 'Qh5',
          uci: 'd1h5',
          eval_after_cp: -9910,
          mate_after: -9, // Black mates White in 9
          fen_after: 'rnbqkbnr/pppp1ppp/8/4p2Q/4P3/8/PPPP1PPP/RNB1KBNR b KQkq - 1 2',
          classification: 'blunder' as const,
          centipawn_loss: 800,
        },
        {
          ply: 4,
          san: 'Nc6',
          uci: 'b8c6',
          eval_after_cp: -9910,
          mate_after: -9, // Black still mates White in 9
          fen_after: 'r1bqkbnr/pppp1ppp/2n5/4p2Q/4P3/8/PPPP1PPP/RNB1KBNR w KQkq - 2 3',
          classification: 'best' as const,
          centipawn_loss: 0,
        },
      ],
    };

    renderLab({
      pathname: '/lab',
      state: {
        pgn: '1. e4 e5 2. Qh5 Nc6',
        ply: 3,
        analysis: mockAnalysis,
        userColor: 'black',
      },
    });

    // At ply 3 (White played Qh5, Black is winning with mate in 9):
    // EvalBar should show M9 for Black (and chip in dark styling)
    expect(screen.getByText('M9')).toBeTruthy();

    // Step forward to ply 4 (Black played Nc6):
    const nextBtn = screen.getByRole('button', { name: 'Next' });
    fireEvent.click(nextBtn);
    expect(screen.getByText('4 / 4')).toBeTruthy();

    // EvalBar should still show M9 for Black, NOT flip to White advantage!
    expect(screen.getByText('M9')).toBeTruthy();

    // Step back to ply 2:
    const prevBtn = screen.getByRole('button', { name: 'Previous' });
    fireEvent.click(prevBtn); // to ply 3
    fireEvent.click(prevBtn); // to ply 2
    expect(screen.getByText('2 / 4')).toBeTruthy();
    expect(screen.getByText('+0.1')).toBeTruthy();

    // Step back to ply 1:
    fireEvent.click(prevBtn);
    expect(screen.getByText('1 / 4')).toBeTruthy();
    expect(screen.getByText('+0.2')).toBeTruthy();
  });

  it('offers "Analyze to the end" when only a FEN is loaded, and plays the engine\'s moves on the board', async () => {
    post.mockResolvedValue({
      fen: 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3',
      depth: 12,
      lines: [{ uci: 'f1b5', san: 'Bb5', pv_san: ['Bb5', 'a6'], cp: 25, mate: null, multipv: 1 }],
    });

    renderLab('/lab');

    const analyzeGameBtn = screen.getByRole('button', { name: /Analyze to the end/i }) as HTMLButtonElement;
    expect(analyzeGameBtn).toBeTruthy();
    expect(analyzeGameBtn.disabled).toBe(false);

    // Setting a FEN
    const input = screen.getByPlaceholderText(/Paste a FEN or PGN/i);
    const setBtn = screen.getByRole('button', { name: 'Set' });
    fireEvent.change(input, {
      target: { value: 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3' },
    });
    fireEvent.click(setBtn);

    // Still enabled, and it says what it does: there is no game, so it plays on to the end
    expect(analyzeGameBtn.disabled).toBe(false);
    expect(analyzeGameBtn.textContent).toBe('Analyze to the end');
    expect(screen.queryByRole('button', { name: /Analyze whole game/i })).toBeNull();

    await act(async () => {
      fireEvent.click(analyzeGameBtn);
    });

    // The engine's Bb5 is in the list, and on the board
    expect(screen.getAllByRole('button', { name: 'Bb5' }).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('1 / 1')).toBeTruthy();
    expect(screen.getByText('W: Bb5')).toBeTruthy();
  });

  it('supports pasting PGN into the input to load game moves and enables whole game analysis with move-based progress', async () => {
    post.mockImplementation((url, body: { fen: string }) => {
      if (url === '/api/analyze/position') {
        return Promise.resolve({
          fen: body.fen,
          depth: 12,
          lines: [{ uci: 'e2e4', san: 'e4', pv_san: ['e4'], cp: 20, mate: null, multipv: 1 }],
        });
      }
      return Promise.reject(new Error('not handled'));
    });

    renderLab('/lab');

    const input = screen.getByPlaceholderText(/Paste a FEN or PGN/i);
    const setBtn = screen.getByRole('button', { name: 'Set' });

    // Paste a PGN string with 4 plies (2 full moves)
    fireEvent.change(input, {
      target: { value: '[White "Magnus"]\n[Black "Hikaru"]\n1. e4 e5 2. Nf3 Nc6' },
    });
    fireEvent.click(setBtn);

    // Moves and title should now be loaded
    expect(screen.getByText('Magnus vs Hikaru')).toBeTruthy();
    expect(screen.getByText('4 / 4')).toBeTruthy();

    const analyzeGameBtn = screen.getByRole('button', { name: /Analyze whole game/i }) as HTMLButtonElement;
    expect(analyzeGameBtn.disabled).toBe(false);

    // Analyzing the whole game does NOT play moves or mutate the board
    await act(async () => {
      fireEvent.click(analyzeGameBtn);
    });

    // History and moves remain unchanged at 4 / 4, no moves were auto-played
    expect(screen.getByText('4 / 4')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Nc6' })).toBeTruthy();
  });

  it('fetches deeper analysis instead of trusting shallow cache so MoveList matches the board arrow after upgrading depth', async () => {
    const startFen = '2kr4/ppp2ppp/8/4q3/1bPnn3/P3B2Q/RP1r1PPP/2K2BNR b - - 0 1';
    const fenAfterRd7 = (() => { const c = new Chess(startFen); c.move('Rd7'); return c.fen(); })();
    const fenAfterF5 = (() => { const c = new Chess(startFen); c.move('f5'); return c.fen(); })();
    const fenAfterBxd4 = (() => { const c = new Chess(fenAfterF5); c.move('Bxd4'); return c.fen(); })();

    const calls: Array<{ fen: string; depth: number; lines: number }> = [];
    post.mockImplementation((url, body: { fen: string; depth: number; lines: number }) => {
      if (url !== '/api/analyze/position') return Promise.reject(new Error('not handled'));
      calls.push({ fen: body.fen, depth: body.depth, lines: body.lines });
      if (body.fen === startFen && body.depth === 12) {
        return Promise.resolve({
          fen: startFen,
          depth: 12,
          lines: [{ uci: 'd8d7', san: 'Rd7', pv_san: ['Rd7'], cp: 1491, mate: null, multipv: 1 }],
        });
      }
      if (body.fen === fenAfterRd7) {
        return Promise.resolve({
          fen: fenAfterRd7,
          depth: body.depth,
          lines: [{ uci: 'g1e2', san: 'Ne2', pv_san: ['Ne2'], cp: -1491, mate: null, multipv: 1 }],
        });
      }
      if (body.fen === startFen && body.depth === 22) {
        return Promise.resolve({
          fen: startFen,
          depth: 22,
          lines: [{ uci: 'f7f5', san: 'f5', pv_san: ['f5', 'Bxd4'], cp: null, mate: 9, multipv: 1 }],
        });
      }
      if (body.fen === fenAfterF5 && body.depth === 22) {
        return Promise.resolve({
          fen: fenAfterF5,
          depth: 22,
          lines: [{ uci: 'e3d4', san: 'Bxd4', pv_san: ['Bxd4'], cp: null, mate: -8, multipv: 1 }],
        });
      }
      if (body.fen === fenAfterBxd4) {
        return Promise.resolve({ fen: fenAfterBxd4, depth: 22, lines: [] });
      }
      return Promise.resolve({ fen: body.fen, depth: body.depth, lines: [] });
    });

    const { container } = renderLab('/lab');
    const input = screen.getByPlaceholderText(/Paste a FEN or PGN/i);
    fireEvent.change(input, { target: { value: startFen } });
    fireEvent.click(screen.getByRole('button', { name: 'Set' }));

    // 1. First analyze at depth 12 (caches Rd7 at depth 12)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Analyze' }));
    });
    expect(cgApi.setShapes).toHaveBeenLastCalledWith([{ orig: 'd8', dest: 'd7', brush: 'paleBlue' }]);

    // 2. Increase depth slider to 22 and click "Analyze whole game"
    const depthSlider = container.querySelector('input[type="range"]') as HTMLInputElement;
    fireEvent.change(depthSlider, { target: { value: '22' } });

    calls.length = 0;
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Analyze to the end/i }));
    });

    // Must have re-queried startFen at depth 22, every position with all five lines
    expect(calls[0]).toEqual({ fen: startFen, depth: 22, lines: 5 });
    expect(calls[1]).toEqual({ fen: fenAfterF5, depth: 22, lines: 5 });

    // Back at the start: arrow AND first move in MoveList must both match f5 (never stale Rd7)
    fireEvent.click(screen.getByRole('button', { name: 'First' }));
    expect(cgApi.setShapes).toHaveBeenLastCalledWith([{ orig: 'f7', dest: 'f5', brush: 'paleBlue' }]);
    expect(screen.getAllByRole('button', { name: 'f5' }).length).toBeGreaterThanOrEqual(2);
    expect(screen.queryAllByRole('button', { name: 'Rd7' })).toHaveLength(0);

    // Stepping Next plays f5 cleanly
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText('1 / 2')).toBeTruthy();
    expect(screen.getByText('B: f5')).toBeTruthy();
  });

  it('plays a new continuation when depth is raised and Analyze to the end is clicked again, keeping the old one as the main line', async () => {
    const startFen = '2kr4/ppp2ppp/8/4q3/1bPnn3/P3B2Q/RP1r1PPP/2K2BNR b - - 0 1';
    const fenAfterRd7 = (() => { const c = new Chess(startFen); c.move('Rd7'); return c.fen(); })();
    const fenAfterF5 = (() => { const c = new Chess(startFen); c.move('f5'); return c.fen(); })();

    post.mockImplementation((url, body: { fen: string; depth: number }) => {
      if (url !== '/api/analyze/position') return Promise.reject(new Error('not handled'));
      if (body.fen === startFen && body.depth === 12) {
        return Promise.resolve({
          fen: startFen,
          depth: 12,
          lines: [{ uci: 'd8d7', san: 'Rd7', pv_san: ['Rd7'], cp: 1491, mate: null, multipv: 1 }],
        });
      }
      if (body.fen === fenAfterRd7) {
        return Promise.resolve({ fen: fenAfterRd7, depth: body.depth, lines: [] });
      }
      if (body.fen === startFen && body.depth === 22) {
        return Promise.resolve({
          fen: startFen,
          depth: 22,
          lines: [{ uci: 'f7f5', san: 'f5', pv_san: ['f5'], cp: null, mate: 9, multipv: 1 }],
        });
      }
      if (body.fen === fenAfterF5) {
        return Promise.resolve({ fen: fenAfterF5, depth: body.depth, lines: [] });
      }
      return Promise.resolve({ fen: body.fen, depth: body.depth, lines: [] });
    });

    const { container } = renderLab('/lab');
    const input = screen.getByPlaceholderText(/Paste a FEN or PGN/i);
    fireEvent.change(input, { target: { value: startFen } });
    fireEvent.click(screen.getByRole('button', { name: 'Set' }));

    // 1. Run whole-game analysis at depth 12 -> generates Rd7
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Analyze to the end/i }));
    });
    expect(screen.getAllByRole('button', { name: 'Rd7' }).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('1 / 1')).toBeTruthy();

    // 2. Back to the start, raise depth to 22 and run again -> f5, in a line of its own
    fireEvent.click(screen.getByRole('button', { name: 'First' }));
    expect(cgApi.setShapes).toHaveBeenLastCalledWith([{ orig: 'd8', dest: 'd7', brush: 'paleBlue' }]);
    const depthSlider = container.querySelector('input[type="range"]') as HTMLInputElement;
    fireEvent.change(depthSlider, { target: { value: '22' } });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Analyze to the end/i }));
    });

    expect(within(screen.getByTestId('lab-variations')).getByRole('button', { name: 'f5' })).toBeTruthy();
    // The depth-12 continuation is still the main line.
    expect(screen.getAllByRole('button', { name: 'Rd7' }).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('B: f5')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'First' }));
    expect(cgApi.setShapes).toHaveBeenLastCalledWith([{ orig: 'f7', dest: 'f5', brush: 'paleBlue' }]);
  });

  it('aligns Black-to-move continuations in MoveList under Black column with accurate move numbers and B/W labels', async () => {
    const startFen = '2kr4/ppp2ppp/8/4q3/1bPnn3/P3B2Q/RP1r1PPP/2K2BNR b - - 0 10';
    const fenAfterF5 = (() => { const c = new Chess(startFen); c.move('f5'); return c.fen(); })();
    const fenAfterBxd4 = (() => { const c = new Chess(fenAfterF5); c.move('Bxd4'); return c.fen(); })();
    const fenAfterQxd4 = (() => { const c = new Chess(fenAfterBxd4); c.move('Qxd4'); return c.fen(); })();

    post.mockImplementation((url, body: { fen: string }) => {
      if (url !== '/api/analyze/position') return Promise.reject(new Error('not handled'));
      if (body.fen === startFen) {
        return Promise.resolve({
          fen: startFen,
          depth: 12,
          lines: [{ uci: 'f7f5', san: 'f5', pv_san: ['f5'], cp: null, mate: 9, multipv: 1 }],
        });
      }
      if (body.fen === fenAfterF5) {
        return Promise.resolve({
          fen: fenAfterF5,
          depth: 12,
          lines: [{ uci: 'e3d4', san: 'Bxd4', pv_san: ['Bxd4'], cp: null, mate: -8, multipv: 1 }],
        });
      }
      if (body.fen === fenAfterBxd4) {
        return Promise.resolve({
          fen: fenAfterBxd4,
          depth: 12,
          lines: [{ uci: 'e5d4', san: 'Qxd4', pv_san: ['Qxd4'], cp: null, mate: 8, multipv: 1 }],
        });
      }
      return Promise.resolve({ fen: fenAfterQxd4, depth: 12, lines: [] });
    });

    renderLab('/lab');
    const input = screen.getByPlaceholderText(/Paste a FEN or PGN/i);
    fireEvent.change(input, { target: { value: startFen } });
    fireEvent.click(screen.getByRole('button', { name: 'Set' }));

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Analyze to the end/i }));
    });

    // Move row 10. must place empty White cell before Black's f5, and row 11. must place Bxd4 then Qxd4
    const row10Label = screen.getByText('10.');
    const row10 = row10Label.parentElement!;
    expect(row10.children[1].tagName).toBe('DIV');
    expect(row10.children[2].textContent).toBe('f5');

    const row11Label = screen.getByText('11.');
    const row11 = row11Label.parentElement!;
    expect(row11.children[1].textContent).toBe('Bxd4');
    expect(row11.children[2].textContent).toBe('Qxd4');

    // The board went along to the last move; from the start, ply 1 shows Black's move B: f5, and ply 2 shows White's move W: Bxd4
    expect(screen.getByText('3 / 3')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'First' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText('B: f5')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText('W: Bxd4')).toBeTruthy();
  });

  it("keeps the engine's moves when a new Analyze finds another best move, plays the new one on \"Analyze to the end\", and keeps real PGN games intact", async () => {
    const startFen = '2kr4/ppp2ppp/8/4q3/1bPnn3/P3B2Q/RP1r1PPP/2K2BNR b - - 0 1';
    const fenAfterRd7 = (() => { const c = new Chess(startFen); c.move('Rd7'); return c.fen(); })();

    post.mockImplementation((url, body: { fen: string; depth: number }) => {
      if (url !== '/api/analyze/position') return Promise.reject(new Error('not handled'));
      if (body.fen === startFen && body.depth === 12) {
        return Promise.resolve({
          fen: startFen,
          depth: 12,
          lines: [{ uci: 'd8d7', san: 'Rd7', pv_san: ['Rd7'], cp: 1491, mate: null, multipv: 1 }],
        });
      }
      if (body.fen === fenAfterRd7) {
        return Promise.resolve({ fen: fenAfterRd7, depth: body.depth, lines: [] });
      }
      if (body.fen === startFen && body.depth === 22) {
        return Promise.resolve({
          fen: startFen,
          depth: 22,
          lines: [{ uci: 'f7f5', san: 'f5', pv_san: ['f5'], cp: null, mate: 9, multipv: 1 }],
        });
      }
      return Promise.resolve({ fen: body.fen, depth: body.depth, lines: [] });
    });

    const { container, unmount } = renderLab('/lab');
    const input = screen.getByPlaceholderText(/Paste a FEN or PGN/i);
    fireEvent.change(input, { target: { value: startFen } });
    fireEvent.click(screen.getByRole('button', { name: 'Set' }));

    // Generate continuation with Rd7 at depth 12
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Analyze to the end/i }));
    });
    expect(screen.getAllByRole('button', { name: 'Rd7' }).length).toBeGreaterThanOrEqual(1);

    // Back at the start, upgrade depth to 22 and click single-position Analyze -> returns f5
    fireEvent.click(screen.getByRole('button', { name: 'First' }));
    const depthSlider = container.querySelector('input[type="range"]') as HTMLInputElement;
    fireEvent.change(depthSlider, { target: { value: '22' } });
    fireEvent.click(screen.getByRole('button', { name: 'Analyze' }));

    // The arrow shows f5; the moves played so far stay, to step through.
    await waitFor(() => {
      expect(post).toHaveBeenCalledWith('/api/analyze/position', expect.objectContaining({
        fen: startFen,
        depth: 22,
        lines: 5,
      }));
      expect(cgApi.setShapes).toHaveBeenLastCalledWith([{ orig: 'f7', dest: 'f5', brush: 'paleBlue' }]);
    });
    expect(screen.getByRole('button', { name: 'Next' })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Rd7' }).length).toBeGreaterThanOrEqual(1);

    // "Analyze to the end" from here plays what the engine says now.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Analyze to the end/i }));
    });
    expect(await screen.findByText('Game analysis complete')).toBeTruthy();
    // The new move in a line of its own; the old ones stay the main line.
    expect(within(screen.getByTestId('lab-variations')).getByRole('button', { name: 'f5' })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Rd7' }).length).toBeGreaterThanOrEqual(1);
    unmount();

    // Verify real PGN game moves are NOT deleted when Analyze suggests a different best move
    post.mockResolvedValue({
      fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
      depth: 12,
      lines: [{ uci: 'd2d4', san: 'd4', pv_san: ['d4'], cp: 25, mate: null, multipv: 1 }],
    });
    renderLab({
      pathname: '/lab',
      state: { pgn: '1. e4 e5', ply: 0 },
    });
    await waitFor(() => {
      expect(cgApi.setShapes).toHaveBeenLastCalledWith([{ orig: 'd2', dest: 'd4', brush: 'paleBlue' }]);
    });
    expect(screen.getByRole('button', { name: 'e4' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'e5' })).toBeTruthy();
  });
});

describe('Lab engine-analysis prefs (depth & lines) persistence', () => {
  const ENGINE_KEY = 'patzer.lab_engine';
  const startFen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

  it('analyses with the saved depth and lines', async () => {
    localStorage.setItem(ENGINE_KEY, JSON.stringify({ depth: 18, lines: 3 }));
    post.mockResolvedValue({ fen: startFen, depth: 18, lines: [] });

    renderLab();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Analyze' }));
    });

    expect(post).toHaveBeenCalledWith('/api/analyze/position', expect.objectContaining({
      depth: 18,
      lines: 3,
    }));
  });

  it('clamps saved values outside the slider ranges', async () => {
    localStorage.setItem(ENGINE_KEY, JSON.stringify({ depth: 99, lines: -4 }));
    post.mockResolvedValue({ fen: startFen, depth: 22, lines: [] });

    renderLab();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Analyze' }));
    });

    expect(post).toHaveBeenCalledWith('/api/analyze/position', expect.objectContaining({
      depth: 22,
      lines: 1,
    }));
  });

  it('falls back to the defaults when the stored prefs are garbage', async () => {
    localStorage.setItem(ENGINE_KEY, '{not json');
    post.mockResolvedValue({ fen: startFen, depth: 12, lines: [] });

    renderLab();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Analyze' }));
    });

    expect(post).toHaveBeenCalledWith('/api/analyze/position', expect.objectContaining({
      depth: 12,
      lines: 5,
    }));
  });

  it('saves depth and lines when the sliders move', async () => {
    const { container } = renderLab('/lab');
    const [depthSlider, linesSlider] = container.querySelectorAll('input[type="range"]') as NodeListOf<HTMLInputElement>;
    fireEvent.change(depthSlider, { target: { value: '20' } });
    fireEvent.change(linesSlider, { target: { value: '2' } });

    await waitFor(() => {
      expect(JSON.parse(localStorage.getItem(ENGINE_KEY) ?? '{}')).toEqual({ depth: 20, lines: 2 });
    });
  });
});


// Play a move on the board the way chessground reports one.
function boardMove(orig: string, dest: string) {
  const config = vi.mocked(Chessground).mock.calls.at(-1)?.[1] as
    | { movable?: { events?: { after?: (orig: string, dest: string) => void } } }
    | undefined;
  config?.movable?.events?.after?.(orig, dest);
}

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const AFTER_E4 = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
const AFTER_E5 = 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2';

// A review of 1. e4 e5 as the server writes it: each move's best move and
// eval_before belong to the position the move was played in.
const reviewMoves = [
  {
    ply: 1, san: 'e4', uci: 'e2e4', fen_before: START, fen_after: AFTER_E4,
    eval_before_cp: 20, eval_after_cp: 30, best_move_uci: 'd2d4', best_move_san: 'd4', best_pv: ['d4', 'd5'],
    centipawn_loss: 0, classification: 'good' as const,
  },
  {
    ply: 2, san: 'e5', uci: 'e7e5', fen_before: AFTER_E4, fen_after: AFTER_E5,
    eval_before_cp: 30, eval_after_cp: 45, best_move_uci: 'c7c5', best_move_san: 'c5', best_pv: ['c5', 'Nf3'],
    centipawn_loss: 15, classification: 'inaccuracy' as const,
  },
];
const review = {
  depth: 18, accuracy_white: 90, accuracy_black: 80, estimated_elo_white: null, estimated_elo_black: null,
  performance_white: null, performance_black: null, opening_eco: null, opening_name: null,
  key_moments: [], phase_split: null, moves: reviewMoves,
};

describe('Lab with a game from Game Review', () => {
  it("shows the review's best move for the side to move, not the one before it", () => {
    renderLab({ pathname: '/lab', state: { pgn: '1. e4 e5', ply: 1, analysis: review } });

    // After 1. e4 it is Black's move: Black's best reply, not White's d4.
    expect(cgApi.setShapes).toHaveBeenLastCalledWith([{ orig: 'c7', dest: 'c5', brush: 'paleBlue' }]);
    expect(screen.getByRole('button', { name: 'c5' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'd4' })).toBeNull();
    // The line is scored for Black (−0.30); the bar stays White's (+0.3).
    expect(screen.getByText('-0.30')).toBeTruthy();
    expect(screen.getByText('+0.3')).toBeTruthy();

    // At the start it is White's d4.
    fireEvent.click(screen.getByRole('button', { name: 'First' }));
    expect(cgApi.setShapes).toHaveBeenLastCalledWith([{ orig: 'd2', dest: 'd4', brush: 'paleBlue' }]);
    expect(post).not.toHaveBeenCalled();
  });

  it('analyses the linked game at the linked move, not the position before it loaded', async () => {
    get.mockResolvedValueOnce({
      game: { id: 7, pgn: '1. d4 d5 2. c4', white: 'W', black: 'B', user_color: 'white' },
      analysis: null,
    });
    post.mockResolvedValue({ fen: 'x', depth: 12, lines: [] });

    renderLab({ pathname: '/lab', search: '?game=7&ply=3' });

    await waitFor(() => expect(post).toHaveBeenCalled());
    const c = new Chess();
    for (const san of ['d4', 'd5', 'c4']) c.move(san);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith('/api/analyze/position', { fen: c.fen(), depth: 12, lines: 5 });
  });

  it("takes a linked game's stored review instead of asking the engine", async () => {
    get.mockResolvedValueOnce({
      game: { id: 8, pgn: '1. e4 e5', white: 'W', black: 'B', user_color: null },
      analysis: {
        depth: 18, accuracy_white: 90, accuracy_black: 80, estimated_elo_white: null, estimated_elo_black: null,
        performance_white: null, performance_black: null, opening_eco: null, opening_name: null,
        key_moments_json: null, phase_split_json: null, moves_json: JSON.stringify(reviewMoves),
      },
    });

    renderLab({ pathname: '/lab', search: '?game=8&ply=1' });

    expect(await screen.findByText('1 / 2')).toBeTruthy();
    expect(cgApi.setShapes).toHaveBeenLastCalledWith([{ orig: 'c7', dest: 'c5', brush: 'paleBlue' }]);
    expect(post).not.toHaveBeenCalled();
  });

  it('fetches nothing for a game id that is not a number', () => {
    renderLab({ pathname: '/lab', search: '?game=..%2Fusers%2Fme' });
    expect(get).not.toHaveBeenCalled();
  });

  it('asks for every line on every position of a whole game, so each one is complete when you step to it', async () => {
    const asked: number[] = [];
    post.mockImplementation((_url: string, body: { fen: string; lines: number }) => {
      asked.push(body.lines);
      return Promise.resolve({
        fen: body.fen,
        depth: 12,
        lines: [{ uci: 'e2e4', san: 'e4', pv_san: ['e4'], cp: 0, mate: null, multipv: 1 }],
      });
    });

    renderLab({ pathname: '/lab', state: { pgn: '1. e4 e5 2. Nf3', ply: 1 } });
    await waitFor(() => expect(asked).toHaveLength(1)); // the look on arrival
    asked.length = 0;

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Analyze whole game/i }));
    });

    // Ply 1 (on the board), then 2, 3 and the start: all five lines each.
    expect(asked).toEqual([5, 5, 5, 5]);
    expect(await screen.findByText('Game analysis complete')).toBeTruthy();
  });
});

describe('Lab whole-game runs', () => {
  it('stops "Analyze to the end" when you play a move of your own, and keeps your move', async () => {
    const pending: Array<() => void> = [];
    post.mockImplementation((_url: string, body: { fen: string }) => new Promise((resolve) => {
      pending.push(() => resolve({
        fen: body.fen,
        depth: 12,
        lines: [{ uci: 'e2e4', san: 'e4', pv_san: ['e4'], cp: 20, mate: null, multipv: 1 }],
      }));
    }));

    renderLab('/lab');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Analyze to the end/i }));
    });
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();

    await act(async () => { boardMove('d2', 'd4'); });
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();

    // The engine's answer arriving late writes nothing over your move.
    await act(async () => {
      pending.forEach((resolve) => resolve());
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(screen.getByText('1 / 1')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'd4' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'e4' })).toBeNull();
    expect(screen.queryByText('Game analysis complete')).toBeNull();
  });

  it('says so when the engine fails during a run', async () => {
    post.mockRejectedValue(Object.assign(new Error('engine_error'), { status: 500 }));
    renderLab('/lab');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Analyze to the end/i }));
    });

    expect((await screen.findByRole('status')).textContent).toBe('Analysis failed. Is Stockfish configured?');
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('says the position is invalid when the server will not take it', async () => {
    post.mockRejectedValue(Object.assign(new Error('invalid_fen'), { status: 400 }));
    // A pawn on the last rank: fine for the sandbox, not for the engine.
    renderLab(`/lab#${encodeURI('P3k3/8/8/8/8/8/8/4K3 w - - 0 1')}`);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Analyze to the end/i }));
    });

    expect((await screen.findByRole('status')).textContent).toBe('Invalid FEN');
  });
});

describe('Lab details', () => {
  it('shows no "? vs ?" title for move text without player names', () => {
    renderLab('/lab');
    fireEvent.change(screen.getByPlaceholderText(/Paste a FEN or PGN/i), { target: { value: '1. e4 e5 2. Nf3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Set' }));

    expect(screen.getByText('3 / 3')).toBeTruthy();
    expect(screen.queryByText('? vs ?')).toBeNull();
    expect(screen.getByText('A sandbox board with Stockfish on tap.')).toBeTruthy();
  });

  it('leaves Alt/Cmd + arrow to the browser', () => {
    post.mockResolvedValue({ fen: 'x', depth: 12, lines: [] });
    renderLab({ pathname: '/lab', state: { pgn: '1. e4 e5', ply: 2 } });

    fireEvent.keyDown(window, { key: 'ArrowLeft', altKey: true });
    fireEvent.keyDown(window, { key: 'ArrowLeft', metaKey: true });
    expect(screen.getByText('2 / 2')).toBeTruthy();

    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(screen.getByText('1 / 2')).toBeTruthy();
  });

  it('leaves the eval bar out when it is switched off in the settings', () => {
    const before = useAuth.getState().user;
    useAuth.setState({ user: { profile: { board_theme: 'green', gameplay_json: JSON.stringify({ eval_bar: false }) } } as User });
    try {
      renderLab('/lab');
      expect(screen.queryByText('0.0')).toBeNull();
    } finally {
      useAuth.setState({ user: before });
    }
  });
});

describe('Lab "Analyze to the end" on the board', () => {
  // The engine's answers for 1. e4 e5 2. Nf3 Nc6, two lines each, handed out
  // one at a time so the test can look between them.
  const AFTER_NF3 = 'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2';
  const AFTER_NC6 = 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3';
  const line = (uci: string, san: string, cp: number) => ({ uci, san, pv_san: [san], cp, mate: null, multipv: 1 });
  const answers: Record<string, ReturnType<typeof line>[]> = {
    [START]: [line('e2e4', 'e4', 30), line('d2d4', 'd4', 25)],
    [AFTER_E4]: [line('e7e5', 'e5', -30), line('c7c5', 'c5', -35)],
    [AFTER_E5]: [line('g1f3', 'Nf3', 35), line('f1c4', 'Bc4', 20)],
    [AFTER_NF3]: [line('b8c6', 'Nc6', -35), line('g8f6', 'Nf6', -40)],
    [AFTER_NC6]: [],
  };
  let pending: Array<() => void> = [];
  const answerNext = async () => {
    await act(async () => {
      pending.shift()?.();
      await new Promise((r) => setTimeout(r, 0));
    });
  };

  beforeEach(() => {
    pending = [];
    post.mockImplementation((_url: string, body: { fen: string; depth: number }) => new Promise((resolve) => {
      pending.push(() => resolve({ fen: body.fen, depth: body.depth, lines: answers[body.fen] ?? [] }));
    }));
  });

  it("shows each position with its lines while the engine plays on, lets you step back, and picks it up again at the last move", async () => {
    renderLab('/lab');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Analyze to the end/i }));
    });
    // The start, not looked at yet.
    expect(screen.getByText('Crunching positions…')).toBeTruthy();

    await answerNext(); // the start: e4
    // The start stays on the board with what the engine said about it; the
    // arrow shows the move it is about to play, already in the list.
    expect(screen.getByText('0 / 1')).toBeTruthy();
    // e4 in the move list and as the top line; d4 the second line.
    expect(screen.getAllByRole('button', { name: 'e4' }).length).toBeGreaterThanOrEqual(2);
    expect(screen.getByRole('button', { name: 'd4' })).toBeTruthy();
    expect(screen.getByText('+0.3')).toBeTruthy();
    expect(cgApi.setShapes).toHaveBeenLastCalledWith([{ orig: 'e2', dest: 'e4', brush: 'paleBlue' }]);
    expect(screen.queryByText('Crunching positions…')).toBeNull();

    await answerNext(); // after e4: e5
    expect(screen.getByText('1 / 2')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'c5' })).toBeTruthy();
    expect(cgApi.setShapes).toHaveBeenLastCalledWith([{ orig: 'e7', dest: 'e5', brush: 'paleBlue' }]);

    // Step back: the board stays there while the engine plays on.
    fireEvent.click(screen.getByRole('button', { name: 'Previous' }));
    await answerNext(); // after e5: Nf3
    expect(screen.getByText('0 / 3')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Nf3' })).toBeTruthy();

    // The last move: the board goes along again. The engine is still on it:
    // the bar keeps the score of the move that led there instead of 0.0.
    fireEvent.click(screen.getByRole('button', { name: 'Last' }));
    expect(screen.getByText('3 / 3')).toBeTruthy();
    expect(screen.getByText('Crunching positions…')).toBeTruthy();
    expect(screen.queryByText('0.0')).toBeNull();
    await answerNext(); // after Nf3: Nc6
    expect(screen.getByText('3 / 4')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Nf6' })).toBeTruthy();

    await answerNext(); // after Nc6: no move — the end
    expect(await screen.findByText('Game analysis complete')).toBeTruthy();
    expect(screen.getByText('4 / 4')).toBeTruthy();
  });

  it("follows the engine again when you play the line's moves on the board up to its last", async () => {
    renderLab('/lab');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Analyze to the end/i }));
    });
    await answerNext(); // the start: e4
    await answerNext(); // after e4: e5
    fireEvent.click(screen.getByRole('button', { name: 'Previous' }));
    await answerNext(); // after e5: Nf3 — the board stays at the start
    expect(screen.getByText('0 / 3')).toBeTruthy();

    // The line's own moves, on the board, up to its last.
    await act(async () => { boardMove('e2', 'e4'); });
    await act(async () => { boardMove('e7', 'e5'); });
    await act(async () => { boardMove('g1', 'f3'); });
    expect(screen.getByText('3 / 3')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();

    await answerNext(); // after Nf3: Nc6
    await answerNext(); // after Nc6: the end — the board went along
    expect(await screen.findByText('Game analysis complete')).toBeTruthy();
    expect(screen.getByText('4 / 4')).toBeTruthy();
  });

  it('leaves what you type in the field alone while the engine plays on', async () => {
    renderLab('/lab');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Analyze to the end/i }));
    });
    await answerNext(); // the start: e4
    const input = screen.getByPlaceholderText(/Paste a FEN or PGN/i) as HTMLInputElement;
    fireEvent.change(input, { target: { value: '1. d4 d5 2. c4' } });
    await answerNext(); // after e4: e5 — the board moves on
    expect(screen.getByText('1 / 2')).toBeTruthy();
    expect(input.value).toBe('1. d4 d5 2. c4');

    // A step of your own puts the position there again.
    fireEvent.click(screen.getByRole('button', { name: 'Previous' }));
    expect(input.value).toBe(START);
  });

  it("shows every position's full analysis again as you step through, without asking the engine", async () => {
    renderLab('/lab');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Analyze to the end/i }));
    });
    for (let i = 0; i < 5; i++) await answerNext();
    expect(await screen.findByText('Game analysis complete')).toBeTruthy();
    const asked = post.mock.calls.length;

    // Each position shows its own two lines, at the depth they were found.
    for (const [button, lines] of [['First', ['e4', 'd4']], ['Next', ['e5', 'c5']], ['Next', ['Nf3', 'Bc4']], ['Next', ['Nc6', 'Nf6']]] as const) {
      fireEvent.click(screen.getByRole('button', { name: button }));
      for (const san of lines) expect(screen.getAllByRole('button', { name: san }).length).toBeGreaterThanOrEqual(1);
      expect(screen.getByText('depth 12')).toBeTruthy();
    }
    fireEvent.click(screen.getByRole('button', { name: 'First' }));
    expect(cgApi.setShapes).toHaveBeenLastCalledWith([{ orig: 'e2', dest: 'e4', brush: 'paleBlue' }]);
    expect(post.mock.calls.length).toBe(asked);
  });

  it('still has the answers when the Lab is opened again in this tab', async () => {
    const first = renderLab('/lab');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Analyze' }));
    });
    await answerNext();
    expect(screen.getByText('depth 12')).toBeTruthy();
    first.unmount();

    post.mockClear();
    renderLab('/lab');
    expect(screen.getByText('depth 12')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'e4' })).toBeTruthy();
    expect(post).not.toHaveBeenCalled();
  });
});

describe('Lab forgets nothing', () => {
  const nf3 = { uci: 'g1f3', san: 'Nf3', pv_san: ['Nf3'], cp: 20, mate: null, multipv: 1 };
  // The engine's answers wait until the test lets them go.
  let release: Array<() => void> = [];
  const answerAll = async () => {
    await act(async () => {
      for (const go of release.splice(0)) go();
      await new Promise((r) => setTimeout(r, 0));
    });
  };
  beforeEach(() => {
    release = [];
    post.mockImplementation((_url: string, body: { fen: string; depth: number }) => new Promise((resolve) => {
      release.push(() => resolve({ fen: body.fen, depth: body.depth, lines: [nf3] }));
    }));
  });

  it('keeps an answer that lands after you have stepped to another move', async () => {
    renderLab({ pathname: '/lab', state: { pgn: '1. e4 e5', ply: 0 } });
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1)); // the start, on arrival

    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await answerAll();
    fireEvent.click(screen.getByRole('button', { name: 'First' }));

    expect(screen.getByRole('button', { name: 'Nf3' })).toBeTruthy();
    expect(cgApi.setShapes).toHaveBeenLastCalledWith([{ orig: 'g1', dest: 'f3', brush: 'paleBlue' }]);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('keeps an answer that lands after you have left the Lab', async () => {
    const first = renderLab('/lab');
    fireEvent.click(screen.getByRole('button', { name: 'Analyze' }));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    first.unmount();
    await answerAll();

    post.mockClear();
    renderLab('/lab');
    expect(screen.getByRole('button', { name: 'Nf3' })).toBeTruthy();
    expect(screen.getByText('depth 12')).toBeTruthy();
    expect(post).not.toHaveBeenCalled();
  });

  it('keeps the lines on show while the engine looks at the position again', async () => {
    renderLab('/lab');
    fireEvent.click(screen.getByRole('button', { name: 'Analyze' }));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    await answerAll();
    expect(screen.getByRole('button', { name: 'Nf3' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Analyze' }));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
    expect(screen.getByText('Crunching positions…')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Nf3' })).toBeTruthy();
    expect(screen.getByText('depth 12')).toBeTruthy();
    await answerAll();
  });

  it('opens on an empty board on its own, and has the game, the move you were at and its review on the page that had them', () => {
    const entry = { pathname: '/lab', state: { pgn: '1. e4 e5', ply: 1, analysis: review }, key: 'entry-1' };
    const first = renderLab(entry as never);
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText('2 / 2')).toBeTruthy();
    first.unmount();

    // The Lab from the menu, or /lab typed in: nothing of the game.
    const fresh = renderLab('/lab');
    expect(screen.queryByRole('button', { name: 'Next' })).toBeNull(); // no moves to step through
    expect(screen.queryByRole('button', { name: 'e5' })).toBeNull();
    expect(screen.queryByText(/Best: c5/)).toBeNull();
    fresh.unmount();

    // Back, forward or a reload to the page the game was on: all of it.
    renderLab(entry as never);
    expect(screen.getByText('2 / 2')).toBeTruthy();
    expect(screen.getByText(/Best: c5/)).toBeTruthy();
    expect(post).not.toHaveBeenCalled();
  });

  it('comes back to the board this history entry had, not the game its link opened', () => {
    get.mockResolvedValue({ game: { id: 7, pgn: '1. d4 d5', white: 'W', black: 'B', user_color: 'white' }, analysis: null });
    sessionStorage.setItem('patzer.lab_board.0', JSON.stringify({
      key: 'entry-1', startFen: START, ply: 1, lineId: 0, title: null, orientation: 'black', analysis: null,
      lines: [{ id: 0, source: 'generated', moves: [{ fen: AFTER_E4, san: 'e4', uci: 'e2e4' }, { fen: AFTER_E5, san: 'e5', uci: 'e7e5' }] }],
    }));

    renderLab({ pathname: '/lab', search: '?game=7', key: 'entry-1' } as never);
    expect(screen.getByText('1 / 2')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'e5' })).toBeTruthy();
    expect(get).not.toHaveBeenCalled();
  });

  it('opens a link to a position over the board you left', () => {
    sessionStorage.setItem('patzer.lab_board.0', JSON.stringify({
      key: 'entry-1', startFen: START, ply: 1, lineId: 0, title: null, orientation: 'white', analysis: null,
      lines: [{ id: 0, source: 'manual', moves: [{ fen: AFTER_E4, san: 'e4', uci: 'e2e4' }] }],
    }));
    renderLab({ pathname: '/lab', hash: `#${encodeURIComponent(AFTER_E5)}` });
    expect(screen.queryByRole('button', { name: 'e4' })).toBeNull();
    expect((screen.getByPlaceholderText(/Paste a FEN or PGN/i) as HTMLTextAreaElement).value).toBe(AFTER_E5);
  });

  it("keeps the review's verdicts on the game's moves after a move of your own", async () => {
    renderLab({ pathname: '/lab', state: { pgn: '1. e4 e5', ply: 1, analysis: review } });
    await act(async () => { boardMove('d7', 'd5'); });
    expect(screen.getByText('2 / 2')).toBeTruthy();
    // 1... d5 is not the game's move: the review has nothing to say about it.
    expect(screen.queryByText(/Best: c5/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Previous' }));
    expect(screen.getByText(/Best: d4/)).toBeTruthy();
    expect(cgApi.setShapes).toHaveBeenLastCalledWith([{ orig: 'c7', dest: 'c5', brush: 'paleBlue' }]);
    expect(post).not.toHaveBeenCalled();
  });
});

describe('Lab side lines', () => {
  const variations = () => within(screen.getByTestId('lab-variations'));

  it('keeps the game as the main line when you try a move of your own, and shows yours apart', async () => {
    post.mockResolvedValue({ fen: 'x', depth: 12, lines: [] });
    renderLab({ pathname: '/lab', state: { pgn: '1. e4 e5 2. Nf3', ply: 1, analysis: review } });
    await act(async () => { boardMove('d7', 'd5'); });

    // The game is all there, in its list; 1... d5 is a side line of its own.
    expect(screen.getByRole('button', { name: 'Nf3' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'e5' })).toBeTruthy();
    expect(variations().getByText('1…')).toBeTruthy();
    expect(variations().getByRole('button', { name: 'd5' }).getAttribute('aria-current')).toBe('true');
    expect(screen.getByText('2 / 2')).toBeTruthy();

    // Back to the game from its list, and to the side line from its row.
    fireEvent.click(screen.getByRole('button', { name: 'Nf3' }));
    expect(screen.getByText('3 / 3')).toBeTruthy();
    expect(variations().getByRole('button', { name: 'd5' }).getAttribute('aria-current')).toBeNull();
    fireEvent.click(variations().getByRole('button', { name: 'd5' }));
    expect(screen.getByText('2 / 2')).toBeTruthy();
    expect(screen.getByText('B: d5')).toBeTruthy();
  });

  it('shows where a side line leaves the game: marked on the move it replaces, and said above it', async () => {
    post.mockResolvedValue({ fen: 'x', depth: 12, lines: [] });
    renderLab({ pathname: '/lab', state: { pgn: '1. e4 e5 2. Nf3', ply: 1, analysis: review } });
    await act(async () => { boardMove('d7', 'd5'); });

    // In the game's list: 1... e5 has a side line, and is outlined while the board is on it.
    const e5 = screen.getByRole('button', { name: 'e5' });
    expect(within(e5).getByTestId('branch-mark')).toBeTruthy();
    expect(e5.className).toContain('outline-dashed');
    expect(within(screen.getByRole('button', { name: 'Nf3' })).queryByTestId('branch-mark')).toBeNull();

    // Above the side line: after 1. e4, instead of 1... e5 — each a way back to the game.
    const caption = within(variations().getByTestId('branch-caption'));
    expect(caption.getByText('after')).toBeTruthy();
    expect(caption.getByText('instead of')).toBeTruthy();
    fireEvent.click(caption.getByRole('button', { name: '1… e5' }));
    expect(screen.getByText('2 / 3')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'e5' }).className).not.toContain('outline-dashed');
    fireEvent.click(within(variations().getByTestId('branch-caption')).getByRole('button', { name: '1. e4' }));
    expect(screen.getByText('1 / 3')).toBeTruthy();
  });

  it('says when a side line leaves at the start, and marks a side line off a side line in its row', async () => {
    post.mockResolvedValue({ fen: 'x', depth: 12, lines: [] });
    renderLab({ pathname: '/lab', state: { pgn: '1. e4 e5', ply: 0, analysis: review } });
    await act(async () => { boardMove('d2', 'd4'); });
    await act(async () => { boardMove('d7', 'd5'); });
    fireEvent.click(screen.getByRole('button', { name: 'Previous' }));
    await act(async () => { boardMove('g8', 'f6'); });

    const rows = variations().getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).getByText('from the start position')).toBeTruthy();
    expect(within(rows[0]!).getByRole('button', { name: '1. e4' })).toBeTruthy();
    // 1... Nf6 leaves 1. d4 d5 at 1... d5: marked there, and said above it.
    expect(within(rows[0]!).getByRole('button', { name: 'd5' }).nextElementSibling?.getAttribute('data-testid')).toBe('branch-mark');
    expect(within(rows[0]!).getAllByTestId('branch-mark')).toHaveLength(1);
    expect(within(rows[1]!).getByRole('button', { name: '1. d4' })).toBeTruthy();
    expect(within(rows[1]!).getByRole('button', { name: '1… d5' })).toBeTruthy();
    expect(within(screen.getByRole('button', { name: 'e4' })).getByTestId('branch-mark')).toBeTruthy();
  });

  it('goes along a line that already has the move, instead of starting another', async () => {
    post.mockResolvedValue({ fen: 'x', depth: 12, lines: [] });
    renderLab({ pathname: '/lab', state: { pgn: '1. e4 e5', ply: 1, analysis: review } });
    await act(async () => { boardMove('d7', 'd5'); });
    fireEvent.click(screen.getByRole('button', { name: 'e4' }));
    await act(async () => { boardMove('d7', 'd5'); });
    await act(async () => { boardMove('e7', 'e5'); });
    fireEvent.click(screen.getByRole('button', { name: 'e4' }));
    // 1... e5 is the game's move: the game, not a new line.
    await act(async () => { boardMove('e7', 'e5'); });
    expect(variations().getAllByRole('listitem')).toHaveLength(1);
    expect(screen.getByText('2 / 2')).toBeTruthy();
  });

  it('plays your moves on at the end of a free board, and keeps every line you leave', async () => {
    renderLab('/lab');
    await act(async () => { boardMove('e2', 'e4'); });
    await act(async () => { boardMove('e7', 'e5'); });
    expect(screen.queryByTestId('lab-variations')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Previous' }));
    await act(async () => { boardMove('c7', 'c5'); });
    // 1... e5 stays in the main line; 1... c5 is a side line.
    expect(screen.getByRole('button', { name: 'e5' })).toBeTruthy();
    expect(variations().getByRole('button', { name: 'c5' })).toBeTruthy();
    await act(async () => { boardMove('g1', 'f3'); });
    expect(variations().getByRole('button', { name: 'Nf3' })).toBeTruthy();
    expect(variations().getAllByRole('listitem')).toHaveLength(1);
  });

  it('drops a side line, and the board goes back to where it left the game', async () => {
    renderLab({ pathname: '/lab', state: { pgn: '1. e4 e5', ply: 1, analysis: review } });
    await act(async () => { boardMove('d7', 'd5'); });
    fireEvent.click(variations().getByRole('button', { name: 'Remove variation' }));
    expect(screen.queryByTestId('lab-variations')).toBeNull();
    expect(screen.getByText('1 / 2')).toBeTruthy();
    expect(screen.getByText(/Best: d4/)).toBeTruthy();
  });

  it('still has every line when you come back to its page', async () => {
    const entry = { pathname: '/lab', state: { pgn: '1. e4 e5', ply: 1, analysis: review }, key: 'entry-1' };
    const first = renderLab(entry as never);
    await act(async () => { boardMove('d7', 'd5'); });
    first.unmount();

    renderLab(entry as never);
    expect(screen.getByRole('button', { name: 'e5' })).toBeTruthy();
    expect(variations().getByRole('button', { name: 'd5' }).getAttribute('aria-current')).toBe('true');
    expect(screen.getByText('2 / 2')).toBeTruthy();
  });
});

describe('Lab side lines, again and again', () => {
  const variations = () => within(screen.getByTestId('lab-variations'));

  it('runs "Analyze to the end" again without a second copy of its side line, and × takes the line away', async () => {
    const startFen = '2kr4/ppp2ppp/8/4q3/1bPnn3/P3B2Q/RP1r1PPP/2K2BNR b - - 0 1';
    const line = (uci: string, san: string) => [{ uci, san, pv_san: [san], cp: 1, mate: null, multipv: 1 }];
    post.mockImplementation((_url, body: { fen: string; depth: number }) => Promise.resolve({
      fen: body.fen,
      depth: body.depth,
      lines: body.fen !== startFen ? [] : body.depth === 12 ? line('d8d7', 'Rd7') : line('f7f5', 'f5'),
    }));
    const { container } = renderLab('/lab');
    fireEvent.change(screen.getByPlaceholderText(/Paste a FEN or PGN/i), { target: { value: startFen } });
    fireEvent.click(screen.getByRole('button', { name: 'Set' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Analyze to the end/i })); });
    fireEvent.click(screen.getByRole('button', { name: 'First' }));
    fireEvent.change(container.querySelector('input[type="range"]') as HTMLInputElement, { target: { value: '22' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Analyze to the end/i })); });

    // Again at the same depth, from the start of the main line: the engine
    // plays 1... f5 again, along the side line it played before.
    fireEvent.click(screen.getByRole('button', { name: 'Rd7' }));
    fireEvent.click(screen.getByRole('button', { name: 'First' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Analyze to the end/i })); });
    expect(variations().getAllByRole('listitem')).toHaveLength(1);
    expect(variations().getByRole('button', { name: 'f5' }).getAttribute('aria-current')).toBe('true');

    fireEvent.click(variations().getByRole('button', { name: 'Remove variation' }));
    expect(screen.queryByTestId('lab-variations')).toBeNull();
  });

  it('leaves a whole-game run going when you remove a side line an earlier run played on', async () => {
    const pending: Array<() => void> = [];
    const answerAll = async () => {
      while (pending.length) {
        await act(async () => {
          pending.shift()?.();
          await new Promise((r) => setTimeout(r, 0));
        });
      }
    };
    post.mockImplementation((_url, body: { fen: string; depth: number }) => new Promise((resolve) => {
      pending.push(() => resolve({ fen: body.fen, depth: body.depth, lines: [] }));
    }));
    renderLab({ pathname: '/lab', state: { pgn: '1. e4 e5 2. Nf3 Nc6', ply: 1, analysis: review } });
    await act(async () => { boardMove('d7', 'd5'); }); // a side line, its end on the board
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Analyze to the end/i })); });
    await answerAll(); // no move: that run is over
    expect(await screen.findByText('Game analysis complete')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Nf3' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Analyze whole game/i })); });
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
    fireEvent.click(variations().getByRole('button', { name: 'Remove variation' }));
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
    await answerAll();
  });

  it('says how far a whole-game run is, only ever further', async () => {
    const pending: Array<() => void> = [];
    post.mockImplementation((_url, body: { fen: string; depth: number }) => new Promise((resolve) => {
      pending.push(() => resolve({ fen: body.fen, depth: body.depth, lines: [{ uci: 'a2a3', san: 'a3', pv_san: ['a3'], cp: 0, mate: null, multipv: 1 }] }));
    }));
    // From 1. e4: e4, e5 and Nf3 come first, then the start.
    renderLab({ pathname: '/lab', state: { pgn: '1. e4 e5 2. Nf3', ply: 1, analysis: review } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Analyze whole game/i })); });
    const seen: string[] = [];
    while (pending.length || screen.queryByTestId('run-progress')) {
      seen.push(screen.getByTestId('run-progress').textContent ?? '');
      await act(async () => {
        pending.shift()?.();
        await new Promise((r) => setTimeout(r, 0));
      });
    }
    expect(seen).toEqual(['(0%)', '(25%)', '(50%)', '(75%)']);
    expect(screen.getByText('Game analysis complete')).toBeTruthy();
  });

  it('opens a game link at the end of the game when its move number is not a whole one', async () => {
    get.mockResolvedValue({ game: { id: 7, pgn: '1. e4 e5 2. Nf3 Nc6', white: 'Ann', black: 'Bob', user_color: 'white' }, analysis: null });
    post.mockResolvedValue({ fen: 'x', depth: 12, lines: [] });
    renderLab({ pathname: '/lab', search: '?game=7&ply=1.5' });
    expect(await screen.findByText('Ann vs Bob')).toBeTruthy();
    expect(screen.getByText('4 / 4')).toBeTruthy();
  });

  it('keeps a made-up position as it is while the page draws it again', () => {
    const madeUp = 'P3k3/8/8/8/8/8/8/4K3 w - - 0 1';
    renderLab(`/lab#${encodeURI(madeUp)}`);
    fireEvent.click(screen.getByRole('button', { name: 'Flip board' }));
    fireEvent.click(screen.getByRole('button', { name: 'Flip board' }));
    expect(screen.getByTitle(madeUp)).toBeTruthy();
  });
});

describe('Lab pages in the history', () => {
  // The router, from inside: where it is and a way to move on.
  const router: { navigate?: NavigateFunction; key?: string } = {};
  function RouterProbe() {
    router.navigate = useNavigate();
    router.key = useLocation().key;
    return null;
  }
  function renderAt(entry: string | { pathname?: string; search?: string; hash?: string; state?: unknown; key?: string }) {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    return render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={[entry as never]}>
          <Lab />
          <RouterProbe />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  }
  const variations = () => within(screen.getByTestId('lab-variations'));

  it('brings back the board each Lab page had when you go back and forward', async () => {
    renderAt('/lab');
    await act(async () => { boardMove('e2', 'e4'); });
    await act(async () => { boardMove('e7', 'e5'); });
    fireEvent.click(screen.getByRole('button', { name: 'Previous' }));
    await act(async () => { boardMove('c7', 'c5'); });
    expect(variations().getByRole('button', { name: 'c5' })).toBeTruthy();

    // A link to another position, in the same tab: a new page of its own.
    await act(async () => { router.navigate!(`/lab#${encodeURI(AFTER_E5)}`); });
    expect(screen.queryByTestId('lab-variations')).toBeNull();
    expect(screen.getByTitle(AFTER_E5)).toBeTruthy();
    await act(async () => { boardMove('g1', 'f3'); });

    await act(async () => { router.navigate!(-1); });
    expect(variations().getByRole('button', { name: 'c5' }).getAttribute('aria-current')).toBe('true');
    expect(screen.getByText('2 / 2')).toBeTruthy();

    await act(async () => { router.navigate!(1); });
    expect(screen.queryByTestId('lab-variations')).toBeNull();
    expect(screen.getByText('1 / 1')).toBeTruthy();
    expect(screen.getByText('W: Nf3')).toBeTruthy();
  });

  it('goes to an empty board from the menu while the Lab is open, and back to the game', async () => {
    renderAt({ pathname: '/lab', state: { pgn: '1. e4 e5', ply: 1, analysis: review } });
    await act(async () => { boardMove('d7', 'd5'); });
    expect(variations().getByRole('button', { name: 'd5' })).toBeTruthy();

    // The menu's Lab, or /lab typed in: a page that asks for nothing.
    await act(async () => { router.navigate!('/lab'); });
    expect(screen.queryByRole('button', { name: 'Next' })).toBeNull(); // no moves to step through
    expect(screen.queryByTestId('lab-variations')).toBeNull();
    expect(screen.queryByRole('button', { name: 'e5' })).toBeNull();
    expect((screen.getByPlaceholderText(/Paste a FEN or PGN/i) as HTMLTextAreaElement).value).toBe('');

    await act(async () => { router.navigate!(-1); });
    expect(variations().getByRole('button', { name: 'd5' }).getAttribute('aria-current')).toBe('true');
    expect(screen.getByText('2 / 2')).toBeTruthy();
  });

  it('keeps the moves played on an empty first page over a reload', async () => {
    const first = renderAt('/lab');
    await act(async () => { boardMove('e2', 'e4'); });
    const key = router.key!;
    expect(key).not.toBe('default');
    expect(screen.getByRole('button', { name: 'e4' })).toBeTruthy();
    first.unmount();

    renderAt({ pathname: '/lab', key });
    expect(screen.getByRole('button', { name: 'e4' })).toBeTruthy();
    expect(screen.getByText('1 / 1')).toBeTruthy();
  });

  it('keeps the side lines of a game opened from a link over a reload', async () => {
    get.mockResolvedValue({ game: { id: 7, pgn: '1. e4 e5', white: 'Ann', black: 'Bob', user_color: 'white' }, analysis: null });
    post.mockResolvedValue({ fen: 'x', depth: 12, lines: [] });
    const first = renderAt({ pathname: '/lab', search: '?game=7&ply=1' });
    expect(await screen.findByText('Ann vs Bob')).toBeTruthy();
    await act(async () => { boardMove('d7', 'd5'); });
    // The first page of the tab now has a key of its own: a reload keeps it.
    const key = router.key!;
    expect(key).not.toBe('default');
    first.unmount();

    renderAt({ pathname: '/lab', search: '?game=7&ply=1', key });
    expect(variations().getByRole('button', { name: 'd5' }).getAttribute('aria-current')).toBe('true');
    expect(screen.getByText('2 / 2')).toBeTruthy();
  });

  it('gives an answer that lands after you left to the Lab on screen, which keeps it', async () => {
    const nf3 = { uci: 'g1f3', san: 'Nf3', pv_san: ['Nf3'], cp: 20, mate: null, multipv: 1 };
    const release: Array<() => void> = [];
    post.mockImplementation((_url: string, body: { fen: string; depth: number }) => new Promise((resolve) => {
      release.push(() => resolve({ fen: body.fen, depth: body.depth, lines: [nf3] }));
    }));
    const first = renderAt('/lab');
    fireEvent.click(screen.getByRole('button', { name: 'Analyze' }));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    first.unmount();

    const second = renderAt('/lab');
    await act(async () => {
      release.shift()?.();
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(screen.getByRole('button', { name: 'Nf3' })).toBeTruthy();
    second.unmount();

    renderAt('/lab');
    expect(screen.getByRole('button', { name: 'Nf3' })).toBeTruthy();
    expect(post).toHaveBeenCalledTimes(1);
  });
});
