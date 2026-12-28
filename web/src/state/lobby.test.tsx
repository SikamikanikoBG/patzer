// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('../api', () => ({ api: { get, post } }));

import { useLobby, useLobbyRefresh } from './lobby';

// Let the mocked requests resolve and React flush the effects their set() calls trigger.
async function settle() {
  for (let i = 0; i < 10; i++) {
    await act(async () => { await Promise.resolve(); });
  }
}

describe('useLobbyRefresh (#109)', () => {
  beforeEach(() => {
    useLobby.setState({ users: [], incoming: [], outgoing: [] });
    // A fresh array on every response, as the real API returns.
    get.mockImplementation(async (url: string) =>
      url === '/api/lobby/users' ? { users: [] } : { challenges: [] });
  });
  afterEach(() => {
    cleanup();
    get.mockReset();
  });

  it('fetches once when the friend tab opens, not after every store update', async () => {
    renderHook(() => useLobbyRefresh(true));
    await settle();
    expect(get.mock.calls.map((c) => c[0]).sort()).toEqual([
      '/api/challenges/incoming',
      '/api/challenges/outgoing',
      '/api/lobby/users',
    ]);
  });

  it('does nothing while inactive and refetches when the tab is entered again', async () => {
    const { rerender } = renderHook(({ on }) => useLobbyRefresh(on), { initialProps: { on: false } });
    await settle();
    expect(get).not.toHaveBeenCalled();

    rerender({ on: true });
    await settle();
    expect(get).toHaveBeenCalledTimes(3);

    rerender({ on: false });
    rerender({ on: true });
    await settle();
    expect(get).toHaveBeenCalledTimes(6);
  });
});

describe('sendChallenge', () => {
  it('takes the color you want for yourself and invites the other player to the opposite one', async () => {
    get.mockResolvedValue({ challenges: [] });
    post.mockResolvedValue({});
    for (const [mine, theirs] of [['white', 'black'], ['black', 'white'], ['random', 'random']] as const) {
      await useLobby.getState().sendChallenge(7, mine, 'rapid');
      expect(post).toHaveBeenLastCalledWith('/api/challenges', { to_user_id: 7, color: theirs, time_control: 'rapid' });
    }
  });
});
