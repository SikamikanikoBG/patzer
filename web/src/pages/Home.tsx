import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Chess } from 'chess.js';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import * as Icons from 'lucide-react';
import {
  BookMarked, BookOpen, Bot, ChevronRight, Handshake, Puzzle, Sparkles,
  ListChecks, Award, GraduationCap, Star, Flame,
} from 'lucide-react';
import { motion } from 'framer-motion';
import { useAuth } from '../state/auth';
import { api } from '../api';
import { fmtAccuracy, fmtTimeControl } from '../lib/utils';
import { gamesListRefresh } from '../lib/gamesRefresh';
import { goalText } from '../lib/goalText';
import type { GameRow } from '../types';
import { LEARN_QUERY_KEY } from '../components/learn/LessonPlayer';
import { fetchLearnProgress, suggestedLesson, useLearnContent } from './Learn';
import { levelOf } from '../learn/engine';
import { localDay } from '../lib/openingTrainer';
import { playerOf, positionAt, type TacticsPuzzle } from '../lib/tactics';
import MiniBoard from '../components/MiniBoard';
import CurrentGames from '../components/CurrentGames';

// Home — laid out like chess.com's: your name and streak, then one panel with
// everything to play on the left and three boards beside it (the puzzle of the
// day, your next lesson, your last game). Below it the plan, the achievements
// and the recent games.

type Achievement = {
  id: string;
  title: string;
  description: string;
  icon: string;
  category: 'milestone' | 'mastery' | 'tactics' | 'streaks' | 'learning';
  unlocked: boolean;
  unlocked_at: string | null;
  progress: number;
  target: number;
};

type PlanGoal = {
  id: number;
  kind: 'puzzles_solve' | 'opening_play' | 'review_games' | 'accuracy' | 'win_streak';
  title: string;
  description: string;
  target: number;
  progress: number;
  status: 'active' | 'completed' | 'expired';
  icon: string;
  created_at: string;
  completes_at: string;
  metadata: Record<string, unknown> | null;
};

interface Stats {
  total: number; wins: number; losses: number; draws: number;
  avg_accuracy: number | null;
  streak: { kind: 'win' | 'loss' | 'draw'; count: number } | null;
}

export default function Home() {
  const { t } = useTranslation();
  const { user } = useAuth();

  const { data: gamesData } = useQuery({
    queryKey: ['games', 'home'],
    queryFn: () => api.get<{ games: GameRow[] }>('/api/games?limit=5'),
    // Background imports and analyses show up without a reload.
    ...gamesListRefresh,
  });
  const { data: stats } = useQuery({
    queryKey: ['stats', 'me'],
    queryFn: () => api.get<Stats>('/api/stats/me'),
  });
  const { data: planData } = useQuery({
    queryKey: ['plan-home'],
    queryFn: () => api.get<{ goals: PlanGoal[] }>('/api/plan'),
  });
  const { data: achievementsData } = useQuery({
    queryKey: ['achievements-home'],
    queryFn: () => api.get<{ achievements: Achievement[] }>('/api/achievements'),
  });

  const games = gamesData?.games ?? [];

  return (
    <div className="mx-auto max-w-[1316px] space-y-4">
      <NameRow
        displayName={user?.profile.display_name ?? ''}
        avatar={user?.profile.avatar_emoji ?? '♟'}
        stats={stats ?? null}
        tagline={t('app.tagline')}
      />

      <CurrentGames />

      <div className="card grid gap-3 p-3 sm:grid-cols-3 sm:p-4 lg:grid-cols-4">
        <PlayColumn />
        <PuzzleCard />
        <LessonCard />
        <LastGameCard game={games[0] ?? null} />
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <PlanTile goals={planData?.goals ?? null} />
        <AchievementsTile achievements={achievementsData?.achievements ?? null} />
      </div>

      <RecentGames games={games} />
    </div>
  );
}

/* ─────────────────────────────  NAME, STREAK  ─────────────────────────── */

