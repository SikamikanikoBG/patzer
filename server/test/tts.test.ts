import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Every service is played by a fake fetch that knows only the routes and
// headers from that service's own documentation.
const dir = mkdtempSync(join(tmpdir(), 'patzer-tts-'));
process.env.DB_PATH = join(dir, 'tts.db');

type Router = { request: (path: string, init?: RequestInit) => Response | Promise<Response> };
let db: typeof import('../src/db.js')['db'];
let tts: Router; let admin: Router; let settings: Router;
let cookie: Record<'boss' | 'kid', string>;
const KEY = 'secret-key-123';

interface Seen { url: string; method: string; headers: Headers; body: string }
let seen: Seen[] = [];
let down = false;
let oldPiper = false;
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'Content-Type': 'application/json' } });
const sound = (type: string) => new Response('AUDIO', { headers: { 'Content-Type': type } });

function fakeFetch(input: string | URL | Request, init: RequestInit = {}): Promise<Response> {
  const s: Seen = { url: String(input), method: init.method ?? 'GET', headers: new Headers(init.headers), body: String(init.body ?? '') };
  seen.push(s);
  if (down) return Promise.reject(new TypeError('fetch failed'));
  const route = `${s.method} ${s.url}`;
  const need = (header: string, value: string) => s.headers.get(header) === value;
  const answer = (): Response => {
    switch (route) {
      case 'GET http://piper:5000/voices': return json({ 'bg_BG-dimitar-medium': {}, 'en_US-lessac-medium': {} });
      case 'POST http://piper:5000/synthesize': return oldPiper ? new Response('', { status: 404 }) : sound('audio/wav');
      case 'POST http://piper:5000/': return sound('audio/wav');
      case 'GET http://kokoro:8880/v1/audio/voices': return json({ voices: ['af_heart', 'ff_siwis'] });
      case 'POST http://kokoro:8880/v1/audio/speech': return sound('audio/mpeg');
      case 'GET http://localai:8080/v1/audio/voices': return new Response('', { status: 404 });
      case 'GET https://api.elevenlabs.io/v2/voices?page_size=100': return need('xi-api-key', KEY) ? json({ voices: [{ voice_id: 'v1', name: 'Rachel' }] }) : json({}, 401);
      case 'POST https://api.elevenlabs.io/v1/text-to-speech/v1?output_format=mp3_44100_64': return need('xi-api-key', KEY) ? sound('audio/mpeg') : json({}, 401);
      case 'GET https://texttospeech.googleapis.com/v1/voices': return need('X-Goog-Api-Key', KEY) ? json({ voices: [{ name: 'Achernar', languageCodes: ['bg-BG'] }, { name: 'bg-BG-Standard-B', languageCodes: ['bg-BG'] }] }) : json({}, 403);
      case 'POST https://texttospeech.googleapis.com/v1/text:synthesize': return json({ audioContent: Buffer.from('AUDIO').toString('base64') });
      case 'GET https://westeurope.tts.speech.microsoft.com/cognitiveservices/voices/list': return need('Ocp-Apim-Subscription-Key', KEY) ? json([{ ShortName: 'bg-BG-KalinaNeural', LocalName: 'Калина', Locale: 'bg-BG' }]) : json({}, 401);
      case 'POST https://westeurope.tts.speech.microsoft.com/cognitiveservices/v1': return sound('audio/mpeg');
      default: return new Response('no such route', { status: 404 });
    }
  };
  return Promise.resolve(answer());
}

