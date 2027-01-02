import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import { logger } from 'hono/logger';
import { cors } from 'hono/cors';
import { config } from './config.js';
import './db.js';

import setupRoutes from './routes/setup.js';
import authRoutes from './routes/auth.js';
import settingsRoutes from './routes/settings.js';
import adminRoutes from './routes/admin.js';
import gamesRoutes from './routes/games.js';
import analyzeRoutes from './routes/analyze.js';
import coachRoutes from './routes/coach.js';
import metaRoutes from './routes/meta.js';
import lobbyRoutes from './routes/lobby.js';
import challengesRoutes from './routes/challenges.js';
import playersRoutes from './routes/players.js';
import statsRoutes from './routes/stats.js';
import reviewRoutes from './routes/review.js';
import ratingsRoutes from './routes/ratings.js';
import insightsRoutes from './routes/insights.js';
import insightsV2Routes from './routes/insightsV2.js';
import trainRoutes from './routes/train.js';
import tacticsRoutes from './routes/tactics.js';
import woodpeckerRoutes from './routes/woodpecker.js';
import openingsRoutes from './routes/openings.js';
import planRoutes from './routes/plan.js';
import achievementsRoutes from './routes/achievements.js';
import botsRoutes from './routes/bots.js';
import { startChessComSync } from './autoImport.js';
import { startCoachTracePruning } from './coach/traces.js';
import { terminateAllActiveEngines } from './chess/stockfish.js';
import learnRoutes from './routes/learn.js';
import scoutRoutes from './routes/scout.js';
import ttsRoutes from './routes/tts.js';
import { attachPlayWebSocket } from './ws/play.js';
import { attachLobbyWebSocket } from './ws/lobby.js';
import { guardUpgrades } from './ws/handshake.js';
import { prepareSsoOnlyFirstRun, warnIfNoPublicBaseUrl } from './auth/oidc.js';
import { coachEnvProblems } from './coach/llm.js';
import { seedAdminFromEnv } from './auth/adminSeed.js';
import { hostGuard } from './auth/hostGuard.js';
import { requestLimit } from './requestLimit.js';

const app = new Hono();
app.use('*', logger());
// AUTH_MODE=none only: refuse any Host the operator didn't list (DNS rebinding).
app.use('*', hostGuard);

// Defense-in-depth headers. The 3.0.0 release fixed the link-scheme XSS in the
// coach renderer; if a future regression brings dangerouslySetInnerHTML back
// in scope, the CSP is the next line of defense. `'unsafe-inline'` for styles
// is required because chessground and Tailwind both inject inline style. We
// keep scripts strict — Vite ships hashed bundles only.
app.use('*', async (c, next) => {
  c.header('X-Frame-Options', 'DENY');
  c.header('X-Content-Type-Options', 'nosniff');
  // Other sites get the origin at most, never the path and query: sign-up,
  // password-reset and email-verify links carry codes and tokens there.
  c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
  c.header(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      "img-src 'self' data:",
      "font-src 'self' data:",
      "style-src 'self' 'unsafe-inline'",
      // 'wasm-unsafe-eval' lets the Lab's board reader compile WebAssembly
      // served from here. It does not allow eval() of JavaScript.
      "script-src 'self' 'wasm-unsafe-eval'",
      // api.github.com is the star count behind the "Star on GitHub" link added
      // in 7.13.0. Without it the browser blocks the request and logs a CSP
      // violation on every page load; the link still works, the number never
      // appears. One read-only, unauthenticated GET.
      "connect-src 'self' https://api.github.com",
      "base-uri 'self'",
      "frame-ancestors 'none'",
      "form-action 'self'",
    ].join('; '),
  );
  await next();
});

// In development, the Vite dev server runs on a different port and proxies /api;
// CORS is allowed for localhost so the browser can hit the server directly too.
app.use('/api/*', cors({
  origin: (origin) => origin && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin) ? origin : undefined,
  credentials: true,
}));

// CSRF guard: every state-changing /api request must carry `X-Requested-With:
// patzer`. Browsers will not attach this header on cross-origin form/img/link
// requests, so simple-request CSRF (which the cookie's SameSite=Lax does not
// fully block on top-level POSTs) becomes infeasible. The fetch helper in
// web/src/api.ts adds the header automatically on every mutating call.
app.use('/api/*', async (c, next) => {
  const m = c.req.method;
  if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return next();
  if (c.req.header('X-Requested-With') === 'patzer') return next();
  return c.json({ error: 'csrf_required' }, 403);
});

app.use('/api/*', requestLimit);

