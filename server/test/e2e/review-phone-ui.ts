// Game Review on a phone, late in a game: the board is small there, because the
// coach and the browser's own bars take the height, and nearly all pieces have
// been captured. The player rows once were only as wide as the board, so the
// captured pieces stacked up in a column over the coach and the buttons.
//
// Not part of `npm test` (it needs a browser). Run it like test:resume-ui:
//   npm run test:review-ui
import { setTimeout as sleep } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rmSync } from 'node:fs';
import { chromium } from 'playwright';

const PORT = 8896;
const BASE = `http://127.0.0.1:${PORT}`;
process.env.PORT = String(PORT); process.env.HOST = '127.0.0.1';
const dbPath = join(tmpdir(), `patzer-reviewui-${process.pid}.db`);
process.env.DB_PATH = dbPath;

let fails = 0;
const ok = (c: unknown, label: string) => { if (c) console.log(`  ok   ${label}`); else { fails++; console.log(`  FAIL ${label}`); } };

await import('../../src/index.js');
await sleep(900);
const init = await fetch(`${BASE}/api/setup/init`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'patzer' },
  body: JSON.stringify({ username: 'alice', password: 'alice-password-1', display_name: 'Alice', language: 'bg' }),
});
ok(init.status === 200, 'scratch instance initialised');

// --- an analyzed endgame with one key moment ------------------------------
const { db } = await import('../../src/db.js');
const { SCORING_VERSION } = await import('../../src/chess/classifier.js');
const FEN = '6n1/7k/7p/8/P4n2/1PBb1P2/5rRP/R6K w - - 7 38';
const AFTER = '6n1/7k/7p/8/P4n2/1PBb1P2/5R1P/R6K b - - 0 38';
const { id: userId } = db.prepare("SELECT id FROM users WHERE username = 'alice'").get() as { id: number };
const gameId = Number(db.prepare(
  "INSERT INTO games (user_id, source, external_id, pgn, white, black, result, user_color, start_fen) VALUES (?, 'imported', 'phone', ?, 'AliceTheGreat1', 'BobTheBlack', 'win', 'white', ?)",
).run(userId, `[White "AliceTheGreat1"]\n[Black "BobTheBlack"]\n[Result "1-0"]\n[SetUp "1"]\n[FEN "${FEN}"]\n\n38. Rxf2 1-0`, FEN).lastInsertRowid);
const line = ['Rg7+', 'Kh8', 'Rag1', 'Rxh2+', 'Kxh2', 'Bg6'];
db.prepare(
  'INSERT INTO analyses (game_id, depth, accuracy_white, accuracy_black, estimated_elo_white, estimated_elo_black, moves_json, scoring_version, key_moments_json) VALUES (?, 16, 74.9, 69.8, 1951, 1693, ?, ?, ?)',
).run(gameId, JSON.stringify([{
  ply: 1, san: 'Rxf2', uci: 'g2f2', fen_before: FEN, fen_after: AFTER, eval_before_cp: 9930, eval_after_cp: 638,
  mate_before: 7, mate_after: null, best_move_uci: 'g2g7', best_move_san: 'Rg7+', best_pv: line, centipawn_loss: 1000, classification: 'miss',
}]), SCORING_VERSION, JSON.stringify([{
  ply: 1, side: 'white', san: 'Rxf2', fen_before: FEN, classification: 'miss', cp_loss: 1000, win_pct_delta: 8.7, best_san: 'Rg7+', best_pv: line,
}]));

const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
const ctx = await browser.newContext({ viewport: { width: 360, height: 592 }, deviceScaleFactor: 2, colorScheme: 'dark' });
const page = await ctx.newPage();
await page.goto(`${BASE}/login`);
await page.locator('input').first().fill('alice');
await page.locator('input[type="password"]').first().fill('alice-password-1');
await page.locator('input[type="password"]').first().press('Enter');
await page.waitForURL((u: URL) => !u.pathname.includes('login'), { timeout: 15000 });
await page.goto(`${BASE}/review/${gameId}?ply=1`);
await page.getByTestId('phone-review').locator('cg-container').waitFor();
// The coach's full answer, with all three buttons: that leaves the board the least room.
await page.getByTestId('teacher-demos').locator('button').nth(2).waitFor();

for (const viewport of [{ width: 360, height: 592 }, { width: 390, height: 700 }, { width: 412, height: 860 }, { width: 800, height: 700 }]) {
  await page.setViewportSize(viewport);
  await page.waitForTimeout(600);
  const size = `${viewport.width}x${viewport.height}`;
  const m = await page.evaluate(() => {
    const root = document.querySelector('[data-testid="phone-review"]')!;
    return {
      coach: root.children[0]!.getBoundingClientRect().toJSON() as DOMRect,
      bar: root.children[2]!.getBoundingClientRect().toJSON() as DOMRect,
      board: root.querySelector('cg-container')!.getBoundingClientRect().toJSON() as DOMRect,
      players: [...root.querySelectorAll('[data-testid="player-row"]')].map((row) => ({
        right: row.getBoundingClientRect().right, top: row.getBoundingClientRect().top, bottom: row.getBoundingClientRect().bottom,
        name: row.querySelector('[data-testid="player-name"]')!.getBoundingClientRect().width,
        pieceTops: [...row.querySelectorAll('piece')].map((p) => Math.round(p.getBoundingClientRect().top)),
        pieceRight: Math.max(...[...row.querySelectorAll('piece')].map((p) => p.getBoundingClientRect().right)),
      })),
    };
  });
  const [top, bottom] = m.players;
  ok(top && bottom && top.pieceTops.length === 8 && bottom.pieceTops.length === 11, `${size}: both players show what they captured`);
  if (!top || !bottom) continue;
  ok([top, bottom].every((p) => new Set(p.pieceTops).size === 1), `${size}: the captured pieces stay on one line`);
  ok([top, bottom].every((p) => p.name >= 80 && p.pieceRight <= p.right), `${size}: with the name readable (${Math.round(top.name)}px, ${Math.round(bottom.name)}px)`);
  ok(m.coach.bottom <= top.top + 1 && top.bottom <= m.board.top + 1 && m.board.bottom <= bottom.top + 1 && bottom.bottom <= m.bar.top + 1,
    `${size}: coach, player, board, player and buttons don't overlap (board ${Math.round(m.board.width)}px)`);
  if (process.env.SHOTS) await page.screenshot({ path: join(process.env.SHOTS, `review-${size}.png`) });
}

await browser.close();
for (const s of ['', '-wal', '-shm']) rmSync(dbPath + s, { force: true });
console.log(fails === 0 ? '\nAll phone-review checks passed.' : `\n${fails} check(s) FAILED.`);
process.exit(fails === 0 ? 0 : 1);
