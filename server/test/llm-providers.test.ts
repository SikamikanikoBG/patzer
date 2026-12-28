import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Regression suite for the coach's LLM client, run against three fake servers
// over real HTTP. Each fake serves only the routes its real counterpart has,
// so a request to the wrong path fails the same way it would in production:
//
//   Ollama    — /api/tags, /api/chat
//   vLLM      — /v1/models, /v1/chat/completions  (bare server URL + /v1)
//   LM Studio — /v1/models, /v1/chat/completions  (bare server URL + /v1)
//   DeepSeek  — /models, /chat/completions        (URL is the API root, Bearer key)
//   OpenRouter — /api/v1/models, /api/v1/chat/completions (URL is the API root, Bearer key)
//   TrustedRouter — /v1/models, /v1/chat/completions (URL is the API root, Bearer key for chat)
//
// Written after 7.15.0 sent vLLM's model list to /models: "Test" failed on
// every existing vLLM setup, and adding /v1 to the URL as a workaround broke
// chat instead (/v1/v1/chat/completions). No test covered the routes, so CI
// stayed green. Every provider × every entry point × every URL spelling a
// user might type is pinned here.

const dir = mkdtempSync(join(tmpdir(), 'patzer-llm-'));
process.env.DB_PATH = join(dir, 'llm.db');
const DEEPSEEK_KEY = 'sk-test-123';
const GEMINI_KEY = 'AIza-test-gemini-key';
const OPENROUTER_KEY = 'sk-or-test-456';
const TRUSTEDROUTER_KEY = 'sk-tr-test-789';
const COACH_VARS = ['COACH_PROVIDER', 'COACH_URL', 'COACH_MODEL', 'COACH_API_KEY'];

type LlmModule = typeof import('../src/coach/llm.js');
type Router = { request: (path: string, init?: RequestInit) => Response | Promise<Response> };

interface Seen { method: string; path: string; query: string; auth?: string; title?: string; body?: Record<string, unknown> }

interface Fake { url: string; seen: Seen[]; server: Server }

const MODEL = { ollama: 'gemma3:1b', vllm: 'Qwen3-8B', deepseek: 'deepseek-chat', lmstudio: 'qwen2.5-7b-instruct', gemini: 'gemini-2.5-flash', openrouter: 'deepseek/deepseek-v4-flash', trustedrouter: 'deepseek/deepseek-v4.1-flash' } as const;
type Kind = keyof typeof MODEL;

function readBody(req: IncomingMessage): Promise<Record<string, unknown> | undefined> {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      if (!raw) return resolve(undefined);
      try { resolve(JSON.parse(raw) as Record<string, unknown>); } catch { resolve(undefined); }
    });
  });
}

// Knobs the Gemini tests turn: what /models answers with, and a forced reply
// from /chat/completions (to stand in for Google's 400s and 429s).
let vllmModels: Array<{ id: string }> = [{ id: MODEL.vllm }];
let geminiCatalog: string[] = [];
let geminiChatReply: ((body: Record<string, unknown> | undefined) => { status: number; payload: unknown } | null) | null = null;
let ollamaChatReply: ((body: Record<string, unknown> | undefined) => { status: number; payload: unknown } | null) | null = null;
// Same knob for OpenRouter (a model whose reasoning is mandatory answers 400).
let openrouterChatReply: ((body: Record<string, unknown> | undefined) => { status: number; payload: unknown } | null) | null = null;

// And for TrustedRouter, where the accepted reasoning levels differ per model.
let trustedrouterChatReply: ((body: Record<string, unknown> | undefined) => { status: number; payload: unknown } | null) | null = null;

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

// An OpenAI-compatible chat answer: SSE when streaming, a JSON body otherwise,
// JSON content in json_object mode.
function openAiChat(res: ServerResponse, body: Record<string, unknown> | undefined): void {
  const jsonMode = (body?.response_format as { type?: string } | undefined)?.type === 'json_object';
  if (body?.stream) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    // Real servers slip in keep-alives and half-written frames; those lines are
    // skipped, which is not the same as skipping a failure from our own handler.
    res.write('data: not json\n\n');
    // Usage only when asked for, and the way Gemini sends it: a running total
    // on more than one chunk, with hidden thinking as the gap between
    // total_tokens and prompt + completion (seen live, 2026-11-29).
    const wantsUsage = (body?.stream_options as { include_usage?: boolean } | undefined)?.include_usage === true;
    ['Develop ', 'your ', 'knight.'].forEach((part, i) => {
      const usage = wantsUsage && i > 0 ? { usage: { prompt_tokens: 33, completion_tokens: i, total_tokens: 33 + i + 17 } } : {};
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: part } }], ...usage })}\n\n`);
    });
    res.end('data: [DONE]\n\n');
    return;
  }
  json(res, 200, {
    choices: [{ message: { content: jsonMode ? '{"summary":"ok"}' : 'OK' } }],
    usage: { prompt_tokens: 100, completion_tokens: 40, total_tokens: 160 },
  });
}

async function startFake(kind: Kind): Promise<Fake> {
  const seen: Seen[] = [];
  const server = createServer(async (req, res) => {
    const body = await readBody(req);
    const [path = '', query = ''] = (req.url ?? '').split('?');
    seen.push({ method: req.method ?? '', path, query, auth: req.headers.authorization, title: req.headers['x-title'] as string | undefined, body });

    if (kind === 'ollama') {
      if (req.method === 'GET' && path === '/api/tags') return json(res, 200, { models: [{ name: MODEL.ollama, size: 1 }] });
      if (req.method === 'POST' && path === '/api/chat') {
        const forced = ollamaChatReply?.(body);
        if (forced) return json(res, forced.status, forced.payload);
        if (body?.stream) {
          res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
          res.write('not json\n');
          for (const part of ['Develop ', 'your ', 'knight.']) res.write(JSON.stringify({ message: { content: part }, done: false }) + '\n');
          res.end(JSON.stringify({ message: { content: '' }, done: true, prompt_eval_count: 12, eval_count: 7 }) + '\n');
          return;
        }
        return json(res, 200, { message: { content: body?.format === 'json' ? '{"summary":"ok"}' : 'OK' } });
      }
    }

    if (kind === 'vllm') {
      if (req.method === 'GET' && path === '/v1/models') return json(res, 200, { object: 'list', data: vllmModels });
      if (req.method === 'POST' && path === '/v1/chat/completions') return openAiChat(res, body);
    }

    if (kind === 'lmstudio') {
      if (req.method === 'GET' && path === '/v1/models') return json(res, 200, { object: 'list', data: [{ id: MODEL.lmstudio }] });
      if (req.method === 'POST' && path === '/v1/chat/completions') return openAiChat(res, body);
    }

    if (kind === 'deepseek') {
      if (req.headers.authorization !== `Bearer ${DEEPSEEK_KEY}`) return json(res, 401, { error: { message: 'Authentication Fails' } });
      if (req.method === 'GET' && path === '/models') return json(res, 200, { object: 'list', data: [{ id: MODEL.deepseek }] });
      if (req.method === 'POST' && path === '/chat/completions') return openAiChat(res, body);
    }

    if (kind === 'gemini') {
      if (req.headers.authorization !== `Bearer ${GEMINI_KEY}`) return json(res, 401, { error: { message: 'API key not valid' } });
      if (req.method === 'GET' && path === '/models') {
        return json(res, 200, { object: 'list', data: geminiCatalog.map((id) => ({ id: `models/${id}` })) });
      }
      if (req.method === 'POST' && path === '/chat/completions') {
        const forced = geminiChatReply?.(body);
        if (forced) return json(res, forced.status, forced.payload);
        return openAiChat(res, body);
      }
    }

    if (kind === 'openrouter') {
      // The real catalogue is public; chat needs the key.
      if (req.method === 'GET' && path === '/api/v1/models') {
        return json(res, 200, { data: [
          { id: MODEL.openrouter, architecture: { output_modalities: ['text'] } },
          { id: 'acme/painter', architecture: { output_modalities: ['image'] } },
          { id: 'acme/legacy' },
        ] });
      }
      if (req.headers.authorization !== `Bearer ${OPENROUTER_KEY}`) return json(res, 401, { error: { message: 'No auth credentials found', code: 401 } });
      if (req.method === 'POST' && path === '/api/v1/chat/completions') {
        const forced = openrouterChatReply?.(body);
        if (forced) return json(res, forced.status, forced.payload);
        return openAiChat(res, body);
      }
    }

    if (kind === 'trustedrouter') {
      // The catalogue is public and can be narrowed to the models that answer in text.
      if (req.method === 'GET' && path === '/v1/models') {
        const all = [{ id: MODEL.trustedrouter, output: 'text' }, { id: 'acme/painter', output: 'image' }, { id: 'openai/gpt-6-luna', output: 'text' }];
        const wanted = new URLSearchParams(query).get('output_modalities');
        return json(res, 200, { data: all.filter((m) => !wanted || m.output === wanted).map((m) => ({ id: m.id, architecture: { output_modalities: [m.output] } })) });
      }
      if (req.headers.authorization !== `Bearer ${TRUSTEDROUTER_KEY}`) return json(res, 401, { error: { message: 'Invalid API key', code: 401 } });
      if (req.method === 'POST' && path === '/v1/chat/completions') {
        const forced = trustedrouterChatReply?.(body);
        if (forced) return json(res, forced.status, forced.payload);
        return openAiChat(res, body);
      }
    }

    json(res, 404, { detail: 'Not Found' });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, seen, server };
}

let llm: LlmModule;
let setSetting: (k: string, v: string) => void;
let admin: Router;
let adminCookie: string;
const fakes = {} as Record<Kind, Fake>;

// Every spelling of the same server a user might paste into Admin → System.
function spellings(base: string): string[] {
  return [base, `${base}/`, `${base}/v1`, `${base}/v1/`];
}

function useProvider(p: Kind, url: string): void {
  setSetting('llm_provider', p);
  setSetting(`${p}_url`, url);
  setSetting(`${p}_model`, MODEL[p]);
}

beforeAll(async () => {
  fakes.ollama = await startFake('ollama');
  fakes.vllm = await startFake('vllm');
  fakes.lmstudio = await startFake('lmstudio');
  fakes.deepseek = await startFake('deepseek');
  fakes.gemini = await startFake('gemini');
  fakes.openrouter = await startFake('openrouter');
  fakes.trustedrouter = await startFake('trustedrouter');
  const dbm = await import('../src/db.js');
  setSetting = dbm.setSetting;
  llm = await import('../src/coach/llm.js');
  admin = (await import('../src/routes/admin.js')).default;
  const { createSession, SESSION_COOKIE_NAME } = await import('../src/auth/sessions.js');
  dbm.db.prepare(`INSERT INTO users (id, username, password_hash, role) VALUES (1, 'boss', 'x', 'admin')`).run();
  dbm.db.prepare(`INSERT INTO profiles (user_id, display_name) VALUES (1, 'Boss')`).run();
  adminCookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(createSession(1))}`;
});

