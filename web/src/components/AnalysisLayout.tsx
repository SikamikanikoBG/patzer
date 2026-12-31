import type { ReactNode, Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from 'lucide-react';
import { cn } from '../lib/utils';

// The computer page of Game Review, shared with the Lab. Everything but the
// board leaves the board column, so the board can use the full height of the
// workspace. On wide screens (REVIEW_THREE_COLUMN_QUERY) the moves and the
// step controls get a column of their own on the left; on laptops they go in
// the rail on the right, whose actions row (the step controls) stays put
// under it. Phones have layouts of their own.
export default function AnalysisLayout({
  wide, left, evalBar, board, boardClassName, rail, railRef, railActions,
}: {
  /** Three columns: REVIEW_THREE_COLUMN_QUERY matches. */
  wide: boolean;
  /** The left column, wide screens only. */
  left?: ReactNode;
  /** Beside the board, when the eval bar is on. */
  evalBar?: ReactNode;
  /** The board and whatever sits on it, in a square. */
  board: ReactNode;
  /** The board theme class (board-theme-…). */
  boardClassName: string;
  /** The rail on the right: scrolls inside itself so the page stays put. */
  rail: ReactNode;
  railRef?: Ref<HTMLDivElement>;
  /** Under the rail, not scrolling: always in the same place. */
  railActions?: ReactNode;
}) {
  return (
    <div className="flex h-[calc(100vh-2.75rem)] min-h-[26rem] gap-4">
      {wide && left && (
        <div className="flex min-h-0 w-[300px] shrink-0 flex-col 2xl:w-[340px]">
          {left}
        </div>
      )}

      {/* BOARD COLUMN: the eval bar and the board, as large as the height and
          the side columns allow (`aspect-square` keeps it square). */}
      <div className="flex min-w-0 flex-1 items-start justify-center">
        <div className="relative flex w-full items-stretch justify-center gap-2">
          {evalBar}
          <div className={cn('relative aspect-square w-full min-w-0 max-w-[calc(100vh-2.75rem)]', boardClassName)}>
            {board}
          </div>
        </div>
      </div>

      <div className={cn('flex min-h-0 min-w-0 shrink-0 flex-col', wide ? 'w-[340px] 2xl:w-[400px]'
        // Laptops: also the width a square board can't use at this window height.
        : 'w-[clamp(380px,calc(100vw-100vh-14rem),480px)]')}>
        <div ref={railRef} className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1" data-testid="review-rail">
          {rail}
        </div>
        {railActions && (
          <div className="shrink-0 space-y-2 pt-3" data-testid="review-actions">
            {railActions}
          </div>
        )}
      </div>
    </div>
  );
}

/** First, previous, where you are, next, last — Game Review's step buttons. */
export function StepControls({ ply, total, onGo, counter }: {
  ply: number;
  total: number;
  onGo: (ply: number) => void;
  /** In place of "ply / total": a button, say. */
  counter?: ReactNode;
}) {
  const { t } = useTranslation();
  const step = 'btn-secondary h-12 flex-1 p-0 disabled:cursor-not-allowed disabled:opacity-50';
  const first = t('review.first', { defaultValue: 'First' });
  const prev = t('review.prev', { defaultValue: 'Previous' });
  const next = t('review.next', { defaultValue: 'Next' });
  const last = t('review.last', { defaultValue: 'Last' });
  return (
    <div className="flex items-center justify-center gap-1.5 sm:gap-2" dir="ltr">
      <button onClick={() => onGo(0)} disabled={ply <= 0} className={step} title={first} aria-label={first}><ChevronsLeft className="h-5 w-5" /></button>
      <button onClick={() => onGo(Math.max(0, ply - 1))} disabled={ply <= 0} className={step} title={prev} aria-label={prev}><ChevronLeft className="h-5 w-5" /></button>
      {counter ?? (
        <div className="flex h-12 min-w-[5rem] items-center justify-center rounded-xl bg-chesscom-100 px-3 text-sm font-mono tabular-nums dark:bg-chesscom-800">
          {ply} / {total}
        </div>
      )}
      <button onClick={() => onGo(Math.min(total, ply + 1))} disabled={ply >= total} className={step} title={next} aria-label={next}><ChevronRight className="h-5 w-5" /></button>
      <button onClick={() => onGo(total)} disabled={ply >= total} className={step} title={last} aria-label={last}><ChevronsRight className="h-5 w-5" /></button>
    </div>
  );
}
