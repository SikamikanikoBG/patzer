import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Chess } from 'chess.js';
import { LANGUAGES } from '../src/types.js';

// The coach as a coach: why a move is good or bad, the better idea, the
// player's history, next steps — and never contradicting the engine.
//
// Regression for discussion #37: Game Review called 3...Nf6?? (allowing
// 4.Qxf7#) a blunder while the coach, even on a 27B model, opened with
// "Great development bringing that knight out". The prompt anchored the
// model on "material is equal", its only example praised development, and
// nothing said *why* the move lost. These tests pin the facts the model now
// gets and the guard that stops a praising answer from ever reaching the
// player.

const dir = mkdtempSync(join(tmpdir(), 'patzer-coach-'));
process.env.DB_PATH = join(dir, 'coach.db');

const at = (moves: string[]) => { const c = new Chess(); for (const m of moves) c.move(m); return c.fen(); };
const HISTORY = ['e4', 'e5', 'Qh5', 'Nc6', 'Bc4'];
const SCHOLAR = at(HISTORY);
const AFTER_NF6 = at([...HISTORY, 'Nf6']);
const PRAISE_37 = 'Great development bringing that knight out. But the queen on h5 is now hunting your king. That blunder leaves you in a losing position.';
const GOOD_ANSWER = 'That was a blunder: it lets the queen take on f7 with checkmate. The pawn to g6 stops that and hits the queen. Before every move, check the checks your opponent has.';

type Coaching = typeof import('../src/coach/coaching.js');
type Memory = typeof import('../src/coach/memory.js');
type Router = { request: (path: string, init?: RequestInit) => Response | Promise<Response> };

let coaching: Coaching;
let memory: Memory;
let coach: Router;
let cookie: string;
let otherCookie: string;

// ── A scripted engine: the lines Stockfish gives for the positions used here.
const ENGINE: Record<string, { cp: number | null; mate: number | null; pv: string[] }[]> = {
  [SCHOLAR]: [
    { cp: 20, mate: null, pv: ['g7g6', 'h5f3', 'g8f6', 'g1e2', 'f8g7', 'e1g1', 'e8g8', 'b1c3', 'd7d6'] },
    { cp: 5, mate: null, pv: ['d8e7'] },
    { cp: -5, mate: null, pv: ['d8f6'] },
  ],
  [AFTER_NF6]: [{ cp: null, mate: 1, pv: ['h5f7'] }],
  [at([...HISTORY, 'Qe7'])]: [{ cp: 35, mate: null, pv: ['h5f3', 'g8f6', 'g1e2'] }],
  [at([])]: [{ cp: 25, mate: null, pv: ['e2e4', 'e7e5'] }],
};
let engineCalls: string[] = [];

// ── A fake OpenAI-compatible LLM (vLLM routes) with scripted answers.
let llm: Server;
let replies: string[] = [];
// When set, the LLM accepts the request and never answers; called once the client hangs up.
let onHangup: (() => void) | null = null;
let releaseHeld = () => {};
let prompts: { system: string; user: string; messages: { role: string; content: string }[] }[] = [];

function sse(text: string): string {
  const chunks = text.split(/(?<= )/).map((t) => `data: ${JSON.stringify({ choices: [{ delta: { content: t } }] })}\n\n`).join('');
  return chunks + 'data: {"usage":{"prompt_tokens":80,"completion_tokens":10}}\n\ndata: [DONE]\n\n';
}

beforeAll(async () => {
  llm = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      if (req.method === 'GET' && req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ data: [{ id: 'coach-model' }] }));
      }
      if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
        res.writeHead(404).end();
        return;
      }
      const body = JSON.parse(raw) as { messages: { role: string; content: string }[] };
      prompts.push({ system: body.messages[0]!.content, user: body.messages.at(-1)!.content, messages: body.messages });
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (onHangup) {
        res.on('close', onHangup);
        releaseHeld = () => { res.destroy(); };
        res.flushHeaders();
        return;
      }
      res.end(sse(replies.shift() ?? GOOD_ANSWER));
    });
  });
  await new Promise<void>((r) => llm.listen(0, '127.0.0.1', () => r()));

  const dbm = await import('../src/db.js');
  const url = `http://127.0.0.1:${(llm.address() as AddressInfo).port}`;
  dbm.setSetting('llm_provider', 'vllm');
  dbm.setSetting('vllm_url', url);
  dbm.setSetting('vllm_model', 'coach-model');

  coaching = await import('../src/coach/coaching.js');
  memory = await import('../src/coach/memory.js');
  coaching.setCoachEngine(async (fen) => {
    engineCalls.push(fen);
    return ENGINE[fen] ?? null;
  });
  coach = (await import('../src/routes/coach.js')).default;

  const { createSession, SESSION_COOKIE_NAME } = await import('../src/auth/sessions.js');
  dbm.db.prepare(`INSERT INTO users (id, username, password_hash, role) VALUES (1, 'kasparov', 'x', 'user'), (2, 'newbie', 'x', 'user')`).run();
  dbm.db.prepare(`INSERT INTO profiles (user_id, display_name, language, audience) VALUES (1, 'K', 'en', 'beginner'), (2, 'N', 'en', 'beginner')`).run();
  cookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(createSession(1))}`;
  otherCookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(createSession(2))}`;

  // Player 1 has played Black into the same trap in four games, and plays
  // the endgame far worse than the opening.
  const { SCORING_VERSION } = await import('../src/chess/classifier.js');
  const blunder = {
    ply: 6, san: 'Nf6', uci: 'g8f6', fen_before: SCHOLAR, fen_after: AFTER_NF6,
    eval_before_cp: 20, eval_after_cp: 10000, mate_before: null, mate_after: 1,
    best_move_uci: 'g7g6', best_move_san: 'g6', best_pv: ['g6'], centipawn_loss: 9000, classification: 'blunder',
  };
  const split = {
    opening: { from_ply: 1, to_ply: 20, accuracy_white: 90, accuracy_black: 85, acpl_white: 10, acpl_black: 20 },
    middlegame: { from_ply: 21, to_ply: 60, accuracy_white: 80, accuracy_black: 75, acpl_white: 30, acpl_black: 40 },
    endgame: { from_ply: 61, to_ply: 90, accuracy_white: 80, accuracy_black: 55, acpl_white: 30, acpl_black: 90 },
  };
  for (let i = 1; i <= 4; i++) {
    dbm.db.prepare(`INSERT INTO games (id, user_id, source, pgn, user_color, end_time) VALUES (?, 1, 'played', '', 'black', ?)`)
      .run(i, `2026-09-2${i}T10:00:00Z`);
    dbm.db.prepare(`INSERT INTO analyses (game_id, depth, moves_json, phase_split_json, scoring_version) VALUES (?, 16, ?, ?, ?)`)
      .run(i, JSON.stringify([blunder]), JSON.stringify(split), SCORING_VERSION);
  }
  dbm.db.prepare(`INSERT INTO opening_misses (user_id, line_name, user_color, moves, position, expected_san, expected_uci, misses)
    VALUES (1, 'Scholar', 'black', 'e4 e5 Qh5 Nc6 Bc4', ?, 'g6', 'g7g6', 2)`).run(SCHOLAR.split(' ').slice(0, 4).join(' '));
});

