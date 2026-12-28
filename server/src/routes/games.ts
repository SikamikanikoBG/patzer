import { Hono } from 'hono';
import { z } from 'zod';
import { db } from '../db.js';
import { requireAuth } from '../auth/middleware.js';
import { getPlayer } from '../chess/chesscom.js';
import { importChessComGames } from '../chess/chesscomImport.js';
import { scheduleChessComRecheck } from '../chess/chesscomRecheck.js';
import { fetchRecentGames as fetchLichessGames, toImportRow } from '../chess/lichess.js';
import { SCORING_VERSION } from '../chess/classifier.js';
import { Chess } from 'chess.js';
import { factsFor } from '../chess/gameFacts.js';
import { clearLiveBotGame, loadLiveBotGame, resumableSummary, type LiveHints } from '../chess/liveBotGames.js';
import { getModel } from '../scout/store.js';
import { analysisJobFor, progressOf } from '../analysisJobs.js';
import { importPgnGames } from '../chess/pgnImport.js';
import { GAME_SOURCES } from '../dbMigrations.js';

const TIME_CLASSES = ['bullet', 'blitz', 'rapid', 'daily'] as const;
const REVIEW_PERIODS = ['7', '30', '90', '365'] as const;

const router = new Hono();
router.use('*', requireAuth);

router.get('/', (c) => {
  const user = c.get('user');
  const limit = Math.min(Number(c.req.query('limit') ?? 50), 500);
  const bookmarked = c.req.query('bookmarked') === '1';
  const q = (c.req.query('q') ?? '').trim().toLowerCase();
  // An analysis cached at an older scoring_version reads as "not analyzed" in
  // the list — accuracy values from the old scoring would mislead the user.
  const filters: string[] = ['g.user_id = ?'];
  const params: unknown[] = [user.id];
  if (bookmarked) filters.push('g.bookmarked = 1');
  // These columns are normalized to the authenticated player's perspective
  // by the importers. Do not infer result or colour from raw PGN headers.
  const source = c.req.query('source');
  if (source && (GAME_SOURCES as readonly string[]).includes(source)) {
    filters.push('g.source = ?');
    params.push(source);
  }
  const result = c.req.query('result');
  if (result === 'win' || result === 'loss' || result === 'draw') {
    filters.push('g.result = ?');
    params.push(result);
  }
  const color = c.req.query('color');
  if (color === 'white' || color === 'black') {
    filters.push('g.user_color = ?');
    params.push(color);
  }
  const timeClass = c.req.query('time_class');
  if (timeClass && (TIME_CLASSES as readonly string[]).includes(timeClass)) {
    filters.push('g.time_class = ?');
    params.push(timeClass);
  }
  const days = c.req.query('days');
  if (days && (REVIEW_PERIODS as readonly string[]).includes(days)) {
    filters.push('g.end_time >= ?');
    params.push(new Date(Date.now() - Number(days) * 86_400_000).toISOString());
  }
  if (q) {
    filters.push('(LOWER(g.white) LIKE ? OR LOWER(g.black) LIKE ? OR LOWER(g.opening_name) LIKE ? OR LOWER(g.notes) LIKE ?)');
    const like = `%${q}%`;
    params.push(like, like, like, like);
  }
  const rows = db.prepare(`
    SELECT g.id, g.source, g.external_id, g.white, g.black, g.result, g.time_control, g.time_class,
           g.eco, g.opening_name, g.end_time, g.user_color, g.rated,
           g.user_rating_after, g.opponent_rating_after,
           g.bookmarked, g.notes, g.start_fen IS NOT NULL AS from_position,
           CASE WHEN a.game_id IS NOT NULL AND a.scoring_version >= ? THEN 1 ELSE 0 END as analyzed,
           CASE WHEN a.scoring_version >= ? THEN a.accuracy_white ELSE NULL END as accuracy_white,
           CASE WHEN a.scoring_version >= ? THEN a.accuracy_black ELSE NULL END as accuracy_black,
           CASE WHEN a.scoring_version >= ? THEN a.performance_white ELSE NULL END as performance_white,
           CASE WHEN a.scoring_version >= ? THEN a.performance_black ELSE NULL END as performance_black
    FROM games g LEFT JOIN analyses a ON a.game_id = g.id
    WHERE ${filters.join(' AND ')}
    ORDER BY g.end_time DESC NULLS LAST, g.id DESC
    LIMIT ?
  `).all(SCORING_VERSION, SCORING_VERSION, SCORING_VERSION, SCORING_VERSION, SCORING_VERSION, ...params, limit) as { id: number }[];
  const { total } = db.prepare(`SELECT COUNT(*) AS total FROM games g WHERE ${filters.join(' AND ')}`).get(...params) as { total: number };
  const facts = factsFor(rows.map((row) => row.id));
  // A game whose analysis is running (the Chess.com sync, the end-of-game
  // analysis, an Analyze click) is listed as such, so the list can say so and
  // keep refreshing until the result is in. Every row here is the user's own.
  const games = rows.map((row) => {
    const job = analysisJobFor(row.id);
    return { ...row, ...facts.get(row.id), analyzing: job ? 1 : 0, analysis_percent: job ? job.percent : null };
  });
  return c.json({ games, total });
});

