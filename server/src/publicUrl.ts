import type { Context } from 'hono';
import { config } from './config.js';
import { getSetting } from './db.js';

function isLoopbackHost(host: string): boolean {
  return /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i.test(host);
}

// Public base URL used to build absolute links (emails, invite links). Prefer
// an explicit operator setting (handles reverse-proxy / public-hostname deploys
// where the request's Host header is the internal one), then env, then a
// trusted request Host: one the operator listed in ALLOWED_HOSTS, or a
// loopback literal. X-Forwarded-Host / X-Forwarded-Proto are never trusted —
// any caller can spoof them, and these links carry password-reset and
// email-verification tokens. Returns '' when no trusted base URL is
// available; callers must not email token links then. Trailing slash trimmed.
export function publicBaseUrl(c: Context): string {
  const fromSetting = getSetting('public_base_url');
  if (fromSetting) return fromSetting.replace(/\/+$/, '');
  if (process.env.PUBLIC_BASE_URL) return process.env.PUBLIC_BASE_URL.replace(/\/+$/, '');
  const host = (c.req.header('host') || new URL(c.req.url).host).trim().toLowerCase();
  if (!host || (!config.allowedHosts.includes(host) && !isLoopbackHost(host))) return '';
  // Behind a TLS-terminating proxy the request URL is the internal http one;
  // COOKIE_SECURE is the operator's signal that the public side is https.
  const proto = config.cookieSecure || new URL(c.req.url).protocol === 'https:' ? 'https' : 'http';
  return `${proto}://${host}`;
}