afterAll(async () => {
  await new Promise((r) => llm.close(r));
  try { (await import('../src/db.js')).db.close(); } catch { /* ignore */ }
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  replies = [];
  prompts = [];
  engineCalls = [];
  memory.forgetPlayerMemory();
});

const blunderInput = { fen: SCHOLAR, played_san: 'Nf6', best_san: 'g6', classification: 'blunder' as const, userId: 1, ownMove: true };

const followupContext = {
  fen: SCHOLAR, player: 'Black', played_san: 'Nf6', best_san: 'g6',
  classification: 'blunder', cp_loss: 9980, pv_san: ['g6', 'Qf3', 'Nf6', 'Ne2', 'Bg7', 'O-O', 'O-O', 'Nbc3', 'd6'],
};
const followup = (messages: { role: string; text: string }[], session = cookie, context: unknown = followupContext) => coach.request('/followup', {
  method: 'POST',
  headers: { Cookie: session, 'Content-Type': 'application/json' },
  body: JSON.stringify({ context, messages }),
});
const question = (text: string) => ({ role: 'user', text });
const responseMessage = (text: string) => ({ role: 'coach', text });
const followupFacts = () => JSON.parse(prompts[0]!.system.split('\nFACTS:\n')[1]!) as {
  principal_variation: string[];
  named_moves: unknown[];
};

