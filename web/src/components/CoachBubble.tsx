// The coach: Patzer's teacher with a white speech bubble. The same one
// everywhere a coach speaks — Game Review, your own puzzles, the tactics — so
// it looks, talks and reads aloud the same way in all of them.

import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { AnimatePresence, motion } from 'framer-motion';
import { Play, Volume2 } from 'lucide-react';
import CoachCharacter, { type CoachMood } from './CoachCharacter';
import { speak } from '../lib/tts';
import { useCanSpeak } from '../lib/useCanSpeak';
import { normalizeLanguage } from '../lib/languages';
import type { Demo } from '../lib/useDemo';
import type { Story } from '../lib/usePlainExplanation';
import { useAuth } from '../state/auth';

/** The coach's face for a classified move. */
export function moodFor(cls: string): CoachMood {
  if (cls === 'blunder' || cls === 'mistake' || cls === 'miss') return 'worried';
  if (cls === 'brilliant') return 'surprised';
  if (cls === 'great' || cls === 'best' || cls === 'excellent') return 'happy';
  return 'neutral';
}

/** A clause from the coach's facts as a sentence. */
export function sentence(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1) + (/[.!?…]$/.test(text) ? '' : '.');
}

/** What the coach says while a scenario plays on the board: the move just
 *  made, then how it ends. */
export function demoText({ story, step }: Demo): string {
  if (step >= story.moves.length) return sentence(story.result);
  const shown = story.moves[step - 1];
  return shown ? sentence(`${shown.who}: ${shown.text}`) : '…';
}

interface Props {
  /** What the coach says; also what it reads aloud. */
  text: string;
  mood?: CoachMood;
  /** Arm raised, pointing at the board. */
  pointing?: boolean;
  /** The board is moving or the engine is thinking: no talking yet. */
  busy?: boolean;
  /** Before the text, on its line. */
  icon?: ReactNode;
  header?: ReactNode;
  /** Top right corner of the bubble, next to the header. */
  aside?: ReactNode;
  /** Changes when the coach moves on to something else: the bubble re-enters. */
  bubbleKey?: string;
  /** On a phone: smaller, and long text scrolls inside the bubble. */
  strip?: boolean;
  /** The teacher's width, in pixels. */
  size?: number;
  /** Keep the bubble's height while short texts follow each other. */
  steady?: boolean;
  className?: string;
  /** Buttons under the text. */
  children?: ReactNode;
}

