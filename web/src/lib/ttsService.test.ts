// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ctx = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('./sounds', () => ({ audioContext: () => ctx.current }));
import { canSpeak, cancel, loadSpeechService, refreshSpeechService, resetSpeechService, speak, speechParts } from './tts';

// Reading through a service: pieces in order, silence on cancel, and the
// browser's voice whenever the service lets us down.

let played: string[]; let browser: string[]; let asked: { text: string; lang: string; voice?: string }[];
let failFrom: number; let hold: boolean; let release: (() => void)[];
const info = { services: ['piper'], default: 'piper', active: 'piper', languages: ['bg'] };
const settle = () => new Promise((r) => setTimeout(r, 20));

beforeEach(async () => {
  played = []; browser = []; asked = []; failFrom = Infinity; hold = false; release = [];
  ctx.current = {
    state: 'running', destination: {}, resume: async () => {},
    decodeAudioData: async (b: ArrayBuffer) => new TextDecoder().decode(b),
    createBufferSource: () => {
      const s = {
        buffer: '', onended: null as null | (() => void), connect: () => {}, stop: () => s.onended?.(),
        start: () => { played.push(s.buffer); if (hold) release.push(() => s.onended?.()); else setTimeout(() => s.onended?.(), 0); },
      };
      return s;
    },
  };
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === '/api/tts') return new Response(JSON.stringify(info));
    asked.push(JSON.parse(String(init!.body)));
    return asked.length > failFrom ? new Response('', { status: 502 }) : new Response(asked.at(-1)!.text);
  });
  vi.stubGlobal('speechSynthesis', { getVoices: () => [{ name: 'V', lang: 'en-US', voiceURI: 'v' }], speak: (u: { text: string; onend?: () => void }) => { browser.push(u.text); u.onend?.(); }, cancel: () => {} });
  vi.stubGlobal('SpeechSynthesisUtterance', class { text: string; onend = null; constructor(t: string) { this.text = t; } });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  await loadSpeechService();
});
afterEach(() => { cancel(); resetSpeechService(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const long = `${'а'.repeat(200)}. ${'б'.repeat(200)}. ${'в'.repeat(200)}.`;

describe('reading through a service', () => {
  it('uses it for its languages and the browser for the rest', async () => {
    expect([canSpeak('bg'), canSpeak('en'), canSpeak('de')]).toEqual([true, true, false]);
    speak('Конят **скача**.', { lang: 'bg', voice: 'x' });
    speak('Hello.', { lang: 'en' });
    await settle();
    expect(browser).toEqual(['Hello.']);
    expect(played).toEqual([]); // the second line took over from the first
    speak('Конят **скача**.', { lang: 'bg', voice: 'x' });
    await settle();
    expect(played).toEqual(['Конят скача.']);
    expect(asked.at(-1)).toMatchObject({ lang: 'bg', voice: 'x' });
  });

  it('plays a long text in order and tells when it is over', async () => {
    const over = vi.fn();
    speak(long, { lang: 'bg' })!.onend = over;
    await settle();
    expect(played.map((p) => p[0])).toEqual(['а', 'б', 'в']);
    expect(over).toHaveBeenCalledTimes(1);
  });

  it('goes quiet on cancel', async () => {
    hold = true;
    speak(long, { lang: 'bg' });
    await settle();
    cancel(); release.forEach((r) => r());
    await settle();
    expect(played).toHaveLength(1);
    expect(browser).toEqual([]);
  });

  it('lets the browser read what is left when the service fails', async () => {
    failFrom = 1;
    vi.spyOn(speechSynthesis, 'getVoices').mockReturnValue([{ name: 'Ivan', lang: 'bg-BG', voiceURI: 'ivan' } as SpeechSynthesisVoice]);
    const over = vi.fn();
    speak(long, { lang: 'bg' })!.onend = over;
    await settle();
    expect(played).toHaveLength(1);
    expect(browser).toHaveLength(1);
    expect(browser[0]).toMatch(/^б+\. в+\.$/);
    expect(over).toHaveBeenCalledTimes(1);
  });

  it('notices a voice set up while the page was open', async () => {
    resetSpeechService(); // what a page knows that was opened before
    expect(canSpeak('bg')).toBe(false);
    await refreshSpeechService(); // asked a moment ago
    expect(canSpeak('bg')).toBe(false);
    const later = Date.now() + 60_000;
    vi.spyOn(Date, 'now').mockReturnValue(later);
    await refreshSpeechService();
    expect(canSpeak('bg')).toBe(true);
    vi.spyOn(Date, 'now').mockReturnValue(later + 60_000);
    vi.stubGlobal('fetch', async () => { throw new TypeError('offline'); });
    await refreshSpeechService(); // no answer: what we knew still holds
    expect(canSpeak('bg')).toBe(true);
  });

  it('makes no sound before the page is allowed to', async () => {
    (ctx.current as { state: string }).state = 'suspended';
    speak('Здравей.', { lang: 'bg' });
    await settle();
    expect([played, browser]).toEqual([[], []]);
  });

  it('cuts text between sentences, or words when a sentence is too long', () => {
    expect(speechParts('Едно. Две! Три?')).toEqual(['Едно. Две! Три?']);
    const parts = speechParts(`${'дума '.repeat(150).trim()}. Край.`);
    expect(parts.every((p) => p.length <= 280)).toBe(true);
    expect(parts.join(' ')).toBe(`${'дума '.repeat(150).trim()}. Край.`);
    expect(speechParts('я'.repeat(700)).join('')).toBe('я'.repeat(700));
  });
});