describe('POST /api/coach/followup', () => {
  it('continues the opening advice conversation with facts for the same board', async () => {
    const fen = at([]);
    const openingAdvice = 'Develop your minor pieces.';
    const firstReply = 'Get your knights and bishops off their starting squares.';
    const userQuestion = 'Why does that help?';
    replies = ['Active pieces cover more squares.'];
    const response = await followup([
      question('What do you mean by development?'), responseMessage(firstReply), question(userQuestion),
    ], cookie, { kind: 'advice', fen, opening_advice: openingAdvice });
    expect(await response.text()).toContain('Active pieces cover more squares.');
    expect(engineCalls).toEqual([fen]);
    const { system, messages } = prompts[0]!;
    expect(system).toContain("don't reveal a specific move");
    expect(messages[1]?.content).toContain('"where_to_look"');
    expect(messages.slice(2)).toEqual([
      { role: 'assistant', content: openingAdvice },
      { role: 'user', content: 'What do you mean by development?' },
      { role: 'assistant', content: firstReply },
      { role: 'user', content: userQuestion },
    ]);
  });

  it('explains the revealed hint line using the exact suggestion, reply, and board effects', async () => {
    const context = { kind: 'hint', fen: at([]), pv_san: ['d4', 'Nf6', 'c4'], opening_advice: 'Look at your undeveloped pieces.' };
    replies = ['The pawn claims d4 and opens the diagonal for your bishop. The knight comes out and puts pressure on d5 and e4.'];
    const response = await followup([{ role: 'user', text: 'Why did Hint suggest d4 and Nf6?' }], cookie, context);
    expect(await response.text()).toContain('The pawn claims d4');
    expect(engineCalls).toEqual([]);
    expect(prompts[0]!.messages.slice(-2)).toEqual([
      { role: 'assistant', content: context.opening_advice },
      { role: 'user', content: 'Why did Hint suggest d4 and Nf6?' },
    ]);
    const facts = JSON.parse(prompts[0]!.system.split('\nFACTS:\n')[1]!);
    expect(facts).toMatchObject({
      suggestion: {
        san: 'd4',
        occupies_center: true,
        central_squares_attacked_by_moved_piece: ['e5'],
        opened_bishop_diagonals: [{ bishop: 'c1', new_squares: expect.arrayContaining(['d2', 'e3', 'f4']) }],
      },
      likely_reply: { san: 'Nf6', central_squares_attacked_by_moved_piece: ['d5', 'e4'], motifs: { develops: true } },
      engine_pv: [{ san: 'd4' }, { san: 'Nf6' }, { san: 'c4' }],
    });
  });

  it('rejects an illegal hint continuation before sending it to the coach', async () => {
    const response = await followup([{ role: 'user', text: 'Why this move?' }], cookie, {
      kind: 'hint', fen: at([]), pv_san: ['d4', 'Nf3'],
    });
    expect(response.status).toBe(400);
    expect(prompts).toEqual([]);
  });

  it('checks more alternatives on request and exports an opt-in OTLP trace of the conversation', async () => {
    const { db } = await import('../src/db.js');
    const fen = at([]);
    const conversation_id = '1234567890abcdef1234567890abcdef';
    const headers = { Cookie: cookie, 'Content-Type': 'application/json' };
    const hintContext = { kind: 'hint', fen, pv_san: ['d4', 'Nf6'], opening_advice: 'Develop your pieces.' };
    const sendFollowup = (session: string) => coach.request('/followup', {
      method: 'POST', headers: { ...headers, Cookie: session },
      body: JSON.stringify({ conversation_id, context: hintContext, messages: [question('Explore more')] }),
    });
    const download = (session: string) => coach.request('/traces', { headers: { Cookie: session } });
    const originalLines = ENGINE[fen]!;
    ENGINE[fen] = [...originalLines, { cp: 21, mate: null, pv: ['d2d4', 'g8f6'] }];
    db.prepare('UPDATE profiles SET coach_trace_enabled = 1 WHERE user_id = 1').run();
    try {
      replies = ['Develop your pieces.', '<think>private model reasoning</think> The king pawn is another way to claim the center.', 'Try the queen pawn.'];
      const opening = await coach.request('/hint', { method: 'POST', headers, body: JSON.stringify({ fen, conversation_id }) });
      expect(await opening.text()).toContain('event: done');
      expect(await (await sendFollowup(cookie)).text()).toContain('another way to claim the center');
      db.prepare('UPDATE profiles SET coach_trace_enabled = 0 WHERE user_id = 1').run();
      expect(await (await sendFollowup(cookie)).text()).toContain('Try the queen pawn.');
      expect(engineCalls).toEqual([fen, fen, fen]);
      const facts = JSON.parse(prompts[1]!.system.split('\nFACTS:\n')[1]!);
      expect(facts.suggestion.san).toBe('d4');
      expect(facts.fresh_search.candidates).toHaveLength(2);
      expect(facts.fresh_search.candidates[0].continuation[0]).toMatch(/e4/);

      const exportResponse = await download(cookie);
      expect(exportResponse.headers.get('cache-control')).toBe('no-store');
      const json = await exportResponse.text();
      expect(json).not.toContain('private model reasoning');
      const spans = JSON.parse(json).resourceSpans[0].scopeSpans[0].spans;
      const roots = spans.filter((span: { parentSpanId?: string }) => !span.parentSpanId);
      expect(roots).toHaveLength(2);
      expect(roots[0].traceId).toMatch(/^[a-f0-9]{32}$/);
      expect(roots[0].traceId).not.toBe(roots[1].traceId);
      expect(roots[1].attributes).toContainEqual({ key: 'gen_ai.conversation.id', value: { stringValue: conversation_id } });
      const children = spans.filter((span: { parentSpanId?: string }) => span.parentSpanId === roots[1].spanId);
      expect(children.map(({ name }: { name: string }) => name)).toEqual(['execute_tool stockfish', 'chat coach-model']);
      expect(children.every((child: { traceId: string }) => child.traceId === roots[1].traceId)).toBe(true);
      expect(json).toContain('Explore more');
      expect(json).toContain('Develop your pieces.');
      expect(json).toContain('another way to claim the center');
      expect(JSON.stringify(await (await download(otherCookie)).json())).not.toContain(conversation_id);
    } finally {
      db.prepare('UPDATE profiles SET coach_trace_enabled = 0 WHERE user_id = 1').run();
      db.prepare('DELETE FROM coach_traces WHERE user_id = 1').run();
      ENGINE[fen] = originalLines;
    }
  });

  it('rejects unsupported model API routes', async () => {
    const { port } = llm.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${port}/v1/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'Test' }] }),
    });
    expect(response.status).toBe(404);
  });

  it('rejects an oversized question before calling the coach', async () => {
    const response = await followup([question('x'.repeat(601))]);
    expect(response.status).toBe(400);
    expect(engineCalls).toEqual([]);
    expect(prompts).toEqual([]);
  });

  it('validates the context, conversation roles and six-question limit', async () => {
    const full = Array.from({ length: 6 }, () => [question('Why?'), responseMessage('The engine prefers g6.')]).flat();
    const cases = [
      await followup([question('Why?')], cookie, { fen: SCHOLAR }),
      await followup([question('   ')]),
      await followup([question('Why?'), responseMessage('x'.repeat(601)), question('And then?')]),
      await followup([question('Why?'), question('And then?')]),
      await followup([...full, question('One more?')]),
    ];
    expect(cases.map((r) => r.status)).toEqual([400, 400, 400, 400, 400]);
    expect(engineCalls).toEqual([]);
    const sixth = await followup(full.slice(0, -1));
    expect(sixth.status).toBe(200);
    expect(await sixth.text()).toContain('event: done');
  });

  it('sends the latest question and prior turns with eight plies of engine facts', async () => {
    replies = ['The queen retreats to f3 and Black brings out the knight.'];
    const response = await followup([
      question('Why put the pawn on g6?'), responseMessage('It attacks the queen.'), question('What happens next?'),
    ]);
    expect(response.headers.get('Content-Type')).toContain('text/event-stream');
    expect(await response.text()).toContain('data: The queen retreats to f3');
    expect(prompts[0]!.messages.slice(1)).toEqual([
      { role: 'user', content: 'Why put the pawn on g6?' },
      { role: 'assistant', content: 'It attacks the queen.' },
      { role: 'user', content: 'What happens next?' },
    ]);
    expect(prompts[0]!.system).toContain('Use only FACTS');
    expect(followupFacts().principal_variation).toMatchObject([
      expect.stringMatching(/^Black.*pawn.*g6/), expect.stringMatching(/^White.*queen.*f3/),
      expect.stringMatching(/^Black.*knight.*f6/), expect.stringMatching(/^White.*knight.*e2/),
      expect.stringMatching(/^Black.*bishop.*g7/), expect.stringMatching(/^White.*castl/),
      expect.stringMatching(/^Black.*castl/), expect.stringMatching(/^White.*knight.*c3/),
    ]);
  });

  it('grounds a legal alternative in the mover’s eval change and Stockfish’s best reply', async () => {
    replies = ['After Qe7, the queen retreats to f3. The engine prefers g6.'];
    const response = await followup([question("What if I'd played Qe7?")]);
    expect(await response.text()).toContain('After Qe7, the queen retreats to f3');
    expect(engineCalls).toContain(at([...HISTORY, 'Qe7']));
    expect(followupFacts().named_moves).toEqual([expect.objectContaining({
      san: 'Qe7', legal: true, centipawn_change_vs_best: -55,
      best_reply: expect.stringMatching(/^White.*queen.*f3/),
      continuation: [expect.stringMatching(/^Black.*knight.*f6/), expect.stringMatching(/^White.*knight.*e2/)],
    })]);
  });

  it('records a follow-up in the usage summary used by Admin → System', async () => {
    const { usageSummary } = await import('../src/coach/usage.js');
    const calls = () => usageSummary().by_purpose.find(({ purpose }) => purpose === 'coach_followup')?.calls ?? 0;
    const before = calls();
    const response = await followup([question('What happens next?')]);
    expect(await response.text()).toContain('event: done');
    expect(calls()).toBe(before + 1);
  });

  it('supplies Stockfish’s continuation when Play sends no principal variation', async () => {
    const response = await followup([question('What happens next?')], cookie, { ...followupContext, pv_san: [] });
    expect(await response.text()).toContain('event: done');
    expect(followupFacts().principal_variation.slice(0, 2)).toEqual([
      expect.stringMatching(/^Black.*pawn.*g6/), expect.stringMatching(/^White.*queen.*f3/),
    ]);
  });

  it('uses the engine reply even when the request supplies a longer legal variation', async () => {
    const response = await followup([question('What happens next?')], cookie, {
      ...followupContext, fen: at([]), player: 'White', played_san: 'd4', best_san: 'e4', pv_san: ['e4', 'f6', 'd4'],
    });
    expect(await response.text()).toContain('event: done');
    expect(followupFacts().principal_variation[1]).toMatch(/pawn.*e5/);
  });

  it('answers a question about a square without flagging it as an illegal pawn move', async () => {
    const answer = 'The queen threatens to take on f7 with checkmate.';
    replies = [answer];
    const response = await followup([question('Why is the queen on h5 dangerous?')]);
    expect(await response.text()).toContain(answer);
    expect(followupFacts().named_moves).toEqual([]);
  });

  it('rebuilds the line from the prior alternative when the next question refers to its reply', async () => {
    const response = await followup([
      question('Is Qe7 playable?'), responseMessage('White has a reply.'), question('What is that reply?'),
    ]);
    expect(await response.text()).toContain('event: done');
    expect(followupFacts().named_moves).toEqual([expect.objectContaining({
      san: 'Qe7', best_reply: expect.stringMatching(/White.*queen.*f3/),
    })]);
  });

  it('states when a named move is illegal without asking the model to guess', async () => {
    const response = await followup([question("What if I'd played Qd2?")]);
    expect(await response.text()).toContain("Qd2 — That move isn't legal here.");
    expect(prompts).toEqual([]);
  });

  it('retries a reply that praises the blunder and falls back to the engine facts', async () => {
    replies = [PRAISE_37, PRAISE_37];
    const response = await followup([question('Why was the move a blunder?')]);
    const answer = await response.text();
    expect(answer).not.toContain('Great development');
    expect(answer).toContain('checkmate at once');
    expect(answer).toContain('Engine line');
    expect(prompts).toHaveLength(2);
    expect(prompts[1]!.user).toContain('previous answer contradicted FACTS.verdict');
  });

  it('rejects praise for the original move even after discussing an alternative', async () => {
    const praise = 'White can take a pawn. Your Nf6 was a great move.';
    replies = [praise, praise];
    const response = await followup([question('What if Qe7?')]);
    const answer = await response.text();
    expect(answer).not.toContain('Nf6 was a great move');
    expect(answer).toMatch(/Qe7.*White.*queen.*f3/s);
    expect(prompts).toHaveLength(2);
  });

  it('allows a favorable verdict that explicitly applies to the named alternative', async () => {
    const praise = 'Qe7 is a good move. White can retreat the queen to f3.';
    replies = [praise];
    const response = await followup([question('What if Qe7?')]);
    expect(await response.text()).toContain(praise);
    expect(prompts).toHaveLength(1);
  });

  it.each([
    ['move', followupContext],
    ['hint', { kind: 'hint', fen: at([]), pv_san: ['d4', 'Nf6'] }],
    ['advice', { kind: 'advice', fen: at([]), opening_advice: 'Develop your pieces.' }],
  ])('stops the model call when the player closes the tab during a %s follow-up', async (_kind, context) => {
    const hungUp = new Promise<void>((resolve) => { onHangup = resolve; });
    try {
      const response = await followup([question('What happens next?')], cookie, context);
      await vi.waitFor(() => expect(prompts).toHaveLength(1));
      await response.body!.cancel();
      const outcome = await Promise.race([
        hungUp.then(() => 'stopped'),
        new Promise((resolve) => setTimeout(resolve, 1500, 'still running')),
      ]);
      expect(outcome).toBe('stopped');
      expect(prompts).toHaveLength(1);
    } finally {
      onHangup = null;
      releaseHeld();
    }
  });

  it('caps the game history sent with an advice follow-up at 1000 moves', async () => {
    const context = (moves: number) => ({
      kind: 'advice', fen: at([]), history: Array(moves).fill('Nf3'), opening_advice: 'Develop your pieces.',
    });
    const longest = await followup([question('Why?')], cookie, context(1000));
    expect(longest.status).toBe(200);
    await longest.text();
    expect((await followup([question('Why?')], cookie, context(1001))).status).toBe(400);
  });

  it('rate-limits a user after 30 requests and opens a fresh window after ten minutes', async () => {
    const messages = [question('What if Qd2?')];
    for (let i = 0; i < 30; i++) {
      const response = await followup(messages, otherCookie);
      expect(response.status).toBe(200);
      await response.text();
    }
    const limited = await followup(messages, otherCookie);
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('Retry-After'))).toBeGreaterThan(0);
    const differentUser = await followup(messages);
    expect(differentUser.status).toBe(200);
    await differentUser.text();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 600_001);
    try {
      const resumed = await followup(messages, otherCookie);
      expect(resumed.status).toBe(200);
      await resumed.text();
    } finally {
      clock.mockRestore();
    }
  });
});

