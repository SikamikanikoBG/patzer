// Your games as a list or a grid of final positions, with search and filters.
// Game Review shows it, and so does the Games tab of your profile. The tab and
// the filters live in the address.

import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Calendar, CircleDot, FilterX, Inbox, LayoutGrid, List, Loader2, Search, Settings as SettingsIcon, Star, Timer, X, Zap, type LucideIcon } from 'lucide-react';
import { api } from '../api';
import { useAuth } from '../state/auth';
import { cn, fmtAccuracy, fmtTimeControl } from '../lib/utils';
import { gamesListRefresh } from '../lib/gamesRefresh';
import type { GameRow } from '../types';
import MiniBoard from './MiniBoard';

const FILTERS = {
  days: ['7', '30', '90', '365'],
  source: ['chesscom', 'lichess', 'played', 'pvp', 'imported'],
  result: ['win', 'loss', 'draw'],
  color: ['white', 'black'],
  time_class: ['bullet', 'blitz', 'rapid', 'daily'],
} as const;
type FilterKey = keyof typeof FILTERS;
const FILTER_KEYS = Object.keys(FILTERS) as FilterKey[];

/** The tabs: everything, your starred games, then one per place they were played. */
const TABS: { id: string; label: string; icon?: LucideIcon }[] = [
  { id: 'all', label: 'review.starredFilterOff' },
  { id: 'starred', label: 'review.starred', icon: Star },
  ...FILTERS.source.map((s) => ({ id: s, label: `review.filter.source.${s}` })),
];
const MAX_GAMES = 500;
type GamesPage = { games: GameRow[]; total?: number };

const VIEW_KEY = 'patzer.games_view';
function storedView(): 'list' | 'grid' {
  try { return localStorage.getItem(VIEW_KEY) === 'grid' ? 'grid' : 'list'; } catch { return 'list'; }
}

