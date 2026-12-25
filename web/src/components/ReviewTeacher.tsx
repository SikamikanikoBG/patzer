// The teacher on Game Review: an avatar with a speech bubble at the top of the
// right rail. Away from a key moment it sums the game up in one sentence; on a
// key moment it explains what happened there. Its buttons step from one key
// moment to the next, and the board fast-forwards (or rewinds) the moves in
// between so you see how the game got there.

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AnimatePresence, motion } from 'framer-motion';
import { ChevronLeft, ChevronRight, Play, Volume2, FastForward, Rewind, Star } from 'lucide-react';
import CoachCharacter, { type CoachMood } from './CoachCharacter';
import CoachPanel from './CoachPanel';
import { CLASS_STYLE, MoveGlyph } from '../lib/classification';
import { moveLabel } from '../lib/gameStory';
import { speak } from '../lib/tts';
import { normalizeLanguage } from '../lib/languages';
import { usePlainExplanation, type MoveContext, type Story } from '../lib/usePlainExplanation';
import { useAuth } from '../state/auth';
import type { AnalyzedMove } from '../types';

export interface TeacherMoment {
  move: AnalyzedMove;
  /** The AI report's words about this moment, when the report exists. */
  prose?: string;
  title?: string;
  mine?: boolean;
  context?: MoveContext;
}

/** A scenario being played on the board: `step` moves of it are shown. */
export interface Demo { kind: 'played' | 'better'; story: Story; step: number }

interface Props {
  headline: string;
  /** The key moment on the board, or null when the board is anywhere else. */
  moment: TeacherMoment | null;
  /** 0-based index of `moment` among the key moments. */
  momentIndex: number;
  momentCount: number;
  /** The scenario on the board, if one is being shown. */
  demo?: Demo | null;
  /** Show a scenario on the board, or go back to the game (null). */
  onDemo?: (demo: { kind: Demo['kind']; story: Story } | null) => void;
  /** Where the board is heading while it fast-forwards or rewinds. */
  travelling: { to: AnalyzedMove | null; dir: 1 | -1 } | null;
  hasPrev: boolean;
  hasNext: boolean;
  /** True before the first key moment: "Start review" instead of "Next". */
  atStart: boolean;
  onPrev: () => void;
  onNext: () => void;
  coachConfigured: boolean;
  coachRequest: (() => { url: string; body: Record<string, unknown> }) | null;
  /** How the coach looks while it sums the game up (won: happy …). */
  summaryMood?: CoachMood;
  /** 'card' on a desktop; 'strip' on a phone: no header or footer (the page's
   *  bottom bar has the buttons), and long text scrolls inside the bubble. */
  variant?: 'card' | 'strip';
}

/** The coach's face for a classified move. */
export function moodFor(cls: string): CoachMood {
  if (cls === 'blunder' || cls === 'mistake' || cls === 'miss') return 'worried';
  if (cls === 'brilliant') return 'surprised';
  if (cls === 'great' || cls === 'best' || cls === 'excellent') return 'happy';
  return 'neutral';
}

