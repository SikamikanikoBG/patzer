// A game that has just ended reaches the Chess.com archive some seconds after
// it finishes (measured: 7 to 65 s in the local database). An Import clicked
// right then finds nothing new, and the game would only appear on the sync's
// next tick. So an empty Import is checked again a little later, in the
// background, and the game shows up without another click.

import { importChessComGames } from './chesscomImport.js';

/** Waits before each re-check, one after another: about 30 s, 1.5 min and 3 min
 *  after the Import that found nothing. */
export const RECHECK_WAITS_MS = [30_000, 60_000, 90_000];

// One pending re-check per user: a second empty Import while one is waiting adds nothing.
const rechecking = new Set<number>();

export function scheduleChessComRecheck(
  userId: number,
  username: string,
  limit: number,
  waitsMs: readonly number[] = RECHECK_WAITS_MS,
): void {
  if (rechecking.has(userId)) return;
  rechecking.add(userId);
  void (async () => {
    try {
      for (const wait of waitsMs) {
        await new Promise((resolve) => setTimeout(resolve, wait));
        const r = await importChessComGames(userId, username, limit);
        if (r.imported > 0) {
          console.log(`[chesscom-import] user ${userId}: ${r.imported} new game(s) on a re-check`);
          return;
        }
      }
    } catch (err) {
      console.warn(`[chesscom-import] re-check for user ${userId}:`, err instanceof Error ? err.message : err);
    } finally {
      rechecking.delete(userId);
    }
  })();
}
