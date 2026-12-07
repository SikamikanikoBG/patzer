import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';

const PROJECT_ROOT = resolve(import.meta.dirname, '..', '..');

function ensureDir(filePath: string) {
  const dir = dirname(filePath);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
}

function resolveDbPath(): string {
  const raw = process.env.DB_PATH ?? './data/chess.db';
  const abs = resolve(PROJECT_ROOT, raw);
  ensureDir(abs);
  return abs;
}

function loadOrCreateSessionSecret(dbPath: string): string {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  const secretFile = resolve(dirname(dbPath), '.session-secret');
  if (existsSync(secretFile)) return readFileSync(secretFile, 'utf8').trim();
  const secret = randomBytes(32).toString('hex');
  writeFileSync(secretFile, secret, { mode: 0o600 });
  return secret;
}

const dbPath = resolveDbPath();

// Cookie `Secure` flag. The default `false` matches the documented localhost /
// LAN deploy, where the server speaks plaintext HTTP. Operators terminating TLS
// (reverse proxy, Cloudflare tunnel, etc.) should set COOKIE_SECURE=true so
// session cookies aren't shipped in plaintext over the wire.
function parseBool(v: string | undefined, fallback: boolean): boolean {
  if (v == null) return fallback;
  return /^(1|true|yes|on)$/i.test(v);
}

// Single sign-on (OpenID Connect). SSO is on when OIDC_ISSUER and
// OIDC_CLIENT_ID are both set; everything else has a safe default.
export type OidcMatchBy = 'none' | 'username' | 'email';

function loadOidcConfig() {
  const issuer = (process.env.OIDC_ISSUER ?? '').trim();
  const clientId = (process.env.OIDC_CLIENT_ID ?? '').trim();
  const enabled = issuer !== '' && clientId !== '';
  if (issuer && !clientId) console.warn('[oidc] OIDC_ISSUER is set but OIDC_CLIENT_ID is not, so SSO stays off');

  const rawMatch = (process.env.OIDC_MATCH_BY ?? 'none').trim().toLowerCase();
  const matchBy: OidcMatchBy = rawMatch === 'username' || rawMatch === 'email' ? rawMatch : 'none';
  if (matchBy !== rawMatch) console.warn(`[oidc] unknown OIDC_MATCH_BY="${rawMatch}", using "none"`);

  // Never lock everyone out: OIDC_ONLY without a working SSO config is ignored.
  let only = parseBool(process.env.OIDC_ONLY, false);
  if (only && !enabled) {
    console.warn('[oidc] OIDC_ONLY is set but SSO is not configured, so password login stays on');
    only = false;
  }

  return {
    enabled,
    issuer,
    clientId,
    clientSecret: process.env.OIDC_CLIENT_SECRET ?? '',
    only,
    buttonText: (process.env.OIDC_BUTTON_TEXT ?? '').trim(),
    autoProvision: parseBool(process.env.OIDC_AUTO_PROVISION, false),
    matchBy,
    // Members of this provider group (from the `groups` claim) are Patzer
    // admins; everyone else signing in through SSO is a normal user.
    adminGroup: (process.env.OIDC_ADMIN_GROUP ?? '').trim() || null,
  };
}

// Single-user mode. AUTH_MODE=none turns sign-in off: every request and
// WebSocket is the first admin account, with no cookie needed. It is meant for
// a single-person install that only a trusted network (home LAN, VPN) can
// reach — anyone who can reach the server is admin. Fails safe: only the exact
// value "none" opens it, so a typo keeps sign-in on; single sign-on wins,
// because an operator who configured an identity provider wants people to
// sign in; and the operator must name the host(s) the server is reached by
// (see loadAllowedHosts), because without that list any website could reach it
// through DNS rebinding. The first-run wizard is unchanged: until it has
// created the admin, there is nobody to be signed in as.
function loadAuthDisabled(oidcEnabled: boolean, allowedHosts: readonly string[]): boolean {
  const raw = (process.env.AUTH_MODE ?? '').trim().toLowerCase();
  if (raw === '' || raw === 'password') return false;
  if (raw !== 'none') {
    console.warn(`[auth] unknown AUTH_MODE="${raw}", sign-in stays on`);
    return false;
  }
  if (oidcEnabled) {
    console.warn('[auth] AUTH_MODE=none is ignored because single sign-on is configured; sign-in stays on');
    return false;
  }
  if (allowedHosts.length === 0) {
    console.warn(
      '[auth] AUTH_MODE=none needs PUBLIC_BASE_URL or ALLOWED_HOSTS (the address you open Patzer at, '
      + 'e.g. ALLOWED_HOSTS=192.168.1.10:8800,chess.lan); sign-in stays on',
    );
    return false;
  }
  console.warn(
    `[auth] AUTH_MODE=none: sign-in is OFF, every request is the first admin. Answering only to ${allowedHosts.join(', ')}. `
    + 'Only expose this server to a trusted network.',
  );
  return true;
}

// The hosts an AUTH_MODE=none server answers to (auth/hostGuard.ts): the host
// of PUBLIC_BASE_URL plus every entry of ALLOWED_HOSTS, each `host[:port]` as
// the browser's address bar shows it, or a full URL. Read from the environment
// only, never from the Admin → System setting, so the list is fixed at boot.
function loadAllowedHosts(): string[] {
  const hosts = new Set<string>();
  const add = (entry: string, from: string) => {
    const v = entry.trim().toLowerCase();
    if (!v) return;
    if (!v.includes('://')) { hosts.add(v); return; }
    // A URL: let the parser drop a default port the way the browser does.
    try { hosts.add(new URL(v).host); } catch { console.warn(`[auth] ignoring ${from} entry "${entry}": not a URL`); }
  };
  add(process.env.PUBLIC_BASE_URL ?? '', 'PUBLIC_BASE_URL');
  for (const entry of (process.env.ALLOWED_HOSTS ?? '').split(',')) add(entry, 'ALLOWED_HOSTS');
  return [...hosts];
}

const oidc = loadOidcConfig();
const allowedHosts = loadAllowedHosts();

export const config = {
  port: Number(process.env.PORT ?? 8800),
  host: process.env.HOST ?? '0.0.0.0',
  dbPath,
  sessionSecret: loadOrCreateSessionSecret(dbPath),
  stockfishPathHint: process.env.STOCKFISH_PATH || undefined,
  projectRoot: PROJECT_ROOT,
  cookieSecure: parseBool(process.env.COOKIE_SECURE, false),
  oidc,
  authDisabled: loadAuthDisabled(oidc.enabled, allowedHosts),
  allowedHosts,
};
