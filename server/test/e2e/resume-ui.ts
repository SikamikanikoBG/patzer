// The reported bug, driven through the real UI in a real browser: play a few
// moves, leave (or lose the network the way a phone does), come back, and the
// game is still there and still playable.
//
// The protocol-level test (`npm run test:resume`) proves the server keeps the
// game. This one proves the *page* does the right thing with it — the class of
// failure the repo has been bitten by twice, where the board looks fine and
// nothing works.
//
// Not part of `npm test` (it needs a browser). Run it with:
//   npm i -D playwright && npx playwright install chromium
//   npm run test:resume-ui
import { setTimeout as sleep } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rmSync } from 'node:fs';
import { chromium, type Page, type BrowserContext } from 'playwright';
import { Chess } from 'chess.js';

const PORT = 8895;
const BASE = `http://127.0.0.1:${PORT}`;
process.env.PORT = String(PORT); process.env.HOST = '127.0.0.1';
const dbPath = join(tmpdir(), `patzer-resumeui-${process.pid}.db`);
process.env.DB_PATH = dbPath;
for (const s of ['', '-wal', '-shm']) rmSync(dbPath + s, { force: true });

let fails = 0;
const ok = (c: unknown, label: string) => { if (c) console.log(`  ok   ${label}`); else { fails++; console.log(`  FAIL ${label}`); } };

