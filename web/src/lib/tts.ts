// Reading aloud: through the text-to-speech service the player or the admin
// picked (server/src/tts.ts), or else the browser's own voices, which also step
// in when the service fails or has no voice for the language.
//
// The browser part wraps the Web Speech API. On Edge/Chrome/Windows this uses
// installed Windows SAPI voices; on macOS uses system voices; on Android Chrome
// uses Android voices. Always sets utterance.lang explicitly so the OS picks an
// appropriate voice when our preferred one isn't available.

import { stripMarkdown, stripReasoning } from './markdown';

import { bcp47For, type Language } from './languages';
import { audioContext } from './sounds';

export function getVoices(): SpeechSynthesisVoice[] {
  if (typeof speechSynthesis === 'undefined') return [];
  return speechSynthesis.getVoices();
}

export function onVoicesReady(cb: () => void): () => void {
  if (typeof speechSynthesis === 'undefined') return () => {};
  if (speechSynthesis.getVoices().length > 0) { cb(); return () => {}; }
  const handler = () => cb();
  speechSynthesis.addEventListener('voiceschanged', handler);
  return () => speechSynthesis.removeEventListener('voiceschanged', handler);
}

export function voicesForLang(lang: Language): SpeechSynthesisVoice[] {
  const prefix = lang;
  return getVoices().filter((v) => v.lang.toLowerCase().startsWith(prefix));
}

export interface SpeakOpts {
  voice?: string | null; rate?: number; pitch?: number; lang?: Language;
  /** 'browser' or a service to use instead of the one in force (Settings → Preview). */
  service?: string;
}

/** Something being read; `onend` is called when it is over. */
export interface Speech { onend: ((...args: never[]) => unknown) | null }

// ---- The service in force ----

export interface SpeechInfo {
  services: string[]; default: string; active: string;
  /** The languages the server has a voice for; it knows which service that is. */
  languages: Language[];
  /** Where the admin chose another service than the default. */
  by_language?: Partial<Record<Language, string>>;
}
const BROWSER: SpeechInfo = { services: [], default: 'browser', active: 'browser', languages: [] };
let info = BROWSER;
const infoListeners = new Set<() => void>();

function setInfo(next: SpeechInfo) {
  info = next;
  infoListeners.forEach((cb) => cb());
}

let askedAt = 0;

/** Ask the server what this player hears. Called on sign-in and after a change. */
export async function loadSpeechService(): Promise<void> {
  askedAt = Date.now();
  try {
    const res = await fetch('/api/tts', { credentials: 'same-origin' });
    const next = res.ok ? await res.json() as SpeechInfo : null;
    setInfo(Array.isArray(next?.languages) ? next : BROWSER);
  } catch { setInfo(BROWSER); }
}

/** Ask again when someone comes back to a page that has been open for a while:
 *  an admin may have set up a voice since. No answer changes nothing. */
export async function refreshSpeechService(): Promise<void> {
  if (Date.now() - askedAt < 30_000) return;
  askedAt = Date.now();
  try {
    const res = await fetch('/api/tts', { credentials: 'same-origin' });
    const next = res.ok ? await res.json() as SpeechInfo : null;
    if (Array.isArray(next?.languages)) setInfo(next);
  } catch { /* the next time, then */ }
}
export function resetSpeechService() { setInfo(BROWSER); }

/** Is there any voice for this language, from the service or the browser? */
export function canSpeak(lang: Language): boolean {
  return info.languages.includes(lang) || voicesForLang(lang).length > 0;
}

/** Runs `cb` when the answer to canSpeak() may have changed. */
export function onSpeechChange(cb: () => void): () => void {
  infoListeners.add(cb);
  const off = onVoicesReady(cb);
  return () => { infoListeners.delete(cb); off(); };
}

function pickVoice(opts: SpeakOpts): SpeechSynthesisVoice | undefined {
  const voices = getVoices();
  if (opts.voice) {
    const explicit = voices.find((v) => (v.voiceURI === opts.voice || v.name === opts.voice)
      && (!opts.lang || v.lang.toLowerCase().startsWith(opts.lang)));
    if (explicit) return explicit;
    // Stored voice no longer exists (different machine, removed pack); fall through
  }
  if (opts.lang) {
    const langVoices = voicesForLang(opts.lang);
    if (langVoices.length === 0) return undefined;
    // Prefer non-network voices (faster, more reliable on Windows)
    const local = langVoices.find((v) => v.localService);
    return local ?? langVoices[0];
  }
  return undefined;
}

// Bumped by cancel(). Both deferred paths in speak() check it before actually
// talking, so a cancel that lands *after* speak() was called but *before* the
// utterance starts still wins. Without this, muting the coach in that window
// was simply ignored and it carried on reading the line out.
let generation = 0;

export function speak(text: string, opts: SpeakOpts = {}): Speech | null {
  const service = opts.service ?? (opts.lang && info.languages.includes(opts.lang) ? 'server' : 'browser');
  if (service === 'browser') {
    generation++; // whatever a service was still preparing is out of date
    stopAudio();
    return speakInBrowser(text, opts);
  }
  const clean = stripMarkdown(stripReasoning(text));
  if (!clean) return null;
  cancel();
  const speech: Speech = { onend: null };
  void speakWithService(clean, opts, speech);
  return speech;
}

// ---- Through a service ----

