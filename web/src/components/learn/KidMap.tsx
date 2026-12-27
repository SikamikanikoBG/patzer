// The Learn overview for kids: every course is a world with a winding path of
// lessons, the coach stands at the next one, and a finished world gives a
// sticker. Nothing is locked — any lesson can be opened at any time.

import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { motion } from 'framer-motion';
import { ChevronDown, Play, Star } from 'lucide-react';
import CoachCharacter from '../CoachCharacter';
import { LessonGlyph } from './LessonIcon';
import ReadToMe from './ReadToMe';
import { useAuth } from '../../state/auth';
import { cn } from '../../lib/utils';
import { courseTitleKey, KID_LEVELS, useReader, worldOf } from '../../learn/kid';
import type { Curriculum, LessonRef } from '../../learn/content';
import type { CourseDef } from '../../learn/types';
import type { LessonProgress } from '../../pages/Learn';

type Progress = Map<string, LessonProgress>;

const courseDone = (course: CourseDef, progress: Progress) => course.lessons.every((l) => progress.get(l.id)?.completed_at);

export default function KidMap({ cur, progress, totalStars, next, onOpenLesson }: {
  cur: Curriculum;
  progress: Progress;
  totalStars: number;
  next: LessonRef | null;
  onOpenLesson: (id: string) => void;
}) {
  const { t } = useTranslation();
  const { t: tl } = useTranslation('learn');
  const { user } = useAuth();
  const reader = useReader();
  const courses = cur.levels.flatMap((l) => l.courses.map((course) => ({ course, first: KID_LEVELS.includes(l.id) })));
  const later = courses.filter((c) => !c.first);
  // Open by itself once the path leads there.
  const [more, setMore] = useState(() => !!next && later.some((c) => c.course.id === next.course.id));

  const started = !!next && (progress.get(next.lesson.id)?.step ?? 0) > 0;
  const words = next
    ? t(started ? 'learn.kid.resume' : 'learn.kid.today', { title: tl(`${next.lesson.id}.title`) })
    : t('learn.kid.allDone');
  const hello = t('learn.kid.hello', { name: user?.profile.display_name ?? '' });
  const shown = courses.filter((c) => c.first || more);

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <section className="relative overflow-hidden rounded-3xl bg-gradient-to-b from-[#7cc8ee] to-[#a9d67c] p-4 shadow-lift sm:p-6 dark:from-[#1d4a66] dark:to-[#3b5c25]">
        <div className="flex items-end gap-3 sm:gap-5">
          <CoachCharacter size={104} mood="happy" className="hidden sm:block" />
          <CoachCharacter size={72} mood="happy" className="sm:hidden" />
          <div className="relative min-w-0 flex-1 rounded-2xl bg-white p-4 text-chesscom-900 shadow-soft sm:p-5 dark:bg-chesscom-800 dark:text-chesscom-100">
            <h1 className="text-xl font-bold sm:text-2xl">{hello}</h1>
            <p className="mt-1 text-base sm:text-lg">{words}</p>
            <div className="mt-4 flex flex-wrap items-center gap-3">
              {next && (
                <button
                  onClick={() => onOpenLesson(next.lesson.id)}
                  className="btn-primary min-h-[56px] px-8 text-xl"
                >
                  <Play className="h-6 w-6 fill-current" /> {t('learn.kid.play')}
                </button>
              )}
              {reader.available && <ReadToMe on={reader.on} onToggle={() => reader.toggle(`${hello} ${words}`)} />}
            </div>
          </div>
        </div>
      </section>

      <section className="card flex flex-wrap items-center gap-x-6 gap-y-3 p-4">
        <div className="flex items-center gap-2 text-2xl font-bold tabular-nums" role="img" aria-label={`${totalStars} ★`}>
          <Star className="h-9 w-9 fill-gold-500 text-gold-600" /> {totalStars}
        </div>
        <div className="min-w-0 flex-1">
          <h2 className="mb-1.5 text-sm font-bold text-chesscom-600 dark:text-chesscom-300">{t('learn.kid.stickers')}</h2>
          <ul className="flex flex-wrap gap-2">
            {courses.filter((c) => c.first || more || courseDone(c.course, progress)).map(({ course }) => {
              const has = courseDone(course, progress);
              const label = t(has ? 'learn.kid.stickerHas' : 'learn.kid.stickerTodo', { world: tl(courseTitleKey(course.id, true)) });
              return (
                <li key={course.id} title={label} aria-label={label} className={cn(
                  'flex h-12 w-12 items-center justify-center rounded-full text-2xl',
                  has ? 'bg-gold-500/20 ring-2 ring-gold-500' : 'border-2 border-dashed border-chesscom-300 dark:border-chesscom-600',
                )}>
                  <span aria-hidden className={has ? '' : 'opacity-30 grayscale'}>{worldOf(course.id).emoji}</span>
                </li>
              );
            })}
          </ul>
        </div>
      </section>

      {shown.map(({ course }) => (
        <World key={course.id} course={course} progress={progress} nextId={next?.lesson.id ?? null} onOpen={onOpenLesson} />
      ))}

      {later.length > 0 && !more && (
        <button onClick={() => setMore(true)} className="card-hover flex w-full items-center gap-4 p-5 text-left">
          <span className="text-3xl" aria-hidden>🐉</span>
          <span className="min-w-0 flex-1">
            <span className="block text-lg font-bold">{t('learn.kid.moreWorlds')}</span>
            <span className="block text-sm text-chesscom-500">{t('learn.kid.moreWorldsDesc')}</span>
          </span>
          <ChevronDown className="h-6 w-6 text-chesscom-400" />
        </button>
      )}
    </div>
  );
}

