import { Chess } from 'chess.js';
import { PieceIcon } from './learn/LessonIcon';

const VALUE: Record<string, number> = { Q: 9, R: 5, B: 3, N: 3, P: 1 };
const START: Record<string, number> = { Q: 1, R: 2, B: 2, N: 2, P: 8 };

// Returns captured pieces for each side and the material balance (white perspective).
function counts(fen: string) {
  const white: Record<string, number> = { Q: 0, R: 0, B: 0, N: 0, P: 0 };
  const black: Record<string, number> = { Q: 0, R: 0, B: 0, N: 0, P: 0 };
  try {
    const c = new Chess(fen);
    for (const row of c.board()) {
      for (const sq of row) {
        if (!sq || sq.type === 'k') continue;
        const k = sq.type.toUpperCase();
        if (sq.color === 'w') white[k] = (white[k] ?? 0) + 1;
        else black[k] = (black[k] ?? 0) + 1;
      }
    }
  } catch { /* ignore */ }
  return { white, black };
}

interface Props {
  fen: string;
  side: 'white' | 'black'; // captured pieces of this player (i.e. enemy pieces removed)
  size?: 'xs' | 'sm' | 'md';
}

/** The box of one piece, and how far the next one of the same kind slides over it. */
const SIZES = {
  xs: { piece: 'h-4 w-4', overlap: '-ml-2', empty: 'h-4' },
  sm: { piece: 'h-5 w-5', overlap: '-ml-3', empty: 'h-6' },
  md: { piece: 'h-8 w-8', overlap: '-ml-5', empty: 'h-6' },
};

export default function CapturedPieces({ fen, side, size = 'sm' }: Props) {
  const c = counts(fen);
  // The pieces this `side` has captured = the OPPOSITE side's missing pieces.
  // They keep that side's colour. Drawn with the active piece set's images, not
  // font glyphs: a glyph takes the text colour, so on a dark page Black's
  // captured pieces looked white.
  const oppKey = side === 'white' ? 'black' : 'white';
  const opp = (side === 'white' ? c.black : c.white);
  const own = (side === 'white' ? c.white : c.black);

  const captured: string[] = [];
  for (const k of ['Q', 'R', 'B', 'N', 'P']) {
    const missing = (START[k] ?? 0) - (opp[k] ?? 0);
    for (let i = 0; i < missing; i++) captured.push(k);
  }
  // Like chess.com: the number is the material lead on the board (this side's
  // pieces minus the opponent's), shown only next to the side that is ahead —
  // not the total value this side has captured.
  const material = (set: Record<string, number>) => Object.entries(set).reduce((sum, [k, n]) => sum + (VALUE[k] ?? 0) * n, 0);
  const mat = material(own) - material(opp);

  if (captured.length === 0 && mat <= 0) return <div className={SIZES[size].empty} />;

  return (
    <div className="flex shrink-0 items-center gap-1">
      {/* Always one line, like chess.com: pieces of a kind overlap, so a whole
          army fits next to a name on a phone. */}
      <div className="flex leading-none">
        {captured.map((type, i) => (
          <span key={i} className={i === 0 ? 'flex' : captured[i - 1] === type ? `flex ${SIZES[size].overlap}` : 'flex -ml-1'}>
            <PieceIcon piece={type} color={oppKey} className={SIZES[size].piece} />
          </span>
        ))}
      </div>
      {mat > 0 && (
        <span className={`ml-1 rounded bg-accent-500/15 px-1.5 text-[11px] font-mono font-bold text-accent-700 dark:text-accent-300 ${size === 'xs' ? 'leading-4' : 'py-0.5'}`}>
          +{mat}
        </span>
      )}
    </div>
  );
}