describe('explainCoaching — the facts behind a blunder', () => {
  it('says why: the move allows Qxf7#, which is the opponent\'s best answer', async () => {
    const c = await coaching.explainCoaching(blunderInput, 'en', 'beginner');
    expect(c.facts.tone).toBe('correct');
    expect((c.facts.why as string[]).join(' ')).toMatch(/checkmate at once: the queen takes the pawn on f7/);
    expect(c.facts.opponent_reply).toMatch(/queen takes the pawn on f7/);
  });

  it('shows the better move and the alternatives, each with what it achieves', async () => {
    const c = await coaching.explainCoaching(blunderInput, 'en', 'beginner');
    expect(c.facts.better_move).toBe('the pawn to g6: it stops the checkmate threat; it attacks a loose piece (queen on h5)');
    expect(c.facts.other_good_moves).toEqual([
      'the queen from d8 to e7: it stops the checkmate threat',
      'the queen from d8 to f6: it stops the checkmate threat',
    ]);
    expect(c.facts.takeaway).toMatch(/every check the opponent could give/);
  });

  it('connects the move to the player\'s history and the opening trainer', async () => {
    const c = await coaching.explainCoaching(blunderInput, 'en', 'beginner');
    const history = (c.facts.player_history as string[]).join(' ');
    expect(history).toContain('(4 of your last 4): allowing a quick checkmate');
    expect(history).toContain('opening trainer (missed 2×); the right move there is the pawn to g6');
    expect(c.mistakeKind).toBe('allowed_mate');
  });

  it('suggests the matching lesson and puzzles', async () => {
    const c = await coaching.explainCoaching(blunderInput, 'en', 'beginner');
    expect(c.actions).toEqual([{ kind: 'learn', lesson: 'mate-in-one' }, { kind: 'train' }]);
  });

  it('fills in the evaluation Play never sends', async () => {
    const c = await coaching.explainCoaching(blunderInput, 'en', 'beginner');
    expect(c.eval_before_cp).toBe(-20);
    expect(c.eval_after_cp).toBe(10000);
  });

  it('keeps the opponent\'s moves and other players out of "your history"', async () => {
    const theirs = await coaching.explainCoaching({ ...blunderInput, ownMove: false }, 'en', 'beginner');
    expect(theirs.facts.player_history).toEqual([]);
    const newbie = await coaching.explainCoaching({ ...blunderInput, userId: 2 }, 'en', 'beginner');
    expect(newbie.facts.player_history).toEqual([]);
  });

  it('still coaches from chess.js alone when there is no engine', async () => {
    const prev = coaching.setCoachEngine(async () => null);
    try {
      const c = await coaching.explainCoaching(blunderInput, 'en', 'beginner');
      expect((c.facts.why as string[])[0]).toMatch(/checkmate at once/);
      expect(c.facts.better_move).toMatch(/^the pawn to g6/);
      expect(c.facts.opponent_reply).toBeNull();
      expect(c.facts.other_good_moves).toEqual([]);
    } finally {
      coaching.setCoachEngine(prev);
    }
  });

  it('praises a good move for what it does, with no takeaway or next steps', async () => {
    const c = await coaching.explainCoaching({ ...blunderInput, played_san: 'g6', classification: 'best' }, 'en', 'beginner');
    expect(c.facts.tone).toBe('praise');
    expect((c.facts.why as string[])[0]).toBe('the pawn to g6: it stops the checkmate threat; it attacks a loose piece (queen on h5).');
    expect(c.facts.better_move).toBeNull();
    expect(c.facts.takeaway).toBeNull();
    expect(c.actions).toEqual([]);
  });

  it('speaks the player\'s language', async () => {
    const expected = { bg: /дава мат веднага/, es: /dar mate de inmediato/, de: /sofort mattsetzen/, ru: /сразу ставит мат/, uk: /одразу ставить мат/, ar: /كش مات فورًا/, fr: /mater tout de suite/ } as const;
    for (const [lang, re] of Object.entries(expected)) {
      const c = await coaching.explainCoaching(blunderInput, lang as 'bg', 'beginner');
      expect((c.facts.why as string[])[0], lang).toMatch(re);
    }
  });
});

