import { describe, expect, it } from 'vitest';
import { piecesOf } from './MiniBoard';

describe('piecesOf', () => {
  const fen = '4k3/8/8/8/8/8/P7/4K2R w K - 0 1';
  it('places every piece as White sees the board', () => {
    expect(piecesOf(fen, 'white')).toEqual([
      { x: 4, y: 0, name: 'king', color: 'black' },
      { x: 0, y: 6, name: 'pawn', color: 'white' },
      { x: 4, y: 7, name: 'king', color: 'white' },
      { x: 7, y: 7, name: 'rook', color: 'white' },
    ]);
  });
  it('turns the board for Black', () => {
    expect(piecesOf(fen, 'black')[3]).toEqual({ x: 0, y: 0, name: 'rook', color: 'white' });
  });
});
