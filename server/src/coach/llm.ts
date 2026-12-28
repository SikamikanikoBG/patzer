import { getSetting } from '../db.js';
import { recordUsage, usageFromOllama, usageFromOpenAi, type LlmPurpose, type LlmUsage } from './usage.js';
import { coachTraceMessages, startCoachSpan, visibleCoachText } from './traces.js';

export const LLM_PROVIDERS = ['ollama', 'vllm', 'deepseek', 'lmstudio', 'gemini', 'openrouter', 'trustedrouter'] as const;
export type LlmProvider = (typeof LLM_PROVIDERS)[number];

// The coach from the environment (#132), for installs set up by compose alone.
// COACH_PROVIDER picks the provider; COACH_URL, COACH_MODEL and COACH_API_KEY
// belong to that provider and count only together with it. Otherwise a key
// could end up at whichever provider is picked in the UI later. Compose passes
// an unset variable on as an empty string, so empty means unset.
export interface CoachEnv { provider: LlmProvider; url: string | null; model: string | null; apiKey: string | null }

const envValue = (name: string): string | null => process.env[name]?.trim() || null;
const isHttpUrl = (v: string): boolean => /^https?:\/\//i.test(v) && URL.canParse(v);

export function coachEnv(): CoachEnv | null {
  const name = envValue('COACH_PROVIDER')?.toLowerCase();
  const provider = LLM_PROVIDERS.find((p) => p === name);
  if (!provider) return null;
  const url = envValue('COACH_URL');
  return {
    provider,
    url: url && isHttpUrl(url) ? url : null,
    model: envValue('COACH_MODEL'),
    apiKey: envValue('COACH_API_KEY'),
  };
}

/** What is wrong with the COACH_* variables, for the log at startup. Never
 *  contains a value: a key pasted into the wrong variable must not be logged. */
export function coachEnvProblems(): string[] {
  const problems: string[] = [];
  if (!coachEnv()) {
    if (envValue('COACH_PROVIDER')) problems.push(`COACH_PROVIDER is not one of ${LLM_PROVIDERS.join(', ')}`);
    const orphans = ['COACH_URL', 'COACH_MODEL', 'COACH_API_KEY'].filter((n) => envValue(n));
    if (orphans.length) problems.push(`${orphans.join(', ')} ignored: a valid COACH_PROVIDER is needed too`);
    return problems;
  }
  const url = envValue('COACH_URL');
  if (url && !isHttpUrl(url)) problems.push('COACH_URL ignored: not an http(s) URL');
  if (coachEnv()?.provider === 'ollama' && envValue('COACH_API_KEY')) problems.push('COACH_API_KEY ignored: Ollama takes no key');
  return problems;
}

function coachEnvKey(provider: LlmProvider): string | null {
  const env = coachEnv();
  return env?.provider === provider ? env.apiKey : null;
}

// Reasoning models (Qwen3 and friends) emit a chain-of-thought that isn't
// part of `content` but does eat into `max_tokens`, so a tight budget leaves
// nothing for the actual answer — same failure mode as Ollama's `think`
// field, addressed the same way. `chat_template_kwargs` is vLLM's pass-through
// to the tokenizer's chat template; non-thinking models/templates ignore it.
const VLLM_NO_THINK = { chat_template_kwargs: { enable_thinking: false } };

// Google AI Studio (Gemini) takes `reasoning_effort` on its OpenAI-compatible
// endpoint to control reasoning on thinking models. "none" turns thinking off
// where that is supported (Gemini 2.5 Flash and friends), so hidden reasoning
// doesn't eat into the coach's tight max_tokens budget. Gemini 2.5 Pro and the
// 3.x / 4.x families cannot turn it off at all — Google rejects 'none' there
// with HTTP 400 — so for those we ask for the lowest level Google accepts and
// widen the budget instead (see GEMINI_THINKING_RESERVE).
const GEMINI_LOWEST_EFFORT = 'low';

// Thinking tokens count against `max_tokens` on Gemini, and the coach's budget
// (220 live, 600–1500 for reviews) is sized for the answer alone. Gemini 3/4
// thinking models can spend 800–1,600+ tokens on hidden reasoning even at 'low'
// on dense game-review prompts, and even more at 'medium'/'high'. Whenever
// reasoning is on — because the admin asked for it, or because the model
// cannot turn it off — scale the headroom by effort level so hidden thinking
// doesn't truncate the JSON output mid-string. This only lifts a cap; a model
// that stops naturally still emits a concise answer.
const GEMINI_THINKING_RESERVE: Record<string, number> = {
  low: 4096,
  medium: 8192,
  high: 16384,
};
const GEMINI_DEFAULT_THINKING_RESERVE = GEMINI_THINKING_RESERVE.low!;

// Models that answered HTTP 400 to `reasoning_effort` itself (rather than to
// the value). Remembered for the process lifetime so one rejection doesn't cost
// every later coach call a second request.
const geminiNoReasoningParam = new Set<string>();

// Google's own wording when it refuses a reasoning level/field, as opposed to a
// genuinely bad request (unknown model, malformed body, safety).
const REASONING_REJECTED = /reasoning|thinking|thought|invalid argument/i;

const VALID_REASONING_EFFORTS = new Set(['none', 'low', 'medium', 'high']);

export function geminiReasoningEffort(): string {
  const env = process.env.GEMINI_REASONING_EFFORT;
  if (env && VALID_REASONING_EFFORTS.has(env)) return env;
  const db = getSetting('gemini_reasoning_effort');
  if (db && VALID_REASONING_EFFORTS.has(db)) return db;
  return 'none';
}

