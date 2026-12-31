import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Chess } from 'chess.js';
import { LANGUAGES } from '../src/types.js';
import type { TryResult } from '../src/coach/tryMove.js';

// "Try it yourself": you play a move from any position, the coach comments on
// it in the first person and answers on the board (POST /api/coach/try).

const dir = mkdtempSync(join(tmpdir(), 'patzer-try-'));
process.env.DB_PATH = join(dir, 'try.db');

const at = (...moves: string[]) => { const c = new Chess(); for (const m of moves) c.move(m); return c.fen(); };
const SCHOLAR = at('e4', 'e5', 'Qh5', 'Nc6', 'Bc4');
const KNIGHTS = at('e4', 'e5', 'Nf3', 'Nc6');
const KNIGHTS_PREV = { fen: at('e4', 'e5', 'Nf3'), san: 'Nc6' };
const STALE = '7k/8/8/6Q1/8/8/8/K7 w - - 0 1';
const line = (cp: number | null, pv: string, mate: number | null = null) => ({ cp, mate, pv: pv.split(' ') });

const ENGINE: Record<string, ReturnType<typeof line>[]> = {
  [SCHOLAR]: [line(20, 'g7g6 h5f3 g8f6'), line(5, 'd8e7'), line(-5, 'd8f6')],
  [at('e4', 'e5', 'Qh5', 'Nc6', 'Bc4', 'Nf6')]: [line(null, 'h5f7', 1)],
  [at('e4', 'e5', 'Qh5', 'Nc6', 'Bc4', 'g6')]: [line(-20, 'h5f3 g8f6 g1e2 f8g7')],
  [KNIGHTS]: [line(35, 'f1b5 a7a6 b5a4'), line(30, 'f1c4'), line(25, 'd2d4')],
  [at('e4', 'e5', 'Nf3', 'Nc6', 'Nxe5')]: [line(420, 'c6e5 d2d4 e5g6 f1c4 g8f6 e1g1')],
  [STALE]: [line(null, 'a1b2 h8h7 b2c3', 9), line(900, 'a1a2')],
};

type Router = { request: (path: string, init?: RequestInit) => Response | Promise<Response> };
let coach: Router;
let cookie: string;
let engineUp = true;
let setEngine: typeof import('../src/coach/coaching.js')['setCoachEngine'];

