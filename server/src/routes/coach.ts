import { Hono } from 'hono';
import { z } from 'zod';
import { streamSSE } from 'hono/streaming';
import { Chess, validateFen } from 'chess.js';
import { requireAuth } from '../auth/middleware.js';
import { llmConfigured } from '../coach/llm.js';
import { coachAdviceFollowup, coachExplain, coachFollowup, coachHint, coachHintFollowup } from '../coach/explain.js';
import { explainCoaching, fallbackText } from '../coach/coaching.js';
import { tryMove } from '../coach/tryMove.js';
import { replayHintLine } from '../coach/followup.js';
import { coachTraceMessages, deleteCoachTraces, exportCoachTraces, traceCoachReply, withCoachTrace } from '../coach/traces.js';
import { LANGUAGES, type Audience, type Classification, type Language } from '../types.js';

const router = new Hono();
router.use('*', requireAuth);

router.get('/status', (c) => {
  return c.json({ configured: llmConfigured() });
});

router.get('/traces', (c) => {
  c.header('Cache-Control', 'no-store');
  c.header('Content-Disposition', 'attachment; filename="patzer-coach-traces.otlp.json"');
  return c.json(exportCoachTraces(c.get('user').id));
});

router.delete('/traces', (c) => {
  deleteCoachTraces(c.get('user').id);
  return c.json({ ok: true });
});

const conversationId = z.string().regex(/^[0-9a-f]{32}$/).optional();

const explainSchema = z.object({
  conversation_id: conversationId,
  fen: z.string(),
  player: z.enum(['White', 'Black']),
  played_san: z.string(),
  best_san: z.string().nullable(),
  classification: z.enum(['brilliant', 'great', 'best', 'excellent', 'good', 'book', 'forced', 'inaccuracy', 'mistake', 'blunder', 'miss']),
  cp_loss: z.number(),
  // Optional engine eval (cp, white-perspective) before/after — when provided,
  // the FACTS payload gains win-probability and a natural-language eval state.
  // Strong grounding for small models that otherwise hallucinate trained prose.
  eval_before_cp: z.number().nullable().optional(),
  eval_after_cp: z.number().nullable().optional(),
  pv_san: z.array(z.string()).optional(),
  history: z.array(z.string()).optional(),
  user_perspective: z.boolean().optional(),
  // What Game Review knows about the move's surroundings: whose game it is, the
  // engine's line after the move and the move before (a trade is not a gain).
  player_color: z.enum(['white', 'black']).nullable().optional(),
  reply_pv: z.array(z.string().max(12)).max(40).optional(),
  previous: z.object({ fen: z.string().max(128), san: z.string().max(12) }).nullable().optional(),
  language: z.enum(LANGUAGES).optional(),
  audience: z.enum(['kid', 'beginner', 'intermediate', 'advanced']).optional(),
});

router.post('/explain', async (c) => {
  const user = c.get('user');
  const body = await c.req.json().catch(() => null);
  const parsed = explainSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400);
  const lang: Language = parsed.data.language ?? user.profile.language;
  const aud: Audience = parsed.data.audience ?? user.profile.audience;
  const { language: _l, audience: _a, conversation_id, ...params } = parsed.data;

  return streamSSE(c, async (stream) => {
    try {
      // Generated in full and checked against the verdict before it is sent
      // (see coach/explain.ts), so it arrives in one piece, not token by token.
      const answer = await withCoachTrace(user, conversation_id, 'move_explanation', { 'patzer.chess.fen': params.fen.slice(0, 128) }, async () => {
        const answer = await coachExplain({ ...params, classification: params.classification as Classification }, user.id, lang, aud);
        traceCoachReply(answer.text);
        return answer;
      });
      if (answer.actions.length) await stream.writeSSE({ event: 'actions', data: JSON.stringify(answer.actions) });
      await stream.writeSSE({ data: answer.text });
    } catch (err) {
      await stream.writeSSE({ event: 'error', data: err instanceof Error ? err.message : String(err) });
    }
    await stream.writeSSE({ event: 'done', data: '' });
  });
});

