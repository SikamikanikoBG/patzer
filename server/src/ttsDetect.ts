// Finds text-to-speech servers for Admin → System, so that nobody has to look up
// addresses. It runs when an admin clicks the button and asks only the ports these
// servers use by default, on the few machines Patzer knows about or on the one the
// admin types in. It never walks through a whole network.

import { existsSync, readFileSync } from 'node:fs';
import { getSetting } from './db.js';
import type { Language } from './types.js';
import { languagesOf, ttsConfig, type TtsService } from './tts.js';

const PORTS = [5000, 8880, 7788, 8000, 8004, 8080];
// Containers next to Patzer's on the same Docker network go by their names.
const CONTAINERS = [
  'piper:5000', 'kokoro:8880', 'kokoro-fastapi:8880', 'supertonic:7788', 'supertonic:8000', 'supertonic-server:8000',
  'chatterbox:8004', 'chatterbox-tts-server:8004', 'localai:8080',
];
const CONNECT_MS = 1_500;
const ANSWER_MS = 3_000;

export type LocalService = Extract<TtsService, 'piper' | 'kokoro' | 'supertonic' | 'chatterbox' | 'openai'>;
export interface FoundServer { service: LocalService; url: string; languages: Language[] }
interface Host { protocol: string; name: string; port?: number }

/** "nas", "192.168.1.10", "nas:5000" or a whole address; null when it is none of these. */
export function parseHost(typed: string): Host | null {
  try {
    const url = new URL(/^https?:\/\//i.test(typed) ? typed : `http://${typed}`);
    if (!url.hostname || url.username || url.password) return null;
    const port = url.port || /:(\d+)\/?$/.exec(typed)?.[1]; // URL drops :80 and :443
    return { protocol: url.protocol, name: url.hostname, ...(port ? { port: Number(port) } : {}) };
  } catch { return null; }
}

/** In a container the default gateway is the machine it runs on. */
function dockerHost(): string | null {
  if (!existsSync('/.dockerenv') && !existsSync('/run/.containerenv')) return null;
  try {
    const route = readFileSync('/proc/net/route', 'utf8').split('\n').map((l) => l.split('\t')).find((f) => f[1] === '00000000');
    const hex = route?.[2];
    return hex ? hex.match(/../g)!.reverse().map((b) => parseInt(b, 16)).join('.') : null;
  } catch { return null; }
}

/** Where to look, the addresses worth keeping first. */
function usualPlaces(): string[] {
  const cfg = ttsConfig();
  const known = [
    cfg.tts_piper_url, cfg.tts_kokoro_url, cfg.tts_supertonic_url, cfg.tts_chatterbox_url, cfg.tts_openai_url,
    getSetting('ollama_url'), getSetting('vllm_url'), getSetting('lmstudio_url'),
  ].flatMap((url) => (url ? parseHost(url)?.name ?? [] : []));
  const gateway = dockerHost();
  const hosts = [...known, 'host.docker.internal', ...(gateway ? [gateway] : []), 'localhost'];
  return [...CONTAINERS, ...hosts.flatMap((h) => PORTS.map((p) => `${h}:${p}`))].map((at) => `http://${at}`);
}

async function getJson(url: string, ms: number): Promise<{ answered: boolean; body: Record<string, unknown> }> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(ms) });
    const body = res.ok ? await res.json().catch(() => null) : (await res.body?.cancel(), null);
    return { answered: true, body: body && typeof body === 'object' ? body as Record<string, unknown> : {} };
  } catch { return { answered: false, body: {} }; }
}

const PIPER_VOICE = /^[a-z]{2,3}_[A-Z]{2}-.+-(x_low|low|medium|high)$/;
const KOKORO_VOICE = /^[abefhijpz][fm]_/;

/** Which of the servers we know is at this address, if any? */
async function identify(url: string): Promise<LocalService | null> {
  const first = await getJson(`${url}/voices`, CONNECT_MS);
  if (!first.answered) return null;
  if (Object.keys(first.body).some((k) => PIPER_VOICE.test(k))) return 'piper';
  const [health, healthz, model, list] = (await Promise.all(
    ['/v1/health', '/healthz', '/api/model-info', '/v1/audio/voices'].map((path) => getJson(url + path, ANSWER_MS)),
  )).map((r) => r.body);
  if ([health, healthz].some((h) => typeof h!.model === 'string' && h!.model.startsWith('supertonic'))) return 'supertonic';
  if ('supports_paralinguistic_tags' in model!) return 'chatterbox';
  const voices = Array.isArray(list!.voices) ? list!.voices as unknown[] : [];
  const ids = voices.map((v) => (typeof v === 'string' ? v : (v as { id?: unknown } | null)?.id));
  if (ids.some((id) => typeof id === 'string' && KOKORO_VOICE.test(id))) return 'kokoro';
  return voices.length ? 'openai' : null;
}

export async function detectTts(host?: Host): Promise<FoundServer[]> {
  const urls = host
    ? (host.port ? [host.port] : PORTS).map((p) => `${host.protocol}//${host.name}:${p}`)
    : [...new Set(usualPlaces())];
  const found = (await Promise.all(urls.map(async (url): Promise<FoundServer[]> => {
    const service = await identify(url);
    if (!service) return [];
    // What is saved for another server, such as ticked languages, does not count here.
    const cfg = { ...ttsConfig(), tts_openai_langs: '', tts_openai_key: '', [`tts_${service}_url`]: url };
    return [{ service, url, languages: await languagesOf(service, cfg) }];
  }))).flat();
  // One server often answers under several names: the machine's, Docker's and its own.
  const seen = new Set<string>();
  return found.filter(({ service, url, languages }) => {
    const key = `${service} ${new URL(url).port} ${languages.join()}`;
    return !seen.has(key) && seen.add(key);
  });
}
