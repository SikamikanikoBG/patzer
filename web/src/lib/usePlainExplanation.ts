// The coach's plain-words explanation of one move, from the server's
// deterministic facts (POST /api/coach/plain): what the move did or allowed,
// the best answer to it, the better move and what it does, and the rule of
// thumb. No model involved and no numbers, so it is there even when the AI
// coach isn't configured or is down, and a beginner can follow it.

import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../api';
import { normalizeLanguage } from './languages';
import type { AnalyzedMove } from '../types';

/** One way the game can go on, played out by the server (coach/story.ts). */
export interface Story {
  /** Position the line starts from. */
  fen: string;
  moves: { san: string; from: string; to: string; fen: string; who: string; text: string }[];
  /** How it ends, in words. */
  result: string;
}

/** What surrounds the move, so the coach can follow the line and tell a trade
 *  from a gain. */
export interface MoveContext {
  previous?: Pick<AnalyzedMove, 'fen_before' | 'san'> | null;
  next?: Pick<AnalyzedMove, 'best_pv'> | null;
  playerColor?: 'white' | 'black' | null;
}

/** What the coach needs to know about a move to explain it. */
export type ExplainedMove = Pick<AnalyzedMove, 'fen_before' | 'san' | 'best_move_san' | 'classification' | 'best_pv'>;

export function usePlainExplanation(move: ExplainedMove | null | undefined, ownMove: boolean, enabled = true, context: MoveContext = {}) {
  const { i18n } = useTranslation();
  const language = normalizeLanguage(i18n.language);
  const q = useQuery({
    queryKey: ['coach-plain', move?.fen_before, move?.san, ownMove, language, context.playerColor ?? null],
    enabled: enabled && !!move?.fen_before,
    staleTime: Infinity,
    retry: false,
    queryFn: () => api.post<{ text?: string; story?: { played: Story | null; better: Story | null } }>('/api/coach/plain', {
      fen: move!.fen_before,
      played_san: move!.san,
      best_san: move!.best_move_san ?? null,
      classification: move!.classification,
      own_move: ownMove,
      player_color: context.playerColor ?? null,
      best_pv: (move!.best_pv ?? []).slice(0, 20),
      reply_pv: (context.next?.best_pv ?? []).slice(0, 20),
      previous: context.previous ? { fen: context.previous.fen_before, san: context.previous.san } : null,
      language,
    }),
  });
  const text = typeof q.data?.text === 'string' && q.data.text.trim() ? q.data.text.trim() : null;
  return { text, story: q.data?.story ?? null, loading: q.isLoading && q.fetchStatus !== 'idle' };
}
