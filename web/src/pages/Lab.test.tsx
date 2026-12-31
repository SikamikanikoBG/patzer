// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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

function renderLab(initialEntry = '/lab') {
  const qc = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <Lab />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
});

describe('Lab on a made-up position', () => {
  it('leaves the position as it is when chess.js chokes on a move there', async () => {
    // A pawn on the last rank: chess.js throws halfway through any move here,
    // and drops the pawn from the board it was making the move on. The board
    // offers no move in such a position and the server won't analyse it; a
    // move that comes all the same — here a line from the engine — changes
    // nothing.
    const madeUp = 'P3k3/8/8/8/8/8/8/4K3 w - - 0 1';
    post.mockResolvedValue({
      fen: madeUp,
      depth: 12,
      lines: [{ uci: 'e1e2', san: 'Ke2', pv_san: ['Ke2'], cp: 0, mate: null, multipv: 1 }],
    });
    // The Lab reads its position from the page's own hash.
    window.history.replaceState(null, '', `/lab#${encodeURI(madeUp)}`);
    renderLab(`/lab#${encodeURI(madeUp)}`);
    expect(screen.getByText(madeUp)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Analyze' }));
    const line = await screen.findByRole('button', { name: 'Ke2' });
    await act(async () => { fireEvent.click(line); });
    expect(screen.getByText(madeUp)).toBeTruthy();
  });
});