const hintFollowupSchema = z.object({
  kind: z.literal('hint'),
  fen: z.string().max(128),
  pv_san: z.array(z.string().min(1).max(12)).min(1).max(8),
  opening_advice: z.string().max(2000).trim().min(1).optional(),
}).transform((context, ctx) => {
  const line = replayHintLine(context.fen, context.pv_san);
  if (line) return { ...context, line };
  ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Invalid hint position or line' });
  return z.NEVER;
});

const adviceFollowupSchema = z.object({
  kind: z.literal('advice'),
  fen: z.string().max(128).refine((fen) => validateFen(fen).ok).transform((fen) => new Chess(fen).fen()),
  history: z.array(z.string().min(1).max(12)).max(1000).default([]),
  opening_advice: z.string().max(2000).trim().min(1),
});

const followupSchema = z.object({
  conversation_id: conversationId,
  context: z.union([hintFollowupSchema, adviceFollowupSchema, explainSchema]),
  messages: z.array(z.object({
    role: z.enum(['user', 'coach']),
    text: z.string().max(600).trim().min(1),
  })).min(1).max(12).refine((messages) =>
    messages.length % 2 === 1 && messages.every(({ role }, i) => role === (i % 2 === 0 ? 'user' : 'coach')),
  ),
});

const FOLLOWUP_WINDOW_MS = 10 * 60 * 1000;
const FOLLOWUP_RATE_LIMIT = 30;
const followupWindows = new Map<number, { count: number; expires: number }>();
let nextFollowupSweep = 0;

function takeFollowupSlot(userId: number): number {
  const now = Date.now();
  if (now >= nextFollowupSweep) {
    for (const [id, window] of followupWindows) {
      if (window.expires <= now) followupWindows.delete(id);
    }
    nextFollowupSweep = now + FOLLOWUP_WINDOW_MS;
  }
  const window = followupWindows.get(userId);
  if (!window || window.expires <= now) {
    followupWindows.set(userId, { count: 1, expires: now + FOLLOWUP_WINDOW_MS });
    return 0;
  }
  if (window.count >= FOLLOWUP_RATE_LIMIT) return Math.ceil((window.expires - now) / 1000);
  window.count++;
  return 0;
}

router.post('/followup', async (c) => {
  const user = c.get('user');
  const parsed = followupSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400);
  const { context, messages, conversation_id } = parsed.data;

  const retryAfter = takeFollowupSlot(user.id);
  if (retryAfter) {
    c.header('Retry-After', String(retryAfter));
    return c.json({ error: 'rate_limited' }, 429);
  }

  const { language, audience } = user.profile;
  return streamSSE(c, async (stream) => {
    try {
      const controller = new AbortController();
      stream.onAbort(() => controller.abort());
      const answer = await withCoachTrace(user, conversation_id, 'kind' in context ? context.kind : 'move_followup', {
        'patzer.chess.fen': context.fen.slice(0, 128),
        'gen_ai.input.messages': conversation_id ? coachTraceMessages([{ role: 'user', content: messages.at(-1)!.text }]) : undefined,
      }, async () => {
        const answer = 'kind' in context
          ? context.kind === 'hint'
            ? await coachHintFollowup(context.line, messages, user.id, language, audience, controller.signal, context.opening_advice)
            : await coachAdviceFollowup(context, messages, user.id, language, audience, controller.signal)
          : await coachFollowup(context, messages, user.id, context.language ?? language, context.audience ?? audience, controller.signal);
        traceCoachReply(answer);
        return answer;
      });
      await stream.writeSSE({ data: answer });
    } catch (err) {
      await stream.writeSSE({ event: 'error', data: err instanceof Error ? err.message : String(err) });
    }
    await stream.writeSSE({ event: 'done', data: '' });
  });
});

// The coach's plain explanation of a move, without the model: what the move
// did or allowed, the best answer to it, the better move and what it does,
// and the rule of thumb — in words, at the player's level, never numbers.
// Game Review's teacher shows it at a key moment before (or without) the AI
// report; it works even when no LLM is configured.
const plainSchema = z.object({
  fen: z.string(),
  played_san: z.string(),
  best_san: z.string().nullable(),
  classification: explainSchema.shape.classification,
  own_move: z.boolean().optional(),
  player_color: z.enum(['white', 'black']).nullable().optional(),
  best_pv: z.array(z.string().max(12)).max(20).optional(),
  reply_pv: z.array(z.string().max(12)).max(20).optional(),
  previous: z.object({ fen: z.string().max(128), san: z.string().max(12) }).nullable().optional(),
  language: z.enum(LANGUAGES).optional(),
  audience: z.enum(['kid', 'beginner', 'intermediate', 'advanced']).optional(),
});

