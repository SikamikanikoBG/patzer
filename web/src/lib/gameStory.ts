// The teacher on Game Review: what it says about the whole game in one
// sentence, and where the key moments are. Pure functions, so the words and
// the stepping can be tested without a board.

import { stripReasoning } from './markdown';
import type { Classification } from '../types';

export interface StoryMoment {
  ply: number;
  side: 'white' | 'black';
  san: string;
  classification: Classification;
  win_pct_delta: number;
}

/** Classifications that can turn a game. */
const TURNING: ReadonlySet<Classification> = new Set(['blunder', 'mistake', 'miss']);

/** The key moment that swung the win chance most, if one of them was a real error. */
export function turningPoint<M extends StoryMoment>(moments: M[]): M | null {
  let best: M | null = null;
  for (const m of moments) {
    if (!TURNING.has(m.classification)) continue;
    if (!best || Math.abs(m.win_pct_delta) > Math.abs(best.win_pct_delta)) best = m;
  }
  return best;
}

/** "23.Qxe5" / "23…Qxe5" — move number and the move. */
export function moveLabel(m: { ply: number; san: string }): string {
  return `${Math.ceil(m.ply / 2)}${m.ply % 2 === 1 ? '.' : '…'}${m.san}`;
}

/** The first sentence of the AI report's summary, as plain text. */
export function firstSentence(markdown: string): string | null {
  const plain = stripReasoning(markdown)
    .replace(/^#+\s.*$/gm, ' ')
    .replace(/[*_`>#]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!plain) return null;
  // A full stop after a move number ("23. Qxe5") is not the end of a sentence.
  const m = plain.match(/^.*?[^\d\s][.!?](?=\s+\S|$)/);
  return (m ? m[0] : plain).trim();
}

/** Who won. Games are stored from the player's side ("win"), a PGN says "1-0";
 *  null means the game has no result yet. */
export function winnerOf(result: string, userColor: 'white' | 'black' | null): 'white' | 'black' | 'draw' | null {
  if (result === '1-0') return 'white';
  if (result === '0-1') return 'black';
  if (result === '1/2-1/2' || result === 'draw') return 'draw';
  if (userColor && result === 'win') return userColor;
  if (userColor && result === 'loss') return userColor === 'white' ? 'black' : 'white';
  return null;
}

type T = (key: string, opts?: Record<string, unknown>) => string;

export interface HeadlineInput {
  result: string;
  userColor: 'white' | 'black' | null;
  white: string;
  black: string;
  accuracyWhite: number;
  accuracyBlack: number;
  moments: StoryMoment[];
  /** The AI report's summary, when it has been written. */
  aiSummary?: string | null;
}

/** One sentence about the whole game: the AI report's own first sentence when
 *  there is one, otherwise built from the result, accuracy and turning point. */
export function gameHeadline(input: HeadlineInput, t: T): string {
  if (input.aiSummary) {
    const s = firstSentence(input.aiSummary);
    if (s) return s;
  }
  const { result, userColor } = input;
  const winner = winnerOf(result, userColor);
  const pct = (n: number) => Math.round(n);
  let outcome: string;
  if (userColor) {
    const acc = pct(userColor === 'white' ? input.accuracyWhite : input.accuracyBlack);
    const opp = pct(userColor === 'white' ? input.accuracyBlack : input.accuracyWhite);
    const kind = winner === null ? 'unfinished' : winner === 'draw' ? 'draw' : winner === userColor ? 'won' : 'lost';
    outcome = t(`review.teacher.outcome.${kind}`, { acc, opp });
  } else {
    const kind = winner === null ? 'unfinishedNeutral' : winner === 'draw' ? 'drawNeutral' : winner === 'white' ? 'whiteWon' : 'blackWon';
    outcome = t(`review.teacher.outcome.${kind}`, {
      white: input.white,
      black: input.black,
      acc: pct(winner === 'black' ? input.accuracyBlack : input.accuracyWhite),
    });
  }
  const tp = turningPoint(input.moments);
  if (!tp) return t('review.teacher.alone', { outcome });
  const by = userColor ? (tp.side === userColor ? 'byYou' : 'byOpponent') : (tp.side === 'white' ? 'byWhite' : 'byBlack');
  // Everyday words: the move number is enough to find it, and "21…Nd8 (Miss)"
  // says nothing to someone who doesn't read notation.
  const turn = t(`review.teacher.${tp.classification === 'miss' ? 'missed' : 'turn'}.${by}`, { n: Math.ceil(tp.ply / 2) });
  return t('review.teacher.join', { outcome, turn });
}

/** The next key moment after `ply` (dir 1) or before it (dir −1), if any. */
export function adjacentMoment(plies: number[], ply: number, dir: 1 | -1): number | null {
  const sorted = [...plies].sort((a, b) => a - b);
  if (dir === 1) return sorted.find((p) => p > ply) ?? null;
  for (let i = sorted.length - 1; i >= 0; i--) if (sorted[i]! < ply) return sorted[i]!;
  return null;
}

/** Delay between moves when the board fast-forwards (or rewinds) `distance`
 *  plies: quick enough that a long jump takes about a second and a half, slow
 *  enough that each move can still be followed. */
export function fastForwardDelay(distance: number): number {
  const d = Math.max(1, Math.abs(distance));
  return Math.round(Math.max(70, Math.min(220, 1500 / d)));
}
