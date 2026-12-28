// Text-to-speech services. The browser's own voices need no server and stay
// the fallback; the services here are set up in Admin → System, and each player
// can pick one of them in Settings → Voice. Keys never leave the server: the
// browser asks Patzer for audio, and Patzer asks the service.
//
//   piper      — local, piper1-gpl's HTTP server
//   kokoro     — local, Kokoro-FastAPI
//   supertonic — local, "supertonic serve" or supertonic-server
//   chatterbox — local, Chatterbox-TTS-Server
//   openai     — any other server with OpenAI's speech API (LocalAI …)
//   elevenlabs, google, azure — cloud, with the admin's own key
//
// OpenAI's own cloud is not on the list: it shuts its speech models down on
// 2027-01-06 with no replacement on that API.

import { createHash } from 'node:crypto';
import { getSetting, setSetting } from './db.js';
import { LANGUAGES, type Language } from './types.js';

export const TTS_SERVICES = ['piper', 'kokoro', 'supertonic', 'chatterbox', 'openai', 'elevenlabs', 'google', 'azure'] as const;
export type TtsService = (typeof TTS_SERVICES)[number];
/** What a player or the admin can pick: a service, or the browser's voices. */
export const TTS_CHOICES = ['browser', ...TTS_SERVICES] as const;
export type TtsChoice = (typeof TTS_CHOICES)[number];

/** `lang` is a language code, or '' for a voice that reads several: those in
 *  `langs`, or any when there is no such list. `model` is the one it belongs to,
 *  for a server that wants to hear it back. */
export interface TtsVoice { id: string; name: string; lang: string; langs?: string[]; model?: string }
export interface TtsAudio { data: Buffer; mime: string }

// The saved fields, by their names in the settings table.
export const TTS_FIELDS = [
  'tts_piper_url', 'tts_kokoro_url', 'tts_supertonic_url', 'tts_chatterbox_url',
  'tts_openai_url', 'tts_openai_model', 'tts_openai_key', 'tts_openai_langs',
  'tts_elevenlabs_key', 'tts_elevenlabs_model', 'tts_google_key', 'tts_azure_key', 'tts_azure_region',
] as const;
export type TtsField = (typeof TTS_FIELDS)[number];
export const TTS_SECRETS: readonly TtsField[] = ['tts_openai_key', 'tts_elevenlabs_key', 'tts_google_key', 'tts_azure_key'];
export type TtsConfig = Record<TtsField, string>;

const ELEVENLABS_MODEL = 'eleven_flash_v2_5';
const VOICES_TIMEOUT_MS = 5_000;
const SPEAK_TIMEOUT_MS = 30_000;

/** The saved settings, with any unsaved values from the form on top. */
export function ttsConfig(unsaved: Partial<TtsConfig> = {}): TtsConfig {
  return Object.fromEntries(TTS_FIELDS.map((f) => [f, (unsaved[f] || getSetting(f) || '').trim()])) as TtsConfig;
}

export function isConfigured(service: TtsService, cfg = ttsConfig()): boolean {
  switch (service) {
    case 'piper': case 'kokoro': case 'supertonic': case 'chatterbox': case 'openai':
      return !!cfg[`tts_${service}_url`];
    case 'elevenlabs': return !!cfg.tts_elevenlabs_key;
    case 'google': return !!cfg.tts_google_key;
    case 'azure': return !!(cfg.tts_azure_key && cfg.tts_azure_region);
  }
}

export const configuredServices = (): TtsService[] => TTS_SERVICES.filter((s) => isConfigured(s));

const asChoice = (v: string | null | undefined): TtsChoice | null => TTS_CHOICES.find((s) => s === v) ?? null;
const usable = (choice: TtsChoice | null): choice is TtsChoice => !!choice && (choice === 'browser' || isConfigured(choice));

/** The admin's pick for everyone who has not picked their own. */
export function defaultChoice(): TtsChoice {
  const saved = asChoice(getSetting('tts_default'));
  return usable(saved) ? saved : 'browser';
}
export const setDefaultChoice = (choice: TtsChoice): void => setSetting('tts_default', choice);