async function api(path: string, body?: unknown, cookie?: string) {
  const res = await fetch(BASE + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'patzer', ...(cookie ? { Cookie: cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const sc = res.headers.get('set-cookie'); let json: any = null; try { json = await res.json(); } catch { /* */ }
  return { status: res.status, json, cookie: sc ? sc.split(';')[0] : undefined };
}

async function square(page: Page, sq: string, orientation: 'white' | 'black') {
  const board = page.locator('cg-container').first();
  const box = (await board.boundingBox())!;
  const files = 'abcdefgh';
  let fx = files.indexOf(sq[0]!);
  let ry = 8 - Number(sq[1]);
  if (orientation === 'black') { fx = 7 - fx; ry = 7 - ry; }
  const cell = box.width / 8;
  return { x: box.x + cell * (fx + 0.5), y: box.y + cell * (ry + 0.5) };
}
async function move(page: Page, from: string, to: string, orientation: 'white' | 'black') {
  const a = await square(page, from, orientation);
  const b = await square(page, to, orientation);
  await page.mouse.click(a.x, a.y);
  await page.waitForTimeout(150);
  await page.mouse.click(b.x, b.y);
  await page.waitForTimeout(1200);
}
async function login(ctx: BrowserContext, username: string, password: string): Promise<Page> {
  const page = await ctx.newPage();
  await page.goto(`${BASE}/login`);
  await page.locator('input').first().fill(username);
  const pw = page.locator('input[type="password"]').first();
  await pw.fill(password);
  await pw.press('Enter');
  await page.waitForURL((u: URL) => !u.pathname.includes('login'), { timeout: 15000 });
  return page;
}
/** How many moves the move list is showing. */
async function moveCount(page: Page): Promise<number> {
  return page.evaluate(() => document.querySelectorAll('[data-ply]').length);
}
/** A legal move for alice in her saved bot game: `prefer` (e.g. "g1f3") when
 *  it's legal, otherwise the first legal move. The bot's replies are random,
 *  so a fixed move is sometimes illegal — after 2…Bb4+ white is in check and
 *  Nf3 can't be played (that turned main red after v7.17.0). */
async function legalMove(prefer: string): Promise<[string, string]> {
  const { db } = await import('../../src/db.js');
  const { loadLiveBotGame } = await import('../../src/chess/liveBotGames.js');
  const { id } = db.prepare("SELECT id FROM users WHERE username = 'alice'").get() as { id: number };
  const game = new Chess();
  game.loadPgn(loadLiveBotGame(id)?.pgn ?? '', { strict: false });
  const legal = game.moves({ verbose: true });
  const m = legal.find((x) => x.from + x.to === prefer) ?? legal[0]!;
  return [m.from, m.to];
}
/** Close the live play socket from inside the page — what a sleeping phone does. */
async function dropSocket(page: Page): Promise<number> {
  return page.evaluate(() => {
    const all = (window as unknown as { __sockets: WebSocket[] }).__sockets ?? [];
    const live = all.filter((s) => s.url.includes('/ws/play') && s.readyState === WebSocket.OPEN);
    live.forEach((s) => s.close());
    return live.length;
  });
}

await import('../../src/index.js');
await sleep(900);
console.log('scratch server up on', BASE);

const admin = await api('/api/setup/init', { username: 'alice', password: 'alice-password-1', display_name: 'Alice', language: 'en' });
ok(admin.status === 200, 'scratch instance initialised');

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
// Playwright's offline mode doesn't tear down an already-open WebSocket, so
// keep a handle on every socket the page opens and close one on demand. From
// the page's point of view that is exactly what a sleeping phone does: the
// socket is simply gone.
await ctx.addInitScript(() => {
  const Native = window.WebSocket;
  (window as unknown as { __sockets: WebSocket[] }).__sockets = [];
  window.WebSocket = new Proxy(Native, {
    construct(target, args: [string, (string | string[])?]) {
      const ws = new target(...args);
      (window as unknown as { __sockets: WebSocket[] }).__sockets.push(ws);
      return ws;
    },
  });
});
const page = await login(ctx, 'alice', 'alice-password-1');

// --- start a bot game and play two moves ----------------------------------
await page.goto(`${BASE}/play`);
await page.getByRole('button', { name: /^easy$/i }).first().click().catch(() => { /* default is fine */ });
await page.getByRole('button', { name: /white/i }).first().click().catch(() => { /* default */ });
await page.getByRole('button', { name: /start|play/i }).last().click();
await page.waitForTimeout(2500);
ok(await page.locator('cg-container').first().isVisible(), 'board is up');

// On a laptop the board once took under half the height of the window.
for (const viewport of [{ width: 1536, height: 730 }, { width: 1280, height: 900 }]) {
  await page.setViewportSize(viewport);
  await page.waitForTimeout(300);
  const box = await page.locator('cg-container').first().boundingBox();
  const scrolls = await page.evaluate(() => document.documentElement.scrollHeight > window.innerHeight + 1);
  ok(box && box.width >= Math.min(viewport.height * 0.8, 640) && box.y >= 0 && box.y + box.height <= viewport.height && !scrolls,
    `the board fills the height at ${viewport.width}x${viewport.height} without scrolling (${Math.round(box?.width ?? 0)}px)`);
}

await move(page, 'e2', 'e4', 'white');
await page.waitForTimeout(1500);
await move(page, 'd2', 'd4', 'white');
await page.waitForTimeout(1500);
const beforeLeaving = await moveCount(page);
ok(beforeLeaving >= 3, `played into the game (${beforeLeaving} moves on the board)`);

// --- 1. the phone loses the network ---------------------------------------
console.log('\nscenario 1: the network drops under a live game');
await ctx.setOffline(true);
ok(await dropSocket(page) === 1, 'the play socket was dropped under the game');
await page.waitForTimeout(2500);
const banner = await page.getByText(/reconnecting/i).first().isVisible().catch(() => false);
ok(banner, 'the page admits it is offline instead of looking alive');

// Still offline: the retries must be failing and the banner must stay up,
// rather than the page declaring victory over a socket that never opened.
await page.waitForTimeout(4000);
ok(await page.getByText(/reconnecting/i).first().isVisible().catch(() => false),
   'and keeps saying so while the network is still down');

await ctx.setOffline(false);
await page.waitForTimeout(9000);
const bannerGone = !(await page.getByText(/reconnecting/i).first().isVisible().catch(() => false));
ok(bannerGone, 'and reconnects by itself once the network is back');
const afterReconnect = await moveCount(page);
ok(afterReconnect >= beforeLeaving, `the game came back intact (${afterReconnect} moves)`);

{ const [from, to] = await legalMove('g1f3'); await move(page, from, to, 'white'); }
await page.waitForTimeout(2000);
const afterMove = await moveCount(page);
ok(afterMove > afterReconnect, `and it is still playable after reconnecting (${afterMove} moves)`);

// --- 2. navigate away entirely, the way you do on a phone -----------------
console.log('\nscenario 2: leave the app, come back later');
await page.goto(`${BASE}/insights`);
await page.waitForTimeout(1200);
await page.goto(`${BASE}/play`);
await page.waitForTimeout(1500);

const resumeCard = await page.getByText(/continue where you left off/i).first().isVisible().catch(() => false);
ok(resumeCard, 'the setup screen offers the game back');

await page.getByRole('button', { name: /^resume$/i }).first().click();
await page.waitForTimeout(3000);
const afterResume = await moveCount(page);
ok(afterResume >= afterMove, `resuming restores every move (${afterResume})`);

{ const [from, to] = await legalMove('b1c3'); await move(page, from, to, 'white'); }
await page.waitForTimeout(2000);
ok((await moveCount(page)) > afterResume, 'and the resumed game accepts moves');

// --- 3. a full page reload mid-game ---------------------------------------
console.log('\nscenario 3: hard reload');
const beforeReload = await moveCount(page);
await page.reload();
await page.waitForTimeout(1500);
await page.getByRole('button', { name: /^resume$/i }).first().click();
await page.waitForTimeout(3000);
ok((await moveCount(page)) >= beforeReload, 'survives a hard reload too');

// Home leads straight back into it, without the setup screen in between.
await page.goto(BASE);
await page.locator('[data-testid="current-games"] a').first().click();
await page.waitForTimeout(3000);
ok((await moveCount(page)) >= beforeReload && !page.url().includes('resume='), 'Home → Resume is one tap back into the game');

// --- 4. discarding it means it is gone ------------------------------------
console.log('\nscenario 4: discard');
await page.goto(`${BASE}/play`);
await page.waitForTimeout(1500);
await page.getByRole('button', { name: /discard/i }).first().click();
await page.waitForTimeout(1200);
const stillThere = await page.getByText(/continue where you left off/i).first().isVisible().catch(() => false);
ok(!stillThere, 'discarding removes the offer');

// --- 5. a finished game is saved and reachable ---------------------------
// Regression: the page closed the bot socket the moment `game_over` set a
// result, so the `game_saved` that followed a few ms later was lost and the
// game-over card spun on "Saving game…" forever — although the game was in
// the database. Timing-dependent, so several games in a row.
console.log('\nscenario 5: finish a game, get to its review');
let reachable = 0;
const ROUNDS = 5;
for (let i = 0; i < ROUNDS; i++) {
  await page.goto(`${BASE}/play`);
  await page.waitForTimeout(1200);
  await page.getByRole('button', { name: /start|play/i }).last().click();
  await page.waitForTimeout(2000);
  if (i === 0) {
    await page.getByRole('button', { name: 'Hint', exact: true }).click();
    await page.locator('svg.cg-shapes:has(line[marker-end])').first().waitFor({ state: 'visible', timeout: 6000 });
  }
  await move(page, 'e2', 'e4', 'white');
  await page.waitForTimeout(1500);
  // Resign takes two taps: the first only arms the button.
  await page.getByRole('button', { name: /^resign$/i }).first().click();
  const confirmResign = page.getByRole('button', { name: /confirm resign/i }).first();
  await confirmResign.waitFor({ state: 'visible', timeout: 2000 });
  if (await page.getByRole('button', { name: /review this game/i }).first().isVisible()) {
    throw new Error('one tap on Resign ended the game');
  }
  await confirmResign.click();
  const review = page.getByRole('button', { name: /review this game/i }).first();
  const shown = await review.waitFor({ state: 'visible', timeout: 6000 }).then(() => true).catch(() => false);
  const spinning = await page.getByText(/saving game/i).first().isVisible().catch(() => false);
  if (shown && !spinning) {
    await review.click();
    await page.waitForTimeout(1500);
    const gameId = /\/review\/(\d+)/.exec(page.url())?.[1];
    if (gameId) {
      reachable++;
      if (i === 0) {
        const game = await page.request.get(`${BASE}/api/games/${gameId}`);
        const { live_hints } = await game.json() as { live_hints?: Record<number, { uci: string; san: string }> };
        ok(!!live_hints?.[1]?.uci, 'the hint shown on the board is saved with the first move');
      }
    }
  }
}
ok(reachable === ROUNDS, `every finished game offers its review, never "Saving game…" forever (${reachable}/${ROUNDS})`);

console.log('\nGame Review keeps navigation visible with a live hint explanation');
await page.setViewportSize({ width: 1440, height: 900 });
const reviewPosition = new Chess();
const reviewedMove = reviewPosition.move('e4');
reviewPosition.move('e5');
await page.route('**/api/games/999999', (route) => route.fulfill({ json: {
  game: { id: 999999, pgn: reviewPosition.pgn(), white: 'Alice', black: 'Stockfish', result: 'loss', user_color: 'white' },
  live_hints: { 1: { uci: 'e2e4', san: 'e4' } },
  analysis: { depth: 16, accuracy_white: 90, accuracy_black: 85, moves_json: JSON.stringify([{
    ply: 1, san: 'e4', uci: 'e2e4', fen_before: reviewedMove.before, fen_after: reviewedMove.after,
    best_move_san: 'd4', best_move_uci: 'd2d4', best_pv: ['d4', 'd5'],
    eval_before_cp: 30, eval_after_cp: 10, centipawn_loss: 20, classification: 'good',
  }]) },
} }));
await page.route('**/api/games/999999/review', (route) => route.fulfill({ json: { review: null } }));
await page.goto(`${BASE}/review/999999`);
const reviewNext = page.getByRole('button', { name: 'Next', exact: true });
await reviewNext.click();
await page.getByText('You followed the live hint e4.', { exact: true }).waitFor();
ok(await reviewNext.evaluate((button) => new Promise<boolean>((resolve) => {
  const observer = new IntersectionObserver(([entry]) => {
    observer.disconnect();
    resolve(entry?.intersectionRatio === 1);
  }, { threshold: 1 });
  observer.observe(button);
})), 'Next stays fully visible with a followed hint, line and evaluation');

// Arming Resign on a phone must not move the flag: a late second tap would land on whatever slid into its place.
const phone = await browser.newContext({ viewport: { width: 390, height: 640 }, isMobile: true });
try {
  const live = await login(phone, 'alice', 'alice-password-1');
  await live.goto(`${BASE}/play`);
  await live.waitForTimeout(1200);
  await live.getByRole('button', { name: /start|play/i }).last().click();
  const flag = live.getByRole('button', { name: 'Resign', exact: true });
  await flag.waitFor();
  const before = await flag.boundingBox();
  await flag.click();
  const armed = live.getByRole('button', { name: 'Confirm resign?', exact: true });
  await armed.waitFor();
  const after = await armed.boundingBox();
  ok(before !== null && after !== null && before.x === after.x && before.width === after.width, 'arming Resign on a phone keeps the flag in place');
  ok(await live.getByRole('status').filter({ hasText: 'Confirm resign?' }).isVisible(), 'and shows the confirm prompt above it');
} finally {
  await phone.close();
}

await browser.close();
console.log(fails === 0 ? '\nAll resume-UI checks passed.' : `\n${fails} check(s) FAILED.`);
process.exit(fails === 0 ? 0 : 1);