// A real coached position that produced three wrong statements at once: the
// player's own castling reported as the opponent's reply, an even trade
// reported as winning material, and an invented undefended knight because
// there was no concrete "why" to give. French advance, 7.Be2 after 6...a6.
const FRENCH = 'r1b1kbnr/1p3ppp/pqn1p3/1BppP3/P2P4/5N2/1PP2PPP/RNBQK2R w KQkq - 0 7';
const AFTER_BE2 = 'r1b1kbnr/1p3ppp/pqn1p3/2ppP3/P2P4/5N2/1PP1BPPP/RNBQK2R b KQkq - 1 7';

describe('explainCoaching — a move that ends the game in a draw (#215)', () => {
  const BEFORE_STALEMATE = 'R7/8/8/3KP3/8/7Q/8/6k1 w - - 0 1';

  it('says it is stalemate instead of leaving the model to invent a continuation', async () => {
    const c = await coaching.explainCoaching({
      fen: BEFORE_STALEMATE, played_san: 'Ra2', best_san: 'Ra1+', best_pv: ['Ra1+', 'Kf2', 'Ra2+', 'Kg1', 'Qg2#'],
      classification: 'miss', userId: 2, ownMove: true,
    }, 'en', 'beginner');
    const played = c.facts.if_played as { moves: string[]; result: string };
    expect(played.moves).toHaveLength(1);
    expect(played.result).toMatch(/draw by stalemate/);
    expect((c.facts.why as string[]).join(' ')).toMatch(/draw by stalemate/);
    expect(c.facts.opponent_reply).toBeNull();
    expect((c.facts.if_better as { result: string }).result).toBe('you give checkmate');
    expect(coaching.fallbackText(c.facts, 'en').match(/stalemate/g)).toHaveLength(1);
  });

  it('ignores a continuation the caller sends for a finished game', async () => {
    const c = await coaching.explainCoaching({
      fen: BEFORE_STALEMATE, played_san: 'Ra2', best_san: 'Ra1+', reply_pv: ['Kf2'],
      classification: 'miss', userId: 2, ownMove: true,
    }, 'en', 'beginner');
    expect((c.facts.if_played as { result: string }).result).toMatch(/stalemate/);
  });
});