/** The languages the admin gave to another service than the default. */
export function languageChoices(): Partial<Record<Language, TtsChoice>> {
  let saved: Record<string, string>;
  try { saved = JSON.parse(getSetting('tts_by_language') || '{}') ?? {}; } catch { return {}; }
  return Object.fromEntries(LANGUAGES.flatMap((l) => {
    const choice = asChoice(saved[l]);
    return usable(choice) ? [[l, choice]] : [];
  }));
}
/** Changes the languages named here; null gives one back to the default. */
export function setLanguageChoices(changes: Partial<Record<Language, TtsChoice | null>>): void {
  const next = Object.entries({ ...languageChoices(), ...changes }).filter(([, choice]) => choice);
  setSetting('tts_by_language', JSON.stringify(Object.fromEntries(next)));
}

/** What this player hears in this language: their own pick while it still works,
 *  else the admin's pick for the language, else the default. */
export function choiceFor(picked: string | null | undefined, lang: Language): TtsChoice {
  const own = asChoice(picked);
  return usable(own) ? own : languageChoices()[lang] ?? defaultChoice();
}

/** The languages this player hears from a service rather than from the device. */
export async function languagesFor(picked: string | null | undefined): Promise<Language[]> {
  const choices = LANGUAGES.map((l) => choiceFor(picked, l));
  const read = new Map<TtsChoice, Language[]>([['browser', []]]);
  await Promise.all([...new Set(choices)].map(async (s) => { if (s !== 'browser') read.set(s, await languagesOf(s)); }));
  return LANGUAGES.filter((l, i) => read.get(choices[i]!)!.includes(l));
}

// ---- Talking to the services ----

/** A failure with a message fit for the admin. Never holds a key. */
export class TtsError extends Error {}

async function call(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    throw new TtsError((e as Error).name === 'TimeoutError' ? 'timeout' : 'unreachable');
  }
  if (!res.ok) {
    const body = (await res.text().catch(() => '')).replace(/\s+/g, ' ').trim().slice(0, 200);
    throw new TtsError(`HTTP ${res.status}${body ? `: ${body}` : ''}`);
  }
  return res;
}

async function callJson(url: string, init: RequestInit = {}): Promise<unknown> {
  const res = await call(url, init, VOICES_TIMEOUT_MS);
  return res.json().catch(() => { throw new TtsError('not_json'); });
}

const JSON_TYPE = { 'Content-Type': 'application/json' };
const post = (url: string, headers: Record<string, string>, body: unknown): Promise<Response> =>
  call(url, { method: 'POST', headers: { ...JSON_TYPE, ...headers }, body: JSON.stringify(body) }, SPEAK_TIMEOUT_MS);

async function audio(res: Response, fallbackMime: string): Promise<TtsAudio> {
  const type = res.headers.get('content-type')?.split(';')[0]!.trim() ?? '';
  const data = Buffer.from(await res.arrayBuffer());
  if (!data.length || type === 'application/json' || type === 'text/html') throw new TtsError('no_audio');
  return { data, mime: type.startsWith('audio/') ? type : fallbackMime };
}