afterAll(async () => {
  for (const f of Object.values(fakes)) await new Promise((r) => f.server.close(r));
  try { (await import('../src/db.js')).db.close(); } catch { /* ignore */ }
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  for (const f of Object.values(fakes)) f.seen.length = 0;
  process.env.DEEPSEEK_API_KEY = DEEPSEEK_KEY;
  process.env.GEMINI_API_KEY = GEMINI_KEY;
  process.env.OPENROUTER_API_KEY = OPENROUTER_KEY;
  process.env.TRUSTEDROUTER_API_KEY = TRUSTEDROUTER_KEY;
  for (const name of COACH_VARS) delete process.env[name];
  openrouterChatReply = null;
  trustedrouterChatReply = null;
  vllmModels = [{ id: MODEL.vllm }];
  geminiCatalog = [MODEL.gemini];
  geminiChatReply = null;
  ollamaChatReply = null;
});

const paths = (f: Fake) => f.seen.map((s) => `${s.method} ${s.path}`);

describe('openAiRoot', () => {
  it('puts vLLM under /v1 however the URL is written, and never twice', () => {
    for (const u of spellings('http://gpu:8000')) expect(llm.openAiRoot(u, 'vllm'), u).toBe('http://gpu:8000/v1');
    expect(llm.openAiRoot('http://gpu:8000/v1//', 'vllm')).toBe('http://gpu:8000/v1');
  });

  it('puts LM Studio under /v1 however the URL is written, and never twice', () => {
    for (const u of spellings('http://localhost:1234')) expect(llm.openAiRoot(u, 'lmstudio'), u).toBe('http://localhost:1234/v1');
    expect(llm.openAiRoot('http://localhost:1234/v1//', 'lmstudio')).toBe('http://localhost:1234/v1');
  });

  it('keeps a path prefix in front of vLLM (reverse proxy)', () => {
    expect(llm.openAiRoot('https://box.lan/llm', 'vllm')).toBe('https://box.lan/llm/v1');
    expect(llm.openAiRoot('https://box.lan/llm/v1', 'vllm')).toBe('https://box.lan/llm/v1');
  });

  it('keeps a path prefix in front of LM Studio (reverse proxy)', () => {
    expect(llm.openAiRoot('https://box.lan/lmstudio', 'lmstudio')).toBe('https://box.lan/lmstudio/v1');
    expect(llm.openAiRoot('https://box.lan/lmstudio/v1', 'lmstudio')).toBe('https://box.lan/lmstudio/v1');
  });

  it('leaves the DeepSeek root as typed', () => {
    expect(llm.openAiRoot('https://api.deepseek.com', 'deepseek')).toBe('https://api.deepseek.com');
    expect(llm.openAiRoot('https://api.deepseek.com/', 'deepseek')).toBe('https://api.deepseek.com');
    expect(llm.openAiRoot('https://api.deepseek.com/v1', 'deepseek')).toBe('https://api.deepseek.com/v1');
  });

  it('leaves the Gemini root as typed', () => {
    expect(llm.openAiRoot('https://generativelanguage.googleapis.com/v1beta/openai', 'gemini')).toBe('https://generativelanguage.googleapis.com/v1beta/openai');
    expect(llm.openAiRoot('https://generativelanguage.googleapis.com/v1beta/openai/', 'gemini')).toBe('https://generativelanguage.googleapis.com/v1beta/openai');
  });
});

describe('vLLM', () => {
  for (const spell of ['', '/', '/v1', '/v1/']) {
    describe(`URL written as <server>${spell}`, () => {
      const url = () => fakes.vllm.url + spell;

      it('lists models from /v1/models', async () => {
        const r = await llm.testConnection(url(), 'vllm');
        expect(r).toEqual({ ok: true, models: [{ name: MODEL.vllm, size: 0 }] });
        expect(paths(fakes.vllm)).toEqual(['GET /v1/models']);
      });

      it('tests a model on /v1/chat/completions, thinking off, no auth header', async () => {
        const r = await llm.testModel(url(), MODEL.vllm, 5000, 'vllm');
        expect(r.ok).toBe(true);
        expect(r.sample).toBe('OK');
        expect(paths(fakes.vllm)).toEqual(['POST /v1/chat/completions']);
        const req = fakes.vllm.seen[0]!;
        expect(req.auth).toBeUndefined();
        expect(req.body?.model).toBe(MODEL.vllm);
        expect(req.body?.chat_template_kwargs).toEqual({ enable_thinking: false });
      });

      it('streams the coach from /v1/chat/completions', async () => {
        useProvider('vllm', url());
        let text = '';
        await llm.chatStream([{ role: 'user', content: 'hi' }], (t) => { text += t; });
        expect(text).toBe('Develop your knight.');
        expect(paths(fakes.vllm).filter((p) => p.startsWith('POST'))).toEqual(['POST /v1/chat/completions']);
        expect(fakes.vllm.seen.find((s) => s.method === 'POST')!.body?.stream).toBe(true);
      });

      it('writes JSON reviews through /v1/chat/completions', async () => {
        useProvider('vllm', url());
        const out = await llm.chatJson<{ summary: string }>([{ role: 'user', content: 'review' }]);
        expect(out).toEqual({ summary: 'ok' });
        const post = fakes.vllm.seen.find((s) => s.method === 'POST')!;
        expect(post.path).toBe('/v1/chat/completions');
        expect(post.body?.response_format).toEqual({ type: 'json_object' });
      });
    });
  }

  it('keeps models/ prefix when vLLM serves a model started under that path', async () => {
    vllmModels = [{ id: 'models/foo' }];
    const r = await llm.testConnection(fakes.vllm.url, 'vllm');
    expect(r).toEqual({ ok: true, models: [{ name: 'models/foo', size: 0 }] });

    useProvider('vllm', fakes.vllm.url);
    setSetting('vllm_model', 'models/foo');
    expect(await llm.ensureModel('models/foo')).toBe(true);

    const testRes = await llm.testModel(fakes.vllm.url, 'models/foo', 5000, 'vllm');
    expect(testRes.ok).toBe(true);
    const postReq = fakes.vllm.seen.find((s) => s.method === 'POST')!;
    expect(postReq.body?.model).toBe('models/foo');

    let text = '';
    await llm.chatStream([{ role: 'user', content: 'hi' }], (t) => { text += t; });
    expect(text).toBe('Develop your knight.');
    const streamReq = fakes.vllm.seen.filter((s) => s.method === 'POST')[1]!;
    expect(streamReq.body?.model).toBe('models/foo');
  });

  it('reports a wrong server instead of pretending', async () => {
    const r = await llm.testConnection(fakes.ollama.url, 'vllm');
    expect(r).toEqual({ ok: false, error: 'HTTP 404' });
  });
});

describe('LM Studio', () => {
  for (const spell of ['', '/', '/v1', '/v1/']) {
    describe(`URL written as <server>${spell}`, () => {
      const url = () => fakes.lmstudio.url + spell;

      it('lists models from /v1/models', async () => {
        const r = await llm.testConnection(url(), 'lmstudio');
        expect(r).toEqual({ ok: true, models: [{ name: MODEL.lmstudio, size: 0 }] });
        expect(paths(fakes.lmstudio)).toEqual(['GET /v1/models']);
      });

      it('tests a model on /v1/chat/completions without vLLM-only fields or auth header', async () => {
        const r = await llm.testModel(url(), MODEL.lmstudio, 5000, 'lmstudio');
        expect(r.ok).toBe(true);
        expect(r.sample).toBe('OK');
        expect(paths(fakes.lmstudio)).toEqual(['POST /v1/chat/completions']);
        const req = fakes.lmstudio.seen[0]!;
        expect(req.auth).toBeUndefined();
        expect(req.body?.model).toBe(MODEL.lmstudio);
        expect(req.body?.chat_template_kwargs).toBeUndefined();
      });

      it('streams the coach from /v1/chat/completions', async () => {
        useProvider('lmstudio', url());
        let text = '';
        await llm.chatStream([{ role: 'user', content: 'hi' }], (t) => { text += t; });
        expect(text).toBe('Develop your knight.');
        expect(paths(fakes.lmstudio).filter((p) => p.startsWith('POST'))).toEqual(['POST /v1/chat/completions']);
        expect(fakes.lmstudio.seen.find((s) => s.method === 'POST')!.body?.stream).toBe(true);
      });

      it('writes JSON reviews through /v1/chat/completions', async () => {
        useProvider('lmstudio', url());
        const out = await llm.chatJson<{ summary: string }>([{ role: 'user', content: 'review' }]);
        expect(out).toEqual({ summary: 'ok' });
        const post = fakes.lmstudio.seen.find((s) => s.method === 'POST')!;
        expect(post.path).toBe('/v1/chat/completions');
        expect(post.body?.response_format).toEqual({ type: 'json_object' });
      });
    });
  }

  it('reports a wrong server instead of pretending', async () => {
    const r = await llm.testConnection(fakes.ollama.url, 'lmstudio');
    expect(r).toEqual({ ok: false, error: 'HTTP 404' });
  });

  it('is not configured without a URL', () => {
    useProvider('lmstudio', '');
    expect(llm.llmConfigured()).toBe(false);
  });
});

