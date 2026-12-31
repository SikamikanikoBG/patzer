import { useEffect, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Bot, ChevronDown, Crown } from 'lucide-react';
import { api } from '../api';
import { BOT_GROUPS, BOTS, ENGINE_LEVELS, findBot, type BotPlayer, type BotRecord } from '../lib/bots';

/** A bot's face on its coloured tile; the plain engine gets a robot. */
export function BotFace({ bot, className = '' }: { bot: BotPlayer | null; className?: string }) {
  return bot
    ? <span aria-hidden className={`flex items-center justify-center rounded leading-none ${className}`} style={{ background: `linear-gradient(160deg, ${bot.color}, color-mix(in srgb, ${bot.color} 60%, #262421))` }}>{bot.face}</span>
    : <span aria-hidden className={`flex items-center justify-center rounded bg-black/10 text-[#5b9ec7] dark:bg-black/30 dark:text-[#8fc7f0] ${className}`}><Bot className="h-[62%] w-[62%]" /></span>;
}

/** The crowns of your best win against a bot (3 clean, 2 with hints, 1 from a position). */
function Crowns({ crowns }: { crowns: number }) {
  if (crowns <= 0) return null;
  return (
    <span aria-hidden className="inline-flex items-center gap-0.5 align-middle">
      {Array.from({ length: crowns }, (_, i) => (
        <Crown key={i} className="h-3 w-3 text-amber-400" fill="currentColor" />
      ))}
    </span>
  );
}

/** Who you play: the chosen bot with a line of their own, and everyone else in
 *  groups that open. The last group is the plain engine at seven strengths.
 *  Each bot carries the crowns of your best win against it (chess/botRecords.ts). */
export default function BotPicker({ value, onPick }: { value: string; onPick: (id: string) => void }) {
  const { t } = useTranslation();
  const bot = findBot(value);
  const [open, setOpen] = useState<string | null>(bot ? bot.group : 'engine');
  const [records, setRecords] = useState<Record<string, BotRecord>>({});
  useEffect(() => {
    let alive = true;
    api.get<{ records: Record<string, BotRecord> }>('/api/bots/records')
      .then((r) => { if (alive) setRecords(r.records ?? {}); })
      .catch(() => { /* not signed in yet: nothing to show */ });
    return () => { alive = false; };
  }, []);
  const record = bot ? records[bot.id] : undefined;
  /** The record as plain text for tooltips; the <w>/<l> tags are only for the coloured line. */
  const recordText = (rec: BotRecord) => t('play.bots.record', { wins: rec.wins, draws: rec.draws, losses: rec.losses }).replace(/<\/?[wl]>/g, '');
  /** The tooltip for a bot tile: name, crowns and record once it has one. */
  const titleFor = (b: BotPlayer): string => {
    const rec = records[b.id];
    if (!rec) return b.name;
    const crowns = rec.crowns > 0 ? ` · ${t('play.bots.crowns', { n: rec.crowns })}` : '';
    return `${b.name}${crowns} · ${recordText(rec)}`;
  };
  const groups = [
    ...BOT_GROUPS.map((id) => ({ id: id as string, name: t(`play.diff.${id}`), count: BOTS.filter((b) => b.group === id).length, face: BOTS.find((b) => b.group === id)! as BotPlayer | null })),
    { id: 'engine', name: 'Stockfish', count: ENGINE_LEVELS.length, face: null },
  ];
  return (
    <div>
      <div className="flex items-end gap-3">
        <BotFace bot={bot} className="h-24 w-24 shrink-0 text-6xl" />
        <div className="relative mb-3 min-w-0 flex-1 rounded-lg bg-white px-4 py-3 text-[15px] font-medium text-[#312e2b] ring-1 ring-black/10">
          <span aria-hidden className="absolute -start-1.5 bottom-4 h-3 w-3 rotate-45 bg-white" />
          {bot ? t(`play.bots.says.${bot.style}`) : t(`play.diffDesc.${value}`)}
        </div>
      </div>
      <div className="mt-2 flex items-baseline gap-2">
        <span className="font-display text-lg font-extrabold">{bot ? bot.name : `Stockfish · ${t(`play.diff.${value}`)}`}</span>
        {bot && <span className="text-chesscom-500">{bot.rating}</span>}
        {record && (
          <span className="ms-auto flex items-center gap-1.5 text-xs text-chesscom-500">
            <Crowns crowns={record.crowns} />
            <span>
              <Trans i18nKey="play.bots.record" values={{ wins: record.wins, draws: record.draws, losses: record.losses }}
                components={{ w: <span className="text-green-600 dark:text-green-400" />, l: <span className="text-red-600 dark:text-red-400" /> }} />
            </span>
          </span>
        )}
      </div>

      <div className="mt-3 space-y-2">
        {groups.map((g) => (
          <div key={g.id} className="overflow-hidden rounded-md bg-chesscom-100 dark:bg-white/[0.06]">
            <button type="button" onClick={() => setOpen(open === g.id ? null : g.id)} aria-expanded={open === g.id}
              className="flex w-full items-center gap-3 px-3 py-2 text-start hover:bg-black/5 dark:hover:bg-white/5">
              <BotFace bot={g.face} className="h-10 w-10 shrink-0 text-2xl" />
              <span className="min-w-0 flex-1 truncate text-base font-bold">{g.name}</span>
              <span className="text-sm text-chesscom-500">{t('play.bots.count', { n: g.count })}</span>
              <ChevronDown className={`h-4 w-4 shrink-0 text-chesscom-500 transition-transform ${open === g.id ? 'rotate-180' : ''}`} />
            </button>
            {open === g.id && (
              <div className="grid grid-cols-3 gap-2 p-3 pt-1 sm:grid-cols-4">
                {g.id === 'engine'
                  ? ENGINE_LEVELS.map((d) => (
                    <PickTile key={d} selected={value === d} onPick={() => onPick(d)} label={t(`play.diff.${d}`)}>
                      <BotFace bot={null} className="h-14 w-full" />
                    </PickTile>
                  ))
                  : BOTS.filter((b) => b.group === g.id).map((b) => (
                    <PickTile key={b.id} selected={value === b.id} onPick={() => onPick(b.id)} label={b.name} titleText={titleFor(b)} sub={b.rating} crowns={records[b.id]?.crowns ?? 0}>
                      <BotFace bot={b} className="h-14 w-full text-4xl" />
                    </PickTile>
                  ))}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

function PickTile({ selected, onPick, label, titleText, sub, crowns = 0, children }: { selected: boolean; onPick: () => void; label: string; titleText?: string; sub?: number; crowns?: number; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onPick} aria-pressed={selected} aria-label={label} title={titleText ?? label}
      className={`min-w-0 self-start rounded-md border-2 p-0.5 text-center transition-colors ${selected ? 'border-green-400' : 'border-transparent hover:border-chesscom-300 dark:hover:border-white/30'}`}>
      {children}
      {crowns > 0 && <span className="mt-0.5 block"><Crowns crowns={crowns} /></span>}
      <span className="mt-1 block truncate text-xs font-semibold">{label}</span>
      {sub !== undefined && <span className="block text-[11px] leading-tight text-chesscom-500">{sub}</span>}
    </button>
  );
}
