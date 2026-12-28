import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { CheckCircle2, Coins, Loader2, Save } from 'lucide-react';
import { api } from '../../api';

interface Totals { calls: number; input_tokens: number; output_tokens: number; cost_usd: number; unpriced_calls: number }
interface Price { in: number; out: number; from?: string }
export interface UsageResponse {
  summary: {
    windows: Record<'today' | 'last_7_days' | 'month_to_date' | 'last_30_days' | 'all_time', Totals>;
    by_purpose: Array<Totals & { purpose: string }>;
    by_model: Array<Totals & { provider: string; model: string }>;
    by_user: Array<Totals & { user_id: number | null; username: string | null }>;
    daily: Array<Totals & { day: string }>;
    since: string | null;
  };
  prices: { defaults: Record<string, Price[]>; overrides: Record<string, Price> };
  current: { provider: string; model: string; price: Price | null };
}

const WINDOWS = ['today', 'last_7_days', 'month_to_date', 'last_30_days', 'all_time'] as const;
const PURPOSES = ['coach_auto', 'coach_explain', 'hint', 'review', 'model_test', 'other'];

/** Dollars with enough precision that a cent-sized month still reads as money. */
export function formatUsd(v: number): string {
  if (v === 0) return '$0.00';
  if (v < 0.01) return `$${v.toFixed(4)}`;
  if (v < 10) return `$${v.toFixed(3)}`;
  return `$${v.toFixed(2)}`;
}
const fmtInt = (n: number) => n.toLocaleString();
/** 111,516 → "112K": token counts are for scale, not accounting, and must fit a tile. */
const fmtCompact = (n: number) => new Intl.NumberFormat(undefined, { notation: 'compact', maximumSignificantDigits: 3 }).format(n);
const today = () => new Date().toISOString().slice(0, 10);
function defaultPriceToday(steps: Price[] | undefined): Price | undefined {
  let cur: Price | undefined;
  for (const p of steps ?? []) if (!p.from || p.from <= today()) cur = p;
  return cur;
}