describe('DeepSeek', () => {
  it('lists models from /models with the Bearer key', async () => {
    const r = await llm.testConnection(fakes.deepseek.url, 'deepseek');
    expect(r).toEqual({ ok: true, models: [{ name: MODEL.deepseek, size: 0 }] });
    expect(paths(fakes.deepseek)).toEqual(['GET /models']);
    expect(fakes.deepseek.seen[0]!.auth).toBe(`Bearer ${DEEPSEEK_KEY}`);
  });

  it('refuses to test without a key, and never calls out', async () => {
    delete process.env.DEEPSEEK_API_KEY;
    setSetting('deepseek_api_key', '');
    const r = await llm.testConnection(fakes.deepseek.url, 'deepseek');
    expect(r).toEqual({ ok: false, error: 'deepseek_api_key_missing' });
    expect(fakes.deepseek.seen).toHaveLength(0);
  });

  it('falls back to the key saved in settings when the env var is unset', async () => {
    delete process.env.DEEPSEEK_API_KEY;
    setSetting('deepseek_api_key', DEEPSEEK_KEY);
    const r = await llm.testConnection(fakes.deepseek.url, 'deepseek');
    expect(r.ok).toBe(true);
    setSetting('deepseek_api_key', '');
  });

  it('tests a model on /chat/completions without vLLM-only fields', async () => {
    const r = await llm.testModel(`${fakes.deepseek.url}/`, MODEL.deepseek, 5000, 'deepseek');
    expect(r).toMatchObject({ ok: true, sample: 'OK' });
    const req = fakes.deepseek.seen[0]!;
    expect(`${req.method} ${req.path}`).toBe('POST /chat/completions');
    expect(req.auth).toBe(`Bearer ${DEEPSEEK_KEY}`);
    expect(req.body).not.toHaveProperty('chat_template_kwargs');
  });

  it('streams the coach and writes JSON reviews', async () => {
    useProvider('deepseek', fakes.deepseek.url);
    let text = '';
    await llm.chatStream([{ role: 'user', content: 'hi' }], (t) => { text += t; });
    expect(text).toBe('Develop your knight.');
    expect(await llm.chatJson([{ role: 'user', content: 'review' }])).toEqual({ summary: 'ok' });
    expect(paths(fakes.deepseek).filter((p) => p.startsWith('POST'))).toEqual(['POST /chat/completions', 'POST /chat/completions']);
  });

  it('counts as configured only with a key', () => {
    useProvider('deepseek', '');
    expect(llm.llmConfigured()).toBe(true);
    expect(llm.llmUrl()).toBe('https://api.deepseek.com');
    delete process.env.DEEPSEEK_API_KEY;
    expect(llm.llmConfigured()).toBe(false);
  });
});