const base = (url: string): string => url.replace(/\/+$/, '');
/** Both "http://host:8880" and "http://host:8880/v1" are what people type. */
const openaiBase = (url: string): string => `${base(url).replace(/\/v1$/, '')}/v1`;
const bearer = (key: string): Record<string, string> => (key ? { Authorization: `Bearer ${key}` } : {});
const baseLang = (tag: string): string => tag.toLowerCase().split(/[-_]/)[0]!;
const xml = (s: string): string => s.replace(/[<>&'"]/g, (ch) => `&#${ch.charCodeAt(0)};`);
const clamp = (v: number, min: number, max: number): number => Math.min(max, Math.max(min, v));

// Kokoro names its voices by language and gender: "af_heart" is American, female.
const KOKORO_LANG: Record<string, string> = { a: 'en', b: 'en', e: 'es', f: 'fr', h: 'hi', i: 'it', j: 'ja', p: 'pt', z: 'zh' };
// For servers that speak OpenAI's API but do not list their voices.
const OPENAI_NAMES = ['alloy', 'echo', 'fable', 'nova', 'onyx', 'shimmer'];

// Every Supertonic model reads all its languages with every voice.
const SUPERTONIC_LANGS: Record<string, string[]> = {
  supertonic: ['en'],
  'supertonic-2': ['en', 'es', 'fr'],
  'supertonic-3': LANGUAGES.filter((l) => l !== 'fa'),
};
const missing = (e: unknown): boolean => /^HTTP 40[45]/.test((e as Error).message);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

/** Two servers go by this name: Supertone's own "supertonic serve", and supertonic-server. */
async function supertonicVoices(url: string): Promise<TtsVoice[]> {
  const voices = (names: string[], model: string, langs = SUPERTONIC_LANGS[model] ?? SUPERTONIC_LANGS['supertonic-3']!): TtsVoice[] =>
    names.map((id) => ({ id, name: id, lang: '', langs, model }));
  try {
    const { model } = await callJson(`${url}/v1/health`) as { model?: string };
    const { styles } = await callJson(`${url}/v1/styles`) as { styles?: { name: string }[] };
    return voices((styles ?? []).map((v) => v.name), model ?? 'supertonic-3');
  } catch (e) {
    if (!missing(e)) throw e;
    const health = await callJson(`${url}/healthz`) as { model?: string; voices?: unknown; languages?: unknown };
    const langs = strings(health.languages);
    return voices(strings(health.voices), health.model ?? 'supertonic-3', langs.length ? langs : undefined);
  }
}

const LOCALE: Record<Language, string> = {
  en: 'en-US', bg: 'bg-BG', es: 'es-ES', de: 'de-DE', ru: 'ru-RU', fr: 'fr-FR', uk: 'uk-UA', ar: 'ar-XA', fa: 'fa-IR',
};

async function fetchVoices(service: TtsService, cfg: TtsConfig): Promise<TtsVoice[]> {
  switch (service) {
    case 'piper': {
      const list = await callJson(`${base(cfg.tts_piper_url)}/voices`) as Record<string, unknown>;
      // Keys look like "bg_BG-dimitar-medium".
      return Object.keys(list ?? {}).map((id) => ({ id, name: id, lang: baseLang(id.split('-')[0]!) }));
    }
    case 'supertonic': return supertonicVoices(base(cfg.tts_supertonic_url));
    case 'chatterbox': {
      const url = base(cfg.tts_chatterbox_url);
      const [list, info] = await Promise.all([callJson(`${url}/v1/audio/voices`), callJson(`${url}/api/model-info`)]) as [{ voices?: unknown }, { supported_languages?: object }];
      // Voices are sound files, each of which can speak every language of the model.
      const langs = Object.keys(info?.supported_languages ?? { en: 'English' });
      return strings(list?.voices).map((id) => ({ id, name: id.replace(/\.\w+$/, ''), lang: '', langs }));
    }
    case 'kokoro': case 'openai': {
      let list: { voices?: unknown };
      try {
        list = await callJson(`${openaiBase(cfg[`tts_${service}_url`])}/audio/voices`, { headers: service === 'openai' ? bearer(cfg.tts_openai_key) : {} }) as { voices?: unknown };
      } catch (e) {
        // The list is not part of OpenAI's API, so a server may not have it.
        if (service === 'kokoro' || !missing(e)) throw e;
        return OPENAI_NAMES.map((id) => ({ id, name: id, lang: '' }));
      }
      const voices = Array.isArray(list?.voices) ? list.voices : [];
      return voices.flatMap((v: unknown): TtsVoice[] => {
        const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
        const id = typeof v === 'string' ? v : [o.id, o.voice_id, o.name].find((x): x is string => typeof x === 'string');
        if (!id) return [];
        const kokoro = /^([abefhijpz])[fm]_/.exec(id);
        return [{
          id,
          name: typeof o.name === 'string' ? o.name : id,
          lang: typeof o.language === 'string' ? baseLang(o.language) : kokoro ? KOKORO_LANG[kokoro[1]!]! : '',
        }];
      });
    }
    case 'elevenlabs': {
      const list = await callJson('https://api.elevenlabs.io/v2/voices?page_size=100', { headers: { 'xi-api-key': cfg.tts_elevenlabs_key } }) as { voices?: { voice_id: string; name?: string }[] };
      return (list.voices ?? []).map((v) => ({ id: v.voice_id, name: v.name ?? v.voice_id, lang: '' }));
    }
    case 'google': {
      const list = await callJson('https://texttospeech.googleapis.com/v1/voices', { headers: { 'X-Goog-Api-Key': cfg.tts_google_key } }) as { voices?: { name: string; languageCodes?: string[]; ssmlGender?: string }[] };
      // Voices without a language in the name belong to models that need more settings.
      return (list.voices ?? []).filter((v) => /^[a-z]{2,3}-[A-Z]{2}-/.test(v.name))
        .map((v) => ({ id: v.name, name: v.name, lang: baseLang(v.languageCodes?.[0] ?? v.name) }));
    }
    case 'azure': {
      const list = await callJson(`https://${cfg.tts_azure_region}.tts.speech.microsoft.com/cognitiveservices/voices/list`, { headers: { 'Ocp-Apim-Subscription-Key': cfg.tts_azure_key } }) as { ShortName: string; LocalName?: string; Locale: string }[];
      return (Array.isArray(list) ? list : []).map((v) => ({ id: v.ShortName, name: `${v.LocalName ?? v.ShortName} (${v.Locale})`, lang: baseLang(v.Locale) }));
    }
  }
}

async function synthesize(service: TtsService, cfg: TtsConfig, text: string, voice: TtsVoice, lang: Language, rate: number): Promise<TtsAudio> {
  switch (service) {
    case 'piper': {
      const body = { text, voice: voice.id, ...(rate === 1 ? {} : { length_scale: Number((1 / rate).toFixed(2)) }) };
      const url = base(cfg.tts_piper_url);
      const res = await post(`${url}/synthesize`, {}, body).catch((e: Error) => {
        // Earlier versions of the server take the same request at the root.
        if (missing(e)) return post(`${url}/`, {}, body);
        throw e;
      });
      return audio(res, 'audio/wav');
    }
    case 'kokoro':
      return audio(await post(`${openaiBase(cfg.tts_kokoro_url)}/audio/speech`, {}, {
        model: 'kokoro', input: text, voice: voice.id, speed: rate, response_format: 'mp3',
      }), 'audio/mpeg');
    // These two read many languages with one voice, so they are told which one it
    // is, each in its own word for it. WAV is what every version of them can make.
    case 'supertonic':
      return audio(await post(`${base(cfg.tts_supertonic_url)}/v1/audio/speech`, {}, {
        model: voice.model, input: text, voice: voice.id, lang, speed: clamp(rate, 0.7, 2), response_format: 'wav',
      }), 'audio/wav');
    case 'chatterbox':
      return audio(await post(`${base(cfg.tts_chatterbox_url)}/v1/audio/speech`, {}, {
        model: 'chatterbox', input: text, voice: voice.id, language: lang, speed: rate, response_format: 'wav',
      }), 'audio/wav');
    case 'openai':
      return audio(await post(`${openaiBase(cfg.tts_openai_url)}/audio/speech`, bearer(cfg.tts_openai_key), {
        model: cfg.tts_openai_model || 'tts-1', input: text, voice: voice.id, speed: rate, response_format: 'mp3',
      }), 'audio/mpeg');
    case 'elevenlabs': {
      const model = cfg.tts_elevenlabs_model || ELEVENLABS_MODEL;
      return audio(await post(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voice.id)}?output_format=mp3_44100_64`, { 'xi-api-key': cfg.tts_elevenlabs_key }, {
        text, model_id: model,
        // The one model that refuses a language instead of ignoring it.
        ...(model === 'eleven_multilingual_v2' ? {} : { language_code: lang }),
        ...(rate === 1 ? {} : { voice_settings: { speed: clamp(rate, 0.7, 1.2) } }),
      }), 'audio/mpeg');
    }
    case 'google': {
      const res = await post('https://texttospeech.googleapis.com/v1/text:synthesize', { 'X-Goog-Api-Key': cfg.tts_google_key }, {
        input: { text },
        voice: { languageCode: voice.id.split('-').slice(0, 2).join('-'), name: voice.id },
        audioConfig: { audioEncoding: 'MP3', ...(rate === 1 ? {} : { speakingRate: rate }) },
      });
      const { audioContent } = await res.json() as { audioContent?: string };
      if (!audioContent) throw new TtsError('no_audio');
      return { data: Buffer.from(audioContent, 'base64'), mime: 'audio/mpeg' };
    }
    case 'azure': {
      const ssml = `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='${LOCALE[lang]}'><voice name='${xml(voice.id)}'><prosody rate='${rate}'>${xml(text)}</prosody></voice></speak>`;
      return audio(await call(`https://${cfg.tts_azure_region}.tts.speech.microsoft.com/cognitiveservices/v1`, {
        method: 'POST',
        headers: {
          'Ocp-Apim-Subscription-Key': cfg.tts_azure_key, 'Content-Type': 'application/ssml+xml',
          'X-Microsoft-OutputFormat': 'audio-24khz-48kbitrate-mono-mp3', 'User-Agent': 'patzer',
        },
        body: ssml,
      }, SPEAK_TIMEOUT_MS), 'audio/mpeg');
    }
  }
}

