import { Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import { z } from 'zod';
import { db, getSetting, setSetting } from '../db.js';
import { config } from '../config.js';
import { updateCheckEnabled, setUpdateCheckEnabled } from '../updates.js';
import { requireAdmin } from '../auth/middleware.js';
import { hashPassword } from '../auth/passwords.js';
import { destroyUserSessions, SESSION_COOKIE_NAME } from '../auth/sessions.js';
import { connectionHint } from '../coach/connectionHint.js';
import { coachEnv, testConnection, testModel, llmUrl, llmStats, llmProvider, llmModel, deepseekApiKey, geminiApiKey, openrouterApiKey, trustedrouterApiKey, geminiReasoningEffort, type LlmProvider } from '../coach/llm.js';
import { StockfishEngine } from '../chess/stockfish.js';
import {
  TTS_CHOICES, TTS_FIELDS, TTS_SECRETS, TTS_SERVICES, TtsError, configuredServices, defaultChoice, forgetVoices,
  isConfigured, languageChoices, languagesOf, listVoices, setDefaultChoice, setLanguageChoices, speech, ttsConfig,
} from '../tts.js';
import { detectTts, parseHost } from '../ttsDetect.js';
import { DEFAULT_PRICES, priceFor, priceOverrides, setPriceOverrides, usageSummary } from '../coach/usage.js';
import { isMailerConfigured, sendMail, verifyConnection, welcomeTemplate } from '../email/mailer.js';
import {
  signupMode,
  setSignupMode,
  createInvite,
  listInvites,
  revokeInvite,
  deleteInvite,
  inviteStatus,
  formatInviteCode,
  type InviteRow,
} from '../auth/invites.js';
import { publicBaseUrl } from '../publicUrl.js';
import { LANGUAGES, type Profile, type Role } from '../types.js';

const router = new Hono();
router.use('*', requireAdmin);

// ---- Users ----

router.get('/users', (c) => {
  const rows = db.prepare(`
    SELECT u.id, u.username, u.role, u.created_at, u.email, u.email_verified, u.created_via,
           EXISTS (SELECT 1 FROM oidc_identities o WHERE o.user_id = u.id) AS sso_linked,
           p.display_name, p.avatar_emoji, p.language, p.audience,
           i.code AS invite_code, i.note AS invite_note
    FROM users u JOIN profiles p ON p.user_id = u.id
    LEFT JOIN invites i ON i.id = u.invite_id
    ORDER BY u.id
  `).all() as { invite_code: string | null }[];
  const users = rows.map((r) => ({ ...r, invite_code: r.invite_code ? formatInviteCode(r.invite_code) : null }));
  return c.json({ users });
});

const createUserSchema = z.object({
  username: z.string().trim().min(2).max(40),
  password: z.string().min(10).max(200),
  display_name: z.string().trim().min(1).max(60),
  // Optional email so admins can pre-seed an address (enables that user's own
  // password resets later). Empty string is treated as "no email".
  email: z.union([z.string().trim().email().max(200), z.literal('')]).optional(),
  role: z.enum(['admin', 'user']).default('user'),
  language: z.enum(LANGUAGES).default('en'),
  audience: z.enum(['kid', 'beginner', 'intermediate', 'advanced']).default('intermediate'),
  coach_behavior: z.enum(['silent', 'on_demand', 'always_on_pedagogical']).default('on_demand'),
  avatar_emoji: z.string().min(1).max(8).default('♟'),
  tts_enabled: z.boolean().default(false),
});

router.post('/users', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = createUserSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: 'invalid_input', details: parsed.error.flatten() }, 400);
  const d = parsed.data;
  const email = d.email ? d.email : null;
  const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(d.username);
  if (existing) return c.json({ error: 'username_taken' }, 409);
  if (email && db.prepare('SELECT id FROM users WHERE lower(email) = lower(?)').get(email)) {
    return c.json({ error: 'email_taken' }, 409);
  }
  const passwordHash = await hashPassword(d.password);
  // Admin-created accounts are trusted as verified — the admin set the email,
  // not the end user, so there's no inbox to confirm before first login.
  const tx = db.transaction(() => {
    const r = db.prepare(`INSERT INTO users (username, password_hash, role, email, email_verified) VALUES (?, ?, ?, ?, 1)`)
      .run(d.username, passwordHash, d.role, email);
    const id = Number(r.lastInsertRowid);
    db.prepare(`INSERT INTO profiles (user_id, display_name, language, audience, coach_behavior, avatar_emoji, tts_enabled)
                VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(id, d.display_name, d.language, d.audience, d.coach_behavior, d.avatar_emoji, d.tts_enabled ? 1 : 0);
    return id;
  });
  let id: number;
  try {
    id = tx();
  } catch (err) {
    const msg = (err as Error).message || '';
    if (/users\.email|idx_users_email/i.test(msg)) return c.json({ error: 'email_taken' }, 409);
    throw err;
  }
  // Courtesy welcome email so the new user knows their account exists and where
  // to log in. Best-effort — an admin create never fails on a mail problem.
  if (email && isMailerConfigured()) {
    const base = publicBaseUrl(c);
    if (base) {
      const tpl = welcomeTemplate(d.display_name, `${base}/login`);
      void sendMail({ to: email, ...tpl });
    }
  }
  return c.json({ id });
});

const updateUserSchema = z.object({
  role: z.enum(['admin', 'user']).optional(),
  password: z.string().min(10).max(200).optional(),
  display_name: z.string().trim().min(1).max(60).optional(),
  avatar_emoji: z.string().min(1).max(8).optional(),
  language: z.enum(LANGUAGES).optional(),
  audience: z.enum(['kid', 'beginner', 'intermediate', 'advanced']).optional(),
  coach_behavior: z.enum(['silent', 'on_demand', 'always_on_pedagogical']).optional(),
  tts_enabled: z.boolean().optional(),
});

router.patch('/users/:id', async (c) => {
  const id = Number(c.req.param('id'));
  const body = await c.req.json().catch(() => null);
  const parsed = updateUserSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400);
  const d = parsed.data;
  const target = db.prepare('SELECT id, role FROM users WHERE id = ?').get(id) as { id: number; role: Role } | undefined;
  if (!target) return c.json({ error: 'not_found' }, 404);

  if (d.password) {
    const hash = await hashPassword(d.password);
    const me = c.get('user');
    db.transaction(() => {
      db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, id);
      // Like a reset by email: whoever was signed in with the old password is
      // out. Changing your own keeps the browser you are doing it from.
      destroyUserSessions(id, id === me.id ? getCookie(c, SESSION_COOKIE_NAME) : undefined);
    })();
    console.log(`[auth] password_set_by_admin user_id=${id} admin_id=${me.id}`);
  }
  if (d.role) {
    // Block demoting the only admin — the same guard DELETE has — otherwise a
    // single misclick on the last admin permanently locks the console.
    if (d.role === 'user' && target.role === 'admin') {
      const adminCount = (db.prepare(`SELECT COUNT(*) c FROM users WHERE role = 'admin'`).get() as { c: number }).c;
      if (adminCount <= 1) return c.json({ error: 'last_admin' }, 400);
    }
    db.prepare('UPDATE users SET role = ? WHERE id = ?').run(d.role, id);
  }

  const profileFields: string[] = [];
  const profileValues: (string | number)[] = [];
  for (const k of ['display_name', 'avatar_emoji', 'language', 'audience', 'coach_behavior'] as const) {
    if (d[k] !== undefined) { profileFields.push(`${k} = ?`); profileValues.push(d[k] as string); }
  }
  if (d.tts_enabled !== undefined) { profileFields.push('tts_enabled = ?'); profileValues.push(d.tts_enabled ? 1 : 0); }
  if (profileFields.length) {
    profileValues.push(id);
    db.prepare(`UPDATE profiles SET ${profileFields.join(', ')} WHERE user_id = ?`).run(...profileValues);
  }
  return c.json({ ok: true });
});

router.delete('/users/:id', (c) => {
  const id = Number(c.req.param('id'));
  const me = c.get('user');
  if (id === me.id) return c.json({ error: 'cannot_delete_self' }, 400);
  // Prevent deleting last admin
  const adminCount = (db.prepare(`SELECT COUNT(*) c FROM users WHERE role = 'admin'`).get() as { c: number }).c;
  const target = db.prepare('SELECT role FROM users WHERE id = ?').get(id) as { role: Role } | undefined;
  if (!target) return c.json({ error: 'not_found' }, 404);
  if (target.role === 'admin' && adminCount <= 1) return c.json({ error: 'last_admin' }, 400);
  db.prepare('DELETE FROM users WHERE id = ?').run(id);
  return c.json({ ok: true });
});

// ---- Invites (#26) ----

function inviteJson(inv: InviteRow, base: string, usedBy: string[]) {
  const code = formatInviteCode(inv.code);
  return {
    id: inv.id,
    code,
    link: `${base}/signup?invite=${code}`,
    note: inv.note,
    max_uses: inv.max_uses,
    uses: inv.uses,
    expires_at: inv.expires_at,
    language: inv.language,
    audience: inv.audience,
    created_at: inv.created_at,
    revoked_at: inv.revoked_at,
    status: inviteStatus(inv),
    used_by: usedBy,
  };
}

router.get('/invites', (c) => {
  const base = publicBaseUrl(c);
  const usedBy = new Map<number, string[]>();
  const accounts = db.prepare('SELECT invite_id, username FROM users WHERE invite_id IS NOT NULL ORDER BY id').all() as
    { invite_id: number; username: string }[];
  for (const a of accounts) usedBy.set(a.invite_id, [...(usedBy.get(a.invite_id) ?? []), a.username]);
  return c.json({
    signup_mode: signupMode(),
    invites: listInvites().map((inv) => inviteJson(inv, base, usedBy.get(inv.id) ?? [])),
  });
});

// Defaults are the cautious ones: one account, one week.
const createInviteSchema = z.object({
  note: z.string().trim().max(80).optional(),
  max_uses: z.number().int().min(1).max(1000).nullable().default(1),
  expires_in_days: z.number().int().min(1).max(365).nullable().default(7),
  language: z.enum(LANGUAGES).nullable().default(null),
  audience: z.enum(['kid', 'beginner', 'intermediate', 'advanced']).nullable().default(null),
});

router.post('/invites', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = createInviteSchema.safeParse(body ?? {});
  if (!parsed.success) return c.json({ error: 'invalid_input', details: parsed.error.flatten() }, 400);
  const invite = createInvite(parsed.data, c.get('user').id);
  return c.json({ invite: inviteJson(invite, publicBaseUrl(c), []) });
});

router.post('/invites/:id/revoke', (c) => {
  if (!revokeInvite(Number(c.req.param('id')))) return c.json({ error: 'not_found' }, 404);
  return c.json({ ok: true });
});

router.delete('/invites/:id', (c) => {
  if (!deleteInvite(Number(c.req.param('id')))) return c.json({ error: 'not_found' }, 404);
  return c.json({ ok: true });
});

// ---- LLM usage & cost ----

// What the coach has cost, from the token counts each provider reported. The
// prices list the built-in defaults, any admin overrides, and the price in
// force today for the model the coach is set to use.
router.get('/llm-usage', (c) => {
  const provider = llmProvider();
  const model = llmModel();
  return c.json({
    summary: usageSummary(),
    prices: { defaults: DEFAULT_PRICES, overrides: priceOverrides() },
    current: { provider, model, price: model ? priceFor(provider, model) : null },
  });
});

const priceSchema = z.object({
  prices: z.record(
    z.string().trim().min(1).max(120),
    z.object({ in: z.number().min(0).max(1000), out: z.number().min(0).max(1000) }),
  ),
});

router.post('/llm-prices', async (c) => {
  const parsed = priceSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'invalid_input', details: parsed.error.flatten() }, 400);
  setPriceOverrides(parsed.data.prices);
  return c.json({ ok: true, overrides: priceOverrides() });
});

// ---- System settings ----

router.get('/system', async (c) => {
  const stats = llmStats();
  const env = coachEnv();
  return c.json({
    llm_provider: llmProvider(),
    ollama_url: getSetting('ollama_url'),
    ollama_model: getSetting('ollama_model'),
    vllm_url: getSetting('vllm_url'),
    vllm_model: getSetting('vllm_model'),
    lmstudio_url: getSetting('lmstudio_url'),
    lmstudio_model: getSetting('lmstudio_model'),
    deepseek_url: getSetting('deepseek_url') ?? '',
    deepseek_model: getSetting('deepseek_model') ?? '',
    // The API key itself is never returned — only whether one is set (and
    // whether an env var is supplying it, in which case the UI field is read-only).
    deepseek_key_set: !!deepseekApiKey(),
    deepseek_env_override: !!process.env.DEEPSEEK_API_KEY,
    gemini_url: getSetting('gemini_url') ?? '',
    gemini_model: getSetting('gemini_model') ?? '',
    gemini_key_set: !!geminiApiKey(),
    gemini_env_override: !!process.env.GEMINI_API_KEY,
    gemini_reasoning_effort: geminiReasoningEffort(),
    gemini_reasoning_effort_env_override: !!process.env.GEMINI_REASONING_EFFORT,
    openrouter_url: getSetting('openrouter_url') ?? '',
    openrouter_model: getSetting('openrouter_model') ?? '',
    openrouter_key_set: !!openrouterApiKey(),
    openrouter_env_override: !!process.env.OPENROUTER_API_KEY,
    trustedrouter_url: getSetting('trustedrouter_url') ?? '',
    trustedrouter_model: getSetting('trustedrouter_model') ?? '',
    trustedrouter_key_set: !!trustedrouterApiKey(),
    trustedrouter_env_override: !!process.env.TRUSTEDROUTER_API_KEY,
    // COACH_* variables win over the saved settings (#132). The fields they
    // own show what is in force and are read-only in the UI.
    ...(env?.url ? { [`${env.provider}_url`]: env.url } : {}),
    ...(env?.model ? { [`${env.provider}_model`]: env.model } : {}),
    coach_env: { provider: !!env, url: !!env?.url, model: !!env?.model, api_key: !!env?.apiKey },
    stockfish_path: getSetting('stockfish_path'),
    // Live runtime stats so admins can confirm which model the coach is
    // actually calling (the saved setting vs. what runtime resolved to may
    // diverge if the saved model isn't pulled on the Ollama host).
    last_model_used: stats.lastModelUsed,
    last_error: stats.lastError,
    p95_ms: stats.p95Ms,
    call_count: stats.count,

    // AUTH_MODE=none: shown as a standing warning at the top of the page.
    auth_disabled: config.authDisabled,

    // ---- Update check ----
    update_check_enabled: updateCheckEnabled(),

    // ---- Signup + email (v7.7.0) ----
    signup_mode: signupMode(),
    require_email_verification: getSetting('require_email_verification') === '1',
    notify_admin_on_signup: getSetting('notify_admin_on_signup') !== '0',
    public_base_url: getSetting('public_base_url') ?? '',
    // SMTP — note we never return the stored password, only whether one is set,
    // and whether env vars are overriding the DB (in which case the UI fields
    // are informational and the env wins).
    smtp_host: getSetting('smtp_host') ?? '',
    smtp_port: getSetting('smtp_port') ?? '',
    smtp_secure: getSetting('smtp_secure') === '1',
    smtp_user: getSetting('smtp_user') ?? '',
    smtp_from: getSetting('smtp_from') ?? '',
    smtp_pass_set: !!(getSetting('smtp_pass') || process.env.SMTP_PASS),
    smtp_env_override: !!process.env.SMTP_HOST,
    email_enabled: isMailerConfigured(),
  });
});

const systemSchema = z.object({
  llm_provider: z.enum(['ollama', 'vllm', 'deepseek', 'lmstudio', 'gemini', 'openrouter', 'trustedrouter']).optional(),
  ollama_url: z.string().url().or(z.literal('')).optional(),
  ollama_model: z.string().optional(),
  vllm_url: z.string().url().or(z.literal('')).optional(),
  vllm_model: z.string().optional(),
  lmstudio_url: z.string().url().or(z.literal('')).optional(),
  lmstudio_model: z.string().optional(),
  deepseek_url: z.string().url().or(z.literal('')).optional(),
  deepseek_model: z.string().optional(),
  // Only written when a non-empty string is sent; empty/omitted leaves the
  // stored key untouched (so re-saving the form doesn't wipe it).
  deepseek_api_key: z.string().max(255).optional(),
  gemini_url: z.string().url().or(z.literal('')).optional(),
  gemini_model: z.string().optional(),
  gemini_api_key: z.string().max(255).optional(),
  gemini_reasoning_effort: z.enum(['none', 'low', 'medium', 'high']).optional(),
  openrouter_url: z.string().url().or(z.literal('')).optional(),
  openrouter_model: z.string().optional(),
  openrouter_api_key: z.string().max(255).optional(),
  trustedrouter_url: z.string().url().or(z.literal('')).optional(),
  trustedrouter_model: z.string().optional(),
  trustedrouter_api_key: z.string().max(255).optional(),
  stockfish_path: z.string().optional(),
  update_check_enabled: z.boolean().optional(),
  // Signup + email config
  signup_mode: z.enum(['open', 'invite', 'closed']).optional(),
  // Pre-invite on/off switch, still accepted: true = open, false = closed.
  allow_signup: z.boolean().optional(),
  require_email_verification: z.boolean().optional(),
  notify_admin_on_signup: z.boolean().optional(),
  public_base_url: z.string().url().or(z.literal('')).optional(),
  smtp_host: z.string().max(255).optional(),
  smtp_port: z.union([z.number().int().positive().max(65535), z.literal('')]).optional(),
  smtp_secure: z.boolean().optional(),
  smtp_user: z.string().max(255).optional(),
  smtp_from: z.string().max(255).optional(),
  // Only written when a non-empty string is sent; empty/omitted leaves the
  // stored secret untouched (so re-saving the form doesn't wipe the password).
  smtp_pass: z.string().max(255).optional(),
  // Explicit opt-in to clear the stored password.
  smtp_pass_clear: z.boolean().optional(),
});

router.patch('/system', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = systemSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: 'invalid_input', details: parsed.error.flatten() }, 400);
  const d = parsed.data;

  // The form sends its read-only fields back with the values from COACH_*.
  // Storing those would leave them behind after the variables are removed.
  const env = coachEnv();
  const envOwned = new Set<string>();
  if (env) envOwned.add('llm_provider');
  if (env?.url) envOwned.add(`${env.provider}_url`);
  if (env?.model) envOwned.add(`${env.provider}_model`);

  const setStr = (k: string, v: string | undefined) => { if (v !== undefined && !envOwned.has(k)) setSetting(k, v); };
  const setBool = (k: string, v: boolean | undefined) => { if (v !== undefined) setSetting(k, v ? '1' : '0'); };

  setStr('llm_provider', d.llm_provider);
  setStr('ollama_url', d.ollama_url);
  setStr('ollama_model', d.ollama_model);
  setStr('vllm_url', d.vllm_url);
  setStr('vllm_model', d.vllm_model);
  setStr('lmstudio_url', d.lmstudio_url);
  setStr('lmstudio_model', d.lmstudio_model);
  setStr('deepseek_url', d.deepseek_url);
  setStr('deepseek_model', d.deepseek_model);
  if (d.deepseek_api_key) setSetting('deepseek_api_key', d.deepseek_api_key);
  setStr('gemini_url', d.gemini_url);
  setStr('gemini_model', d.gemini_model);
  if (d.gemini_api_key) setSetting('gemini_api_key', d.gemini_api_key);
  setStr('openrouter_url', d.openrouter_url);
  setStr('openrouter_model', d.openrouter_model);
  if (d.openrouter_api_key) setSetting('openrouter_api_key', d.openrouter_api_key);
  setStr('trustedrouter_url', d.trustedrouter_url);
  setStr('trustedrouter_model', d.trustedrouter_model);
  if (d.trustedrouter_api_key) setSetting('trustedrouter_api_key', d.trustedrouter_api_key);
  // While the env var owns this one the UI field is read-only and submits the
  // env value back; storing it would leave that value behind after the var is
  // removed.
  if (!process.env.GEMINI_REASONING_EFFORT) setStr('gemini_reasoning_effort', d.gemini_reasoning_effort);
  setStr('stockfish_path', d.stockfish_path);

  if (d.update_check_enabled !== undefined) setUpdateCheckEnabled(d.update_check_enabled);
  if (d.signup_mode) setSignupMode(d.signup_mode);
  else if (d.allow_signup !== undefined) setSignupMode(d.allow_signup ? 'open' : 'closed');
  setBool('require_email_verification', d.require_email_verification);
  setBool('notify_admin_on_signup', d.notify_admin_on_signup);
  setStr('public_base_url', d.public_base_url);
  setStr('smtp_host', d.smtp_host);
  if (d.smtp_port !== undefined) setSetting('smtp_port', d.smtp_port === '' ? '' : String(d.smtp_port));
  setBool('smtp_secure', d.smtp_secure);
  setStr('smtp_user', d.smtp_user);
  setStr('smtp_from', d.smtp_from);
  if (d.smtp_pass_clear) setSetting('smtp_pass', '');
  else if (d.smtp_pass) setSetting('smtp_pass', d.smtp_pass);

  return c.json({ ok: true });
});

// Send a real test message to the given address using the *saved* SMTP config
// (env or settings). The admin should Save before testing. We verify the
// connection first so a creds/host error reports cleanly instead of as a send
// failure.
const testEmailSchema = z.object({ to: z.string().trim().email() });
router.post('/test/email', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = testEmailSchema.safeParse(body);
  if (!parsed.success) return c.json({ ok: false, error: 'invalid_email' }, 400);
  if (!isMailerConfigured()) return c.json({ ok: false, error: 'smtp_not_configured' });
  const conn = await verifyConnection();
  if (!conn.ok) return c.json({ ok: false, error: conn.error ?? 'connection_failed' });
  const res = await sendMail({
    to: parsed.data.to,
    subject: 'Patzer SMTP test',
    text: 'This is a test email from your Patzer server. SMTP is working.',
    html: '<p>This is a test email from your <b>Patzer</b> server. SMTP is working. ♟</p>',
  });
  return c.json({ ok: res.ok, error: res.error });
});

// ---- Text-to-speech ----

const ttsSettings = () => {
  const cfg = ttsConfig();
  return {
    default: defaultChoice(),
    configured: configuredServices(),
    by_language: languageChoices(),
    // A key is never returned, only whether there is one.
    ...Object.fromEntries(TTS_FIELDS.map((f) => (TTS_SECRETS.includes(f) ? [`${f}_set`, !!cfg[f]] : [f, cfg[f]]))),
  };
};
router.get('/tts', (c) => c.json(ttsSettings()));

const httpUrl = z.string().trim().url().regex(/^https?:\/\//i).or(z.literal(''));
const ttsFieldsSchema = z.object({
  tts_piper_url: httpUrl,
  tts_kokoro_url: httpUrl,
  tts_supertonic_url: httpUrl,
  tts_chatterbox_url: httpUrl,
  tts_openai_url: httpUrl,
  // Comma separated; '' is all of them.
  tts_openai_langs: z.string().refine((v) => v === '' || v.split(',').every((l) => (LANGUAGES as readonly string[]).includes(l))),
  tts_openai_model: z.string().trim().max(120),
  tts_elevenlabs_model: z.string().trim().max(120),
  // Becomes part of a host name.
  tts_azure_region: z.string().trim().toLowerCase().regex(/^[a-z0-9]{0,40}$/),
  // '' forgets the saved key; leaving the field out keeps it. No line breaks: it goes into a header.
  tts_openai_key: z.string().trim().max(500).regex(/^[\x21-\x7e]*$/),
  tts_elevenlabs_key: z.string().trim().max(500).regex(/^[\x21-\x7e]*$/),
  tts_google_key: z.string().trim().max(500).regex(/^[\x21-\x7e]*$/),
  tts_azure_key: z.string().trim().max(500).regex(/^[\x21-\x7e]*$/),
}).partial();

router.patch('/tts', async (c) => {
  const parsed = ttsFieldsSchema.extend({
    default: z.enum(TTS_CHOICES).optional(),
    by_language: z.record(z.enum(LANGUAGES), z.enum(TTS_CHOICES).nullable()).optional(),
  }).safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'invalid_input', details: parsed.error.flatten() }, 400);
  const { default: choice, by_language: byLanguage, ...fields } = parsed.data;
  for (const f of TTS_FIELDS) {
    const v = fields[f];
    if (v !== undefined) setSetting(f, v);
  }
  if (choice) setDefaultChoice(choice);
  if (byLanguage) setLanguageChoices(byLanguage);
  forgetVoices();
  return c.json(ttsSettings());
});

/** The languages each service that is set up reads right now; null when it is down. */
router.get('/tts/languages', async (c) => {
  const entries = await Promise.all(configuredServices().map(async (s) => {
    const languages = await listVoices(s).then(() => languagesOf(s), () => null);
    return [s, languages] as const;
  }));
  return c.json(Object.fromEntries(entries));
});

// Looks for local servers in the usual places, or on the machine that is typed in.
router.post('/tts/detect', async (c) => {
  const parsed = z.object({ host: z.string().trim().max(200).optional() }).safeParse(await c.req.json().catch(() => null));
  const host = parsed.data?.host ? parseHost(parsed.data.host) : undefined;
  if (!parsed.success || host === null) return c.json({ error: 'invalid_input' }, 400);
  return c.json({ found: await detectTts(host) });
});

// Tries a service with what is in the form, saved or not, and sends back a
// sentence to listen to.
router.post('/test/tts', async (c) => {
  const parsed = ttsFieldsSchema.extend({
    service: z.enum(TTS_SERVICES), lang: z.enum(LANGUAGES), text: z.string().trim().min(1).max(200),
  }).safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ ok: false, error: 'invalid_input' }, 400);
  const { service, lang, text, ...unsaved } = parsed.data;
  const cfg = ttsConfig(unsaved);
  if (!isConfigured(service, cfg)) return c.json({ ok: false, error: 'not_configured' });
  forgetVoices();
  try {
    const voices = await listVoices(service, cfg);
    const languages = await languagesOf(service, cfg);
    if (!voices.length || !languages.length) return c.json({ ok: false, error: 'no_voice' });
    // Without a voice for the admin's language there is nothing to play, but the service works.
    if (!languages.includes(lang)) return c.json({ ok: true, languages });
    const { data } = await speech(service, { text, lang }, cfg);
    return c.json({ ok: true, languages, audio: data.toString('base64') });
  } catch (e) {
    return c.json({ ok: false, error: e instanceof TtsError ? e.message : 'failed' });
  }
});

// ---- Health checks ----

function bodyProvider(body: unknown): LlmProvider {
  const p = body && typeof body === 'object' && 'provider' in body ? (body as { provider?: unknown }).provider : undefined;
  if (p === 'ollama' || p === 'vllm' || p === 'deepseek' || p === 'lmstudio' || p === 'gemini' || p === 'openrouter' || p === 'trustedrouter') return p;
  return llmProvider();
}

/** A trimmed non-empty string field from a test-button body, or undefined. */
function bodyStr(body: unknown, key: string): string | undefined {
  if (!body || typeof body !== 'object' || !(key in body)) return undefined;
  const v = (body as Record<string, unknown>)[key];
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

// The key the admin typed but hasn't saved yet, so "Test" works before "Save".
const bodyApiKey = (body: unknown) => bodyStr(body, 'api_key');

// Same enum as the saved setting — an unvalidated value would only come back as
// a 400 from Google.
function bodyReasoningEffort(body: unknown): string | undefined {
  const v = bodyStr(body, 'reasoning_effort');
  return v === 'none' || v === 'low' || v === 'medium' || v === 'high' ? v : undefined;
}

router.post('/test/ollama', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const url = (body && typeof body === 'object' && 'url' in body && typeof body.url === 'string')
    ? body.url
    : llmUrl();
  if (!url) return c.json({ ok: false, error: 'no_url_configured' });
  const provider = bodyProvider(body);
  const result = await testConnection(url, provider, bodyApiKey(body));
  if (result.ok || (provider !== 'ollama' && provider !== 'lmstudio')) return c.json(result);
  return c.json({ ...result, hint: connectionHint(url, result.error, undefined, provider) });
});

router.post('/test/ollama-models', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const url = (body && typeof body === 'object' && 'url' in body && typeof body.url === 'string')
    ? body.url
    : llmUrl();
  if (!url) return c.json({ ok: false, error: 'no_url_configured' }, 400);
  const provider = bodyProvider(body);
  const apiKey = bodyApiKey(body);
  const tags = await testConnection(url, provider, apiKey);
  if (!tags.ok) return c.json({ ok: false, error: tags.error });
  // Test each model serially with a 30s budget per model. Every model the host
  // serves, as the button says — on a hosted provider that is a paid call each,
  // which is what the UI warns about before it gets here.
  const results: Array<{ model: string; ok: boolean; latencyMs: number; sample?: string; error?: string }> = [];
  for (const m of tags.models) {
    const r = await testModel(url, m.name, 30_000, provider, apiKey, bodyReasoningEffort(body));
    results.push({ model: m.name, ...r });
  }
  return c.json({ ok: true, results });
});

router.post('/test/stockfish', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const path = (body && typeof body === 'object' && 'path' in body && typeof body.path === 'string' && body.path)
    ? body.path
    : undefined;
  return c.json(await StockfishEngine.test(path));
});

export default router;