describe('explainCoaching — a quiet inaccuracy with nothing hanging', () => {
  // Stockfish 17 at depth 16 on these two positions.
  const scripted = async (fen: string) => (fen === FRENCH
    ? [
      { cp: -17, mate: null, pv: ['b5c6', 'b7c6'] },
      { cp: -25, mate: null, pv: ['d4c5', 'f8c5'] },
      { cp: -36, mate: null, pv: ['b5d3', 'c5d4'] },
    ]
    : [{ cp: 95, mate: null, pv: ['c5d4', 'e1g1', 'g8e7'] }]);
  const input = { fen: FRENCH, played_san: 'Be2', best_san: 'Bxc6+', classification: 'inaccuracy' as const, userId: 2, ownMove: true };

  it('says how the line ends instead of "simply weaker than the best move"', async () => {
    const prev = coaching.setCoachEngine(scripted);
    try {
      const c = await coaching.explainCoaching(input, 'en', 'beginner');
      expect(c.facts.why).toEqual(['What happens next: the opponent wins a pawn; your position is then: slightly worse.']);
      expect(coaching.fallbackText(c.facts, 'en').match(/What happens next/g)).toHaveLength(1);
    } finally {
      coaching.setCoachEngine(prev);
    }
  });

  it('says there is nothing concrete rather than leaving "why" empty when there is no line to play out', async () => {
    const prev = coaching.setCoachEngine(async (fen: string) => (fen === FRENCH ? scripted(fen) : null));
    try {
      const c = await coaching.explainCoaching(input, 'en', 'beginner');
      expect(c.facts.why).toEqual(['This move gives nothing away and allows no checkmate — it is simply weaker than the best move.']);
    } finally {
      coaching.setCoachEngine(prev);
    }
  });

  it('calls a recaptured capture a trade, not a material win', async () => {
    const prev = coaching.setCoachEngine(scripted);
    try {
      const c = await coaching.explainCoaching(input, 'en', 'beginner');
      // Bxc6+ bxc6 is bishop for knight, and dxc5 Qxc5 is pawn for pawn.
      expect(c.facts.better_move).toBe('the bishop takes the knight on c6 (check): it is a trade — the opponent takes back (knight on c6); it gives check');
      expect(c.facts.other_good_moves).toEqual([
        'the pawn takes the pawn on c5: it is a trade — the opponent takes back (pawn on c5); it attacks a loose piece (queen on b6)',
        'the bishop from b5 to d3: it rescues a threatened piece (bishop on b5)',
      ]);
      expect(JSON.stringify(c.facts)).not.toContain('wins material');
    } finally {
      coaching.setCoachEngine(prev);
    }
  });

  it('does not hand the player\'s own castling to the opponent', async () => {
    const prev = coaching.setCoachEngine(scripted);
    try {
      const c = await coaching.explainCoaching(input, 'en', 'beginner');
      expect(c.facts.opponent_reply).toBe(
        "The opponent's best answer and what follows: the opponent — the pawn takes the pawn on d4, you — short castles, the opponent — the knight from g8 to e7.",
      );
    } finally {
      coaching.setCoachEngine(prev);
    }
  });

  it('still wins material when the capture is free', async () => {
    const { moveMotifs } = await import('../src/coach/tactics.js');
    // A bishop that just takes an undefended knight on c6 keeps the pawn count.
    const free = 'r1b1kbnr/5ppp/p1n1p3/1Bp1P3/P2P4/5N2/1PP2PPP/RNBQK2R w KQkq - 0 7';
    expect(coaching.moveReasons(moveMotifs(free, 'Bxc6+')!, 'en', 'beginner')).toContain('it wins material (knight on c6)');
    expect(moveMotifs(FRENCH, 'Bxc6+')!.captureNet).toBe(0);
    expect(moveMotifs(free, 'Bxc6+')!.captureNet).toBe(3);
  });

  it('is the position the player saw', () => {
    const c = new Chess(FRENCH);
    c.move('Be2');
    expect(c.fen()).toBe(AFTER_BE2);
  });
});

