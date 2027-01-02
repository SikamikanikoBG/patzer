// Who may open a WebSocket. This runs outside Hono: an exception here is not a
// 500 for one visitor but the end of the whole server, so nothing may throw.

import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { lookupUser, SESSION_COOKIE_NAME } from '../auth/sessions.js';
import { wsHandshakeAllowed } from '../auth/hostGuard.js';
import type { AuthedUser } from '../types.js';

/** The longest message the app sends is a game's list of moves. */
export const MAX_MESSAGE_BYTES = 64 * 1024;

function cookie(header: string | undefined, name: string): string | undefined {
  for (const part of (header ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at < 0 || part.slice(0, at).trim() !== name) continue;
    const value = part.slice(at + 1).trim();
    try { return decodeURIComponent(value); } catch { return undefined; }
  }
  return undefined;
}

function refuse(socket: Duplex, status: string): null {
  socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`, () => socket.destroy());
  return null;
}

/** The signed-in player behind a handshake; anyone else is turned away here. */
export function handshakeUser(req: IncomingMessage, socket: Duplex): AuthedUser | null {
  try {
    if (!wsHandshakeAllowed(req)) return refuse(socket, '403 Forbidden');
    return lookupUser(cookie(req.headers.cookie, SESSION_COOKIE_NAME)) ?? refuse(socket, '401 Unauthorized');
  } catch (err) {
    console.error('[ws] handshake failed', err);
    return refuse(socket, '500 Internal Server Error');
  }
}

/** Attach before the other WebSockets: looks after connections that break off
 *  and turns away addresses nothing listens on. */
export function guardUpgrades(server: Server): void {
  server.on('upgrade', (req, socket) => {
    socket.on('error', () => socket.destroy());
    if (!/^\/ws\/(play|lobby)/.test(req.url ?? '')) refuse(socket, '404 Not Found');
  });
}

/** A message from the browser, or null when it isn't one the app would send. */
export function readMessage(raw: { toString(): string }): Record<string, unknown> | null {
  try {
    const msg: unknown = JSON.parse(raw.toString());
    return msg !== null && typeof msg === 'object' ? msg as Record<string, unknown> : null;
  } catch {
    return null;
  }
}
