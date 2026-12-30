// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { BOARDS, boardsCss, findBoard } from './boards';
import { applyTheme, DEFAULT_THEME, THEMES } from './index';
import { PIECE_NAMES, PIECE_SETS, DEFAULT_PIECES, applyPieceSet, findPieceSet, pieceUrl, piecesCss, type PieceKey } from './pieceSets';

const ID = /^[a-z0-9-]{1,32}$/; // what the server accepts

describe('boards', () => {
  it('have unique ids the server accepts', () => {
    expect(new Set(BOARDS.map((b) => b.id)).size).toBe(BOARDS.length);
    for (const b of BOARDS) expect(b.id).toMatch(ID);
  });
  it('each get a rule, except the ones the stylesheets draw', () => {
    const css = boardsCss();
    for (const b of BOARDS) expect(css.includes(`.board-theme-${b.id} `)).toBe(!['wood', 'green', 'blue'].includes(b.id));
  });
  it('fall back to the first on an unknown id', () => {
    expect(findBoard('gone').id).toBe('wood');
  });
});

describe('piece sets', () => {
  it.each(PIECE_SETS.filter((s) => s.id !== DEFAULT_PIECES).map((s) => s.id))('%s has all twelve pieces', (id) => {
    expect(id).toMatch(ID);
    for (const color of ['white', 'black'] as const) {
      for (const p of Object.keys(PIECE_NAMES) as PieceKey[]) expect(pieceUrl(id, color, p), `${color} ${p}`).toBeTruthy();
    }
    expect(piecesCss(id).match(/background-size: contain/g)).toHaveLength(12);
  });
  it('leaves the default set to the stylesheet', () => {
    expect(piecesCss(DEFAULT_PIECES)).toBe('');
    expect(findPieceSet('gone').id).toBe(DEFAULT_PIECES);
  });
});

describe('a picked piece set', () => {
  afterEach(() => { applyTheme(DEFAULT_THEME.id); applyPieceSet(DEFAULT_PIECES); document.body.innerHTML = ''; });

  /** Does a rule of the picked set reach this element? */
  const drawn = (selector: string, set: string) => {
    const piece = document.querySelector(selector)!;
    return [...piecesCss(set).matchAll(/^(.+?) \{/gm)].some(([, rule]) => piece.matches(rule!));
  };

  it.each(THEMES.map((t) => [t.id, t] as const))('shows in %s exactly when the theme has no pieces of its own', (id, theme) => {
    document.body.innerHTML = '<div class="cg-wrap"><cg-container><cg-board><piece class="white king"></piece></cg-board></cg-container></div>';
    applyTheme(id);
    applyPieceSet('chessnut');
    expect(drawn('piece', 'chessnut')).toBe(!theme.pieces);
    applyPieceSet('staunton');
    expect(drawn('piece', 'staunton')).toBe(!theme.pieces);
    expect(drawn('cg-board', 'staunton'), 'room for the tall heads').toBe(!theme.pieces);
  });
});
