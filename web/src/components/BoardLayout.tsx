// A board and what goes with it, on one screen: on a computer the board takes
// the height of the window and everything else sits in a column beside it that
// scrolls on its own; on a phone the board is full width with the rest below.

import type { ReactNode } from 'react';
import { cn } from '../lib/utils';
import { useBoardFit } from '../lib/useBoardFit';
import { useAuth } from '../state/auth';

export default function BoardLayout({ board, children, railClass = 'lg:w-[380px]' }: {
  board: ReactNode;
  /** The column beside the board. */
  children: ReactNode;
  railClass?: string;
}) {
  const { user } = useAuth();
  const ref = useBoardFit();
  return (
    <div ref={ref} className="flex flex-col gap-4 lg:flex-row" data-testid="board-layout">
      <div className="min-w-0 lg:flex-1">
        <div className={`mx-auto w-full max-w-[var(--board-max)] board-theme-${user?.profile.board_theme ?? 'green'}`}>{board}</div>
      </div>
      <aside className={cn('space-y-3 lg:max-h-[var(--board-max)] lg:shrink-0 lg:overflow-y-auto lg:pr-1', railClass)}>{children}</aside>
    </div>
  );
}
