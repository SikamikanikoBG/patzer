import type { IncomingMessage } from 'node:http';
import { config } from '../config.js';
import { getSetting } from '../db.js';

// Cross-site WebSocket hijacking guard for AUTH_MODE=none.
//
// With sign-in on, a WebSocket handshake is authenticated by the session
// cookie, which is SameSite=Lax and so never sent on a handshake another site
// starts. With AUTH_MODE=none no cookie is needed, so any page the user visits
// could open wss://<patzer>/ws/… and act as the admin. Browsers always send
// `Origin` on a WebSocket handshake and pages cannot forge it, so we only accept
// one from this server itself: the Host the request came in on, or the public
// base URL (behind a reverse proxy the two may differ). A missing Origin is
// refused too — a browser never omits it. Scheme is ignored on purpose: TLS is
// often terminated by a proxy, and the host[:port] is what identifies the site.
// With sign-in on, nothing changes. (Dev server: Vite's proxy rewrites Host, so
// with AUTH_MODE=none set PUBLIC_BASE_URL=http://localhost:5173.)
export function wsOriginAllowed(req: IncomingMessage): boolean {
  if (!config.authDisabled) return true;
  const origin = req.headers.origin;
  if (!origin) return false;
  let originHost: string;
  try {
    originHost = new URL(origin).host.toLowerCase();
  } catch {
    return false;
  }
  const allowed = new Set<string>();
  const host = req.headers.host?.toLowerCase();
  if (host) allowed.add(host);
  for (const base of [getSetting('public_base_url'), process.env.PUBLIC_BASE_URL]) {
    if (!base) continue;
    try { allowed.add(new URL(base).host.toLowerCase()); } catch { /* ignore a malformed setting */ }
  }
  return allowed.has(originHost);
}
