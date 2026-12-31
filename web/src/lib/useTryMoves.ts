// "Try it yourself" with the coach: from a position you play whatever move you
// like, the coach says what it thinks of it and answers with the other side's
// best move, and it is your turn again (POST /api/coach/try).

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import { useTranslation } from 'react-i18next';
import { api } from '../api';
import { normalizeLanguage } from './languages';
import { inferMoveFlagsFromSan, soundForMove } from './sounds';
import type { Story } from './usePlainExplanation';
import type { Classification } from '../types';

export interface TryMove { san: string; from: string; to: string; fen: string }

export interface TryResult {
  move: TryMove;
  classification: Classification;
  /** What the move cost, in centipawns for the side that played it. */
  cp_loss: number;
  /** What the coach says about the move. */
  text: string;
  reply: TryMove | null;
  over: 'checkmate' | 'draw' | null;
  eval_cp: number;
  mate: number | null;
  best_san: string | null;
  story: { played: Story | null; better: Story | null };
}

/** Where to try moves from, and the move that led there. */
export interface TryStart { fen: string; previous: { fen: string; san: string } | null }

/** How long your move and the coach's words are up before it answers. */
const REPLY_AFTER_MS = 1400;

/** The position to try moves from when `ply` is on the board: this one when it
 *  is your turn in it, otherwise the one before your last move, so that at your
 *  own mistake you play that move again. In someone else's game, the position
 *  before the move on the board. */
export function tryStart(positions: { fen: string; san?: string }[], ply: number, userColor: 'white' | 'black' | null): TryStart | null {
  const mine = (i: number) => {
    const turn = positions[i]?.fen.split(' ')[1];
    return !!turn && (!userColor || (turn === 'w') === (userColor === 'white'));
  };
  const order = userColor ? [ply, ply - 1, ply + 1] : [ply - 1, ply];
  const at = order.find((i) => i >= 0 && mine(i) && !new Chess(positions[i]!.fen).isGameOver());
  if (at === undefined) return null;
  const san = positions[at]!.san;
  return { fen: positions[at]!.fen, previous: at > 0 && san ? { fen: positions[at - 1]!.fen, san } : null };
}

function play(fen: string, uci: string): TryMove | null {
  try {
    const board = new Chess(fen);
    const m = board.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci.slice(4) || 'q' });
    return { san: m.san, from: m.from, to: m.to, fen: board.fen() };
  } catch {
    return null;
  }
}

export interface Tryout {
  /** What the board shows. */
  fen: string;
  lastMove?: [string, string];
  turn: 'white' | 'black';
  yourTurn: boolean;
  thinking: boolean;
  failed: boolean;
  /** The move the coach is talking about. */
  last: TryResult | null;
  /** Its answer is on the board already. */
  replied: boolean;
  /** Changes when the board has to put a piece back. */
  resetKey: number;
  move: (uci: string) => void;
  takeBack: (() => void) | null;
}

export function useTryMoves() {
  const { i18n } = useTranslation();
  const language = normalizeLanguage(i18n.language);
  const [start, setStart] = useState<TryStart | null>(null);
  const [steps, setSteps] = useState<TryResult[]>([]);
  const [replied, setReplied] = useState(true);
  const [pending, setPending] = useState<TryMove | null>(null);
  const [failed, setFailed] = useState(false);
  const [resetKey, setResetKey] = useState(0);
  // An answer to a move that was taken back in the meantime is ignored.
  const request = useRef(0);

  const reset = useCallback((to: TryStart | null) => {
    request.current++;
    setStart(to); setSteps([]); setReplied(true); setPending(null); setFailed(false);
  }, []);
  const stop = useCallback(() => reset(null), [reset]);
  useEffect(() => () => { request.current++; }, []);

  const last = steps[steps.length - 1] ?? null;

  // The coach's answer, a moment after its words.
  useEffect(() => {
    if (!last?.reply || replied) return;
    const reply = last.reply;
    const id = window.setTimeout(() => {
      soundForMove(inferMoveFlagsFromSan(reply.san));
      setReplied(true);
    }, REPLY_AFTER_MS);
    return () => window.clearTimeout(id);
  }, [last, replied]);

  const shown = pending ?? (last && (replied && last.reply ? last.reply : last.move));
  const fen = shown?.fen ?? start?.fen ?? null;
  const over = useMemo(() => !fen || new Chess(fen).isGameOver(), [fen]);
  const yourTurn = !pending && replied && !over;

  const tryout: Tryout | null = !start || !fen ? null : {
    fen,
    lastMove: shown ? [shown.from, shown.to] : undefined,
    turn: fen.split(' ')[1] === 'w' ? 'white' : 'black',
    yourTurn, thinking: !!pending, failed, last, replied, resetKey,
    move: (uci) => {
      const move = yourTurn ? play(fen, uci) : null;
      if (!move) { setResetKey((k) => k + 1); return; }
      soundForMove(inferMoveFlagsFromSan(move.san));
      setPending(move); setFailed(false);
      const id = ++request.current;
      const previous = last?.reply ? { fen: last.move.fen, san: last.reply.san } : start.previous;
      api.post<TryResult>('/api/coach/try', { fen, uci, previous, language })
        .then((r) => {
          if (id !== request.current) return;
          setPending(null); setSteps((s) => [...s, r]); setReplied(!r.reply);
        })
        .catch(() => {
          if (id !== request.current) return;
          setPending(null); setFailed(true); setResetKey((k) => k + 1);
        });
    },
    takeBack: !pending && !last ? null : () => {
      request.current++;
      setFailed(false);
      if (pending) setPending(null);
      else { setSteps((s) => s.slice(0, -1)); setReplied(true); }
      setResetKey((k) => k + 1);
    },
  };
  return { tryout, begin: reset, stop };
}
