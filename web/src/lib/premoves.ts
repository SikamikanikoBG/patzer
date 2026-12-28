// Premoves: moves queued while the opponent is still thinking, and the position
// the board shows with all of them already played.

import { Chess, type Move } from 'chess.js';

/** A move the player has queued up while the opponent is still thinking. */
export interface Premove { uci: string; from: string; to: string; san: string }

/** Hand the turn back to us without a move, so the next premove can be picked
 *  from the same side. En passant can't survive a pass, so it's cleared. */
function passTurn(fen: string): string {
  const parts = fen.split(' ');
  if (parts.length < 4) return fen;
  parts[1] = parts[1] === 'w' ? 'b' : 'w';
  parts[3] = '-';
  return parts.join(' ');
}

/** The legal moves of a position, for the board to offer. A premove that gives
 *  check, or a check on the board with the turn passed back to us, leaves the
 *  king where we could "take" it — chess.js lists that as a move. It isn't one,
 *  and a board without a king is a position nothing can read. */
export function boardMoves(fen: string): Move[] {
  try {
    return new Chess(fen).moves({ verbose: true }).filter((m) => (m.captured as string | undefined) !== 'k');
  } catch {
    return [];
  }
}

/** Play `uci` in `fen`; null when it can't be played (taking the king included). */
export function tryMove(fen: string, uci: string): { san: string; fen: string } | null {
  try {
    const c = new Chess(fen);
    const m = c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci.slice(4) || undefined });
    if (!m || (m.captured as string | undefined) === 'k') return null;
    return { san: m.san, fen: c.fen() };
  } catch {
    return null;
  }
}

/** The position as it would be with every queued move played, always with
 *  `me` to move so the board offers our own pieces. Premoving means acting on
 *  the opponent's clock, so the first thing it does is pass their turn: we are
 *  deliberately planning as if they had done nothing. Stops at the last
 *  position that can be played on from: what it returns always loads. */
export function applyPremoves(baseFen: string, list: Premove[], me: 'white' | 'black'): string {
  let fen = baseFen;
  if ((fen.split(' ')[1] === 'w' ? 'white' : 'black') !== me) {
    const passed = passTurn(fen);
    try { new Chess(passed); fen = passed; } catch { return fen; }
  }
  for (const p of list) {
    const played = tryMove(fen, p.uci);
    if (!played) return fen;
    const next = passTurn(played.fen);
    try { new Chess(next); } catch { return fen; }
    fen = next;
  }
  return fen;
}
