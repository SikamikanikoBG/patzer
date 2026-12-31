import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Chess } from 'chess.js';

// Every test here is synchronous SQLite work and takes milliseconds alone, but
// with the whole suite running in parallel the 5 s default has been hit.
vi.setConfig({ testTimeout: 30_000 });

// Point DB_PATH at a temporary SQLite file before importing db or woodpecker modules.
const dir = mkdtempSync(join(tmpdir(), 'patzer-woodpecker-'));
process.env.DB_PATH = join(dir, 'woodpecker.db');

type WoodpeckerModule = typeof import('../src/chess/woodpecker.js');
type TacticsModule = typeof import('../src/chess/tactics.js');
type Router = { request: (path: string, init?: RequestInit) => Response | Promise<Response> };
type EngineLine = import('../src/coach/coaching.js').EngineLine;
let wp: WoodpeckerModule;
let tactics: TacticsModule;
let db: typeof import('../src/db.js')['db'];
let routes: Router;
let cookie1: string;
let cookie2: string;
// The coach's engine, scripted per test (see the coach facts tests below).
let engine: (fen: string) => EngineLine[] | null = () => null;

beforeAll(async () => {
  ({ db } = await import('../src/db.js'));
  wp = await import('../src/chess/woodpecker.js');
  tactics = await import('../src/chess/tactics.js');
  db.prepare(`
    INSERT INTO users (id, username, password_hash, role)
    VALUES (1, 'alice', 'x', 'user'), (2, 'bob', 'x', 'user')
  `).run();
  db.prepare(`
    INSERT INTO games (id, user_id, source, pgn)
    VALUES (1, 1, 'played', '1. e4 e5 *')
  `).run();
  db.prepare(`
    INSERT INTO profiles (user_id, display_name, language, audience)
    VALUES (1, 'Alice', 'en', 'beginner'), (2, 'Bob', 'en', 'beginner')
  `).run();
  routes = (await import('../src/routes/woodpecker.js')).default;
  const { createSession, SESSION_COOKIE_NAME } = await import('../src/auth/sessions.js');
  cookie1 = `${SESSION_COOKIE_NAME}=${encodeURIComponent(createSession(1))}`;
  cookie2 = `${SESSION_COOKIE_NAME}=${encodeURIComponent(createSession(2))}`;
  (await import('../src/coach/coaching.js')).setCoachEngine(async (fen) => engine(fen));
});

beforeEach(() => {
  db.prepare(`DELETE FROM woodpecker_programs`).run();
  db.prepare(`DELETE FROM puzzle_attempts`).run();
  db.prepare(`DELETE FROM tactics_attempts`).run();
});

afterAll(() => {
  try { db.close(); } catch { /* ignore */ }
  rmSync(dir, { recursive: true, force: true });
});

describe('Woodpecker presets and slicing', () => {
  it('defines all four official presets and slices the exact puzzle count with lichess: typed IDs', () => {
    expect(wp.WOODPECKER_PRESETS.map((p) => p.id)).toEqual([
      'starter-100',
      'easy-222',
      'club-300',
      'master-500',
    ]);

    for (const preset of wp.WOODPECKER_PRESETS) {
      db.prepare(`DELETE FROM woodpecker_programs`).run();
      const res = wp.createProgram(1, {
        title: preset.title,
        source_type: 'preset',
        preset_id: preset.id,
      });
      expect(res.ok).toBe(true);
      if (!res.ok) continue;
      expect(res.program.total_puzzles).toBe(preset.puzzle_count);
      expect(res.program.current_cycle).toBe(1);
      expect(res.program.status).toBe('active');
      expect(res.program.cycles[0]?.target_duration_sec).toBeNull();

      // Verify typed puzzle IDs and resolution
      const next = wp.getNextPuzzle(1, res.program.id);
      expect(next.ok).toBe(true);
      if (next.ok && next.puzzle) {
        expect(next.puzzle.id.startsWith('lichess:')).toBe(true);
        expect(next.puzzle.has_setup_move).toBe(true);
        expect(next.puzzle.rating).toBeGreaterThanOrEqual(preset.rating_min);
        expect(next.puzzle.rating).toBeLessThanOrEqual(preset.rating_max);
      }
    }
  });

  it('supports thematic slicing (source_type = theme) and validates theme keys and minimum pool size', () => {
    const badTheme = wp.createProgram(1, {
      title: 'Bad Theme',
      source_type: 'theme',
      theme: 'non_existent_theme',
      puzzle_count: 50,
    });
    expect(badTheme).toEqual({
      ok: false,
      code: 'invalid_theme',
      error: expect.any(String),
    });

    const tooNarrow = wp.createProgram(1, {
      title: 'Too Narrow',
      source_type: 'theme',
      theme: 'fork',
      rating_min: 2900,
      rating_max: 3000,
      puzzle_count: 50,
    });
    expect(tooNarrow).toEqual({
      ok: false,
      code: 'insufficient_puzzles',
      error: expect.any(String),
    });

    const validTheme = wp.createProgram(1, {
      title: 'Fork Mastery',
      source_type: 'theme',
      theme: 'fork',
      rating_min: 1000,
      rating_max: 1800,
      puzzle_count: 40,
    });
    expect(validTheme.ok).toBe(true);
    if (validTheme.ok) {
      expect(validTheme.program.total_puzzles).toBe(40);
      expect(validTheme.program.source_type).toBe('theme');
    }
  });

  it('supports personal blunders (source_type = blunders), rejects < 20 blunders, and clamps when 20 <= count < requested', () => {
    // Seed 15 blunders -> should reject with insufficient_blunders
    const insertBlunder = db.prepare(`
      INSERT INTO puzzle_attempts (user_id, game_id, ply, fen, solution_uci, solved)
      VALUES (?, 1, ?, 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1', 'e7e5', 0)
    `);
    for (let i = 1; i <= 15; i++) insertBlunder.run(1, i);

    const tooFew = wp.createProgram(1, {
      title: 'My Blunders',
      source_type: 'blunders',
      puzzle_count: 50,
    });
    expect(tooFew).toEqual({
      ok: false,
      code: 'insufficient_blunders',
      error: expect.any(String),
    });

    // Seed 10 more blunders (total 25) and request 50 -> clamps total_puzzles to 25
    for (let i = 16; i <= 25; i++) insertBlunder.run(1, i);

    const clamped = wp.createProgram(1, {
      title: 'My Blunders 25',
      source_type: 'blunders',
      puzzle_count: 50,
    });
    expect(clamped.ok).toBe(true);
    if (!clamped.ok) return;
    expect(clamped.program.total_puzzles).toBe(25);

    const next = wp.getNextPuzzle(1, clamped.program.id);
    expect(next.ok).toBe(true);
    if (next.ok && next.puzzle) {
      expect(next.puzzle.id.startsWith('blunder:')).toBe(true);
      expect(next.puzzle.has_setup_move).toBe(false);
      expect(next.puzzle.rating).toBeNull();
      expect(next.puzzle.moves).toEqual(['e7e5']);
    }
  });
});

