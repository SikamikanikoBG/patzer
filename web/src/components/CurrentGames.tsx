// The games in progress, on top of Home: whatever you left — a closed tab, a
// phone that slept, a game played a move a day — is one tap away.

import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import { findBot } from '../lib/bots';
import type { LiveGames } from '../types';
import MiniBoard from './MiniBoard';

const REFRESH_MS = 15_000;
/** The rest are on the Play page. */
const SHOWN = 4;

export default function CurrentGames() {
  const { t } = useTranslation();
  const { data } = useQuery({
    queryKey: ['games-live'],
    queryFn: () => api.get<LiveGames>('/api/games/live'),
    // You come here straight from a game: never show the list from before it.
    staleTime: 0,
    refetchInterval: REFRESH_MS,
    refetchOnWindowFocus: true,
  });
  if (!data) return null;

  const { bot } = data;
  const games = [
    ...data.pvp.map((g) => ({ ...g, key: `pvp-${g.game_id}`, to: `/play?game=${g.game_id}`, name: `${t('players.vs')} ${g.opponent}` })),
    ...(bot ? [{
      ...bot,
      key: 'bot',
      to: '/play?resume=bot',
      name: bot.opponent
        ? t('play.resume.clone', { name: bot.opponent.username })
        : t('play.resume.bot', { difficulty: findBot(bot.difficulty)?.name ?? t(`play.diff.${bot.difficulty}`) }),
    }] : []),
  ].sort((a, b) => Number(b.your_turn) - Number(a.your_turn)); // your move first, then the latest
  if (games.length === 0) return null;

  return (
    <section className="card p-3 sm:p-4" data-testid="current-games">
      <div className="mb-3 flex items-baseline justify-between gap-3">
        <h2 className="font-display text-base font-extrabold">{t('play.resume.title')}</h2>
        {games.length > SHOWN && (
          <Link to="/play" className="shrink-0 text-xs font-semibold text-chesscom-500 hover:underline">{t('home.viewAll')}</Link>
        )}
      </div>
      <ul className="grid gap-3 sm:grid-cols-2">
        {games.slice(0, SHOWN).map((g) => (
          <li key={g.key} className="min-w-0">
            <Link to={g.to} className="flex h-full items-center gap-3 overflow-hidden rounded-lg bg-chesscom-100 pe-3 transition-colors hover:bg-chesscom-200 dark:bg-chesscom-700 dark:hover:bg-chesscom-600">
              <MiniBoard fen={g.fen} orientation={g.user_color} className="w-24 shrink-0" />
              <div className="min-w-0 flex-1 py-2">
                <div className="truncate text-sm font-bold">{g.name}</div>
                <div className={`truncate text-xs ${g.your_turn ? 'font-semibold text-green-600 dark:text-green-400' : 'text-chesscom-500 dark:text-white/65'}`}>
                  {g.your_turn ? t('play.yourTurn') : t('home.theirTurn')}
                </div>
                <span className="btn-primary mt-2 h-9 w-full px-3 text-sm">{t('play.resume.action')}</span>
              </div>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
