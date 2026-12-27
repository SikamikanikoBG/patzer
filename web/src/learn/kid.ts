// Kids mode of the Learn section: on when the profile's level is "kid"
// (Settings, or picked by the admin). Same lessons, positions and stars as for
// everyone — other words, other screens, and help that comes by itself.

import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import i18n from '../i18n';
import { useAuth } from '../state/auth';
import { normalizeLanguage } from '../lib/languages';
import { cancel, onVoicesReady, speak, voicesForLang } from '../lib/tts';

export function useIsKid(): boolean {
  return useAuth((s) => s.user?.profile.audience === 'kid');
}

/** A course is a "world" on the kids' map; its emoji is also the sticker you
 *  get for finishing all of its lessons. */
export const WORLDS: Record<string, { emoji: string; color: string }> = {
  pieces: { emoji: '🌻', color: '#6fa53d' },
  rules: { emoji: '🎡', color: '#2f8fc4' },
  'basic-mates': { emoji: '🏰', color: '#c98a00' },
  'tactics-1': { emoji: '🌲', color: '#2f8f68' },
  'openings-1': { emoji: '🚀', color: '#a64a80' },
  'tactics-2': { emoji: '🐉', color: '#c2563a' },
  'mates-2': { emoji: '🌋', color: '#b8483f' },
  'pawn-endings': { emoji: '🏝️', color: '#2a8f93' },
  'tactics-3': { emoji: '🦉', color: '#6f5bb5' },
  'mates-3': { emoji: '💎', color: '#3b7bbf' },
  'rook-endings': { emoji: '⛰️', color: '#6b7a86' },
  'endgames-2': { emoji: '🌙', color: '#4b5aa3' },
};
const PLAIN_WORLD = { emoji: '⭐', color: '#6fa53d' };
export const worldOf = (courseId: string) => WORLDS[courseId] ?? PLAIN_WORLD;

/** The levels a kid sees first; the rest is behind "More worlds". */
export const KID_LEVELS: readonly string[] = ['basics', 'beginner'];

/** Title of a course, in kid mode the name of its world when it has one. */
export function courseTitleKey(courseId: string, kid: boolean): string {
  const own = `courses.${courseId}.title_kid`;
  return kid && i18n.exists(own, { ns: 'learn' }) ? own : `courses.${courseId}.title`;
}

/** Wrong tries after which help shows up by itself: first the piece, then the move. */
export const HELP_AFTER = 2;
export const SHOW_AFTER = 4;

/** Reading aloud: `on` reads every new text by itself. Starts as the profile's
 *  own text-to-speech setting and is remembered on this device. */
export function useReader() {
  const { user } = useAuth();
  const { i18n: i18next } = useTranslation();
  const ui = normalizeLanguage(i18next.language);
  // A lesson without its own translation reads English.
  const lang = i18n.hasResourceBundle(ui, 'learn') ? ui : 'en';
  const key = `patzer.learn.read.${user?.id ?? 0}`;
  const [on, setOn] = useState(() => {
    const saved = localStorage.getItem(key);
    return saved === null ? !!user?.profile.tts_enabled : saved === '1';
  });
  // Without a voice for the language the button would do nothing.
  const [available, setAvailable] = useState(() => voicesForLang(lang).length > 0);
  useEffect(() => {
    const look = () => setAvailable(voicesForLang(lang).length > 0);
    look();
    return onVoicesReady(look);
  }, [lang]);

  const profile = user?.profile;
  const read = useCallback((text: string) => {
    speak(text.replace(/\*\*/g, ''), { lang, voice: profile?.tts_voice, rate: profile?.tts_rate, pitch: profile?.tts_pitch });
  }, [lang, profile]);

  function toggle(current: string) {
    const next = !on;
    setOn(next);
    localStorage.setItem(key, next ? '1' : '0');
    if (next) read(current);
    else cancel();
  }
  return { on: on && available, available, read, toggle };
}