export default function CoachBubble({
  text, mood = 'neutral', pointing, busy, icon, header, aside, bubbleKey = 'coach', strip, size = strip ? 58 : 84, steady, className, children,
}: Props) {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();

  // The coach talks for as long as it would take to say the new words (a
  // little under a reading pace), then rests.
  const [talking, setTalking] = useState(false);
  const talkFor = (words: string) => {
    setTalking(true);
    return window.setTimeout(() => setTalking(false), Math.min(6000, 600 + words.length * 38));
  };
  useEffect(() => {
    if (busy) { setTalking(false); return; }
    const id = talkFor(text);
    return () => window.clearTimeout(id);
  }, [text, busy]); // eslint-disable-line react-hooks/exhaustive-deps

  const canRead = useCanSpeak(normalizeLanguage(i18n.language));
  const onSpeak = () => {
    talkFor(text);
    speak(text, {
      lang: normalizeLanguage(i18n.language),
      voice: user?.profile.tts_voice, rate: user?.profile.tts_rate, pitch: user?.profile.tts_pitch,
    });
  };

  return (
    <div className={`${strip ? 'flex min-h-0 items-end gap-2 px-2 pt-2' : 'flex items-end gap-2 p-3 pl-1'} ${className ?? ''}`}>
      <CoachCharacter
        size={size}
        mood={mood}
        talking={talking && !busy}
        pointing={pointing}
        busy={busy}
        className="-mb-1"
      />
      <AnimatePresence mode="wait" initial={false}>
        <motion.div
          key={bubbleKey}
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2 }}
          // The bubble is white in both themes, like chess.com's coach; its
          // tail points at the teacher.
          className={`relative min-w-0 flex-1 rounded-lg bg-white text-[#312e2b] shadow-soft ring-1 ring-black/5 before:absolute before:-left-[6px] before:bottom-6 before:h-3 before:w-3 before:rotate-45 before:bg-white ${strip ? 'mb-2 p-2.5' : 'mb-3 p-3'}`}
        >
          {header && (
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1">{header}</div>
              {aside}
            </div>
          )}
          <div className="flex items-start gap-2">
            <p
              className={`min-w-0 flex-1 ${steady ? 'min-h-[3.75rem]' : ''} ${strip
                // On a phone the bubble gets the height the board leaves
                // spare; longer text scrolls inside it.
                ? 'max-h-[clamp(3.5rem,calc(100dvh-100vw-17rem),10rem)] overflow-y-auto overscroll-contain text-sm leading-snug [scrollbar-width:thin]'
                : 'text-[15px] leading-relaxed'}`}
              data-testid="teacher-text"
              aria-live="polite"
            >
              {icon}
              {text}
            </p>
            {!busy && (
              <button
                type="button"
                onClick={onSpeak}
                disabled={!canRead}
                className="-mr-1 -mt-1 shrink-0 rounded-md p-1.5 text-[#8b8987] enabled:hover:bg-black/5 enabled:hover:text-[#312e2b] disabled:opacity-40"
                title={t(canRead ? 'learn.readAloud' : 'settings.ttsNoVoices')}
                aria-label={t('learn.readAloud')}
              >
                <Volume2 className="h-4 w-4" />
              </button>
            )}
          </div>
          {children}
        </motion.div>
      </AnimatePresence>
    </div>
  );
}

/** A button inside the bubble. `primary` is the green one. */
export function BubbleButton({ primary, quiet, icon, children, ...rest }: {
  primary?: boolean; quiet?: boolean; icon?: ReactNode; children: ReactNode; onClick: () => void; disabled?: boolean;
}) {
  const look = primary ? 'bg-green-600 text-white hover:bg-green-700'
    : quiet ? 'text-[#312e2b] ring-1 ring-black/15 hover:bg-black/5'
      : 'bg-[#e8e6e3] text-[#312e2b] hover:bg-[#dcdad6]';
  return (
    <button type="button" {...rest} className={`inline-flex min-h-[36px] items-center gap-1 rounded-lg px-2.5 text-xs font-bold disabled:opacity-50 ${look}`}>
      {icon}{children}
    </button>
  );
}

/** "What happens next" and "The better move": each plays its line on the board. */
export function DemoButtons({ played, better, demo, onDemo, backLabel, children }: {
  played?: Story | null;
  better?: Story | null;
  demo: Demo | null;
  onDemo: (demo: { kind: Demo['kind']; story: Story } | null) => void;
  /** The button that ends the scenario; "Back to the game" by default. */
  backLabel?: string;
  /** More buttons in the same row. */
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const button = (kind: Demo['kind'], story: Story | null | undefined) => !!story?.moves.length && (
    <BubbleButton primary={kind === 'better'} onClick={() => onDemo({ kind, story })} icon={<Play className="h-3 w-3 fill-current" />}>
      {t(kind === 'played' ? 'review.teacher.demo.played' : 'review.teacher.demo.better')}
    </BubbleButton>
  );
  const buttons = [button('played', played), button('better', better)];
  if (!buttons.some(Boolean) && !demo && !children) return null;
  return (
    <div className="mt-2 flex flex-wrap gap-1.5" data-testid="teacher-demos">
      {buttons[0]}
      {buttons[1]}
      {demo && <BubbleButton quiet onClick={() => onDemo(null)}>{backLabel ?? t('review.teacher.demo.back')}</BubbleButton>}
      {children}
    </div>
  );
}
