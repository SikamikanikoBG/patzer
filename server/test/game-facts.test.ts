import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'patzer-facts-'));
process.env.DB_PATH = join(dir, 'facts.db');

let db: typeof import('../src/db.js')['db'];
let facts: typeof import('../src/chess/gameFacts.js');

beforeAll(async () => {
  ({ db } = await import('../src/db.js'));
  facts = await import('../src/chess/gameFacts.js');
  db.prepare(`INSERT INTO users (id, username, password_hash, role) VALUES (1, 'player', 'x', 'user')`).run();
});
afterAll(() => {
  try { db.close(); } catch { /* ignore */ }
  rmSync(dir, { recursive: true, force: true });
});

const MATE = '1. f3 {[%clk 0:05:00]} 1... e5 {[%clk 0:04:59.1]} 2. g4 2... Qh4# 0-1';

describe('readFacts', () => {
  it('takes what Chess.com wrote in the headers', () => {
    expect(facts.readFacts(`[WhiteElo "812"]\n[BlackElo "?"]\n[CurrentPosition "8/8/8/8/8/8/8/K1k5 w - -"]\n[Termination "bob won on time"]\n\n1. e4 e5 2. Nf3 0-1`))
      .toEqual({ final_fen: '8/8/8/8/8/8/8/K1k5 w - -', move_count: 2, ending: 'time', white_rating: 812, black_rating: null });
  });
  it('replays the moves when there are no headers, without counting clocks as moves', () => {
    const f = facts.readFacts(`[White "a"]\n\n${MATE}`);
    expect(f.final_fen).toMatch(/^rnb1kbnr\/pppp1ppp\/8\/4p3\/6Pq/);
    expect(f).toMatchObject({ move_count: 2, ending: 'checkmate' });
  });
  it.each([
    ['alice won by resignation', 'resignation'], ['Game drawn by timeout vs insufficient material', 'insufficient_material'],
    ['Game drawn by repetition', 'repetition'], ['Time forfeit', 'time'], ['agreement', 'agreement'],
    ['insufficient_material', 'insufficient_material'], ['fifty_move_or_draw', 'fifty_move_or_draw'], ['Normal', null],
  ])('reads "%s"', (termination, ending) => {
    expect(facts.readFacts(`[Termination "${termination}"]\n\n1. e4 *`).ending).toBe(ending);
  });
  it('survives a PGN that makes no sense', () => {
    expect(facts.readFacts('1. e4 e4 e4 Zz9')).toMatchObject({ final_fen: null, ending: null });
  });
});

describe('ratingSeries', () => {
  it('uses the ratings of imported games, from one site, until Patzer has its own', () => {
    const add = db.prepare(`INSERT INTO games (user_id, source, external_id, pgn, white, black, result, time_class, end_time, user_color)
                            VALUES (1, ?, ?, ?, 'me', 'x', 'win', 'rapid', ?, 'white')`);
    const pgn = (elo: number) => `[WhiteElo "${elo}"]\n[BlackElo "900"]\n\n1. e4 1-0`;
    add.run('chesscom', 'a', pgn(800), '2026-12-01T10:00:00.000Z');
    add.run('chesscom', 'b', pgn(812), '2026-12-02T10:00:00.000Z');
    add.run('lichess', 'c', pgn(1500), '2026-12-03T10:00:00.000Z');
    expect(facts.ratingSeries(1).rapid.map((p) => p.r)).toEqual([800, 812]);
    expect(facts.ratingSeries(1).blitz).toEqual([]);
  });
});
