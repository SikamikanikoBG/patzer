// A board and what goes with it, on one screen: on a computer the board takes
// the height of the window and everything else sits in a column beside it that
// scrolls on its own; on a phone the board is full width with the rest below.

import type { ReactNode } from 'react';
import { cn } from '../lib/utils';
import { useBoardFit } from '../lib/useBoardFit';
import { useAuth } from '../state/auth';

export default function BoardLayout({ board, children, footer, railClass = 'lg:w-[380px]' }: {
  board: ReactNode;
  /** The column beside the board. */
  children: ReactNode;
  /** The buttons you press again and again (hint, next puzzle). They stay in
   *  view in one place while the column scrolls: on a computer at its bottom
   *  edge, on a phone above the tab bar. */
  footer?: ReactNode;
  railClass?: string;
}) {
  const { user } = useAuth();
  const ref = useBoardFit();
  return (
    <div ref={ref} className="flex flex-col gap-4 lg:flex-row" data-testid="board-layout">
      <div className="min-w-0 lg:flex-1">
        <div className={`mx-auto w-full max-w-[var(--board-max)] board-theme-${user?.profile.board_theme ?? 'green'}`}>{board}</div>
      </div>
      {footer ? (
        <aside className={cn('flex flex-col lg:h-[var(--board-max)] lg:shrink-0', railClass)}>
          <div className="space-y-3 lg:min-h-0 lg:flex-1 lg:overflow-y-auto lg:pr-1">{children}</div>
          <div className="sticky bottom-[calc(4.25rem+env(safe-area-inset-bottom))] z-10 mt-3 shrink-0 rounded-xl bg-panel p-1.5 shadow-soft empty:hidden dark:bg-chesscom-900 lg:static lg:block lg:min-h-12 lg:rounded-none lg:bg-transparent lg:p-0 lg:shadow-none dark:lg:bg-transparent" data-testid="board-actions">{footer}</div>
        </aside>
      ) : (
        <aside className={cn('space-y-3 lg:max-h-[var(--board-max)] lg:shrink-0 lg:overflow-y-auto lg:pr-1', railClass)}>{children}</aside>
      )}
    </div>
  );
}