describe('Gemini', () => {
  it('lists models from /models with the Bearer key and strips models/ prefix', async () => {
    const r = await llm.testConnection(fakes.gemini.url, 'gemini');
    expect(r).toEqual({ ok: true, models: [{ name: MODEL.gemini, size: 0 }] });
    expect(paths(fakes.gemini)).toEqual(['GET /models']);
    expect(fakes.gemini.seen[0]!.auth).toBe(`Bearer ${GEMINI_KEY}`);
  });

  it('refuses to test without a key, and never calls out', async () => {
    delete process.env.GEMINI_API_KEY;
    setSetting('gemini_api_key', '');
    const r = await llm.testConnection(fakes.gemini.url, 'gemini');
    expect(r).toEqual({ ok: false, error: 'gemini_api_key_missing' });
    expect(fakes.gemini.seen).toHaveLength(0);
  });

  it('accepts an explicit apiKey parameter when no env var or setting is set', async () => {
    delete process.env.GEMINI_API_KEY;
    setSetting('gemini_api_key', '');
    const r = await llm.testConnection(fakes.gemini.url, 'gemini', GEMINI_KEY);
    expect(r.ok).toBe(true);
  });

  it('falls back to the key saved in settings when the env var is unset', async () => {
    delete process.env.GEMINI_API_KEY;
    setSetting('gemini_api_key', GEMINI_KEY);
    const r = await llm.testConnection(fakes.gemini.url, 'gemini');
    expect(r.ok).toBe(true);
    setSetting('gemini_api_key', '');
  });

  it('tests a model on /chat/completions with reasoning_effort none and without vLLM-only fields', async () => {
    const r = await llm.testModel(`${fakes.gemini.url}/`, MODEL.gemini, 5000, 'gemini');
    expect(r).toMatchObject({ ok: true, sample: 'OK' });
    const req = fakes.gemini.seen[0]!;
    expect(`${req.method} ${req.path}`).toBe('POST /chat/completions');
    expect(req.auth).toBe(`Bearer ${GEMINI_KEY}`);
    expect(req.body).not.toHaveProperty('chat_template_kwargs');
    expect(req.body).toMatchObject({ reasoning_effort: 'none' });
  });

  it('streams the coach and writes JSON reviews with reasoning_effort none', async () => {
    useProvider('gemini', fakes.gemini.url);
    const order: number[] = [];
    let text = '';
    await llm.chatStream([{ role: 'user', content: 'hi' }], async (t) => {
      order.push(1);
      await new Promise((resolve) => setTimeout(resolve, 5));
      text += t;
      order.push(2);
    });
    expect(text).toBe('Develop your knight.');
    expect(order).toEqual([1, 2, 1, 2, 1, 2]);
    const postReqs = fakes.gemini.seen.filter((s) => s.method === 'POST');
    expect(postReqs[0]?.body).toMatchObject({ reasoning_effort: 'none' });
    expect(await llm.chatJson([{ role: 'user', content: 'review' }])).toEqual({ summary: 'ok' });
    const postReqsAfter = fakes.gemini.seen.filter((s) => s.method === 'POST');
    expect(postReqsAfter[1]?.body).toMatchObject({ reasoning_effort: 'none' });
    expect(paths(fakes.gemini).filter((p) => p.startsWith('POST'))).toEqual(['POST /chat/completions', 'POST /chat/completions']);
  });

  it('respects custom reasoning_effort from setting or environment variable', async () => {
    setSetting('gemini_reasoning_effort', 'low');
    useProvider('gemini', fakes.gemini.url);
    await llm.chatStream([{ role: 'user', content: 'hi' }], () => {});
    const postReq = fakes.gemini.seen.find((s) => s.method === 'POST');
    expect(postReq?.body).toMatchObject({ reasoning_effort: 'low' });
    setSetting('gemini_reasoning_effort', '');
  });

  it('allows explicit reasoningEffort in testModel', async () => {
    await llm.testModel(`${fakes.gemini.url}/`, MODEL.gemini, 5000, 'gemini', GEMINI_KEY, 'high');
    const req = fakes.gemini.seen[0]!;
    expect(req.body).toMatchObject({ reasoning_effort: 'high' });
  });

  it('maps reasoning_effort none to low for always-thinking models like gemini-3.8-flash', async () => {
    expect(llm.isAlwaysThinkingModel('gemini-3.8-flash')).toBe(true);
    expect(llm.isAlwaysThinkingModel('gemini-3.5-flash')).toBe(true);
    expect(llm.isAlwaysThinkingModel('gemini-4-hydrogen')).toBe(true);
    expect(llm.isAlwaysThinkingModel('gemini-2.5-pro')).toBe(true);
    expect(llm.isAlwaysThinkingModel('gemini-flash-lite-latest')).toBe(true);
    expect(llm.isAlwaysThinkingModel('gemini-flash-latest')).toBe(true);
    expect(llm.isAlwaysThinkingModel('gemini-pro-latest')).toBe(true);
    expect(llm.isAlwaysThinkingModel('gemini-omni-1.2-flash')).toBe(true);
    expect(llm.isAlwaysThinkingModel('gemini-2.5-flash')).toBe(false);
    expect(llm.isAlwaysThinkingModel('gemini-2.0-flash')).toBe(false);

    expect(llm.geminiThinkingParams('none', 'gemini-3.8-flash')).toEqual({ reasoning_effort: 'low' });
    expect(llm.geminiThinkingParams('none', 'gemini-flash-lite-latest')).toEqual({ reasoning_effort: 'low' });
    expect(llm.geminiMaxTokens(220, 'none', 'gemini-flash-lite-latest')).toBe(4316);
    expect(llm.geminiMaxTokens(220, 'none', 'gemini-4-hydrogen')).toBe(4316);
    expect(llm.geminiThinkingParams('none', 'gemini-2.5-flash')).toEqual({ reasoning_effort: 'none' });
    expect(llm.geminiThinkingParams('high', 'gemini-3.8-flash')).toEqual({ reasoning_effort: 'high' });

    await llm.testModel(`${fakes.gemini.url}/`, 'gemini-3.8-flash', 5000, 'gemini', GEMINI_KEY, 'none');
    const req = fakes.gemini.seen[0]!;
    expect(req.body).toMatchObject({ model: 'gemini-3.8-flash', reasoning_effort: 'low' });
  });

  it('filters non-chat models like embeddings, imagen, veo, tts and transcribe', () => {
    expect(llm.isGeminiChatModel('gemini-3.8-flash')).toBe(true);
    expect(llm.isGeminiChatModel('gemini-2.5-flash')).toBe(true);
    expect(llm.isGeminiChatModel('gemini-2.0-flash')).toBe(true);
    expect(llm.isGeminiChatModel('gemini-4-argon')).toBe(true);
    expect(llm.isGeminiChatModel('gemma-2-9b-it')).toBe(true);

    expect(llm.isGeminiChatModel('text-embedding-004')).toBe(false);
    expect(llm.isGeminiChatModel('gemini-embedding-001')).toBe(false);
    expect(llm.isGeminiChatModel('imagen-3.0-generate-002')).toBe(false);
    expect(llm.isGeminiChatModel('gemini-3.1-flash-image')).toBe(false);
    expect(llm.isGeminiChatModel('veo-2.0-generate-001')).toBe(false);
    expect(llm.isGeminiChatModel('gemini-3.8-flash-tts')).toBe(false);
    expect(llm.isGeminiChatModel('gemini-3.5-transcribe')).toBe(false);
    expect(llm.isGeminiChatModel('gemini-pro-vision')).toBe(false);
    expect(llm.isGeminiChatModel('gemini-3.8-live')).toBe(false);
    expect(llm.isGeminiChatModel('antigravity-preview-latest')).toBe(false);
    expect(llm.isGeminiChatModel('deep-research-preview-04-2026')).toBe(false);
    expect(llm.isGeminiChatModel('genie-4')).toBe(false);
    expect(llm.isGeminiChatModel('gemini-decision-1')).toBe(false);
  });

  it('parses error messages from both object and array API responses', () => {
    expect(llm.parseApiError({ error: { message: 'Quota exceeded' } })).toBe('Quota exceeded');
    expect(llm.parseApiError([{ error: { message: 'High demand' } }])).toBe('High demand');
    expect(llm.parseApiError(null)).toBeNull();
    expect(llm.parseApiError({})).toBeNull();
  });

  it('defaults to the newest stable Flash model', () => {
    useProvider('gemini', fakes.gemini.url);
    setSetting('gemini_model', '');
    // gemini-3.5-flash is deprecated and routed to 3.6, so it is not the one to
    // fall back to; this default is what a fresh setup actually calls.
    expect(llm.llmModel()).toBe('gemini-3.8-flash');
    setSetting('gemini_model', MODEL.gemini);
  });

  it('keeps the whole budget for the answer when thinking is off', async () => {
    useProvider('gemini', fakes.gemini.url);
    await llm.chatStream([{ role: 'user', content: 'hi' }], () => {});
    expect(fakes.gemini.seen.find((r) => r.method === 'POST')?.body)
      .toMatchObject({ reasoning_effort: 'none', max_tokens: 220 });
  });

  it('widens the budget for a model that cannot turn thinking off', async () => {
    // Thinking tokens come out of max_tokens, so asking for 'low' on a 220-token
    // budget would spend it before the model said anything.
    expect(llm.geminiMaxTokens(220, 'none', 'gemini-2.5-flash')).toBe(220);
    expect(llm.geminiMaxTokens(220, 'none', 'gemini-3.8-flash')).toBe(4316);
    expect(llm.geminiMaxTokens(220, 'none', 'gemini-4-hydrogen')).toBe(4316);
    expect(llm.geminiMaxTokens(220, 'high', 'gemini-2.5-flash')).toBe(16604);
    expect(llm.geminiMaxTokens(1500, 'medium', 'gemini-2.5-flash')).toBe(9692);

    geminiCatalog = [MODEL.gemini, 'gemini-3.8-flash'];
    useProvider('gemini', fakes.gemini.url);
    setSetting('gemini_model', 'gemini-3.8-flash');
    await llm.chatStream([{ role: 'user', content: 'hi' }], () => {});
    expect(fakes.gemini.seen.find((r) => r.method === 'POST')?.body)
      .toMatchObject({ model: 'gemini-3.8-flash', reasoning_effort: 'low', max_tokens: 4316 });
    setSetting('gemini_model', MODEL.gemini);
  });

  it('drops reasoning_effort when the model refuses the field, and remembers it', async () => {
    geminiCatalog = [MODEL.gemini, 'gemini-2.5-flash-norsn'];
    useProvider('gemini', fakes.gemini.url);
    setSetting('gemini_model', 'gemini-2.5-flash-norsn');
    geminiChatReply = (body) => (body && 'reasoning_effort' in body)
      // Google answers this one as an array-wrapped error.
      ? { status: 400, payload: [{ error: { message: 'Reasoning effort is not supported for this model' } }] }
      : null;
    let text = '';
    await llm.chatStream([{ role: 'user', content: 'hi' }], (t) => { text += t; });
    expect(text).toBe('Develop your knight.');
    const posts = fakes.gemini.seen.filter((r) => r.method === 'POST');
    expect(posts).toHaveLength(2);
    expect(posts[1]!.body).not.toHaveProperty('reasoning_effort');
    expect(posts[1]!.body?.max_tokens).toBe(4316);

    // A second call pays for one request, not two, and keeps the reserve.
    fakes.gemini.seen.length = 0;
    await llm.chatStream([{ role: 'user', content: 'hi' }], () => {});
    const again = fakes.gemini.seen.filter((r) => r.method === 'POST');
    expect(again).toHaveLength(1);
    expect(again[0]!.body).not.toHaveProperty('reasoning_effort');
    expect(again[0]!.body?.max_tokens).toBe(4316);
    setSetting('gemini_model', MODEL.gemini);
  });

  it('drops reasoning_effort when Google rejects it with "Request contains an invalid argument."', async () => {
    geminiCatalog = [MODEL.gemini, 'gemini-2.5-flash-invalidarg'];
    useProvider('gemini', fakes.gemini.url);
    setSetting('gemini_model', 'gemini-2.5-flash-invalidarg');
    geminiChatReply = (body) => (body && 'reasoning_effort' in body)
      ? { status: 400, payload: [{ error: { message: 'Request contains an invalid argument.' } }] }
      : null;
    let text = '';
    await llm.chatStream([{ role: 'user', content: 'hi' }], (t) => { text += t; });
    expect(text).toBe('Develop your knight.');
    const posts = fakes.gemini.seen.filter((r) => r.method === 'POST');
    expect(posts).toHaveLength(2);
    expect(posts[1]!.body).not.toHaveProperty('reasoning_effort');
    setSetting('gemini_model', MODEL.gemini);
  });

  it('does not retry a 400 that has nothing to do with reasoning', async () => {
    useProvider('gemini', fakes.gemini.url);
    geminiChatReply = () => ({ status: 400, payload: { error: { message: 'Unknown name "foo"' } } });
    await expect(llm.chatStream([{ role: 'user', content: 'hi' }], () => {}))
      .rejects.toThrow('llm_Unknown name "foo"');
    expect(fakes.gemini.seen.filter((r) => r.method === 'POST')).toHaveLength(1);
  });

  it('reports the second failure when dropping reasoning_effort does not help', async () => {
    geminiCatalog = [MODEL.gemini, 'gemini-2.5-flash-grumpy'];
    useProvider('gemini', fakes.gemini.url);
    setSetting('gemini_model', 'gemini-2.5-flash-grumpy');
    geminiChatReply = (body) => (body && 'reasoning_effort' in body)
      ? { status: 400, payload: { error: { message: 'thinking cannot be configured here' } } }
      : { status: 429, payload: { error: { message: 'Quota exceeded' } } };
    // The first message only said the field was unwelcome; the quota is the news.
    await expect(llm.chatStream([{ role: 'user', content: 'hi' }], () => {}))
      .rejects.toThrow('llm_Quota exceeded');
    setSetting('gemini_model', MODEL.gemini);
  });

  it('fails loudly on an error reply that carries no message', async () => {
    expect(llm.parseApiError({ error: 'rate limited' })).toBe('rate limited');
    expect(llm.parseApiError({ error: { code: 429 } })).toBe('429');
    expect(llm.parseApiError({ error: { status: 'RESOURCE_EXHAUSTED' } })).toBe('RESOURCE_EXHAUSTED');
    expect(llm.parseApiError({ error: {} })).toBe('error');
    expect(llm.parseApiError({ choices: [] })).toBeNull();

    // Read as a successful empty answer, this used to become llm_bad_json — and
    // chatJsonRetry then re-sent the whole review prompt.
    useProvider('gemini', fakes.gemini.url);
    geminiChatReply = () => ({ status: 200, payload: { error: 'overloaded' } });
    await expect(llm.chatJson([{ role: 'user', content: 'review' }])).rejects.toThrow('llm_overloaded');
  });

  it('labels truncated JSON responses clearly on OpenAI-compatible and Ollama providers', async () => {
    useProvider('gemini', fakes.gemini.url);
    geminiChatReply = () => ({
      status: 200,
      payload: { choices: [{ finish_reason: 'length', message: { content: '{"summary":"cut off' } }] },
    });
    await expect(llm.chatJson([{ role: 'user', content: 'review' }]))
      .rejects.toThrow(/^llm_bad_json_truncated:/);

    useProvider('ollama', fakes.ollama.url);
    ollamaChatReply = () => ({
      status: 200,
      payload: { done_reason: 'length', message: { content: '{"summary":"cut off' } },
    });
    await expect(llm.chatJson([{ role: 'user', content: 'review' }]))
      .rejects.toThrow(/^llm_bad_json_truncated:/);
  });

  it('widens numPredict without adding a scolding turn when chatJsonRetry hits length truncation', async () => {
    useProvider('gemini', fakes.gemini.url);
    let calls = 0;
    geminiChatReply = () => {
      calls++;
      if (calls === 1) {
        return {
          status: 200,
          payload: { choices: [{ finish_reason: 'length', message: { content: '{"summary":"cut off' } }] },
        };
      }
      return {
        status: 200,
        payload: { choices: [{ finish_reason: 'stop', message: { content: '{"summary":"complete"}' } }] },
      };
    };

    const out = await llm.chatJsonRetry<{ summary: string }>([{ role: 'user', content: 'review' }], { numPredict: 600 });
    expect(out).toEqual({ summary: 'complete' });
    const posts = fakes.gemini.seen.filter((r) => r.method === 'POST');
    expect(posts).toHaveLength(2);
    expect(posts[0]!.body?.max_tokens).toBe(600);
    expect(posts[1]!.body?.max_tokens).toBe(2048);
    expect(posts[1]!.body?.messages).toEqual([{ role: 'user', content: 'review' }]);
  });

  it('keeps the repair prompt and numPredict when chatJsonRetry gets invalid JSON without truncation', async () => {
    useProvider('gemini', fakes.gemini.url);
    let calls = 0;
    geminiChatReply = () => {
      calls++;
      if (calls === 1) {
        return {
          status: 200,
          payload: { choices: [{ finish_reason: 'stop', message: { content: 'not json at all' } }] },
        };
      }
      return {
        status: 200,
        payload: { choices: [{ finish_reason: 'stop', message: { content: '{"summary":"fixed"}' } }] },
      };
    };

    const out = await llm.chatJsonRetry<{ summary: string }>([{ role: 'user', content: 'review' }], { numPredict: 600 });
    expect(out).toEqual({ summary: 'fixed' });
    const posts = fakes.gemini.seen.filter((r) => r.method === 'POST');
    expect(posts).toHaveLength(2);
    expect(posts[0]!.body?.max_tokens).toBe(600);
    expect(posts[1]!.body?.max_tokens).toBe(600);
    expect(posts[1]!.body?.messages).toEqual([
      { role: 'user', content: 'review' },
      { role: 'user', content: 'Your previous reply was not valid JSON. Reply ONLY with the JSON object, no surrounding text.' },
    ]);
  });

  it('falls back to none for an unknown GEMINI_REASONING_EFFORT level', () => {
    process.env.GEMINI_REASONING_EFFORT = 'invalid_typo';
    expect(llm.geminiReasoningEffort()).toBe('none');
    delete process.env.GEMINI_REASONING_EFFORT;
  });

  it('counts as configured only with a key', () => {
    useProvider('gemini', '');
    expect(llm.llmConfigured()).toBe(true);
    expect(llm.llmUrl()).toBe('https://generativelanguage.googleapis.com/v1beta/openai');
    delete process.env.GEMINI_API_KEY;
    expect(llm.llmConfigured()).toBe(false);
  });
});