const send = (router: Router, method: string, path: string, who: 'boss' | 'kid', body?: unknown) => router.request(path, {
  method, headers: { 'Content-Type': 'application/json', Cookie: cookie[who] }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
const save = (body: unknown) => send(admin, 'PATCH', '/tts', 'boss', body);
const say = (body: Record<string, unknown>, who: 'boss' | 'kid' = 'kid') => send(tts, 'POST', '/speak', who, { lang: 'bg', ...body });
const posts = () => seen.filter((s) => s.method === 'POST');
const EMPTY = Object.fromEntries(['piper_url', 'openai_url', 'openai_model', 'openai_key', 'elevenlabs_key', 'elevenlabs_model', 'google_key', 'azure_key', 'azure_region'].map((f) => [`tts_${f}`, '']));

beforeAll(async () => {
  ({ db } = await import('../src/db.js'));
  tts = (await import('../src/routes/tts.js')).default;
  admin = (await import('../src/routes/admin.js')).default;
  settings = (await import('../src/routes/settings.js')).default;
  const { createSession, SESSION_COOKIE_NAME } = await import('../src/auth/sessions.js');
  const add = db.prepare('INSERT INTO users (id, username, password_hash, role) VALUES (?, ?, ?, ?)');
  add.run(1, 'boss', 'x', 'admin'); add.run(2, 'kid', 'x', 'user');
  db.prepare(`INSERT INTO profiles (user_id, display_name) VALUES (1, 'Boss'), (2, 'Kid')`).run();
  const session = (id: number) => `${SESSION_COOKIE_NAME}=${encodeURIComponent(createSession(id))}`;
  cookie = { boss: session(1), kid: session(2) };
}, 30_000);
afterAll(() => { try { db.close(); } catch { /* ignore */ } rmSync(dir, { recursive: true, force: true }); });

beforeEach(async () => {
  vi.stubGlobal('fetch', fakeFetch);
  down = false; oldPiper = false;
  await save({ ...EMPTY, default: 'browser' });
  await send(settings, 'PATCH', '/profile', 'kid', { tts_service: null });
  seen = [];
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('text-to-speech services', () => {
  it('reads with the browser until an admin sets something up', async () => {
    expect(await (await send(tts, 'GET', '/', 'kid')).json()).toEqual({ services: [], default: 'browser', active: 'browser', languages: [] });
    expect((await say({ text: 'Здравей' })).status).toBe(409);
    expect(seen).toEqual([]);
  });

  it.each([
    ['piper', { tts_piper_url: 'http://piper:5000/' }, 'http://piper:5000/synthesize', '"voice":"bg_BG-dimitar-medium"'],
    ['elevenlabs', { tts_elevenlabs_key: KEY }, 'https://api.elevenlabs.io/v1/text-to-speech/v1?output_format=mp3_44100_64', '"language_code":"bg"'],
    ['google', { tts_google_key: KEY }, 'https://texttospeech.googleapis.com/v1/text:synthesize', '"name":"bg-BG-Standard-B"'],
    ['azure', { tts_azure_key: KEY, tts_azure_region: 'westeurope' }, 'https://westeurope.tts.speech.microsoft.com/cognitiveservices/v1', "name='bg-BG-KalinaNeural'"],
  ])('%s reads Bulgarian with a Bulgarian voice', async (service, fields, url, part) => {
    await save({ ...fields, default: service });
    expect(await (await send(tts, 'GET', '/', 'kid')).json()).toMatchObject({ services: [service], active: service, languages: expect.arrayContaining(['bg']) });
    // The saved voice is one of the browser's: the service's own is used instead.
    const res = await say({ text: `Здравей ${service}`, voice: 'Microsoft Ivan' });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/^audio\//);
    expect(await res.text()).toBe('AUDIO');
    expect(posts()).toHaveLength(1);
    expect(posts()[0]!.url).toBe(url);
    expect(posts()[0]!.body).toContain(part);
  });

  it('takes an OpenAI-compatible address with or without /v1, and knows Kokoro voices by language', async () => {
    for (const url of ['http://kokoro:8880', 'http://kokoro:8880/v1/']) {
      await save({ tts_openai_url: url, default: 'openai' });
      expect((await (await send(tts, 'GET', '/', 'kid')).json() as { languages: string[] }).languages).toEqual(['en', 'fr']);
    }
    expect((await say({ text: 'Здравей' })).status).toBe(422); // no Bulgarian voice: the browser reads
    expect((await say({ text: 'Hello', lang: 'en', rate: 1.5 })).status).toBe(200);
    expect(JSON.parse(posts()[0]!.body)).toEqual({ model: 'tts-1', input: 'Hello', voice: 'af_heart', speed: 1.5, response_format: 'mp3' });
  });

  it('offers the usual names when a server does not list its voices', async () => {
    await save({ tts_openai_url: 'http://localai:8080' });
    const { voices } = await (await send(tts, 'GET', '/voices?service=openai&lang=bg', 'kid')).json() as { voices: { id: string }[] };
    expect(voices.map((v) => v.id)).toContain('alloy');
  });

  it('still talks to a Piper server from before /synthesize', async () => {
    oldPiper = true;
    await save({ tts_piper_url: 'http://piper:5000', default: 'piper' });
    expect((await say({ text: 'Стар сървър' })).status).toBe(200);
    expect(posts().map((s) => s.url)).toEqual(['http://piper:5000/synthesize', 'http://piper:5000/']);
  });

  it('lets a player pick their own, and falls back when the admin removes it', async () => {
    await save({ tts_piper_url: 'http://piper:5000', tts_google_key: KEY, default: 'google' });
    const active = async () => (await (await send(tts, 'GET', '/', 'kid')).json() as { active: string }).active;
    expect(await active()).toBe('google');
    await send(settings, 'PATCH', '/profile', 'kid', { tts_service: 'piper' });
    expect(await active()).toBe('piper');
    await send(settings, 'PATCH', '/profile', 'kid', { tts_service: 'browser' });
    expect(await active()).toBe('browser');
    await send(settings, 'PATCH', '/profile', 'kid', { tts_service: 'piper' });
    await save({ tts_piper_url: '' });
    expect(await active()).toBe('google');
  });

  it('asks the service once for a line that repeats', async () => {
    await save({ tts_piper_url: 'http://piper:5000', default: 'piper' });
    await say({ text: 'Още веднъж' }); await say({ text: 'Още веднъж' }); await say({ text: 'Още веднъж', rate: 1.2 });
    expect(posts()).toHaveLength(2);
  });

  it('escapes text for Azure', async () => {
    await save({ tts_azure_key: KEY, tts_azure_region: 'westeurope', default: 'azure' });
    await say({ text: '<break/> & "шах"' });
    expect(posts()[0]!.body).toContain('&#60;break/&#62; &#38; &#34;шах&#34;');
  });

  it('says the service is unavailable without telling the player why', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await save({ tts_piper_url: 'http://piper:5000', default: 'piper' });
    down = true;
    const res = await say({ text: 'Има ли някой' });
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'unavailable' });
    expect((await (await send(tts, 'GET', '/', 'kid')).json() as { languages: string[] }).languages).toEqual([]);
  });

  it('limits how much one player can ask for', async () => {
    await save({ tts_piper_url: 'http://piper:5000', default: 'piper' });
    const codes: number[] = [];
    for (let i = 0; i < 62; i++) codes.push((await say({ text: `ред ${i}` }, 'boss')).status);
    expect(codes.filter((s) => s === 429)).toHaveLength(2);
  });
});

describe('the admin side', () => {
  it('never returns a key, keeps it when left out, and forgets it when emptied', async () => {
    const saved = await (await save({ tts_google_key: KEY })).text();
    expect(saved).not.toContain(KEY);
    expect(JSON.parse(saved)).toMatchObject({ tts_google_key_set: true, configured: ['google'] });
    expect(await (await save({ default: 'google' })).json()).toMatchObject({ tts_google_key_set: true, default: 'google' });
    expect(await (await save({ tts_google_key: '' })).json()).toMatchObject({ tts_google_key_set: false, default: 'browser' });
  });

  it('is closed to players', async () => {
    expect((await send(admin, 'GET', '/tts', 'kid')).status).toBe(403);
    expect((await send(admin, 'PATCH', '/tts', 'kid', { default: 'browser' })).status).toBe(403);
  });

  it('refuses an address or region that is not one', async () => {
    for (const bad of [{ tts_piper_url: 'file:///etc/passwd' }, { tts_azure_region: 'evil.example/x' }, { tts_google_key: 'two\r\nlines' }]) {
      expect((await save(bad)).status).toBe(400);
    }
  });

  it('tests what is typed before it is saved, and says what went wrong', async () => {
    const test = async (body: Record<string, unknown>) => (await send(admin, 'POST', '/test/tts', 'boss', { lang: 'bg', text: 'Здравей', ...body })).json();
    expect(await test({ service: 'piper', tts_piper_url: 'http://piper:5000' })).toEqual({ ok: true, languages: ['en', 'bg'], audio: Buffer.from('AUDIO').toString('base64') });
    expect(await test({ service: 'openai', tts_openai_url: 'http://kokoro:8880' })).toEqual({ ok: true, languages: ['en', 'fr'] });
    expect(await test({ service: 'google', tts_google_key: 'wrong' })).toMatchObject({ ok: false, error: expect.stringContaining('HTTP 403') });
    expect(await (await send(admin, 'GET', '/tts', 'boss')).json()).toMatchObject({ configured: [] });
    down = true;
    expect(await test({ service: 'piper', tts_piper_url: 'http://piper:5000' })).toEqual({ ok: false, error: 'unreachable' });
  });
});
