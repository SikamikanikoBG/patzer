// How long each move took, from the clock comments ([%clk 0:09:58.3]) that
// Chess.com and Lichess write into a PGN after every move.

const CLOCK = /\[%clk (\d+):(\d+):(\d+(?:\.\d+)?)\]/g;

/** Seconds per ply, or null when the game has no clocks or not one per move. */
export function timesFromPgn(pgn: string): (number | null)[] | null {
  const clocks = [...pgn.matchAll(CLOCK)].map((m) => Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]));
  if (clocks.length < 2) return null;
  const tc = /\[TimeControl "(\d+)(?:\+(\d+))?"\]/.exec(pgn);
  if (!tc) return null; // daily games count days, not a clock
  const start = Number(tc[1]);
  const increment = Number(tc[2] ?? 0);
  // Every move has to have its clock, or the times land on the wrong moves.
  const moves = pgn.slice(pgn.lastIndexOf(']\n\n') + 1).replace(/\{[^}]*\}/g, ' ').replace(/\([^)]*\)/g, ' ')
    .split(/\s+/).filter((w) => /^(?:\d+\.+)?[KQRBNOa-h]/.test(w));
  if (moves.length !== clocks.length) return null;
  return clocks.map((c, i) => {
    const before = i < 2 ? start : clocks[i - 2]!;
    const spent = before - c + increment;
    return spent >= 0 ? Math.round(spent * 10) / 10 : null;
  });
}

export function fmtMoveTime(seconds: number): string {
  if (seconds < 10) return `${seconds.toFixed(1)}s`;
  if (seconds < 60) return `${Math.round(seconds)}s`;
  return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
}
