// Player profile — the public record of one player, plus a challenge box and
// your personal head-to-head against them. Reachable from the Players
// directory or a "Challenge back" on a missed invitation.

import { useState } from 'react';
import { Link, useParams, useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, Swords, Check, Loader2, Target, Flame, Calendar, ChevronRight, Pencil, Puzzle, Trophy } from 'lucide-react';
import { api } from '../api';
import { useAuth } from '../state/auth';
import { useLobby } from '../state/lobby';
import { cn } from '../lib/utils';
import { gamesListRefresh } from '../lib/gamesRefresh';
import { findBoard } from '../themes/boards';
import { findPieceSet } from '../themes/pieceSets';
import GamesBrowser, { GameItem, TimeClassIcon, timeLabel } from '../components/GamesBrowser';
import MiniBoard from '../components/MiniBoard';
import type { GameRow } from '../types';
import { Awards, InsightCards, type InsightsV2 } from './Insights';

const TIME_CONTROLS = ['untimed', 'bullet', 'blitz', 'rapid', 'classical'] as const;
const TIME_CLASSES = ['bullet', 'blitz', 'rapid', 'daily'] as const;
const TABS = ['overview', 'games', 'stats', 'awards'] as const;
type Tab = (typeof TABS)[number];

interface Rating {
  time_class: string;
  rating: number;
  rd: number;
  games_played: number;
  last_played_at: string | null;
  provisional: boolean;
}
interface RecentGame {
  id: number;
  white: string;
  black: string;
  result: string;
  user_color: 'white' | 'black' | null;
  time_control: string;
  time_class: string | null;
  opening_name: string | null;
  end_time: string;
  source: string;
}
interface Profile {
  player: { id: number; username: string; display_name: string; avatar_emoji: string; created_at: string; bio?: string; online: boolean; is_me: boolean };
  stats: { total: number; wins: number; losses: number; draws: number; win_rate: number | null; avg_accuracy: number | null; streak: { kind: 'win' | 'loss' | 'draw'; count: number } | null };
  ratings: Record<string, Rating>;
  /** The curve on each rating card; from imported games when none were rated here. */
  rating_series?: Record<string, { games: number; rating: number | null; change: number | null; points: number[] }>;
  recent_games: RecentGame[];
  head_to_head: { total: number; wins: number; losses: number; draws: number } | null;
}

