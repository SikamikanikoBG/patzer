// How much a request may send. Without a limit the whole body is held in memory
// before a route gets to look at it, or to ask who is sending it.

import type { MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';

/** Far above anything the app sends: the longest are games and chats with the coach. */
export const MAX_REQUEST_BYTES = 1_000_000;
/** Takes whole PGN files from signed-in players and has its own, larger limit. */
const OWN_LIMIT = '/api/games/import/pgn';

const limit = bodyLimit({ maxSize: MAX_REQUEST_BYTES, onError: (c) => c.json({ error: 'too_large' }, 413) });

export const requestLimit: MiddlewareHandler = (c, next) => (c.req.path === OWN_LIMIT ? next() : limit(c, next));
