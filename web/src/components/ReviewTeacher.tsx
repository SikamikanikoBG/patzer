// The teacher on Game Review: an avatar with a speech bubble at the top of the
// right rail. Away from a key moment it sums the game up in one sentence; on a
// key moment it explains what happened there. The buttons under the rail step from
// one key moment to the next, and the board fast-forwards (or rewinds) the moves in
// between so you see how the game got there.

import { useTranslation } from 'react-i18next';
import { ChevronLeft, ChevronRight, Hand, Play, FastForward, Rewind, Star, Undo2 } from 'lucide-react';
import CoachBubble, { BubbleButton, DemoButtons, demoText, moodFor } from './CoachBubble';
import type { CoachMood } from './CoachCharacter';
import CoachPanel from './CoachPanel';
import { CLASS_STYLE, MoveGlyph } from '../lib/classification';
import { moveLabel } from '../lib/gameStory';
import type { Demo } from '../lib/useDemo';
import type { Tryout } from '../lib/useTryMoves';
import { usePlainExplanation, type MoveContext, type Story } from '../lib/usePlainExplanation';
import type { AnalyzedMove, Classification } from '../types';

export interface TeacherMoment {
  move: AnalyzedMove;
  /** The AI report's words about this moment, when the report exists. */
  prose?: string;
  title?: string;
  mine?: boolean;
  context?: MoveContext;
}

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
  /** Trying your own moves against the coach, when that is on the board. */
  tryout?: Tryout | null;
  /** Start trying moves from here; absent where there is nothing to try. */
  onTry?: (() => void) | null;
  /** Back from trying moves to the game. */
  onTryEnd?: () => void;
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
  /** 'card' on a desktop; 'strip' on a phone: no header, and long text scrolls
   *  inside the bubble. The buttons between key moments are the page's: see
   *  `MomentNav` for the desktop, the bottom bar for a phone. */
  variant?: 'card' | 'strip';
  /** The "Game Review" bar on top; left out where the height is needed. */
  heading?: boolean;
}