export default function GamesBrowser() {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const [q, setQ] = useState('');
  const [limit, setLimit] = useState(100);
  const [view, setView] = useState(storedView);
  function pickView(next: 'list' | 'grid') {
    setView(next);
    try { localStorage.setItem(VIEW_KEY, next); } catch { /* only a convenience */ }
  }

  const bookmarkedOnly = searchParams.get('bookmarked') === '1';
  const filters = useMemo(() => {
    const selected: Partial<Record<FilterKey, string>> = {};
    for (const key of FILTER_KEYS) {
      const value = searchParams.get(key);
      if (value && (FILTERS[key] as readonly string[]).includes(value)) selected[key] = value;
    }
    return selected;
  }, [searchParams]);
  // The source is picked with the tabs, so it isn't one of the filters below.
  const anyFilter = Object.keys(filters).some((k) => k !== 'source');

  const { data, isLoading } = useQuery({
    queryKey: ['games', { bookmarkedOnly, q, filters, limit }],
    queryFn: () => {
      const params = new URLSearchParams({ limit: String(limit) });
      if (bookmarkedOnly) params.set('bookmarked', '1');
      for (const [key, value] of Object.entries(filters)) params.set(key, value);
      if (q.trim()) params.set('q', q.trim());
      return api.get<GamesPage>(`/api/games?${params.toString()}`);
    },
    placeholderData: (previous) => previous,
    // Background imports and analyses show up without a reload.
    ...gamesListRefresh,
  });

  const games = data?.games ?? [];

  const total = data?.total ?? games.length;
  const linked = !!(user?.profile.chesscom_username || user?.profile.lichess_username);
  const tab = bookmarkedOnly ? 'starred' : filters.source ?? 'all';

  function openTab(id: string) {
    const next = new URLSearchParams(searchParams);
    next.delete('bookmarked');
    next.delete('source');
    if (id === 'starred') next.set('bookmarked', '1');
    else if (id !== 'all') next.set('source', id);
    setSearchParams(next, { replace: true });
  }

  function setFilter(key: FilterKey, value: string) {
    const next = new URLSearchParams(searchParams);
    if (value) next.set(key, value); else next.delete(key);
    setSearchParams(next, { replace: true });
  }

  function clearFilters() {
    const next = new URLSearchParams(searchParams);
    for (const key of FILTER_KEYS) if (key !== 'source') next.delete(key);
    setSearchParams(next, { replace: true });
  }


  return (
    <div className="card space-y-3 overflow-hidden pb-3">
      <div role="tablist" className="flex gap-1 overflow-x-auto border-b border-black/10 px-2 dark:border-white/10">
        {TABS.map(({ id, icon: Icon, label }) => (
          <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => openTab(id)}
            className={cn('-mb-px flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-[3px] px-3 py-2 text-sm font-bold', tab === id ? 'border-green-400' : 'border-transparent text-chesscom-500 hover:text-chesscom-900 dark:hover:text-white')}>
            {Icon && <Icon className="h-4 w-4" />}{t(label)}
          </button>
        ))}
      </div>
      <div className="px-3 sm:px-4">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-chesscom-400" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={t('review.searchPlaceholder', { defaultValue: 'Search players, opening, notes…' })}
            className="input pl-8 pr-8 text-sm"
          />
          {q && (
            <button
              onClick={() => setQ('')}
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-chesscom-400 hover:bg-chesscom-100 dark:hover:bg-chesscom-700"
              aria-label={t('review.clearSearch')}
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 px-3 sm:px-4">
        <h2 className="me-2 text-sm font-bold">{t(TABS.find((x) => x.id === tab)!.label)} {data && <span className="font-semibold text-chesscom-500">({total.toLocaleString(i18n.language)})</span>}</h2>
        {FILTER_KEYS.filter((key) => key !== 'source').map((key) => (
          <select
            key={key}
            value={filters[key] ?? ''}
            onChange={(e) => setFilter(key, e.target.value)}
            aria-label={t(`review.filter.${key}.label`)}
            title={t(`review.filter.${key}.label`)}
            className={cn('input w-auto py-1.5 text-xs', filters[key] && 'border-board-dark text-board-dark dark:text-chesscom-100')}
          >
            <option value="">{t(`review.filter.${key}.any`)}</option>
            {(FILTERS[key] as readonly string[]).map((value) => (
              <option key={value} value={value}>{t(`review.filter.${key}.${value}`)}</option>
            ))}
          </select>
        ))}
        {anyFilter && (
          <button onClick={clearFilters} className="inline-flex items-center gap-1 rounded-md px-2 py-1.5 text-xs text-chesscom-500 hover:bg-chesscom-100 dark:hover:bg-chesscom-700">
            <FilterX className="h-3.5 w-3.5" /> {t('review.filter.clear')}
          </button>
        )}
        <div className="ms-auto flex shrink-0 rounded-md bg-chesscom-100 p-0.5 dark:bg-black/25">
          {([['list', List], ['grid', LayoutGrid]] as const).map(([id, Icon]) => (
            <button key={id} type="button" onClick={() => pickView(id)} aria-pressed={view === id} aria-label={t(`review.view.${id}`)} title={t(`review.view.${id}`)}
              className={cn('rounded p-2', view === id ? 'bg-white text-chesscom-900 shadow-soft dark:bg-chesscom-700 dark:text-white' : 'text-chesscom-500')}>
              <Icon className="h-4 w-4" />
            </button>
          ))}
        </div>
      </div>

      {isLoading && (
        <div className="grid gap-2">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="flex h-16 animate-pulse items-center gap-3 p-3">
              <div className="h-10 w-10 rounded-lg bg-chesscom-200 dark:bg-chesscom-700" />
              <div className="flex-1 space-y-1">
                <div className="h-3 w-1/3 rounded bg-chesscom-200 dark:bg-chesscom-700" />
                <div className="h-2 w-1/4 rounded bg-chesscom-100 dark:bg-chesscom-800" />
              </div>
            </div>
          ))}
        </div>
      )}

      {!isLoading && games.length === 0 && (
        <div className="flex flex-col items-center justify-center gap-3 p-12 text-center">
          <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-chesscom-100 text-chesscom-400 dark:bg-chesscom-800">
            <Inbox className="h-6 w-6" />
          </div>
          <div className="text-base font-semibold">
            {anyFilter ? t('review.filter.noMatch') : bookmarkedOnly ? t('review.noStarred', { defaultValue: 'No starred games yet' }) : t('review.noGames')}
          </div>
          {anyFilter ? (
            <button onClick={clearFilters} className="btn-secondary text-sm">{t('review.filter.clear')}</button>
          ) : bookmarkedOnly ? (
            <button onClick={() => openTab('all')} className="btn-secondary text-sm">{t('review.showAll', { defaultValue: 'Show all games' })}</button>
          ) : (
            !linked && (
              <Link to="/settings" className="btn-secondary text-sm">
                <SettingsIcon className="h-4 w-4" /> {t('review.noUsername')}
              </Link>
            )
          )}
        </div>
      )}

      {!isLoading && games.length > 0 && (
        <>
          {view === 'grid' ? (
            <div className="grid grid-cols-2 gap-3 px-3 sm:grid-cols-3 sm:px-4 lg:grid-cols-4">{games.map((g) => <GameTile key={g.id} g={g} />)}</div>
          ) : (
            <div className="divide-y divide-black/5 border-t border-black/5 dark:divide-white/[0.06] dark:border-white/[0.06]">{games.map((g) => <GameItem key={g.id} g={g} />)}</div>
          )}
          {total > games.length && limit < MAX_GAMES && (
            <button type="button" onClick={() => setLimit((n) => Math.min(n + 100, MAX_GAMES))} className="btn-secondary mx-auto flex">{t('review.showMore')}</button>
          )}
        </>
      )}
    </div>
  );
}

