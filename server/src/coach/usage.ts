import { db, getSetting, setSetting } from '../db.js';
import type { LlmProvider } from './llm.js';

// What the coach costs. Every LLM call records the tokens the provider says it
// used, and what that would cost at the model's price on the day of the call.
// The cost is frozen into the row: a later price change (or a model whose
// introductory price ends) doesn't rewrite what earlier calls cost.
//
// The figure is an estimate at the provider's *paid* rates. A Gemini key on
// Google's free tier pays nothing for the same calls, and only Google's own
// billing page knows which tier a key is on.

/** Which feature made the call — the breakdown an operator actually needs. */
export type LlmPurpose = 'coach_auto' | 'coach_explain' | 'coach_followup' | 'hint' | 'review' | 'model_test' | 'other';

export interface LlmUsage {
  /** Prompt (input) tokens. */
  inputTokens: number;
  /** Tokens billed as output: the answer plus any hidden thinking. */
  outputTokens: number;
  /** USD the provider says it charged (OpenRouter's `usage.cost`,
   *  TrustedRouter's `usage.total_cost_microdollars`), when it says. */
  costUsd?: number;
}

/** USD per million tokens. `from` (YYYY-MM-DD, inclusive) dates a price change. */
export interface Price { in: number; out: number; from?: string }

// Google AI Studio paid-tier prices (https://ai.google.dev/gemini-api/docs/pricing),
// checked 2026-11-29. Thinking tokens are billed at the output rate. An entry
// with several prices switches on each `from` date, so an introductory price
// ending doesn't need a release. Admins can override or add models in
// Admin → System (setting `llm_prices`).
export const DEFAULT_PRICES: Record<string, Price[]> = {
  'gemini-4-hydrogen': [{ in: 1.5, out: 7.5 }],
  'gemini-3.8-flash': [{ in: 0.75, out: 3.75 }, { from: '2027-01-01', in: 1.5, out: 7.5 }],
  'gemini-3.5-flash-lite': [{ in: 0.3, out: 2.5 }],
  'gemini-4-carbon': [{ in: 2, out: 10 }, { from: '2026-12-01', in: 4, out: 20 }],
  'gemini-4-neon': [{ in: 3, out: 15 }],
  // OpenRouter ids (https://openrouter.ai/api/v1/models, checked 2026-11-29).
  // OpenRouter reports what each call cost, which wins over these; they cover
  // a reply that leaves the cost out.
  'openai/gpt-6.2-sol': [{ in: 2, out: 10 }],
  'meta/muse-ember': [{ in: 0.1, out: 0.5 }],
};

// Ollama, vLLM and LM Studio run on hardware the operator already owns.
const FREE_PROVIDERS: ReadonlySet<LlmProvider> = new Set(['ollama', 'vllm', 'lmstudio']);

db.exec(`CREATE TABLE IF NOT EXISTS llm_usage (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  purpose TEXT NOT NULL,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  input_tokens INTEGER NOT NULL,
  output_tokens INTEGER NOT NULL,
  cost_usd REAL
)`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_llm_usage_created ON llm_usage(created_at)`);
// Thirteen months covers "this month last year" and keeps the table small.
db.prepare(`DELETE FROM llm_usage WHERE created_at < datetime('now','-400 days')`).run();

/** Admin overrides, `{ model: { in, out } }`. Bad JSON is ignored, not fatal. */
export function priceOverrides(): Record<string, Price> {
  const raw = getSetting('llm_prices');
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: Record<string, Price> = {};
    for (const [model, p] of Object.entries(parsed)) {
      const v = p as { in?: unknown; out?: unknown };
      if (typeof v?.in === 'number' && typeof v?.out === 'number' && v.in >= 0 && v.out >= 0) out[model] = { in: v.in, out: v.out };
    }
    return out;
  } catch {
    return {};
  }
}

export function setPriceOverrides(prices: Record<string, { in: number; out: number }>): void {
  setSetting('llm_prices', JSON.stringify(prices));
}

/** Gemini sometimes answers with `models/…`; prices are keyed by the bare id. */
const bareModel = (m: string) => m.replace(/^models\//, '');

/** Longest key that is the model id or a prefix of it at a `-` boundary, so a
 *  dated variant (`gemini-3.8-flash-preview-11-2026`) takes its family's price. */
function lookup<T>(table: Record<string, T>, model: string): T | undefined {
  if (model in table) return table[model];
  let best: string | undefined;
  for (const key of Object.keys(table)) {
    if (model.startsWith(`${key}-`) && (!best || key.length > best.length)) best = key;
  }
  return best ? table[best] : undefined;
}

/** The price in force for `model` on `day` (YYYY-MM-DD), or null if unknown. */
export function priceFor(provider: LlmProvider, model: string, day = new Date().toISOString().slice(0, 10)): Price | null {
  if (FREE_PROVIDERS.has(provider)) return { in: 0, out: 0 };
  const m = bareModel(model);
  const override = lookup(priceOverrides(), m);
  if (override) return override;
  const steps = lookup(DEFAULT_PRICES, m);
  if (!steps) return null;
  let current: Price | null = null;
  for (const p of steps) if (!p.from || p.from <= day) current = p;
  return current;
}

export function costUsd(price: Price | null, usage: LlmUsage): number | null {
  if (!price) return null;
  return (usage.inputTokens * price.in + usage.outputTokens * price.out) / 1_000_000;
}

/**
 * Tokens from an OpenAI-compatible `usage` object. Gemini reports hidden
 * thinking only as the gap between `total_tokens` and prompt + completion, and
 * bills it as output, so billed output is `total - prompt` whenever the total
 * is present. DeepSeek, vLLM and LM Studio report total = prompt + completion,
 * where the same formula gives plain completion tokens. OpenRouter counts
 * reasoning inside completion_tokens and adds the billed `cost` in USD;
 * TrustedRouter adds it in millionths of a dollar.
 */
export function usageFromOpenAi(u: unknown): LlmUsage | null {
  if (!u || typeof u !== 'object') return null;
  const { prompt_tokens: p, completion_tokens: c, total_tokens: t } = u as Record<string, unknown>;
  const input = typeof p === 'number' ? p : 0;
  const completion = typeof c === 'number' ? c : 0;
  const output = typeof t === 'number' && t >= input ? t - input : completion;
  if (!input && !output) return null;
  const usage: LlmUsage = { inputTokens: input, outputTokens: Math.max(output, completion) };
  const { cost: usd, total_cost_microdollars: micro } = u as Record<string, unknown>;
  const cost = typeof micro === 'number' ? micro / 1_000_000 : usd;
  if (typeof cost === 'number' && Number.isFinite(cost) && cost >= 0) usage.costUsd = cost;
  return usage;
}

/** Tokens from Ollama's final `done` object. */
export function usageFromOllama(o: unknown): LlmUsage | null {
  if (!o || typeof o !== 'object') return null;
  const { prompt_eval_count: p, eval_count: e } = o as Record<string, unknown>;
  if (typeof p !== 'number' && typeof e !== 'number') return null;
  return { inputTokens: typeof p === 'number' ? p : 0, outputTokens: typeof e === 'number' ? e : 0 };
}

export interface RecordArgs {
  provider: LlmProvider;
  model: string;
  purpose?: LlmPurpose;
  userId?: number | null;
  usage: LlmUsage;
}

/** Store one call. Never throws: losing a usage row must not lose the answer. */
export function recordUsage(a: RecordArgs): void {
  try {
    const cost = a.usage.costUsd ?? costUsd(priceFor(a.provider, a.model), a.usage);
    db.prepare(`INSERT INTO llm_usage (provider, model, purpose, user_id, input_tokens, output_tokens, cost_usd)
                VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(a.provider, bareModel(a.model), a.purpose ?? 'other', a.userId ?? null, a.usage.inputTokens, a.usage.outputTokens, cost);
  } catch (err) {
    console.warn('[llm-usage] could not record a call:', err instanceof Error ? err.message : err);
  }
}

