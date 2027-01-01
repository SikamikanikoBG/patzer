import { Fragment } from 'react';
import { useTranslation } from 'react-i18next';
import MoveRow from './MoveRow';
import type { PhaseSplit } from '../types';

interface Move { ply: number; san: string; classification?: string }

interface Props {
  moves: Move[];
  current: number;
  onSelect: (ply: number) => void;
  /** Optional phase split — when present, inserts OPENING / MIDDLEGAME /
   *  ENDGAME divider rows between move-pairs to match chess.com Game Review. */
  phaseSplit?: PhaseSplit | null;
  /** Height cap, 420 px by default: pixels, or a CSS length such as '100%'
   *  to fill the parent. */
  maxHeight?: number | string;
  /** Plies to make stand out (the rest is dimmed) — see MoveRow. */
  highlight?: Set<number> | null;
  /** Seconds spent on each move, when the game has clock times. */
  times?: (number | null)[] | null;
  /** True when ply 1 is Black's move (e.g. a FEN position with Black to move). */
  startsBlack?: boolean;
  /** Fullmove number for the first move row (defaults to 1). */
  startMoveNumber?: number;
  /** Plies a side line leaves the list at, with how many do (the Lab). */
  branches?: ReadonlyMap<number, number> | null;
  /** The ply the line on the board left this list at: outlined. */
  departed?: number | null;
}

// Two-column move-pair-per-row list. The badge sits to the right of each SAN,
// the current half-move is highlighted, and the row's left edge is tinted by
// the worst classification in the pair (matching chess.com Game Review).
export default function MoveList({ moves, current, onSelect, phaseSplit, maxHeight = 420, highlight, times, startsBlack = false, startMoveNumber = 1, branches, departed }: Props) {
  const { t } = useTranslation();
  const baseNum = Math.max(1, startMoveNumber);
  const rows: { num: number; white?: Move; black?: Move }[] = [];
  if (startsBlack && moves.length > 0) {
    rows.push({ num: baseNum, white: undefined, black: moves[0] });
    for (let i = 1; i < moves.length; i += 2) {
      rows.push({ num: baseNum + Math.ceil(i / 2), white: moves[i], black: moves[i + 1] });
    }
  } else {
    for (let i = 0; i < moves.length; i += 2) {
      rows.push({ num: baseNum + i / 2, white: moves[i], black: moves[i + 1] });
    }
  }

  // The row a ply sits in, numbered the way the rows above are.
  const rowOfPly = (ply: number) => (startsBlack ? baseNum + Math.floor(ply / 2) : baseNum + Math.ceil(ply / 2) - 1);

  // Build a map from "move-pair number" to "phase label to insert BEFORE it".
  // The first phase label sits at the top (no insertion above row 1 needed —
  // chess.com renders OPENING as a banner above the list).
  const phaseAtPair: Map<number, 'opening' | 'middlegame' | 'endgame'> = new Map();
  if (phaseSplit?.middlegame?.from_ply) {
    phaseAtPair.set(rowOfPly(phaseSplit.middlegame.from_ply), 'middlegame');
  }
  if (phaseSplit?.endgame?.from_ply) {
    phaseAtPair.set(rowOfPly(phaseSplit.endgame.from_ply), 'endgame');
  }

  return (
    <div
      dir="ltr"
      className="overflow-auto rounded-md border border-chesscom-200 bg-white dark:border-chesscom-700 dark:bg-chesscom-800/60"
      style={{ maxHeight }}
    >
      <div className="sticky top-0 z-10 grid grid-cols-[2.25rem_1fr_1fr] border-b border-chesscom-200 bg-chesscom-50 px-0 py-1 text-[11px] font-semibold uppercase tracking-wide text-chesscom-500 dark:border-chesscom-700 dark:bg-chesscom-900 dark:text-chesscom-300">
        <div />
        <div className="px-2">{t('review.white')}</div>
        <div className="px-2">{t('review.black')}</div>
      </div>
      {phaseSplit?.opening && (
        <PhaseDivider label={t('review.opening')} />
      )}
      {rows.map((r) => {
        const phaseHere = phaseAtPair.get(r.num);
        return (
          <Fragment key={r.num}>
            {phaseHere && (
              <PhaseDivider label={phaseHere === 'middlegame' ? t('review.middlegame') : t('review.endgame')} />
            )}
            <MoveRow
              num={r.num}
              white={r.white}
              black={r.black}
              current={current}
              onSelect={onSelect}
              highlight={highlight}
              times={times}
              branches={branches}
              departed={departed}
            />
          </Fragment>
        );
      })}
    </div>
  );
}

function PhaseDivider({ label }: { label: string }) {
  return (
    <div className="border-b border-t border-chesscom-200 bg-chesscom-50/70 px-3 py-1 text-[10px] font-bold uppercase tracking-[0.08em] text-chesscom-500 dark:border-chesscom-700 dark:bg-chesscom-900/40">
      {label}
    </div>
  );
}