function useStar(g: GameRow) {
  const qc = useQueryClient();
  const star = useMutation({
    mutationFn: (next: boolean) => api.patch(`/api/games/${g.id}/bookmark`, { bookmarked: next }),
    onMutate: (next: boolean) => {
      // Optimistic update.
      qc.setQueriesData<GamesPage>({ queryKey: ['games'] }, (old) =>
        old ? { ...old, games: old.games.map((row) => (row.id === g.id ? { ...row, bookmarked: next ? 1 : 0 } : row)) } : old);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['games'] }),
  });
  return { starred: !!g.bookmarked, toggle: () => star.mutate(!g.bookmarked) };
}

function StarButton({ g, className }: { g: GameRow; className?: string }) {
  const { t } = useTranslation();
  const { starred, toggle } = useStar(g);
  return (
    <button type="button" onClick={toggle} aria-pressed={starred} aria-label={t('review.star')} title={t('review.star')}
      className={cn('rounded-md p-1.5', starred ? 'text-gold-500' : 'text-chesscom-400 hover:text-gold-500', className)}>
      <Star className={cn('h-4 w-4', starred && 'fill-gold-500')} />
    </button>
  );
}

const CLASS_ICON: Record<string, { icon: LucideIcon; color: string }> = {
  bullet: { icon: CircleDot, color: '#e6a340' },
  blitz: { icon: Zap, color: '#f5c23e' },
  rapid: { icon: Timer, color: '#81b64c' },
  daily: { icon: Calendar, color: '#f0a050' },
};

export function TimeClassIcon({ timeClass, className = 'h-5 w-5' }: { timeClass: string | null; className?: string }) {
  const { icon: Icon, color } = CLASS_ICON[timeClass ?? ''] ?? CLASS_ICON.rapid!;
  return <Icon className={className} style={{ color }} aria-hidden />;
}

/** "5 min", "3 min + 2", "1 day": what a time control means to a player. */
export function timeLabel(tc: string | null | undefined, lang: string, t: (key: string) => string): string {
  const unit = (n: number, u: 'minute' | 'day' | 'second') => new Intl.NumberFormat(lang, { style: 'unit', unit: u, unitDisplay: 'short', maximumFractionDigits: 1 }).format(n);
  const daily = /^1\/(\d+)$/.exec(tc ?? '');
  if (daily) return unit(Number(daily[1]) / 86_400, 'day');
  const clock = /^(\d+)(?:\+(\d+))?$/.exec(tc ?? '');
  if (!clock) return fmtTimeControl(tc, t);
  const seconds = Number(clock[1]);
  const base = seconds < 60 ? unit(seconds, 'second') : unit(seconds / 60, 'minute');
  return Number(clock[2] ?? 0) > 0 ? `${base} + ${Number(clock[2])}` : base;
}

/** What each side scored; null when the game has no result. */
function scores(g: GameRow): { white: string; black: string } | null {
  if (g.result === 'draw' || g.result === '1/2-1/2') return { white: '½', black: '½' };
  const whiteWon = g.result === '1-0' || (g.result === 'win' && g.user_color === 'white') || (g.result === 'loss' && g.user_color === 'black');
  const blackWon = g.result === '0-1' || (g.result === 'win' && g.user_color === 'black') || (g.result === 'loss' && g.user_color === 'white');
  return whiteWon || blackWon ? { white: whiteWon ? '1' : '0', black: blackWon ? '1' : '0' } : null;
}

function ResultBadge({ g }: { g: GameRow }) {
  const { t } = useTranslation();
  if (!['win', 'loss', 'draw'].includes(g.result)) return null;
  const [mark, color] = g.result === 'win' ? ['+', 'bg-green-400'] : g.result === 'loss' ? ['−', 'bg-bad'] : ['=', 'bg-chesscom-400'];
  return <span role="img" aria-label={t(`review.filter.result.${g.result}`)} title={t(`review.filter.result.${g.result}`)} className={cn('flex h-5 w-5 items-center justify-center rounded text-sm font-extrabold leading-none text-white', color)}>{mark}</span>;
}

function PlayerLine({ side, name, rating, accuracy, score }: { side: 'white' | 'black'; name: string; rating?: number | null; accuracy?: number | null; score?: string }) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <span className={cn('h-3 w-3 shrink-0 rounded-[3px]', side === 'white' ? 'bg-white ring-1 ring-black/25' : 'bg-[#1f1e1b] ring-1 ring-white/25')} />
      <span className="truncate font-semibold">{name}</span>
      {rating != null && <span className="shrink-0 text-chesscom-500">({rating})</span>}
      {accuracy != null && <span className="ms-auto shrink-0 font-mono text-xs text-chesscom-500">{fmtAccuracy(accuracy)}</span>}
      {score && <span className={cn('w-3 shrink-0 text-center font-bold tabular-nums', accuracy == null && 'ms-auto')}>{score}</span>}
    </span>
  );
}