// Games you can walk back into: the bot game you left mid-move, and any PvP
// game with a friend that hasn't finished. Registered BEFORE `/:id` — Hono
// matches in order, and `/:id` would otherwise swallow `/live`.
//
// An untimed game is one people play over days or weeks, so it stays listed
// much longer than one with a clock.
//
// This is the entry point that didn't exist before v7.14.0: leaving a game and
// coming back had no route through the UI at all. You had to still have the
// original URL.
interface UnfinishedPvpRow {
  id: number; white: string; black: string; user_color: 'white' | 'black';
  time_control: string; pgn: string; last_move_at: string | null; created_at: string;
}

router.get('/live', (c) => {
  const user = c.get('user');

  const pvpRows = db.prepare(`
    SELECT id, white, black, user_color, time_control, pgn, last_move_at, created_at
    FROM games
    WHERE user_id = ? AND source = 'pvp' AND end_time IS NULL
      AND COALESCE(last_move_at, created_at) > datetime('now', CASE WHEN time_control = 'untimed' THEN '-90 days' ELSE '-14 days' END)
    ORDER BY COALESCE(last_move_at, created_at) DESC
    LIMIT 20
  `).all(user.id) as UnfinishedPvpRow[];

  const pvp = [];
  for (const row of pvpRows) {
    const probe = new Chess();
    try {
      if (row.pgn && row.pgn.trim()) probe.loadPgn(row.pgn, { strict: false });
      // A finished position with no end_time means the game ended in a way we
      // failed to record. Don't invite the user back into a game they cannot play.
      if (probe.isGameOver()) continue;
    } catch {
      continue;
    }
    pvp.push({
      game_id: row.id,
      opponent: row.user_color === 'white' ? row.black : row.white,
      user_color: row.user_color,
      time_control: row.time_control,
      ply: probe.history().length,
      fen: probe.fen(),
      your_turn: probe.turn() === row.user_color[0],
      updated_at: row.last_move_at ?? row.created_at,
    });
  }

  const liveRow = loadLiveBotGame(user.id);
  const bot = resumableSummary(liveRow);
  if (bot && liveRow?.opponent_model_id) {
    const scouted = getModel(user.id, liveRow.opponent_model_id);
    bot.opponent = scouted ? { id: scouted.id, username: scouted.username } : null;
  }
  return c.json({ bot, pvp });
});

/** "Start a new one instead" — throw away the stored bot game. */
router.delete('/live/bot', (c) => {
  const user = c.get('user');
  clearLiveBotGame(user.id);
  return c.json({ ok: true });
});

const notesSchema = z.object({ notes: z.string().max(4000) });
router.patch('/:id/notes', async (c) => {
  const user = c.get('user');
  const id = Number(c.req.param('id'));
  const body = await c.req.json().catch(() => ({}));
  const parsed = notesSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400);
  const r = db.prepare('UPDATE games SET notes = ? WHERE id = ? AND user_id = ?').run(parsed.data.notes, id, user.id);
  if (r.changes === 0) return c.json({ error: 'not_found' }, 404);
  return c.json({ ok: true });
});

const bookmarkSchema = z.object({ bookmarked: z.boolean() });
router.patch('/:id/bookmark', async (c) => {
  const user = c.get('user');
  const id = Number(c.req.param('id'));
  const body = await c.req.json().catch(() => ({}));
  const parsed = bookmarkSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400);
  const r = db.prepare('UPDATE games SET bookmarked = ? WHERE id = ? AND user_id = ?').run(parsed.data.bookmarked ? 1 : 0, id, user.id);
  if (r.changes === 0) return c.json({ error: 'not_found' }, 404);
  return c.json({ ok: true, bookmarked: parsed.data.bookmarked });
});

router.get('/:id', (c) => {
  const user = c.get('user');
  const id = Number(c.req.param('id'));
  const row = db.prepare('SELECT * FROM games WHERE id = ? AND user_id = ?').get(id, user.id) as
    | ({ live_hints_json: string } & Record<string, unknown>)
    | undefined;
  if (!row) return c.json({ error: 'not_found' }, 404);
  const { live_hints_json, ...game } = row;
  const analysis = db.prepare('SELECT * FROM analyses WHERE game_id = ?').get(id) as
    | { scoring_version: number }
    | undefined;
  // If the analysis was made at an older scoring_version, hide it — UI will
  // show the Analyze CTA (and we set a flag so the frontend can auto-fire it).
  const stale = !!(analysis && analysis.scoring_version < SCORING_VERSION);
  // A run already going for this game, however it was started: the page shows
  // its progress and keeps Analyze locked instead of offering a second run.
  const job = analysisJobFor(id);
  return c.json({
    game,
    live_hints: JSON.parse(live_hints_json) as LiveHints,
    analysis: stale ? null : analysis,
    analysis_stale: stale,
    analysis_progress: job ? progressOf(job) : null,
  });
});