router.post('/plain', async (c) => {
  const user = c.get('user');
  const parsed = plainSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400);
  const lang: Language = parsed.data.language ?? user.profile.language;
  const aud: Audience = parsed.data.audience ?? user.profile.audience;
  try {
    const r = await explainCoaching({
      fen: parsed.data.fen,
      played_san: parsed.data.played_san,
      best_san: parsed.data.best_san,
      classification: parsed.data.classification as Classification,
      userId: user.id,
      ownMove: parsed.data.own_move ?? false,
      playerColor: parsed.data.player_color,
      best_pv: parsed.data.best_pv,
      reply_pv: parsed.data.reply_pv,
      previous: parsed.data.previous,
    }, lang, aud);
    const own = parsed.data.own_move ?? false;
    // The rule of thumb is for the player's own mistakes, not the opponent's.
    const facts = own ? r.facts : { ...r.facts, takeaway: null };
    return c.json({ text: fallbackText(facts, lang, { verdict: false }), actions: own ? r.actions : [], story: r.story });
  } catch {
    return c.json({ error: 'invalid_move' }, 400);
  }
});

// "Try it yourself": the player tries a move from any position and the coach,
// playing the other side, comments on it and answers. No model involved.
const trySchema = z.object({
  fen: z.string().max(128).refine((fen) => validateFen(fen).ok),
  uci: z.string().regex(/^[a-h][1-8][a-h][1-8][qrbn]?$/),
  previous: plainSchema.shape.previous,
  language: z.enum(LANGUAGES).optional(),
  audience: z.enum(['kid', 'beginner', 'intermediate', 'advanced']).optional(),
});

router.post('/try', async (c) => {
  const user = c.get('user');
  const parsed = trySchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400);
  const { language, audience, ...input } = parsed.data;
  try {
    const result = await tryMove({ ...input, userId: user.id }, language ?? user.profile.language, audience ?? user.profile.audience);
    return result ? c.json(result) : c.json({ error: 'invalid_move' }, 400);
  } catch {
    return c.json({ error: 'engine_unavailable' }, 503);
  }
});

const hintReqSchema = z.object({
  conversation_id: conversationId,
  fen: z.string(),
  history: z.array(z.string()).optional(),
  language: z.enum(LANGUAGES).optional(),
  audience: z.enum(['kid', 'beginner', 'intermediate', 'advanced']).optional(),
});

router.post('/hint', async (c) => {
  const user = c.get('user');
  const body = await c.req.json().catch(() => null);
  const parsed = hintReqSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400);
  const lang: Language = parsed.data.language ?? user.profile.language;
  const aud: Audience = parsed.data.audience ?? user.profile.audience;

  return streamSSE(c, async (stream) => {
    try {
      const controller = new AbortController();
      stream.onAbort(() => controller.abort());
      const { conversation_id, fen, history } = parsed.data;
      const { actions } = await withCoachTrace(user, conversation_id, 'advice', { 'patzer.chess.fen': fen.slice(0, 128) }, async () => {
        let text = '';
        const answer = await coachHint(fen, history ?? [], user.id, lang, aud, async (chunk) => {
          if (conversation_id && user.profile.coach_trace_enabled) text = (text + chunk).slice(0, 24_000);
          await stream.writeSSE({ data: chunk });
        }, { signal: controller.signal });
        traceCoachReply(text);
        return answer;
      });
      if (actions.length) await stream.writeSSE({ event: 'actions', data: JSON.stringify(actions) });
    } catch (err) {
      await stream.writeSSE({ event: 'error', data: err instanceof Error ? err.message : String(err) });
    }
    await stream.writeSSE({ event: 'done', data: '' });
  });
});

export default router;