// The coach writes each chunk to the browser as it arrives (an SSE write, which
// can fail). Swallowing that rejection as a "malformed line" left the model
// generating — and billing — for a client that had already gone away.
describe('OpenRouter', () => {
  // The URL is the API root, as OpenRouter documents it: …/api/v1.
  const root = () => `${fakes.openrouter.url}/api/v1`;

  it('lists text models from /models with the Bearer key', async () => {
    const r = await llm.testConnection(root(), 'openrouter');
    // An image generator can't coach; an entry without modality info is kept.
    expect(r).toEqual({ ok: true, models: [{ name: MODEL.openrouter, size: 0 }, { name: 'acme/legacy', size: 0 }] });
    expect(paths(fakes.openrouter)).toEqual(['GET /api/v1/models']);
    expect(fakes.openrouter.seen[0]!.auth).toBe(`Bearer ${OPENROUTER_KEY}`);
  });

  it('refuses to test without a key, and never calls out', async () => {
    delete process.env.OPENROUTER_API_KEY;
    setSetting('openrouter_api_key', '');
    const r = await llm.testConnection(root(), 'openrouter');
    expect(r).toEqual({ ok: false, error: 'openrouter_api_key_missing' });
    expect(fakes.openrouter.seen).toHaveLength(0);
  });

  it('falls back to the key saved in settings when the env var is unset', async () => {
    delete process.env.OPENROUTER_API_KEY;
    setSetting('openrouter_api_key', OPENROUTER_KEY);
    const r = await llm.testConnection(root(), 'openrouter');
    expect(r.ok).toBe(true);
    setSetting('openrouter_api_key', '');
  });

  it('tests a model on /chat/completions with reasoning off and without vLLM-only fields', async () => {
    const r = await llm.testModel(`${root()}/`, MODEL.openrouter, 5000, 'openrouter');
    expect(r).toMatchObject({ ok: true, sample: 'OK' });
    const req = fakes.openrouter.seen[0]!;
    expect(`${req.method} ${req.path}`).toBe('POST /api/v1/chat/completions');
    expect(req.auth).toBe(`Bearer ${OPENROUTER_KEY}`);
    expect(req.body).toMatchObject({ reasoning: { effort: 'none' } });
    expect(req.body).not.toHaveProperty('chat_template_kwargs');
    expect(req.body).not.toHaveProperty('reasoning_effort');
  });

  it('streams the coach and writes JSON reviews with reasoning off and the whole budget for the answer', async () => {
    useProvider('openrouter', root());
    let text = '';
    await llm.chatStream([{ role: 'user', content: 'hi' }], (t) => { text += t; });
    expect(text).toBe('Develop your knight.');
    expect(await llm.chatJson([{ role: 'user', content: 'review' }])).toEqual({ summary: 'ok' });
    const posts = fakes.openrouter.seen.filter((r) => r.method === 'POST');
    expect(posts.map((r) => r.path)).toEqual(['/api/v1/chat/completions', '/api/v1/chat/completions']);
    expect(posts[0]!.body).toMatchObject({ reasoning: { effort: 'none' }, max_tokens: 220, stream: true });
    expect(posts[1]!.body).toMatchObject({ reasoning: { effort: 'none' }, max_tokens: 1500, response_format: { type: 'json_object' } });
  });

  it('asks for the lowest effort, not the model default, when reasoning cannot be turned off, and remembers it', async () => {
    // Dropping the field would leave the model on its own default, which for
    // some (Muse Ember) is the maximum: slow and costly for a one-line answer.
    useProvider('openrouter', root());
    setSetting('openrouter_model', 'acme/always-thinks');
    openrouterChatReply = (body) => ((body?.reasoning as { effort?: string } | undefined)?.effort === 'none')
      ? { status: 400, payload: { error: { message: 'Reasoning is mandatory for this endpoint and cannot be disabled.', code: 400 } } }
      : null;
    let text = '';
    await llm.chatStream([{ role: 'user', content: 'hi' }], (t) => { text += t; });
    expect(text).toBe('Develop your knight.');
    const posts = fakes.openrouter.seen.filter((r) => r.method === 'POST');
    expect(posts).toHaveLength(2);
    expect(posts[1]!.body).toMatchObject({ reasoning: { effort: 'minimal' }, max_tokens: 220 + 1024 });

    // A second call pays for one request, not two, and keeps the reserve.
    fakes.openrouter.seen.length = 0;
    expect(await llm.chatJson([{ role: 'user', content: 'review' }])).toEqual({ summary: 'ok' });
    const again = fakes.openrouter.seen.filter((r) => r.method === 'POST');
    expect(again).toHaveLength(1);
    expect(again[0]!.body).toMatchObject({ reasoning: { effort: 'minimal' }, max_tokens: 1500 + 1024 });
    setSetting('openrouter_model', MODEL.openrouter);
  });

  it('does not retry a 400 that has nothing to do with reasoning', async () => {
    useProvider('openrouter', root());
    openrouterChatReply = () => ({ status: 400, payload: { error: { message: 'deepseek/nope is not a valid model ID', code: 400 } } });
    await expect(llm.chatStream([{ role: 'user', content: 'hi' }], () => {}))
      .rejects.toThrow('llm_deepseek/nope is not a valid model ID');
    expect(fakes.openrouter.seen.filter((r) => r.method === 'POST')).toHaveLength(1);
  });

  it('counts as configured only with a key, and defaults to the official endpoint and a cheap model', () => {
    setSetting('llm_provider', 'openrouter');
    setSetting('openrouter_url', '');
    setSetting('openrouter_model', '');
    expect(llm.llmConfigured()).toBe(true);
    expect(llm.llmUrl()).toBe('https://openrouter.ai/api/v1');
    expect(llm.llmModel()).toBe('deepseek/deepseek-v4-flash');
    delete process.env.OPENROUTER_API_KEY;
    setSetting('openrouter_api_key', '');
    expect(llm.llmConfigured()).toBe(false);
  });
});

describe('TrustedRouter', () => {
  const root = () => `${fakes.trustedrouter.url}/v1`;
  const posts = () => fakes.trustedrouter.seen.filter((r) => r.method === 'POST');
  const refuse = (message: string) => ({ status: 400, payload: { error: { message, code: 400 } } });

  it('lists the live text models, without sending the key to the public list', async () => {
    const r = await llm.testConnection(root(), 'trustedrouter');
    expect(r).toEqual({ ok: true, models: [{ name: MODEL.trustedrouter, size: 0 }, { name: 'openai/gpt-6-luna', size: 0 }] });
    expect(fakes.trustedrouter.seen).toEqual([
      { method: 'GET', path: '/v1/models', query: 'output_modalities=text&view=compact', auth: undefined, title: 'Patzer', body: undefined },
    ]);
  });

  it('refuses to test without a key, and never calls out', async () => {
    delete process.env.TRUSTEDROUTER_API_KEY;
    setSetting('trustedrouter_api_key', '');
    // Another provider's key is no substitute.
    const r = await llm.testConnection(root(), 'trustedrouter');
    expect(r).toEqual({ ok: false, error: 'trustedrouter_api_key_missing' });
    expect(fakes.trustedrouter.seen).toHaveLength(0);
  });

  it('streams the coach and writes JSON reviews with its own key, reasoning off and the whole budget for the answer', async () => {
    useProvider('trustedrouter', root());
    let text = '';
    await llm.chatStream([{ role: 'user', content: 'hi' }], (t) => { text += t; });
    expect(text).toBe('Develop your knight.');
    expect(await llm.chatJson([{ role: 'user', content: 'review' }])).toEqual({ summary: 'ok' });
    expect(posts().map((r) => [r.path, r.auth, r.title])).toEqual([
      ['/v1/chat/completions', `Bearer ${TRUSTEDROUTER_KEY}`, 'Patzer'],
      ['/v1/chat/completions', `Bearer ${TRUSTEDROUTER_KEY}`, 'Patzer'],
    ]);
    expect(posts()[0]!.body).toMatchObject({ reasoning_effort: 'none', max_tokens: 220, stream: true });
    expect(posts()[1]!.body).toMatchObject({ reasoning_effort: 'none', max_tokens: 1500, response_format: { type: 'json_object' } });
    for (const p of posts()) expect(p.body).not.toHaveProperty('reasoning');
  });

  it('names Patzer to TrustedRouter only', async () => {
    useProvider('openrouter', `${fakes.openrouter.url}/api/v1`);
    await llm.testConnection(`${fakes.openrouter.url}/api/v1`, 'openrouter');
    await llm.chatStream([{ role: 'user', content: 'hi' }], () => {});
    expect(fakes.openrouter.seen.map((r) => r.title)).toEqual([undefined, undefined]);
  });

  it('asks for low effort when a model cannot turn reasoning off, and remembers it', async () => {
    useProvider('trustedrouter', root());
    setSetting('trustedrouter_model', 'acme/always-thinks');
    trustedrouterChatReply = (body) => body?.reasoning_effort === 'none' ? refuse("reasoning_effort 'none' is not supported by this model") : null;
    await llm.chatStream([{ role: 'user', content: 'hi' }], () => {});
    expect(posts().map((r) => [r.body?.reasoning_effort, r.body?.max_tokens])).toEqual([['none', 220], ['low', 220 + 1024]]);

    fakes.trustedrouter.seen.length = 0;
    expect(await llm.chatJson([{ role: 'user', content: 'review' }])).toEqual({ summary: 'ok' });
    expect(posts().map((r) => [r.body?.reasoning_effort, r.body?.max_tokens])).toEqual([['low', 1500 + 1024]]);
  });

  it('leaves the effort out for a model that takes neither "none" nor "low"', async () => {
    trustedrouterChatReply = (body) => body?.reasoning_effort ? refuse('reasoning_effort must be one of: high, max') : null;
    expect(await llm.testModel(root(), 'acme/high-or-max', 5000, 'trustedrouter')).toMatchObject({ ok: true, sample: 'OK' });
    expect(posts().map((r) => r.body?.reasoning_effort)).toEqual(['none', 'low', undefined]);
    // A smoke test sets no token limit, so none is added either.
    expect(posts()[2]!.body).not.toHaveProperty('max_tokens');
  });

  it('does not retry a 400 that has nothing to do with reasoning', async () => {
    useProvider('trustedrouter', root());
    trustedrouterChatReply = () => refuse('acme/nope is not a valid model ID');
    await expect(llm.chatStream([{ role: 'user', content: 'hi' }], () => {})).rejects.toThrow('llm_acme/nope is not a valid model ID');
    expect(posts()).toHaveLength(1);
  });

  it('checks a model on TrustedRouter even when OpenRouter was seen serving the same id', async () => {
    useProvider('openrouter', `${fakes.openrouter.url}/api/v1`);
    expect(await llm.ensureModel(MODEL.openrouter)).toBe(true);
    useProvider('trustedrouter', root());
    expect(await llm.ensureModel(MODEL.openrouter)).toBe(false);
    expect(paths(fakes.trustedrouter)).toEqual(['GET /v1/models']);
  });

  it('counts as configured only with a key, and defaults to the official endpoint and a cheap model', () => {
    setSetting('llm_provider', 'trustedrouter');
    setSetting('trustedrouter_url', '');
    setSetting('trustedrouter_model', '');
    expect(llm.llmConfigured()).toBe(true);
    expect(llm.llmUrl()).toBe('https://api.trustedrouter.com/v1');
    expect(llm.llmModel()).toBe('deepseek/deepseek-v4.1-flash');
    delete process.env.TRUSTEDROUTER_API_KEY;
    setSetting('trustedrouter_api_key', '');
    expect(llm.llmConfigured()).toBe(false);
  });
});

