// The piece sets Settings offers in every theme that has no pieces of its own.
// To add one: a folder in ./pieces with wK, wQ … bP, a line here and its licence in THIRD_PARTY_NOTICES.md.

const FILES = import.meta.glob<string>('./pieces/*/*.{svg,webp}', { eager: true, query: '?url', import: 'default' });

export interface PieceSet {
  id: string;
  /** A name, not translated. */
  name: string;
}

/** `cburnett` is what every profile starts with: chessground's own pieces, and wooden ones on Classic's Wood board. */
export const DEFAULT_PIECES = 'cburnett';

export const PIECE_SETS: readonly PieceSet[] = [
  { id: DEFAULT_PIECES, name: 'Classic' },
  { id: 'staunton', name: '3D - Staunton' },
  { id: 'staunton-ivory', name: '3D - Ivory' },
  { id: 'staunton-marble', name: '3D - Marble' },
  { id: 'staunton-jade', name: '3D - Jade' },
  { id: 'staunton-metal', name: '3D - Metal' },
  { id: 'staunton-glass', name: '3D - Glass' },
  { id: 'chessnut', name: 'Chessnut' },
  { id: 'fantasy', name: 'Fantasy' },
  { id: 'spatial', name: 'Spatial' },
  { id: 'celtic', name: 'Celtic' },
  { id: 'rhosgfx', name: 'RhosGFX' },
  { id: 'papercut', name: 'Papercut' },
  { id: 'firi', name: 'Firi' },
];

export const PIECE_NAMES = { K: 'king', Q: 'queen', R: 'rook', B: 'bishop', N: 'knight', P: 'pawn' } as const;
export type PieceKey = keyof typeof PIECE_NAMES;

export function findPieceSet(id: string | null | undefined): PieceSet {
  return PIECE_SETS.find((s) => s.id === id) ?? PIECE_SETS[0]!;
}

/** The image of one piece, or null for the default set, which lives in CSS. */
export function pieceUrl(set: string, color: 'white' | 'black', piece: PieceKey): string | null {
  const base = `./pieces/${set}/${color[0]}${piece}`;
  return FILES[`${base}.svg`] ?? FILES[`${base}.webp`] ?? null;
}

/** The 3D sets, drawn at an angle. */
const isTall = (set: string) => set.startsWith('staunton');

/** `applyTheme` puts this on <html> for a theme that draws its own pieces: no picked set shows then. */
export const OWN_PIECES_ATTR = 'data-own-pieces';

export function piecesCss(set: string): string {
  const root = `:root:not([${OWN_PIECES_ATTR}])[data-pieces='${set}']`;
  const pieces = (['white', 'black'] as const).flatMap((color) => (Object.keys(PIECE_NAMES) as PieceKey[]).map((p) => {
    const url = pieceUrl(set, color, p);
    if (!url) return null;
    const wrap = `${root} .cg-wrap:not(.default-pieces .cg-wrap)`;
    const piece = `piece.${PIECE_NAMES[p]}.${color}`;
    const flat = `${wrap} ${piece} { background-image: url("${url}"); background-size: contain; background-position: center; background-repeat: no-repeat; }`;
    if (!isTall(set)) return flat;
    // On a board a 3D piece stands on its square and reaches over the one
    // behind it. Its picture is taller than a square, so it goes in a layer of
    // its own; icons and menus keep the whole piece inside their box.
    return `${flat}\n${wrap} cg-container ${piece} { background-image: none; }\n${wrap} cg-container ${piece}::before { content: ''; position: absolute; left: -1%; bottom: -13%; width: 110%; height: 140.6%; background: url("${url}") center / contain no-repeat; pointer-events: none; }`;
  })).filter(Boolean);
  // The heads of the back rank stand out over the edge of the board.
  if (isTall(set)) pieces.push(`${root} .cg-wrap:not(.mini-board, .default-pieces .cg-wrap) cg-board { overflow: visible; }`);
  return pieces.join('\n');
}

function styleTag(id: string): HTMLStyleElement {
  let style = document.getElementById(id) as HTMLStyleElement | null;
  if (!style) {
    style = document.createElement('style');
    style.id = id;
    document.head.appendChild(style);
  }
  return style;
}

/** Put a set on every board and piece icon. Unknown ids fall back to the default. */
export function applyPieceSet(id: string | null | undefined): void {
  const set = findPieceSet(id).id;
  const style = styleTag('patzer-pieces');
  if (style.dataset.set !== set) {
    style.textContent = piecesCss(set);
    style.dataset.set = set;
  }
  document.documentElement.dataset.pieces = set;
}

export function installStyle(id: string, css: string): void {
  styleTag(id).textContent = css;
}