// ---- Voices, remembered for a while ----

const VOICES_TTL_MS = 10 * 60_000;
// A service that is down should not hold up every page for the whole timeout.
const FAILED_TTL_MS = 30_000;
const voiceLists = new Map<string, { until: number; list: Promise<TtsVoice[]> }>();

const cacheKey = (service: TtsService, cfg: TtsConfig, ...rest: unknown[]): string =>
  createHash('sha256').update(JSON.stringify([service, TTS_FIELDS.filter((f) => f.startsWith(`tts_${service}_`)).map((f) => cfg[f]), ...rest])).digest('hex');

export function listVoices(service: TtsService, cfg = ttsConfig()): Promise<TtsVoice[]> {
  const key = cacheKey(service, cfg);
  const known = voiceLists.get(key);
  if (known && known.until > Date.now()) return known.list;
  const entry = { until: Date.now() + VOICES_TTL_MS, list: fetchVoices(service, cfg) };
  entry.list.catch(() => { entry.until = Date.now() + FAILED_TTL_MS; });
  voiceLists.set(key, entry);
  return entry.list;
}

export function forgetVoices(): void { voiceLists.clear(); }

/** Can this service read this language with this voice? */
function reads(service: TtsService, cfg: TtsConfig, voice: TtsVoice, lang: string): boolean {
  // What the admin ticked for a server that cannot tell us itself.
  if (service === 'openai' && cfg.tts_openai_langs && !cfg.tts_openai_langs.split(',').includes(lang)) return false;
  if (voice.lang) return voice.lang === lang;
  if (voice.langs) return voice.langs.includes(lang);
  // ElevenLabs' v2 models do not know Persian; the later ones do.
  return !(service === 'elevenlabs' && lang === 'fa' && /_v2(_5)?$/.test(cfg.tts_elevenlabs_model || ELEVENLABS_MODEL));
}