describe('contradiction — the guard', () => {
  it('catches the exact answer from #37', () => {
    expect(coaching.contradiction(PRAISE_37, 'blunder', 'en')).toBe('praise_for_mistake');
  });

  it('lets an honest answer through, even one that calls the better move strong', () => {
    expect(coaching.contradiction(GOOD_ANSWER, 'blunder', 'en')).toBeNull();
    expect(coaching.contradiction('That was a mistake. The knight move was the strong, solid choice.', 'mistake', 'en')).toBeNull();
  });

  it('catches praise for a mistake in every language', () => {
    const praise = {
      en: 'Nice move, the knight comes out.', bg: 'Страхотно развитие на коня.', es: 'Excelente desarrollo del caballo.',
      de: 'Großartig, der Springer kommt raus.', ru: 'Отличное развитие коня.',
      fr: 'Bien joué, le cavalier sort.',
      uk: 'Чудовий розвиток коня.',
      ar: 'نقلة ممتازة.',
    } as const;
    for (const [lang, text] of Object.entries(praise)) {
      expect(coaching.contradiction(text, 'blunder', lang as 'en'), lang).toBe('praise_for_mistake');
    }
  });

  it('catches a good move called a blunder in every language', () => {
    const blame = {
      en: 'That is a blunder.', bg: 'Това е грешка.', es: 'Es un error.', de: 'Das ist ein Fehler.', ru: 'Это ошибка.',
      fr: "C'est une gaffe.",
      uk: 'Це помилка.',
      ar: 'هذا خطأ فادح.',
    } as const;
    for (const [lang, text] of Object.entries(blame)) {
      expect(coaching.contradiction(text, 'best', lang as 'en'), lang).toBe('blame_for_good_move');
    }
  });

  it('catches French praise and blame in several wordings, but not comparatives', () => {
    for (const text of ['Excellent développement du cavalier.', 'Joli coup !', 'Un bon coup qui développe une pièce.']) {
      expect(coaching.contradiction(text, 'blunder', 'fr'), text).toBe('praise_for_mistake');
    }
    // "un meilleur coup" / "un coup plus fort" describe the move that was
    // missed, not the one that was played.
    expect(coaching.contradiction("C'est une gaffe : il y avait un meilleur coup.", 'blunder', 'fr')).toBeNull();
    expect(coaching.contradiction('Un coup bien plus fort était possible.', 'miss', 'fr')).toBeNull();
    for (const text of ["C'est une erreur.", 'Une petite imprécision ici.']) {
      expect(coaching.contradiction(text, 'best', 'fr'), text).toBe('blame_for_good_move');
    }
  });

  it('French facts say vous, never tu', async () => {
    // Case-sensitive: the audience block has a "TON :" (tone) label.
    const tu = /(?<!\p{L})([Tt]u|[Tt]oi|te|[Tt]on|[Tt]a|[Tt]es|[Tt]utoie\p{L}*)(?!\p{L})/u;
    const P = coaching.phrases('fr');
    const said = [
      ...Object.values(P.takeaway), ...Object.values(P.kind), P.pattern(2, 5, 'x'), P.weakPhase('a', 1, 'b', 2),
      P.greatFinds(3), P.trainer(2, 'x'), P.hint.mateAvailable, P.hint.mateThreat, P.hint.inCheck, P.hint.notCastled,
      P.hint.ourHanging('x'), P.hint.theirHanging('x'), P.hint.undeveloped('x'), P.hint.topIdea('x'),
    ];
    for (const text of said) expect(text).not.toMatch(tu);
    expect(P.hint.inCheck).toBe('Votre roi est en échec.');
    const c = await coaching.explainCoaching(blunderInput, 'fr', 'kid');
    expect(JSON.stringify(c.facts)).not.toMatch(tu);
    expect(JSON.stringify(c.facts)).not.toMatch(/cheval|reine/);
  });

  it('never flags the verdict itself, in any language, for any class', async () => {
    // The Bulgarian mistake verdict says "имаше осезаемо по-добър ход" (there
    // was a better move) — "добър ход" is "good move", so every Bulgarian
    // answer quoting the verdict used to be rejected as praise.
    const { verdictPhrase } = await import('../src/coach/locales.js');
    const classes = ['brilliant', 'great', 'best', 'excellent', 'good', 'book', 'forced', 'inaccuracy', 'mistake', 'blunder', 'miss'] as const;
    for (const lang of LANGUAGES) {
      for (const cls of classes) {
        const v = verdictPhrase(cls, lang);
        expect(coaching.contradiction(`${v.charAt(0).toUpperCase()}${v.slice(1)}.`, cls, lang), `${lang} ${cls}`).toBeNull();
      }
    }
  });

  it('has a facts-only answer that states the verdict first', async () => {
    const c = await coaching.explainCoaching(blunderInput, 'en', 'beginner');
    const t = coaching.fallbackText(c.facts, 'en');
    expect(t.startsWith('A blunder')).toBe(true);
    expect(t).toContain('checkmate at once');
    expect(t).toContain('Better: the pawn to g6');
    expect(coaching.contradiction(t, 'blunder', 'en')).toBeNull();
  });
});

describe('memory', () => {
  it('counts games per mistake kind and finds the weak phase', () => {
    const m = memory.playerMemory(1);
    expect(m.gamesReviewed).toBe(4);
    expect(m.mistakeGames.allowed_mate).toBe(4);
    expect(m.phaseAccuracy).toEqual({ opening: 85, middlegame: 75, endgame: 55 });
    expect(memory.weakestPhase(m)).toEqual({ weak: 'endgame', weakAcc: 55, best: 'opening', bestAcc: 85 });
  });

  it('stays fast on a full history (30 games, 20 mistakes each)', async () => {
    // mateInOne used to play out every legal move; memory runs it for every
    // mistake in 30 games, which took 17.8 s on a real account.
    const dbm = await import('../src/db.js');
    const { SCORING_VERSION } = await import('../src/chess/classifier.js');
    dbm.db.prepare(`INSERT INTO users (id, username, password_hash, role) VALUES (3, 'busy', 'x', 'user')`).run();
    const moves = Array.from({ length: 20 }, () => ({
      ply: 6, san: 'Nf6', uci: 'g8f6', fen_before: SCHOLAR, fen_after: AFTER_NF6, eval_before_cp: 20, eval_after_cp: 10000,
      mate_before: null, mate_after: 1, best_move_uci: 'g7g6', best_move_san: 'g6', best_pv: [], centipawn_loss: 900, classification: 'mistake',
    }));
    for (let i = 0; i < 30; i++) {
      const id = 100 + i;
      dbm.db.prepare(`INSERT INTO games (id, user_id, source, pgn, user_color) VALUES (?, 3, 'played', '', 'black')`).run(id);
      dbm.db.prepare(`INSERT INTO analyses (game_id, depth, moves_json, scoring_version) VALUES (?, 16, ?, ?)`).run(id, JSON.stringify(moves), SCORING_VERSION);
    }
    const t = Date.now();
    const m = memory.playerMemory(3);
    expect(m.mistakeGames.allowed_mate).toBe(30);
    expect(Date.now() - t).toBeLessThan(6000);
  });

  it('knows nothing about a player without games', () => {
    expect(memory.playerMemory(2).gamesReviewed).toBe(0);
    expect(memory.weakestPhase(memory.playerMemory(2))).toBeNull();
  });
});

// ── End to end through /api/coach ───────────────────────────────────────────

async function post(path: string, body: unknown) {
  const res = await coach.request(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify(body),
  });
  const raw = await res.text();
  let text = '';
  let actions: unknown = null;
  for (const block of raw.split('\n\n')) {
    let event = 'message';
    const data: string[] = [];
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
    }
    if (!data.length) continue;
    if (event === 'message') text += data.join('\n');
    if (event === 'actions') actions = JSON.parse(data.join('\n'));
  }
  return { status: res.status, text, actions };
}

