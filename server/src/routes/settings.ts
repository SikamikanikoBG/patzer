import { Hono } from 'hono';
import { z } from 'zod';
import { db } from '../db.js';
import { requireAuth } from '../auth/middleware.js';
import { HINT_LIMITS, LANGUAGES, type Profile } from '../types.js';
import { hintBudget, searchHint } from '../chess/hintSearch.js';
import { deleteCoachTraces } from '../coach/traces.js';
import { TTS_CHOICES } from '../tts.js';
import { StockfishEngine } from '../chess/stockfish.js';

const router = new Hono();
router.use('*', requireAuth);
const hintPreferences = z.object({
  hint_mode: z.enum(['depth', 'time']),
  hint_depth: z.number().int().min(HINT_LIMITS.minDepth).max(HINT_LIMITS.maxDepth),
  hint_duration_ms: z.number().int().min(HINT_LIMITS.minMs).max(HINT_LIMITS.maxMs),
});
const hintTestSchema = z.discriminatedUnion('hint_mode', [
  hintPreferences.pick({ hint_mode: true, hint_depth: true }).extend({ hint_mode: z.literal('depth') }),
  hintPreferences.pick({ hint_mode: true, hint_duration_ms: true }).extend({ hint_mode: z.literal('time') }),
]);
// Use the same position and a fresh engine so runs can be compared.
const HINT_TEST_FEN = 'r1bq1rk1/ppp2ppp/2np1n2/2b1p3/2B1P3/2NP1N2/PPP2PPP/R1BQ1RK1 w - - 4 7';
const activeHintTests = new Set<number>();

const LOOK_ID = /^[a-z0-9-]{1,32}$/;
// Settings → Gameplay. Only what the player changed is sent and kept; the
// defaults live in web/src/lib/gameplay.ts.
const gameplaySchema = z.object({
  auto_queen: z.boolean(),
  confirm_resign: z.boolean(),
  confirm_move: z.boolean(),
  legal_moves: z.boolean(),
  premoves: z.boolean(),
  focus_mode: z.boolean(),
  white_bottom: z.boolean(),
  low_time_warning: z.boolean(),
  eval_bar: z.boolean(),
  move_icons: z.boolean(),
  move_times: z.boolean(),
  puzzle_rating: z.boolean(),
  puzzle_timer: z.boolean(),
}).partial().strict();

const profileSchema = z.object({
  display_name: z.string().trim().min(1).max(60).optional(),
  avatar_emoji: z.string().min(1).max(8).optional(),
  language: z.enum(LANGUAGES).optional(),
  audience: z.enum(['kid', 'beginner', 'intermediate', 'advanced']).optional(),
  chesscom_username: z.string().trim().regex(/^[A-Za-z0-9_-]{2,40}$/).nullable().or(z.literal('')).optional(),
  lichess_username: z.string().trim().regex(/^[A-Za-z0-9_-]{2,30}$/).nullable().or(z.literal('')).optional(),
  coach_behavior: z.enum(['silent', 'on_demand', 'always_on_pedagogical']).optional(),
  coach_trace_enabled: z.boolean().optional(),
  tts_enabled: z.boolean().optional(),
  tts_voice: z.string().max(200).nullable().optional(),
  tts_service: z.enum(TTS_CHOICES).nullable().optional(),
  tts_rate: z.number().min(0.5).max(2).optional(),
  tts_pitch: z.number().min(0).max(2).optional(),
  // Boards, pieces and themes: any well-formed id. The web app owns the lists and falls back on an unknown one.
  board_theme: z.string().regex(LOOK_ID).optional(),
  piece_set: z.string().regex(LOOK_ID).optional(),
  site_theme: z.enum(['light', 'dark', 'auto']).optional(),
  ui_theme: z.string().regex(LOOK_ID).optional(),
  blunder_warning: z.boolean().optional(),
  sound_enabled: z.boolean().optional(),
  sound_set: z.enum(['classic', 'soft']).optional(),
  move_sound_set: z.enum(['classic', 'board']).optional(),
  kid_piece_emotions: z.boolean().optional(),
  show_github_star: z.boolean().optional(),
  bio: z.string().trim().max(50).optional(),
  gameplay: gameplaySchema.optional(),
}).merge(hintPreferences.partial());

router.get('/profile', (c) => {
  const user = c.get('user');
  return c.json({ profile: user.profile });
});

router.patch('/profile', async (c) => {
  const user = c.get('user');
  const body = await c.req.json().catch(() => null);
  const parsed = profileSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: 'invalid_input', details: parsed.error.flatten() }, 400);

  const { gameplay, ...updates } = parsed.data;
  const fields: string[] = [];
  const values: (string | number | null)[] = [];
  for (const [k, v] of Object.entries(updates)) {
    if (v === undefined) continue;
    fields.push(`${k} = ?`);
    values.push(typeof v === 'boolean' ? (v ? 1 : 0) : (v as string | number | null));
  }
  if (gameplay) {
    fields.push('gameplay_json = json_patch(gameplay_json, ?)');
    values.push(JSON.stringify(gameplay));
  }
  if (fields.length === 0) return c.json({ profile: user.profile });

  values.push(user.id);
  db.transaction(() => {
    db.prepare(`UPDATE profiles SET ${fields.join(', ')} WHERE user_id = ?`).run(...values);
    if (updates.coach_trace_enabled === false) deleteCoachTraces(user.id);
  })();
  const profile = db.prepare('SELECT * FROM profiles WHERE user_id = ?').get(user.id) as Profile;
  return c.json({ profile });
});

router.post('/hint-test', async (c) => {
  const parsed = hintTestSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400);
  const { id } = c.get('user');
  if (activeHintTests.has(id) || activeHintTests.size >= 2) return c.json({ error: 'busy' }, 429);

  activeHintTests.add(id);
  try {
    const budget = hintBudget(parsed.data);
    const result = await searchHint(new StockfishEngine(), HINT_TEST_FEN, budget);
    if (result.depth === 0) return c.json({ error: 'unavailable' }, 503);
    const line_plies = result.pv[0] === result.bestMoveUci ? result.pv.length : 0;
    return c.json({ depth: result.depth, elapsed_ms: result.elapsed_ms, line_plies });
  } catch {
    return c.json({ error: 'unavailable' }, 503);
  } finally {
    activeHintTests.delete(id);
  }
});

export default router;
