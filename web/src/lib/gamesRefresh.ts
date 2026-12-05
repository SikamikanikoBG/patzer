// Game lists (Review, Home) refresh on their own. Games arrive without anybody
// on the page doing anything — the Chess.com sync imports them in the
// background, then analyzes them — and a list that only loads on mount kept a
// new game hidden until the next reload, by which time it was usually already
// analyzed. Refresh every 30 s; every 2 s while a listed game is being
// analyzed, so its "Analyzing…" badge moves and the accuracy shows within
// seconds of the result. React Query pauses this while the tab is hidden.

import type { GameRow } from '../types';

export const GAMES_IDLE_REFRESH_MS = 30_000;
export const GAMES_ANALYZING_REFRESH_MS = 2_000;

export function gamesRefetchInterval(query: { state: { data?: { games: GameRow[] } } }): number {
  return query.state.data?.games.some((g) => g.analyzing) ? GAMES_ANALYZING_REFRESH_MS : GAMES_IDLE_REFRESH_MS;
}

/** Query options shared by every list of the user's games. */
export const gamesListRefresh = {
  refetchInterval: gamesRefetchInterval,
  refetchOnWindowFocus: true,
} as const;
