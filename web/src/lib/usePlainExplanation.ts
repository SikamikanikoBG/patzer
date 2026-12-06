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

export function usePlainExplanation(move: AnalyzedMove | null | undefined, ownMove: boolean, enabled = true) {
  const { i18n } = useTranslation();
  const language = normalizeLanguage(i18n.language);
  const q = useQuery({
    queryKey: ['coach-plain', move?.fen_before, move?.san, ownMove, language],
    enabled: enabled && !!move?.fen_before,
    staleTime: Infinity,
    retry: false,
    queryFn: () => api.post<{ text?: string }>('/api/coach/plain', {
      fen: move!.fen_before,
      played_san: move!.san,
      best_san: move!.best_move_san ?? null,
      classification: move!.classification,
      own_move: ownMove,
      language,
    }),
  });
  const text = typeof q.data?.text === 'string' && q.data.text.trim() ? q.data.text.trim() : null;
  return { text, loading: q.isLoading && q.fetchStatus !== 'idle' };
}
