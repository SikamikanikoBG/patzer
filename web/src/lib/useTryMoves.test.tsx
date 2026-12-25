// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Chess } from 'chess.js';

const { post } = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock('../api', () => ({ api: { post } }));
vi.mock('./sounds', () => ({ soundForMove: vi.fn(), inferMoveFlagsFromSan: vi.fn() }));

import '../i18n';
import { tryStart, useTryMoves } from './useTryMoves';

const line = (...moves: string[]) => {
  const c = new Chess();
  return [{ fen: c.fen(), san: undefined as string | undefined }, ...moves.map((m) => { const san = c.move(m).san; return { fen: c.fen(), san }; })];
};
const GAME = line('e4', 'e5', 'Nf3', 'Nc6');

describe('tryStart', () => {
  it('goes back to before your own move, and stays where it is your turn', () => {
    // After White's 2.Nf3: White tries another move there, Black answers it.
    expect(tryStart(GAME, 3, 'white')).toEqual({ fen: GAME[2]!.fen, previous: { fen: GAME[1]!.fen, san: 'e5' } });
    expect(tryStart(GAME, 3, 'black')!.fen).toBe(GAME[3]!.fen);
  });
  it('starts Black after the first move, and someone else\'s game before the move shown', () => {
    expect(tryStart(GAME, 0, 'black')!.fen).toBe(GAME[1]!.fen);
    expect(tryStart(GAME, 0, 'white')).toEqual({ fen: GAME[0]!.fen, previous: null });
    expect(tryStart(GAME, 3, null)!.fen).toBe(GAME[2]!.fen);
  });
  it('never starts from a finished game', () => {
    const mate = line('f3', 'e5', 'g4', 'Qh4#');
    expect(tryStart(mate, 4, 'white')).toBeNull();
    expect(tryStart(mate, 4, 'black')!.fen).toBe(mate[3]!.fen);
  });
});

describe('useTryMoves', () => {
  beforeEach(() => { vi.useFakeTimers(); post.mockReset(); });
  afterEach(() => { cleanup(); vi.useRealTimers(); });

  const start = { fen: GAME[2]!.fen, previous: null };
  const answer = { move: { san: 'd4', from: 'd2', to: 'd4', fen: line('e4', 'e5', 'd4')[3]!.fen }, reply: { san: 'exd4', from: 'e5', to: 'd4', fen: line('e4', 'e5', 'd4', 'exd4')[4]!.fen }, classification: 'good', text: 'That works.', over: null, eval_cp: 10, mate: null, best_san: null, story: { played: null, better: null } };
  const flush = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

  it('shows your move, the comment, then the answer, and it is your turn again', async () => {
    post.mockResolvedValue(answer);
    const { result } = renderHook(() => useTryMoves());
    expect(result.current.tryout).toBeNull();
    act(() => result.current.begin(start));
    act(() => result.current.tryout!.move('d2d4'));
    expect(result.current.tryout).toMatchObject({ thinking: true, yourTurn: false, fen: answer.move.fen });
    await flush();
    expect(result.current.tryout).toMatchObject({ thinking: false, yourTurn: false, fen: answer.move.fen });
    await flush(1500);
    expect(result.current.tryout).toMatchObject({ yourTurn: true, fen: answer.reply.fen, turn: 'white' });
    // The next question carries the coach's own move as the one before it.
    act(() => result.current.tryout!.move('d1d4'));
    expect(post).toHaveBeenLastCalledWith('/api/coach/try', expect.objectContaining({ fen: answer.reply.fen, uci: 'd1d4', previous: { fen: answer.move.fen, san: 'exd4' } }));
  });

  it('takes a move back, also while the coach is still thinking', async () => {
    let answerNow!: (v: unknown) => void;
    post.mockReturnValue(new Promise((r) => { answerNow = r; }));
    const { result } = renderHook(() => useTryMoves());
    act(() => result.current.begin(start));
    act(() => result.current.tryout!.move('d2d4'));
    act(() => result.current.tryout!.takeBack!());
    expect(result.current.tryout).toMatchObject({ fen: start.fen, yourTurn: true, last: null });
    await act(async () => { answerNow(answer); });
    expect(result.current.tryout).toMatchObject({ fen: start.fen, last: null });
  });

  it('puts the piece back when the move could not be judged', async () => {
    post.mockRejectedValue(new Error('engine_unavailable'));
    const { result } = renderHook(() => useTryMoves());
    act(() => result.current.begin(start));
    const key = result.current.tryout!.resetKey;
    act(() => result.current.tryout!.move('d2d4'));
    await flush();
    expect(result.current.tryout).toMatchObject({ failed: true, yourTurn: true, fen: start.fen });
    expect(result.current.tryout!.resetKey).toBeGreaterThan(key);
  });
});
