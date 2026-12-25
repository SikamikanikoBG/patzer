// Arrows follow the piece they start from: a knight's bends the way the knight
// moves, two squares and then one, like on chess.com. chessground only draws
// straight ones, so each knight-shaped line it adds is replaced by a bent path
// before the browser paints it. That covers arrows you draw with the right
// button (also while you are drawing) and the ones from the coach and engine.

import type { Api } from 'chessground/api';
import type { Key } from 'chessground/types';

type Point = [number, number];

/** The path for an arrow drawn from `from` to `to` (in squares, `to` a little
 *  short of the square's centre), or null when it isn't a knight's move. */
export function knightPath(from: Point, to: Point): string | null {
  const dx = Math.round(to[0] - from[0]);
  const dy = Math.round(to[1] - from[1]);
  if (Math.abs(dx * dy) !== 2) return null;
  // Keep the head as far from the centre as chessground had it.
  const gap = Math.hypot(dx, dy) - Math.hypot(to[0] - from[0], to[1] - from[1]);
  const n = (v: number) => Number(v.toFixed(4));
  const along = Math.abs(dx) === 2;
  const corner: Point = along ? [from[0] + dx, from[1]] : [from[0], from[1] + dy];
  const end: Point = along
    ? [corner[0], corner[1] + dy - Math.sign(dy) * gap]
    : [corner[0] + dx - Math.sign(dx) * gap, corner[1]];
  return `M${n(from[0])},${n(from[1])} L${n(corner[0])},${n(corner[1])} L${n(end[0])},${n(end[1])}`;
}

/** The square at chessground's drawing coordinates (centre of the board 0,0). */
export function squareAt([x, y]: Point, orientation: 'white' | 'black'): Key {
  const file = Math.round(x + 3.5);
  const rank = Math.round(3.5 - y);
  const [f, r] = orientation === 'white' ? [file, rank] : [7 - file, 7 - rank];
  return `${'abcdefgh'[f]}${r + 1}` as Key;
}

/** Bend the knight arrows on this board from now on. Returns the way to stop. */
export function bendKnightArrows(board: HTMLElement, api: Api): () => void {
  const bend = () => {
    for (const line of board.querySelectorAll<SVGLineElement>('svg.cg-shapes line')) {
      const at = (name: string) => Number(line.getAttribute(name));
      const from: Point = [at('x1'), at('y1')];
      const d = knightPath(from, [at('x2'), at('y2')]);
      if (!d) continue;
      // From an empty square it is a knight planning its next jump; no other
      // piece moves like that, so from one of those the arrow stays straight.
      const piece = api.state.pieces.get(squareAt(from, api.state.orientation));
      if (piece && piece.role !== 'knight') continue;
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      for (const { name, value } of [...line.attributes]) if (!/^[xy][12]$/.test(name)) path.setAttribute(name, value);
      path.setAttribute('d', d);
      path.setAttribute('fill', 'none');
      path.setAttribute('stroke-linejoin', 'round');
      line.replaceWith(path);
    }
  };
  bend();
  const observer = new MutationObserver(bend);
  observer.observe(board, { childList: true, subtree: true });
  return () => observer.disconnect();
}