// ---- One world -----------------------------------------------------------------

const NODE = 76;
const ROW = 186;
const TOP = 58;
/** Room for the coach above the first row. */
const COACH = 54;

export interface Spot { x: number; y: number }

/** Where the lessons stand: rows that run there and back again (like a real
 *  path), every other lesson a little lower. */
export function pathSpots(count: number, width: number, rtl = false, top = TOP): Spot[] {
  let perRow = width < 460 ? 3 : width < 720 ? 4 : width < 900 ? 5 : 6;
  // Squeeze one more in rather than leave a lesson alone in the last row.
  if (count % perRow === 1 && width / (perRow + 1) >= 116) perRow += 1;
  const col = width / perRow;
  return Array.from({ length: count }, (_, i) => {
    const row = Math.floor(i / perRow);
    const inRow = i % perRow;
    const c = row % 2 ? perRow - 1 - inRow : inRow;
    const x = col * (c + 0.5);
    return { x: rtl ? width - x : x, y: top + row * ROW + (inRow % 2 ? 16 : 0) };
  });
}

function pathLine(spots: Spot[], width: number): string {
  return spots.map((p, i) => {
    const from = spots[i - 1];
    if (!from) return `M${p.x} ${p.y}`;
    const dx = p.x - from.x;
    if (Math.abs(dx) > 1) return `C${from.x + dx / 2} ${from.y} ${p.x - dx / 2} ${p.y} ${p.x} ${p.y}`;
    // Down to the next row: around the outside, clear of the names.
    const out = from.x > width / 2 ? width - 4 : 4;
    return `C${out} ${from.y} ${out} ${p.y} ${p.x} ${p.y}`;
  }).join(' ');
}