describe('a failing onChunk', () => {
  it('stops the stream instead of being read as a bad line', async () => {
    useProvider('gemini', fakes.gemini.url);
    await expect(llm.chatStream([{ role: 'user', content: 'hi' }], () => { throw new Error('client gone'); }))
      .rejects.toThrow('client gone');

    useProvider('ollama', fakes.ollama.url);
    await expect(llm.chatStream([{ role: 'user', content: 'hi' }], async () => { throw new Error('client gone'); }))
      .rejects.toThrow('client gone');
  });

  it('still skips a line that is not JSON', async () => {
    useProvider('ollama', fakes.ollama.url);
    let text = '';
    await llm.chatStream([{ role: 'user', content: 'hi' }], (t) => { text += t; });
    expect(text).toBe('Develop your knight.');
  });
});

describe('Ollama', () => {
  for (const spell of ['', '/']) {
    it(`lists, tests, streams and reviews on its native routes (<server>${spell})`, async () => {
      const url = fakes.ollama.url + spell;
      expect(await llm.testConnection(url, 'ollama')).toEqual({ ok: true, models: [{ name: MODEL.ollama, size: 1 }] });
      expect(await llm.testModel(url, MODEL.ollama, 5000, 'ollama')).toMatchObject({ ok: true, sample: 'OK' });
      useProvider('ollama', url);
      let text = '';
      await llm.chatStream([{ role: 'user', content: 'hi' }], (t) => { text += t; });
      expect(text).toBe('Develop your knight.');
      expect(await llm.chatJson([{ role: 'user', content: 'review' }])).toEqual({ summary: 'ok' });
      expect(new Set(paths(fakes.ollama))).toEqual(new Set(['GET /api/tags', 'POST /api/chat']));
      expect(fakes.ollama.seen.every((s) => s.auth === undefined)).toBe(true);
    });
  }

  it('is not configured without a URL', () => {
    useProvider('ollama', '');
    expect(llm.llmConfigured()).toBe(false);
  });
});

describe('switching providers keeps each one\'s settings', () => {
  it('reads the URL and model of the selected provider only', () => {
    setSetting('ollama_url', fakes.ollama.url);
    setSetting('vllm_url', `${fakes.vllm.url}/`);
    setSetting('lmstudio_url', `${fakes.lmstudio.url}/`);
    setSetting('gemini_url', `${fakes.gemini.url}/`);
    setSetting('ollama_model', MODEL.ollama);
    setSetting('vllm_model', MODEL.vllm);
    setSetting('lmstudio_model', MODEL.lmstudio);
    setSetting('gemini_model', MODEL.gemini);
    setSetting('llm_provider', 'vllm');
    expect([llm.llmUrl(), llm.llmModel()]).toEqual([fakes.vllm.url, MODEL.vllm]);
    setSetting('llm_provider', 'lmstudio');
    expect([llm.llmUrl(), llm.llmModel()]).toEqual([fakes.lmstudio.url, MODEL.lmstudio]);
    setSetting('llm_provider', 'gemini');
    expect([llm.llmUrl(), llm.llmModel()]).toEqual([fakes.gemini.url, MODEL.gemini]);
    setSetting('llm_provider', 'ollama');
    expect([llm.llmUrl(), llm.llmModel()]).toEqual([fakes.ollama.url, MODEL.ollama]);
  });
});

// COACH_PROVIDER, COACH_URL, COACH_MODEL and COACH_API_KEY (#132).
describe('the coach from the environment', () => {
  const KEY = 'sk-coach-789';
  const auths = (f: Fake) => f.seen.map((s) => s.auth);
  const setEnv = (provider: string, url = '', model = '', key = '') => Object.assign(process.env, {
    COACH_PROVIDER: provider, COACH_URL: url, COACH_MODEL: model, COACH_API_KEY: key,
  });
  const system = async () => (await admin.request('/system', { headers: { Cookie: adminCookie } })).json() as Promise<Record<string, unknown>>;

  beforeEach(() => {
    useProvider('ollama', 'http://saved.invalid:11434');
    for (const p of ['vllm', 'lmstudio', 'deepseek', 'gemini', 'openrouter', 'trustedrouter']) {
      setSetting(`${p}_url`, `http://saved-${p}.invalid`);
      setSetting(`${p}_model`, `saved-${p}`);
    }
  });
  afterAll(() => {
    for (const name of COACH_VARS) delete process.env[name];
    for (const p of ['ollama', 'vllm', 'lmstudio', 'deepseek', 'gemini', 'openrouter', 'trustedrouter']) {
      setSetting(`${p}_url`, '');
      setSetting(`${p}_model`, '');
    }
  });

  for (const p of Object.keys(MODEL) as Kind[]) {
    it(`replaces the saved provider, URL and model with ${p}`, async () => {
      const url = p === 'openrouter' ? `${fakes[p].url}/api/v1` : p === 'trustedrouter' ? `${fakes[p].url}/v1` : fakes[p].url;
      setEnv(p, url, MODEL[p]);
      expect([llm.llmProvider(), llm.llmUrl(), llm.llmModel()]).toEqual([p, url, MODEL[p]]);
      expect(await llm.testModel(url, MODEL[p])).toMatchObject({ ok: true });
      expect(fakes[p].seen.length).toBeGreaterThan(0);
    });
  }

  it('keeps the saved URL and model of the provider when only COACH_PROVIDER is set', () => {
    setEnv('vllm');
    expect([llm.llmProvider(), llm.llmUrl(), llm.llmModel()]).toEqual(['vllm', 'http://saved-vllm.invalid', 'saved-vllm']);
  });

  it('counts empty variables as unset, the way compose passes them on', () => {
    setEnv('');
    expect(llm.coachEnv()).toBeNull();
    expect(llm.coachEnvProblems()).toEqual([]);
    expect([llm.llmProvider(), llm.llmUrl()]).toEqual(['ollama', 'http://saved.invalid:11434']);
  });

  it('sends COACH_API_KEY to vLLM and LM Studio, which get no key otherwise', async () => {
    for (const p of ['vllm', 'lmstudio'] as const) {
      setEnv(p, fakes[p].url, MODEL[p], KEY);
      await llm.testConnection(fakes[p].url, p);
      await llm.testModel(fakes[p].url, MODEL[p]);
      expect(auths(fakes[p])).toEqual([`Bearer ${KEY}`, `Bearer ${KEY}`]);
      fakes[p].seen.length = 0;
      setEnv(p, fakes[p].url, MODEL[p]);
      await llm.testConnection(fakes[p].url, p);
      expect(auths(fakes[p])).toEqual([undefined]);
    }
  });

  it('uses COACH_API_KEY before the saved key, and the provider\'s own variable before both', () => {
    setSetting('deepseek_api_key', 'sk-saved');
    setEnv('deepseek', '', '', KEY);
    expect(llm.deepseekApiKey()).toBe(DEEPSEEK_KEY);
    delete process.env.DEEPSEEK_API_KEY;
    expect(llm.deepseekApiKey()).toBe(KEY);
    delete process.env.COACH_API_KEY;
    expect(llm.deepseekApiKey()).toBe('sk-saved');
    setSetting('deepseek_api_key', '');
  });

  it('never gives COACH_API_KEY to another provider', async () => {
    delete process.env.DEEPSEEK_API_KEY;
    delete process.env.GEMINI_API_KEY;
    setEnv('openrouter', '', '', KEY);
    expect([llm.deepseekApiKey(), llm.geminiApiKey()]).toEqual([null, null]);
    await llm.testConnection(fakes.vllm.url, 'vllm');
    expect(auths(fakes.vllm)).toEqual([undefined]);
  });

  it('ignores the other variables without a valid COACH_PROVIDER, and says so without a value', () => {
    for (const provider of ['', 'chatgpt']) {
      setEnv(provider, fakes.vllm.url, 'some-model', KEY);
      expect([llm.llmProvider(), llm.llmUrl(), llm.llmModel()]).toEqual(['ollama', 'http://saved.invalid:11434', MODEL.ollama]);
      const problems = llm.coachEnvProblems().join('\n');
      expect(problems).toContain('COACH_URL, COACH_MODEL, COACH_API_KEY ignored');
      for (const value of ['chatgpt', fakes.vllm.url, 'some-model', KEY]) expect(problems).not.toContain(value);
    }
  });

  it('reports a COACH_URL that is no http(s) URL and a key Ollama would not take', () => {
    setEnv('ollama', KEY, '', KEY);
    expect(llm.llmUrl()).toBe('http://saved.invalid:11434');
    const problems = llm.coachEnvProblems();
    expect(problems).toHaveLength(2);
    expect(problems.join('\n')).not.toContain(KEY);
  });

  it('shows Admin → System what is in force, and never the key', async () => {
    expect(await system()).toMatchObject({ coach_env: { provider: false, url: false, model: false, api_key: false } });
    setEnv('vllm', fakes.vllm.url, MODEL.vllm, KEY);
    const body = await system();
    expect(body).toMatchObject({
      llm_provider: 'vllm', vllm_url: fakes.vllm.url, vllm_model: MODEL.vllm,
      coach_env: { provider: true, url: true, model: true, api_key: true },
    });
    expect(JSON.stringify(body)).not.toContain(KEY);
  });

  it('does not store the values of the variables when the form sends them back', async () => {
    setEnv('vllm', fakes.vllm.url, MODEL.vllm);
    const res = await admin.request('/system', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ llm_provider: 'vllm', vllm_url: fakes.vllm.url, vllm_model: MODEL.vllm, lmstudio_model: 'typed' }),
    });
    expect(res.status).toBe(200);
    setEnv('');
    expect(await system()).toMatchObject({
      llm_provider: 'ollama', vllm_url: 'http://saved-vllm.invalid', vllm_model: 'saved-vllm', lmstudio_model: 'typed',
    });
  });
});

