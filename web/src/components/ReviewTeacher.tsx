// The teacher on Game Review: an avatar with a speech bubble at the top of the
// right rail. Away from a key moment it sums the game up in one sentence; on a
// key moment it explains what happened there. Its buttons step from one key
// moment to the next, and the board fast-forwards (or rewinds) the moves in
// between so you see how the game got there.

import { useTranslation } from 'react-i18next';
import { AnimatePresence, motion } from 'framer-motion';
import { ChevronLeft, ChevronRight, Play, Volume2, FastForward, Rewind } from 'lucide-react';
import { LogoMark } from './Logo';
import CoachPanel from './CoachPanel';
import { CLASS_STYLE, GLYPH_SVG } from '../lib/classification';
import { moveLabel } from '../lib/gameStory';
import { moverWinPct } from './MoveExplanation';
import { speak } from '../lib/tts';
import { normalizeLanguage } from '../lib/languages';
import { useAuth } from '../state/auth';
import type { AnalyzedMove } from '../types';

export interface TeacherMoment {
  move: AnalyzedMove;
  /** The AI report's words about this moment, when the report exists. */
  prose?: string;
  title?: string;
  mine?: boolean;
}

interface Props {
  headline: string;
  /** The key moment on the board, or null when the board is anywhere else. */
  moment: TeacherMoment | null;
  /** 0-based index of `moment` among the key moments. */
  momentIndex: number;
  momentCount: number;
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
}

export default function ReviewTeacher(p: Props) {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();

  let header: React.ReactNode = null;
  let body: string;
  let extra: React.ReactNode = null;

  if (p.travelling) {
    const to = p.travelling.to;
    body = to
      ? t(p.travelling.dir === 1 ? 'review.teacher.forwardTo' : 'review.teacher.backTo', { move: moveLabel(to) })
      : t('review.teacher.backToStart');
  } else if (p.moment) {
    const m = p.moment.move;
    const s = CLASS_STYLE[m.classification];
    const wp = moverWinPct(m);
    const side = m.ply % 2 === 1 ? 'white' : 'black';
    const who = p.moment.mine == null
      ? t(side === 'white' ? 'review.why.whiteMove' : 'review.why.blackMove')
      : t(p.moment.mine ? 'review.why.yourMove' : 'review.why.opponentMove');
    header = (
      <div className="mb-1.5 flex items-center gap-2">
        <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-white ${s.bgClass}`}>
          <svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true">{GLYPH_SVG[s.glyph]}</svg>
        </span>
        <span className="min-w-0 truncate text-sm font-semibold">
          <span className="font-mono">{moveLabel(m)}</span>
          <span className={`ml-1.5 ${s.textClass}`}>{t(`classification.${s.labelKey}`)}</span>
        </span>
        <span className="ml-auto shrink-0 text-[11px] uppercase tracking-wide text-chesscom-500">{who}</span>
      </div>
    );
    const why = t(`review.why.${m.classification}`, { before: wp.before, after: wp.after, drop: wp.drop, pawns: (m.centipawn_loss / 100).toFixed(1) });
    const better = m.best_move_san && m.best_move_san !== m.san
      ? ' ' + ((m.best_pv?.length ?? 0) > 1
        ? t('review.teacher.betterLine', { best: m.best_move_san, line: m.best_pv.slice(0, 4).join(' ') })
        : t('review.teacher.better', { best: m.best_move_san }))
      : '';
    body = p.moment.prose ? `${p.moment.title ? p.moment.title + ' — ' : ''}${p.moment.prose}` : why + better;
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

  const onSpeak = () => speak(body, {
    lang: normalizeLanguage(i18n.language),
    voice: user?.profile.tts_voice, rate: user?.profile.tts_rate, pitch: user?.profile.tts_pitch,
  });

  return (
    <div className="card p-3" data-testid="review-teacher">
      <div className="flex items-start gap-3">
        <div className="mt-0.5 flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-chesscom-900 shadow-soft ring-2 ring-gold-500/60">
          <LogoMark size={30} />
        </div>
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={p.travelling ? 'travel' : p.moment ? `m${p.moment.move.ply}` : 'summary'}
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            className="relative min-w-0 flex-1 rounded-xl border border-chesscom-200 bg-white p-3 shadow-soft before:absolute before:-left-[7px] before:top-4 before:h-3 before:w-3 before:rotate-45 before:border-b before:border-l before:border-chesscom-200 before:bg-white dark:border-chesscom-700 dark:bg-chesscom-800 dark:before:border-chesscom-700 dark:before:bg-chesscom-800"
          >
            {header}
            <div className="flex items-start gap-2">
              <p className="min-w-0 flex-1 text-[14px] leading-relaxed text-chesscom-800 dark:text-chesscom-100" data-testid="teacher-text">
                {p.travelling && (p.travelling.dir === 1
                  ? <FastForward className="mr-1 inline h-3.5 w-3.5 text-gold-500" />
                  : <Rewind className="mr-1 inline h-3.5 w-3.5 text-gold-500" />)}
                {body}
              </p>
              {!p.travelling && (
                <button
                  onClick={onSpeak}
                  className="-mr-1 -mt-1 shrink-0 rounded-md p-1.5 text-chesscom-400 hover:bg-chesscom-100 hover:text-chesscom-700 dark:hover:bg-chesscom-700 dark:hover:text-chesscom-200"
                  title={t('learn.readAloud')}
                  aria-label={t('learn.readAloud')}
                >
                  <Volume2 className="h-4 w-4" />
                </button>
              )}
            </div>
            {!p.travelling && extra}
          </motion.div>
        </AnimatePresence>
      </div>

      {p.momentCount > 0 && (
        <div className="mt-3 flex items-center gap-2">
          <button onClick={p.onPrev} disabled={!p.hasPrev || !!p.travelling} className="btn-secondary h-9 px-2.5 text-xs" title={t('review.teacher.prevMoment')} aria-label={t('review.teacher.prevMoment')}>
            <ChevronLeft className="h-4 w-4" />
          </button>
          <div className="min-w-0 flex-1 text-center text-xs text-chesscom-500">
            {t('review.keyMoments')}{' '}
            <span className="font-mono tabular-nums">{p.moment ? p.momentIndex + 1 : '–'}/{p.momentCount}</span>
          </div>
          {p.atStart ? (
            <button onClick={p.onNext} disabled={!!p.travelling} className="btn-primary h-9 px-3 text-xs">
              <Play className="h-3.5 w-3.5" /> {t('review.teacher.start')}
            </button>
          ) : (
            <button onClick={p.onNext} disabled={!p.hasNext || !!p.travelling} className="btn-primary h-9 px-3 text-xs" title={t('review.teacher.nextMoment')}>
              {t('review.teacher.nextMoment')} <ChevronRight className="h-4 w-4" />
            </button>
          )}
        </div>
      )}
    </div>
  );
}