/** The move the coach is talking about: its mark, the move and its class. */
function MoveTitle({ label, cls, who }: { label: string; cls: Classification; who: string }) {
  const { t } = useTranslation();
  const s = CLASS_STYLE[cls];
  return (
    <div className="mb-1.5 text-[#312e2b]">
      <div className="flex items-center gap-2">
        <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-white ${s.bgClass}`}>
          <svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><MoveGlyph kind={s.glyph} /></svg>
        </span>
        <span className="min-w-0 text-base font-extrabold leading-tight">
          <span className="font-mono">{label}</span>{' '}
          <span className={s.textClass}>{t(`classification.${s.labelKey}`)}</span>
        </span>
      </div>
      <div className="mt-0.5 pl-8 text-[10px] font-bold uppercase tracking-wide text-[#8b8987]">{who}</div>
    </div>
  );
}

function SmallTitle({ children }: { children: React.ReactNode }) {
  return <div className="mb-1 text-[11px] font-bold uppercase tracking-wide text-[#8b8987]">{children}</div>;
}

export default function ReviewTeacher(p: Props) {
  const { t } = useTranslation();

  // Without the AI report the coach still explains the moment in plain words,
  // from the server's facts (what the move allowed, the better move, the habit).
  const plain = usePlainExplanation(p.moment?.move, !!p.moment?.mine, !!p.moment, p.moment?.context);
  const tryout = p.travelling ? null : p.tryout ?? null;
  const demo = (p.moment || tryout) && !p.travelling ? p.demo ?? null : null;

  let header: React.ReactNode = null;
  let body: string;
  let extra: React.ReactNode = null;

  if (p.travelling) {
    const to = p.travelling.to;
    body = to
      ? t(p.travelling.dir === 1 ? 'review.teacher.forwardTo' : 'review.teacher.backTo', { move: moveLabel(to) })
      : t('review.teacher.backToStart');
  } else if (demo) {
    header = <SmallTitle>{t(demo.kind === 'played' ? 'review.teacher.demo.played' : 'review.teacher.demo.better')}</SmallTitle>;
    body = demoText(demo);
  } else if (tryout) {
    const { last } = tryout;
    header = last && !tryout.thinking
      ? <MoveTitle label={last.move.san} cls={last.classification} who={t('review.teacher.try.title')} />
      : <SmallTitle>{t('review.teacher.try.title')}</SmallTitle>;
    body = tryout.thinking ? t('review.teacher.try.thinking')
      : tryout.failed ? t('review.teacher.try.failed')
        : last ? last.text : t('review.teacher.try.intro');
  } else if (p.moment) {
    const m = p.moment.move;
    const side = m.ply % 2 === 1 ? 'white' : 'black';
    const who = p.moment.mine == null
      ? t(side === 'white' ? 'review.why.whiteMove' : 'review.why.blackMove')
      : t(p.moment.mine ? 'review.why.yourMove' : 'review.why.opponentMove');
    header = <MoveTitle label={moveLabel(m)} cls={m.classification} who={who} />;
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
          <CoachPanel systemConfigured request={p.coachRequest} compact avatar={false} />
        </div>
      );
    }
  } else {
    body = p.headline;
  }

  const mood: CoachMood = p.travelling ? 'neutral'
    : tryout ? (tryout.last && !tryout.thinking ? moodFor(tryout.last.classification) : 'neutral')
      : p.moment ? moodFor(p.moment.move.classification) : (p.summaryMood ?? 'neutral');
  const strip = p.variant === 'strip';
  const stories = p.moment && !tryout && !p.travelling && p.onDemo ? plain.story : null;
  const canTry = !!p.onTry && !tryout && !demo && !p.travelling;

  // At a key moment chess.com shows the evaluation in a small pill on the
  // bubble: white on a white advantage, dark on a black one.
  const evalPill = p.travelling || demo ? null
    : tryout ? (tryout.last && !tryout.thinking ? fmtEval(tryout.last.eval_cp, tryout.last.mate) : null)
      : p.moment ? fmtEval(p.moment.move.eval_after_cp, p.moment.move.mate_after) : null;

  return (
    <div className={strip ? 'flex min-h-0 flex-col' : 'card overflow-hidden p-0'} data-testid="review-teacher">
      {!strip && p.heading !== false && (
        <div className="flex items-center justify-center gap-2 bg-chesscom-100 py-2.5 text-base font-extrabold text-chesscom-900 dark:bg-chesscom-900 dark:text-white">
          <Star className="h-5 w-5 fill-green-400 text-green-400" />
          {t('home.reviewTitle')}
        </div>
      )}
      <CoachBubble
        text={body}
        mood={mood}
        pointing={(!!p.moment || !!tryout) && !p.travelling}
        busy={!!p.travelling || (!!tryout?.thinking && !demo)}
        strip={strip}
        steady={!!demo}
        bubbleKey={p.travelling ? 'travel' : demo ? `demo-${demo.kind}` : tryout ? 'try' : p.moment ? `m${p.moment.move.ply}` : 'summary'}
        header={header}
        aside={evalPill && (
          <span className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-xs font-bold tabular-nums ${evalPill.white ? 'bg-white text-[#312e2b] ring-1 ring-black/15' : 'bg-[#403d39] text-white'}`}>
            {evalPill.text}
          </span>
        )}
        icon={p.travelling && (p.travelling.dir === 1
          ? <FastForward className="mr-1 inline h-4 w-4 text-green-500" />
          : <Rewind className="mr-1 inline h-4 w-4 text-green-500" />)}
      >
        {/* The two scenarios, on the board: what this move leads to, and what
            the better one would have led to. And trying a move yourself. */}
        {tryout && p.onDemo ? (
          <DemoButtons
            played={tryout.thinking ? null : tryout.last?.story.played}
            better={tryout.thinking ? null : tryout.last?.story.better}
            demo={demo}
            onDemo={p.onDemo}
            backLabel={t('review.teacher.try.continue')}
          >
            {!demo && tryout.takeBack && (
              <BubbleButton onClick={tryout.takeBack} icon={<Undo2 className="h-3.5 w-3.5" />}>{t('review.teacher.try.takeBack')}</BubbleButton>
            )}
            {!demo && p.onTryEnd && <BubbleButton quiet onClick={p.onTryEnd}>{t('review.teacher.demo.back')}</BubbleButton>}
          </DemoButtons>
        ) : (stories || canTry) && (
          <DemoButtons played={stories?.played} better={stories?.better} demo={demo} onDemo={p.onDemo ?? (() => undefined)}>
            {canTry && <BubbleButton onClick={p.onTry!} icon={<Hand className="h-3.5 w-3.5" />}>{t('review.teacher.try.button')}</BubbleButton>}
          </DemoButtons>
        )}
      </CoachBubble>
      {/* On a phone the coach's own answer lives in the details sheet. */}
      {!strip && !p.travelling && !tryout && extra && <div className="px-3 pb-2">{extra}</div>}
    </div>
  );
}

/** From one key moment to the next. The page keeps it in view in one place, so
 *  you can go through the whole game without scrolling or moving the mouse. */
export function MomentNav(p: Pick<Props, 'moment' | 'momentIndex' | 'momentCount' | 'travelling' | 'hasPrev' | 'hasNext' | 'atStart' | 'onPrev' | 'onNext'>) {
  const { t } = useTranslation();
  if (p.momentCount === 0) return null;
  return (
    <div className="flex items-center gap-2" data-testid="moment-nav">
      <button onClick={p.onPrev} disabled={!p.hasPrev || !!p.travelling} className="btn-secondary h-12 w-12 shrink-0 p-0" title={t('review.teacher.prevMoment')} aria-label={t('review.teacher.prevMoment')}>
        <ChevronLeft className="h-6 w-6" />
      </button>
      {p.atStart ? (
        <button onClick={p.onNext} disabled={!!p.travelling} className="btn-primary h-12 min-w-0 flex-1 px-3 text-base leading-tight">
          <Play className="h-5 w-5 shrink-0 fill-white" /> {t('review.teacher.start')}
        </button>
      ) : (
        <button onClick={p.onNext} disabled={!p.hasNext || !!p.travelling} className="btn-primary h-12 min-w-0 flex-1 px-3 text-base leading-tight" title={t('review.teacher.nextMoment')}>
          {t('review.teacher.nextMoment')} <ChevronRight className="h-5 w-5 shrink-0" />
        </button>
      )}
      <span className="w-10 shrink-0 text-center font-mono text-xs font-bold tabular-nums text-chesscom-500 dark:text-white/60" title={t('review.keyMoments')}>
        {p.moment ? p.momentIndex + 1 : '–'}/{p.momentCount}
      </span>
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
