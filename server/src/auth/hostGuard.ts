import type { IncomingMessage } from 'node:http';
import type { MiddlewareHandler } from 'hono';
import { config } from '../config.js';

// Guards for AUTH_MODE=none, where reaching the server is all it takes to be
// the admin. With sign-in on, both are no-ops: the session cookie
// (SameSite=Lax) and the CSRF header guard in index.ts do the job.
//
// DNS rebinding. A page on evil.example can re-point its own name at this
// server's LAN address. The browser then takes the server for evil.example:
// the page's requests are same-origin, carry `Host: evil.example` and
// `Origin: http://evil.example`, and may set X-Requested-With, so neither the
// CSRF guard nor an "Origin matches Host" check stops them. The one thing the
// attacker cannot choose is the Host header: it is the name they rebound. So
// every HTTP request and WebSocket handshake must name one of the hosts the
// operator listed at boot (PUBLIC_BASE_URL, ALLOWED_HOSTS; see config.ts).
//
// Cross-site WebSocket hijacking. A page on evil.example that is *not*
// rebound can still open ws://<patzer>/ws/…: Host is then Patzer's own, but
// the browser sends `Origin: https://evil.example`, which pages cannot forge.
// So a handshake's Origin must be one of the listed hosts too, and a missing
// Origin is refused (a browser never omits it). Scheme is ignored: TLS is often
// terminated by a proxy, and host[:port] is what identifies the site.
//
// X-Forwarded-Host is not trusted: any client can send it. Behind a reverse
// proxy, the proxy must pass the original Host through (Caddy and Traefik do;
// nginx needs `proxy_set_header Host $host`). Dev server: Vite's proxy
// rewrites Host to the API port, so `npm run dev` with AUTH_MODE=none needs
// ALLOWED_HOSTS=localhost:5173,localhost:8800.

function listed(host: string | null | undefined): boolean {
  return !!host && config.allowedHosts.includes(host.toLowerCase());
}

export const hostGuard: MiddlewareHandler = async (c, next) => {
  if (!config.authDisabled || listed(c.req.header('host'))) return next();
  // The container healthcheck calls http://localhost:8800/api/health; it
  // returns no data, so it may answer whatever the Host.
  if (c.req.path === '/api/health') return next();
  return c.text('Unknown host. With AUTH_MODE=none, Patzer only answers to the hosts in PUBLIC_BASE_URL and ALLOWED_HOSTS.', 403);
};

export function wsHandshakeAllowed(req: IncomingMessage): boolean {
  if (!config.authDisabled) return true;
  if (!listed(req.headers.host)) return false;
  const origin = req.headers.origin;
  if (!origin) return false;
  try {
    return listed(new URL(origin).host);
  } catch {
    return false;
  }
}