// The buttons in Admin → System, through the real admin router.
describe('Admin → System test buttons', () => {
  async function post(path: string, body: unknown) {
    const res = await admin.request(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() as Record<string, unknown> };
  }

  for (const spell of ['', '/v1']) {
    it(`"Test" and "Test ALL models" work for vLLM (<server>${spell})`, async () => {
      const url = fakes.vllm.url + spell;
      const t = await post('/test/ollama', { url, provider: 'vllm' });
      expect(t.body).toMatchObject({ ok: true, models: [{ name: MODEL.vllm }] });
      const all = await post('/test/ollama-models', { url, provider: 'vllm' });
      expect(all.body).toMatchObject({ ok: true, results: [{ model: MODEL.vllm, ok: true, sample: 'OK' }] });
      expect(paths(fakes.vllm)).toEqual(['GET /v1/models', 'GET /v1/models', 'POST /v1/chat/completions']);
    });

    it(`"Test" and "Test ALL models" work for LM Studio (<server>${spell})`, async () => {
      const url = fakes.lmstudio.url + spell;
      const t = await post('/test/ollama', { url, provider: 'lmstudio' });
      expect(t.body).toMatchObject({ ok: true, models: [{ name: MODEL.lmstudio }] });
      const all = await post('/test/ollama-models', { url, provider: 'lmstudio' });
      expect(all.body).toMatchObject({ ok: true, results: [{ model: MODEL.lmstudio, ok: true, sample: 'OK' }] });
      expect(paths(fakes.lmstudio)).toEqual(['GET /v1/models', 'GET /v1/models', 'POST /v1/chat/completions']);
    });
  }

  it('"Test" and "Test ALL models" work for OpenRouter', async () => {
    const url = `${fakes.openrouter.url}/api/v1`;
    const t = await post('/test/ollama', { url, provider: 'openrouter' });
    expect(t.body).toMatchObject({ ok: true, models: [{ name: MODEL.openrouter }, { name: 'acme/legacy' }] });
    const all = await post('/test/ollama-models', { url, provider: 'openrouter' });
    expect(all.body).toMatchObject({ ok: true, results: [{ model: MODEL.openrouter, ok: true, sample: 'OK' }, { model: 'acme/legacy', ok: true }] });
  });

  it('saves the OpenRouter key and never returns it', async () => {
    delete process.env.OPENROUTER_API_KEY;
    const patch = await admin.request('/system', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ llm_provider: 'openrouter', openrouter_api_key: 'sk-or-saved', openrouter_model: MODEL.openrouter }),
    });
    expect(patch.status).toBe(200);
    const res = await admin.request('/system', { headers: { Cookie: adminCookie } });
    const body = await res.json() as Record<string, unknown>;
    expect(body).toMatchObject({ llm_provider: 'openrouter', openrouter_model: MODEL.openrouter, openrouter_key_set: true, openrouter_env_override: false });
    expect(JSON.stringify(body)).not.toContain('sk-or-saved');
    expect(llm.openrouterApiKey()).toBe('sk-or-saved');
    setSetting('openrouter_api_key', '');
    setSetting('llm_provider', 'ollama');
  });

  it('"Test" and "Test ALL models" work for TrustedRouter, with a key that is not saved yet', async () => {
    delete process.env.TRUSTEDROUTER_API_KEY;
    const url = `${fakes.trustedrouter.url}/v1`;
    const t = await post('/test/ollama', { url, provider: 'trustedrouter', api_key: TRUSTEDROUTER_KEY });
    expect(t.body).toMatchObject({ ok: true, models: [{ name: MODEL.trustedrouter }, { name: 'openai/gpt-6-luna' }] });
    const all = await post('/test/ollama-models', { url, provider: 'trustedrouter', api_key: TRUSTEDROUTER_KEY });
    expect(all.body).toMatchObject({ ok: true, results: [{ model: MODEL.trustedrouter, ok: true, sample: 'OK' }, { model: 'openai/gpt-6-luna', ok: true }] });
  });

  it('saves the TrustedRouter key and never returns it', async () => {
    delete process.env.TRUSTEDROUTER_API_KEY;
    const patch = await admin.request('/system', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ llm_provider: 'trustedrouter', trustedrouter_api_key: 'sk-tr-saved', trustedrouter_model: MODEL.trustedrouter, trustedrouter_url: '' }),
    });
    expect(patch.status).toBe(200);
    const res = await admin.request('/system', { headers: { Cookie: adminCookie } });
    const body = await res.json() as Record<string, unknown>;
    expect(body).toMatchObject({ llm_provider: 'trustedrouter', trustedrouter_model: MODEL.trustedrouter, trustedrouter_url: '', trustedrouter_key_set: true, trustedrouter_env_override: false });
    expect(JSON.stringify(body)).not.toContain('sk-tr-saved');
    expect(llm.trustedrouterApiKey()).toBe('sk-tr-saved');
    setSetting('trustedrouter_api_key', '');
    setSetting('llm_provider', 'ollama');
  });

  it('"Test ALL models" works for Ollama, DeepSeek and Gemini', async () => {
    const o = await post('/test/ollama-models', { url: fakes.ollama.url, provider: 'ollama' });
    expect(o.body).toMatchObject({ ok: true, results: [{ model: MODEL.ollama, ok: true }] });
    const d = await post('/test/ollama-models', { url: fakes.deepseek.url, provider: 'deepseek' });
    expect(d.body).toMatchObject({ ok: true, results: [{ model: MODEL.deepseek, ok: true }] });
    const g = await post('/test/ollama-models', { url: fakes.gemini.url, provider: 'gemini' });
    expect(g.body).toMatchObject({ ok: true, results: [{ model: MODEL.gemini, ok: true }] });
  });

  it('"Test ALL models" tests every chat model the host serves', async () => {
    // It says ALL, so it tests all of them — the UI warns about the cost of a
    // hosted catalogue before asking for this.
    geminiCatalog = ['gemini-2.5-flash', 'gemini-3.8-flash', 'gemini-3.6-flash',
      'gemini-2.0-flash', 'gemma-3-27b-it', 'gemini-3.7-flash', 'text-embedding-004'];
    const r = await post('/test/ollama-models', { url: fakes.gemini.url, provider: 'gemini' });
    const body = r.body as { ok: boolean; results: { model: string; ok: boolean }[] };
    expect(body.ok).toBe(true);
    // Every one but the embedding model, which is not a chat model.
    expect(body.results.map((x) => x.model)).toEqual(geminiCatalog.slice(0, 6));
    expect(body.results.every((x) => x.ok)).toBe(true);
  });

  it('rejects a reasoning_effort that is not one of the four levels', async () => {
    const r = await post('/test/ollama-models', { url: fakes.gemini.url, provider: 'gemini', reasoning_effort: 'turbo' });
    expect(r.body).toMatchObject({ ok: true });
    // Dropped rather than passed on for Google to 400 on.
    expect(fakes.gemini.seen.find((x) => x.method === 'POST')?.body).toMatchObject({ reasoning_effort: 'none' });
  });

  it('falls back to none when GEMINI_REASONING_EFFORT env var or argument is invalid', () => {
    process.env.GEMINI_REASONING_EFFORT = 'turbo';
    expect(llm.geminiReasoningEffort()).toBe('none');
    expect(llm.geminiEffectiveEffort('invalid_level')).toBe('none');
    expect(llm.geminiEffectiveEffort('invalid_level', 'gemini-3.8-flash')).toBe('low');
    delete process.env.GEMINI_REASONING_EFFORT;
  });

  it('does not store gemini_reasoning_effort while the env var supplies it', async () => {
    setSetting('gemini_reasoning_effort', '');
    process.env.GEMINI_REASONING_EFFORT = 'high';
    const patchRes = await admin.request('/system', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ gemini_reasoning_effort: 'medium' }),
    });
    expect(patchRes.status).toBe(200);
    expect(await (await admin.request('/system', { headers: { Cookie: adminCookie } })).json())
      .toMatchObject({ gemini_reasoning_effort: 'high', gemini_reasoning_effort_env_override: true });
    // The read-only field's value must not have been written behind it.
    delete process.env.GEMINI_REASONING_EFFORT;
    expect(await (await admin.request('/system', { headers: { Cookie: adminCookie } })).json())
      .toMatchObject({ gemini_reasoning_effort: 'none' });
  });

  it('supports passing api_key in request body without saving first', async () => {
    delete process.env.GEMINI_API_KEY;
    setSetting('gemini_api_key', '');
    const missing = await post('/test/ollama', { url: fakes.gemini.url, provider: 'gemini' });
    expect(missing.body).toMatchObject({ ok: false, error: 'gemini_api_key_missing' });

    const withKey = await post('/test/ollama', { url: fakes.gemini.url, provider: 'gemini', api_key: GEMINI_KEY });
    expect(withKey.body).toMatchObject({ ok: true, models: [{ name: MODEL.gemini }] });

    const allWithKey = await post('/test/ollama-models', { url: fakes.gemini.url, provider: 'gemini', api_key: GEMINI_KEY });
    expect(allWithKey.body).toMatchObject({ ok: true, results: [{ model: MODEL.gemini, ok: true }] });
  });

  it('saves and returns gemini_reasoning_effort via admin settings', async () => {
    const patchRes = await admin.request('/system', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ gemini_reasoning_effort: 'medium' }),
    });
    expect(patchRes.status).toBe(200);
    const getRes = await admin.request('/system', { headers: { Cookie: adminCookie } });
    expect(await getRes.json()).toMatchObject({ gemini_reasoning_effort: 'medium' });
    await admin.request('/system', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ gemini_reasoning_effort: 'none' }),
    });
  });
});

