// The bots you can play by name (Play → Bots). They choose their moves the way
// a scouted player's clone does (scout/model.ts): Stockfish's candidates at full
// strength, picked with the slips of a player of that rating and tilted to the
// kind of move they like. web/src/lib/bots.ts has the same ids, names, ratings
// and styles, plus the faces; server/test/bots.test.ts keeps the two in step.

import { BASELINE, type StyleRates } from '../scout/model.js';

export type BotStyle = 'steady' | 'attacker' | 'grabber' | 'solid' | 'queen' | 'knights' | 'bishops' | 'pawns';

export interface BotPlayer {
  id: string;
  name: string;
  rating: number;
  style: BotStyle;
}

export const BOTS: readonly BotPlayer[] = [
  { id: 'bot-pip', name: 'Pip', rating: 250, style: 'pawns' },
  { id: 'bot-daisy', name: 'Daisy', rating: 400, style: 'steady' },
  { id: 'bot-biscuit', name: 'Biscuit', rating: 550, style: 'grabber' },
  { id: 'bot-mimi', name: 'Mimi', rating: 700, style: 'queen' },
  { id: 'bot-bruno', name: 'Bruno', rating: 850, style: 'grabber' },
  { id: 'bot-otto', name: 'Otto', rating: 1000, style: 'knights' },
  { id: 'bot-kiki', name: 'Kiki', rating: 1150, style: 'attacker' },
  { id: 'bot-rocky', name: 'Rocky', rating: 1300, style: 'solid' },
  { id: 'bot-trot', name: 'Sir Trot', rating: 1450, style: 'knights' },
  { id: 'bot-bertha', name: 'Bertha', rating: 1600, style: 'bishops' },
  { id: 'bot-blaze', name: 'Blaze', rating: 1750, style: 'attacker' },
  { id: 'bot-olive', name: 'Olive', rating: 1900, style: 'steady' },
  { id: 'bot-raven', name: 'Raven', rating: 2050, style: 'queen' },
  { id: 'bot-kasimir', name: 'Kasimir', rating: 2200, style: 'attacker' },
  { id: 'bot-athena', name: 'Athena', rating: 2350, style: 'solid' },
];

export function findBot(id: unknown): BotPlayer | null {
  return BOTS.find((b) => b.id === id) ?? null;
}

const TILT: Record<BotStyle, Partial<Omit<StyleRates, 'piece'>> & { piece?: Partial<StyleRates['piece']> }> = {
  steady: {},
  attacker: { capture: 0.3, check: 0.14, castleQueenside: 0.2, piece: { q: 0.2, k: 0.08 } },
  grabber: { capture: 0.4 },
  solid: { capture: 0.14, check: 0.04, castleKingside: 0.95, piece: { p: 0.33 } },
  queen: { check: 0.1, earlyQueen: 0.9, piece: { q: 0.32 } },
  knights: { piece: { n: 0.3 } },
  bishops: { piece: { b: 0.28 } },
  pawns: { piece: { p: 0.45 } },
};

export function botRates(style: BotStyle): StyleRates {
  const { piece, ...rest } = TILT[style];
  return { ...BASELINE, ...rest, piece: { ...BASELINE.piece, ...piece } };
}
