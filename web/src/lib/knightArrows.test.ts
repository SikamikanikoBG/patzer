// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { bendKnightArrows, knightPath, squareAt } from './knightArrows';

describe('knightPath', () => {
  it('goes two squares, then one, and stops short of the centre', () => {
    // g1–f3, as chessground gives it: 10/64 of a square short along the line.
    const [dx, dy] = [-1, -2]; const k = 1 - (10 / 64) / Math.hypot(1, 2);
    expect(knightPath([2.5, 3.5], [2.5 + dx * k, 3.5 + dy * k])).toBe('M2.5,3.5 L2.5,1.5 L1.6563,1.5');
    expect(knightPath([0, 0], [2, 1])).toBe('M0,0 L2,0 L2,1');
  });
  it('leaves every other direction alone', () => {
    for (const to of [[0, 3], [2, 2], [1, 0], [3, 1]] as [number, number][]) expect(knightPath([0, 0], to)).toBeNull();
  });
});

it('finds the square from either side', () => {
  expect(squareAt([2.5, 3.5], 'white')).toBe('g1');
  expect(squareAt([2.5, 3.5], 'black')).toBe('b8');
});

describe('bendKnightArrows', () => {
  let stop = () => {};
  afterEach(() => stop());
  function board(role: string | null) {
    const el = document.createElement('div');
    el.innerHTML = '<svg class="cg-shapes"><g></g></svg>';
    document.body.append(el);
    stop = bendKnightArrows(el, { state: { orientation: 'white', pieces: new Map(role ? [['g1', { role, color: 'white' }]] : []) } } as never);
    return el;
  }
  const draw = async (el: HTMLElement, x2: number, y2: number) => {
    const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
    for (const [k, v] of Object.entries({ x1: 2.5, y1: 3.5, x2, y2, stroke: 'green', 'marker-end': 'url(#arrowhead-g)' })) line.setAttribute(k, String(v));
    el.querySelector('g')!.append(line);
    await new Promise((r) => setTimeout(r));
    return el.querySelector('g')!.lastElementChild!;
  };

  it('bends an arrow from a knight and keeps its colour and head', async () => {
    const shape = await draw(board('knight'), 1.55, 1.6);
    expect(shape.tagName.toLowerCase()).toBe('path');
    expect(shape.getAttribute('stroke')).toBe('green');
    expect(shape.getAttribute('marker-end')).toBe('url(#arrowhead-g)');
  });
  it('bends one from an empty square, but not from another piece', async () => {
    expect((await draw(board(null), 1.55, 1.6)).tagName.toLowerCase()).toBe('path');
    expect((await draw(board('queen'), 1.55, 1.6)).tagName.toLowerCase()).toBe('line');
  });
  it('keeps a straight arrow straight', async () => {
    expect((await draw(board('knight'), 2.5, 0.6)).tagName.toLowerCase()).toBe('line');
  });
});