export default function PlayerProfile() {
  const { t, i18n } = useTranslation();
  const { id } = useParams<{ id: string }>();
  const [params, setParams] = useSearchParams();
  const nav = useNavigate();
  const { user } = useAuth();

  const { data, isLoading, isError } = useQuery({
    queryKey: ['player', id],
    queryFn: () => api.get<Profile>(`/api/players/${id}`),
    enabled: !!id,
  });

  if (isLoading) {
    return <div className="mx-auto max-w-4xl"><div className="h-40 animate-pulse rounded-2xl bg-chesscom-100 dark:bg-chesscom-800" /></div>;
  }
  if (isError || !data) {
    return (
      <div className="mx-auto max-w-4xl space-y-4">
        <BackLink />
        <div className="rounded-xl border border-chesscom-200 bg-white p-8 text-center text-sm text-chesscom-500 dark:border-chesscom-700 dark:bg-chesscom-800">
          {t('players.notFound', { defaultValue: 'Player not found.' })}
        </div>
      </div>
    );
  }

  const { player, stats, recent_games, head_to_head } = data;
  const isMe = player.id === user?.id;
  // Games, stats and awards are yours alone; other players show their overview.
  const tab = isMe ? TABS.find((x) => x === params.get('tab')) ?? 'overview' : 'overview';
  const openTab = (next: Tab) => setParams(next === 'overview' ? {} : { tab: next }, { replace: true });
  const cards = <RatingCards data={data} onOpen={isMe ? () => openTab('stats') : undefined} />;

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      {!isMe && <BackLink />}

      <section className="card overflow-hidden">
        <div className="flex flex-col gap-5 p-4 sm:flex-row sm:p-5">
          <span className="flex h-28 w-28 shrink-0 items-center justify-center rounded bg-black/[0.06] text-7xl leading-none sm:h-40 sm:w-40 sm:text-8xl dark:bg-black/25">{player.avatar_emoji}</span>
          <div className="flex min-w-0 flex-1 flex-col">
            <div className="flex flex-wrap items-start gap-3">
              <div className="min-w-0 flex-1">
                <h1 className="font-display truncate text-2xl font-extrabold">{player.display_name}</h1>
                <div className="text-sm text-chesscom-500">@{player.username}</div>
              </div>
              {isMe && <Link to="/settings?section=profile" className="btn-secondary h-10 text-sm"><Pencil className="h-4 w-4" />{t('profile.edit')}</Link>}
            </div>
            {player.bio ? <p className="mt-2 text-[15px]">{player.bio}</p>
              : isMe && <Link to="/settings?section=profile" className="mt-2 text-sm text-chesscom-500 hover:underline">{t('profile.addBio')}</Link>}
            <div className="mt-auto flex flex-wrap gap-x-7 gap-y-3 pt-4">
              <Fact icon={<span className={cn('block h-3 w-3 rounded-full', player.online ? 'bg-green-400' : 'bg-chesscom-400')} />} label={player.online ? t('players.onlineTitle') : t('profile.offline')} />
              <Fact icon={<Calendar className="h-5 w-5" />} label={t('players.memberSince', { date: new Date(player.created_at).toLocaleDateString(i18n.language) })} />
              <Fact icon={<Swords className="h-5 w-5" />} label={`${stats.total.toLocaleString(i18n.language)} ${t('players.gamesShort')}`} />
              {stats.win_rate != null && <Fact icon={<Trophy className="h-5 w-5" />} label={`${stats.win_rate}% ${t('players.winRate')}`} />}
              {stats.avg_accuracy != null && <Fact icon={<Target className="h-5 w-5" />} label={`${stats.avg_accuracy}% ${t('players.accuracy')}`} />}
            </div>
          </div>
        </div>
        {isMe && (
          <div role="tablist" className="flex gap-1 overflow-x-auto border-t border-black/5 px-3 dark:border-white/[0.06]">
            {TABS.map((id) => (
              <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => openTab(id)}
                className={cn('shrink-0 border-b-[3px] px-3 py-3 text-sm font-bold', tab === id ? 'border-green-400' : 'border-transparent text-chesscom-500 hover:text-chesscom-900 dark:hover:text-white')}>
                {t(`profile.tab.${id}`)}
              </button>
            ))}
          </div>
        )}
      </section>

      {tab === 'games' && <GamesBrowser />}
      {tab === 'stats' && <StatsTab data={data} />}
      {tab === 'awards' && <Awards />}
      {tab === 'overview' && (
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
          <div className="min-w-0 space-y-4">
            {cards}
            <section className="card overflow-hidden">
              <div className="flex items-center justify-between border-b border-black/5 px-4 py-3 dark:border-white/[0.06]">
                <h2 className="font-bold">{t('players.recentGames')}</h2>
                {isMe && <button type="button" onClick={() => openTab('games')} className="text-sm font-semibold text-chesscom-500 hover:underline">{t('home.viewAll')}</button>}
              </div>
              {isMe ? <MyRecentGames /> : recent_games.length === 0
                ? <p className="p-6 text-center text-sm text-chesscom-500">{t('players.noRecent')}</p>
                : <ul className="divide-y divide-black/5 dark:divide-white/[0.06]">{recent_games.map((g) => <PublicGame key={g.id} g={g} />)}</ul>}
            </section>
          </div>

          <div className="space-y-4">
            {!isMe && <ChallengeBox toUserId={player.id} displayName={player.display_name} onPlay={(gid) => nav(`/play?game=${gid}`)} />}
            {head_to_head && (
              <section className="card p-4">
                <h2 className="mb-3 font-bold">{t('players.h2hTitle')}</h2>
                {head_to_head.total === 0 ? (
                  <p className="text-sm text-chesscom-500">{t('players.h2hNone')}</p>
                ) : (
                  <div className="flex items-center justify-around text-center">
                    <H2HCol value={head_to_head.wins} label={t('players.h2hWins')} tone="text-green-500" />
                    <H2HCol value={head_to_head.draws} label={t('players.h2hDraws')} tone="text-chesscom-400" />
                    <H2HCol value={head_to_head.losses} label={t('players.h2hLosses')} tone="text-bad" />
                  </div>
                )}
              </section>
            )}
            {isMe && <MyCorner streak={stats.streak} />}
          </div>
        </div>
      )}
    </div>
  );
}

