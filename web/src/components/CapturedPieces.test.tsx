// @vitest-environment happy-dom
import { describe, it, expect, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import CapturedPieces from './CapturedPieces';

afterEach(cleanup);

// White took a knight and lost two pawns.
const KNIGHT_FOR_PAWN = 'r1bqkbnr/pppp1ppp/8/4p3/8/8/PPP2PPP/RNBQKBNR w KQkq - 0 4';
// Black has lost its h8 rook, White nothing.
const BLACK_ROOK_GONE = 'r3k3/pppppppp/8/8/8/8/PPPPPPPP/R3K2R w - - 0 1';
// White has lost its g1 knight, Black nothing.
const WHITE_KNIGHT_GONE = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKB1R w KQkq - 0 1';

describe('CapturedPieces', () => {
  it('shows the material lead, like chess.com, not the total captured', () => {
    const { container } = render(<CapturedPieces fen={KNIGHT_FOR_PAWN} side="white" />);
    // White captured a knight (3) and lost two pawns: +1, not +3.
    expect(container.textContent).toContain('+1');
    expect(container.textContent).not.toContain('+3');
  });

  it('shows no number next to the side that is behind', () => {
    const { container } = render(<CapturedPieces fen={KNIGHT_FOR_PAWN} side="black" />);
    expect(container.textContent).not.toMatch(/\+\d/);
  });

  it('shows nothing when material is level', () => {
    const { container } = render(<CapturedPieces fen="rnbqkbnr/pppp1ppp/8/8/8/8/PPP1PPPP/RNBQKBNR w KQkq - 0 3" side="white" />);
    expect(container.textContent).not.toMatch(/\+\d/);
  });

  it('draws a captured black rook as a black piece image, not a text glyph', () => {
    const { container } = render(<CapturedPieces fen={BLACK_ROOK_GONE} side="white" />);
    expect(container.querySelectorAll('piece.black.rook')).toHaveLength(1);
    expect(container.querySelector('piece.white')).toBeNull();
    // The unicode glyph would take the page's text colour and look white in dark mode.
    expect(container.textContent).not.toMatch(/[\u2654-\u265F]/);
  });

  it('draws the white pieces Black captured as white piece images', () => {
    const { container } = render(<CapturedPieces fen={WHITE_KNIGHT_GONE} side="black" />);
    expect(container.querySelectorAll('piece.white.knight')).toHaveLength(1);
    expect(container.querySelector('piece.black')).toBeNull();
    expect(container.textContent).toContain('+3');
  });
});
