import { describe, expect, it } from 'vitest';
import {
  canBeToMove, guessBottom, guessToMove, isPossible, scanToFen, unsureSquares, type BoardRead,
} from './boardScan';

const read = (placement: string, confidences = Array<number>(64).fill(1)): BoardRead => ({ placement, confidences, reliable: true });
const italian = 'r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R';
const rotated = italian.split('').reverse().join('');

describe('a board read from a picture', () => {
  it('keeps a picture with White at the bottom as it is', () => {
    const scan = read(italian);
    expect(guessBottom(scan)).toBe('white');
    expect(scanToFen(scan, 'white', 'white')).toBe(`${italian} w KQkq - 0 1`);
  });

  it('turns a picture with Black at the bottom, and takes Black to be to move', () => {
    const scan = read(rotated);
    expect(guessBottom(scan)).toBe('black');
    expect(guessToMove(scan, 'black')).toBe('black');
    expect(scanToFen(scan, 'black', 'black')).toBe(`${italian} b KQkq - 0 1`);
  });

  it('gives the move to the side in check, whoever is at the bottom', () => {
    const scan = read('4k3/8/8/8/8/8/PPP5/K3R3');
    expect(guessToMove(scan, 'white')).toBe('black');
    expect(canBeToMove(scan, 'white', 'white')).toBe(false);
    expect(isPossible(scanToFen(scan, 'white', 'white'))).toBe(false);
    expect(isPossible(scanToFen(scan, 'white', 'black'))).toBe(true);
  });

  it('refuses a misread without a king or with a pawn on the last rank', () => {
    expect(isPossible('8/8/8/8/8/8/8/4K3 w - - 0 1')).toBe(false);
    expect(isPossible('4k2P/8/8/8/8/8/8/4K3 w - - 0 1')).toBe(false);
  });

  it('names the unsure squares, also with Black at the bottom', () => {
    const confidences = Array<number>(64).fill(1);
    confidences[0] = 0.4; // bottom left of the picture
    confidences[10] = 0.6; // third from the left, one row up
    expect(unsureSquares(read(italian, confidences), 'white')).toEqual(['a1', 'c2']);
    expect(unsureSquares(read(rotated, confidences), 'black')).toEqual(['f7', 'h8']);
  });
});