function Fact({ icon, label }: { icon: React.ReactNode; label: string }) {
  return (
    <span className="flex flex-col items-center gap-1.5 text-center text-xs font-semibold text-chesscom-500">
      <span className="flex h-5 items-center">{icon}</span>{label}
    </span>
  );
}

/** A small rating curve, filled underneath. */
function Sparkline({ points, up }: { points: number[]; up: boolean }) {
  if (points.length < 2) return null;
  const min = Math.min(...points);
  const span = Math.max(1, Math.max(...points) - min);
  const xy = points.map((v, i) => `${((i / (points.length - 1)) * 100).toFixed(1)},${(36 - ((v - min) / span) * 32).toFixed(1)}`);
  const color = up ? '#81b64c' : '#8b8987';
  return (
    <svg viewBox="0 0 100 40" preserveAspectRatio="none" className="h-14 w-full" aria-hidden>
      <polygon points={`0,40 ${xy.join(' ')} 100,40`} fill={color} opacity={0.18} />
      <polyline points={xy.join(' ')} fill="none" stroke={color} strokeWidth={2} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
    </svg>
  );
}

function RatingCards({ data, onOpen }: { data: Profile; onOpen?: () => void }) {
  const { t } = useTranslation();
  const { data: puzzles } = useQuery({
    queryKey: ['tactics-stats'],
    queryFn: () => api.get<{ rating: number; played: number }>('/api/tactics/stats'),
    enabled: data.player.is_me,
  });
  const cards = TIME_CLASSES.map((tc) => ({ tc, own: data.ratings[tc], series: data.rating_series?.[tc] }))
    .map(({ tc, own, series }) => ({
      tc,
      rating: own && own.games_played > 0 ? own.rating : series?.rating ?? null,
      change: series?.change ?? null,
      points: series?.points ?? [],
    }))
    .filter((c) => c.rating != null);
  if (cards.length === 0 && !puzzles?.played) return null;
  return (
    <section className="grid grid-cols-2 gap-3 sm:grid-cols-3" aria-label={t('players.ratingsTitle')}>
      {cards.map((c) => (
        <button key={c.tc} type="button" onClick={onOpen} disabled={!onOpen} className="card overflow-hidden text-start enabled:hover:bg-black/[0.03] dark:enabled:hover:bg-white/[0.04]">
          <div className="p-3.5 pb-1">
            <div className="flex items-center gap-1.5 text-sm font-semibold text-chesscom-500"><TimeClassIcon timeClass={c.tc} />{t(`players.tc.${c.tc}`)}</div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="font-display text-2xl font-extrabold tabular-nums">{c.rating}</span>
              {!!c.change && <span className={cn('text-sm font-bold tabular-nums', c.change > 0 ? 'text-green-500 dark:text-green-400' : 'text-bad')} title={t('review.filter.days.90')}>{c.change > 0 ? '▲' : '▼'}{Math.abs(c.change)}</span>}
            </div>
          </div>
          <Sparkline points={c.points} up={(c.change ?? 0) >= 0} />
        </button>
      ))}
      {!!puzzles?.played && (
        <Link to="/train?tab=puzzles" className="card p-3.5 hover:bg-black/[0.03] dark:hover:bg-white/[0.04]">
          <div className="flex items-center gap-1.5 text-sm font-semibold text-chesscom-500"><Puzzle className="h-5 w-5 text-[#f27a45]" />{t('train.tabs.puzzles')}</div>
          <div className="font-display mt-1 text-2xl font-extrabold tabular-nums">{puzzles.rating}</div>
        </Link>
      )}
    </section>
  );
}

function MyRecentGames() {
  const { t } = useTranslation();
  const { data } = useQuery({
    queryKey: ['games', { recent: 5 }],
    queryFn: () => api.get<{ games: GameRow[] }>('/api/games?limit=5'),
    ...gamesListRefresh,
  });
  if (data && data.games.length === 0) return <p className="p-6 text-center text-sm text-chesscom-500">{t('players.noRecent')}</p>;
  return <div className="divide-y divide-black/5 dark:divide-white/[0.06]">{data?.games.map((g) => <GameItem key={g.id} g={g} />)}</div>;
}

