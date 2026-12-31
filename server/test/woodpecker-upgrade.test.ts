import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { Chess } from 'chess.js';

// A database that ran an earlier build of the Woodpecker branch: its tables as
// that build created them (no puzzle_started_id, no copies of the puzzles),
// and programs written the way it wrote them. Opening it with this build must
// neither throw on the missing column nor answer puzzle_not_found.
vi.setConfig({ testTimeout: 30_000 });

const dir = mkdtempSync(join(tmpdir(), 'patzer-woodpecker-upgrade-'));
process.env.DB_PATH = join(dir, 'old.db');

const old = new Database(process.env.DB_PATH);
old.exec(`
  CREATE TABLE woodpecker_programs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    source_type TEXT NOT NULL CHECK(source_type IN ('preset', 'theme', 'blunders')),
    source_params TEXT,
    puzzle_ids TEXT NOT NULL,
    total_puzzles INTEGER NOT NULL,
    target_cycles INTEGER NOT NULL DEFAULT 6 CHECK(target_cycles BETWEEN 3 AND 7),
    current_cycle INTEGER NOT NULL DEFAULT 1,
    mode TEXT NOT NULL DEFAULT 'strict' CHECK(mode IN ('strict', 'practice')),
    rest_duration_hours INTEGER NOT NULL DEFAULT 24,
    status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'paused', 'resting', 'completed', 'archived')),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    completed_at TEXT
  );
  CREATE TABLE woodpecker_cycles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    program_id INTEGER NOT NULL REFERENCES woodpecker_programs(id) ON DELETE CASCADE,
    cycle_number INTEGER NOT NULL,
    target_duration_sec INTEGER,
    actual_duration_sec INTEGER NOT NULL DEFAULT 0,
    elapsed_ms INTEGER NOT NULL DEFAULT 0,
    paused_at TEXT,
    puzzle_started_at TEXT,
    total_puzzles INTEGER NOT NULL,
    solved_puzzles INTEGER NOT NULL DEFAULT 0,
    accuracy_pct REAL NOT NULL DEFAULT 0.0,
    avg_time_per_puzzle_sec REAL NOT NULL DEFAULT 0.0,
    status TEXT NOT NULL DEFAULT 'in_progress' CHECK(status IN ('in_progress', 'paused', 'completed')),
    started_at TEXT NOT NULL DEFAULT (datetime('now')),
    completed_at TEXT,
    rest_until TEXT,
    UNIQUE(program_id, cycle_number)
  );
  CREATE TABLE woodpecker_attempts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    cycle_id INTEGER NOT NULL REFERENCES woodpecker_cycles(id) ON DELETE CASCADE,
    puzzle_id TEXT NOT NULL,
    first_try_solved INTEGER NOT NULL CHECK(first_try_solved IN (0, 1)),
    solved INTEGER NOT NULL CHECK(solved IN (0, 1)),
    mistakes_count INTEGER NOT NULL DEFAULT 0,
    time_spent_ms INTEGER NOT NULL,
    played_moves_uci TEXT,
    blunder_repeated INTEGER NOT NULL DEFAULT 0 CHECK(blunder_repeated IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(cycle_id, puzzle_id)
  );
`);
old.close();

type WoodpeckerModule = typeof import('../src/chess/woodpecker.js');
let wp: WoodpeckerModule;
let db: typeof import('../src/db.js')['db'];

/** A program as the earlier build wrote it: the ids only, cycle 1 started. */
function oldProgram(source: 'preset' | 'blunders', ids: string[]): number {
  const id = Number(db.prepare(`
    INSERT INTO woodpecker_programs (user_id, title, source_type, puzzle_ids, total_puzzles, target_cycles, mode)
    VALUES (1, 'Old', ?, ?, ?, 3, 'strict')
  `).run(source, JSON.stringify(ids), ids.length).lastInsertRowid);
  db.prepare(`INSERT INTO woodpecker_cycles (program_id, cycle_number, total_puzzles) VALUES (?, 1, ?)`).run(id, ids.length);
  return id;
}

beforeAll(async () => {
  ({ db } = await import('../src/db.js'));
  wp = await import('../src/chess/woodpecker.js');
  db.prepare(`INSERT INTO users (id, username, password_hash, role) VALUES (1, 'alice', 'x', 'user')`).run();
});

