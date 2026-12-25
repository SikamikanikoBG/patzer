// Scout — study a specific opponent before you play them.
//
// Type any public Chess.com or Lichess username: the server pulls their recent
// games, builds a model of how they play (scout/model.ts), and in the
// background prepares lines against it with Stockfish (scout/prep.ts). The
// page shows their repertoire and style, lets you walk their opening tree,
// drill the prepared lines, and play a clone of them on /play.

import { Hono } from 'hono';
import { z } from 'zod';
import { Chess } from 'chess.js';
import { requireAuth } from '../auth/middleware.js';
import { isValidLichessUsername } from '../chess/lichess.js';
import { fenToEpd, lookupOpeningByEpd } from '../chess/openings.js';
import { fetchScoutGames, MAX_SCOUT_GAMES } from '../scout/fetch.js';
import { bookMoves, buildModel, repertoire, traits } from '../scout/model.js';
import { enqueuePrep, isPrepQueued, prepProgress } from '../scout/jobs.js';
import {
  countModels, deleteModel, findModelId, getModel, listModels, setPrepStatus, upsertModel, MAX_MODELS_PER_USER,
} from '../scout/store.js';
import type { Color } from '../types.js';

const router = new Hono();
router.use('*', requireAuth);

/** Fewer games than this and there is no player to model. */
export const MIN_SCOUT_GAMES = 5;
const USERNAME_RE = /^[A-Za-z0-9_-]{2,40}$/;

// One fetch per profile at a time: a second click while Chess.com is being
// walked month by month would only double the requests.
const fetching = new Set<number>();

router.get('/', (c) => {
  const me = c.get('user');
  return c.json({ opponents: listModels(me.id), max: MAX_MODELS_PER_USER });
});

const createSchema = z.object({
  site: z.enum(['chesscom', 'lichess']),
  username: z.string().trim().regex(USERNAME_RE),
  games: z.number().int().min(MIN_SCOUT_GAMES).max(MAX_SCOUT_GAMES).optional(),
});

router.post('/', async (c) => {
  const me = c.get('user');
  const parsed = createSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'invalid_username' }, 400);
  const { site, username } = parsed.data;
  if (site === 'lichess' && !isValidLichessUsername(username)) return c.json({ error: 'invalid_username' }, 400);
  if (!findModelId(me.id, site, username) && countModels(me.id) >= MAX_MODELS_PER_USER) {
    return c.json({ error: 'list_full' }, 409);
  }
  if (fetching.has(me.id)) return c.json({ error: 'busy' }, 429);
  fetching.add(me.id);
  try {
    const { username: name, games } = await fetchScoutGames(site, username, parsed.data.games ?? 150);
    const model = buildModel(games);
    if (model.games < MIN_SCOUT_GAMES) return c.json({ error: 'too_few_games', games: model.games }, 422);
    const id = upsertModel(me.id, site, name, model);
    enqueuePrep(id);
    return c.json({ id, games: model.games });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg === 'not_found') return c.json({ error: 'user_not_found' }, 404);
    if (msg === 'rate_limited') return c.json({ error: 'upstream_busy' }, 503);
    if (msg === 'invalid_username') return c.json({ error: 'invalid_username' }, 400);
    console.warn('[scout] fetch failed:', msg);
    return c.json({ error: 'upstream_error' }, 502);
  } finally {
    fetching.delete(me.id);
  }
});

function idParam(raw: string): number | null {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

router.get('/:id', (c) => {
  const me = c.get('user');
  const id = idParam(c.req.param('id'));
  const row = id ? getModel(me.id, id) : null;
  if (!row) return c.json({ error: 'not_found' }, 404);
  // A pending prep nobody is working on (the server restarted): start it now.
  if (row.prep_status === 'pending' && !isPrepQueued(row.id)) enqueuePrep(row.id);
  const { model } = row;
  return c.json({
    opponent: {
      id: row.id, site: row.site, username: row.username, games: row.games, updated_at: row.updated_at,
      prep_status: row.prep_status, prep_error: row.prep_error, progress: prepProgress(row.id),
    },
    profile: model.profile,
    traits: traits(model),
    repertoire: repertoire(model),
    prep: row.prep,
  });
});

/** Run the preparation again (after a failure, or for a fresh look). */
router.post('/:id/prep', (c) => {
  const me = c.get('user');
  const id = idParam(c.req.param('id'));
  const row = id ? getModel(me.id, id) : null;
  if (!row) return c.json({ error: 'not_found' }, 404);
  if (!isPrepQueued(row.id)) {
    setPrepStatus(row.id, 'pending');
    enqueuePrep(row.id);
  }
  return c.json({ ok: true, progress: prepProgress(row.id) });
});

router.delete('/:id', (c) => {
  const me = c.get('user');
  const id = idParam(c.req.param('id'));
  if (!id || !deleteModel(me.id, id)) return c.json({ error: 'not_found' }, 404);
  return c.json({ ok: true });
});

const MAX_TREE_PLIES = 40;

/** One node of the scouted player's tree: the position after `moves` (SAN,
 *  comma-separated), and what was played there — by them when it's their
 *  turn, by their opponents otherwise. `color` is *your* colour: the tree of
 *  their games with the other one. */
router.get('/:id/position', (c) => {
  const me = c.get('user');
  const id = idParam(c.req.param('id'));
  const row = id ? getModel(me.id, id) : null;
  if (!row) return c.json({ error: 'not_found' }, 404);
  const color = c.req.query('color') === 'black' ? 'black' : 'white';
  const target: Color = color === 'white' ? 'black' : 'white';
  const raw = (c.req.query('moves') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (raw.length > MAX_TREE_PLIES) return c.json({ error: 'too_long' }, 400);
  const chess = new Chess();
  const sans: string[] = [];
  for (const m of raw) {
    try { sans.push(chess.move(m).san); } catch { return c.json({ error: 'illegal_move', at: sans.length }, 400); }
  }
  const fen = chess.fen();
  const moves = bookMoves(row.model, target, fen);
  let opening: { eco: string; name: string } | null = null;
  const replay = new Chess();
  for (const s of sans) { replay.move(s); opening = lookupOpeningByEpd(fenToEpd(replay.fen())) ?? opening; }
  return c.json({
    fen,
    moves: sans,
    their_turn: chess.turn() === target[0],
    games: moves.reduce((s, m) => s + m.games, 0),
    replies: moves.slice(0, 10).map((m) => ({ ...m, score: Math.round(m.score * 100) / 100, share: Math.round(m.share * 100) / 100 })),
    opening,
  });
});

export default router;