/** Another player's game: only your own can be opened in Game Review. */
function PublicGame({ g }: { g: RecentGame }) {
  const { t, i18n } = useTranslation();
  const opponent = g.user_color === 'white' ? g.black : g.white;
  const mark = g.result === 'win' ? ['+', 'bg-green-400'] : g.result === 'loss' ? ['−', 'bg-bad'] : ['=', 'bg-chesscom-400'];
  return (
    <li className="flex items-center gap-3 px-4 py-2.5">
      <TimeClassIcon timeClass={g.time_class} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-semibold">{t('players.vs')} {opponent || t('players.unknownOpp')}</div>
        <div className="truncate text-xs text-chesscom-500">{[timeLabel(g.time_control, i18n.language, t), g.opening_name, g.end_time && new Date(g.end_time).toLocaleDateString(i18n.language)].filter(Boolean).join(' · ')}</div>
      </div>
      <span className={cn('flex h-5 w-5 items-center justify-center rounded text-sm font-extrabold leading-none text-white', mark[1])} aria-label={t(`review.filter.result.${g.result}`, { defaultValue: g.result })}>{mark[0]}</span>
    </li>
  );
}

/** The right column of your own profile: streaks, your board, the other players. */
function MyCorner({ streak }: { streak: Profile['stats']['streak'] }) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const today = new Date();
  const day = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  const { data: daily } = useQuery({ queryKey: ['tactics-daily', day], queryFn: () => api.get<{ streak: number }>(`/api/tactics/daily?today=${day}`) });
  const { data: people } = useQuery({
    queryKey: ['players'],
    queryFn: () => api.get<{ players: { id: number; display_name: string; avatar_emoji: string; online: boolean; is_me: boolean }[] }>('/api/players'),
  });
  const others = people?.players.filter((x) => !x.is_me) ?? [];
  return (
    <>
      <section className="card divide-y divide-black/5 dark:divide-white/[0.06]">
        {!!daily?.streak && <div className="flex items-center gap-3 p-4"><Flame className="h-7 w-7 fill-[#f5a623] text-[#f27a45]" /><span className="font-bold">{t('home.dailyStreak', { count: daily.streak })}</span></div>}
        {streak?.kind === 'win' && streak.count > 1 && <div className="flex items-center gap-3 p-4"><Trophy className="h-7 w-7 text-gold-500" /><span className="font-bold">{streak.count} {t(`players.streak.${streak.kind}`)}</span></div>}
        <Link to="/settings?section=board" className="block p-4 hover:bg-black/[0.03] dark:hover:bg-white/[0.04]">
          <span className="mb-2 flex items-center justify-between font-bold">{t('profile.yourTheme')}<ChevronRight className="h-4 w-4 text-chesscom-500 rtl:rotate-180" /></span>
          <span className="block overflow-hidden rounded" style={{ height: 'calc((min(100vw, 22rem) - 3rem) / 8)' }}>
            <MiniBoard fen="rnbqkbnr/8/8/8/8/8/8/8 w - - 0 1" className="w-full" />
          </span>
          <span className="mt-1.5 block text-xs text-chesscom-500">{findBoard(user?.profile.board_theme).name} · {findPieceSet(user?.profile.piece_set).name}</span>
        </Link>
      </section>
      {others.length > 0 && (
        <section className="card p-4">
          <Link to="/players" className="mb-3 flex items-center justify-between font-bold hover:underline">{t('players.title')} ({others.length})<ChevronRight className="h-4 w-4 text-chesscom-500 rtl:rotate-180" /></Link>
          <div className="grid grid-cols-5 gap-2">
            {others.slice(0, 15).map((x) => (
              <Link key={x.id} to={`/players/${x.id}`} title={x.display_name} aria-label={x.display_name} className="relative flex aspect-square items-center justify-center rounded bg-black/[0.06] text-3xl leading-none hover:ring-2 hover:ring-green-400 dark:bg-black/25">
                {x.avatar_emoji}{x.online && <span className="absolute -bottom-0.5 -end-0.5 h-3 w-3 rounded-full bg-green-400 ring-2 ring-white dark:ring-chesscom-800" />}
              </Link>
            ))}
          </div>
        </section>
      )}
    </>
  );
}

const PERIODS = ['', '90', '30', '7'] as const;