export async function voicesFor(service: TtsService, lang: string, cfg = ttsConfig()): Promise<TtsVoice[]> {
  return (await listVoices(service, cfg)).filter((v) => reads(service, cfg, v, lang));
}

/** The app's languages this service has a voice for; none when it is down. */
export async function languagesOf(service: TtsService, cfg = ttsConfig()): Promise<Language[]> {
  const voices = await listVoices(service, cfg).catch(() => []);
  return LANGUAGES.filter((l) => voices.some((v) => reads(service, cfg, v, l)));
}

// ---- Speaking ----

// Lessons and coach greetings repeat, so recent audio is kept in memory.
const AUDIO_CACHE_BYTES = 32 * 1024 * 1024;
const audioCache = new Map<string, TtsAudio>();
let audioBytes = 0;

function remember(key: string, item: TtsAudio): void {
  if (item.data.length > AUDIO_CACHE_BYTES / 8 || audioCache.has(key)) return;
  audioCache.set(key, item);
  audioBytes += item.data.length;
  for (const [oldest, old] of audioCache) {
    if (audioBytes <= AUDIO_CACHE_BYTES) break;
    audioCache.delete(oldest);
    audioBytes -= old.data.length;
  }
}

export interface SpeakRequest { text: string; lang: Language; voice?: string | null; rate?: number }

/** Audio for a text. A voice the service does not have for that language (a
 *  browser voice, or one from another service) gives way to one it has.
 *  `allow` is asked only when the service would really be called. */
export async function speech(service: TtsService, req: SpeakRequest, cfg = ttsConfig(), allow: () => boolean = () => true): Promise<TtsAudio> {
  const voices = await voicesFor(service, req.lang, cfg);
  const voice = voices.find((v) => v.id === req.voice) ?? voices[0];
  if (!voice) throw new TtsError('no_voice');
  const rate = req.rate ?? 1;
  const key = cacheKey(service, cfg, voice.id, req.lang, rate, req.text);
  const hit = audioCache.get(key);
  if (hit) {
    audioCache.delete(key); audioCache.set(key, hit); // most recently used last
    return hit;
  }
  if (!allow()) throw new TtsError('too_many');
  const made = await synthesize(service, cfg, req.text, voice, req.lang, rate);
  remember(key, made);
  return made;
}
