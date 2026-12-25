// A scenario from the coach, played on the board move by move: what a move
// leads to, or what the better one would have led to.

import { useCallback, useEffect, useState } from 'react';
import { inferMoveFlagsFromSan, soundForMove } from './sounds';
import type { Story } from './usePlainExplanation';

/** A scenario on the board: `step` moves of it are shown. */
export interface Demo { kind: 'played' | 'better'; story: Story; step: number }

export function useDemo() {
  const [demo, setDemo] = useState<Demo | null>(null);
  useEffect(() => {
    if (!demo || demo.step >= demo.story.moves.length) return;
    const id = window.setTimeout(() => {
      soundForMove(inferMoveFlagsFromSan(demo.story.moves[demo.step]!.san));
      setDemo({ ...demo, step: demo.step + 1 });
    }, demo.step === 0 ? 700 : 1500);
    return () => window.clearTimeout(id);
  }, [demo]);
  /** Start a scenario from its first position, or end it (null). */
  const show = useCallback((d: { kind: Demo['kind']; story: Story } | null) => setDemo(d && { ...d, step: 0 }), []);
  const move = demo?.story.moves[demo.step - 1];
  /** The board while a scenario is on it. */
  const board = demo && {
    fen: move?.fen ?? demo.story.fen,
    lastMove: move ? [move.from, move.to] as [string, string] : undefined,
  };
  return { demo, show, board };
}