router.delete('/:id', (c) => {
  const user = c.get('user');
  const id = Number(c.req.param('id'));
  const r = db.prepare('DELETE FROM games WHERE id = ? AND user_id = ?').run(id, user.id);
  if (r.changes === 0) return c.json({ error: 'not_found' }, 404);
  return c.json({ ok: true });
});

const importSchema = z.object({
  username: z.string().trim().regex(/^[A-Za-z0-9_-]{2,40}$/).optional(),
  limit: z.union([z.literal(20), z.literal(100), z.literal(500)]).default(20),
  all: z.boolean().optional().default(false),
});

router.post('/import/chesscom', async (c) => {
  const user = c.get('user');
  const body = await c.req.json().catch(() => ({}));
  const parsed = importSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400);
  const username = parsed.data.username ?? user.profile.chesscom_username;
  if (!username) return c.json({ error: 'no_chesscom_username' }, 400);

  const player = await getPlayer(username);
  if (!player) return c.json({ error: 'player_not_found' }, 404);

  const limit = parsed.data.all ? 'all' : parsed.data.limit;
  const result = await importChessComGames(user.id, username, limit);
  // Nothing new yet: a game that has just ended may not be in the archive for
  // another minute, so look again shortly in the background.
  if (result.imported === 0 && !parsed.data.all) scheduleChessComRecheck(user.id, username, parsed.data.limit);
  return c.json(result);
});

const lichessImportSchema = z.object({
  username: z.string().trim().regex(/^[A-Za-z0-9_-]{2,30}$/).optional(),
  limit: z.number().int().min(1).max(200).default(20),
  // Only games that ended after this moment (ms since epoch).
  since: z.number().int().positive().optional(),
});

// Requests to Lichess go out one at a time for the whole server, so one
// account may only have one import waiting — a user clicking "Import" over and
// over must not hold up everyone else's.
const lichessImportsRunning = new Set<number>();

router.post('/import/lichess', async (c) => {
  const user = c.get('user');
  const body = await c.req.json().catch(() => ({}));
  const parsed = lichessImportSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400);
  const username = parsed.data.username ?? user.profile.lichess_username;
  if (!username) return c.json({ error: 'no_lichess_username' }, 400);
  if (lichessImportsRunning.has(user.id)) return c.json({ error: 'import_in_progress' }, 429);

  let games;
  lichessImportsRunning.add(user.id);
  try {
    games = await fetchLichessGames(username, { max: parsed.data.limit, since: parsed.data.since });
  } catch (e) {
    const code = (e as Error).message;
    if (code === 'not_found') return c.json({ error: 'player_not_found' }, 404);
    if (code === 'rate_limited') return c.json({ error: 'lichess_rate_limited' }, 429);
    if (code === 'invalid_username') return c.json({ error: 'invalid_input' }, 400);
    return c.json({ error: 'lichess_unavailable' }, 502);
  } finally {
    lichessImportsRunning.delete(user.id);
  }

  // Same rules as the chess.com importer: never rated in Patzer's pool, and
  // the (user, source, external_id) key makes a re-import a no-op.
  const stmt = db.prepare(`
    INSERT INTO games (user_id, source, external_id, pgn, white, black, result, time_control, time_class, end_time, user_color, rated)
    VALUES (?, 'lichess', ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
    ON CONFLICT(user_id, source, external_id) DO NOTHING
  `);
  let imported = 0;
  let skipped = 0;
  for (const g of games) {
    const row = toImportRow(g, username);
    if (!row) { skipped++; continue; }
    const r = stmt.run(user.id, row.external_id, row.pgn, row.white, row.black, row.result,
      row.time_control, row.time_class, row.end_time, row.user_color);
    if (r.changes > 0) imported++;
  }

  return c.json({ imported, total: games.length, skipped });
});

const MAX_PGN_REQUEST_BYTES = 10_000_000;

async function readLimitedText(request: Request, maxBytes: number): Promise<{ text: string } | { tooLarge: true }> {
  const contentLength = Number(request.headers.get('content-length'));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) return { tooLarge: true };

  const reader = request.body?.getReader();
  if (!reader) return { text: '' };
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        try { await reader.cancel(); } catch { /* ignore a cancelled upload */ }
        return { tooLarge: true };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { text: new TextDecoder().decode(bytes) };
}

// PGN is sent as plain text so the body-size limit applies to the actual file
// bytes rather than a JSON-escaped copy of the text.
router.post('/import/pgn', async (c) => {
  const user = c.get('user');
  const body = await readLimitedText(c.req.raw, MAX_PGN_REQUEST_BYTES);
  if ('tooLarge' in body) return c.json({ error: 'too_large' }, 413);
  if (!body.text.trim()) return c.json({ error: 'invalid_input' }, 400);

  let result;
  try {
    result = importPgnGames(user.id, body.text);
  } catch (error) {
    if ((error as Error).message === 'too_many_games') return c.json({ error: 'too_many_games' }, 413);
    throw error;
  }
  if (result.ids.length === 0) return c.json({ error: 'no_valid_games' }, 400);
  return c.json(result);
});

export default router;