describe('Deterministic puzzle freezing, cycle halving, rest intervals, and timing', () => {
  it('freezes the exact ordered puzzle sequence across all cycles and halves target durations with a 300s floor', () => {
    expect(wp.nextCycleTargetDuration(1, 2000, null)).toBe(1000);
    expect(wp.nextCycleTargetDuration(2, 950, 1000)).toBe(500);
    expect(wp.nextCycleTargetDuration(3, 480, 500)).toBe(300);
    expect(wp.nextCycleTargetDuration(4, 290, 300)).toBe(300);

    const created = wp.createProgram(1, {
      title: 'Freeze & Cycle Test',
      source_type: 'theme',
      theme: 'pin',
      rating_min: 1000,
      rating_max: 1800,
      puzzle_count: 20,
      target_cycles: 3,
      mode: 'strict',
      rest_duration_hours: 24,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const progId = created.program.id;
    const cycle1Order: string[] = [];
    let fakeNow = Date.parse('2026-05-01T10:00:00.000Z');

    // Solve all 20 puzzles in Cycle 1, taking 100s each (total 2000s)
    for (let i = 0; i < 20; i++) {
      const next = wp.getNextPuzzle(1, progId, fakeNow);
      expect(next.ok).toBe(true);
      if (!next.ok || !next.puzzle) throw new Error('Expected puzzle');
      cycle1Order.push(next.puzzle.id);

      fakeNow += 100_000; // +100 seconds
      const att = wp.recordWoodpeckerAttempt(
        1,
        progId,
        {
          puzzle_id: next.puzzle.id,
          outcome: i === 0 ? 'failed' : 'solved', // Miss the very first puzzle in Cycle 1
          time_spent_ms: 100_000,
          played_moves: next.puzzle.moves,
        },
        fakeNow,
      );
      expect(att.ok).toBe(true);
      if (att.ok && i === 19) {
        expect(att.cycle_completed).toBe(true);
        expect(att.program_completed).toBe(false);
        expect(att.next_cycle_number).toBe(2);
        // Cycle 1 -> Cycle 2 rest interval MUST be 2 * R = 48 hours
        const expectedRestIso = new Date(fakeNow + 48 * 3600 * 1000).toISOString();
        expect(att.rest_until).toBe(expectedRestIso);
      }
    }

    // Program is now resting; getNextPuzzle returns 409
    const whileResting = wp.getNextPuzzle(1, progId, fakeNow);
    expect(whileResting).toEqual({
      ok: false,
      status: 409,
      code: 'cycle_not_active',
      error: expect.any(String),
    });

    // Skip rest period to start Cycle 2
    const skipped = wp.skipRestPeriod(1, progId);
    expect(skipped).toEqual({ ok: true, current_cycle: 2, status: 'active' });

    const detailsAfterC1 = wp.getProgramDetails(1, progId)!;
    const c2 = detailsAfterC1.cycles.find((c) => c.cycle_number === 2)!;
    // Cycle 1 took 2000s, so Cycle 2 target is ceil(2000 / 2) = 1000s
    expect(c2.target_duration_sec).toBe(1000);

    // Play Cycle 2 in identical frozen order, taking 25s per puzzle (total 500s -> 4.0x speedup over 2000s)
    const cycle2Order: string[] = [];
    for (let i = 0; i < 20; i++) {
      const next = wp.getNextPuzzle(1, progId, fakeNow);
      if (!next.ok || !next.puzzle) throw new Error('Expected puzzle in C2');
      cycle2Order.push(next.puzzle.id);

      fakeNow += 25_000;
      const att = wp.recordWoodpeckerAttempt(
        1,
        progId,
        {
          puzzle_id: next.puzzle.id,
          outcome: i === 0 ? 'failed' : 'solved', // Miss puzzle 0 again so it becomes a stubborn puzzle!
          time_spent_ms: 25_000,
        },
        fakeNow,
      );
      expect(att.ok).toBe(true);
      if (att.ok && i === 19) {
        expect(att.cycle_completed).toBe(true);
        // Cycle 2 -> Cycle 3 rest interval MUST be 1 * R = 24 hours
        const expectedRest2Iso = new Date(fakeNow + 24 * 3600 * 1000).toISOString();
        expect(att.rest_until).toBe(expectedRest2Iso);
      }
    }

    expect(cycle2Order).toEqual(cycle1Order);

    // Skip rest and finish Cycle 3 with 100% accuracy and 20s per puzzle (total 400s -> 5.0x speedup)
    wp.skipRestPeriod(1, progId);
    const cycle3Order: string[] = [];
    for (let i = 0; i < 20; i++) {
      const next = wp.getNextPuzzle(1, progId, fakeNow);
      if (!next.ok || !next.puzzle) throw new Error('Expected puzzle in C3');
      cycle3Order.push(next.puzzle.id);
      fakeNow += 20_000;
      const att = wp.recordWoodpeckerAttempt(
        1,
        progId,
        {
          puzzle_id: next.puzzle.id,
          outcome: 'solved',
          time_spent_ms: 20_000,
        },
        fakeNow,
      );
      if (att.ok && i === 19) {
        expect(att.cycle_completed).toBe(true);
        expect(att.program_completed).toBe(true);
      }
    }

    expect(cycle3Order).toEqual(cycle1Order);

    // Verify summary analytics and stubborn puzzle detection
    const summary = wp.getProgramSummaryAnalytics(1, progId)!;
    expect(summary.speedup_factor).toBe(5); // 2000s / 400s = 5.0x
    expect(summary.accuracy_delta_pct).toBe(5); // 95% -> 100% = +5%
    expect(summary.stubborn_puzzles).toHaveLength(1);
    expect(summary.stubborn_puzzles[0]?.puzzle_id).toBe(cycle1Order[0]);
    expect(summary.stubborn_puzzles[0]?.failed_in_cycles).toEqual([1, 2]);

    // Verify achievements unlocked
    const ach = wp.woodpeckerAchievementStats(1);
    expect(ach).toEqual({
      finishedProgram: true,
      patternMachine: true,
      subconsciousInstinct: true,
    });
  });

  it('enforces server-authoritative clock, 10-minute cap, and re-stamps puzzle_started_at on retry_mistake in Practice Mode', () => {
    const created = wp.createProgram(1, {
      title: 'Practice Clock Test',
      source_type: 'theme',
      theme: 'mate',
      rating_min: 1000,
      rating_max: 1600,
      puzzle_count: 20,
      mode: 'practice',
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const progId = created.program.id;

    let t = Date.parse('2026-05-02T12:00:00.000Z');
    const first = wp.getNextPuzzle(1, progId, t);
    if (!first.ok || !first.puzzle) throw new Error('Expected puzzle');
    const pid = first.puzzle.id;

    // 1. After 10 seconds, user makes a mistake in Practice Mode (retry_mistake)
    // Client lies and sends 50ms, server must record 10,000ms AND re-stamp puzzle_started_at = t + 10_000
    t += 10_000;
    const retry1 = wp.recordWoodpeckerAttempt(
      1,
      progId,
      { puzzle_id: pid, outcome: 'retry_mistake', time_spent_ms: 50 },
      t,
    );
    expect(retry1.ok).toBe(true);
    if (retry1.ok) {
      expect(retry1.elapsed_ms).toBe(10_000);
    }

    // 2. Without calling getNextPuzzle, 5 seconds later user makes another mistake
    // Because puzzle_started_at was re-stamped at t, server adds ONLY 5,000ms (total 15,000ms), NOT 15,000ms again!
    t += 5_000;
    const retry2 = wp.recordWoodpeckerAttempt(
      1,
      progId,
      { puzzle_id: pid, outcome: 'retry_mistake', time_spent_ms: 5000 },
      t,
    );
    expect(retry2.ok).toBe(true);
    if (retry2.ok) {
      expect(retry2.elapsed_ms).toBe(15_000);
    }

    // 3. User goes to lunch for 2 hours without pausing, then solves the puzzle.
    // Server must cap the single attempt delta at MAX_ATTEMPT_MS (600,000ms = 10 minutes).
    t += 2 * 3600 * 1000;
    const solvedAfterRetry = wp.recordWoodpeckerAttempt(
      1,
      progId,
      { puzzle_id: pid, outcome: 'solved', time_spent_ms: 1000 },
      t,
    );
    expect(solvedAfterRetry.ok).toBe(true);
    if (solvedAfterRetry.ok) {
      expect(solvedAfterRetry.elapsed_ms).toBe(15_000 + 600_000);
    }

    // 4. Verify Practice Mode accuracy: even though puzzle was eventually solved (solved = 1),
    // first_try_solved MUST remain 0 and mistakes_count MUST be 2.
    const details = wp.getProgramDetails(1, progId)!;
    expect(details.cycles[0]?.solved_puzzles).toBe(0);
    expect(details.cycles[0]?.accuracy_pct).toBe(0);
    expect(details.cycles[0]?.puzzle_started_at).toBeNull();
  });

  it('persists pause and resume across session breaks without counting paused time', () => {
    const created = wp.createProgram(1, {
      title: 'Pause Test',
      source_type: 'preset',
      preset_id: 'starter-100',
    });
    if (!created.ok) throw new Error('Expected program');
    const progId = created.program.id;

    let t = Date.parse('2026-05-03T08:00:00.000Z');
    const p1 = wp.getNextPuzzle(1, progId, t);
    expect(p1.ok).toBe(true);

    // Think for 12 seconds, then pause
    t += 12_000;
    const paused = wp.pauseSession(1, progId, t);
    expect(paused).toEqual({ ok: true, status: 'paused', elapsed_ms: 12_000 });

    const detailsPaused = wp.getProgramDetails(1, progId)!;
    expect(detailsPaused.status).toBe('paused');
    expect(detailsPaused.cycles[0]?.status).toBe('paused');

    // Stay paused for 1 hour -> should NOT add to elapsed_ms
    t += 3600_000;
    const resumed = wp.resumeSession(1, progId, t);
    expect(resumed).toEqual({ ok: true, status: 'in_progress' });

    // Think for 8 more seconds and solve -> total elapsed_ms should be 12_000 + 8_000 = 20_000
    t += 8_000;
    if (!p1.ok || !p1.puzzle) throw new Error('Expected puzzle');
    const att = wp.recordWoodpeckerAttempt(
      1,
      progId,
      { puzzle_id: p1.puzzle.id, outcome: 'solved', time_spent_ms: 8000 },
      t,
    );
    expect(att.ok).toBe(true);
    if (att.ok) {
      expect(att.elapsed_ms).toBe(20_000);
    }
  });
});

describe('A frozen set', () => {
  it('keeps a blunder program going when one of its games is deleted in the middle of a cycle', async () => {
    // 20 blunders, 4 from each of games 10..14; the newest come first in the set.
    const insertGame = db.prepare(`INSERT OR IGNORE INTO games (id, user_id, source, pgn) VALUES (?, 1, 'played', '1. e4 e5 *')`);
    const insertBlunder = db.prepare(`
      INSERT INTO puzzle_attempts (user_id, game_id, ply, fen, solution_uci, solved)
      VALUES (1, ?, ?, ?, ?, 0)
    `);
    // A different position for each ply, so a copy from the wrong row would show.
    const positions = new Map<number, { fen: string; solution: string }>();
    for (let g = 10; g <= 14; g++) {
      insertGame.run(g);
      for (let ply = 1; ply <= 4; ply++) {
        const chess = new Chess();
        const line = ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'g8f6', 'd2d3', 'f8c5'].slice(0, ply);
        for (const m of line) chess.move({ from: m.slice(0, 2), to: m.slice(2, 4) });
        const solution = chess.moves({ verbose: true })[g - 10]!;
        const id = Number(insertBlunder.run(g, ply, chess.fen(), solution.from + solution.to).lastInsertRowid);
        positions.set(id, { fen: chess.fen(), solution: solution.from + solution.to });
      }
    }
    const created = wp.createProgram(1, { title: 'Mine', source_type: 'blunders', puzzle_count: 20, mode: 'strict' });
    if (!created.ok) throw new Error('Expected blunder program');
    const progId = created.program.id;
    const order = JSON.parse((db.prepare(`SELECT puzzle_ids FROM woodpecker_programs WHERE id = ?`).get(progId) as { puzzle_ids: string }).puzzle_ids) as string[];
    const gameOf = (pid: string) => (db.prepare(`SELECT game_id FROM puzzle_attempts WHERE id = ?`).get(Number(pid.slice(8))) as { game_id: number }).game_id;

    // Solve the first 6, then delete the game the 7th puzzle comes from, as
    // the Delete button does. The game also has the 5th, missed in this cycle.
    const doomed = gameOf(order[6]!);
    expect(gameOf(order[4]!)).toBe(doomed);
    const missed = order[4]!;
    const wrongAt = (pid: string) => {
      const chess = new Chess(positions.get(Number(pid.slice(8)))!.fen);
      const solution = positions.get(Number(pid.slice(8)))!.solution;
      const m = chess.moves({ verbose: true }).find((mv) => mv.from + mv.to !== solution)!;
      return { uci: m.from + m.to, san: m.san };
    };
    const wrong = wrongAt(missed);
    let t = Date.parse('2026-06-01T09:00:00.000Z');
    const solveUpTo = (end: number, miss: string | null) => {
      for (let i = 0; i < end; i++) {
        const next = wp.getNextPuzzle(1, progId, t);
        if (!next.ok || !next.puzzle) throw new Error(`Expected puzzle ${i}`);
        expect(next.puzzle.id).toBe(order[i]);
        t += 5_000;
        const failed = next.puzzle.id === miss;
        const att = wp.recordWoodpeckerAttempt(1, progId, {
          puzzle_id: next.puzzle.id, outcome: failed ? 'failed' : 'solved', time_spent_ms: 5_000,
          played_moves: failed ? [wrong.uci] : next.puzzle.moves,
        }, t);
        expect(att.ok).toBe(true);
      }
    };
    solveUpTo(6, missed);
    const games = (await import('../src/routes/games.js')).default as unknown as Router;
    const del = await games.request(`/${doomed}`, { method: 'DELETE', headers: { Cookie: cookie1 } });
    expect(del.status).toBe(200);
    expect(db.prepare(`SELECT COUNT(*) AS n FROM puzzle_attempts WHERE game_id = ?`).get(doomed)).toEqual({ n: 0 });

    // The rest of the cycle is served from the program's copy, in the same order.
    for (let i = 6; i < 20; i++) {
      const next = wp.getNextPuzzle(1, progId, t);
      expect(next.ok).toBe(true);
      if (!next.ok || !next.puzzle) throw new Error(`Expected puzzle ${i}`);
      expect(next.puzzle.id).toBe(order[i]);
      const original = positions.get(Number(order[i]!.slice(8)))!;
      expect(next.puzzle).toMatchObject({ fen: original.fen, moves: [original.solution], has_setup_move: false });
      t += 5_000;
      const att = wp.recordWoodpeckerAttempt(1, progId, { puzzle_id: next.puzzle.id, outcome: 'solved', time_spent_ms: 5_000 }, t);
      expect(att.ok).toBe(true);
      if (att.ok) expect(att.cycle_completed).toBe(i === 19);
    }

    // Cycle 2 has all 20 again. Missing the puzzle from the deleted game a
    // second time makes it stubborn, and its recorded move can still be explained.
    expect(wp.skipRestPeriod(1, progId)).toMatchObject({ ok: true, current_cycle: 2 });
    expect(wp.getProgramDetails(1, progId)!.cycles[1]).toMatchObject({ cycle_number: 2, total_puzzles: 20 });
    solveUpTo(5, missed);
    const summary = wp.getProgramSummaryAnalytics(1, progId)!;
    expect(summary.stubborn_puzzles.map((p) => p.puzzle_id)).toEqual([missed]);
    expect(summary.stubborn_puzzles[0]).toMatchObject({
      fen: positions.get(Number(missed.slice(8)))!.fen,
      failed_in_cycles: [1, 2],
      mistake: { uci: wrong.uci, san: wrong.san, cycle_number: 2 },
    });
    expect(wp.recordedMistake(1, progId, missed)).toMatchObject({ uci: wrong.uci, fen: positions.get(Number(missed.slice(8)))!.fen });
  });

  it('keeps the clock of a puzzle across a reload, and starts the next one fresh', () => {
    const created = wp.createProgram(1, { title: 'Reload', source_type: 'preset', preset_id: 'starter-100', mode: 'strict' });
    if (!created.ok) throw new Error('Expected program');
    const progId = created.program.id;

    let t = Date.parse('2026-06-02T09:00:00.000Z');
    const served = wp.getNextPuzzle(1, progId, t);
    if (!served.ok || !served.puzzle) throw new Error('Expected puzzle');
    expect(served.progress.puzzle_elapsed_ms).toBe(0);

    // 30 s in, the page is reloaded: the same puzzle, and the 30 s are kept.
    t += 30_000;
    const reloaded = wp.getNextPuzzle(1, progId, t);
    if (!reloaded.ok || !reloaded.puzzle) throw new Error('Expected puzzle');
    expect(reloaded.puzzle.id).toBe(served.puzzle.id);
    expect(reloaded.progress.puzzle_elapsed_ms).toBe(30_000);

    t += 10_000;
    const solved = wp.recordWoodpeckerAttempt(1, progId, { puzzle_id: served.puzzle.id, outcome: 'solved', time_spent_ms: 10_000 }, t);
    expect(solved.ok && solved.elapsed_ms).toBe(40_000);

    // The next puzzle's clock starts when it is served, not when the last one did.
    t += 20_000;
    const second = wp.getNextPuzzle(1, progId, t);
    if (!second.ok || !second.puzzle) throw new Error('Expected puzzle');
    expect(second.puzzle.id).not.toBe(served.puzzle.id);
    expect(second.progress.puzzle_elapsed_ms).toBe(0);
    t += 5_000;
    const fast = wp.recordWoodpeckerAttempt(1, progId, { puzzle_id: second.puzzle.id, outcome: 'solved', time_spent_ms: 5_000 }, t);
    expect(fast.ok && fast.elapsed_ms).toBe(45_000);

    // A tab left open overnight still counts at most 10 minutes for the puzzle.
    const third = wp.getNextPuzzle(1, progId, t);
    if (!third.ok || !third.puzzle) throw new Error('Expected puzzle');
    t += 12 * 3600_000;
    const stale = wp.getNextPuzzle(1, progId, t);
    expect(stale.ok && stale.progress.puzzle_elapsed_ms).toBe(600_000);
    const late = wp.recordWoodpeckerAttempt(1, progId, { puzzle_id: third.puzzle.id, outcome: 'solved', time_spent_ms: 1_000 }, t);
    expect(late.ok && late.elapsed_ms).toBe(45_000 + 600_000);
  });
});

describe('Isolation, limits, and rating/queue decoupling', () => {
  it('enforces max 3 active programs per user, supports archive/delete, and isolates profiles', () => {
    for (let i = 1; i <= 3; i++) {
      const r = wp.createProgram(1, {
        title: `Prog ${i}`,
        source_type: 'preset',
        preset_id: 'starter-100',
      });
      expect(r.ok).toBe(true);
    }

    const fourth = wp.createProgram(1, {
      title: 'Prog 4',
      source_type: 'preset',
      preset_id: 'starter-100',
    });
    expect(fourth).toEqual({
      ok: false,
      code: 'program_limit_reached',
      error: expect.any(String),
    });

    const list1 = wp.listPrograms(1);
    const firstId = list1[0]!.id;

    // User 2 cannot access, pause, archive, or delete User 1's program
    expect(wp.getProgramDetails(2, firstId)).toBeNull();
    expect(wp.pauseSession(2, firstId)).toEqual({
      ok: false,
      status: 404,
      code: 'not_found',
      error: expect.any(String),
    });
    expect(wp.archiveProgram(2, firstId)).toBe(false);
    expect(wp.deleteProgram(2, firstId)).toBe(false);

    // Archiving frees up a slot for User 1
    expect(wp.archiveProgram(1, firstId)).toBe(true);
    const fourthRetry = wp.createProgram(1, {
      title: 'Prog 4 After Archive',
      source_type: 'preset',
      preset_id: 'starter-100',
    });
    expect(fourthRetry.ok).toBe(true);
  });

  it('never modifies tactics_attempts (Glicko rating) or puzzle_attempts (blunder queue) when drilling', () => {
    // Seed 20 blunders for User 1
    const insertBlunder = db.prepare(`
      INSERT INTO puzzle_attempts (user_id, game_id, ply, fen, solution_uci, solved, due_on)
      VALUES (1, 1, ?, 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1', 'e7e5', 0, '2026-05-01')
    `);
    for (let i = 1; i <= 20; i++) insertBlunder.run(i);

    const ratingBefore = tactics.statsOf(1);
    const prog = wp.createProgram(1, {
      title: 'Blunder Decoupling Check',
      source_type: 'blunders',
      puzzle_count: 20,
    });
    if (!prog.ok) throw new Error('Expected blunder program');

    const next = wp.getNextPuzzle(1, prog.program.id);
    if (!next.ok || !next.puzzle) throw new Error('Expected blunder puzzle');

    wp.recordWoodpeckerAttempt(1, prog.program.id, {
      puzzle_id: next.puzzle.id,
      outcome: 'solved',
      time_spent_ms: 4000,
    });

    // Global tactics rating and tactics_attempts table must remain untouched
    expect(tactics.statsOf(1)).toEqual(ratingBefore);
    const tacticsCount = (db.prepare(`SELECT COUNT(*) AS n FROM tactics_attempts WHERE user_id = 1`).get() as { n: number }).n;
    expect(tacticsCount).toBe(0);

    // Original puzzle_attempts rows must still have solved = 0 and due_on = '2026-05-01'
    const blunderRows = db.prepare(`SELECT solved, due_on FROM puzzle_attempts WHERE user_id = 1`).all() as { solved: number; due_on: string }[];
    expect(blunderRows).toHaveLength(20);
    for (const r of blunderRows) {
      expect(r.solved).toBe(0);
      expect(r.due_on).toBe('2026-05-01');
    }
  });
});

describe('Coach facts for stubborn puzzles', () => {
  type Puzzle = import('../src/chess/woodpecker.js').WoodpeckerPuzzlePayload;
  const uciOf = (m: { from: string; to: string; promotion?: string }) => m.from + m.to + (m.promotion ?? '');

  /** A strict program, its first puzzle, and a legal wrong move at the player's first turn. */
  function strictProgramWithWrongMove() {
    const created = wp.createProgram(1, { title: 'Coach', source_type: 'preset', preset_id: 'starter-100', mode: 'strict' });
    if (!created.ok) throw new Error('Expected program');
    const next = wp.getNextPuzzle(1, created.program.id);
    if (!next.ok || !next.puzzle) throw new Error('Expected puzzle');
    const puzzle = next.puzzle as Puzzle;
    const board = new Chess(puzzle.fen);
    const setup = board.move({ from: puzzle.moves[0]!.slice(0, 2), to: puzzle.moves[0]!.slice(2, 4), promotion: puzzle.moves[0]!.slice(4) || undefined });
    const fen = board.fen();
    const solution = puzzle.moves[1]!;
    const wrong = board.moves({ verbose: true }).find((m) => uciOf(m) !== solution && !m.san.includes('#'));
    if (!wrong) throw new Error('Expected a wrong move');
    return { programId: created.program.id, puzzle, fen, setupSan: setup.san, solution, wrong: uciOf(wrong), wrongSan: wrong.san };
  }

  /** The engine says the solution wins 4 pawns and anything else gives it all back. */
  function scriptEngine(before: string, solution: string) {
    engine = (fen) => {
      if (fen === before) return [{ cp: 400, mate: null, pv: [solution] }];
      const reply = new Chess(fen).moves({ verbose: true })[0];
      return reply ? [{ cp: 0, mate: null, pv: [uciOf(reply)] }] : [];
    };
  }

  const getMistake = (programId: number, puzzleId: string, cookie = cookie1) =>
    routes.request(`/programs/${programId}/mistake?puzzle_id=${encodeURIComponent(puzzleId)}`, { headers: { Cookie: cookie } });

  it('finds the first wrong move the board recorded, retries included', () => {
    const puzzle: Puzzle = {
      id: 'lichess:test', has_setup_move: true, rating: 1500, themes: [],
      // 1. e4 (setup) e5 2. Nf3 Nc6 3. Bb5
      fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
      moves: ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1b5'],
    };
    expect(wp.firstWrongMove(puzzle, ['e7e5'])).toBeNull();
    expect(wp.firstWrongMove(puzzle, ['d7d5'])).toEqual({ index: 1, uci: 'd7d5' });
    // Practice mode: the wrong move, then the right one at the same spot.
    expect(wp.firstWrongMove(puzzle, ['d7d5', 'e7e5', 'b8c6'])).toEqual({ index: 1, uci: 'd7d5' });
    expect(wp.firstWrongMove(puzzle, ['e7e5', 'g8f6'])).toEqual({ index: 3, uci: 'g8f6' });
    expect(wp.firstWrongMove(puzzle, [])).toBeNull();

    // A queen promotion sent without its letter is the right move, as on the board.
    const promo: Puzzle = { id: 'blunder:1', has_setup_move: false, rating: null, themes: [], fen: '8/P6k/8/8/8/8/8/K7 w - - 0 1', moves: ['a7a8q'] };
    expect(wp.firstWrongMove(promo, ['a7a8'])).toBeNull();
    expect(wp.firstWrongMove(promo, ['a7a8n'])).toEqual({ index: 0, uci: 'a7a8n' });
  });

  it('sends the coach the move the player really played, judged by the engine', async () => {
    const { programId, puzzle, fen, setupSan, solution, wrong, wrongSan } = strictProgramWithWrongMove();
    wp.recordWoodpeckerAttempt(1, programId, { puzzle_id: puzzle.id, outcome: 'failed', time_spent_ms: 4000, played_moves: [wrong] });
    scriptEngine(fen, solution);

    const res = await getMistake(programId, puzzle.id);
    expect(res.status).toBe(200);
    const body = await res.json() as { cycle_number: number; explain: Record<string, unknown> };
    const solutionSan = new Chess(fen).move({ from: solution.slice(0, 2), to: solution.slice(2, 4), promotion: solution.slice(4) || undefined }).san;
    expect(body.cycle_number).toBe(1);
    expect(body.explain).toMatchObject({
      fen,
      played_san: wrongSan,
      best_san: solutionSan,
      previous: { san: setupSan },
      user_perspective: true,
    });
    // Not the invented "best, no loss": the wrong move threw the win away.
    expect(['inaccuracy', 'mistake', 'blunder', 'miss']).toContain(body.explain.classification);
    expect(body.explain.cp_loss).toBeGreaterThan(0);
    expect(body.explain.played_san).not.toBe(body.explain.best_san);
  });

  it('has nothing to say without a recorded wrong move, for someone else, or without an engine', async () => {
    const { programId, puzzle, fen, solution, wrong } = strictProgramWithWrongMove();
    scriptEngine(fen, solution);

    // Never missed yet.
    expect((await getMistake(programId, puzzle.id)).status).toBe(404);
    // Solved first time: still nothing.
    wp.recordWoodpeckerAttempt(1, programId, { puzzle_id: puzzle.id, outcome: 'solved', time_spent_ms: 4000, played_moves: [solution] });
    const none = await getMistake(programId, puzzle.id);
    expect(none.status).toBe(404);
    expect(await none.json()).toMatchObject({ code: 'no_mistake' });

    // A missed attempt in a later cycle, written directly: cycle 2 of the same program.
    const cycleId = Number(db.prepare(`
      INSERT INTO woodpecker_cycles (program_id, cycle_number, total_puzzles, status) VALUES (?, 2, 100, 'completed')
    `).run(programId).lastInsertRowid);
    db.prepare(`
      INSERT INTO woodpecker_attempts (cycle_id, puzzle_id, first_try_solved, solved, mistakes_count, time_spent_ms, played_moves_uci)
      VALUES (?, ?, 0, 0, 1, 3000, ?)
    `).run(cycleId, puzzle.id, JSON.stringify([wrong]));
    expect((await getMistake(programId, puzzle.id)).status).toBe(200);

    // Another user's program.
    const other = await getMistake(programId, puzzle.id, cookie2);
    expect(other.status).toBe(404);
    expect(await other.json()).toMatchObject({ code: 'not_found' });

    // No engine: say so instead of guessing.
    engine = () => null;
    const down = await getMistake(programId, puzzle.id);
    expect(down.status).toBe(503);
    expect(await down.json()).toMatchObject({ code: 'engine_unavailable' });
  });

  it('lists the recorded mistake with each stubborn puzzle, and none when no move was recorded', () => {
    const { programId, puzzle, wrong, wrongSan } = strictProgramWithWrongMove();
    const ids = (db.prepare(`SELECT puzzle_ids FROM woodpecker_programs WHERE id = ?`).get(programId) as { puzzle_ids: string }).puzzle_ids;
    const silent = (JSON.parse(ids) as string[]).find((id) => id !== puzzle.id)!;
    const cycle1 = (db.prepare(`SELECT id FROM woodpecker_cycles WHERE program_id = ? AND cycle_number = 1`).get(programId) as { id: number }).id;
    const cycle2 = Number(db.prepare(`
      INSERT INTO woodpecker_cycles (program_id, cycle_number, total_puzzles, status) VALUES (?, 2, 100, 'completed')
    `).run(programId).lastInsertRowid);
    const miss = db.prepare(`
      INSERT INTO woodpecker_attempts (cycle_id, puzzle_id, first_try_solved, solved, mistakes_count, time_spent_ms, played_moves_uci)
      VALUES (?, ?, 0, 0, 1, 3000, ?)
    `);
    for (const cycle of [cycle1, cycle2]) {
      miss.run(cycle, puzzle.id, JSON.stringify([wrong]));
      miss.run(cycle, silent, null);
    }

    const summary = wp.getProgramSummaryAnalytics(1, programId)!;
    const byId = new Map(summary.stubborn_puzzles.map((p) => [p.puzzle_id, p]));
    expect(byId.get(puzzle.id)?.mistake).toEqual({ uci: wrong, san: wrongSan, cycle_number: 2 });
    expect(byId.get(silent)?.failed_in_cycles).toEqual([1, 2]);
    expect(byId.get(silent)?.mistake).toBeNull();
  });
});

describe('Woodpecker achievements', () => {
  function completedProgram(cycles: { seconds: number; accuracy: number }[]) {
    const id = Number(db.prepare(`
      INSERT INTO woodpecker_programs (user_id, title, source_type, puzzle_ids, total_puzzles, target_cycles, current_cycle, status, completed_at)
      VALUES (1, 'Done', 'preset', '[]', 100, ?, ?, 'completed', datetime('now'))
    `).run(cycles.length, cycles.length).lastInsertRowid);
    const insert = db.prepare(`
      INSERT INTO woodpecker_cycles (program_id, cycle_number, actual_duration_sec, total_puzzles, accuracy_pct, status)
      VALUES (?, ?, ?, 100, ?, 'completed')
    `);
    cycles.forEach((c, i) => insert.run(id, i + 1, c.seconds, c.accuracy));
  }

  it('does not give Subconscious Instinct for speed alone', () => {
    // 4.5x faster, but a slow first cycle and a rushed last one at 80%.
    completedProgram([{ seconds: 1800, accuracy: 60 }, { seconds: 900, accuracy: 70 }, { seconds: 400, accuracy: 80 }]);
    expect(wp.woodpeckerAchievementStats(1)).toEqual({ finishedProgram: true, patternMachine: false, subconsciousInstinct: false });
  });

  it('gives it when the fast final cycle is also solved', () => {
    completedProgram([{ seconds: 1800, accuracy: 60 }, { seconds: 900, accuracy: 85 }, { seconds: 400, accuracy: 96 }]);
    expect(wp.woodpeckerAchievementStats(1)).toEqual({ finishedProgram: true, patternMachine: true, subconsciousInstinct: true });
  });

  it('does not give it to an accurate final cycle that is not 3x faster', () => {
    completedProgram([{ seconds: 1000, accuracy: 60 }, { seconds: 600, accuracy: 85 }, { seconds: 400, accuracy: 96 }]);
    expect(wp.woodpeckerAchievementStats(1)).toEqual({ finishedProgram: true, patternMachine: true, subconsciousInstinct: false });
  });
});
