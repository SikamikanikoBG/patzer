// Turning what the board reader saw in a picture into a position for the Lab.
// Pure: the reader itself (WebAssembly, the model) is lib/boardRecognizer.ts.

import { Chess } from 'chess.js';
import { CONFIDENCE_FLOOR, flipPlacement, placementToFen, resolveOrientation } from '@scoriiu/fenshot';

export type Side = 'white' | 'black';

export interface BoardRead {
  /** The pieces as if White were at the bottom of the picture. */
  placement: string;
  /** How sure the reader is of each square, a1, b1 … h8 — same assumption. */
  confidences: number[];
  reliable: boolean;
}

const other = (side: Side): Side => (side === 'white' ? 'black' : 'white');

/** The pieces' real squares, given who is at the bottom of the picture. */
function placementFrom(read: BoardRead, bottom: Side): string {
  return bottom === 'black' ? flipPlacement(read.placement) : read.placement;
}

function inCheck(placement: string, side: Side): boolean {
  return new Chess(`${placement} ${side[0]} - - 0 1`, { skipValidation: true }).inCheck();
}

/** A side can't be to move while the other king is in check. */
export function canBeToMove(read: BoardRead, bottom: Side, side: Side): boolean {
  return !inCheck(placementFrom(read, bottom), other(side));
}

/** Who sits at the bottom of the picture: the pawns give it away. */
export function guessBottom(read: BoardRead): Side {
  return resolveOrientation(read.placement).orientation;
}

/** A picture doesn't say whose move it is. A king in check does; otherwise
 *  the side at the bottom, which is how puzzles are drawn. */
export function guessToMove(read: BoardRead, bottom: Side): Side {
  return canBeToMove(read, bottom, bottom) ? bottom : other(bottom);
}

export function scanToFen(read: BoardRead, bottom: Side, toMove: Side): string {
  return placementToFen(placementFrom(read, bottom), toMove === 'white' ? 'w' : 'b');
}

/** Can the Lab and Stockfish work with it? A misread can lose a king, put a
 *  pawn on the last rank, or leave the side that just moved in check. */
export function isPossible(fen: string): boolean {
  try {
    const chess = new Chess(fen);
    return !inCheck(fen.split(' ')[0]!, chess.turn() === 'w' ? 'black' : 'white');
  } catch {
    return false;
  }
}

/** The squares worth a second look, from a1 to h8. */
export function unsureSquares(read: BoardRead, bottom: Side): string[] {
  return read.confidences
    .flatMap((confidence, i) => (confidence < CONFIDENCE_FLOOR ? [bottom === 'black' ? 63 - i : i] : []))
    .sort((a, b) => a - b)
    .map((i) => `${'abcdefgh'[i % 8]}${Math.floor(i / 8) + 1}`);
}
