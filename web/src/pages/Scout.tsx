// Scout — study a specific opponent before you play them.
//
// Type any public Chess.com or Lichess username. The server pulls their recent
// games and builds a model of how they play (server/src/scout/model.ts):
// their repertoire, their record in each line, and their style. Then, in the
// background, Stockfish prepares against it (scout/prep.ts): the moves they
// keep getting wrong and how to punish them, the lines they score well in, and
// lines to drill in the opening trainer's drill. "Play their clone" opens a bot
// game against a bot that plays their moves.

import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Chess } from 'chess.js';
import {
  AlertTriangle, ArrowLeft, Compass, Crosshair, GraduationCap, Loader2, RefreshCw, RotateCcw, ScanSearch, Shield, Swords, Trash2, User,
} from 'lucide-react';
import ChessBoard from '../components/ChessBoard';
import { LineDrill } from '../components/OpeningTrainer';
import { api } from '../api';
import { moveLabel, type DrillLine } from '../lib/openingTrainer';

type Site = 'chesscom' | 'lichess';
type Side = 'white' | 'black';
type PrepStatus = 'pending' | 'running' | 'done' | 'error';

interface Summary { id: number; site: Site; username: string; games: number; rating: number | null; prep_status: PrepStatus; updated_at: string }
interface BookMove { uci: string; san: string; games: number; score: number; share: number }
interface Record3 { games: number; wins: number; draws: number; losses: number }
interface Trait { key: 'captures' | 'checks' | 'earlyQueen' | 'castleKingside' | 'castleQueenside' | 'length'; value: number; baseline: number }
interface PrepLine { name: string; color: Side; moves: string[]; branches: { at: number; moves: string[]; games: number }[]; games: number }
interface PrepWeakness { color: Side; moves: string[]; their_san: string; games: number; share: number; score: number; cp_loss: number; punish_san: string | null; punish_line: string[] }
interface PrepWeapon { color: Side; moves: string[]; their_san: string; games: number; score: number; answer_san: string | null }
interface PrepSide { color: Side; games: number; lines: PrepLine[]; weaknesses: PrepWeakness[]; weapons: PrepWeapon[] }
interface Detail {
  opponent: {
    id: number; site: Site; username: string; games: number; updated_at: string;
    prep_status: PrepStatus; prep_error: string | null;
    progress: { state: 'queued'; position: number } | { state: 'running'; done: number; total: number } | null;
  };
  profile: {
    asWhite: Record3; asBlack: Record3; rating: number | null; primaryTimeClass: string | null;
    openings: { name: string; eco: string; color: Side; games: number; score: number }[];
    newest: string | null; oldest: string | null;
  };
  traits: Trait[];
  repertoire: { white: BookMove[]; vsE4: BookMove[]; vsD4: BookMove[] };
  prep: { sides: PrepSide[] } | null;
}
interface Position { fen: string; moves: string[]; their_turn: boolean; games: number; replies: BookMove[]; opening: { eco: string; name: string } | null }

const LIST_KEY = ['scout'];
const pct = (x: number) => `${Math.round(x * 100)}%`;

/** "1.e4 Nf6 2.e5" — a move sequence with numbers. */
function formatMoves(moves: string[]): string {
  return moves.map((m, i) => (i % 2 === 0 ? `${i / 2 + 1}.${m}` : m)).join(' ');
}