function NameRow({ displayName, avatar, stats, tagline }: {
  displayName: string; avatar: string; stats: Stats | null; tagline: string;
}) {
  const { t } = useTranslation();
  const daily = useDailyPuzzle();
  const hasGames = stats && stats.total > 0;
  const winPct = stats && stats.total ? Math.round((stats.wins / stats.total) * 100) : 0;
  return (
    <header className="flex flex-wrap items-center gap-x-6 gap-y-2">
      <div className="flex min-w-0 items-center gap-3">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded bg-black/10 text-2xl leading-none dark:bg-black/30">{avatar}</span>
        <h1 className="truncate text-xl font-extrabold">{displayName}</h1>
      </div>
      {hasGames ? (
        <div className="flex flex-wrap items-baseline gap-x-5 gap-y-1">
          <StatInline value={stats.total.toLocaleString()} label={t('home.statGames')} />
          <StatInline value={`${winPct}%`} label={t('home.statWinRate')} />
          {stats.avg_accuracy != null && <StatInline value={`${stats.avg_accuracy}%`} label={t('home.statAccuracy')} />}
          {stats.streak && <StatInline value={`${stats.streak.count}`} label={t(`home.streak.${stats.streak.kind}`)} />}
        </div>
      ) : <p className="text-sm text-chesscom-500">{tagline}</p>}
      {!!daily?.streak && (
        <Link to="/train?tab=puzzles&daily=1" className="font-display ms-auto flex items-center gap-1.5 text-xl font-extrabold">
          <Flame className="h-7 w-7 fill-[#ffb02e] text-[#f2643d]" />{t('home.dailyStreak', { count: daily.streak })}
        </Link>
      )}
    </header>
  );
}

/* ───────────────────────  PLAY, AND THREE BOARDS  ─────────────────────── */

/** The quick time controls; every other setting is on the Play page. */
const QUICK_TC = ['blitz', 'rapid', 'untimed'] as const;

function PlayColumn() {
  const { t } = useTranslation();
  const [tc, setTc] = useState<typeof QUICK_TC[number]>('rapid');
  const side = 'btn-secondary h-12 w-full gap-3 text-base';
  return (
    <section className="flex flex-col gap-3 sm:col-span-3 lg:col-span-1">
      <h2 className="font-display text-base font-extrabold">{t('home.playTitle')}</h2>
      <div className="grid grid-cols-3 gap-2">
        {QUICK_TC.map((k) => (
          <button
            key={k}
            onClick={() => setTc(k)}
            aria-pressed={tc === k}
            className={`btn-secondary h-12 px-1 text-xs leading-tight ${tc === k ? 'outline outline-2 outline-green-400' : ''}`}
          >{t(`play.tc.${k}`)}</button>
        ))}
      </div>
      <Link to={`/play?tc=${tc}`} className="btn-primary h-14 w-full text-lg">{t('play.start')}</Link>
      <div className="grid gap-2 sm:grid-cols-3 lg:mt-1 lg:grid-cols-1">
        <Link to={`/play?tc=${tc}`} className={side}><Bot className="h-6 w-6 text-[#8fc7f0]" />{t('play.tabBot')}</Link>
        <Link to="/play?tab=friend" className={side}><Handshake className="h-6 w-6 text-[#e0a884]" />{t('play.tabFriend')}</Link>
        <Link to="/openings" className={side}><BookMarked className="h-6 w-6 text-[#e6b450]" />{t('openings.nav')}</Link>
      </div>
    </section>
  );
}

/** A board, a line about it, and the button that goes there. On a phone the
 *  board is a small picture beside the text. */
function BoardCard({ to, fen, orientation, icon, title, sub, action }: {
  to: string; fen: string; orientation?: 'white' | 'black'; icon: React.ReactNode; title: string; sub: React.ReactNode; action: string;
}) {
  return (
    <Link to={to} className="group flex gap-3 overflow-hidden rounded-lg bg-chesscom-100 transition-colors hover:bg-chesscom-200 dark:bg-chesscom-700 dark:hover:bg-chesscom-600 sm:flex-col sm:gap-0">
      <MiniBoard fen={fen} orientation={orientation} className="w-28 shrink-0 self-start sm:w-full" />
      <div className="flex min-w-0 flex-1 flex-col justify-between gap-2 py-2 pe-3 sm:gap-3 sm:p-3">
        <div className="flex min-w-0 items-center gap-3">
          <span className="hidden shrink-0 sm:block">{icon}</span>
          <div className="min-w-0">
            <div className="line-clamp-2 text-sm font-bold leading-snug">{title}</div>
            <div className="truncate text-xs text-chesscom-500 dark:text-white/65">{sub}</div>
          </div>
        </div>
        <span className="btn-secondary h-9 w-full px-2 text-sm sm:h-12 sm:text-base"><span className="truncate">{action}</span></span>
      </div>
    </Link>
  );
}