// Cost tracking: every call records the tokens the provider reported, and the
// cost at the model's price that day, in llm_usage. Admin → System reads it.
describe('usage and cost', () => {
  type Row = { provider: string; model: string; purpose: string; user_id: number | null; input_tokens: number; output_tokens: number; cost_usd: number | null };
  let usage: typeof import('../src/coach/usage.js');
  let rows: () => Row[];

  beforeAll(async () => {
    usage = await import('../src/coach/usage.js');
    const { db } = await import('../src/db.js');
    rows = () => db.prepare('SELECT provider, model, purpose, user_id, input_tokens, output_tokens, cost_usd FROM llm_usage ORDER BY id').all() as Row[];
  });
  beforeEach(async () => {
    (await import('../src/db.js')).db.prepare('DELETE FROM llm_usage').run();
    setSetting('llm_prices', '');
  });

  it('asks Gemini for streamed usage and bills hidden thinking as output', async () => {
    useProvider('gemini', fakes.gemini.url);
    setSetting('gemini_model', 'gemini-4-hydrogen');
    await llm.chatStream([{ role: 'user', content: 'hi' }], () => {}, { fallback: false, purpose: 'coach_auto', userId: 1 });
    expect(fakes.gemini.seen.find((s) => s.method === 'POST')?.body).toMatchObject({ stream_options: { include_usage: true } });
    // The last running total wins: prompt 33, total 33 + 2 + 17 → 19 billed as output.
    expect(rows()).toEqual([{ provider: 'gemini', model: 'gemini-4-hydrogen', purpose: 'coach_auto', user_id: 1, input_tokens: 33, output_tokens: 19, cost_usd: expect.closeTo((33 * 1.5 + 19 * 7.5) / 1e6, 12) }]);
  });

  it('asks OpenRouter for streamed usage, and prices GPT-6.2 Sol and Muse Ember', async () => {
    useProvider('openrouter', `${fakes.openrouter.url}/api/v1`);
    setSetting('openrouter_model', 'meta/muse-ember');
    await llm.chatStream([{ role: 'user', content: 'hi' }], () => {}, { fallback: false, purpose: 'coach_explain', userId: 1 });
    expect(fakes.openrouter.seen.find((s) => s.method === 'POST')?.body).toMatchObject({ stream_options: { include_usage: true } });
    expect(rows()).toEqual([expect.objectContaining({ provider: 'openrouter', model: 'meta/muse-ember', input_tokens: 33, output_tokens: 19, cost_usd: expect.closeTo((33 * 0.1 + 19 * 0.5) / 1e6, 12) })]);
    expect(usage.priceFor('openrouter', 'openai/gpt-6.2-sol')).toMatchObject({ in: 2, out: 10 });
    expect(usage.priceFor('openrouter', 'meta/muse-ember')).toMatchObject({ in: 0.1, out: 0.5 });
    setSetting('openrouter_model', MODEL.openrouter);
  });

  it('records the cost OpenRouter reports over any price table', async () => {
    // OpenRouter bills hundreds of models; its usage.cost is what it charged.
    useProvider('openrouter', `${fakes.openrouter.url}/api/v1`);
    setSetting('openrouter_model', 'openai/gpt-6.2-sol');
    setSetting('llm_prices', JSON.stringify({ 'openai/gpt-6.2-sol': { in: 50, out: 50 } }));
    openrouterChatReply = () => ({ status: 200, payload: {
      choices: [{ message: { content: '{"summary":"ok"}' } }],
      usage: { prompt_tokens: 100, completion_tokens: 40, total_tokens: 140, cost: 0.0123 },
    } });
    expect(await llm.chatJson([{ role: 'user', content: 'review' }], { fallback: false, purpose: 'review' })).toEqual({ summary: 'ok' });
    expect(rows()).toEqual([expect.objectContaining({ provider: 'openrouter', input_tokens: 100, output_tokens: 40, cost_usd: 0.0123 })]);
    setSetting('openrouter_model', MODEL.openrouter);
  });

  it('asks TrustedRouter for streamed usage and records the cost it reports, in millionths of a dollar', async () => {
    useProvider('trustedrouter', `${fakes.trustedrouter.url}/v1`);
    await llm.chatStream([{ role: 'user', content: 'hi' }], () => {}, { fallback: false });
    expect(fakes.trustedrouter.seen.find((s) => s.method === 'POST')?.body).toMatchObject({ stream_options: { include_usage: true } });
    trustedrouterChatReply = () => ({ status: 200, payload: {
      choices: [{ message: { content: '{"summary":"ok"}' } }],
      usage: { prompt_tokens: 100, completion_tokens: 40, total_tokens: 140, cost_microdollars: 1200, total_cost_microdollars: 1250 },
    } });
    await llm.chatJson([{ role: 'user', content: 'review' }], { fallback: false, purpose: 'review' });
    // A reply without a cost, for a model with no known price, stays unpriced.
    expect(rows().map((r) => [r.provider, r.input_tokens, r.output_tokens, r.cost_usd])).toEqual([
      ['trustedrouter', 33, 19, null],
      ['trustedrouter', 100, 40, 0.00125],
    ]);
  });

  it('records JSON reviews and model tests too', async () => {
    useProvider('deepseek', fakes.deepseek.url);
    await llm.chatJson([{ role: 'user', content: 'review' }], { purpose: 'review', userId: 1 });
    await llm.testModel(fakes.deepseek.url, MODEL.deepseek, 5000, 'deepseek');
    expect(rows().map((r) => [r.purpose, r.input_tokens, r.output_tokens])).toEqual([['review', 100, 60], ['model_test', 100, 60]]);
    // No built-in price for DeepSeek: tokens are kept, the cost is unknown rather than $0.
    expect(rows().every((r) => r.cost_usd === null)).toBe(true);
  });

  it('records tokens for both attempts when truncated Gemini JSON is retried', async () => {
    useProvider('gemini', fakes.gemini.url);
    geminiChatReply = (body) => Number(body?.max_tokens) === 600 ? {
      status: 200,
      payload: {
        choices: [{ finish_reason: 'length', message: { content: '{"summary":"cut off' } }],
        usage: { prompt_tokens: 100, total_tokens: 700 },
      },
    } : {
      status: 200,
      payload: {
        choices: [{ finish_reason: 'stop', message: { content: '{"summary":"complete"}' } }],
        usage: { prompt_tokens: 100, total_tokens: 800 },
      },
    };

    const messages = [{ role: 'user' as const, content: 'review' }];
    await expect(llm.chatJsonRetry(messages, { numPredict: 600, purpose: 'review' }))
      .resolves.toEqual({ summary: 'complete' });
    expect(rows().map((r) => [r.purpose, r.input_tokens, r.output_tokens]))
      .toEqual([['review', 100, 600], ['review', 100, 700]]);
  });

  it('does not send stream_options to vLLM or LM Studio, and prices local models at $0', async () => {
    useProvider('vllm', fakes.vllm.url);
    await llm.chatStream([{ role: 'user', content: 'hi' }], () => {});
    expect(fakes.vllm.seen.find((s) => s.method === 'POST')?.body).not.toHaveProperty('stream_options');
    await llm.chatJson([{ role: 'user', content: 'review' }]);
    expect(rows()).toEqual([expect.objectContaining({ provider: 'vllm', input_tokens: 100, output_tokens: 60, cost_usd: 0, purpose: 'other' })]);
  });

  it('reads Ollama token counts from the final chunk', async () => {
    useProvider('ollama', fakes.ollama.url);
    await llm.chatStream([{ role: 'user', content: 'hi' }], () => {}, { purpose: 'hint' });
    expect(rows()).toEqual([expect.objectContaining({ provider: 'ollama', purpose: 'hint', input_tokens: 12, output_tokens: 7, cost_usd: 0 })]);
  });

  it('switches price on a dated change and matches a dated model variant to its family', () => {
    expect(usage.priceFor('gemini', 'gemini-3.8-flash', '2026-12-31')).toMatchObject({ in: 0.75, out: 3.75 });
    expect(usage.priceFor('gemini', 'gemini-3.8-flash', '2027-01-01')).toMatchObject({ in: 1.5, out: 7.5 });
    expect(usage.priceFor('gemini', 'models/gemini-3.8-flash-preview-11-2026', '2026-12-01')).toMatchObject({ in: 0.75 });
    expect(usage.priceFor('gemini', 'gemini-3.8-flashy')).toBeNull();
    expect(usage.priceFor('ollama', 'anything')).toEqual({ in: 0, out: 0 });
  });

  it('reads usage objects defensively', () => {
    expect(usage.usageFromOpenAi({ prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 })).toEqual({ inputTokens: 10, outputTokens: 5 });
    expect(usage.usageFromOpenAi({ prompt_tokens: 10, completion_tokens: 5 })).toEqual({ inputTokens: 10, outputTokens: 5 });
    expect(usage.usageFromOpenAi({ prompt_tokens: 10, completion_tokens: 5, total_tokens: 3 })).toEqual({ inputTokens: 10, outputTokens: 5 });
    expect(usage.usageFromOpenAi(null)).toBeNull();
    expect(usage.usageFromOpenAi({})).toBeNull();
    expect(usage.usageFromOpenAi({ prompt_tokens: 10, completion_tokens: 5, cost: 0.002 })).toEqual({ inputTokens: 10, outputTokens: 5, costUsd: 0.002 });
    expect(usage.usageFromOpenAi({ prompt_tokens: 10, completion_tokens: 5, cost: 'free' })).toEqual({ inputTokens: 10, outputTokens: 5 });
  });

  it('serves the summary to admins, and an override prices new calls only', async () => {
    useProvider('gemini', fakes.gemini.url);
    setSetting('gemini_model', 'gemini-4-hydrogen');
    await llm.chatJson([{ role: 'user', content: 'review' }], { fallback: false, purpose: 'review', userId: 1 });
    const save = await admin.request('/llm-prices', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ prices: { 'gemini-4-hydrogen': { in: 10, out: 100 } } }),
    });
    expect(save.status).toBe(200);
    await llm.chatJson([{ role: 'user', content: 'review' }], { fallback: false, purpose: 'review', userId: 1 });

    const res = await admin.request('/llm-usage', { headers: { Cookie: adminCookie } });
    expect(res.status).toBe(200);
    const body = await res.json() as { summary: { windows: Record<string, { calls: number; cost_usd: number }>; by_user: Array<{ username: string | null }>; by_purpose: Array<{ purpose: string }> }; current: { model: string; price: { in: number } } };
    const first = (100 * 1.5 + 60 * 7.5) / 1e6, second = (100 * 10 + 60 * 100) / 1e6;
    expect(body.summary.windows.today).toMatchObject({ calls: 2, cost_usd: expect.closeTo(first + second, 12) });
    expect(body.summary.windows.all_time.calls).toBe(2);
    expect(body.summary.by_user[0]?.username).toBe('boss');
    expect(body.summary.by_purpose.map((p) => p.purpose)).toEqual(['review']);
    expect(body.current).toMatchObject({ model: 'gemini-4-hydrogen', price: { in: 10 } });

    const bad = await admin.request('/llm-prices', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ prices: { x: { in: -1, out: 1 } } }),
    });
    expect(bad.status).toBe(400);
  });

  it('is admin-only', async () => {
    expect((await admin.request('/llm-usage')).status).toBe(401);
  });
});