export function isAlwaysThinkingModel(model?: string): boolean {
  if (!model) return false;
  const m = model.toLowerCase();
  return /gemini-(?:[3-9]|2\.5-pro|(?:flash|pro)(?:-lite)?-latest|omni)/.test(m);
}

/** The level Gemini will actually be asked for: 'none' only where the model can
 *  honour it. */
export function geminiEffectiveEffort(effort = geminiReasoningEffort(), model?: string): string {
  const eff = VALID_REASONING_EFFORTS.has(effort) ? effort : 'none';
  if (eff === 'none' && isAlwaysThinkingModel(model)) return GEMINI_LOWEST_EFFORT;
  return eff;
}

export function geminiThinkingParams(effort = geminiReasoningEffort(), model?: string): Record<string, unknown> {
  return { reasoning_effort: geminiEffectiveEffort(effort, model) };
}

/** Token budget for a Gemini call: the answer budget, plus headroom for hidden
 *  reasoning whenever reasoning is on. */
export function geminiMaxTokens(maxTokens: number, effort = geminiReasoningEffort(), model?: string): number {
  if (model && geminiNoReasoningParam.has(model)) return maxTokens + GEMINI_DEFAULT_THINKING_RESERVE;
  const eff = geminiEffectiveEffort(effort, model);
  return eff === 'none' ? maxTokens : maxTokens + (GEMINI_THINKING_RESERVE[eff] ?? GEMINI_DEFAULT_THINKING_RESERVE);
}

/** Put the Gemini-only fields on an OpenAI-shaped request body: the reasoning
 *  level, and the matching token budget. Skipped for a model we already know
 *  rejects the field. */
function applyGeminiThinking(body: Record<string, unknown>, model: string, effort = geminiReasoningEffort()): void {
  if (geminiNoReasoningParam.has(model)) {
    if (typeof body.max_tokens === 'number') body.max_tokens = geminiMaxTokens(body.max_tokens, effort, model);
    return;
  }
  Object.assign(body, geminiThinkingParams(effort, model));
  if (typeof body.max_tokens === 'number') body.max_tokens = geminiMaxTokens(body.max_tokens, effort, model);
}

/** Read an error body without caring what shape it is or whether it is there. */
async function readApiError(res: Response): Promise<string | null> {
  try { return parseApiError(await res.json()); } catch { return null; }
}

/** The one place that handles "Gemini rejected `reasoning_effort`": read the
 *  error once, and only when it is about reasoning send the request again
 *  without the field. Returns the response the caller should go on with, plus
 *  the error detail to report if that response is still a failure (its body has
 *  already been read by then). */
async function geminiReasoningRetry(
  res: Response,
  body: Record<string, unknown>,
  send: (b: Record<string, unknown>) => Promise<Response>,
): Promise<{ res: Response; detail: string | null }> {
  if (res.ok || res.status !== 400 || !('reasoning_effort' in body)) return { res, detail: null };
  const detail = await readApiError(res);
  if (!detail || !REASONING_REJECTED.test(detail)) return { res, detail };
  const retryBody = { ...body };
  delete retryBody.reasoning_effort;
  if (typeof retryBody.max_tokens === 'number') {
    const model = typeof body.model === 'string' ? body.model : undefined;
    if (geminiEffectiveEffort(geminiReasoningEffort(), model) === 'none') {
      retryBody.max_tokens = (retryBody.max_tokens as number) + GEMINI_DEFAULT_THINKING_RESERVE;
    }
  }
  const retry = await send(retryBody);
  if (retry.ok) {
    if (typeof body.model === 'string') geminiNoReasoningParam.add(body.model);
    return { res: retry, detail: null };
  }
  // The second failure is the one worth reporting — the first only told us the
  // reasoning field was unwelcome.
  return { res: retry, detail: (await readApiError(retry)) ?? detail };
}

// OpenRouter fronts hundreds of models, and many are hybrid reasoners with
// reasoning on by default (DeepSeek V4 Flash ships with effort "high"). Hidden
// reasoning counts against `max_tokens` there too, so the coach's 220-token
// answer would come back empty — the vLLM / Gemini failure above. OpenRouter's
// unified `reasoning: { effort: "none" }` turns it off. A model whose reasoning
// is mandatory rejects that with HTTP 400; we then resend at the lowest effort,
// with room for the reasoning, and remember the model so later calls don't pay
// for the round-trip. Dropping the field instead would leave the model on its
// own default, which for some (Muse Ember) is the maximum.
const OPENROUTER_LOWEST_EFFORT = 'minimal';
const OPENROUTER_REASONING_RESERVE = 1024;
const openRouterMandatoryReasoning = new Set<string>();

function applyOpenRouterReasoning(body: Record<string, unknown>, model: string): void {
  if (!openRouterMandatoryReasoning.has(model)) {
    body.reasoning = { effort: 'none' };
    return;
  }
  body.reasoning = { effort: OPENROUTER_LOWEST_EFFORT };
  if (typeof body.max_tokens === 'number') body.max_tokens += OPENROUTER_REASONING_RESERVE;
}

async function openRouterReasoningRetry(
  res: Response,
  body: Record<string, unknown>,
  send: (b: Record<string, unknown>) => Promise<Response>,
): Promise<{ res: Response; detail: string | null }> {
  const effort = (body.reasoning as { effort?: unknown } | undefined)?.effort;
  if (res.ok || res.status !== 400 || effort !== 'none') return { res, detail: null };
  const detail = await readApiError(res);
  if (!detail || !REASONING_REJECTED.test(detail)) return { res, detail };
  const retryBody: Record<string, unknown> = { ...body, reasoning: { effort: OPENROUTER_LOWEST_EFFORT } };
  if (typeof retryBody.max_tokens === 'number') retryBody.max_tokens += OPENROUTER_REASONING_RESERVE;
  const retry = await send(retryBody);
  if (retry.ok) {
    if (typeof body.model === 'string') openRouterMandatoryReasoning.add(body.model);
    return { res: retry, detail: null };
  }
  return { res: retry, detail: (await readApiError(retry)) ?? detail };
}