export interface UsageTotals {
  calls: number;
  input_tokens: number;
  output_tokens: number;
  cost_usd: number;
  /** Calls whose model had no known price — their cost isn't in `cost_usd`. */
  unpriced_calls: number;
}

export interface UsageSummary {
  windows: { today: UsageTotals; last_7_days: UsageTotals; month_to_date: UsageTotals; last_30_days: UsageTotals; all_time: UsageTotals };
  /** Last 30 days. */
  by_purpose: Array<UsageTotals & { purpose: string }>;
  by_model: Array<UsageTotals & { provider: string; model: string }>;
  by_user: Array<UsageTotals & { user_id: number | null; username: string | null }>;
  /** One row per day with calls, oldest first, last 30 days. */
  daily: Array<UsageTotals & { day: string }>;
  since: string | null;
}

/** The aggregate columns, read from table alias `t` (e.g. 'u.') when joined. */
const totalsOf = (t = '') => `COUNT(*) AS calls,
  COALESCE(SUM(${t}input_tokens),0) AS input_tokens,
  COALESCE(SUM(${t}output_tokens),0) AS output_tokens,
  COALESCE(SUM(${t}cost_usd),0) AS cost_usd,
  COALESCE(SUM(${t}cost_usd IS NULL),0) AS unpriced_calls`;
const TOTALS = totalsOf();

// created_at is UTC (datetime('now')); windows are UTC days too, so "today"
// rolls over at midnight UTC — stated in the UI.
export function usageSummary(): UsageSummary {
  const totals = (where: string) => db.prepare(`SELECT ${TOTALS} FROM llm_usage WHERE ${where}`).get() as UsageTotals;
  const last30 = `created_at >= datetime('now','-30 days')`;
  return {
    windows: {
      today: totals(`created_at >= date('now')`),
      last_7_days: totals(`created_at >= datetime('now','-7 days')`),
      month_to_date: totals(`created_at >= date('now','start of month')`),
      last_30_days: totals(last30),
      all_time: totals('1'),
    },
    by_purpose: db.prepare(`SELECT purpose, ${TOTALS} FROM llm_usage WHERE ${last30} GROUP BY purpose ORDER BY cost_usd DESC, calls DESC`).all() as UsageSummary['by_purpose'],
    by_model: db.prepare(`SELECT provider, model, ${TOTALS} FROM llm_usage WHERE ${last30} GROUP BY provider, model ORDER BY cost_usd DESC, calls DESC`).all() as UsageSummary['by_model'],
    by_user: db.prepare(`SELECT u.user_id, users.username, ${totalsOf('u.')}
                         FROM llm_usage u LEFT JOIN users ON users.id = u.user_id
                         WHERE u.${last30} GROUP BY u.user_id ORDER BY cost_usd DESC, calls DESC`).all() as UsageSummary['by_user'],
    daily: db.prepare(`SELECT date(created_at) AS day, ${TOTALS} FROM llm_usage WHERE ${last30} GROUP BY day ORDER BY day`).all() as UsageSummary['daily'],
    since: (db.prepare(`SELECT MIN(created_at) AS m FROM llm_usage`).get() as { m: string | null }).m,
  };
}