const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

interface DailyPuzzle {
  puzzle: TacticsPuzzle | null;
  done: { solved: boolean } | null;
  streak: number;
}

function useDailyPuzzle(): DailyPuzzle | undefined {
  return useQuery({
    queryKey: ['tactics-daily'],
    queryFn: () => api.get<DailyPuzzle>(`/api/tactics/daily?today=${localDay()}`),
  }).data;
}

/** The puzzle of the day: one puzzle near your rating, the same all day, and
 *  how many days in a row you've done it (server/src/chess/tactics.ts). Once
 *  it is done the card goes on to the other puzzles. */
function PuzzleCard() {
  const { t } = useTranslation();
  const data = useDailyPuzzle();
  const puzzle = data?.puzzle ?? null;
  const done = data?.done ?? null;
  const title = !data ? t('home.todayPuzzle')
    : !puzzle ? t('train.puzzles.allDone')
    : done ? (done.solved ? t('home.dailySolved') : t('home.dailyDone'))
    : t('home.dailyOpen');
  return (
    <BoardCard
      to={done ? '/train?tab=puzzles' : '/train?tab=puzzles&daily=1'}
      fen={puzzle ? positionAt(puzzle, 1).fen : START_FEN}
      orientation={puzzle ? playerOf(puzzle) : 'white'}
      icon={<Puzzle className="h-9 w-9 fill-[#f27a45] text-[#f27a45]" />}
      title={title}
      sub={<>{t('home.todayPuzzle')}{puzzle && ` · ${puzzle.rating}`}</>}
      action={done ? t('train.tabs.puzzles') : t('home.todayPuzzle')}
    />
  );
}

function LessonCard() {
  const { t } = useTranslation();
  const { t: tl } = useTranslation('learn');
  const { cur } = useLearnContent();
  const { data } = useQuery({ queryKey: LEARN_QUERY_KEY, queryFn: fetchLearnProgress });
  const progress = new Map((data?.lessons ?? []).map((r) => [r.lesson_id, r]));
  const stars = [...progress.values()].reduce((s, r) => s + r.stars, 0);
  const next = cur ? suggestedLesson(cur, progress) : null;
  const started = next ? (progress.get(next.lesson.id)?.step ?? 0) > 0 : false;
  // The first step with pieces on the board (some explain the empty one).
  const step = next?.lesson.steps.find((s) => s.fen && /[a-z]/i.test(s.fen.split(' ')[0]!));
  return (
    <BoardCard
      to={next ? `/learn?lesson=${next.lesson.id}` : '/learn'}
      fen={step?.fen ?? START_FEN}
      orientation={step?.orientation}
      icon={<GraduationCap className="h-9 w-9 fill-[#4fb9ea]/40 text-[#4fb9ea]" />}
      title={next ? tl(`${next.lesson.id}.title`) : cur ? t('learn.allDone') : t('learn.nav')}
      sub={<span className="inline-flex items-center gap-1">{t('learn.levelShort', { n: levelOf(stars).level })} · <Star className="h-3 w-3 fill-gold-500 text-gold-600" />{stars}</span>}
      action={started ? t('learn.resumeLesson') : t('learn.nextUp')}
    />
  );
}

/** The last position of a stored game; the start position if it can't be read. */
function finalFen(pgn: string | undefined): string {
  if (!pgn) return START_FEN;
  try {
    const c = new Chess();
    c.loadPgn(pgn, { strict: false });
    return c.fen();
  } catch { return START_FEN; }
}

