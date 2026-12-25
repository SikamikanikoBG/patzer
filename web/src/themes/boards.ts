// Every board Settings offers. To add one: one line here. The ids are stored on
// profiles, so don't rename them; the names are names, not translated.

import grain from './classic/grain.webp';

export interface Board {
  id: string;
  name: string;
  light: string;
  dark: string;
  /** Wood grain over the squares. */
  grain?: boolean;
}

export const BOARDS: readonly Board[] = [
  { id: 'wood', name: 'Wood', light: '#cdae7a', dark: '#845c38', grain: true },
  { id: 'green', name: 'Green', light: '#eeeed2', dark: '#769656' },
  { id: 'blue', name: 'Blue', light: '#dee3e6', dark: '#788a94' },
  { id: 'walnut', name: 'Walnut', light: '#c9a27a', dark: '#5b3a29', grain: true },
  { id: 'maple', name: 'Maple', light: '#eed9b3', dark: '#b98a56', grain: true },
  { id: 'cherry', name: 'Cherry', light: '#e3b892', dark: '#8f3f2b', grain: true },
  { id: 'ebony', name: 'Ebony', light: '#b9a78f', dark: '#3d3530', grain: true },
  { id: 'brown', name: 'Brown', light: '#f0d9b5', dark: '#b58863' },
  { id: 'tournament', name: 'Tournament', light: '#f3f3ea', dark: '#2f6b46' },
  { id: 'ocean', name: 'Ocean', light: '#e9f0f7', dark: '#4b7399' },
  { id: 'ice', name: 'Ice', light: '#f0f7fa', dark: '#9dbfd0' },
  { id: 'slate', name: 'Slate', light: '#b8bcc2', dark: '#5b626c' },
  { id: 'ruins', name: 'Ruins', light: '#e3ead0', dark: '#8a9a92' },
  { id: 'purple', name: 'Purple', light: '#efe9f7', dark: '#8877b7' },
  { id: 'bubblegum', name: 'Bubblegum', light: '#fdeef2', dark: '#ee9fb6' },
  { id: 'sand', name: 'Sand', light: '#ecdcc0', dark: '#c4a57c' },
  { id: 'coral', name: 'Coral', light: '#f3e9d9', dark: '#d0705a' },
];

/** Drawn by the stylesheets already (index.css and classic.css). */
const BUILT_IN = new Set(['wood', 'green', 'blue']);
const DEFAULT_BOARD = BOARDS[0]!;

export function findBoard(id: string | null | undefined): Board {
  return BOARDS.find((b) => b.id === id) ?? DEFAULT_BOARD;
}

/** One light and one dark square per corner; tiled at 25% it is a whole board. */
export function boardImage({ light, dark }: Pick<Board, 'light' | 'dark'>): string {
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 2 2' shape-rendering='crispEdges'><rect width='2' height='2' fill='${light}'/><rect x='1' width='1' height='1' fill='${dark}'/><rect y='1' width='1' height='1' fill='${dark}'/></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

/** `background` layers of a board, for the CSS below and the tiles in Settings. */
export function boardBackground(board: Board): { image: string; size: string } {
  return board.grain
    ? { image: `url("${grain}"), ${boardImage(board)}`, size: '100% 100%, 25% 25%' }
    : { image: boardImage(board), size: '25% 25%' };
}

export function boardsCss(): string {
  return BOARDS.filter((b) => !BUILT_IN.has(b.id)).map((b) => {
    const bg = boardBackground(b);
    return `.board-theme-${b.id} cg-board { background-image: ${bg.image} !important; background-size: ${bg.size} !important; background-position: 0 0 !important; }`;
  }).join('\n');
}
