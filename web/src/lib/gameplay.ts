// Settings → Gameplay: how games, reviews and puzzles behave. The profile keeps
// only what the player changed (server/src/routes/settings.ts), so a default
// can change here for everyone who never touched the switch.

import { useMemo } from 'react';
import { useAuth, type Profile } from '../state/auth';

export const GAMEPLAY_DEFAULTS = {
  auto_queen: false,
  confirm_resign: true,
  confirm_move: false,
  legal_moves: true,
  premoves: true,
  focus_mode: true,
  white_bottom: false,
  low_time_warning: true,
  eval_bar: true,
  move_icons: true,
  move_times: true,
  puzzle_rating: true,
  puzzle_timer: false,
};
export type Gameplay = typeof GAMEPLAY_DEFAULTS;
export type GameplayKey = keyof Gameplay;

export function readGameplay(json: string | null | undefined): Gameplay {
  const out = { ...GAMEPLAY_DEFAULTS };
  let saved: unknown;
  try { saved = JSON.parse(json || '{}'); } catch { return out; }
  if (!saved || typeof saved !== 'object') return out;
  for (const key of Object.keys(out) as GameplayKey[]) {
    const value = (saved as Record<string, unknown>)[key];
    if (typeof value === 'boolean') out[key] = value;
  }
  return out;
}

export function useGameplay(): Gameplay {
  const json = useAuth((s) => (s.user?.profile as Profile | undefined)?.gameplay_json);
  return useMemo(() => readGameplay(json), [json]);
}