function LastGameCard({ game }: { game: GameRow | null }) {
  const { t } = useTranslation();
  const { data } = useQuery({
    queryKey: ['home-last-game', game?.id],
    queryFn: () => api.get<{ game: { pgn: string } }>(`/api/games/${game!.id}`),
    enabled: !!game,
    staleTime: Infinity,
  });
  const fen = useMemo(() => finalFen(data?.game.pgn), [data]);
  const them = game ? (game.user_color === 'black' ? game.white : game.black) : '';
  return (
    <BoardCard
      to={game ? `/review/${game.id}` : '/review'}
      fen={fen}
      orientation={game?.user_color ?? 'white'}
      icon={game ? <ResultGlyph r={game.result} /> : <BookOpen className="h-9 w-9 text-[#7fb2e0]" />}
      title={game ? `${t('players.vs')} ${them}` : t('home.firstRunTitle')}
      sub={game ? fmtTimeControl(game.time_control, t) : t('home.reviewTitle')}
      action={t('home.reviewTitle')}
    />
  );
}

function StatInline({ value, label }: { value: string; label: string }) {
  return (
    <span className="inline-flex items-baseline gap-1.5">
      <span className="text-base font-bold tabular-nums">{value}</span>
      <span className="text-xs text-chesscom-500">{label}</span>
    </span>
  );
}

/* ─────────────────────────  PLAN, ACHIEVEMENTS  ───────────────────────── */

function PlanTile({ goals }: { goals: PlanGoal[] | null }) {
  const { t } = useTranslation();
  const list = goals ?? [];
  const active = list.filter((g) => g.status === 'active');
  const imminent = active.length
    ? [...active].sort((a, b) => new Date(a.completes_at).getTime() - new Date(b.completes_at).getTime())[0]!
    : null;

  if (active.length === 0) {
    return (
      <Link to="/plan" className="card-hover flex h-full items-start gap-3 p-4">
        <Pill tone="board" Icon={ListChecks} />
        <div className="min-w-0 flex-1">
          <Kicker>{t('home.planLabel', { defaultValue: "This week's plan" })}</Kicker>
          <Title>{t('home.planEmpty', { defaultValue: 'Build your first improvement plan' })}</Title>
          <Sub>{t('home.planEmptyDesc', { defaultValue: 'Pick a few weekly goals — puzzles, openings, accuracy.' })}</Sub>
        </div>
        <ChevronRight className="h-4 w-4 shrink-0 text-chesscom-400" />
      </Link>
    );
  }

  const pct = imminent ? Math.min(100, Math.round((imminent.progress / Math.max(1, imminent.target)) * 100)) : 0;
  return (
    <Link to="/plan" className="card-hover flex h-full items-start gap-3 p-4">
      <Pill tone="board" Icon={ListChecks} />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-2">
          <Kicker>{t('home.planLabel', { defaultValue: "This week's plan" })}</Kicker>
          <span className="font-mono text-[11px] tabular-nums text-chesscom-500">
            {active.length} {t('home.planActive', { defaultValue: 'active' })}
          </span>
        </div>
        {imminent && (
          <>
            <Title>{goalText(t, imminent).title}</Title>
            <div className="mt-2 flex items-center gap-2">
              <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-chesscom-100 dark:bg-chesscom-900">
                <motion.div
                  initial={{ width: 0 }}
                  animate={{ width: `${pct}%` }}
                  transition={{ delay: 0.4, duration: 0.6, ease: 'easeOut' }}
                  className="h-full bg-board-dark"
                />
              </div>
              <span className="font-mono text-[11px] tabular-nums text-chesscom-500">
                {imminent.progress}/{imminent.target}
              </span>
            </div>
          </>
        )}
      </div>
      <ChevronRight className="h-4 w-4 shrink-0 text-chesscom-400" />
    </Link>
  );
}

