// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('../../api', () => ({ api: { get, post } }));
// The board itself is chessground; here only what it is told matters.
const board = vi.hoisted(() => ({ props: null as null | Record<string, any> }));
vi.mock('./LessonBoard', () => ({ default: (p: Record<string, unknown>) => { board.props = p; return null; } }));

import i18n from '../../i18n';
import { useAuth } from '../../state/auth';
import Learn from '../../pages/Learn';
import { pathSpots } from './KidMap';

const profile = (audience: string) => ({ user: { id: 7, username: 'k', role: 'user', profile: { display_name: 'Mia', audience, tts_enabled: 0 } } }) as never;
const done = (id: string) => ({ lesson_id: id, step: 0, flawed: 0, stars: 3, completed_at: '2026-01-01', updated_at: '2026-01-01' });

function open(path = '/learn', lessons: unknown[] = []) {
  get.mockResolvedValue({ lessons });
  post.mockResolvedValue({});
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={qc}><MemoryRouter initialEntries={[path]}><Learn /></MemoryRouter></QueryClientProvider>);
}

beforeAll(async () => {
  // happy-dom rejects a promise for every animation framer-motion cancels.
  delete (Element.prototype as { animate?: unknown }).animate;
  await i18n.changeLanguage('en');
});
beforeEach(() => { useAuth.setState(profile('kid')); });
afterEach(cleanup);

describe('Learn in kids mode', () => {
  it('shows the map to a kid and the course list to everyone else', async () => {
    open();
    expect(await screen.findByText('Hi, Mia!')).toBeTruthy();
    expect(screen.getByRole('heading', { name: /Land of the pieces/ })).toBeTruthy();
    cleanup();
    useAuth.setState(profile('beginner'));
    open();
    expect(await screen.findByRole('heading', { level: 1, name: /Learn/ })).toBeTruthy();
    expect(screen.queryByText('Hi, Mia!')).toBeNull();
  });

  it('keeps the harder worlds one tap away, not locked', async () => {
    open();
    fireEvent.click(await screen.findByRole('button', { name: /More worlds/ }));
    expect(screen.getByRole('heading', { name: /Tactics II/ })).toBeTruthy();
  });

  it('gives the sticker of a world once all of its lessons are done', async () => {
    const all = ['board', 'rook', 'bishop', 'queen', 'king', 'knight', 'pawn'];
    open('/learn', all.slice(1).map(done));
    expect(await screen.findByLabelText('Land of the pieces: finish every lesson to get it')).toBeTruthy();
    cleanup();
    open('/learn', all.map(done));
    expect(await screen.findByLabelText('Land of the pieces: collected')).toBeTruthy();
  });

  it('circles the piece after two wrong moves, without being asked', async () => {
    open('/learn?lesson=check', [{ lesson_id: 'check', step: 1, flawed: 0, stars: 0, completed_at: null, updated_at: '2026-01-01' }]);
    await screen.findByText('Give the black king check!');
    const before = board.props!.shapes.length;
    act(() => { board.props!.onMove('a1a1'); });
    expect(board.props!.shapes.length).toBe(before);
    act(() => { board.props!.onMove('a1a1'); });
    expect(board.props!.shapes.length).toBe(before + 1);
    expect(await screen.findByText(/one piece is circled/)).toBeTruthy();
  });
});

describe('the path', () => {
  it('stays inside the card at any width and never puts two lessons on one spot', () => {
    for (const width of [300, 358, 700, 1000]) {
      const spots = pathSpots(10, width);
      for (const s of spots) { expect(s.x).toBeGreaterThanOrEqual(48); expect(s.x).toBeLessThanOrEqual(width - 48); }
      expect(new Set(spots.map((s) => `${s.x},${s.y}`)).size).toBe(10);
    }
  });
});
