// Analyses running right now, keyed by game. Every path that analyzes a stored
// game goes through runAnalysisJob — the Analyze button, the Chess.com
// background sync and the end-of-game analysis — so:
//   - the UI can show a run it did not start itself (the game list's
//     "Analyzing…" badge, the progress bar, Analyze locked), and
//   - a second request for the same game joins the run in flight instead of
//     starting another engine on the same PGN, provided that run is at least
//     as deep as the request. A shallower run is waited out, then the request
//     runs at its own depth.
// In memory only: a run does not outlive the process, and neither does its entry.

import type { AnalysisResult } from './types.js';

export interface AnalysisJobProgress {
  done: number;
  total: number;
  percent: number;
}

export interface AnalysisJob extends AnalysisJobProgress {
  readonly gameId: number;
  /** Owner of the game row — progress is only ever shown to them. */
  readonly userId: number;
  /** Engine depth the run analyzes at; a request for a deeper one does not join it. */
  readonly depth: number;
  readonly promise: Promise<AnalysisResult>;
}

type ProgressFn = (done: number, total: number) => void;

const jobs = new Map<number, AnalysisJob>();

export function analysisJobFor(gameId: number): AnalysisJob | undefined {
  return jobs.get(gameId);
}

/** Any run on one of this user's games (for a status request without a game). */
export function analysisJobOfUser(userId: number): AnalysisJob | undefined {
  for (const job of jobs.values()) if (job.userId === userId) return job;
  return undefined;
}

export function progressOf(job: AnalysisJob): AnalysisJobProgress {
  return { done: job.done, total: job.total, percent: job.percent };
}

/**
 * Run `run` as the analysis of `gameId` at `depth`, or join the run already
 * going for it when that one is at least `depth` deep. A shallower run does not
 * answer this request: it is waited out, and then this one starts (or joins a
 * run at least this deep that began in the meantime).
 * `run` must save the analysis before it resolves: the entry disappears when
 * it settles, and whoever sees it gone reads the game again expecting the
 * analysis to be there.
 */
export async function runAnalysisJob(
  gameId: number,
  userId: number,
  depth: number,
  run: (onProgress: ProgressFn) => Promise<AnalysisResult>,
): Promise<AnalysisResult> {
  // No await runs before the entry is set below unless a shallower run is
  // going, so a run that starts is registered synchronously, as before.
  let existing = jobs.get(gameId);
  while (existing && existing.depth < depth) {
    await existing.promise.catch(() => undefined);
    existing = jobs.get(gameId);
  }
  if (existing) return existing.promise;

  let resolve!: (r: AnalysisResult) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<AnalysisResult>((res, rej) => { resolve = res; reject = rej; });
  const job: AnalysisJob = { gameId, userId, depth, done: 0, total: 0, percent: 0, promise };
  jobs.set(gameId, job);

  const onProgress: ProgressFn = (done, total) => {
    job.done = done;
    job.total = total;
    job.percent = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
  };

  void (async () => {
    try {
      resolve(await run(onProgress));
    } catch (err) {
      reject(err);
    } finally {
      if (jobs.get(gameId) === job) jobs.delete(gameId);
    }
  })();

  return promise;
}