function AchievementsTile({ achievements }: { achievements: Achievement[] | null }) {
  const { t } = useTranslation();
  const list = achievements ?? [];
  const unlocked = list.filter((a) => a.unlocked);
  const recent = [...unlocked]
    .sort((a, b) => new Date(b.unlocked_at ?? 0).getTime() - new Date(a.unlocked_at ?? 0).getTime())
    .slice(0, 3);

  return (
    <Link to="/insights#achievements" className="card-hover flex h-full items-start gap-3 p-4">
      <Pill tone="gold" Icon={Award} />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-2">
          <Kicker>{t('home.achievementsLabel', { defaultValue: 'Achievements' })}</Kicker>
          <span className="font-mono text-[11px] tabular-nums text-chesscom-500">
            {unlocked.length}/{list.length || '—'}
          </span>
        </div>
        {recent.length > 0 ? (
          <>
            <Title>{t(`achievements.${recent[0]!.id}.title`, { defaultValue: recent[0]!.title })}</Title>
            <div className="mt-2 flex items-center gap-1.5">
              {recent.map((a) => {
                const Icon = resolveIcon(a.icon);
                return (
                  <span
                    key={a.id}
                    title={t(`achievements.${a.id}.title`, { defaultValue: a.title })}
                    className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-gold-500/15 text-gold-600 ring-1 ring-gold-500/30"
                  >
                    <Icon className="h-3.5 w-3.5" />
                  </span>
                );
              })}
              {unlocked.length > 3 && (
                <span className="text-[11px] text-chesscom-500">+{unlocked.length - 3}</span>
              )}
            </div>
          </>
        ) : (
          <>
            <Title>{t('home.achievementsEmpty', { defaultValue: 'Earn your first badge' })}</Title>
            <Sub>{t('home.achievementsEmptyDesc', { defaultValue: 'Play and analyze a game to unlock.', n: list.length })}</Sub>
          </>
        )}
      </div>
      <ChevronRight className="h-4 w-4 shrink-0 text-chesscom-400" />
    </Link>
  );
}

/* ─────────────────────────────  RECENT GAMES  ──────────────────────────── */

function RecentGames({ games }: { games: GameRow[] }) {
  const { t } = useTranslation();
  if (games.length === 0) {
    return (
      <motion.section
        initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.25, duration: 0.3 }}
        className="card flex items-start gap-3 p-5"
      >
        <Pill tone="board" Icon={Sparkles} />
        <div className="min-w-0 flex-1">
          <Title>{t('home.firstRunTitle', { defaultValue: 'Play your first game' })}</Title>
          <Sub>{t('home.firstRunReady', { defaultValue: 'Hop into Play vs Bot — or import your Chess.com games to review.' })}</Sub>
        </div>
      </motion.section>
    );
  }
  return (
    <motion.section
      initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }}
      transition={{ delay: 0.18, duration: 0.3 }}
    >
      <div className="mb-2 flex items-center justify-between">
        <h2 className="font-display text-base font-extrabold text-chesscom-900 dark:text-chesscom-100">
          {t('home.recentGames', { defaultValue: 'Recent games' })}
        </h2>
        <Link to="/review" className="text-xs font-semibold text-chesscom-500 hover:underline">
          {t('home.viewAll', { defaultValue: 'View all →' })}
        </Link>
      </div>
      <ul className="divide-y divide-chesscom-100 overflow-hidden card dark:divide-chesscom-700">
        {games.map((g) => (
          <li key={g.id}>
            <Link
              to={`/review/${g.id}`}
              className="flex items-center gap-3 px-3 py-2.5 transition-colors hover:bg-chesscom-50 dark:hover:bg-chesscom-900/40 sm:px-4 sm:py-3"
            >
              <ResultGlyph r={g.result} />
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium">
                  {g.user_color === 'white' ? (
                    <>
                      <span className="text-chesscom-900 dark:text-chesscom-100">{g.white}</span>
                      <span className="mx-1.5 text-chesscom-400">{t('players.vs')}</span>
                      <span className="text-chesscom-500">{g.black}</span>
                    </>
                  ) : (
                    <>
                      <span className="text-chesscom-500">{g.white}</span>
                      <span className="mx-1.5 text-chesscom-400">{t('players.vs')}</span>
                      <span className="text-chesscom-900 dark:text-chesscom-100">{g.black}</span>
                    </>
                  )}
                </div>
                <div className="text-xs text-chesscom-500">
                  <span>{new Date(g.end_time).toLocaleDateString()}</span>
                  <span className="mx-1.5 text-chesscom-400">·</span>
                  <span>{fmtTimeControl(g.time_control, t)}</span>
                  {g.opening_name && (
                    <span className="hidden sm:inline">
                      <span className="mx-1.5 text-chesscom-400">·</span>
                      <span className="truncate">{g.opening_name}</span>
                    </span>
                  )}
                </div>
              </div>
              <div className="shrink-0 text-right">
                {g.analyzed ? (
                  <div className="font-mono text-xs tabular-nums">
                    <span className={g.user_color === 'white' ? 'font-semibold text-chesscom-900 dark:text-chesscom-100' : 'text-chesscom-500'}>
                      {fmtAccuracy(g.accuracy_white)}
                    </span>
                    <span className="mx-1 text-chesscom-400">/</span>
                    <span className={g.user_color === 'black' ? 'font-semibold text-chesscom-900 dark:text-chesscom-100' : 'text-chesscom-500'}>
                      {fmtAccuracy(g.accuracy_black)}
                    </span>
                  </div>
                ) : g.analyzing ? (
                  <span className="inline-flex items-center gap-1 text-[11px] text-accent-600 dark:text-accent-300">
                    <Icons.Loader2 className="h-3 w-3 animate-spin" />
                    {t('review.analyzing', { progress: String(g.analysis_percent ?? 0) })}
                  </span>
                ) : (
                  <span className="text-[11px] uppercase tracking-wider text-chesscom-400">
                    {t('home.unreviewed', { defaultValue: 'unreviewed' })}
                  </span>
                )}
              </div>
            </Link>
          </li>
        ))}
      </ul>
    </motion.section>
  );
}