let playing: AudioBufferSourceNode | null = null;
let fetching: AbortController | null = null;

function stopAudio() {
  fetching?.abort();
  fetching = null;
  try { playing?.stop(); } catch { /* not started yet */ }
  playing = null;
}

/** Pieces of a sentence or two: the first one is heard sooner, and none is too
 *  long for a service. */
export function speechParts(text: string, max = 280): string[] {
  const parts: string[] = [];
  let part = '';
  for (const sentence of text.replace(/\s+/g, ' ').trim().split(/(?<=[.!?…؟。:;])\s/)) {
    // A single long sentence is cut between words.
    for (const piece of sentence.length <= max ? [sentence] : sentence.match(new RegExp(`.{1,${max}}(?:\\s|$)|.{1,${max}}`, 'g')) ?? []) {
      if (part && part.length + piece.length + 1 > max) { parts.push(part); part = ''; }
      part = part ? `${part} ${piece.trim()}` : piece.trim();
    }
  }
  if (part) parts.push(part);
  return parts;
}

async function fetchAudio(ctx: AudioContext, text: string, opts: SpeakOpts, signal: AbortSignal): Promise<AudioBuffer> {
  const res = await fetch('/api/tts/speak', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'patzer' },
    body: JSON.stringify({ text, lang: opts.lang ?? 'en', voice: opts.voice, rate: opts.rate, service: opts.service }),
    signal,
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return ctx.decodeAudioData(await res.arrayBuffer());
}

function play(ctx: AudioContext, buffer: AudioBuffer): Promise<void> {
  return new Promise((resolve) => {
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    source.onended = () => resolve();
    playing = source;
    source.start();
  });
}

/** Play a sentence the server sent back with a test. */
export async function playAudio(data: ArrayBuffer): Promise<void> {
  const ctx = audioContext();
  if (!ctx) return;
  cancel();
  const startedAt = generation;
  if (ctx.state === 'suspended') void ctx.resume();
  const buffer = await ctx.decodeAudioData(data);
  if (startedAt === generation) await play(ctx, buffer);
}

async function speakWithService(text: string, opts: SpeakOpts, speech: Speech) {
  const startedAt = generation;
  const parts = speechParts(text);
  const abort = new AbortController();
  fetching = abort;
  let done = 0;
  try {
    const ctx = audioContext();
    if (!ctx) throw new Error('no audio');
    if (ctx.state === 'suspended') void ctx.resume();
    let next = fetchAudio(ctx, parts[0]!, opts, abort.signal);
    for (; done < parts.length; done++) {
      const buffer = await next;
      if (startedAt !== generation) return;
      // Before the first click a page may not make a sound; do not save it up for later.
      if (ctx.state === 'suspended') break;
      const following = parts[done + 1];
      if (following) {
        next = fetchAudio(ctx, following, opts, abort.signal);
        next.catch(() => { /* handled when its turn comes */ });
      }
      await play(ctx, buffer);
      if (startedAt !== generation) return;
    }
    speech.onend?.();
  } catch (e) {
    if (startedAt !== generation) return;
    console.warn('[tts] service failed, using the browser voice', (e as Error).message);
    // The rest of the text, in the voice the device has.
    const rest = speakInBrowser(parts.slice(done).join(' '), { ...opts, voice: null });
    if (rest) rest.onend = () => speech.onend?.();
    else speech.onend?.();
  }
}

// ---- Through the browser ----

function speakInBrowser(text: string, opts: SpeakOpts): SpeechSynthesisUtterance | null {
  if (typeof speechSynthesis === 'undefined') return null;
  const clean = stripMarkdown(stripReasoning(text));
  if (!clean) return null;

  // Voices may not be ready yet on Windows; wait briefly then retry.
  if (getVoices().length === 0) {
    const queuedAt = generation;
    const off = onVoicesReady(() => {
      off();
      if (queuedAt !== generation) return; // cancelled while we waited
      speakInBrowser(text, opts);
    });
    return null;
  }

  speechSynthesis.cancel();

  // A voice for another language would read only the letters it knows: an English
  // one says nothing of a Bulgarian sentence but its "e4". Better to stay quiet.
  const voice = pickVoice(opts);
  if (opts.lang && !voice) return null;

  const u = new SpeechSynthesisUtterance(clean);
  u.rate = opts.rate ?? 1;
  u.pitch = opts.pitch ?? 1;

  // ALWAYS set lang to a BCP-47 code so the OS can pick an appropriate voice
  // when our preferred one is absent. Without this, Chrome on Windows defaults
  // to en-US and reads Cyrillic text as gibberish.
  if (opts.lang) u.lang = bcp47For(opts.lang);

  if (voice) {
    u.voice = voice;
    u.lang = voice.lang; // make sure lang matches the picked voice
  }

  // Surface failures in the console so we can debug if TTS goes silent.
  u.onerror = (ev) => console.warn('[tts] error', ev.error, { text: clean.slice(0, 60), lang: u.lang, voice: u.voice?.name });

  // Chrome bug: cancel() then immediate speak() can be ignored. Defer one tick.
  const startedAt = generation;
  setTimeout(() => {
    if (startedAt !== generation) return; // cancelled inside the deferral
    speechSynthesis.speak(u);
  }, 0);
  return u;
}

export function cancel() {
  generation++;
  stopAudio();
  if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel();
}