afterAll(() => {
  try { db.close(); } catch { /* ignore */ }
  rmSync(dir, { recursive: true, force: true });
});

describe('A database from an earlier build of the Woodpecker branch', () => {
  it('gets the missing column', () => {
    const cols = (db.prepare(`PRAGMA table_info(woodpecker_cycles)`).all() as { name: string }[]).map((c) => c.name);
    expect(cols).toContain('puzzle_started_id');
  });

  it('serves the puzzles of a program made without copies, and keeps the clock across a reload', async () => {
    const { allPuzzles } = await import('../src/chess/tactics.js');
    const ids = allPuzzles().slice(0, 20).map((p) => `lichess:${p.id}`);
    const progId = oldProgram('preset', ids);

    const t = Date.parse('2026-06-03T09:00:00.000Z');
    const first = wp.getNextPuzzle(1, progId, t);
    expect(first).toMatchObject({ ok: true, puzzle: { id: ids[0], has_setup_move: true } });
    expect(db.prepare(`SELECT COUNT(*) AS n FROM woodpecker_puzzles WHERE program_id = ?`).get(progId)).toEqual({ n: 20 });
    const reloaded = wp.getNextPuzzle(1, progId, t + 7_000);
    expect(reloaded.ok && reloaded.progress.puzzle_elapsed_ms).toBe(7_000);
  });

  it('goes on without a blunder whose game was deleted before the upgrade', () => {
    const games = [20, 21];
    for (const g of games) db.prepare(`INSERT INTO games (id, user_id, source, pgn) VALUES (?, 1, 'played', '1. e4 e5 *')`).run(g);
    const insert = db.prepare(`INSERT INTO puzzle_attempts (user_id, game_id, ply, fen, solution_uci, solved) VALUES (1, ?, ?, ?, ?, 0)`);
    const ids: string[] = [];
    for (let ply = 1; ply <= 20; ply++) {
      const chess = new Chess();
      for (let i = 0; i < ply % 4; i++) chess.move(chess.moves()[0]!);
      const m = chess.moves({ verbose: true })[ply % 5]!;
      ids.push(`blunder:${insert.run(games[ply % 2], ply, chess.fen(), m.from + m.to).lastInsertRowid}`);
    }
    const progId = oldProgram('blunders', ids);
    // Two puzzles done with the earlier build, one of them from game 21.
    const cycle = (db.prepare(`SELECT id FROM woodpecker_cycles WHERE program_id = ?`).get(progId) as { id: number }).id;
    for (const pid of ids.slice(0, 2)) {
      db.prepare(`INSERT INTO woodpecker_attempts (cycle_id, puzzle_id, first_try_solved, solved, time_spent_ms) VALUES (?, ?, 1, 1, 3000)`).run(cycle, pid);
    }
    db.prepare(`DELETE FROM games WHERE id = 21`).run(); // 10 of the 20 blunders go with it
    const kept = ids.filter((_, i) => (i + 1) % 2 === 0);

    let t = Date.parse('2026-06-04T09:00:00.000Z');
    const served: string[] = [];
    let last: ReturnType<WoodpeckerModule['recordWoodpeckerAttempt']> | null = null;
    while (!(last?.ok && last.cycle_completed) && served.length < 20) {
      const next = wp.getNextPuzzle(1, progId, t);
      if (!next.ok || !next.puzzle) throw new Error(`No puzzle after ${served.length}: ${JSON.stringify(next)}`);
      served.push(next.puzzle.id);
      t += 4_000;
      last = wp.recordWoodpeckerAttempt(1, progId, { puzzle_id: next.puzzle.id, outcome: 'solved', time_spent_ms: 4_000 }, t);
      expect(last.ok).toBe(true);
    }
    // The kept puzzles not done yet, in their order; the cycle ends with them.
    expect(served).toEqual(kept.filter((pid) => pid !== ids[1]));
    expect(last).toMatchObject({ ok: true, cycle_completed: true });
    const details = wp.getProgramDetails(1, progId)!;
    expect(details.total_puzzles).toBe(10);
    expect(details.cycles[0]).toMatchObject({ total_puzzles: 10, solved_puzzles: 10, accuracy_pct: 100 });
  });
});
