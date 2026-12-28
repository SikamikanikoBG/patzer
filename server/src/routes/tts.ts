// Reading aloud through a text-to-speech service — see tts.ts.

import { Hono } from 'hono';
import { z } from 'zod';
import { requireAuth } from '../auth/middleware.js';
import { LANGUAGES } from '../types.js';
import { TTS_SERVICES, TtsError, choiceFor, configuredServices, defaultChoice, isConfigured, languageChoices, languagesFor, speech, voicesFor } from '../tts.js';

const router = new Hono();
router.use('*', requireAuth);

/** What there is to pick from, and what this player hears now. */
router.get('/', async (c) => {
  const { tts_service: picked, language } = c.get('user').profile;
  return c.json({
    services: configuredServices(),
    default: defaultChoice(),
    by_language: languageChoices(),
    active: choiceFor(picked, language),
    languages: await languagesFor(picked),
  });
});

const voicesQuery = z.object({ service: z.enum(TTS_SERVICES), lang: z.enum(LANGUAGES) });
router.get('/voices', async (c) => {
  const parsed = voicesQuery.safeParse(c.req.query());
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400);
  if (!isConfigured(parsed.data.service)) return c.json({ error: 'not_configured' }, 404);
  try {
    const voices = await voicesFor(parsed.data.service, parsed.data.lang);
    return c.json({ voices: voices.map(({ id, name }) => ({ id, name })) });
  } catch {
    return c.json({ error: 'unavailable' }, 502);
  }
});

// A cloud service bills by the character, so one player cannot run away with it.
const PER_MINUTE = 60;
const recent = new Map<number, number[]>();
function allow(userId: number): boolean {
  const now = Date.now();
  const calls = (recent.get(userId) ?? []).filter((at) => now - at < 60_000);
  const ok = calls.length < PER_MINUTE;
  if (ok) calls.push(now);
  recent.set(userId, calls);
  return ok;
}

// The browser sends a sentence or two at a time.
const speakSchema = z.object({
  text: z.string().trim().min(1).max(600),
  lang: z.enum(LANGUAGES),
  voice: z.string().max(200).nullish(),
  rate: z.number().min(0.5).max(2).optional(),
  service: z.enum(TTS_SERVICES).optional(), // Settings → Preview, before saving
});
router.post('/speak', async (c) => {
  const parsed = speakSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400);
  const me = c.get('user');
  const service = parsed.data.service ?? choiceFor(me.profile.tts_service, parsed.data.lang);
  if (service === 'browser' || !isConfigured(service)) return c.json({ error: 'not_configured' }, 409);
  try {
    const { data, mime } = await speech(service, parsed.data, undefined, () => allow(me.id));
    return c.body(new Uint8Array(data), 200, { 'Content-Type': mime, 'Cache-Control': 'no-store' });
  } catch (e) {
    const reason = e instanceof TtsError ? e.message : 'failed';
    if (reason === 'too_many') return c.json({ error: reason }, 429);
    if (reason === 'no_voice') return c.json({ error: reason }, 422);
    // The service's own words are for the log and the admin's test, not the player.
    console.warn(`[tts] ${service}: ${reason}`);
    return c.json({ error: 'unavailable' }, 502);
  }
});

export default router;