/** Rating and the four skills for each time control, then every chart of Insights. */
function StatsTab({ data }: { data: Profile }) {
  const { t } = useTranslation();
  const [days, setDays] = useState<(typeof PERIODS)[number]>('90');
  const { data: stats, isLoading } = useQuery({
    queryKey: ['insights-v2', days],
    queryFn: () => api.get<InsightsV2>(`/api/insights/v2?limit=500${days ? `&days=${days}` : ''}`),
    placeholderData: (previous) => previous,
  });
  const rows = ['all', ...TIME_CLASSES].filter((k) => stats?.skills?.[k] || (k !== 'all' && stats?.time_class_stats[k]));
  const cell = (v: number | null | undefined, max = 100) => (v == null ? <span className="text-chesscom-400">—</span> : (
    <span className="inline-flex flex-col items-center gap-1">
      <span className="font-bold tabular-nums">{v}%</span>
      <span className="h-1.5 w-16 overflow-hidden rounded-full bg-black/10 dark:bg-white/10"><span className={cn('block h-full rounded-full', v >= 80 ? 'bg-green-400' : v >= 60 ? 'bg-gold-500' : 'bg-bad')} style={{ width: `${(v / max) * 100}%` }} /></span>
    </span>
  ));
  return (
    <div className="space-y-4">
      <section className="card overflow-hidden">
        <div className="flex items-center justify-between gap-3 border-b border-black/5 px-4 py-3 dark:border-white/[0.06]">
          <h2 className="font-bold">{t('profile.tab.stats')}</h2>
          <select value={days} onChange={(e) => setDays(e.target.value as typeof days)} aria-label={t('review.filter.days.label')} className="input w-auto py-1.5 text-sm">
            {PERIODS.map((d) => <option key={d} value={d}>{t(`review.filter.days.${d || 'any'}`)}</option>)}
          </select>
        </div>
        {rows.length === 0 && !isLoading ? (
          <p className="p-8 text-center text-sm text-chesscom-500">{t('insights.emptyDesc')}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[40rem] text-sm">
              <thead><tr className="text-xs text-chesscom-500">
                {['type', 'rating', 'games', 'openings', 'tactics', 'strategy', 'endgames'].map((h) => (
                  <th key={h} title={['openings', 'tactics', 'strategy', 'endgames'].includes(h) ? t(`profile.skillHelp.${h}`) : undefined} className={cn('px-3 py-2.5 font-semibold', h === 'type' ? 'ps-4 text-start' : 'text-center')}>{t(`profile.skill.${h}`)}</th>
                ))}
              </tr></thead>
              <tbody className="divide-y divide-black/5 dark:divide-white/[0.06]">
                {rows.map((k) => {
                  const s = stats?.skills?.[k];
                  const own = data.ratings[k];
                  return (
                    <tr key={k}>
                      <td className="py-3 ps-4"><span className="flex items-center gap-2 font-bold">{k === 'all' ? <Swords className="h-5 w-5 text-chesscom-400" /> : <TimeClassIcon timeClass={k} />}{k === 'all' ? t('review.starredFilterOff') : t(`players.tc.${k}`)}</span></td>
                      <td className="px-3 text-center text-base font-bold tabular-nums">{k === 'all' ? '' : (own && own.games_played > 0 ? own.rating : data.rating_series?.[k]?.rating) ?? '—'}</td>
                      <td className="px-3 text-center tabular-nums">{k === 'all' ? Object.values(stats?.time_class_stats ?? {}).reduce((n, x) => n + x.games, 0) : stats?.time_class_stats[k]?.games ?? 0}</td>
                      <td className="px-3 text-center">{cell(s?.openings)}</td>
                      <td className="px-3 text-center">{cell(s?.tactics)}</td>
                      <td className="px-3 text-center">{cell(s?.strategy)}</td>
                      <td className="px-3 text-center">{cell(s?.endgames)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {stats && stats.games_analyzed > 0 && <InsightCards data={stats} />}
    </div>
  );
}

function ChallengeBox({ toUserId, displayName, onPlay }: { toUserId: number; displayName: string; onPlay: (gameId: number) => void }) {
  const { t } = useTranslation();
  const lobby = useLobby();
  const [color, setColor] = useState<'white' | 'black' | 'random'>('random');
  const [tc, setTc] = useState<typeof TIME_CONTROLS[number]>('rapid');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);

  // Is there already a pending outgoing challenge to this player?
  const pending = lobby.outgoing.find((c) => c.to.id === toUserId);

  async function send() {
    setBusy(true);
    try {
      await api.post('/api/challenges', { to_user_id: toUserId, color, time_control: tc });
      await lobby.refreshChallenges();
      setSent(true);
    } finally { setBusy(false); }
  }
  async function cancel() {
    if (!pending) return;
    await api.del(`/api/challenges/${pending.id}`);
    await lobby.refreshChallenges();
    setSent(false);
  }

  if (pending) {
    return (
      <section className="card p-4">
        <h2 className="mb-2 text-sm font-semibold text-chesscom-900 dark:text-chesscom-100">{t('players.challengeTitle', { defaultValue: 'Challenge' })}</h2>
        <div className="flex items-center gap-2 rounded-lg bg-amber-500/10 px-3 py-2.5 text-sm text-amber-700 dark:text-amber-400">
          <Loader2 className="h-4 w-4 animate-spin" />
          <span className="flex-1">{t('players.waitingFor', { defaultValue: 'Waiting for {{name}}…', name: displayName })}</span>
        </div>
        <button onClick={cancel} className="mt-2 w-full rounded-lg border border-chesscom-200 py-2 text-sm font-medium text-chesscom-600 transition-colors hover:bg-chesscom-50 dark:border-chesscom-700 dark:hover:bg-chesscom-900/40">
          {t('common.cancel', { defaultValue: 'Cancel' })}
        </button>
      </section>
    );
  }

  return (
    <section className="card p-4">
      <h2 className="mb-3 flex items-center gap-1.5 text-sm font-semibold text-chesscom-900 dark:text-chesscom-100">
        <Swords className="h-4 w-4 text-board-dark" />
        {t('players.challengeTitle', { defaultValue: 'Challenge' })} {displayName}
      </h2>
      <div className="space-y-3">
        <div>
          <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-chesscom-500">{t('play.color', { defaultValue: 'Color' })}</div>
          <div className="grid grid-cols-3 gap-1">
            {(['white', 'random', 'black'] as const).map((cOpt) => (
              <button
                key={cOpt}
                onClick={() => setColor(cOpt)}
                className={cn(
                  'rounded-md px-2 py-1.5 text-xs font-medium transition-colors',
                  color === cOpt
                    ? 'bg-chesscom-900 text-white dark:bg-chesscom-100 dark:text-chesscom-900'
                    : 'bg-chesscom-100 text-chesscom-700 hover:bg-chesscom-200 dark:bg-chesscom-800 dark:text-chesscom-200',
                )}
              >
                {t(`play.${cOpt}`, { defaultValue: cOpt })}
              </button>
            ))}
          </div>
        </div>
        <div>
          <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-chesscom-500">{t('play.timeControl', { defaultValue: 'Time control' })}</div>
          <select
            value={tc}
            onChange={(e) => setTc(e.target.value as typeof TIME_CONTROLS[number])}
            className="w-full rounded-lg border border-chesscom-200 bg-white px-3 py-2 text-sm outline-none focus:border-board-dark dark:border-chesscom-700 dark:bg-chesscom-800"
          >
            {TIME_CONTROLS.map((tt) => <option key={tt} value={tt}>{t(`play.tc.${tt}`, { defaultValue: tt })}</option>)}
          </select>
        </div>
        <button
          onClick={send}
          disabled={busy}
          className="flex w-full items-center justify-center gap-2 rounded-lg bg-green-500 py-2.5 text-sm font-bold text-white shadow-soft transition-all hover:bg-green-600 hover:shadow-lift disabled:opacity-60"
        >
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : sent ? <Check className="h-4 w-4" /> : <Swords className="h-4 w-4" />}
          {t('players.sendChallenge', { defaultValue: 'Send challenge' })}
        </button>
        <p className="text-center text-[11px] text-chesscom-400">{t('players.challengeHint', { defaultValue: 'They’ll get a live invitation if online.' })}</p>
      </div>
    </section>
  );
}

function H2HCol({ value, label, tone }: { value: number; label: string; tone: string }) {
  return (
    <div>
      <div className={cn('font-mono text-2xl font-bold tabular-nums', tone)}>{value}</div>
      <div className="text-[11px] uppercase tracking-wide text-chesscom-400">{label}</div>
    </div>
  );
}

function BackLink() {
  const { t } = useTranslation();
  return (
    <Link to="/players" className="inline-flex items-center gap-1.5 text-sm font-medium text-chesscom-500 transition-colors hover:text-chesscom-900 dark:hover:text-chesscom-100">
      <ArrowLeft className="h-4 w-4" />
      {t('players.backToPlayers', { defaultValue: 'All players' })}
    </Link>
  );
}
