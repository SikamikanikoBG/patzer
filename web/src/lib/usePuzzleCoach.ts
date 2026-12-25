// The Game Review coach for puzzles: why the move you just tried doesn't work
// (played out on the board, without giving the answer away), and, once the
// puzzle is over, what the solution does.

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../api';
import { normalizeLanguage } from './languages';
import { useDemo } from './useDemo';
import type { TryResult } from './useTryMoves';
import { usePlainExplanation, type ExplainedMove, type MoveContext, type Story } from './usePlainExplanation';

export interface WrongTry { fen: string; uci: string; previous: { fen: string; san: string } | null }

/** The move the coach explains when the puzzle is over, and what's around it. */
export interface PuzzleSolution { move: ExplainedMove; context: MoveContext }

export function usePuzzleCoach(solution: PuzzleSolution, finished: boolean) {
  const { t, i18n } = useTranslation();
  const language = normalizeLanguage(i18n.language);
  const { demo, show, board } = useDemo();
  const [wrong, setWrong] = useState<WrongTry | null>(null);

  const { data: tried, isFetching } = useQuery({
    queryKey: ['coach-try', wrong?.fen, wrong?.uci, language],
    enabled: !!wrong && !finished,
    staleTime: Infinity,
    retry: false,
    queryFn: () => api.post<TryResult>('/api/coach/try', { ...wrong, language }),
  });
  const plain = usePlainExplanation(solution.move, true, finished, solution.context);

  const bad = tried && ['inaccuracy', 'mistake', 'blunder', 'miss'].includes(tried.classification);
  let text: string | null = null;
  let played: Story | null = null;
  let better: Story | null = null;
  if (finished) {
    text = plain.text;
    played = plain.story?.played ?? null;
    better = plain.story?.better ?? null;
  } else if (wrong && tried?.text) {
    // A sound move that isn't the solution: praise would only confuse. And
    // never the better move's line — that is the answer.
    text = bad ? tried.text : t('train.coach.notEnough');
    played = bad ? tried.story.played : null;
  }

  return {
    /** What the coach has to say; null while it has nothing (yet). */
    text, played, better, demo, board, show,
    thinking: !finished && !!wrong && isFetching,
    /** A wrong move: the coach looks at it. */
    onWrong: (w: WrongTry) => { show(null); setWrong(w); },
    /** The puzzle goes on. */
    clear: () => { show(null); setWrong(null); },
  };
}
