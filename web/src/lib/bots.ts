// The bots with a name (Play → Bots). Ids, names, ratings and styles mirror
// server/src/chess/bots.ts; server/test/bots.test.ts fails when they differ.

import type { Difficulty } from '../types';

export type BotStyle = 'steady' | 'attacker' | 'grabber' | 'solid' | 'queen' | 'knights' | 'bishops' | 'pawns';
export type BotGroup = 'beginner' | 'easy' | 'medium' | 'hard' | 'master';

export interface BotPlayer {
  id: string;
  /** A name, not translated. */
  name: string;
  rating: number;
  style: BotStyle;
  group: BotGroup;
  face: string;
  /** The tile behind the face. */
  color: string;
}

export const BOTS: readonly BotPlayer[] = [
  { id: 'bot-pip', name: 'Pip', rating: 250, style: 'pawns', group: 'beginner', face: '🐣', color: '#f6d365' },
  { id: 'bot-daisy', name: 'Daisy', rating: 400, style: 'steady', group: 'beginner', face: '🐮', color: '#a8d5a2' },
  { id: 'bot-biscuit', name: 'Biscuit', rating: 550, style: 'grabber', group: 'beginner', face: '🐶', color: '#f0b27a' },
  { id: 'bot-mimi', name: 'Mimi', rating: 700, style: 'queen', group: 'easy', face: '🐱', color: '#f5b7c5' },
  { id: 'bot-bruno', name: 'Bruno', rating: 850, style: 'grabber', group: 'easy', face: '🐻', color: '#c9a27a' },
  { id: 'bot-otto', name: 'Otto', rating: 1000, style: 'knights', group: 'easy', face: '🐙', color: '#d7a3e0' },
  { id: 'bot-kiki', name: 'Kiki', rating: 1150, style: 'attacker', group: 'medium', face: '🦊', color: '#f5a26b' },
  { id: 'bot-rocky', name: 'Rocky', rating: 1300, style: 'solid', group: 'medium', face: '🗿', color: '#a9b4bd' },
  { id: 'bot-trot', name: 'Sir Trot', rating: 1450, style: 'knights', group: 'medium', face: '🐴', color: '#9cc3e6' },
  { id: 'bot-bertha', name: 'Bertha', rating: 1600, style: 'bishops', group: 'hard', face: '🧙', color: '#8e9be0' },
  { id: 'bot-blaze', name: 'Blaze', rating: 1750, style: 'attacker', group: 'hard', face: '🐲', color: '#7fbf7a' },
  { id: 'bot-olive', name: 'Olive', rating: 1900, style: 'steady', group: 'hard', face: '🦉', color: '#c7b98a' },
  { id: 'bot-raven', name: 'Raven', rating: 2050, style: 'queen', group: 'master', face: '🐦‍⬛', color: '#7d8597' },
  { id: 'bot-kasimir', name: 'Kasimir', rating: 2200, style: 'attacker', group: 'master', face: '🐺', color: '#8fa3b8' },
  { id: 'bot-athena', name: 'Athena', rating: 2350, style: 'solid', group: 'master', face: '🦁', color: '#e8c15a' },
];

/** What `/api/bots/records` answers for one bot (server chess/botRecords.ts). */
export interface BotRecord {
  wins: number;
  draws: number;
  losses: number;
  /** Best win: 3 = clean, 2 = with hints, 1 = from a position, 0 = unbeaten. */
  crowns: number;
}

export const BOT_GROUPS: readonly BotGroup[] = ['beginner', 'easy', 'medium', 'hard', 'master'];
export const ENGINE_LEVELS: readonly Difficulty[] = ['kid', 'beginner', 'easy', 'medium', 'hard', 'master', 'stockfish'];

export function findBot(id: string | null | undefined): BotPlayer | null {
  return BOTS.find((b) => b.id === id) ?? null;
}

const DEFAULT_BOT = 'bot-kiki';
const LAST = 'patzer.last_bot';

/** The opponent of your last game, so "Play" is one click the next time. */
export function lastOpponent(): string {
  try {
    const id = localStorage.getItem(LAST);
    if (id && (findBot(id) || (ENGINE_LEVELS as readonly string[]).includes(id))) return id;
  } catch { /* blocked storage: start from the default */ }
  return DEFAULT_BOT;
}

export function rememberOpponent(id: string): void {
  try { localStorage.setItem(LAST, id); } catch { /* only a convenience */ }
}