beforeAll(async () => {
  const { db } = await import('../src/db.js');
  setEngine = (await import('../src/coach/coaching.js')).setCoachEngine;
  coach = (await import('../src/routes/coach.js')).default;
  const { createSession, SESSION_COOKIE_NAME } = await import('../src/auth/sessions.js');
  db.prepare(`INSERT INTO users (id, username, password_hash, role) VALUES (1, 'tal', 'x', 'user')`).run();
  db.prepare(`INSERT INTO profiles (user_id, display_name, language, audience) VALUES (1, 'T', 'en', 'beginner')`).run();
  cookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(createSession(1))}`;
  setEngine(async (fen) => (engineUp ? ENGINE[fen] ?? null : null));
});
beforeEach(() => { engineUp = true; });
afterAll(async () => {
  try { (await import('../src/db.js')).db.close(); } catch { /* ignore */ }
  rmSync(dir, { recursive: true, force: true });
});

const post = (body: unknown, session = cookie) => coach.request('/try', {
  method: 'POST', headers: { Cookie: session, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});
const tryIt = async (fen: string, uci: string, extra: object = {}) => {
  const res = await post({ fen, uci, ...extra });
  expect(res.status).toBe(200);
  return await res.json() as TryResult;
};

describe('POST /api/coach/try', () => {
  it('mates you for a blunder, as "I", and keeps the better move ready', async () => {
    const r = await tryIt(SCHOLAR, 'g8f6');
    expect(r.classification).toBe('blunder');
    expect(r.cp_loss).toBeGreaterThan(300);
    expect(r.text).toBe("Ouch, that's a big mistake! I play: the queen takes the pawn on f7 (checkmate).");
    expect(r.reply).toMatchObject({ san: 'Qxf7#', from: 'h5', to: 'f7' });
    expect(r.best_san).toBe('g6');
    expect(r.mate).toBe(1);
    expect(r.eval_cp).toBeGreaterThan(5000);
    expect(r.story.played!.moves.map((m) => m.who)).toEqual(['you', 'I']);
    expect(r.story.better!.moves[0]!.san).toBe('g6');
  });

  it('does not name the better move in the text', async () => {
    const r = await tryIt(SCHOLAR, 'g8f6');
    expect(r.text).not.toMatch(/g6/);
  });

  it('says a piece was protected when it is simply taken back', async () => {
    const r = await tryIt(KNIGHTS, 'f3e5', { previous: KNIGHTS_PREV });
    expect(r.text).toContain('That one was protected.');
    expect(r.text).toContain('I play: the knight takes the knight on e5.');
    expect(r.text).toContain('I win a knight, and in return you win a pawn');
  });

  it('praises the best move and offers no better one', async () => {
    const r = await tryIt(SCHOLAR, 'g7g6');
    expect(['best', 'great']).toContain(r.classification);
    expect(r.cp_loss).toBe(0);
    expect(r.text).toMatch(/^(Exactly|Great find)/);
    expect(r.text).toContain('I play: the queen from h5 to f3.');
    expect(r.best_san).toBeNull();
    expect(r.story.better).toBeNull();
  });

  it('ends with your checkmate, and with a draw by stalemate, without a reply', async () => {
    const mate = await tryIt(at('e4', 'e5', 'Qh5', 'Nc6', 'Bc4', 'Nf6'), 'h5f7');
    expect(mate).toMatchObject({ over: 'checkmate', reply: null, text: 'Checkmate! You got me.', eval_cp: 10000 });
    const draw = await tryIt(STALE, 'g5g6');
    expect(draw).toMatchObject({ over: 'draw', reply: null, eval_cp: 0 });
    expect(draw.text).toMatch(/draw\.$/);
    expect(['mistake', 'blunder', 'miss']).toContain(draw.classification);
  });

  it('speaks every language', async () => {
    const texts = new Set<string>();
    for (const language of LANGUAGES) {
      const r = await tryIt(KNIGHTS, 'f3e5', { language });
      expect(r.text).not.toMatch(/undefined|null|\$\{/);
      expect(r.story.played!.result).not.toMatch(/undefined|null/);
      texts.add(r.text);
    }
    expect(texts.size).toBe(LANGUAGES.length);
    expect([...texts].find((t) => t.includes('Аз играя'))).toContain('аз ти вземам кон');
  });

  it('refuses illegal moves, bad input and strangers, and says when there is no engine', async () => {
    expect((await post({ fen: SCHOLAR, uci: 'g8g5' })).status).toBe(400);
    expect((await post({ fen: 'nonsense', uci: 'e2e4' })).status).toBe(400);
    expect((await post({ fen: SCHOLAR, uci: 'castle' })).status).toBe(400);
    expect((await post({ fen: SCHOLAR, uci: 'g7g6' }, '')).status).toBe(401);
    engineUp = false;
    expect((await post({ fen: SCHOLAR, uci: 'g7g6' })).status).toBe(503);
  });
});

describe('the coach has one voice', () => {
  it('gives /explain the voice and the two scenarios of Game Review, in every language', async () => {
    const { explainMovePrompt } = await import('../src/coach/facts.js');
    const { VOICE } = await import('../src/coach/voice.js');
    const { explainCoaching } = await import('../src/coach/coaching.js');
    for (const lang of LANGUAGES) {
      const { facts } = await explainCoaching({ fen: SCHOLAR, played_san: 'Nf6', best_san: 'g6', classification: 'blunder', userId: 1, ownMove: true }, lang, 'beginner');
      const prompt = JSON.stringify(explainMovePrompt({ fen: SCHOLAR, player: 'Black', played_san: 'Nf6', best_san: 'g6', classification: 'blunder', cp_loss: 900 } as never, lang, 'beginner', facts as never));
      expect(prompt).toContain(JSON.stringify(VOICE[lang]).slice(1, 60));
      expect(prompt).toContain('FACTS.if_played');
      expect(prompt).toContain('FACTS.if_better');
      expect(prompt).not.toContain('FACTS.moment');
      expect(prompt).not.toContain('what_happened');
    }
  });
});