// TrustedRouter is a gateway of the same kind, with two differences. The effort
// is the OpenAI field `reasoning_effort`, and "none" is refused by the models
// that don't list it. So the coach asks for "none", then for "low", and then
// leaves the field out, because a few models take only the higher levels. What a
// model accepted is remembered, so later calls don't pay for the round-trips.
const TRUSTEDROUTER_EFFORTS = ['none', 'low', undefined] as const;
const TRUSTEDROUTER_REASONING_RESERVE = 1024;
const trustedRouterEffortStep = new Map<string, number>();

function trustedRouterBody(body: Record<string, unknown>, step: number): Record<string, unknown> {
  const out = { ...body };
  const effort = TRUSTEDROUTER_EFFORTS[step];
  if (effort) out.reasoning_effort = effort;
  if (step > 0 && typeof out.max_tokens === 'number') out.max_tokens += TRUSTEDROUTER_REASONING_RESERVE;
  return out;
}

/** Send a chat request to TrustedRouter with as little reasoning as the model
 *  allows. Like the retries above, returns the response to go on with, plus the
 *  error detail when its body has already been read. */
async function sendToTrustedRouter(
  body: Record<string, unknown>,
  model: string,
  send: (b: Record<string, unknown>) => Promise<Response>,
): Promise<{ res: Response; detail: string | null }> {
  let step = trustedRouterEffortStep.get(model) ?? 0;
  let res = await send(trustedRouterBody(body, step));
  while (res.status === 400) {
    const detail = await readApiError(res);
    const last = step === TRUSTEDROUTER_EFFORTS.length - 1;
    if (last || !detail || !REASONING_REJECTED.test(detail)) return { res, detail };
    step += 1;
    res = await send(trustedRouterBody(body, step));
  }
  if (res.ok) trustedRouterEffortStep.set(model, step);
  return { res, detail: null };
}