const explainBody = {
  fen: SCHOLAR, player: 'Black', played_san: 'Nf6', best_san: 'g6', classification: 'blunder',
  cp_loss: 9000, history: HISTORY, user_perspective: true,
};

describe('POST /explain (regression #37)', () => {
  it('gives the opponent\'s answer as a short line, naming whose move each ply is', async () => {
    const prev = coaching.setCoachEngine(async (fen) => (fen === AFTER_NF6 ? [{ cp: 300, mate: null, pv: ['c4f7', 'e8e7', 'f7b3', 'a7a6'] }] : ENGINE[fen] ?? null));
    try {
      const c = await coaching.explainCoaching(blunderInput, 'en', 'beginner');
      // The middle ply is the player's own king move. Unlabelled, the line read
      // as three moves by the opponent, and the coach duly told the player the
      // opponent had made them.
      expect(c.facts.opponent_reply).toBe(
        "The opponent's best answer and what follows: the opponent — the bishop takes the pawn on f7 (check), you — the king from e8 to e7, the opponent — the bishop from f7 to b3.",
      );
    } finally {
      coaching.setCoachEngine(prev);
    }
  });

  it('names the sides by colour when the move is not the player\'s own', async () => {
    const prev = coaching.setCoachEngine(async (fen) => (fen === AFTER_NF6 ? [{ cp: 300, mate: null, pv: ['c4f7', 'e8e7'] }] : ENGINE[fen] ?? null));
    try {
      const c = await coaching.explainCoaching({ ...blunderInput, ownMove: false }, 'en', 'beginner');
      expect(c.facts.opponent_reply).toBe(
        'The opponent\'s best answer and what follows: White — the bishop takes the pawn on f7 (check), Black — the king from e8 to e7.',
      );
    } finally {
      coaching.setCoachEngine(prev);
    }
  });

  it('never sends a praising answer: it retries with a correction', async () => {
    replies = [PRAISE_37, GOOD_ANSWER];
    const r = await post('/explain', explainBody);
    expect(r.text).toBe(GOOD_ANSWER);
    expect(r.text).not.toMatch(/great development/i);
    expect(prompts).toHaveLength(2);
    expect(prompts[1]!.user).toContain('IMPORTANT: your previous answer contradicted FACTS.verdict');
  });

  it('falls back to the facts when the model keeps praising', async () => {
    replies = [PRAISE_37, PRAISE_37];
    const r = await post('/explain', explainBody);
    expect(r.text.startsWith('A blunder')).toBe(true);
    expect(r.text).toContain('checkmate at once');
    expect(r.text).not.toMatch(/great development/i);
  });

  it('gives the model the reasons first and no example to copy', async () => {
    replies = [GOOD_ANSWER];
    const r = await post('/explain', explainBody);
    expect(r.text).toBe(GOOD_ANSWER);
    expect(r.actions).toEqual([{ kind: 'learn', lesson: 'mate-in-one' }, { kind: 'train' }]);
    const { system, user } = prompts[0]!;
    expect(system).not.toMatch(/Solid development|EXAMPLE/);
    expect(system).toContain('Praise ONLY when FACTS.tone is "praise"');
    expect(user.indexOf('"tone": "correct"')).toBeLessThan(user.indexOf('"material_balance"'));
    expect(user).toContain('checkmate at once');
    expect(user).toContain('No praise at all.');
    // Play sends no evaluation; the coach's engine run fills it in — in
    // words only: numbers teach a beginner nothing and the model quotes them.
    expect(user).toMatch(/"evaluation_state": "[^"]+"/);
    expect(user).not.toMatch(/win_pct|cp_loss/);
    expect(system).toContain('Never quote numbers');
  });

  it('lets a correct answer through on the first try', async () => {
    replies = [GOOD_ANSWER];
    await post('/explain', explainBody);
    expect(prompts).toHaveLength(1);
  });
});

describe('POST /hint', () => {
  it('points at what matters without naming the move', async () => {
    replies = ['Your king has a problem on f7. What can you do about the checkmate threat?'];
    const r = await post('/hint', { fen: SCHOLAR, history: HISTORY });
    expect(r.text).toContain('checkmate threat');
    const { user } = prompts[0]!;
    expect(user).toContain('The opponent threatens checkmate on the next move.');
    expect(user).toContain('What the engine\'s best move does: it stops the checkmate threat');
    expect(user).toContain('allowing a quick checkmate');
    expect(user).not.toContain('pawn to g6');
    expect(user).toContain('Do NOT name the best move');
  });
});

describe('POST /plain — the coach in plain words, no model', () => {
  async function plain(body: unknown) {
    const res = await coach.request('/plain', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify(body),
    });
    return { status: res.status, json: await res.json() as { text: string; actions: unknown[] } };
  }

  it('explains the player\'s blunder: the mate it allows, the better move, the habit — and no numbers', async () => {
    const r = await plain({ fen: SCHOLAR, played_san: 'Nf6', best_san: 'g6', classification: 'blunder', own_move: true, language: 'en' });
    expect(r.status).toBe(200);
    expect(r.json.text).toMatch(/checkmate at once/);
    expect(r.json.text).toMatch(/Better: the pawn to g6/);
    expect(r.json.text).toMatch(/Before every move/);
    expect(r.json.text).not.toMatch(/\d+(\.\d+)?\s*(pawns|%)/);
    // The verdict is already in the teacher's header.
    expect(r.json.text).not.toMatch(/^A blunder/);
  });

  it('gives no rule of thumb for the opponent\'s move', async () => {
    const r = await plain({ fen: SCHOLAR, played_san: 'Nf6', best_san: 'g6', classification: 'blunder', own_move: false, language: 'en' });
    expect(r.json.text).not.toMatch(/Before every move/);
    expect(r.json.actions).toEqual([]);
  });
});
