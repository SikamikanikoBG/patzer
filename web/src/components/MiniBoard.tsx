// A small picture of a position (the cards on Home): the same pieces and board
// as the real one, without its machinery.

import { createElement } from 'react';
import { cn } from '../lib/utils';
import { useAuth } from '../state/auth';

const NAMES: Record<string, string> = { k: 'king', q: 'queen', r: 'rook', b: 'bishop', n: 'knight', p: 'pawn' };

/** Every piece of a FEN with its column and row on the screen. */
export function piecesOf(fen: string, orientation: 'white' | 'black') {
  const out: { x: number; y: number; name: string; color: 'white' | 'black' }[] = [];
  fen.split(' ')[0]!.split('/').forEach((row, r) => {
    let f = 0;
    for (const ch of row) {
      if (ch >= '1' && ch <= '8') { f += Number(ch); continue; }
      const name = NAMES[ch.toLowerCase()];
      if (name) out.push({ x: orientation === 'white' ? f : 7 - f, y: orientation === 'white' ? r : 7 - r, name, color: ch < 'a' ? 'white' : 'black' });
      f++;
    }
  });
  return out;
}

export default function MiniBoard({ fen, orientation = 'white', className }: { fen: string; orientation?: 'white' | 'black'; className?: string }) {
  const { user } = useAuth();
  return (
    <div className={cn(`relative aspect-square board-theme-${user?.profile.board_theme ?? 'green'}`, className)} dir="ltr" aria-hidden>
      <div className="cg-wrap mini-board pointer-events-none h-full w-full">
        {createElement('cg-container', { style: { width: '100%', height: '100%' } },
          createElement('cg-board', null, piecesOf(fen, orientation).map((p) => createElement('piece', {
            key: `${p.x}${p.y}`, className: `${p.color} ${p.name}`, style: { transform: `translate(${p.x * 100}%, ${p.y * 100}%)` },
          }))))}
      </div>
    </div>
  );
}