function World({ course, progress, nextId, onOpen }: {
  course: CourseDef;
  progress: Progress;
  nextId: string | null;
  onOpen: (id: string) => void;
}) {
  const { t } = useTranslation();
  const { t: tl } = useTranslation('learn');
  const world = worldOf(course.id);
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setWidth(el.clientWidth || 320);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const rtl = typeof document !== 'undefined' && document.documentElement.dir === 'rtl';
  const hasNext = course.lessons.some((l) => l.id === nextId);
  const spots = useMemo(() => pathSpots(course.lessons.length, width || 320, rtl, TOP + (hasNext ? COACH : 0)), [course, width, rtl, hasNext]);
  const height = spots[spots.length - 1]!.y + NODE / 2 + 78;
  const done = courseDone(course, progress);

  return (
    <section
      aria-labelledby={`world-${course.id}`}
      className="card relative overflow-hidden rounded-3xl"
      style={{ backgroundImage: `linear-gradient(180deg, ${world.color}38, ${world.color}12)` }}
    >
      <h2 id={`world-${course.id}`} className="flex items-center gap-3 px-5 pt-5 text-xl font-bold">
        <span className="text-3xl" aria-hidden>{world.emoji}</span>
        <span className="min-w-0">{tl(courseTitleKey(course.id, true))}</span>
        {done && <Star className="h-6 w-6 shrink-0 fill-gold-500 text-gold-600" aria-hidden />}
      </h2>
      <div ref={ref} className="relative" style={{ height }}>
        <svg className="absolute inset-0 h-full w-full" aria-hidden>
          <path d={pathLine(spots, width || 320)} fill="none" stroke={world.color} strokeOpacity={0.28} strokeWidth={20} strokeLinecap="round" strokeLinejoin="round" />
          <path d={pathLine(spots, width || 320)} fill="none" className="stroke-white/90 dark:stroke-white/40" strokeWidth={4} strokeDasharray="2 14" strokeLinecap="round" />
        </svg>
        <ol>
          {course.lessons.map((lesson, i) => {
            const spot = spots[i]!;
            const row = progress.get(lesson.id);
            const complete = !!row?.completed_at;
            const isNext = lesson.id === nextId;
            const stars = row?.stars ?? 0;
            return (
              <li key={lesson.id} className="absolute w-[108px] -translate-x-1/2 text-center" style={{ left: spot.x, top: spot.y - NODE / 2 }}>
                {isNext && (
                  <span className="pointer-events-none absolute bottom-full left-1/2 -mb-1 -translate-x-1/2">
                    <CoachCharacter size={50} mood="happy" />
                  </span>
                )}
                <button
                  onClick={() => onOpen(lesson.id)}
                  aria-current={isNext ? 'step' : undefined}
                  className="group flex w-full flex-col items-center rounded-2xl outline-offset-4"
                >
                  <span className="relative block" style={{ width: NODE, height: NODE }}>
                    {isNext && (
                      <motion.span
                        className="absolute inset-0 rounded-full"
                        style={{ backgroundColor: world.color }}
                        animate={{ scale: [1, 1.35], opacity: [0.5, 0] }}
                        transition={{ duration: 1.6, repeat: Infinity, ease: 'easeOut' }}
                      />
                    )}
                    <span
                      className={cn(
                        'relative flex h-full w-full items-center justify-center rounded-full border-4 transition-transform group-hover:-translate-y-0.5 group-active:translate-y-1',
                        complete || isNext ? 'border-white/80 text-white' : 'bg-white dark:bg-chesscom-100',
                      )}
                      style={complete || isNext
                        ? { backgroundColor: world.color, boxShadow: `0 5px 0 color-mix(in srgb, ${world.color} 70%, #000)` }
                        : { borderColor: `${world.color}80`, color: world.color, boxShadow: `0 5px 0 ${world.color}66` }}
                    >
                      <LessonGlyph icon={lesson.icon} color={complete || isNext ? 'white' : 'black'} className={/^[KQRBNP]$/.test(lesson.icon) ? 'h-12 w-12' : 'h-8 w-8'} />
                    </span>
                  </span>
                  <span className="mt-2.5 line-clamp-2 rounded-lg bg-white/80 px-1.5 text-[13px] font-bold leading-tight text-chesscom-900 dark:bg-chesscom-900/70 dark:text-chesscom-100">
                    {tl(`${lesson.id}.title`)}
                  </span>
                  {complete && (
                    <span className="mt-0.5 flex" role="img" aria-label={t('learn.starsEarned', { n: stars })}>
                      {[1, 2, 3].map((n) => (
                        <Star key={n} className={cn('h-5 w-5', n <= stars ? 'fill-gold-500 text-gold-600' : 'text-chesscom-300 dark:text-chesscom-600')} />
                      ))}
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ol>
      </div>
    </section>
  );
}
