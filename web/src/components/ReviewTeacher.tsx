// The teacher on Game Review: an avatar with a speech bubble at the top of the
// right rail. Away from a key moment it sums the game up in one sentence; on a
// key moment it explains what happened there. Its buttons step from one key
// moment to the next, and the board fast-forwards (or rewinds) the moves in
// between so you see how the game got there.

import { useTranslation } from 'react-i18next';
import { AnimatePresence, motion } from 'framer-motion';
import { ChevronLeft, ChevronRight, Play, Volume2, FastForward, Rewind, Star } from 'lucide-react';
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
      <div className="mb-1.5 text-[#312e2b]">
        <div className="flex items-center gap-2">
          <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-white ${s.bgClass}`}>
            <svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true">{GLYPH_SVG[s.glyph]}</svg>
          </span>
          <span className="min-w-0 text-base font-extrabold leading-tight">
            <span className="font-mono">{moveLabel(m)}</span>{' '}
            <span className={s.textClass}>{t(`classification.${s.labelKey}`)}</span>
          </span>
        </div>
        <div className="mt-0.5 pl-8 text-[10px] font-bold uppercase tracking-wide text-[#8b8987]">{who}</div>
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

  // At a key moment chess.com shows the evaluation in a small pill on the
  // bubble: white on a white advantage, dark on a black one.
  const evalPill = !p.travelling && p.moment ? fmtEval(p.moment.move.eval_after_cp, p.moment.move.mate_after) : null;

  return (
    <div className="card overflow-hidden p-0" data-testid="review-teacher">
      <div className="flex items-center justify-center gap-2 bg-chesscom-100 py-2.5 text-base font-extrabold text-chesscom-900 dark:bg-chesscom-900 dark:text-white">
        <Star className="h-5 w-5 fill-green-400 text-green-400" />
        {t('home.reviewTitle')}
      </div>
      <div className="flex items-start gap-3 p-3">
        <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-md bg-chesscom-900 shadow-soft">
          <LogoMark size={40} />
        </div>
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={p.travelling ? 'travel' : p.moment ? `m${p.moment.move.ply}` : 'summary'}
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            // The bubble is white in both themes, like chess.com's coach; its
            // tail points at the teacher.
            className="relative min-w-0 flex-1 rounded-lg bg-white p-3 text-[#312e2b] shadow-soft ring-1 ring-black/5 before:absolute before:-left-[6px] before:top-5 before:h-3 before:w-3 before:rotate-45 before:bg-white"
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
              <p className="min-w-0 flex-1 text-[15px] leading-relaxed" data-testid="teacher-text">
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
          </motion.div>
        </AnimatePresence>
      </div>
      {!p.travelling && extra && <div className="px-3 pb-2">{extra}</div>}

      {p.momentCount > 0 && (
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

/** "+1.25", "−0.80", "M3" — and whether White is the side doing better. */
function fmtEval(cp: number | null | undefined, mate?: number | null): { text: string; white: boolean } {
  if (mate != null && mate !== 0) return { text: `M${Math.abs(mate)}`, white: mate > 0 };
  const v = cp ?? 0;
  if (Math.abs(v) >= 9000) return { text: 'M', white: v > 0 };
  return { text: `${v > 0 ? '+' : v < 0 ? '−' : ''}${(Math.abs(v) / 100).toFixed(2)}`, white: v >= 0 };
}
