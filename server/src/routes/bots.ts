// Bot records — how you have fared against each named bot (Play → Bots).
// The crowns are computed from the saved games on every read (botRecords.ts
// has the rules); nothing is stored but the games themselves.

import { Hono } from 'hono';
import { db } from '../db.js';
import { requireAuth } from '../auth/middleware.js';
import { summariseRecords, type BotGameRow } from '../chess/botRecords.js';

const router = new Hono();
router.use('*', requireAuth);

router.get('/records', (c) => {
  const user = c.get('user');
  const rows = db.prepare(`
    SELECT bot_id, result, start_fen, live_hints_json
      FROM games
     WHERE user_id = ? AND bot_id IS NOT NULL
  `).all(user.id) as BotGameRow[];
  return c.json({ records: summariseRecords(rows) });
});

export default router;
