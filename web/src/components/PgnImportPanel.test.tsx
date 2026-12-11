// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { postText, labels } = vi.hoisted(() => ({
  postText: vi.fn(),
  labels: {
    'review.pgn.open': 'Import PGN',
    'review.pgn.title': 'Import PGN',
    'review.pgn.hint': 'Paste a game or upload a PGN file.',
    'review.pgn.close': 'Close',
    'review.pgn.placeholder': 'Paste the PGN text here',
    'review.pgn.upload': 'Upload a PGN file',
    'review.pgn.drop': 'Drop a .pgn file here',
    'review.pgn.submit': 'Import',
    'review.pgn.error.empty': 'Paste PGN text or choose a file first.',
    'review.pgn.error.too_large': 'The PGN request exceeds the 10 MB limit.',
    'review.pgn.error.too_many_games': 'An upload can contain at most 100 games.',
    'review.pgn.error.generic': 'The import failed. Please try again.',
    'review.importing': 'Importing…',
  } as Record<string, string>,
}));

vi.mock('../api', () => ({ api: { postText } }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => {
      const value = labels[key] ?? options?.defaultValue ?? key;
      return String(value).replace(/{{(\w+)}}/g, (_, name: string) => String(options?.[name] ?? ''));
    },
  }),
}));

import PgnImportControl from './PgnImportPanel';

const PGN = `[Event "Training"]
[White "Player"]
[Black "Opponent"]
[Result "1-0"]

1. e4 e5 2. Nf3 Nc6 1-0`;

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderControl(onDone = vi.fn()) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return {
    onDone,
    ...render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter><PgnImportControl onDone={onDone} /></MemoryRouter>
      </QueryClientProvider>,
    ),
  };
}

describe('Game Review PGN import control', () => {
  it('opens the paste panel and submits PGN text as a plain-text request', async () => {
    const { onDone } = renderControl();
    postText.mockResolvedValue({ imported: 0, total: 1, duplicates: 0, skipped: {}, ids: [] });

    fireEvent.click(screen.getByRole('button', { name: 'Import PGN' }));
    expect(screen.getByRole('heading', { name: 'Import PGN' })).toBeTruthy();

    fireEvent.change(screen.getByPlaceholderText('Paste the PGN text here'), { target: { value: PGN } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Import' }));
    });

    expect(postText).toHaveBeenCalledWith('/api/games/import/pgn', PGN);
    expect(onDone).toHaveBeenCalled();
  });

  it('shows the server error when an upload exceeds the game-count limit', async () => {
    renderControl();
    postText.mockRejectedValue(new Error('too_many_games'));

    fireEvent.click(screen.getByRole('button', { name: 'Import PGN' }));
    fireEvent.change(screen.getByPlaceholderText('Paste the PGN text here'), { target: { value: PGN } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Import' }));
    });

    expect(await screen.findByText('An upload can contain at most 100 games.')).toBeTruthy();
  });
});