// Filter to chat/completion-capable models for the coach. Google AI Studio's /models endpoint
// returns the entire model catalog (~65 entries including embeddings, imagen, veo, TTS, transcribe,
// real-time WebSocket live models, and deprecated models) which throw HTTP 404/400 if sent to /chat/completions.
// Everything that isn't a Gemini or Gemma model (imagen, veo, lyria, genie, …) is already out on
// the prefix check; these are the non-chat members of those two families.
export function isGeminiChatModel(name: string): boolean {
  const norm = name.replace(/^models\//, '').toLowerCase();
  if (!norm.startsWith('gemini-') && !norm.startsWith('gemma-')) return false;
  const nonChatKeywords = [
    'embedding',
    '-tts',
    '-transcribe',
    '-image',
    'vision',
    'aqa',
    'robotics',
    'banana',
    'native-audio',
    '-live',
    'decision',
    'computer-use',
  ];
  return !nonChatKeywords.some((kw) => norm.includes(kw));
}

// Google AI Studio's OpenAI endpoint wraps error responses either in an array
// `[{ error: { message } }]` or an object `{ error: { message } }`, while some
// vLLM / LM Studio builds answer with a bare string (`{ error: "…" }`) or with
// a code and no message at all. Every one of those has to come back as *some*
// string: a caller that reads `null` here treats the reply as a successful
// empty answer and retries the whole prompt instead of failing loudly.
export function parseApiError(data: unknown): string | null {
  if (!data) return null;
  const node = Array.isArray(data) ? data[0] : data;
  if (!node || typeof node !== 'object' || !('error' in node)) return null;
  const err = (node as { error?: unknown }).error;
  if (!err) return null;
  if (typeof err === 'string') return err;
  if (typeof err !== 'object') return String(err);
  const { message, code, status, type } = err as { message?: unknown; code?: unknown; status?: unknown; type?: unknown };
  if (typeof message === 'string' && message) return message;
  for (const alt of [status, code, type]) {
    if (typeof alt === 'string' && alt) return alt;
    if (typeof alt === 'number') return String(alt);
  }
  return 'error';
}

// DeepSeek is a hosted OpenAI-compatible API. It's the "cloud LLM" option
// alongside local Ollama / self-hosted vLLM. Unlike the local providers, its
// URL has a sensible default and the API key is the real "configured" signal.
const DEEPSEEK_BASE = 'https://api.deepseek.com';

// Google AI Studio (Gemini) provides an official OpenAI-compatible endpoint.
// Like DeepSeek, its URL defaults to the official endpoint and the API key
// from https://aistudio.google.com/ is the real "configured" signal.
const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta/openai';

// OpenRouter is a hosted OpenAI-compatible gateway to many model vendors, paid
// from one account. Same shape as DeepSeek: default URL, Bearer key.
const OPENROUTER_BASE = 'https://openrouter.ai/api/v1';

// TrustedRouter is a hosted OpenAI-compatible gateway as well, with the same
// kind of model ids; its gateways run in attested confidential computing.
const TRUSTEDROUTER_BASE = 'https://api.trustedrouter.com/v1';
// The full catalogue is about 2.5 MB. This asks for its short form, and only for
// the models that answer in text, so the list arrives within the timeout.
const TRUSTEDROUTER_MODELS_QUERY = '?output_modalities=text&view=compact';

export interface LlmModel { name: string; size: number; details?: { parameter_size?: string } }

export function llmProvider(): LlmProvider {
  const p = coachEnv()?.provider ?? getSetting('llm_provider');
  if (p === 'vllm') return 'vllm';
  if (p === 'deepseek') return 'deepseek';
  if (p === 'lmstudio') return 'lmstudio';
  if (p === 'gemini') return 'gemini';
  if (p === 'openrouter') return 'openrouter';
  if (p === 'trustedrouter') return 'trustedrouter';
  return 'ollama';
}

// DeepSeek API key — env wins (Docker secrets), DB setting as fallback. Never
// returned to the client; the admin surface only reports whether one is set.
export function deepseekApiKey(): string | null {
  return process.env.DEEPSEEK_API_KEY || coachEnvKey('deepseek') || getSetting('deepseek_api_key') || null;
}

// Google AI Studio (Gemini) API key — env wins (Docker secrets), DB setting as fallback.
// Never returned to the client; the admin surface only reports whether one is set.
export function geminiApiKey(): string | null {
  return process.env.GEMINI_API_KEY || coachEnvKey('gemini') || getSetting('gemini_api_key') || null;
}

// OpenRouter API key — env wins (Docker secrets), DB setting as fallback.
// Never returned to the client; the admin surface only reports whether one is set.
export function openrouterApiKey(): string | null {
  return process.env.OPENROUTER_API_KEY || coachEnvKey('openrouter') || getSetting('openrouter_api_key') || null;
}

// TrustedRouter API key — env wins (Docker secrets), DB setting as fallback.
// Never returned to the client; the admin surface only reports whether one is set.
export function trustedrouterApiKey(): string | null {
  return process.env.TRUSTEDROUTER_API_KEY || coachEnvKey('trustedrouter') || getSetting('trustedrouter_api_key') || null;
}

// The key to send. Hosted providers need one; the local ones only have one when
// COACH_API_KEY gives it (a vLLM behind a key, or any OpenAI-compatible server).
function providerApiKey(provider: LlmProvider): string | null {
  if (provider === 'deepseek') return deepseekApiKey();
  if (provider === 'gemini') return geminiApiKey();
  if (provider === 'openrouter') return openrouterApiKey();
  if (provider === 'trustedrouter') return trustedrouterApiKey();
  return coachEnvKey(provider);
}

// Ollama, vLLM, LM Studio, DeepSeek and Gemini are configured independently (own URL + model
// each), so switching the provider toggle doesn't clobber whichever one you
// aren't currently using — e.g. an Ollama box for quick local models, a vLLM
// server for a bigger one, LM Studio for local desktop inference, DeepSeek
// or Google Gemini for a cloud model, configured once each.
export function llmUrl(): string | null {
  const p = llmProvider();
  const fromEnv = coachEnv()?.url;
  const url = fromEnv ? fromEnv
    : p === 'vllm' ? getSetting('vllm_url')
    : p === 'deepseek' ? (getSetting('deepseek_url') || DEEPSEEK_BASE)
    : p === 'gemini' ? (getSetting('gemini_url') || GEMINI_BASE)
    : p === 'openrouter' ? (getSetting('openrouter_url') || OPENROUTER_BASE)
    : p === 'trustedrouter' ? (getSetting('trustedrouter_url') || TRUSTEDROUTER_BASE)
    : p === 'lmstudio' ? getSetting('lmstudio_url')
    : getSetting('ollama_url');
  return url ? url.replace(/\/$/, '') : null;
}

// Whether the currently-selected LLM is actually usable. For DeepSeek and Gemini the URL
// always resolves to a default, so the API key is what makes it "configured";
// the other providers are configured once they have a URL.
export function llmConfigured(): boolean {
  if (llmProvider() === 'deepseek') return !!deepseekApiKey();
  if (llmProvider() === 'gemini') return !!geminiApiKey();
  if (llmProvider() === 'openrouter') return !!openrouterApiKey();
  if (llmProvider() === 'trustedrouter') return !!trustedrouterApiKey();
  return !!llmUrl();
}

export function llmModel(): string {
  const fromEnv = coachEnv()?.model;
  if (fromEnv) return fromEnv;
  const p = llmProvider();
  if (p === 'vllm') return getSetting('vllm_model') || '';
  if (p === 'deepseek') return getSetting('deepseek_model') || 'deepseek-chat';
  // The newest stable Flash; gemini-3.5-flash is deprecated and routed to 3.6,
  // and this default is what a fresh Gemini setup runs on until the admin picks
  // a model from the list.
  if (p === 'gemini') return getSetting('gemini_model') || 'gemini-3.8-flash';
  if (p === 'lmstudio') return getSetting('lmstudio_model') || '';
  // A cheap, fast model that follows the JSON schema well; its reasoning is
  // switched off per request (applyOpenRouterReasoning).
  if (p === 'openrouter') return getSetting('openrouter_model') || 'deepseek/deepseek-v4-flash';
  // The same family there, in the version whose reasoning can be switched off.
  if (p === 'trustedrouter') return getSetting('trustedrouter_model') || 'deepseek/deepseek-v4.1-flash';
  return getSetting('ollama_model') || 'gemma3:1b';
}

/** Comma-separated CSV of fallback models, tried in order on 404 / model-not-found. */
export function llmFallbackModels(): string[] {
  const csv = getSetting('ollama_fallback_models') ?? '';
  return csv.split(',').map((s) => s.trim()).filter(Boolean);
}

// Module-level: which models we've already verified are pulled/served this
// server lifetime. Avoids hitting the models endpoint on every call. Kept per
// provider: OpenRouter and TrustedRouter use the same ids for many models.
const verifiedModels = new Set<string>();
// p95 latency ring buffer for the admin /system surface.
const latencyRing: number[] = [];
const LATENCY_RING_MAX = 50;
function recordLatency(ms: number): void {
  latencyRing.push(ms);
  if (latencyRing.length > LATENCY_RING_MAX) latencyRing.shift();
}
export function llmStats(): { count: number; p95Ms: number | null; lastError: string | null; lastModelUsed: string | null } {
  const sorted = [...latencyRing].sort((a, b) => a - b);
  const p95Idx = Math.floor(sorted.length * 0.95);
  return {
    count: sorted.length,
    p95Ms: sorted.length ? Math.round(sorted[Math.min(p95Idx, sorted.length - 1)]!) : null,
    lastError,
    lastModelUsed,
  };
}
let lastError: string | null = null;
let lastModelUsed: string | null = null;

// OpenAI-compatible providers (vLLM, LM Studio, DeepSeek, Gemini, OpenRouter, TrustedRouter) speak the same dialect; these
// helpers centralize the two places they differ — where the API root is and
// the auth header (DeepSeek, Gemini, OpenRouter and TrustedRouter need a Bearer key, vLLM/LM Studio are usually unauthenticated).
//
// The vLLM / LM Studio URL is the bare server (`http://host:8000` or `http://localhost:1234`)
// and its routes live under `/v1` — for models *and* chat. 7.15.0 dropped the `/v1` from the model
// list, which broke "Test" on every existing vLLM setup, and adding `/v1` to
// the URL as a workaround then broke chat (`/v1/v1/…`). A URL that already
// ends in `/v1` is accepted, since that is how OpenAI base URLs are usually
// written. DeepSeek, Gemini, OpenRouter and TrustedRouter URLs are already the API root. server/test/llm-providers
// pins every route.
type OpenAiLike = 'vllm' | 'deepseek' | 'lmstudio' | 'gemini' | 'openrouter' | 'trustedrouter';
function isOpenAiLike(p: LlmProvider): p is OpenAiLike {
  return p !== 'ollama';
}
export function openAiRoot(url: string, provider: OpenAiLike): string {
  const base = url.replace(/\/+$/, '');
  return (provider === 'vllm' || provider === 'lmstudio') ? `${base.replace(/\/v1$/, '')}/v1` : base;
}
function openAiEndpoint(base: string, provider: OpenAiLike, path: 'models' | 'chat/completions' = 'chat/completions'): string {
  return `${openAiRoot(base, provider)}/${path}`;
}
// Tells TrustedRouter which app a request comes from. No other provider gets it.
const TRUSTEDROUTER_APP = { 'X-Title': 'Patzer' };
function openAiHeaders(provider: OpenAiLike, apiKey?: string): Record<string, string> {
  const h: Record<string, string> = { 'Content-Type': 'application/json' };
  const key = apiKey || providerApiKey(provider);
  if (key) h.Authorization = `Bearer ${key}`;
  if (provider === 'trustedrouter') Object.assign(h, TRUSTEDROUTER_APP);
  return h;
}

/** List models available on the configured host, normalized across providers.
 *  Ollama exposes its native `/api/tags`; vLLM (`/v1/models`), LM Studio
 *  (`/v1/models`), DeepSeek (`/models`) and Gemini (`/models`) expose the OpenAI-compatible list
 *  (one entry per served model). */
export async function testConnection(url: string, provider: LlmProvider = llmProvider(), apiKey?: string): Promise<{ ok: true; models: LlmModel[] } | { ok: false; error: string }> {
  const base = url.replace(/\/$/, '');
  try {
    if (isOpenAiLike(provider)) {
      const hosted = provider === 'deepseek' || provider === 'gemini' || provider === 'openrouter' || provider === 'trustedrouter';
      const key = apiKey || providerApiKey(provider);
      if (hosted && !key) return { ok: false, error: `${provider}_api_key_missing` };
      // TrustedRouter's list is public, so the key stays here.
      const res = await fetch(openAiEndpoint(base, provider, 'models') + (provider === 'trustedrouter' ? TRUSTEDROUTER_MODELS_QUERY : ''), {
        headers: provider === 'trustedrouter' ? TRUSTEDROUTER_APP : key ? { Authorization: `Bearer ${key}` } : undefined,
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) {
        let msg = `HTTP ${res.status}`;
        try {
          const detail = parseApiError(await res.json());
          if (detail) msg = `${msg}: ${detail}`;
        } catch {}
        return { ok: false, error: msg };
      }
      const data = (await res.json()) as { data?: { id: string; architecture?: { output_modalities?: string[] } }[] };
      // OpenRouter's catalogue also lists image and audio generators; the coach
      // needs a model that answers in text.
      const listed = provider === 'openrouter'
        ? (data.data ?? []).filter((m) => !m.architecture?.output_modalities || m.architecture.output_modalities.includes('text'))
        : (data.data ?? []);
      let rawModels = listed.map((m) => ({
        name: provider === 'gemini' ? m.id.replace(/^models\//, '') : m.id,
        size: 0,
      }));
      if (provider === 'gemini') {
        const chatOnly = rawModels.filter((m) => isGeminiChatModel(m.name));
        if (chatOnly.length > 0) rawModels = chatOnly;
      }
      return { ok: true, models: rawModels };
    }
    const res = await fetch(`${base}/api/tags`, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    const data = (await res.json()) as { models?: LlmModel[] };
    return { ok: true, models: data.models ?? [] };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Check whether a given model is available on the configured host. Caches
 *  positive results so repeated calls are cheap. Returns false on any error
 *  (caller falls back to next model). */
export async function ensureModel(model: string): Promise<boolean> {
  const provider = llmProvider();
  const verified = `${provider}:${model}`;
  if (verifiedModels.has(verified)) return true;
  const url = llmUrl();
  if (!url) return false;
  const res = await testConnection(url, provider);
  if (!res.ok) return false;
  // testConnection already normalizes the names it returns for Gemini;
  // only strip the prefix when talking to Gemini.
  const want = provider === 'gemini' ? model.replace(/^models\//, '') : model;
  const ok = res.models.some((m) => m.name === want || m.name.split(':')[0] === want.split(':')[0]);
  if (ok) verifiedModels.add(verified);
  return ok;
}

/** Resolve which model to use, walking the fallback chain. Returns the first
 *  model that's actually present; falls back to the configured default if
 *  none of the fallback list is present (the call will then fail loudly,
 *  which is the right surface — admin needs to know to pull/serve a model). */
export async function resolveModel(preferred?: string): Promise<string> {
  const want = preferred ?? llmModel();
  if (await ensureModel(want)) return want;
  for (const m of llmFallbackModels()) {
    if (await ensureModel(m)) return m;
  }
  return want;
}

export interface ChatMessage { role: 'system' | 'user' | 'assistant'; content: string }

/** Who the call is for, so Admin → System can say what the coach costs. */
interface UsageTag { purpose?: LlmPurpose; userId?: number | null }

interface ChatOpts extends UsageTag {
  model?: string; temperature?: number; topP?: number; numPredict?: number;
  signal?: AbortSignal; hardTimeoutMs?: number; idleTimeoutMs?: number; fallback?: boolean;
}

// Streamed OpenAI-compatible replies only carry token counts when asked to.
// Asked of the paid providers only: vLLM and LM Studio cost nothing, and an
// older build of either may reject a field it doesn't know.
function wantStreamUsage(body: Record<string, unknown>, provider: LlmProvider): void {
  if (provider === 'gemini' || provider === 'deepseek' || provider === 'openrouter' || provider === 'trustedrouter') body.stream_options = { include_usage: true };
}

function record(provider: LlmProvider, model: string, tag: UsageTag, usage: LlmUsage | null): void {
  if (usage) recordUsage({ provider, model, purpose: tag.purpose, userId: tag.userId, usage });
}

// Streams response chunks. Calls `onChunk` per token batch.
// Hard timeout (default 120s) and idle timeout (default 30s) ensure silent
// failures (model loading forever, network hung) become loud errors.
export async function chatStream(messages: ChatMessage[], onChunk: (text: string) => void | Promise<void>, opts: ChatOpts = {}): Promise<void> {
  if (!llmConfigured()) throw new Error('llm_not_configured');
  const url = llmUrl()!;
  const provider = llmProvider();
  const model = (opts.fallback === false) ? (opts.model ?? llmModel()) : await resolveModel(opts.model);
  opts.signal?.throwIfAborted();
  lastModelUsed = model;
  const _started = Date.now();
  const hardMs = opts.hardTimeoutMs ?? 120_000;
  const idleMs = opts.idleTimeoutMs ?? 30_000;
  // The last usage the provider reported. Recorded even if the stream fails
  // part-way: whatever was generated up to then was billed.
  let usage: LlmUsage | null = null;
  const finishTrace = startCoachSpan(`chat ${model}`, 3, () => ({
    'gen_ai.operation.name': 'chat',
    'gen_ai.provider.name': provider,
    'gen_ai.request.model': model,
    'gen_ai.request.temperature': opts.temperature ?? 0.3,
    'gen_ai.input.messages': coachTraceMessages(messages),
  }));
  let visibleOutput = '';
  let responseModel: string | undefined;
  let finishReason: string | undefined;
  let failed = false;
  async function emit(text: string) {
    if (finishTrace && visibleOutput.length < 24_000) visibleOutput = (visibleOutput + text).slice(0, 24_000);
    await onChunk(text);
  }

  const ac = new AbortController();
  const onAbort = () => ac.abort();
  opts.signal?.addEventListener('abort', onAbort);
  const hardTimer = setTimeout(() => ac.abort(new Error('llm_hard_timeout')), hardMs);
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  function bumpIdle() {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => ac.abort(new Error('llm_idle_timeout')), idleMs);
  }
  bumpIdle();

  try {
    if (isOpenAiLike(provider)) {
      const body: Record<string, unknown> = {
        model, messages, stream: true,
        temperature: opts.temperature ?? 0.3,
        top_p: opts.topP ?? 0.9,
        max_tokens: opts.numPredict ?? 220,
      };
      if (provider === 'vllm') Object.assign(body, VLLM_NO_THINK);
      if (provider === 'gemini') applyGeminiThinking(body, model);
      wantStreamUsage(body, provider);
      if (provider === 'openrouter') applyOpenRouterReasoning(body, model);
      const send = (b: Record<string, unknown>) => fetch(openAiEndpoint(url, provider), {
        method: 'POST',
        headers: openAiHeaders(provider),
        body: JSON.stringify(b),
        signal: ac.signal,
      });
      let { res, detail } = provider === 'trustedrouter'
        ? await sendToTrustedRouter(body, model, send)
        : { res: await send(body), detail: null as string | null };
      if (provider === 'gemini') ({ res, detail } = await geminiReasoningRetry(res, body, send));
      if (provider === 'openrouter') ({ res, detail } = await openRouterReasoningRetry(res, body, send));
      if (!res.ok || !res.body) {
        const msg = detail ?? await readApiError(res);
        throw new Error(msg ? `llm_${msg}` : `llm_http_${res.status}`);
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        bumpIdle();
        buf += decoder.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line || !line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (payload === '[DONE]') continue;
          // Only the parse is allowed to fail quietly. `onChunk` does real I/O
          // (the SSE write to the browser), and swallowing its rejection meant a
          // client that had gone away left the model generating — and billing —
          // until the hard timeout.
          let obj: { choices?: { delta?: { content?: string }; finish_reason?: string }[]; error?: unknown; usage?: unknown; model?: string };
          try {
            obj = JSON.parse(payload) as typeof obj;
          } catch {
            continue; // malformed JSON line
          }
          // Gemini repeats a running total on more than one chunk; the last wins.
          usage = usageFromOpenAi(obj.usage) ?? usage;
          const err = parseApiError(obj);
          if (err) throw new Error(`llm_${err}`);
          const text = obj.choices?.[0]?.delta?.content;
          responseModel = obj.model ?? responseModel;
          finishReason = obj.choices?.[0]?.finish_reason ?? finishReason;
          if (text) await emit(text);
        }
      }
    } else {
      const res = await fetch(`${url}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model, messages, stream: true,
          // Reasoning models (gemma4, gpt-oss, …) emit a chain-of-thought into
          // `message.thinking` and only put the final answer into
          // `message.content`. With a tight num_predict that CoT eats the whole
          // budget and the user sees an empty stream. The coach is a faithful
          // FACTS renderer, not an analyst — disable reasoning everywhere.
          // Non-reasoning models silently ignore this flag.
          think: false,
          options: {
            temperature: opts.temperature ?? 0.3,
            top_p: opts.topP ?? 0.9,
            num_predict: opts.numPredict ?? 220,
          },
        }),
        signal: ac.signal,
      });
      if (!res.ok || !res.body) throw new Error(`llm_http_${res.status}`);
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        bumpIdle();
        buf += decoder.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          // As above: a bad line is skipped, an `onChunk` rejection is not.
          let obj: { message?: { content?: string }; done?: boolean; error?: string; model?: string; done_reason?: string };
          try {
            obj = JSON.parse(line) as typeof obj;
          } catch {
            continue; // malformed JSON line
          }
          if (obj.error) throw new Error(`llm_${obj.error}`);
          if (obj.done) usage = usageFromOllama(obj) ?? usage;
          const text = obj.message?.content;
          responseModel = obj.model ?? responseModel;
          finishReason = obj.done_reason ?? finishReason;
          if (text) await emit(text);
        }
      }
    }
  } catch (err) {
    failed = true;
    lastError = err instanceof Error ? err.message : String(err);
    throw err;
  } finally {
    clearTimeout(hardTimer);
    if (idleTimer) clearTimeout(idleTimer);
    opts.signal?.removeEventListener('abort', onAbort);
    recordLatency(Date.now() - _started);
    finishTrace?.({
      'gen_ai.response.model': responseModel,
      'gen_ai.usage.input_tokens': usage?.inputTokens,
      'gen_ai.usage.output_tokens': usage?.outputTokens,
      'gen_ai.output.messages': coachTraceMessages([{ role: 'assistant', content: visibleCoachText(visibleOutput) }], finishReason),
    }, failed);
    record(provider, model, opts, usage);
  }
}

// Non-streaming JSON-mode call. Used for batched game review where we need
// structured output (per-move comments + summary) in one response. Ollama's
// `format: "json"` and the OpenAI-compatible `response_format:
// {type:"json_object"}` both constrain the model to valid JSON; we still
// parse defensively.
type JsonOpts = UsageTag & { model?: string; temperature?: number; numPredict?: number; signal?: AbortSignal; timeoutMs?: number; fallback?: boolean };

export async function chatJson<T = unknown>(
  messages: ChatMessage[],
  opts: JsonOpts = {},
): Promise<T> {
  if (!llmConfigured()) throw new Error('llm_not_configured');
  const url = llmUrl()!;
  const provider = llmProvider();
  const model = (opts.fallback === false) ? (opts.model ?? llmModel()) : await resolveModel(opts.model);
  lastModelUsed = model;
  const _started = Date.now();
  const timeoutMs = opts.timeoutMs ?? 180_000;
  let usage: LlmUsage | null = null;

  const ac = new AbortController();
  const onAbort = () => ac.abort();
  opts.signal?.addEventListener('abort', onAbort);
  const timer = setTimeout(() => ac.abort(new Error('llm_hard_timeout')), timeoutMs);
  try {
    let raw: string;
    let truncated = false;
    if (isOpenAiLike(provider)) {
      const body: Record<string, unknown> = {
        model, messages, stream: false,
        response_format: { type: 'json_object' },
        temperature: opts.temperature ?? 0.2,
        max_tokens: opts.numPredict ?? 1500,
      };
      if (provider === 'vllm') Object.assign(body, VLLM_NO_THINK);
      if (provider === 'gemini') applyGeminiThinking(body, model);
      if (provider === 'openrouter') applyOpenRouterReasoning(body, model);
      const send = (b: Record<string, unknown>) => fetch(openAiEndpoint(url, provider), {
        method: 'POST',
        headers: openAiHeaders(provider),
        body: JSON.stringify(b),
        signal: ac.signal,
      });
      let { res, detail } = provider === 'trustedrouter'
        ? await sendToTrustedRouter(body, model, send)
        : { res: await send(body), detail: null as string | null };
      if (provider === 'gemini') ({ res, detail } = await geminiReasoningRetry(res, body, send));
      if (provider === 'openrouter') ({ res, detail } = await openRouterReasoningRetry(res, body, send));
      if (!res.ok) {
        const msg = detail ?? await readApiError(res);
        throw new Error(msg ? `llm_${msg}` : `llm_http_${res.status}`);
      }
      const data = await res.json();
      usage = usageFromOpenAi((data as { usage?: unknown })?.usage);
      const apiErr = parseApiError(data);
      if (apiErr) throw new Error(`llm_${apiErr}`);
      const choice = (data as { choices?: { finish_reason?: string; message?: { content?: string } }[] })?.choices?.[0];
      raw = choice?.message?.content ?? '';
      truncated = choice?.finish_reason === 'length';
    } else {
      const res = await fetch(`${url}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model, messages, stream: false,
          format: 'json',
          think: false,
          options: {
            temperature: opts.temperature ?? 0.2,
            num_predict: opts.numPredict ?? 1500,
          },
        }),
        signal: ac.signal,
      });
      if (!res.ok) throw new Error(`llm_http_${res.status}`);
      const data = await res.json() as { message?: { content?: string }; done_reason?: string; error?: string };
      usage = usageFromOllama(data);
      if (data.error) throw new Error(`llm_${data.error}`);
      raw = data.message?.content ?? '';
      truncated = data.done_reason === 'length';
    }
    // Some models still wrap JSON in fences despite the json-mode request. Strip them.
    const cleaned = raw.trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
    try {
      return JSON.parse(cleaned) as T;
    } catch (err) {
      const tag = truncated ? 'llm_bad_json_truncated' : 'llm_bad_json';
      throw new Error(`${tag}: ${(err as Error).message}: ${cleaned.slice(0, 200)}`);
    }
  } catch (err) {
    lastError = err instanceof Error ? err.message : String(err);
    throw err;
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onAbort);
    recordLatency(Date.now() - _started);
    record(provider, model, opts, usage);
  }
}

/** chatJson with a single retry on bad-JSON. When truncation caused the bad
 *  JSON, widen `numPredict` rather than scolding the model into repeating itself;
 *  otherwise add a "your previous reply was not valid JSON" addendum. */
export async function chatJsonRetry<T = unknown>(
  messages: ChatMessage[],
  opts: JsonOpts = {},
): Promise<T> {
  try {
    return await chatJson<T>(messages, opts);
  } catch (err) {
    const msg = (err as Error).message ?? '';
    if (!msg.startsWith('llm_bad_json')) throw err;
    if (msg.startsWith('llm_bad_json_truncated')) {
      const widened = Math.max((opts.numPredict ?? 1500) * 2, 2048);
      return chatJson<T>(messages, { ...opts, numPredict: widened });
    }
    const retried: ChatMessage[] = [
      ...messages,
      { role: 'user', content: 'Your previous reply was not valid JSON. Reply ONLY with the JSON object, no surrounding text.' },
    ];
    return chatJson<T>(retried, opts);
  }
}

// Quick smoke test of a single model — sends a tiny prompt and reports timing.
export async function testModel(url: string, model: string, timeoutMs = 30_000, provider: LlmProvider = llmProvider(), apiKey?: string, reasoningEffort?: string): Promise<{ ok: boolean; latencyMs: number; sample?: string; error?: string }> {
  const base = url.replace(/\/$/, '');
  const start = Date.now();
  try {
    if (isOpenAiLike(provider)) {
      const body: Record<string, unknown> = {
        model,
        messages: [{ role: 'user', content: 'Reply with exactly the word OK and nothing else.' }],
        stream: false,
        temperature: 0.1,
      };
      if (provider === 'vllm') Object.assign(body, VLLM_NO_THINK);
      // No max_tokens here on purpose: the smoke test asks for one word, and a
      // cap would be spent on thinking before the model got to say it.
      if (provider === 'gemini') applyGeminiThinking(body, model, reasoningEffort);
      if (provider === 'openrouter') applyOpenRouterReasoning(body, model);
      const send = (b: Record<string, unknown>) => fetch(openAiEndpoint(base, provider), {
        method: 'POST',
        headers: openAiHeaders(provider, apiKey),
        body: JSON.stringify(b),
        signal: AbortSignal.timeout(timeoutMs),
      });
      let { res, detail } = provider === 'trustedrouter'
        ? await sendToTrustedRouter(body, model, send)
        : { res: await send(body), detail: null as string | null };
      if (provider === 'gemini') ({ res, detail } = await geminiReasoningRetry(res, body, send));
      if (provider === 'openrouter') ({ res, detail } = await openRouterReasoningRetry(res, body, send));
      const latencyMs = Date.now() - start;
      if (!res.ok) {
        const msg = detail ?? await readApiError(res);
        return { ok: false, latencyMs, error: msg ? `HTTP ${res.status}: ${msg}` : `HTTP ${res.status}` };
      }
      const data = await res.json();
      record(provider, model, { purpose: 'model_test' }, usageFromOpenAi((data as { usage?: unknown })?.usage));
      const apiErr = parseApiError(data);
      if (apiErr) return { ok: false, latencyMs, error: apiErr };
      const sample = ((data as { choices?: { message?: { content?: string } }[] })?.choices?.[0]?.message?.content ?? '').trim().slice(0, 80);
      return { ok: !!sample, latencyMs, sample };
    }
    const res = await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: 'Reply with exactly the word OK and nothing else.' }],
        stream: false,
        options: { temperature: 0.1 },
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const latencyMs = Date.now() - start;
    if (!res.ok) return { ok: false, latencyMs, error: `HTTP ${res.status}` };
    const data = await res.json() as { message?: { content?: string }; error?: string };
    if (data.error) return { ok: false, latencyMs, error: data.error };
    const sample = (data.message?.content ?? '').trim().slice(0, 80);
    return { ok: !!sample, latencyMs, sample };
  } catch (err) {
    return { ok: false, latencyMs: Date.now() - start, error: (err as Error).message };
  }
}