export default function ReviewTeacher(p: Props) {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();

  // Without the AI report the coach still explains the moment in plain words,
  // from the server's facts (what the move allowed, the better move, the habit).
  const plain = usePlainExplanation(p.moment?.move, !!p.moment?.mine, !!p.moment, p.moment?.context);
  const demo = p.moment && !p.travelling ? p.demo ?? null : null;

  let header: React.ReactNode = null;
  let body: string;
  let extra: React.ReactNode = null;

  if (p.travelling) {
    const to = p.travelling.to;
    body = to
      ? t(p.travelling.dir === 1 ? 'review.teacher.forwardTo' : 'review.teacher.backTo', { move: moveLabel(to) })
      : t('review.teacher.backToStart');
  } else if (demo) {
    // The scenario in progress: the move on the board, then how it ends.
    const shown = demo.story.moves[demo.step - 1];
    const done = demo.step >= demo.story.moves.length;
    header = (
      <div className="mb-1 text-[11px] font-bold uppercase tracking-wide text-[#8b8987]">
        {t(demo.kind === 'played' ? 'review.teacher.demo.played' : 'review.teacher.demo.better')}
      </div>
    );
    body = done ? sentence(demo.story.result) : shown ? sentence(`${shown.who}: ${shown.text}`) : '…';
  } else if (p.moment) {
    const m = p.moment.move;
    const s = CLASS_STYLE[m.classification];
    const side = m.ply % 2 === 1 ? 'white' : 'black';
    const who = p.moment.mine == null
      ? t(side === 'white' ? 'review.why.whiteMove' : 'review.why.blackMove')
      : t(p.moment.mine ? 'review.why.yourMove' : 'review.why.opponentMove');
    header = (
      <div className="mb-1.5 text-[#312e2b]">
        <div className="flex items-center gap-2">
          <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-white ${s.bgClass}`}>
            <svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><MoveGlyph kind={s.glyph} /></svg>
          </span>
          <span className="min-w-0 text-base font-extrabold leading-tight">
            <span className="font-mono">{moveLabel(m)}</span>{' '}
            <span className={s.textClass}>{t(`classification.${s.labelKey}`)}</span>
          </span>
        </div>
        <div className="mt-0.5 pl-8 text-[10px] font-bold uppercase tracking-wide text-[#8b8987]">{who}</div>
      </div>
    );
    const why = t(`review.why.${m.classification}`);
    // The played-out line is concrete; the stock verdict line isn't, so it only
    // stands in when the coach has nothing better.
    const better = plain.text ? plain.text
      : m.best_move_san && m.best_move_san !== m.san ? ' ' + t('review.teacher.better', { best: m.best_move_san }) : '';
    body = p.moment.prose ? `${p.moment.title ? p.moment.title + ' — ' : ''}${p.moment.prose}` : plain.text ? better : why + better;
    // No AI report yet: the coach can still explain this position on request.
    if (!p.moment.prose && p.coachConfigured && p.coachRequest) {
      extra = (
        <div className="mt-2 border-t border-chesscom-100 pt-2 dark:border-chesscom-700">
          <CoachPanel systemConfigured request={p.coachRequest} compact />
        </div>
      );
    }
  } else {
    body = p.headline;
  }

  // The coach talks for as long as it would take to say the new words (a
  // little under a reading pace), then rests.
  const [talking, setTalking] = useState(false);
  const talkFor = (text: string) => {
    setTalking(true);
    return window.setTimeout(() => setTalking(false), Math.min(6000, 600 + text.length * 38));
  };
  useEffect(() => {
    if (p.travelling) { setTalking(false); return; }
    const id = talkFor(body);
    return () => window.clearTimeout(id);
  }, [body, !!p.travelling]); // eslint-disable-line react-hooks/exhaustive-deps

  const onSpeak = () => {
    talkFor(body);
    speak(body, {
      lang: normalizeLanguage(i18n.language),
      voice: user?.profile.tts_voice, rate: user?.profile.tts_rate, pitch: user?.profile.tts_pitch,
    });
  };
  const mood: CoachMood = p.travelling ? 'neutral' : p.moment ? moodFor(p.moment.move.classification) : (p.summaryMood ?? 'neutral');
  const strip = p.variant === 'strip';
  const stories = p.moment && !p.travelling && p.onDemo ? plain.story : null;
  const demoButton = (kind: Demo['kind'], story: Story | null | undefined) => story && story.moves.length > 0 && (
    <button
      type="button"
      onClick={() => p.onDemo!({ kind, story })}
      className={`inline-flex min-h-[36px] items-center gap-1 rounded-lg px-2.5 text-xs font-bold ${kind === 'better' ? 'bg-green-600 text-white hover:bg-green-700' : 'bg-[#e8e6e3] text-[#312e2b] hover:bg-[#dcdad6]'}`}
    >
      <Play className="h-3 w-3 fill-current" /> {t(kind === 'played' ? 'review.teacher.demo.played' : 'review.teacher.demo.better')}
    </button>
  );

  // At a key moment chess.com shows the evaluation in a small pill on the
  // bubble: white on a white advantage, dark on a black one.
  const evalPill = !p.travelling && p.moment && !demo ? fmtEval(p.moment.move.eval_after_cp, p.moment.move.mate_after) : null;

  return (
    <div className={strip ? 'flex min-h-0 flex-col' : 'card overflow-hidden p-0'} data-testid="review-teacher">
      {!strip && (
        <div className="flex items-center justify-center gap-2 bg-chesscom-100 py-2.5 text-base font-extrabold text-chesscom-900 dark:bg-chesscom-900 dark:text-white">
          <Star className="h-5 w-5 fill-green-400 text-green-400" />
          {t('home.reviewTitle')}
        </div>
      )}
      <div className={strip ? 'flex min-h-0 items-end gap-2 px-2 pt-2' : 'flex items-end gap-2 p-3 pl-1'}>
        <CoachCharacter
          size={strip ? 58 : 84}
          mood={mood}
          talking={talking && !p.travelling}
          pointing={!!p.moment && !p.travelling}
          busy={!!p.travelling}
          className="-mb-1"
        />
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={p.travelling ? 'travel' : demo ? `demo-${demo.kind}` : p.moment ? `m${p.moment.move.ply}` : 'summary'}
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
                {evalPill && (
                  <span className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-xs font-bold tabular-nums ${evalPill.white ? 'bg-white text-[#312e2b] ring-1 ring-black/15' : 'bg-[#403d39] text-white'}`}>
                    {evalPill.text}
                  </span>
                )}
              </div>
            )}
            <div className="flex items-start gap-2">
              <p
                className={`min-w-0 flex-1 ${demo ? 'min-h-[3.75rem]' : ''} ${strip
                  // On a phone the bubble gets the height the board leaves
                  // spare; longer text scrolls inside it.
                  ? 'max-h-[clamp(3.5rem,calc(100dvh-100vw-17rem),10rem)] overflow-y-auto overscroll-contain text-sm leading-snug [scrollbar-width:thin]'
                  : 'text-[15px] leading-relaxed'}`}
                data-testid="teacher-text"
              >
                {p.travelling && (p.travelling.dir === 1
                  ? <FastForward className="mr-1 inline h-4 w-4 text-green-500" />
                  : <Rewind className="mr-1 inline h-4 w-4 text-green-500" />)}
                {body}
              </p>
              {!p.travelling && (
                <button
                  onClick={onSpeak}
                  className="-mr-1 -mt-1 shrink-0 rounded-md p-1.5 text-[#8b8987] hover:bg-black/5 hover:text-[#312e2b]"
                  title={t('learn.readAloud')}
                  aria-label={t('learn.readAloud')}
                >
                  <Volume2 className="h-4 w-4" />
                </button>
              )}
            </div>
            {/* The two scenarios, on the board: what this move leads to, and
                what the better one would have led to. */}
            {stories && (stories.played || stories.better) && (
              <div className="mt-2 flex flex-wrap gap-1.5" data-testid="teacher-demos">
                {demoButton('played', stories.played)}
                {demoButton('better', stories.better)}
                {demo && (
                  <button type="button" onClick={() => p.onDemo!(null)} className="inline-flex min-h-[36px] items-center rounded-lg px-2.5 text-xs font-bold text-[#312e2b] ring-1 ring-black/15 hover:bg-black/5">
                    {t('review.teacher.demo.back')}
                  </button>
                )}
              </div>
            )}
          </motion.div>
        </AnimatePresence>
      </div>
      {/* On a phone the coach's own answer lives in the details sheet. */}
      {!strip && !p.travelling && extra && <div className="px-3 pb-2">{extra}</div>}

      {!strip && p.momentCount > 0 && (
        <div className="flex items-center gap-2 border-t border-chesscom-200 p-3 dark:border-chesscom-900">
          <button onClick={p.onPrev} disabled={!p.hasPrev || !!p.travelling} className="btn-secondary h-12 w-12 shrink-0 p-0" title={t('review.teacher.prevMoment')} aria-label={t('review.teacher.prevMoment')}>
            <ChevronLeft className="h-6 w-6" />
          </button>
          {p.atStart ? (
            <button onClick={p.onNext} disabled={!!p.travelling} className="btn-primary h-12 flex-1 text-lg">
              <Play className="h-5 w-5 fill-white" /> {t('review.teacher.start')}
            </button>
          ) : (
            <button onClick={p.onNext} disabled={!p.hasNext || !!p.travelling} className="btn-primary h-12 flex-1 text-lg" title={t('review.teacher.nextMoment')}>
              {t('review.teacher.nextMoment')} <ChevronRight className="h-5 w-5" />
            </button>
          )}
          <span className="w-12 shrink-0 text-center font-mono text-xs font-bold tabular-nums text-chesscom-500 dark:text-white/60" title={t('review.keyMoments')}>
            {p.moment ? p.momentIndex + 1 : '–'}/{p.momentCount}
          </span>
        </div>
      )}
    </div>
  );
}

/** A clause from the coach's facts as a sentence. */
function sentence(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1) + (/[.!?…]$/.test(text) ? '' : '.');
}

/** "+1.25", "−0.80", "M3" — and whether White is the side doing better. */
function fmtEval(cp: number | null | undefined, mate?: number | null): { text: string; white: boolean } {
  if (mate != null && mate !== 0) return { text: `M${Math.abs(mate)}`, white: mate > 0 };
  const v = cp ?? 0;
  if (Math.abs(v) >= 9000) return { text: 'M', white: v > 0 };
  return { text: `${v > 0 ? '+' : v < 0 ? '−' : ''}${(Math.abs(v) / 100).toFixed(2)}`, white: v >= 0 };
}