/** Admin → System: what the AI coach has cost, by period, feature, model and user. */
export default function LlmUsage() {
  const { t } = useTranslation();
  const [data, setData] = useState<UsageResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Price overrides being edited: model → { in, out } as typed strings.
  const [draft, setDraft] = useState<Record<string, { in: string; out: string }>>({});
  const [newModel, setNewModel] = useState('');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  function load() {
    return api.get<UsageResponse>('/api/admin/llm-usage').then((d) => {
      // A server from before this panel (or a proxy error page) answers with
      // something else; say so instead of rendering half a panel.
      if (!d?.summary?.windows || !d.prices) throw new Error(t('admin.usage.unavailable'));
      setData(d);
      setError(null);
      setDraft(Object.fromEntries(Object.entries(d.prices.overrides).map(([m, p]) => [m, { in: String(p.in), out: String(p.out) }])));
    }).catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }
  useEffect(() => { void load(); }, []);

  async function savePrices() {
    const prices: Record<string, { in: number; out: number }> = {};
    for (const [m, p] of Object.entries(draft)) {
      if (p.in.trim() === '' && p.out.trim() === '') continue; // blank row = use the default
      const pin = Number(p.in), pout = Number(p.out);
      if (!Number.isFinite(pin) || !Number.isFinite(pout) || pin < 0 || pout < 0) { setError(t('admin.usage.badPrice', { model: m })); return; }
      prices[m] = { in: pin, out: pout };
    }
    setSaving(true);
    try {
      await api.post('/api/admin/llm-prices', { prices });
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally { setSaving(false); }
  }

  const s = data?.summary;
  // Every model worth pricing: the built-ins, any override, the one in use, and any that was called.
  const priceModels = data ? [...new Set([
    ...Object.keys(data.prices.defaults),
    ...Object.keys(draft),
    ...(data.current.model ? [data.current.model] : []),
    ...data.summary.by_model.filter((m) => m.provider === 'gemini' || m.provider === 'deepseek' || m.provider === 'openrouter' || m.provider === 'trustedrouter').map((m) => m.model),
  ])].sort() : [];

  const purposeLabel = (p: string) => (PURPOSES.includes(p) ? t(`admin.usage.purpose.${p}`) : p);
  const costCell = (r: Totals) => (
    <span className="font-mono">
      {formatUsd(r.cost_usd)}
      {r.unpriced_calls > 0 && <span className="text-amber-600" title={t('admin.usage.unpricedHint', { count: r.unpriced_calls })}> *</span>}
    </span>
  );

  return (
    <section className="card overflow-hidden" aria-labelledby="llm-usage-title">
      <div className="flex items-center gap-3 border-b border-ink-100 bg-ink-50/60 px-5 py-3 dark:border-ink-700 dark:bg-ink-900/40">
        <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-600">
          <Coins className="h-4 w-4" />
        </div>
        <div className="flex-1">
          <h2 id="llm-usage-title" className="font-semibold">{t('admin.usage.title')}</h2>
          <p className="text-xs text-ink-500">{t('admin.usage.desc')}</p>
        </div>
        <button onClick={() => void load()} className="text-xs text-ink-500 hover:text-ink-700 dark:hover:text-ink-200">{t('admin.refresh')}</button>
      </div>

      <div className="space-y-5 p-5">
        {error && <p className="text-sm text-bad">{error}</p>}
        {!data && !error && <p className="flex items-center gap-2 text-sm text-ink-500"><Loader2 className="h-4 w-4 animate-spin" />{t('admin.usage.loading')}</p>}

        {s && data && (<>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
            {WINDOWS.map((w) => (
              <div key={w} className="rounded-xl border border-ink-200 p-3 dark:border-ink-700" data-testid={`usage-${w}`}>
                <div className="text-[11px] font-semibold uppercase tracking-wide text-ink-500">{t(`admin.usage.window.${w}`)}</div>
                <div className="mt-1 text-lg font-bold">{costCell(s.windows[w])}</div>
                <div className="text-xs text-ink-500">{t('admin.usage.calls', { count: s.windows[w].calls })}</div>
                <div className="text-[11px] text-ink-400"><span title={t('admin.usage.tokensInOut', { input: fmtInt(s.windows[w].input_tokens), output: fmtInt(s.windows[w].output_tokens) })}>
                  {t('admin.usage.tokensInOut', { input: fmtCompact(s.windows[w].input_tokens), output: fmtCompact(s.windows[w].output_tokens) })}
                </span></div>
              </div>
            ))}
          </div>

          <p className="text-xs text-ink-500">
            {data.current.model && (data.current.price
              ? t('admin.usage.currentPrice', { model: data.current.model, in: data.current.price.in, out: data.current.price.out })
              : t('admin.usage.currentUnpriced', { model: data.current.model }))}
            {' '}{t('admin.usage.estimateNote')}
            {s.since && <> {t('admin.usage.since', { date: s.since.slice(0, 10) })}</>}
          </p>

          {s.windows.all_time.calls === 0 ? (
            <p className="text-sm text-ink-500">{t('admin.usage.none')}</p>
          ) : (
            <div className="grid gap-4 md:grid-cols-2">
              <UsageTable title={t('admin.usage.byPurpose')} rows={s.by_purpose.map((r) => ({ key: r.purpose, label: purposeLabel(r.purpose), r }))} costCell={costCell} />
              <UsageTable title={t('admin.usage.byModel')} rows={s.by_model.map((r) => ({ key: `${r.provider}/${r.model}`, label: r.model, r }))} costCell={costCell} />
              <UsageTable title={t('admin.usage.byUser')} rows={s.by_user.map((r) => ({ key: String(r.user_id), label: r.username ?? t('admin.usage.noUser'), r }))} costCell={costCell} />
            </div>
          )}

          {s.windows.all_time.calls > 0 && (
            <div>
              <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-ink-500">{t('admin.usage.byDay')}</h3>
              <DailyChart daily={s.daily} />
              <details className="mt-2 text-xs">
                <summary className="cursor-pointer text-ink-500">{t('admin.usage.dailyTable')}</summary>
                <div className="mt-1"><UsageTable title="" rows={[...s.daily].reverse().map((r) => ({ key: r.day, label: r.day, r }))} costCell={costCell} /></div>
              </details>
            </div>
          )}

          <details className="rounded-xl border border-ink-200 p-3 text-sm dark:border-ink-700">
            <summary className="cursor-pointer font-medium">{t('admin.usage.prices')}</summary>
            <p className="mt-2 text-xs text-ink-500">{t('admin.usage.pricesDesc')}</p>
            <table className="mt-2 w-full text-xs">
              <thead>
                <tr className="text-left text-ink-500">
                  <th className="py-1">{t('admin.colModel')}</th>
                  <th className="py-1">{t('admin.usage.defaultPrice')}</th>
                  <th className="py-1">{t('admin.usage.inPrice')}</th>
                  <th className="py-1">{t('admin.usage.outPrice')}</th>
                </tr>
              </thead>
              <tbody>
                {priceModels.map((m) => {
                  const def = defaultPriceToday(data.prices.defaults[m]);
                  const d = draft[m] ?? { in: '', out: '' };
                  const set = (k: 'in' | 'out', v: string) => setDraft((cur) => ({ ...cur, [m]: { ...d, [k]: v } }));
                  return (
                    <tr key={m} className="border-t border-ink-100 dark:border-ink-800">
                      <td className="py-1 font-mono">{m}</td>
                      <td className="py-1 font-mono text-ink-500">{def ? `$${def.in} / $${def.out}` : '—'}</td>
                      <td className="py-1"><input aria-label={`${m} ${t('admin.usage.inPrice')}`} className="input h-7 w-20 py-0 text-xs" inputMode="decimal" value={d.in} placeholder={def ? String(def.in) : ''} onChange={(e) => set('in', e.target.value)} /></td>
                      <td className="py-1"><input aria-label={`${m} ${t('admin.usage.outPrice')}`} className="input h-7 w-20 py-0 text-xs" inputMode="decimal" value={d.out} placeholder={def ? String(def.out) : ''} onChange={(e) => set('out', e.target.value)} /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <input className="input h-8 w-56 text-xs" value={newModel} placeholder={t('admin.usage.addModel')} onChange={(e) => setNewModel(e.target.value)} />
              <button
                className="btn-secondary h-8 text-xs"
                disabled={!newModel.trim()}
                onClick={() => { setDraft((cur) => ({ ...cur, [newModel.trim()]: cur[newModel.trim()] ?? { in: '', out: '' } })); setNewModel(''); }}
              >{t('admin.usage.add')}</button>
              <button className="btn-primary ml-auto h-8 text-xs" disabled={saving} onClick={() => void savePrices()}>
                {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : saved ? <CheckCircle2 className="h-3.5 w-3.5" /> : <Save className="h-3.5 w-3.5" />}
                {saved ? t('admin.usage.saved') : t('admin.usage.savePrices')}
              </button>
            </div>
          </details>
        </>)}
      </div>
    </section>
  );
}

function UsageTable({ title, rows, costCell }: {
  title: string;
  rows: Array<{ key: string; label: string; r: Totals }>;
  costCell: (r: Totals) => ReactNode;
}) {
  const { t } = useTranslation();
  if (!rows.length) return null;
  return (
    <div>
      {title && <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-ink-500">{title}</h3>}
      <table className="w-full text-xs">
        <tbody>
          {rows.map(({ key, label, r }) => (
            <tr key={key} className="border-t border-ink-100 dark:border-ink-800">
              <td className="py-1 pr-2">{label}</td>
              <td className="py-1 pr-2 text-right text-ink-500">{t('admin.usage.calls', { count: r.calls })}</td>
              <td className="py-1 text-right">{costCell(r)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Last 30 UTC days as bars of cost, days without calls included as empty
 *  slots so the time axis stays even. One series, so no legend: the heading
 *  names it. Each column is the full chart height so the hit target is bigger
 *  than a short bar; hover or keyboard focus shows that day's figures. */
function DailyChart({ daily }: { daily: Array<Totals & { day: string }> }) {
  const { t } = useTranslation();
  const byDay = new Map(daily.map((d) => [d.day, d]));
  const days: Array<{ day: string; r: Totals }> = [];
  const now = Date.now();
  for (let i = 29; i >= 0; i--) {
    const day = new Date(now - i * 86_400_000).toISOString().slice(0, 10);
    days.push({ day, r: byDay.get(day) ?? { calls: 0, input_tokens: 0, output_tokens: 0, cost_usd: 0, unpriced_calls: 0 } });
  }
  const max = Math.max(...days.map((d) => d.r.cost_usd), 0);
  const [active, setActive] = useState<number | null>(null);
  const shown = days[active ?? days.length - 1]!;
  const describe = (d: { day: string; r: Totals }) => `${d.day} · ${t('admin.usage.calls', { count: d.r.calls })} · ${formatUsd(d.r.cost_usd)}`;
  return (
    <div>
      <p className="mb-1 h-4 font-mono text-xs text-ink-700 dark:text-ink-200" aria-live="polite">{describe(shown)}</p>
      <div className="flex h-20 items-end gap-[2px] border-b border-ink-200 dark:border-ink-700" onMouseLeave={() => setActive(null)}>
        {days.map((d, i) => (
          <div
            key={d.day}
            tabIndex={0}
            role="img"
            aria-label={describe(d)}
            data-testid="usage-day"
            className="flex h-full flex-1 cursor-default items-end outline-none focus-visible:ring-2 focus-visible:ring-accent-500"
            onMouseEnter={() => setActive(i)}
            onFocus={() => setActive(i)}
            onBlur={() => setActive(null)}
          >
            <div
              className={`w-full rounded-t ${d.r.calls ? (active === i ? 'bg-emerald-600 dark:bg-emerald-300' : 'bg-emerald-500 dark:bg-emerald-400') : 'bg-ink-200 dark:bg-ink-700'}`}
              style={{ height: d.r.calls && max > 0 ? `${Math.max(4, (d.r.cost_usd / max) * 100)}%` : '2px' }}
            />
          </div>
        ))}
      </div>
      <div className="mt-1 flex justify-between text-[11px] text-ink-400">
        <span>{days[0]!.day}</span>
        <span>{days[days.length - 1]!.day}</span>
      </div>
    </div>
  );
}
