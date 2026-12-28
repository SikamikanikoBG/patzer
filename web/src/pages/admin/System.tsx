import { useEffect, useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { CheckCircle2, AlertCircle, Save, Sparkles, Cpu, Loader2, FlaskConical, Mail, UserPlus, Send } from 'lucide-react';
import { api } from '../../api';
import LlmUsage from './LlmUsage';
import TextToSpeech, { type TextToSpeechHandle } from './TextToSpeech';

interface SysSettings {
  llm_provider?: 'ollama' | 'vllm' | 'deepseek' | 'lmstudio' | 'gemini' | 'openrouter' | 'trustedrouter';
  ollama_url: string | null;
  ollama_model: string | null;
  vllm_url?: string | null;
  vllm_model?: string | null;
  lmstudio_url?: string | null;
  lmstudio_model?: string | null;
  deepseek_url?: string | null;
  deepseek_model?: string | null;
  deepseek_key_set?: boolean;
  deepseek_env_override?: boolean;
  gemini_url?: string | null;
  gemini_model?: string | null;
  gemini_key_set?: boolean;
  gemini_env_override?: boolean;
  gemini_reasoning_effort?: 'none' | 'low' | 'medium' | 'high';
  gemini_reasoning_effort_env_override?: boolean;
  openrouter_url?: string | null;
  openrouter_model?: string | null;
  openrouter_key_set?: boolean;
  openrouter_env_override?: boolean;
  trustedrouter_url?: string | null;
  trustedrouter_model?: string | null;
  trustedrouter_key_set?: boolean;
  trustedrouter_env_override?: boolean;
  // Which COACH_* environment variables are in force; their fields are read-only.
  coach_env?: { provider: boolean; url: boolean; model: boolean; api_key: boolean };
  stockfish_path: string | null;
  last_model_used?: string | null;
  last_error?: string | null;
  p95_ms?: number | null;
  call_count?: number;
  // signup + email (v7.7.0)
  update_check_enabled?: boolean;
  signup_mode?: SignupMode;
  require_email_verification?: boolean;
  notify_admin_on_signup?: boolean;
  public_base_url?: string;
  smtp_host?: string;
  smtp_port?: string | number;
  smtp_secure?: boolean;
  smtp_user?: string;
  smtp_from?: string;
  smtp_pass_set?: boolean;
  smtp_env_override?: boolean;
  email_enabled?: boolean;
  auth_disabled?: boolean;
}

type SignupMode = 'open' | 'invite' | 'closed';
const SIGNUP_MODES: readonly SignupMode[] = ['open', 'invite', 'closed'];

interface MailState {
  update_check_enabled: boolean;
  signup_mode: SignupMode;
  require_email_verification: boolean;
  notify_admin_on_signup: boolean;
  public_base_url: string;
  smtp_host: string;
  smtp_port: string;
  smtp_secure: boolean;
  smtp_user: string;
  smtp_from: string;
}

function EnvNote({ name }: { name: string }) {
  const { t } = useTranslation();
  return (
    <p className="mt-1 flex items-center gap-1 text-xs text-amber-600 dark:text-amber-400">
      <AlertCircle className="h-3.5 w-3.5 shrink-0" /> {t('admin.setByEnv', { name })}
    </p>
  );
}

export default function AdminSystem() {
  const { t } = useTranslation();
  const ttsRef = useRef<TextToSpeechHandle>(null);
  const [s, setS] = useState<SysSettings>({ llm_provider: 'ollama', ollama_url: '', ollama_model: '', vllm_url: '', vllm_model: '', gemini_reasoning_effort: 'none', stockfish_path: '' });
  const [runtime, setRuntime] = useState<{ last_model_used: string | null; last_error: string | null; p95_ms: number | null; call_count: number } | null>(null);
  const [models, setModels] = useState<string[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [ollamaStatus, setOllamaStatus] = useState<{ ok: boolean; msg: string; hint?: string } | null>(null);
  const [stockfishStatus, setStockfishStatus] = useState<{ ok: boolean; msg: string } | null>(null);
  const [saved, setSaved] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  const [allTesting, setAllTesting] = useState(false);
  const [allResults, setAllResults] = useState<Array<{ model: string; ok: boolean; latencyMs: number; sample?: string; error?: string }> | null>(null);

  // Signup + email (v7.7.0)
  const [mail, setMail] = useState<MailState>({
    update_check_enabled: true,
    signup_mode: 'open', require_email_verification: false, notify_admin_on_signup: true,
    public_base_url: '', smtp_host: '', smtp_port: '', smtp_secure: false, smtp_user: '', smtp_from: '',
  });
  const [smtpPass, setSmtpPass] = useState('');
  const [smtpPassSet, setSmtpPassSet] = useState(false);
  const [smtpEnvOverride, setSmtpEnvOverride] = useState(false);
  const [emailEnabled, setEmailEnabled] = useState(false);
  const [mailSaved, setMailSaved] = useState(false);
  const [mailBusy, setMailBusy] = useState(false);
  const [testTo, setTestTo] = useState('');
  const [testStatus, setTestStatus] = useState<{ ok: boolean; msg: string } | null>(null);
  const [testing, setTesting] = useState(false);
  // DeepSeek (cloud LLM) — the API key is a secret, handled like the SMTP
  // password: never returned by the API, only "is one set" + "env override".
  const [deepseekKey, setDeepseekKey] = useState('');
  const [deepseekKeySet, setDeepseekKeySet] = useState(false);
  const [deepseekEnvOverride, setDeepseekEnvOverride] = useState(false);
  // Google AI Studio (Gemini) — secret API key, same pattern as DeepSeek.
  const [geminiKey, setGeminiKey] = useState('');
  const [geminiKeySet, setGeminiKeySet] = useState(false);
  const [geminiEnvOverride, setGeminiEnvOverride] = useState(false);
  // OpenRouter — secret API key, same pattern as DeepSeek.
  const [openrouterKey, setOpenrouterKey] = useState('');
  const [openrouterKeySet, setOpenrouterKeySet] = useState(false);
  const [openrouterEnvOverride, setOpenrouterEnvOverride] = useState(false);
  // TrustedRouter — secret API key, same pattern as DeepSeek.
  const [trustedrouterKey, setTrustedrouterKey] = useState('');
  const [trustedrouterKeySet, setTrustedrouterKeySet] = useState(false);
  const [trustedrouterEnvOverride, setTrustedrouterEnvOverride] = useState(false);
  const [authDisabled, setAuthDisabled] = useState(false);

  function loadSettings() {
    return api.get<SysSettings>('/api/admin/system').then((d) => {
      setAuthDisabled(!!d.auth_disabled);
      setS({
        llm_provider: d.llm_provider === 'vllm' ? 'vllm' : d.llm_provider === 'deepseek' ? 'deepseek' : d.llm_provider === 'lmstudio' ? 'lmstudio' : d.llm_provider === 'gemini' ? 'gemini' : d.llm_provider === 'openrouter' ? 'openrouter' : d.llm_provider === 'trustedrouter' ? 'trustedrouter' : 'ollama',
        ollama_url: d.ollama_url ?? '', ollama_model: d.ollama_model ?? '',
        vllm_url: d.vllm_url ?? '', vllm_model: d.vllm_model ?? '',
        lmstudio_url: d.lmstudio_url ?? '', lmstudio_model: d.lmstudio_model ?? '',
        deepseek_url: d.deepseek_url ?? '', deepseek_model: d.deepseek_model ?? '',
        deepseek_key_set: !!d.deepseek_key_set,
        deepseek_env_override: !!d.deepseek_env_override,
        gemini_url: d.gemini_url ?? '', gemini_model: d.gemini_model ?? '',
        gemini_key_set: !!d.gemini_key_set,
        gemini_env_override: !!d.gemini_env_override,
        gemini_reasoning_effort: d.gemini_reasoning_effort ?? 'none',
        gemini_reasoning_effort_env_override: !!d.gemini_reasoning_effort_env_override,
        openrouter_url: d.openrouter_url ?? '', openrouter_model: d.openrouter_model ?? '',
        openrouter_key_set: !!d.openrouter_key_set,
        openrouter_env_override: !!d.openrouter_env_override,
        trustedrouter_url: d.trustedrouter_url ?? '', trustedrouter_model: d.trustedrouter_model ?? '',
        trustedrouter_key_set: !!d.trustedrouter_key_set,
        trustedrouter_env_override: !!d.trustedrouter_env_override,
        coach_env: d.coach_env,
        stockfish_path: d.stockfish_path ?? '',
      });
      setRuntime({
        last_model_used: d.last_model_used ?? null,
        last_error: d.last_error ?? null,
        p95_ms: d.p95_ms ?? null,
        call_count: d.call_count ?? 0,
      });
      setMail({
        update_check_enabled: d.update_check_enabled ?? true,
        signup_mode: d.signup_mode ?? 'open',
        require_email_verification: d.require_email_verification ?? false,
        notify_admin_on_signup: d.notify_admin_on_signup ?? true,
        public_base_url: d.public_base_url ?? '',
        smtp_host: d.smtp_host ?? '',
        smtp_port: d.smtp_port != null ? String(d.smtp_port) : '',
        smtp_secure: d.smtp_secure ?? false,
        smtp_user: d.smtp_user ?? '',
        smtp_from: d.smtp_from ?? '',
      });
      setSmtpPassSet(!!d.smtp_pass_set);
      setSmtpEnvOverride(!!d.smtp_env_override);
      setEmailEnabled(!!d.email_enabled);
      setSmtpPass('');
      setDeepseekKeySet(!!d.deepseek_key_set);
      setDeepseekEnvOverride(!!d.deepseek_env_override);
      setDeepseekKey('');
      setGeminiKeySet(!!d.gemini_key_set);
      setGeminiEnvOverride(!!d.gemini_env_override);
      setGeminiKey('');
      setOpenrouterKeySet(!!d.openrouter_key_set);
      setOpenrouterEnvOverride(!!d.openrouter_env_override);
      setOpenrouterKey('');
      setTrustedrouterKeySet(!!d.trustedrouter_key_set);
      setTrustedrouterEnvOverride(!!d.trustedrouter_env_override);
      setTrustedrouterKey('');
      setHydrated(true);
    });
  }

  async function saveMail() {
    setMailBusy(true);
    try {
      await api.patch('/api/admin/system', {
        update_check_enabled: mail.update_check_enabled,
        signup_mode: mail.signup_mode,
        require_email_verification: mail.require_email_verification,
        notify_admin_on_signup: mail.notify_admin_on_signup,
        public_base_url: mail.public_base_url,
        smtp_host: mail.smtp_host,
        smtp_user: mail.smtp_user,
        smtp_from: mail.smtp_from,
        smtp_secure: mail.smtp_secure,
        smtp_port: mail.smtp_port === '' ? '' : Number(mail.smtp_port),
        // Only send the password when the admin typed a new one — empty leaves
        // the stored secret untouched.
        ...(smtpPass ? { smtp_pass: smtpPass } : {}),
      });
      setMailSaved(true); setTimeout(() => setMailSaved(false), 1500);
      await loadSettings();
    } finally { setMailBusy(false); }
  }

  async function sendTestEmail() {
    setTesting(true); setTestStatus(null);
    try {
      const r = await api.post<{ ok: boolean; error?: string }>('/api/admin/test/email', { to: testTo });
      setTestStatus({ ok: r.ok, msg: r.ok ? t('admin.testEmailSent') : (r.error ?? t('admin.failed')) });
    } catch (e) {
      setTestStatus({ ok: false, msg: (e as Error).message });
    } finally { setTesting(false); }
  }

  const provider = s.llm_provider ?? 'ollama';
  const coachEnv = s.coach_env;
  // The provider's own variable (DEEPSEEK_API_KEY, …) wins over COACH_API_KEY
  // and has its own note.
  const ownKeyEnv = provider === 'deepseek' ? deepseekEnvOverride : provider === 'gemini' ? geminiEnvOverride : provider === 'openrouter' ? openrouterEnvOverride : provider === 'trustedrouter' ? trustedrouterEnvOverride : false;
  const keyFromCoachEnv = !!coachEnv?.api_key && !ownKeyEnv;
  const activeUrl = provider === 'vllm' ? (s.vllm_url ?? '') : provider === 'lmstudio' ? (s.lmstudio_url ?? '') : provider === 'deepseek' ? (s.deepseek_url ?? '') : provider === 'gemini' ? (s.gemini_url ?? '') : provider === 'openrouter' ? (s.openrouter_url ?? '') : provider === 'trustedrouter' ? (s.trustedrouter_url ?? '') : (s.ollama_url ?? '');
  const activeModel = provider === 'vllm' ? (s.vllm_model ?? '') : provider === 'lmstudio' ? (s.lmstudio_model ?? '') : provider === 'deepseek' ? (s.deepseek_model ?? '') : provider === 'gemini' ? (s.gemini_model ?? '') : provider === 'openrouter' ? (s.openrouter_model ?? '') : provider === 'trustedrouter' ? (s.trustedrouter_model ?? '') : (s.ollama_model ?? '');
  // Hosted providers' URLs are optional — empty means the official endpoint.
  const HOSTED_DEFAULT_URL: Partial<Record<string, string>> = {
    deepseek: 'https://api.deepseek.com',
    gemini: 'https://generativelanguage.googleapis.com/v1beta/openai',
    openrouter: 'https://openrouter.ai/api/v1',
    trustedrouter: 'https://api.trustedrouter.com/v1',
  };
  const isHosted = provider === 'deepseek' || provider === 'gemini' || provider === 'openrouter' || provider === 'trustedrouter';
  const activeUrlForTest = isHosted ? (activeUrl || HOSTED_DEFAULT_URL[provider] || '') : activeUrl;
  const activeKey = provider === 'gemini' ? geminiKey : provider === 'deepseek' ? deepseekKey : provider === 'openrouter' ? openrouterKey : provider === 'trustedrouter' ? trustedrouterKey : undefined;
  const keyMissingMsg = (err?: string) => err === 'gemini_api_key_missing' ? t('admin.geminiKeyMissing')
    : err === 'deepseek_api_key_missing' ? t('admin.deepseekKeyMissing')
    : err === 'openrouter_api_key_missing' ? t('admin.openrouterKeyMissing')
    : err === 'trustedrouter_api_key_missing' ? t('admin.trustedrouterKeyMissing')
    : null;
  const providerLabel = (p: string) => (p === 'ollama' ? 'Ollama' : p === 'vllm' ? 'vLLM' : p === 'lmstudio' ? 'LM Studio' : p === 'deepseek' ? 'DeepSeek' : p === 'openrouter' ? 'OpenRouter' : p === 'trustedrouter' ? 'TrustedRouter' : 'Google Gemini');
  const urlLabel = provider === 'vllm' ? t('admin.vllmUrl') : provider === 'lmstudio' ? t('admin.lmstudioUrl') : provider === 'deepseek' ? t('admin.deepseekUrl') : provider === 'gemini' ? t('admin.geminiUrl') : provider === 'openrouter' ? t('admin.openrouterUrl') : provider === 'trustedrouter' ? t('admin.trustedrouterUrl') : t('admin.ollamaUrl');
  const urlPlaceholder = provider === 'vllm' ? 'http://localhost:8000' : provider === 'lmstudio' ? 'http://localhost:1234' : provider === 'deepseek' ? 'https://api.deepseek.com' : provider === 'gemini' ? 'https://generativelanguage.googleapis.com/v1beta/openai' : provider === 'openrouter' ? 'https://openrouter.ai/api/v1' : provider === 'trustedrouter' ? 'https://api.trustedrouter.com/v1' : 'http://localhost:11434';
  const modelLabel = provider === 'vllm' ? t('admin.vllmModel') : provider === 'lmstudio' ? t('admin.lmstudioModel') : provider === 'deepseek' ? t('admin.deepseekModel') : provider === 'gemini' ? t('admin.geminiModel') : provider === 'openrouter' ? t('admin.openrouterModel') : provider === 'trustedrouter' ? t('admin.trustedrouterModel') : t('admin.ollamaModel');
  const modelPlaceholder = provider === 'vllm' ? 'Qwen3.8-27B' : provider === 'lmstudio' ? 'qwen2.5-7b-instruct' : provider === 'deepseek' ? 'deepseek-chat' : provider === 'gemini' ? 'gemini-3.8-flash' : provider === 'openrouter' ? 'deepseek/deepseek-v4-flash' : provider === 'trustedrouter' ? 'deepseek/deepseek-v4.1-flash' : 'gemma3:27b';
  function setActiveUrl(v: string) {
    setS((cur) => provider === 'vllm' ? { ...cur, vllm_url: v } : provider === 'lmstudio' ? { ...cur, lmstudio_url: v } : provider === 'deepseek' ? { ...cur, deepseek_url: v } : provider === 'gemini' ? { ...cur, gemini_url: v } : provider === 'openrouter' ? { ...cur, openrouter_url: v } : provider === 'trustedrouter' ? { ...cur, trustedrouter_url: v } : { ...cur, ollama_url: v });
  }
  function setActiveModel(v: string) {
    setS((cur) => provider === 'vllm' ? { ...cur, vllm_model: v } : provider === 'lmstudio' ? { ...cur, lmstudio_model: v } : provider === 'deepseek' ? { ...cur, deepseek_model: v } : provider === 'gemini' ? { ...cur, gemini_model: v } : provider === 'openrouter' ? { ...cur, openrouter_model: v } : provider === 'trustedrouter' ? { ...cur, trustedrouter_model: v } : { ...cur, ollama_model: v });
  }

  useEffect(() => { void loadSettings(); }, []);

  // Auto-load models on first load, provider switch, and whenever the user
  // pastes a different URL for the currently-selected provider.
  useEffect(() => {
    if (!hydrated) return;
    setModels([]); setOllamaStatus(null); setAllResults(null);
    // activeUrlForTest, not activeUrl: DeepSeek and Gemini are normally left
    // blank (meaning the official endpoint), and gating on the raw field left
    // their model list — and so the model auto-pick — empty until the admin
    // clicked Test by hand.
    if (activeUrlForTest) void fetchModels(activeUrlForTest, /* silent */ true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hydrated, provider, activeUrlForTest]);

  async function fetchModels(url: string, silent = false) {
    if (!url) return;
    setLoadingModels(true);
    if (!silent) setOllamaStatus(null);
    try {
      const r = await api.post<{ ok: boolean; models?: { name: string }[]; error?: string; hint?: string }>(
        '/api/admin/test/ollama',
        { url, provider, ...(activeKey ? { api_key: activeKey } : {}) }
      );
      if (r.ok) {
        const ns = (r.models ?? []).map((m) => m.name).sort();
        setModels(ns);
        setOllamaStatus({ ok: true, msg: t('admin.modelsFound', { count: ns.length }) });
        const preferredDefault = provider === 'gemini' ? 'gemini-3.8-flash' : provider === 'deepseek' ? 'deepseek-chat' : provider === 'openrouter' ? 'deepseek/deepseek-v4-flash' : provider === 'trustedrouter' ? 'deepseek/deepseek-v4.1-flash' : undefined;
        const picked = (preferredDefault && ns.includes(preferredDefault)) ? preferredDefault : ns[0];
        if (!activeModel && picked) setActiveModel(picked);
      } else {
        setModels([]);
        const errorMsg = keyMissingMsg(r.error) ?? r.error ?? t('admin.connectionFailed');
        setOllamaStatus({ ok: false, msg: errorMsg, hint: r.hint });
      }
    } catch (e) {
      setModels([]);
      setOllamaStatus({ ok: false, msg: (e as Error).message });
    } finally {
      setLoadingModels(false);
    }
  }

  async function testStockfish() {
    setStockfishStatus(null);
    const r = await api.post<{ ok: boolean; name?: string; error?: string }>('/api/admin/test/stockfish', { path: s.stockfish_path });
    setStockfishStatus({ ok: r.ok, msg: r.ok ? (r.name ?? t('admin.ok')) : (r.error ?? t('admin.failed')) });
  }

  async function save() {
    const payload: Record<string, unknown> = {
      ...s,
      // Only send the API key when the admin typed a new one — empty leaves the
      // stored secret untouched (same contract as the SMTP password).
      ...(deepseekKey ? { deepseek_api_key: deepseekKey } : {}),
      ...(geminiKey ? { gemini_api_key: geminiKey } : {}),
      ...(openrouterKey ? { openrouter_api_key: openrouterKey } : {}),
      ...(trustedrouterKey ? { trustedrouter_api_key: trustedrouterKey } : {}),
    };
    // The field is read-only while the env var supplies it, so what it holds is
    // the env value — don't write that into the settings table.
    if (s.gemini_reasoning_effort_env_override) delete payload.gemini_reasoning_effort;
    await api.patch('/api/admin/system', payload);
    if (deepseekKey) { setDeepseekKeySet(true); setDeepseekKey(''); }
    if (geminiKey) { setGeminiKeySet(true); setGeminiKey(''); }
    if (openrouterKey) { setOpenrouterKeySet(true); setOpenrouterKey(''); }
    if (trustedrouterKey) { setTrustedrouterKeySet(true); setTrustedrouterKey(''); }
    // This is the button people reach for. It used to save only the coach and
    // engine fields, so a changed signup mode was silently lost unless "Save
    // email settings" further down was clicked instead.
    await saveMail();
    if (ttsRef.current && !await ttsRef.current.save()) return;
    setSaved(true); setTimeout(() => setSaved(false), 1500);
  }

  async function testAllModels() {
    if (!activeUrlForTest) return;
    // It tests every model the host serves, as the button says. On a hosted
    // provider that is one paid call per model (up to 30s each); Google serves
    // dozens, OpenRouter and TrustedRouter hundreds — so say so before spending the admin's
    // money and their minutes.
    if (isHosted) {
      const warning = models.length
        ? t('admin.testAllModelsConfirm', { models: models.length, provider: providerLabel(provider) })
        : t('admin.testAllModelsConfirmUnknown', { provider: providerLabel(provider) });
      if (!confirm(warning)) return;
    }
    setAllTesting(true); setAllResults(null);
    try {
      const r = await api.post<{ ok: boolean; results?: Array<{ model: string; ok: boolean; latencyMs: number; sample?: string; error?: string }>; error?: string }>(
        '/api/admin/test/ollama-models',
        {
          url: activeUrlForTest,
          provider,
          ...(activeKey ? { api_key: activeKey } : {}),
          ...(provider === 'gemini' ? { reasoning_effort: s.gemini_reasoning_effort ?? 'none' } : {}),
        }
      );
      if (r.ok && r.results) setAllResults(r.results);
      else {
        const errorMsg = keyMissingMsg(r.error) ?? r.error ?? 'failed';
        setAllResults([{ model: 'all', ok: false, latencyMs: 0, error: errorMsg }]);
      }
    } finally { setAllTesting(false); }
  }

  return (
    <div className="mx-auto max-w-3xl space-y-6 pb-20">
      <header>
        <h1 className="text-3xl font-bold tracking-tight">{t('admin.system')}</h1>
        <p className="mt-1 text-sm text-ink-500">{t('admin.system_intro')}</p>
      </header>

      {authDisabled && (
        <div role="alert" className="flex items-start gap-2 rounded-xl border border-amber-300/50 bg-amber-50 px-4 py-3 text-sm text-amber-700 dark:border-amber-700/40 dark:bg-amber-900/20 dark:text-amber-300">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{t('admin.authDisabledWarning')}</span>
        </div>
      )}

      <section className="card overflow-hidden">
        <div className="flex items-center gap-3 border-b border-ink-100 bg-ink-50/60 px-5 py-3 dark:border-ink-700 dark:bg-ink-900/40">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-accent-500/15 text-accent-600">
            <Sparkles className="h-4 w-4" />
          </div>
          <div>
            <h2 className="font-semibold">{t('admin.ollamaConfig')}</h2>
            <p className="text-xs text-ink-500">{t('admin.llmDesc')}</p>
          </div>
        </div>
        <div className="space-y-4 p-5">
          <div className="inline-flex flex-wrap rounded-xl border border-ink-200 p-1 dark:border-ink-700">
            {(['ollama', 'lmstudio', 'vllm', 'deepseek', 'gemini', 'openrouter', 'trustedrouter'] as const).map((p) => (
              <button
                key={p}
                onClick={() => setS({ ...s, llm_provider: p })}
                disabled={coachEnv?.provider}
                className={`rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${
                  provider === p ? 'bg-accent-500 text-white' : coachEnv?.provider ? 'text-ink-500 opacity-50' : 'text-ink-500 hover:text-ink-700 dark:hover:text-ink-200'
                }`}
              >
                {providerLabel(p)}
              </button>
            ))}
          </div>
          {coachEnv?.provider && <EnvNote name="COACH_PROVIDER" />}
          <div>
            <label className="label mb-1 block">{urlLabel}</label>
            <div className="flex gap-2">
              <input className="input" value={activeUrl} onChange={(e) => setActiveUrl(e.target.value)} placeholder={urlPlaceholder} disabled={coachEnv?.url} />
              <button onClick={() => fetchModels(activeUrlForTest)} className="btn-secondary text-sm" disabled={!activeUrlForTest || loadingModels}>
                {loadingModels ? <Loader2 className="h-4 w-4 animate-spin" /> : t('common.test')}
              </button>
            </div>
            {coachEnv?.url && <EnvNote name="COACH_URL" />}
            {ollamaStatus && (
              <div className={`mt-2 flex items-center gap-1 text-sm ${ollamaStatus.ok ? 'text-accent-600' : 'text-bad'}`}>
                {ollamaStatus.ok ? <CheckCircle2 className="h-4 w-4" /> : <AlertCircle className="h-4 w-4" />}
                {ollamaStatus.msg}
              </div>
            )}
            {ollamaStatus?.hint && <p className="mt-1 text-xs text-ink-500">{t(`setup.llmHint.${ollamaStatus.hint}`)}</p>}
          </div>
          {provider === 'deepseek' && (
            <div>
              <label className="label mb-1 block">{t('admin.deepseekKey')}</label>
              <input className="input" type="password" autoComplete="new-password" value={deepseekKey} disabled={keyFromCoachEnv}
                onChange={(e) => {
                  setDeepseekKey(e.target.value);
                  if (ollamaStatus && !ollamaStatus.ok) setOllamaStatus(null);
                }} placeholder={deepseekKeySet ? '••••••••' : 'sk-…'} />
              {keyFromCoachEnv ? (
                <EnvNote name="COACH_API_KEY" />
              ) : deepseekEnvOverride ? (
                <p className="mt-1 flex items-center gap-1 text-xs text-amber-600 dark:text-amber-400"><AlertCircle className="h-3.5 w-3.5" /> {t('admin.deepseekKeyEnv')}</p>
              ) : deepseekKeySet && !deepseekKey ? (
                <p className="mt-1 text-xs text-ink-400">{t('admin.deepseekKeySaved')}</p>
              ) : (
                <p className="mt-1 text-xs text-ink-400">{t('admin.deepseekKeyHint')}</p>
              )}
            </div>
          )}
          {provider === 'openrouter' && (
            <div>
              <div className="mb-1 flex items-center justify-between">
                <label className="label">{t('admin.openrouterKey')}</label>
                <a
                  href="https://openrouter.ai/settings/keys"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-xs text-accent-600 hover:underline"
                >
                  {t('admin.getOpenrouterKey')} ↗
                </a>
              </div>
              <input className="input" type="password" autoComplete="new-password" value={openrouterKey} disabled={keyFromCoachEnv}
                onChange={(e) => {
                  setOpenrouterKey(e.target.value);
                  if (ollamaStatus && !ollamaStatus.ok) setOllamaStatus(null);
                }} placeholder={openrouterKeySet ? '••••••••' : 'sk-or-…'} />
              {keyFromCoachEnv ? (
                <EnvNote name="COACH_API_KEY" />
              ) : openrouterEnvOverride ? (
                <p className="mt-1 flex items-center gap-1 text-xs text-amber-600 dark:text-amber-400"><AlertCircle className="h-3.5 w-3.5" /> {t('admin.openrouterKeyEnv')}</p>
              ) : openrouterKeySet && !openrouterKey ? (
                <p className="mt-1 text-xs text-ink-400">{t('admin.openrouterKeySaved')}</p>
              ) : (
                <p className="mt-1 text-xs text-ink-400">{t('admin.openrouterKeyHint')}</p>
              )}
            </div>
          )}
          {provider === 'trustedrouter' && (
            <div>
              <div className="mb-1 flex items-center justify-between">
                <label className="label">{t('admin.trustedrouterKey')}</label>
                <a
                  href="https://trustedrouter.com/console/api-keys?utm_source=patzer"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-xs text-accent-600 hover:underline"
                >
                  {t('admin.getTrustedrouterKey')} ↗
                </a>
              </div>
              <input className="input" type="password" autoComplete="new-password" value={trustedrouterKey} disabled={keyFromCoachEnv}
                onChange={(e) => {
                  setTrustedrouterKey(e.target.value);
                  if (ollamaStatus && !ollamaStatus.ok) setOllamaStatus(null);
                }} placeholder={trustedrouterKeySet ? '••••••••' : 'sk-tr-…'} />
              {keyFromCoachEnv ? (
                <EnvNote name="COACH_API_KEY" />
              ) : trustedrouterEnvOverride ? (
                <p className="mt-1 flex items-center gap-1 text-xs text-amber-600 dark:text-amber-400"><AlertCircle className="h-3.5 w-3.5" /> {t('admin.trustedrouterKeyEnv')}</p>
              ) : trustedrouterKeySet && !trustedrouterKey ? (
                <p className="mt-1 text-xs text-ink-400">{t('admin.trustedrouterKeySaved')}</p>
              ) : (
                <p className="mt-1 text-xs text-ink-400">{t('admin.trustedrouterKeyHint')}</p>
              )}
            </div>
          )}
          {provider === 'gemini' && (
            <>
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="label">{t('admin.geminiKey')}</label>
                  <a
                    href="https://aistudio.google.com/"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-xs text-accent-600 hover:underline"
                  >
                    {t('admin.getGeminiKey')} ↗
                  </a>
                </div>
                <input className="input" type="password" autoComplete="new-password" value={geminiKey} disabled={keyFromCoachEnv}
                  onChange={(e) => {
                    setGeminiKey(e.target.value);
                    if (ollamaStatus && !ollamaStatus.ok) setOllamaStatus(null);
                  }} placeholder={geminiKeySet ? '••••••••' : 'AIza…'} />
                {keyFromCoachEnv ? (
                  <EnvNote name="COACH_API_KEY" />
                ) : geminiEnvOverride ? (
                  <p className="mt-1 flex items-center gap-1 text-xs text-amber-600 dark:text-amber-400"><AlertCircle className="h-3.5 w-3.5" /> {t('admin.geminiKeyEnv')}</p>
                ) : geminiKeySet && !geminiKey ? (
                  <p className="mt-1 text-xs text-ink-400">{t('admin.geminiKeySaved')}</p>
                ) : (
                  <p className="mt-1 text-xs text-ink-400">{t('admin.geminiKeyHint')}</p>
                )}
              </div>
              <div>
                <label className="label mb-1 block">{t('admin.geminiReasoningEffort')}</label>
                <select
                  className="input"
                  value={s.gemini_reasoning_effort ?? 'none'}
                  onChange={(e) => setS({ ...s, gemini_reasoning_effort: e.target.value as 'none' | 'low' | 'medium' | 'high' })}
                  disabled={s.gemini_reasoning_effort_env_override}
                >
                  <option value="none">{t('admin.geminiReasoningEffortNone')}</option>
                  <option value="low">{t('admin.geminiReasoningEffortLow')}</option>
                  <option value="medium">{t('admin.geminiReasoningEffortMedium')}</option>
                  <option value="high">{t('admin.geminiReasoningEffortHigh')}</option>
                </select>
                {s.gemini_reasoning_effort_env_override ? (
                  <p className="mt-1 flex items-center gap-1 text-xs text-amber-600 dark:text-amber-400">
                    <AlertCircle className="h-3.5 w-3.5" /> {t('admin.geminiReasoningEffortEnv')}
                  </p>
                ) : (
                  <p className="mt-1 text-xs text-ink-400 leading-relaxed">
                    {t('admin.geminiReasoningEffortHelp')}
                  </p>
                )}
              </div>
            </>
          )}
          <div>
            <label className="label mb-1 block">{modelLabel}</label>
            <button onClick={testAllModels} disabled={!activeUrlForTest || allTesting} className="btn-secondary text-xs">
            {allTesting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FlaskConical className="h-3.5 w-3.5" />}
            {t('admin.testAllModels')}
          </button>
          {allResults && (
            <div className="overflow-hidden rounded-xl border border-ink-200 dark:border-ink-700">
              <table className="w-full text-xs">
                <thead className="bg-ink-50 text-[11px] uppercase tracking-wider text-ink-500 dark:bg-ink-900">
                  <tr>
                    <th className="px-3 py-2 text-left">{t('admin.colModel')}</th>
                    <th className="px-3 py-2 text-left">{t('admin.colStatus')}</th>
                    <th className="px-3 py-2 text-right">{t('admin.colLatency')}</th>
                    <th className="px-3 py-2 text-left">{t('admin.colSample')}</th>
                  </tr>
                </thead>
                <tbody>
                  {allResults.map((r) => (
                    <tr key={r.model} className="border-t border-ink-100 dark:border-ink-800">
                      <td className="px-3 py-2 font-mono">{r.model}</td>
                      <td className="px-3 py-2">
                        {r.ok ? <span className="inline-flex items-center gap-1 text-accent-600"><CheckCircle2 className="h-3 w-3" />{t('admin.ok')}</span>
                          : <span className="inline-flex items-center gap-1 text-bad"><AlertCircle className="h-3 w-3" />{t('admin.fail')}</span>}
                      </td>
                      <td className="px-3 py-2 text-right font-mono text-ink-500">{r.latencyMs}ms</td>
                      <td className="px-3 py-2 truncate text-ink-500" title={r.sample ?? r.error ?? ''}>{r.sample ?? r.error ?? ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {loadingModels ? (
              <div className="flex h-10 items-center gap-2 rounded-xl bg-ink-100 px-3 text-sm text-ink-500 dark:bg-ink-800">
                <Loader2 className="h-4 w-4 animate-spin" /> {t('admin.loadingModels', { provider: providerLabel(provider) })}
              </div>
            ) : models.length > 0 ? (
              <select className="input" value={activeModel} onChange={(e) => setActiveModel(e.target.value)} disabled={coachEnv?.model}>
                {/* The saved model isn't on this server (another URL, or it was
                    removed). Without its own option the browser showed the first
                    model while the saved one stayed — and with a single model
                    there was nothing to pick, so Save kept the missing one. */}
                {activeModel && !models.includes(activeModel) && (
                  <option value={activeModel}>{t('admin.modelMissing', { model: activeModel })}</option>
                )}
                {models.map((m) => <option key={m} value={m}>{m}</option>)}
              </select>
            ) : (
              <div className="space-y-1">
                <input className="input" value={activeModel} onChange={(e) => setActiveModel(e.target.value)} placeholder={modelPlaceholder} disabled={coachEnv?.model} />
                <p className="text-xs text-ink-400">{t('admin.noModels')}</p>
              </div>
            )}
            {coachEnv?.model && <EnvNote name="COACH_MODEL" />}
          </div>
          {/* Runtime panel — shows the model the coach actually called last, so
              admins can verify the saved setting is being honored. Updates only
              after at least one coach call has fired since server boot. */}
          {runtime && (
            <div className="rounded-xl border border-ink-200 bg-ink-50/50 p-3 text-xs dark:border-ink-700 dark:bg-ink-900/30">
              <div className="mb-2 flex items-center justify-between">
                <span className="font-semibold uppercase tracking-wide text-ink-500">{t('admin.runtime')}</span>
                <button onClick={() => void loadSettings()} className="text-ink-500 hover:text-ink-700 dark:hover:text-ink-200">{t('admin.refresh')}</button>
              </div>
              <div className="grid grid-cols-[7rem_1fr] gap-y-1">
                <span className="text-ink-500">{t('admin.lastModel')}</span>
                <span className="font-mono">{runtime.last_model_used ?? <span className="text-ink-400">{t('admin.noCoachCall')}</span>}</span>
                <span className="text-ink-500">{t('admin.coachCalls')}</span>
                <span className="font-mono">{runtime.call_count} {runtime.p95_ms != null && <span className="text-ink-400">(p95 {runtime.p95_ms}ms)</span>}</span>
                {runtime.last_error && (<>
                  <span className="text-ink-500">{t('admin.lastError')}</span>
                  <span className="font-mono text-bad">{runtime.last_error}</span>
                </>)}
              </div>
            </div>
          )}
        </div>
      </section>

      <LlmUsage />

      <TextToSpeech ref={ttsRef} />

      <section className="card overflow-hidden">
        <div className="flex items-center gap-3 border-b border-ink-100 bg-ink-50/60 px-5 py-3 dark:border-ink-700 dark:bg-ink-900/40">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-amber-500/15 text-amber-600">
            <Cpu className="h-4 w-4" />
          </div>
          <div>
            <h2 className="font-semibold">{t('admin.stockfishConfig')}</h2>
            <p className="text-xs text-ink-500">{t('admin.stockfishDesc')}</p>
          </div>
        </div>
        <div className="space-y-4 p-5">
          <p className="text-xs text-ink-400">
            <Trans i18nKey="admin.engineBackendNote" components={{ code: <code className="font-mono" /> }} />
          </p>
          <div>
            <label className="label mb-1 block">{t('admin.stockfishPath')}</label>
            <div className="flex gap-2">
              <input className="input" value={s.stockfish_path ?? ''} onChange={(e) => setS({ ...s, stockfish_path: e.target.value })} placeholder={t('admin.autoDetect')} />
              <button onClick={testStockfish} className="btn-secondary text-sm">{t('common.test')}</button>
            </div>
            <p className="mt-1 text-xs text-ink-400">{t('admin.stockfishPathHelp')}</p>
            {stockfishStatus && (
              <div className={`mt-2 flex items-center gap-1 text-sm ${stockfishStatus.ok ? 'text-accent-600' : 'text-bad'}`}>
                {stockfishStatus.ok ? <CheckCircle2 className="h-4 w-4" /> : <AlertCircle className="h-4 w-4" />}
                {t('admin.engineFound', { name: stockfishStatus.msg })}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* ---- Signup ---- */}
      <section className="card overflow-hidden">
        <div className="flex items-center gap-3 border-b border-ink-100 bg-ink-50/60 px-5 py-3 dark:border-ink-700 dark:bg-ink-900/40">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-600">
            <UserPlus className="h-4 w-4" />
          </div>
          <div>
            <h2 className="font-semibold">{t('admin.signupConfig')}</h2>
            <p className="text-xs text-ink-500">{t('admin.signupConfigIntro')}</p>
          </div>
        </div>
        <div className="space-y-4 p-5">
          <ToggleRow checked={mail.update_check_enabled} onChange={(v) => setMail({ ...mail, update_check_enabled: v })}
            label={t('update.checkTitle', { defaultValue: 'Check for updates' })}
            hint={t('update.checkHelp', { defaultValue: 'Once every six hours, Patzer asks GitHub whether a newer release exists.' })} />
          <fieldset>
            <legend className="text-sm font-medium">{t('admin.signupMode')}</legend>
            <div className="mt-2 grid gap-2 sm:grid-cols-3">
              {SIGNUP_MODES.map((m) => (
                <label key={m} className={`cursor-pointer rounded-xl border p-3 transition-colors ${
                  mail.signup_mode === m
                    ? 'border-accent-500 bg-accent-500/10'
                    : 'border-ink-200 hover:border-ink-300 dark:border-ink-700 dark:hover:border-ink-600'
                }`}>
                  <span className="flex items-center gap-2 text-sm font-medium">
                    <input type="radio" name="signup_mode" value={m} checked={mail.signup_mode === m}
                      onChange={() => setMail({ ...mail, signup_mode: m })} />
                    {t(`admin.signupModes.${m}`)}
                  </span>
                  <span className="mt-1 block text-xs text-ink-400">{t(`admin.signupModes.${m}Hint`)}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <ToggleRow checked={mail.require_email_verification} onChange={(v) => setMail({ ...mail, require_email_verification: v })}
            label={t('admin.requireVerification')} hint={emailEnabled ? t('admin.requireVerificationHint') : t('admin.requireVerificationNeedsSmtp')}
            disabled={!emailEnabled} />
          <ToggleRow checked={mail.notify_admin_on_signup} onChange={(v) => setMail({ ...mail, notify_admin_on_signup: v })}
            label={t('admin.notifyAdmins')} hint={t('admin.notifyAdminsHint')} disabled={!emailEnabled} />
          <div>
            <label className="label mb-1 block">{t('admin.publicBaseUrl')}</label>
            <input className="input" value={mail.public_base_url} onChange={(e) => setMail({ ...mail, public_base_url: e.target.value })} placeholder="http://ardi:8800" />
            <p className="mt-1 text-xs text-ink-400">{t('admin.publicBaseUrlHint')}</p>
          </div>
        </div>
      </section>

      {/* ---- SMTP / email ---- */}
      <section className="card overflow-hidden">
        <div className="flex items-center gap-3 border-b border-ink-100 bg-ink-50/60 px-5 py-3 dark:border-ink-700 dark:bg-ink-900/40">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-sky-500/15 text-sky-600">
            <Mail className="h-4 w-4" />
          </div>
          <div className="flex-1">
            <h2 className="font-semibold">{t('admin.smtpConfig')}</h2>
            <p className="text-xs text-ink-500">{t('admin.smtpConfigIntro')}</p>
          </div>
          <span className={`badge ${emailEnabled ? 'bg-accent-100 text-accent-700' : 'bg-ink-100 text-ink-500 dark:bg-ink-700 dark:text-ink-300'}`}>
            {emailEnabled ? t('admin.smtpOn') : t('admin.smtpOff')}
          </span>
        </div>
        <div className="space-y-4 p-5">
          {smtpEnvOverride && (
            <div className="flex items-start gap-2 rounded-xl border border-amber-300/50 bg-amber-50 px-3 py-2 text-xs text-amber-700 dark:border-amber-700/40 dark:bg-amber-900/20 dark:text-amber-300">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {t('admin.smtpEnvOverride')}
            </div>
          )}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label className="label mb-1 block">{t('admin.smtpHost')}</label>
              <input className="input" value={mail.smtp_host} onChange={(e) => setMail({ ...mail, smtp_host: e.target.value })} placeholder="smtp.gmail.com" />
            </div>
            <div>
              <label className="label mb-1 block">{t('admin.smtpPort')}</label>
              <input className="input" inputMode="numeric" value={mail.smtp_port} onChange={(e) => setMail({ ...mail, smtp_port: e.target.value.replace(/[^0-9]/g, '') })} placeholder="587" />
            </div>
          </div>
          <ToggleRow checked={mail.smtp_secure} onChange={(v) => setMail({ ...mail, smtp_secure: v })}
            label={t('admin.smtpSecure')} hint={t('admin.smtpSecureHint')} />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="label mb-1 block">{t('admin.smtpUser')}</label>
              <input className="input" autoComplete="off" value={mail.smtp_user} onChange={(e) => setMail({ ...mail, smtp_user: e.target.value })} />
            </div>
            <div>
              <label className="label mb-1 block">{t('admin.smtpPass')}</label>
              <input className="input" type="password" autoComplete="new-password" value={smtpPass}
                onChange={(e) => setSmtpPass(e.target.value)} placeholder={smtpPassSet ? '••••••••' : ''} />
              {smtpPassSet && !smtpPass && <p className="mt-1 text-xs text-ink-400">{t('admin.smtpPassKept')}</p>}
            </div>
          </div>
          <div>
            <label className="label mb-1 block">{t('admin.smtpFrom')}</label>
            <input className="input" value={mail.smtp_from} onChange={(e) => setMail({ ...mail, smtp_from: e.target.value })} placeholder="Patzer <chess@example.com>" />
          </div>

          <div className="flex justify-end">
            <button onClick={saveMail} disabled={mailBusy} className="btn-primary">
              <Save className="h-4 w-4" /> {mailSaved ? t('settings.saved') : t('admin.saveEmailSettings')}
            </button>
          </div>

          {/* Send-test row — uses the SAVED config, so prompt to save first. */}
          <div className="rounded-xl border border-ink-200 bg-ink-50/50 p-3 dark:border-ink-700 dark:bg-ink-900/30">
            <label className="label mb-1 block">{t('admin.sendTestEmail')}</label>
            <div className="flex gap-2">
              <input className="input" type="email" value={testTo} onChange={(e) => setTestTo(e.target.value)} placeholder="you@example.com" />
              <button onClick={sendTestEmail} disabled={testing || !testTo} className="btn-secondary text-sm whitespace-nowrap">
                {testing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />} {t('admin.send')}
              </button>
            </div>
            <p className="mt-1 text-xs text-ink-400">{t('admin.sendTestEmailHint')}</p>
            {testStatus && (
              <div className={`mt-2 flex items-center gap-1 text-sm ${testStatus.ok ? 'text-accent-600' : 'text-bad'}`}>
                {testStatus.ok ? <CheckCircle2 className="h-4 w-4" /> : <AlertCircle className="h-4 w-4" />} {testStatus.msg}
              </div>
            )}
          </div>
        </div>
      </section>

      <div className="sticky bottom-4 z-10 flex justify-end">
        <button onClick={save} className="btn-primary shadow-lg shadow-ink-900/10">
          <Save className="h-4 w-4" /> {saved ? t('settings.saved') : t('common.save')}
        </button>
      </div>
    </div>
  );
}

function ToggleRow({ checked, onChange, label, hint, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint?: string; disabled?: boolean }) {
  return (
    <label className={`flex items-start justify-between gap-3 ${disabled ? 'opacity-50' : ''}`}>
      <div>
        <div className="text-sm font-medium">{label}</div>
        {hint && <div className="text-xs text-ink-400">{hint}</div>}
      </div>
      <input type="checkbox" className="mt-1 h-4 w-4 shrink-0" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}