/* ─────────────────────────────────  ATOMS  ─────────────────────────────── */

function Kicker({ children }: { children: React.ReactNode }) {
  return (
    <div className="text-[11px] font-semibold uppercase tracking-[0.14em] text-chesscom-500">{children}</div>
  );
}

function Title({ children }: { children: React.ReactNode }) {
  return (
    <div className="mt-0.5 line-clamp-2 text-sm font-semibold text-chesscom-900 dark:text-chesscom-100">{children}</div>
  );
}

function Sub({ children }: { children: React.ReactNode }) {
  return (
    <div className="mt-1 line-clamp-2 text-xs text-chesscom-500">{children}</div>
  );
}

function Pill({ Icon, tone }: { Icon: React.ElementType; tone: 'gold' | 'board' | 'mistake' | 'muted' }) {
  const toneCls: Record<typeof tone, string> = {
    gold: 'bg-gold-500/15 text-gold-600',
    board: 'bg-board-dark/15 text-board-dark',
    mistake: 'bg-[color:var(--tw-bg)] text-[color:var(--tw-fg)]', // fallback if used
    muted: 'bg-chesscom-100 text-chesscom-500 dark:bg-chesscom-700 dark:text-chesscom-300',
  };
  // For 'mistake' tone use direct tailwind classes since we have move.mistake palette
  const cls = tone === 'mistake'
    ? 'bg-[#ffa459]/15 text-[#ffa459]'
    : toneCls[tone];
  return (
    <div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${cls}`}>
      <Icon className="h-4 w-4" />
    </div>
  );
}

function ResultGlyph({ r }: { r: string }) {
  if (r === 'win') {
    return (
      <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-green-500/15 text-xs font-bold text-green-500">
        W
      </span>
    );
  }
  if (r === 'loss') {
    return (
      <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-bad/15 text-xs font-bold text-bad">
        L
      </span>
    );
  }
  return (
    <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-chesscom-100 text-xs font-bold text-chesscom-500 dark:bg-chesscom-700 dark:text-chesscom-300">
      D
    </span>
  );
}

function resolveIcon(name: string): React.ComponentType<{ className?: string }> {
  const lib = Icons as unknown as Record<string, React.ComponentType<{ className?: string }>>;
  return lib[name] ?? lib.Award ?? (() => null);
}