app.get('/api/health', (c) => c.json({ ok: true, time: new Date().toISOString() }));

app.route('/api/meta', metaRoutes);
app.route('/api/setup', setupRoutes);
app.route('/api/auth', authRoutes);
app.route('/api/settings', settingsRoutes);
app.route('/api/admin', adminRoutes);
app.route('/api/games', gamesRoutes);
// Game Review (AI prose) lives under /api/games/:id/review — mount the review
// router on the same prefix so it shares URL space.
app.route('/api/games', reviewRoutes);
app.route('/api/analyze', analyzeRoutes);
app.route('/api/coach', coachRoutes);
app.route('/api/lobby', lobbyRoutes);
app.route('/api/challenges', challengesRoutes);
app.route('/api/players', playersRoutes);
app.route('/api/stats', statsRoutes);
app.route('/api/ratings', ratingsRoutes);
app.route('/api/insights', insightsRoutes);
app.route('/api/insights/v2', insightsV2Routes);
app.route('/api/train', trainRoutes);
app.route('/api/tactics', tacticsRoutes);
app.route('/api/woodpecker', woodpeckerRoutes);
app.route('/api/openings', openingsRoutes);
app.route('/api/plan', planRoutes);
app.route('/api/achievements', achievementsRoutes);
app.route('/api/bots', botsRoutes);
app.route('/api/learn', learnRoutes);
app.route('/api/scout', scoutRoutes);
app.route('/api/tts', ttsRoutes);

// In production, serve the built web app
import { existsSync, readFileSync } from 'node:fs';
import { resolve, extname, join } from 'node:path';
const WEB_DIST = resolve(config.projectRoot, 'web', 'dist');
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
  '.wav': 'audio/wav',
  '.wasm': 'application/wasm',
};

if (existsSync(WEB_DIST)) {
  app.get('*', (c) => {
    const url = new URL(c.req.url);
    let path = url.pathname === '/' ? '/index.html' : url.pathname;
    let abs = join(WEB_DIST, path);
    if (!existsSync(abs) || path.endsWith('/')) {
      abs = join(WEB_DIST, 'index.html');
      path = '/index.html';
    }
    const ext = extname(path);
    const mime = MIME[ext] ?? 'application/octet-stream';
    const body = readFileSync(abs);
    // The Lab's board reader (14 MB). Vite puts a content hash in the name, so
    // a browser may keep it instead of downloading it on every visit.
    if (path.startsWith('/assets/') && (ext === '.wasm' || ext === '.onnx')) {
      c.header('Cache-Control', 'public, max-age=31536000, immutable');
    }
    return c.body(body, 200, { 'Content-Type': mime });
  });
}

import type { Server } from 'node:http';

// First admin from the environment (#132, admin half): ADMIN_USERNAME +
// ADMIN_PASSWORD (or ADMIN_PASSWORD_FILE) seed the admin on a fresh install
// so the setup wizard is skipped. Ignored once any account exists.
await seedAdminFromEnv();

// SSO-only on a fresh install: no setup wizard, the first SSO login is the admin.
prepareSsoOnlyFirstRun();
warnIfNoPublicBaseUrl();
for (const problem of coachEnvProblems()) console.warn(`[coach] ${problem}`);

const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) => {
  console.log(`[chess] listening on http://${info.address}:${info.port}`);
});

guardUpgrades(server as unknown as Server);
attachPlayWebSocket(server as unknown as Server);
attachLobbyWebSocket(server as unknown as Server);

// Background Chess.com auto-import (and the analysis/review of the imported
// games). Idempotent — safe to run alongside the manual Import button.
startChessComSync();
startCoachTracePruning();

// Shutdown. Stockfish children are not part of this process's own exit, so a
// plain SIGTERM (`docker stop`, a `tsx watch` reload) used to leave them behind
// pegging a core each. Kill them, stop accepting connections, then go.
//
// This lives here, in the entrypoint, rather than in the engine module: a
// library that installs `process.exit` on a signal silently pre-empts any
// graceful shutdown added next to it, and does it in the test runner too.
let shuttingDown = false;
function shutdown(signal: 'SIGINT' | 'SIGTERM'): void {
  if (shuttingDown) return;
  shuttingDown = true;
  terminateAllActiveEngines();
  try { server.close(); } catch { /* ignore */ }
  // Re-raise so the parent sees a signal death rather than a plain exit code.
  process.removeAllListeners(signal);
  process.kill(process.pid, signal);
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
// Last resort for every other way out (an uncaught throw, `process.exit`).
process.once('exit', terminateAllActiveEngines);