const finalBoard = (g: GameRow) => g.final_fen ?? 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const dateOf = (g: GameRow, lang: string) => (g.end_time ? new Date(g.end_time).toLocaleDateString(lang, { day: 'numeric', month: 'short', year: 'numeric' }) : '');

function Status({ g }: { g: GameRow }) {
  const { t } = useTranslation();
  return g.analyzing ? (
    <span className="badge gap-1 bg-accent-500/10 text-accent-600 dark:text-accent-300"><Loader2 className="h-3 w-3 animate-spin" />{t('review.analyzing', { progress: String(g.analysis_percent ?? 0) })}</span>
  ) : null;
}

export function GameItem({ g }: { g: GameRow }) {
  const { t, i18n } = useTranslation();
  const s = scores(g);
  const details = [
    g.opening_name,
    g.move_count ? t('review.moveCount', { n: g.move_count }) : null,
    g.ending ? t(`play.reason.${g.ending}`) : null,
  ].filter(Boolean);
  return (
    <div className="relative flex items-center gap-3 p-3 transition-colors hover:bg-black/[0.03] dark:hover:bg-white/[0.04]">
      <MiniBoard fen={finalBoard(g)} orientation={g.user_color ?? 'white'} className="w-20 shrink-0 overflow-hidden rounded sm:w-24" />
      <div className="hidden w-16 shrink-0 flex-col items-center gap-1 text-center text-xs font-semibold text-chesscom-500 sm:flex">
        <TimeClassIcon timeClass={g.time_class} />{timeLabel(g.time_control, i18n.language, t)}
      </div>
      <div className="min-w-0 flex-1 text-sm">
        <div className="space-y-0.5">
          <PlayerLine side="white" name={g.white} rating={g.white_rating} accuracy={g.analyzed ? g.accuracy_white : null} score={s?.white} />
          <PlayerLine side="black" name={g.black} rating={g.black_rating} accuracy={g.analyzed ? g.accuracy_black : null} score={s?.black} />
        </div>
        <div className="mt-1 truncate text-xs text-chesscom-500">{details.join(' · ')}</div>
        <div className="flex flex-wrap items-center gap-x-2 text-xs text-chesscom-500">
          <span className="sm:hidden">{timeLabel(g.time_control, i18n.language, t)}</span>
          <span>{t(`review.source.${g.source}`, { defaultValue: g.source })}</span>
          <span className="lg:hidden">{dateOf(g, i18n.language)}</span>
          {!!g.from_position && <span>{t('review.fromPosition')}</span>}
          {g.notes && <span className="italic">{t('review.hasNote')}</span>}
          <Status g={g} />
        </div>
      </div>
      <div className="shrink-0 self-start pt-3"><ResultBadge g={g} /></div>
      {/* The link covers the whole row; the star stays above it. */}
      <Link to={`/review/${g.id}`} aria-label={`${t('review.open')}: ${g.white} – ${g.black}`}
        className="shrink-0 after:absolute after:inset-0">
        <span className="btn-secondary hidden h-9 px-4 text-sm md:inline-flex">{t('review.open')}</span>
      </Link>
      <span className="hidden w-24 shrink-0 text-end text-xs text-chesscom-500 lg:block">{dateOf(g, i18n.language)}</span>
      <StarButton g={g} className="relative z-10 -me-1 shrink-0" />
    </div>
  );
}

function GameTile({ g }: { g: GameRow }) {
  const { t, i18n } = useTranslation();
  return (
    <div className="relative overflow-hidden rounded-md bg-black/[0.04] transition-colors hover:bg-black/[0.08] dark:bg-black/20 dark:hover:bg-black/30">
      <MiniBoard fen={finalBoard(g)} orientation={g.user_color ?? 'white'} className="w-full" />
      <div className="space-y-1 p-2.5 text-xs">
        <PlayerLine side="white" name={g.white} rating={g.white_rating} />
        <PlayerLine side="black" name={g.black} rating={g.black_rating} />
        <div className="flex items-center gap-1.5 pt-0.5 text-chesscom-500">
          <TimeClassIcon timeClass={g.time_class} className="h-4 w-4" /><span className="truncate">{dateOf(g, i18n.language)}</span>
          <span className="ms-auto flex items-center gap-1"><StarButton g={g} className="relative z-10 p-0.5" /><ResultBadge g={g} /></span>
        </div>
        <Status g={g} />
      </div>
      <Link to={`/review/${g.id}`} aria-label={`${t('review.open')}: ${g.white} – ${g.black}`} className="absolute inset-0" />
    </div>
  );
}
