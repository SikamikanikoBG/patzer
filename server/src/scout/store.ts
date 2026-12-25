// Scouted players, per profile (table opponent_models, see db.ts).

import { db } from '../db.js';
import type { OpponentModel } from './model.js';
import type { Prep } from './prep.js';
import type { ScoutSite } from './fetch.js';

/** Enough for a club season of opponents; stops a script from filling the disk. */
export const MAX_MODELS_PER_USER = 40;

export type PrepStatus = 'pending' | 'running' | 'done' | 'error';

export interface ScoutSummary {
  id: number;
  site: ScoutSite;
  username: string;
  games: number;
  rating: number | null;
  prep_status: PrepStatus;
  updated_at: string;
}

interface Row {
  id: number;
  user_id: number;
  site: ScoutSite;
  username: string;
  games: number;
  model_json: string;
  prep_json: string | null;
  prep_status: PrepStatus;
  prep_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface Scouted {
  id: number;
  user_id: number;
  site: ScoutSite;
  username: string;
  games: number;
  model: OpponentModel;
  prep: Prep | null;
  prep_status: PrepStatus;
  prep_error: string | null;
  updated_at: string;
}

function parse(row: Row): Scouted | null {
  try {
    return {
      id: row.id, user_id: row.user_id, site: row.site, username: row.username, games: row.games,
      model: JSON.parse(row.model_json) as OpponentModel,
      prep: row.prep_json ? (JSON.parse(row.prep_json) as Prep) : null,
      prep_status: row.prep_status, prep_error: row.prep_error, updated_at: row.updated_at,
    };
  } catch {
    return null;
  }
}

export function countModels(userId: number): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM opponent_models WHERE user_id = ?`).get(userId) as { n: number }).n;
}

export function findModelId(userId: number, site: ScoutSite, username: string): number | null {
  const r = db.prepare(`SELECT id FROM opponent_models WHERE user_id = ? AND site = ? AND username_lc = ?`)
    .get(userId, site, username.toLowerCase()) as { id: number } | undefined;
  return r?.id ?? null;
}

/** Save a freshly built model; scouting the same player again replaces the
 *  old model and throws its preparation away (it was built on other games). */
export function upsertModel(userId: number, site: ScoutSite, username: string, model: OpponentModel): number {
  const r = db.prepare(`
    INSERT INTO opponent_models (user_id, site, username, username_lc, games, model_json)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id, site, username_lc) DO UPDATE SET
      username = excluded.username, games = excluded.games, model_json = excluded.model_json,
      prep_json = NULL, prep_status = 'pending', prep_error = NULL, updated_at = datetime('now')
    RETURNING id
  `).get(userId, site, username, username.toLowerCase(), model.games, JSON.stringify(model)) as { id: number };
  return r.id;
}

export function listModels(userId: number): ScoutSummary[] {
  const rows = db.prepare(`
    SELECT id, site, username, games, prep_status, updated_at,
           json_extract(model_json, '$.profile.rating') AS rating
    FROM opponent_models WHERE user_id = ? ORDER BY updated_at DESC, id DESC
  `).all(userId) as (Omit<ScoutSummary, 'rating'> & { rating: number | null })[];
  return rows;
}

/** A profile's own scouted player, or null (someone else's is null too). */
export function getModel(userId: number, id: number): Scouted | null {
  const row = db.prepare(`SELECT * FROM opponent_models WHERE id = ? AND user_id = ?`).get(id, userId) as Row | undefined;
  return row ? parse(row) : null;
}

/** For the background job, which works for whoever owns the row. */
export function getModelById(id: number): Scouted | null {
  const row = db.prepare(`SELECT * FROM opponent_models WHERE id = ?`).get(id) as Row | undefined;
  return row ? parse(row) : null;
}

export function deleteModel(userId: number, id: number): boolean {
  return db.prepare(`DELETE FROM opponent_models WHERE id = ? AND user_id = ?`).run(id, userId).changes > 0;
}

export function setPrepStatus(id: number, status: PrepStatus, prep: Prep | null = null, error: string | null = null): void {
  db.prepare(`
    UPDATE opponent_models
    SET prep_status = ?, prep_json = COALESCE(?, prep_json), prep_error = ?
    WHERE id = ?
  `).run(status, prep ? JSON.stringify(prep) : null, error, id);
}

export function pendingPrepIds(): number[] {
  return (db.prepare(`SELECT id FROM opponent_models WHERE prep_status = 'pending' ORDER BY updated_at`).all() as { id: number }[])
    .map((r) => r.id);
}