export default function Scout() {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const selected = Number(params.get('id') ?? 0) || null;
  const select = (id: number | null) => setParams(id ? { id: String(id) } : {}, { replace: false });
  const { data: list } = useQuery({ queryKey: LIST_KEY, queryFn: () => api.get<{ opponents: Summary[]; max: number }>('/api/scout') });

  return (
    <div className="mx-auto max-w-7xl space-y-5">
      <header>
        <h1 className="page-h1 flex items-center gap-2">
          <ScanSearch className="h-6 w-6 text-gold-600" />
          {t('scout.title')}
        </h1>
        <p className="page-sub">{t('scout.subtitle')}</p>
      </header>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[320px_minmax(0,1fr)]">
        <div className="space-y-4">
          <ScoutForm onScouted={select} />
          <OpponentList items={list?.opponents ?? []} selected={selected} onSelect={select} />
        </div>
        <div className="min-w-0">
          {selected ? (
            <OpponentDetail key={selected} id={selected} onGone={() => select(null)} />
          ) : (
            <div className="card p-8 text-center text-sm text-chesscom-500">
              <ScanSearch className="mx-auto mb-3 h-8 w-8 text-chesscom-300" />
              {t('scout.empty')}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ---- Scouting someone --------------------------------------------------------

function ScoutForm({ onScouted }: { onScouted: (id: number) => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [site, setSite] = useState<Site>('chesscom');
  const [username, setUsername] = useState('');
  const [games, setGames] = useState(150);
  const create = useMutation({
    mutationFn: () => api.post<{ id: number; games: number }>('/api/scout', { site, username: username.trim(), games }),
    onSuccess: (r) => {
      setUsername('');
      void qc.invalidateQueries({ queryKey: LIST_KEY });
      void qc.invalidateQueries({ queryKey: ['scout-detail', r.id] });
      onScouted(r.id);
    },
  });
  const err = create.error as (Error & { data?: { games?: number } }) | null;

  return (
    <form
      className="card space-y-3 p-4"
      onSubmit={(e) => { e.preventDefault(); if (username.trim()) create.mutate(); }}
    >
      <div className="label">{t('scout.form.title')}</div>
      <div className="grid grid-cols-2 gap-2">
        {(['chesscom', 'lichess'] as const).map((s) => (
          <button key={s} type="button" onClick={() => setSite(s)} className={`btn text-sm ${site === s ? 'btn-primary' : 'btn-secondary'}`}>
            {s === 'chesscom' ? 'Chess.com' : 'Lichess'}
          </button>
        ))}
      </div>
      <input
        className="input w-full"
        value={username}
        onChange={(e) => setUsername(e.target.value)}
        placeholder={t('scout.form.username')}
        autoComplete="off"
        spellCheck={false}
        maxLength={40}
      />
      <label className="flex items-center justify-between gap-2 text-sm text-chesscom-600 dark:text-chesscom-300">
        {t('scout.form.games')}
        <select className="input w-24" value={games} onChange={(e) => setGames(Number(e.target.value))}>
          {[50, 100, 150, 200, 300].map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
      </label>
      <button type="submit" disabled={!username.trim() || create.isPending} className="btn-primary w-full">
        {create.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <ScanSearch className="h-4 w-4" />}
        {create.isPending ? t('scout.form.fetching') : t('scout.form.submit')}
      </button>
      {err && (
        <p className="text-sm text-move-mistake">
          {t(`scout.errors.${err.message}`, { defaultValue: t('scout.errors.upstream_error'), n: err.data?.games ?? 0 })}
        </p>
      )}
      <p className="text-xs text-chesscom-500">{t('scout.form.note')}</p>
    </form>
  );
}

function OpponentList({ items, selected, onSelect }: { items: Summary[]; selected: number | null; onSelect: (id: number | null) => void }) {
  const { t } = useTranslation();
  if (!items.length) return null;
  return (
    <div className="card divide-y divide-chesscom-100 p-0 dark:divide-chesscom-700">
      <div className="label px-4 py-3">{t('scout.list.title')}</div>
      {items.map((o) => (
        <button
          key={o.id}
          onClick={() => onSelect(o.id)}
          className={`flex w-full items-center gap-3 px-4 py-3 text-start transition-colors hover:bg-chesscom-50 dark:hover:bg-chesscom-800 ${selected === o.id ? 'bg-green-500/10' : ''}`}
        >
          <User className="h-4 w-4 shrink-0 text-chesscom-400" />
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-semibold">{o.username}</div>
            <div className="text-xs text-chesscom-500">
              {o.site === 'chesscom' ? 'Chess.com' : 'Lichess'} · {t('scout.list.games', { n: o.games })}
            </div>
          </div>
          {o.rating !== null && <span className="font-mono text-xs tabular-nums text-chesscom-500">{o.rating}</span>}
          {(o.prep_status === 'pending' || o.prep_status === 'running') && <Loader2 className="h-3.5 w-3.5 animate-spin text-chesscom-400" />}
        </button>
      ))}
    </div>
  );
}

// ---- One player --------------------------------------------------------------

type Tab = 'overview' | 'explorer' | 'prep';

function OpponentDetail({ id, onGone }: { id: number; onGone: () => void }) {
  const { t } = useTranslation();
  const nav = useNavigate();
  const qc = useQueryClient();
  const [tab, setTab] = useState<Tab>('overview');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const { data, isLoading, isError } = useQuery({
    queryKey: ['scout-detail', id],
    queryFn: () => api.get<Detail>(`/api/scout/${id}`),
    // Poll while the preparation is being built.
    refetchInterval: (q) => {
      const s = q.state.data?.opponent.prep_status;
      return s === 'pending' || s === 'running' ? 2000 : false;
    },
  });
  // The list's spinner should stop when the prep does.
  const status = data?.opponent.prep_status;
  useEffect(() => { void qc.invalidateQueries({ queryKey: LIST_KEY }); }, [status, qc]);

  const refresh = useMutation({
    mutationFn: () => api.post('/api/scout', { site: data!.opponent.site, username: data!.opponent.username, games: Math.max(50, data!.opponent.games) }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['scout-detail', id] }); void qc.invalidateQueries({ queryKey: LIST_KEY }); },
  });
  const remove = useMutation({
    mutationFn: () => api.del(`/api/scout/${id}`),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: LIST_KEY }); onGone(); },
  });

  if (isLoading) return <div className="card p-10 text-center text-sm text-chesscom-500">{t('common.loading')}</div>;
  if (isError || !data) return <div className="card p-10 text-center text-sm text-move-mistake">{t('scout.loadError')}</div>;
  const { opponent, profile } = data;
  const tabClass = (active: boolean) => `tab-pill flex items-center gap-1.5 ${active ? 'is-active' : ''}`;

  return (
    <div className="space-y-4">
      <div className="card flex flex-wrap items-center gap-4 p-4 sm:p-5">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-2">
            <h2 className="truncate text-xl font-bold">{opponent.username}</h2>
            <span className="badge bg-chesscom-100 text-chesscom-700 dark:bg-chesscom-700 dark:text-chesscom-200">
              {opponent.site === 'chesscom' ? 'Chess.com' : 'Lichess'}
            </span>
            {profile.rating !== null && <span className="font-mono text-sm tabular-nums text-chesscom-500">{profile.rating}</span>}
          </div>
          <div className="mt-1 text-xs text-chesscom-500">
            {t('scout.detail.basedOn', { n: opponent.games })}
            {profile.oldest && profile.newest && <> · {profile.oldest.slice(0, 10)} – {profile.newest.slice(0, 10)}</>}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <button onClick={() => nav(`/play?clone=${id}&color=white`)} className="btn-primary text-sm">
            <Swords className="h-4 w-4" /> {t('scout.detail.playWhite')}
          </button>
          <button onClick={() => nav(`/play?clone=${id}&color=black`)} className="btn-secondary text-sm">
            <Swords className="h-4 w-4" /> {t('scout.detail.playBlack')}
          </button>
          <button onClick={() => refresh.mutate()} disabled={refresh.isPending} className="btn-ghost text-sm" title={t('scout.detail.refresh')}>
            <RefreshCw className={`h-4 w-4 ${refresh.isPending ? 'animate-spin' : ''}`} />
          </button>
          {confirmDelete ? (
            <button onClick={() => remove.mutate()} className="btn-danger text-sm">{t('scout.detail.confirmDelete')}</button>
          ) : (
            <button onClick={() => setConfirmDelete(true)} className="btn-ghost text-sm" title={t('scout.detail.delete')}>
              <Trash2 className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      <div role="tablist" className="flex gap-1 border-b border-chesscom-200 dark:border-chesscom-700">
        <button role="tab" aria-selected={tab === 'overview'} onClick={() => setTab('overview')} className={tabClass(tab === 'overview')}>
          <User className="h-4 w-4" /> {t('scout.tabs.overview')}
        </button>
        <button role="tab" aria-selected={tab === 'explorer'} onClick={() => setTab('explorer')} className={tabClass(tab === 'explorer')}>
          <Compass className="h-4 w-4" /> {t('scout.tabs.explorer')}
        </button>
        <button role="tab" aria-selected={tab === 'prep'} onClick={() => setTab('prep')} className={tabClass(tab === 'prep')}>
          <Crosshair className="h-4 w-4" /> {t('scout.tabs.prep')}
          {(opponent.prep_status === 'pending' || opponent.prep_status === 'running') && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
        </button>
      </div>

      {tab === 'overview' && <Overview data={data} />}
      {tab === 'explorer' && <Explorer id={id} />}
      {tab === 'prep' && <PrepView data={data} />}
    </div>
  );
}

function RecordBar({ label, rec }: { label: string; rec: Record3 }) {
  const { t } = useTranslation();
  const w = (n: number) => (rec.games ? `${(n / rec.games) * 100}%` : '0%');
  return (
    <div>
      <div className="mb-1 flex items-baseline justify-between text-sm">
        <span className="font-medium">{label}</span>
        <span className="font-mono text-xs tabular-nums text-chesscom-500">
          {t('scout.overview.record', { w: rec.wins, d: rec.draws, l: rec.losses })}
        </span>
      </div>
      <div className="flex h-2 overflow-hidden rounded-full bg-chesscom-100 dark:bg-chesscom-700">
        <div className="bg-green-500" style={{ width: w(rec.wins) }} />
        <div className="bg-chesscom-400" style={{ width: w(rec.draws) }} />
        <div className="bg-move-mistake" style={{ width: w(rec.losses) }} />
      </div>
    </div>
  );
}

function MoveShares({ title, moves }: { title: string; moves: BookMove[] }) {
  const { t } = useTranslation();
  return (
    <div>
      <div className="mb-2 text-sm font-medium">{title}</div>
      {moves.length === 0 ? (
        <div className="text-xs text-chesscom-500">{t('scout.overview.noData')}</div>
      ) : (
        <div className="space-y-1.5">
          {moves.map((m) => (
            <div key={m.uci} className="flex items-center gap-2 text-sm">
              <span className="w-12 font-mono font-semibold">{m.san}</span>
              <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-chesscom-100 dark:bg-chesscom-700">
                <div className="h-full bg-gold-500" style={{ width: pct(m.share) }} />
              </div>
              <span className="w-10 text-end font-mono text-xs tabular-nums text-chesscom-500">{pct(m.share)}</span>
              <span className="w-24 text-end text-xs text-chesscom-500">{t('scout.overview.scores', { pct: pct(m.score) })}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function Overview({ data }: { data: Detail }) {
  const { t } = useTranslation();
  const { profile, repertoire, traits } = data;
  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
      <div className="card space-y-4 p-4 sm:p-5">
        <div className="label">{t('scout.overview.results')}</div>
        <RecordBar label={t('scout.overview.asWhite', { n: profile.asWhite.games })} rec={profile.asWhite} />
        <RecordBar label={t('scout.overview.asBlack', { n: profile.asBlack.games })} rec={profile.asBlack} />
      </div>

      <div className="card space-y-3 p-4 sm:p-5">
        <div className="label">{t('scout.overview.style')}</div>
        {traits.map((tr) => {
          const fmt = (x: number) => (tr.key === 'length' ? String(Math.round(x)) : pct(x));
          const diff = tr.baseline ? tr.value / tr.baseline : 1;
          const tone = diff > 1.25 ? 'text-gold-700 dark:text-gold-300' : diff < 0.75 ? 'text-sky-700 dark:text-sky-300' : 'text-chesscom-500';
          return (
            <div key={tr.key} className="flex items-baseline justify-between gap-3 text-sm">
              <span>{t(`scout.traits.${tr.key}`)}</span>
              <span className="whitespace-nowrap">
                <span className={`font-mono font-semibold tabular-nums ${tone}`}>{fmt(tr.value)}</span>
                <span className="ms-2 text-xs text-chesscom-500">{t('scout.overview.typical', { v: fmt(tr.baseline) })}</span>
              </span>
            </div>
          );
        })}
      </div>

      <div className="card space-y-4 p-4 sm:p-5 md:col-span-2">
        <div className="label">{t('scout.overview.repertoire')}</div>
        <div className="grid grid-cols-1 gap-5 md:grid-cols-3">
          <MoveShares title={t('scout.overview.firstMove')} moves={repertoire.white} />
          <MoveShares title={t('scout.overview.vsE4')} moves={repertoire.vsE4} />
          <MoveShares title={t('scout.overview.vsD4')} moves={repertoire.vsD4} />
        </div>
      </div>

      {profile.openings.length > 0 && (
        <div className="card p-4 sm:p-5 md:col-span-2">
          <div className="label mb-3">{t('scout.overview.openings')}</div>
          <div className="divide-y divide-chesscom-100 dark:divide-chesscom-700">
            {profile.openings.map((o) => (
              <div key={`${o.color}|${o.name}`} className="flex items-center gap-3 py-2 text-sm">
                <span className={`h-3 w-3 shrink-0 rounded-sm border border-chesscom-400 ${o.color === 'white' ? 'bg-white' : 'bg-chesscom-900'}`} />
                <span className="min-w-0 flex-1 truncate">{o.name}</span>
                <span className="font-mono text-xs tabular-nums text-chesscom-500">{t('scout.list.games', { n: o.games })}</span>
                <span className="w-24 text-end text-xs text-chesscom-500">{t('scout.overview.scores', { pct: pct(o.score) })}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ---- Walking their tree ------------------------------------------------------

function Explorer({ id }: { id: number }) {
  const { t } = useTranslation();
  const [color, setColor] = useState<Side>('white');
  const [moves, setMoves] = useState<string[]>([]);
  const { data, isFetching } = useQuery({
    queryKey: ['scout-pos', id, color, moves.join(',')],
    queryFn: () => api.get<Position>(`/api/scout/${id}/position?color=${color}&moves=${encodeURIComponent(moves.join(','))}`),
    placeholderData: (prev) => prev,
  });
  const fen = useMemo(() => {
    const c = new Chess();
    for (const m of moves) c.move(m);
    return c.fen();
  }, [moves]);
  const turn: Side = fen.split(' ')[1] === 'w' ? 'white' : 'black';

  function play(uci: string) {
    const c = new Chess(fen);
    try {
      const m = c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci.slice(4) || undefined });
      setMoves((ms) => [...ms, m.san]);
    } catch { /* the board only offers legal moves */ }
  }

  const replies = data && data.fen.split(' ')[0] === fen.split(' ')[0] ? data.replies : [];
  const arrows = replies.slice(0, 3).map((r, i) => ({
    orig: r.uci.slice(0, 2) as never, dest: r.uci.slice(2, 4) as never, brush: i === 0 ? (data?.their_turn ? 'red' : 'blue') : 'paleGrey',
  }));

  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
      <div className="space-y-2">
        <ChessBoard fen={fen} orientation={color} movable turnColor={turn} onMove={play} arrows={arrows} resetKey={moves.length} />
        <div className="flex gap-2">
          <button onClick={() => setMoves((m) => m.slice(0, -1))} disabled={!moves.length} className="btn-secondary flex-1 text-sm">
            <ArrowLeft className="h-4 w-4" /> {t('scout.explorer.back')}
          </button>
          <button onClick={() => setMoves([])} disabled={!moves.length} className="btn-secondary flex-1 text-sm">
            <RotateCcw className="h-4 w-4" /> {t('scout.explorer.reset')}
          </button>
        </div>
      </div>

      <div className="card space-y-3 p-4">
        <div className="grid grid-cols-2 gap-2">
          {(['white', 'black'] as const).map((c) => (
            <button key={c} onClick={() => { setColor(c); setMoves([]); }} className={`btn text-sm ${color === c ? 'btn-primary' : 'btn-secondary'}`}>
              {t(c === 'white' ? 'scout.explorer.youWhite' : 'scout.explorer.youBlack')}
            </button>
          ))}
        </div>
        <div className="min-h-[1.25rem] font-mono text-xs text-chesscom-500">{moves.length ? formatMoves(moves) : t('scout.explorer.start')}</div>
        {data?.opening && <div className="text-sm font-medium">{data.opening.name}</div>}
        <div className="flex items-center gap-2 text-sm font-medium">
          {data?.their_turn ? t('scout.explorer.theyPlay') : t('scout.explorer.theyFaced')}
          {isFetching && <Loader2 className="h-3.5 w-3.5 animate-spin text-chesscom-400" />}
        </div>
        {replies.length === 0 ? (
          <p className="text-sm text-chesscom-500">{t('scout.explorer.outOfBook')}</p>
        ) : (
          <div className="space-y-1">
            {replies.map((r) => (
              <button key={r.uci} onClick={() => setMoves((m) => [...m, r.san])}
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-chesscom-50 dark:hover:bg-chesscom-800">
                <span className="w-14 text-start font-mono font-semibold">{r.san}</span>
                <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-chesscom-100 dark:bg-chesscom-700">
                  <div className="h-full bg-gold-500" style={{ width: pct(r.share) }} />
                </div>
                <span className="w-14 text-end font-mono text-xs tabular-nums text-chesscom-500">{r.games}</span>
                <span className="w-24 text-end text-xs text-chesscom-500">{t('scout.overview.scores', { pct: pct(r.score) })}</span>
              </button>
            ))}
          </div>
        )}
        <p className="text-xs text-chesscom-500">{t('scout.explorer.note')}</p>
      </div>
    </div>
  );
}

// ---- Preparation -------------------------------------------------------------

function PrepView({ data }: { data: Detail }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { opponent, prep } = data;
  const [color, setColor] = useState<Side>(() => prep?.sides[0]?.color ?? 'white');
  const [drill, setDrill] = useState<DrillLine | null>(null);
  const retry = useMutation({
    mutationFn: () => api.post(`/api/scout/${opponent.id}/prep`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['scout-detail', opponent.id] }),
  });

  if (drill) return <LineDrill line={drill} onExit={() => setDrill(null)} />;

  const working = opponent.prep_status === 'pending' || opponent.prep_status === 'running';
  const progress = opponent.progress;

  return (
    <div className="space-y-4">
      {working && (
        <div className="card space-y-2 p-4">
          <div className="flex items-center gap-2 text-sm font-medium">
            <Loader2 className="h-4 w-4 animate-spin" />
            {progress?.state === 'queued'
              ? t('scout.prep.queued', { n: progress.position })
              : t('scout.prep.running')}
          </div>
          {progress?.state === 'running' && (
            <div className="h-1.5 overflow-hidden rounded-full bg-chesscom-100 dark:bg-chesscom-700">
              <div className="h-full bg-green-500 transition-all" style={{ width: pct(progress.done / Math.max(1, progress.total)) }} />
            </div>
          )}
          <p className="text-xs text-chesscom-500">{t('scout.prep.runningNote')}</p>
        </div>
      )}
      {opponent.prep_status === 'error' && (
        <div className="card flex flex-wrap items-center gap-3 p-4 text-sm">
          <AlertTriangle className="h-4 w-4 text-move-mistake" />
          <span className="flex-1">{t('scout.prep.failed')}</span>
          <button onClick={() => retry.mutate()} className="btn-secondary text-sm"><RefreshCw className="h-4 w-4" /> {t('scout.prep.retry')}</button>
        </div>
      )}
      {prep && prep.sides.length === 0 && (
        <div className="card p-6 text-center text-sm text-chesscom-500">{t('scout.prep.nothing')}</div>
      )}
      {prep && prep.sides.length > 0 && (
        <>
          <div className="grid grid-cols-2 gap-2 sm:w-96">
            {prep.sides.map((s) => (
              <button key={s.color} onClick={() => setColor(s.color)} className={`btn text-sm ${color === s.color ? 'btn-primary' : 'btn-secondary'}`}>
                {t(s.color === 'white' ? 'scout.explorer.youWhite' : 'scout.explorer.youBlack')}
              </button>
            ))}
          </div>
          {prep.sides.filter((s) => s.color === color).map((side) => (
            <PrepSideView key={side.color} side={side} name={opponent.username} onDrill={setDrill} />
          ))}
        </>
      )}
    </div>
  );
}

function PrepSideView({ side, name, onDrill }: { side: PrepSide; name: string; onDrill: (l: DrillLine) => void }) {
  const { t } = useTranslation();
  const toDrill = (l: PrepLine): DrillLine => ({
    name: t('scout.prep.drillName', { line: l.name, name }),
    color: l.color,
    moves: l.moves,
    branches: l.branches.map((b) => ({ at: b.at, moves: b.moves, games: b.games })),
  });
  return (
    <div className="space-y-4">
      <p className="text-xs text-chesscom-500">{t('scout.prep.basedOn', { n: side.games })}</p>

      <section className="card space-y-3 p-4 sm:p-5">
        <div className="label flex items-center gap-2"><Crosshair className="h-4 w-4" /> {t('scout.prep.weaknesses')}</div>
        {side.weaknesses.length === 0 ? (
          <p className="text-sm text-chesscom-500">{t('scout.prep.noWeaknesses')}</p>
        ) : side.weaknesses.map((w, i) => (
          <div key={i} className="rounded-md border border-chesscom-200 p-3 text-sm dark:border-chesscom-700">
            {w.moves.length > 0 && <div className="font-mono text-xs text-chesscom-500">{formatMoves(w.moves)}</div>}
            <div className="mt-1">
              {t('scout.prep.theyPlay', { move: moveLabel([...w.moves, w.their_san], w.moves.length), games: w.games, pct: pct(w.share) })}
              {' '}<span className="font-mono text-xs text-move-mistake">−{(w.cp_loss / 100).toFixed(1)}</span>
            </div>
            {w.punish_san && (
              <div className="mt-1 font-medium text-green-700 dark:text-green-400">
                {t('scout.prep.punish', { move: moveLabel([...w.moves, w.their_san, w.punish_san], w.moves.length + 1) })}
                {w.punish_line.length > 1 && (
                  <span className="ms-2 font-mono text-xs font-normal text-chesscom-500">{w.punish_line.join(' ')}</span>
                )}
              </div>
            )}
          </div>
        ))}
      </section>

      <section className="card space-y-3 p-4 sm:p-5">
        <div className="label flex items-center gap-2"><Shield className="h-4 w-4" /> {t('scout.prep.weapons')}</div>
        {side.weapons.length === 0 ? (
          <p className="text-sm text-chesscom-500">{t('scout.prep.noWeapons')}</p>
        ) : side.weapons.map((w, i) => (
          <div key={i} className="rounded-md border border-chesscom-200 p-3 text-sm dark:border-chesscom-700">
            {w.moves.length > 0 && <div className="font-mono text-xs text-chesscom-500">{formatMoves(w.moves)}</div>}
            <div className="mt-1">
              {t('scout.prep.weapon', { move: moveLabel([...w.moves, w.their_san], w.moves.length), games: w.games, pct: pct(w.score) })}
            </div>
            {w.answer_san && (
              <div className="mt-1 text-chesscom-600 dark:text-chesscom-300">
                {t('scout.prep.answer', { move: moveLabel([...w.moves, w.their_san, w.answer_san], w.moves.length + 1) })}
              </div>
            )}
          </div>
        ))}
      </section>

      <section className="card space-y-3 p-4 sm:p-5">
        <div className="label flex items-center gap-2"><GraduationCap className="h-4 w-4" /> {t('scout.prep.lines')}</div>
        <p className="text-xs text-chesscom-500">{t('scout.prep.linesNote')}</p>
        {side.lines.length === 0 ? (
          <p className="text-sm text-chesscom-500">{t('scout.prep.noLines')}</p>
        ) : side.lines.map((l, i) => (
          <div key={i} className="flex flex-wrap items-center gap-3 rounded-md border border-chesscom-200 p-3 dark:border-chesscom-700">
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium">{l.name}</div>
              <div className="mt-0.5 font-mono text-xs text-chesscom-500">{formatMoves(l.moves)}</div>
              <div className="mt-0.5 text-xs text-chesscom-500">
                {t('scout.prep.lineMeta', { games: l.games, branches: l.branches.length })}
              </div>
            </div>
            <button onClick={() => onDrill(toDrill(l))} className="btn-primary text-sm">
              <GraduationCap className="h-4 w-4" /> {t('scout.prep.drill')}
            </button>
          </div>
        ))}
      </section>
    </div>
  );
}
