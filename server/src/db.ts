import Database from 'better-sqlite3';
import { config } from './config.js';
import { widenGamesSourceCheck } from './dbMigrations.js';
import { backfillBotIds } from './chess/botRecords.js';
import { HINT_LIMITS } from './types.js';

export const db = new Database(config.dbPath);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('admin','user')),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE IF NOT EXISTS profiles (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    display_name TEXT NOT NULL,
    avatar_emoji TEXT NOT NULL DEFAULT '♟',
    language TEXT NOT NULL DEFAULT 'en',
    audience TEXT NOT NULL DEFAULT 'intermediate' CHECK(audience IN ('kid','beginner','intermediate','advanced')),
    chesscom_username TEXT,
    coach_behavior TEXT NOT NULL DEFAULT 'on_demand' CHECK(coach_behavior IN ('silent','on_demand','always_on_pedagogical')),
    tts_enabled INTEGER NOT NULL DEFAULT 0,
    tts_voice TEXT,
    tts_rate REAL NOT NULL DEFAULT 1.0,
    tts_pitch REAL NOT NULL DEFAULT 1.0,
    board_theme TEXT NOT NULL DEFAULT 'green',
    piece_set TEXT NOT NULL DEFAULT 'cburnett',
    site_theme TEXT NOT NULL DEFAULT 'dark'
  )`,
  `CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    expires_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS games (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    source TEXT NOT NULL CHECK(source IN ('chesscom','lichess','played','imported','pvp')),
    external_id TEXT,
    pgn TEXT NOT NULL,
    white TEXT,
    black TEXT,
    result TEXT,
    time_control TEXT,
    end_time TEXT,
    user_color TEXT CHECK(user_color IN ('white','black')),
    opponent_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(user_id, source, external_id)
  )`,
  `CREATE TABLE IF NOT EXISTS analyses (
    game_id INTEGER PRIMARY KEY REFERENCES games(id) ON DELETE CASCADE,
    depth INTEGER NOT NULL,
    accuracy_white REAL,
    accuracy_black REAL,
    estimated_elo_white INTEGER,
    estimated_elo_black INTEGER,
    moves_json TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE INDEX IF NOT EXISTS idx_games_user ON games(user_id, end_time DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at)`,
  `CREATE TABLE IF NOT EXISTS challenges (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    from_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    to_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    color TEXT NOT NULL CHECK(color IN ('white','black','random')),
    time_control TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','accepted','declined','cancelled','expired')),
    game_id INTEGER REFERENCES games(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE INDEX IF NOT EXISTS idx_challenges_to ON challenges(to_user_id, status)`,
  `CREATE INDEX IF NOT EXISTS idx_challenges_from ON challenges(from_user_id, status)`,
  // Per-user-per-time-class Glicko-1 rating row. Bullet/blitz/rapid/daily are
  // separate pools — a user has up to 4 rows in this table.
  `CREATE TABLE IF NOT EXISTS ratings (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    time_class TEXT NOT NULL CHECK(time_class IN ('bullet','blitz','rapid','daily')),
    rating REAL NOT NULL DEFAULT 1200,
    rd REAL NOT NULL DEFAULT 350,
    games_played INTEGER NOT NULL DEFAULT 0,
    last_played_at TEXT,
    PRIMARY KEY (user_id, time_class)
  )`,
  // Audit trail of rating changes — used by admin "mark unrated" reversal.
  `CREATE TABLE IF NOT EXISTS rating_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    time_class TEXT NOT NULL,
    rating_before REAL NOT NULL,
    rating_after REAL NOT NULL,
    rd_before REAL NOT NULL,
    rd_after REAL NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE INDEX IF NOT EXISTS idx_rating_history_user ON rating_history(user_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_rating_history_game ON rating_history(game_id)`,
];

for (const stmt of SCHEMA) db.exec(stmt);

// Idempotent migrations for existing installs
function ensureColumn(table: string, col: string, def: string) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  if (!cols.some((c) => c.name === col)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
  }
}
ensureColumn('analyses', 'estimated_elo_white', 'INTEGER');
ensureColumn('analyses', 'estimated_elo_black', 'INTEGER');
// scoring_version lets us silently re-run analyses when the classifier or
// elo curve changes. Default 1 = "pre-versioned" = stale until re-analyzed.
ensureColumn('analyses', 'scoring_version', `INTEGER NOT NULL DEFAULT 1`);
ensureColumn('profiles', 'site_theme', `TEXT NOT NULL DEFAULT 'dark'`);
ensureColumn('profiles', 'blunder_warning', `INTEGER NOT NULL DEFAULT 0`);
ensureColumn('profiles', 'coach_trace_enabled', 'INTEGER NOT NULL DEFAULT 0 CHECK(coach_trace_enabled IN (0, 1))');
ensureColumn('profiles', 'hint_mode', "TEXT NOT NULL DEFAULT 'depth' CHECK(hint_mode IN ('depth', 'time'))");
ensureColumn('profiles', 'hint_depth',
  `INTEGER NOT NULL DEFAULT ${HINT_LIMITS.defaultDepth} CHECK(hint_depth BETWEEN ${HINT_LIMITS.minDepth} AND ${HINT_LIMITS.maxDepth})`);
ensureColumn('profiles', 'hint_duration_ms',
  `INTEGER NOT NULL DEFAULT ${HINT_LIMITS.defaultMs} CHECK(hint_duration_ms BETWEEN ${HINT_LIMITS.minMs} AND ${HINT_LIMITS.maxMs})`);
// A game played from a position (Game Review → "Play from here"): the FEN it
// started from. Such games are saved but kept out of the opening tree and
// Insights — they never had an opening.
ensureColumn('games', 'start_fen', 'TEXT');
ensureColumn('games', 'live_hints_json', `TEXT NOT NULL DEFAULT '{}'`);
// Which named bot (chess/bots.ts) the game was against; NULL for the plain
// engine, a scouted clone and everything that is not a bot game. The crowns in
// Play → Bots are read from it (chess/botRecords.ts).
ensureColumn('games', 'bot_id', 'TEXT');
backfillBotIds(db);
ensureColumn('profiles', 'sound_enabled', `INTEGER NOT NULL DEFAULT 1`);
// v7.5.0 — "Living pieces" for kid profiles. When on, the board shows mood
// bubbles over the viewer's pieces (hero / stressed / guarding / sleeping)
// so kids can read the whole board emotionally rather than square by square.
// Off by default; intended to be toggled from Settings for audience='kid'.
ensureColumn('profiles', 'kid_piece_emotions', `INTEGER NOT NULL DEFAULT 0`);
// The app-wide look, a theme id from web/src/themes. Separate from site_theme,
// which is the colour scheme, and from board_theme.
ensureColumn('profiles', 'ui_theme', `TEXT NOT NULL DEFAULT 'classic'`);
// Whether the "Star on GitHub" link shows for this profile.
ensureColumn('profiles', 'show_github_star', `INTEGER NOT NULL DEFAULT 1`);
// Which synthesized sound set plays check / game-end. 'classic' is the
// original bells and stays the default so nobody's game changes sound
// under them; 'soft' swaps those two for marimba-style wooden bars.
ensureColumn('profiles', 'sound_set', `TEXT NOT NULL DEFAULT 'classic'`);
// Move / capture / castle sounds: 'classic' = the synthesized wood knocks
// (default, unchanged), 'board' = recordings of real pieces on a board.
ensureColumn('profiles', 'move_sound_set', `TEXT NOT NULL DEFAULT 'classic'`);
// Settings → Gameplay: the switches the player changed, as JSON.
ensureColumn('profiles', 'gameplay_json', `TEXT NOT NULL DEFAULT '{}'`);
// Text-to-speech service this player picked; NULL = the server's default.
ensureColumn('profiles', 'tts_service', 'TEXT');
ensureColumn('profiles', 'bio', `TEXT NOT NULL DEFAULT ''`);
ensureColumn('games', 'opponent_user_id', `INTEGER REFERENCES users(id) ON DELETE SET NULL`);
// PvP clock persistence — without these a refresh during a blitz game silently
// reset both clocks to the time control's initial. last_move_at is needed so
// the reconnecting peer doesn't get free time on their opponent's account.
ensureColumn('games', 'white_time_ms', 'INTEGER');
ensureColumn('games', 'black_time_ms', 'INTEGER');
ensureColumn('games', 'last_move_at', 'TEXT');
// Idle-expiry guard for sessions: an absolute 30-day expiry alone is too long
// for a stolen cookie. We now also reject sessions with >7 days of inactivity.
// SQLite refuses non-constant DEFAULTs on ALTER ADD COLUMN, so we add the
// column nullable and backfill existing rows to "now" — kicking everyone out
// at deploy time would be hostile for what's a transparent improvement.
ensureColumn('sessions', 'last_active_at', `TEXT`);
db.prepare(`UPDATE sessions SET last_active_at = datetime('now') WHERE last_active_at IS NULL`).run();

// v4.0.0 chess.com-parity additions: rated PvP, ECO openings, performance
// rating, prose cache. All idempotent — safe to deploy over an existing v3 DB.
ensureColumn('games', 'rated', `INTEGER NOT NULL DEFAULT 1`);
ensureColumn('games', 'time_class', `TEXT`);
ensureColumn('games', 'eco', `TEXT`);
ensureColumn('games', 'opening_name', `TEXT`);
ensureColumn('games', 'user_rating_before', `REAL`);
ensureColumn('games', 'user_rating_after', `REAL`);
ensureColumn('games', 'opponent_rating_before', `REAL`);
ensureColumn('games', 'opponent_rating_after', `REAL`);
ensureColumn('games', 'user_rd_before', `REAL`);
ensureColumn('games', 'user_rd_after', `REAL`);
ensureColumn('analyses', 'performance_white', `INTEGER`);
ensureColumn('analyses', 'performance_black', `INTEGER`);
ensureColumn('analyses', 'key_moments_json', `TEXT`);
ensureColumn('analyses', 'opening_eco', `TEXT`);
ensureColumn('analyses', 'opening_name', `TEXT`);
ensureColumn('analyses', 'phase_split_json', `TEXT`);
// Cached AI-written Game Review prose (the chess.com Game Report).
ensureColumn('analyses', 'prose_json', `TEXT`);
ensureColumn('analyses', 'prose_version', `INTEGER NOT NULL DEFAULT 0`);
ensureColumn('analyses', 'prose_lang', `TEXT`);
ensureColumn('analyses', 'prose_audience', `TEXT`);

// v6.0.0 — bookmarks + notes (per-game, per-user). Lets users star a game and
// jot personal notes. Both are user-scoped because games rows are per-user
// (one chess.com game imported by two users would have two rows already).
ensureColumn('games', 'bookmarked', `INTEGER NOT NULL DEFAULT 0`);
ensureColumn('games', 'notes', `TEXT`);

// v7.15 — Lichess import (#28). Existing installs have a CHECK on games.source
// that predates 'lichess'; widen it once. Runs after every ensureColumn on
// games so the rebuilt table keeps all of them. A failure is logged, not
// thrown: the transaction has rolled back, every game is still there, and
// only the Lichess import is unavailable until the cause is fixed.
try {
  if (widenGamesSourceCheck(db)) console.log('[db] games.source now accepts lichess');
} catch (e) {
  console.error('[db] could not widen games.source for Lichess import:', (e as Error).message);
}

// Lichess username for the game importer, next to the Chess.com one.
ensureColumn('profiles', 'lichess_username', 'TEXT');

// v6.0.0 — Tactic Trainer attempts. Each row is one user attempt at a puzzle
// extracted from one of their own blunders / missed mates.
db.exec(`CREATE TABLE IF NOT EXISTS puzzle_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  ply INTEGER NOT NULL,
  fen TEXT NOT NULL,
  solution_uci TEXT NOT NULL,
  attempted_uci TEXT,
  solved INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_puzzle_attempts_user ON puzzle_attempts(user_id, created_at DESC)`);
db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_puzzle_attempts_unique ON puzzle_attempts(user_id, game_id, ply)`);
// Review queue (chess/gamePuzzles.ts): a puzzle not solved at the first try
// comes back on `due_on`; `last_day` is the calendar day of the last try that
// counted. Older rows have neither: a failed one is simply due.
ensureColumn('puzzle_attempts', 'due_on', 'TEXT');
ensureColumn('puzzle_attempts', 'last_day', 'TEXT');

// Opening trainer — every move the user missed while practising a line, and
// when it is due in the daily review queue (see chess/openingTrainer.ts).
// `moves` is the line up to the position (space-separated SAN) so a review can
// show how you got there; `position` (EPD) is what makes two lines that reach
// the same position and expect the same move one entry. due_on is a UTC date;
// NULL means learned — out of the queue, kept for the count.
db.exec(`CREATE TABLE IF NOT EXISTS opening_misses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  line_name TEXT NOT NULL DEFAULT '',
  user_color TEXT NOT NULL CHECK(user_color IN ('white','black')),
  moves TEXT NOT NULL,
  position TEXT NOT NULL,
  expected_san TEXT NOT NULL,
  expected_uci TEXT NOT NULL,
  misses INTEGER NOT NULL DEFAULT 1,
  streak INTEGER NOT NULL DEFAULT 0,
  due_on TEXT,
  last_reviewed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(user_id, position, expected_uci)
)`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_opening_misses_due ON opening_misses(user_id, due_on)`);

// Learn section — one row per profile and lesson. The lessons themselves are
// content files in the web app (web/src/learn), so the server only knows
// their ids. `step` and `flawed` let you pick an unfinished lesson up where
// you left it (flawed = tasks solved with a mistake or a hint so far);
// `stars` is the best result (1–3), 0 while the lesson was never finished.
db.exec(`CREATE TABLE IF NOT EXISTS learn_progress (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  lesson_id TEXT NOT NULL,
  step INTEGER NOT NULL DEFAULT 0,
  flawed INTEGER NOT NULL DEFAULT 0,
  stars INTEGER NOT NULL DEFAULT 0 CHECK(stars BETWEEN 0 AND 3),
  completed_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, lesson_id)
)`);

// Tactic puzzles (Train → Puzzles): puzzles from the Lichess database that
// ship with Patzer (see chess/tactics.ts). One row per puzzle you tried —
// only the first try is rated, so `solved` and the ratings are from that try —
// and one puzzle rating per profile (Glicko-1, like the game ratings).
db.exec(`CREATE TABLE IF NOT EXISTS tactics_attempts (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  puzzle_id TEXT NOT NULL,
  solved INTEGER NOT NULL CHECK(solved IN (0, 1)),
  rating_before REAL NOT NULL,
  rating_after REAL NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, puzzle_id)
)`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_tactics_attempts_user ON tactics_attempts(user_id, created_at DESC)`);
// The puzzle of the day (Home card): the calendar day an attempt was the
// daily puzzle on. Days in a row with one make the streak.
ensureColumn('tactics_attempts', 'daily_on', 'TEXT');
db.exec(`CREATE TABLE IF NOT EXISTS tactics_ratings (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  rating REAL NOT NULL,
  rd REAL NOT NULL,
  best REAL NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
)`);

// v7.0.0 — Improvement Plan goals. Each goal is a one-week target with a kind
// (puzzles_solve / opening_play / review_games / accuracy / win_streak), a
// numeric target, and free-form metadata. Progress is computed live from
// per-kind queries rather than being incremented here.
db.exec(`CREATE TABLE IF NOT EXISTS goals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  target INTEGER NOT NULL,
  metadata TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','completed','expired')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  completes_at TEXT NOT NULL,
  completed_at TEXT
)`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_goals_user_status ON goals(user_id, status)`);

// v7.0.0 — Achievement unlocks (one row per user × achievement). Progress is
// computed live; this table is just the unlock latch + timestamp.
db.exec(`CREATE TABLE IF NOT EXISTS achievements_unlocked (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  achievement_id TEXT NOT NULL,
  unlocked_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, achievement_id)
)`);

// v7.7.0 — self-service signup + email (verification / password reset).
// `email` is nullable: admin-created and pre-7.7.0 accounts may have none.
// `email_verified` defaults to 1 so every existing account (and any account
// without an email, which has nothing to verify) is treated as verified —
// turning on "require email verification" must never lock out accounts that
// predate the feature. Self-signups that supply an email are inserted with 0.
ensureColumn('users', 'email', `TEXT`);
ensureColumn('users', 'email_verified', `INTEGER NOT NULL DEFAULT 1`);
// Case-insensitive uniqueness for emails that are present. Partial index so the
// many NULLs (admin-created accounts) don't collide with each other.
db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email
         ON users(lower(email)) WHERE email IS NOT NULL`);

// Single-use, hashed, expiring tokens for email verification and password
// reset. We store only sha256(token) — a stolen DB never yields a live link.
// kind ∈ ('verify','reset'). used_at latches single-use; expired/used rows are
// swept on startup below.
db.exec(`CREATE TABLE IF NOT EXISTS auth_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('verify','reset')),
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_auth_tokens_user ON auth_tokens(user_id, kind)`);
// Drop tokens that are spent or long expired so the table can't grow unbounded.
db.prepare(`DELETE FROM auth_tokens WHERE used_at IS NOT NULL OR expires_at < datetime('now')`).run();

// v7.15 — invite-only signup (#26). Unlike auth_tokens the code is stored as
// is, not hashed: the admin has to be able to copy the link again later, and a
// code only ever opens an ordinary account. Dates are ISO 8601 strings written
// by the server. `language` has no CHECK on purpose — every new language would
// otherwise need a table rebuild on existing installs.
db.exec(`CREATE TABLE IF NOT EXISTS invites (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  note TEXT,
  max_uses INTEGER,
  uses INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT,
  language TEXT,
  audience TEXT CHECK(audience IN ('kid','beginner','intermediate','advanced')),
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  revoked_at TEXT
)`);
// Which invite an account came from. Deleting the invite keeps the account.
ensureColumn('users', 'invite_id', 'INTEGER REFERENCES invites(id) ON DELETE SET NULL');

// v7.14.0 — a bot game in progress, so closing the tab (or a phone putting the
// browser to sleep) doesn't destroy it. Deliberately NOT a `games` row: rows in
// `games` are finished games and feed the game list, Insights, ratings and the
// analysis pipeline, none of which should see a half-played position. One row
// per user, because you can only be in one bot game at a time; starting a new
// one replaces it. Deleted the moment the game ends and lands in `games`.
db.exec(`CREATE TABLE IF NOT EXISTS live_bot_games (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  difficulty TEXT NOT NULL,
  user_color TEXT NOT NULL CHECK(user_color IN ('white','black')),
  time_control TEXT NOT NULL,
  pgn TEXT NOT NULL,
  white_time_ms INTEGER,
  black_time_ms INTEGER,
  last_move_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`);
ensureColumn('live_bot_games', 'live_hints_json', `TEXT NOT NULL DEFAULT '{}'`);
// An abandoned game is worth keeping for a while — you may well come back to it
// tomorrow — but not forever. A fortnight is long enough to be generous and
// short enough that the table stays small.
db.prepare(`DELETE FROM live_bot_games WHERE updated_at < datetime('now','-14 days')`).run();
// A game against a scouted player's clone (scout/) remembers which model it
// was, so a resumed game is still against the same player.
ensureColumn('live_bot_games', 'opponent_model_id', 'INTEGER');

// Scout: players a profile has scouted — any public Chess.com or Lichess
// account. `model_json` is the opponent model (scout/model.ts) built from
// their recent games; `prep_json` the engine preparation against it
// (scout/prep.ts), filled in by a background job. One row per player per
// profile; scouting the same player again refreshes it.
db.exec(`CREATE TABLE IF NOT EXISTS opponent_models (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  site TEXT NOT NULL CHECK(site IN ('chesscom','lichess')),
  username TEXT NOT NULL,
  username_lc TEXT NOT NULL,
  games INTEGER NOT NULL,
  model_json TEXT NOT NULL,
  prep_json TEXT,
  prep_status TEXT NOT NULL DEFAULT 'pending' CHECK(prep_status IN ('pending','running','done','error')),
  prep_error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(user_id, site, username_lc)
)`);
// A prep job that was running when the server stopped starts over.
db.prepare(`UPDATE opponent_models SET prep_status = 'pending' WHERE prep_status = 'running'`).run();

// Play Coach traces (coach/traces.ts), saved only for players who turn capture
// on. The payload is private conversation text; traces.ts owns when rows go.
db.exec(`CREATE TABLE IF NOT EXISTS coach_traces (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  payload TEXT NOT NULL
)`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_coach_traces_user ON coach_traces(user_id, id)`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_coach_traces_created ON coach_traces(created_at)`);

// SSO (OpenID Connect). One row per identity at the identity provider,
// keyed by (issuer, subject) as the spec says: `sub` is the only claim that is
// stable for a user, unlike usernames and emails. The unique index allows at
// most one identity per Patzer account per provider, which is what turns a
// second, different identity matching the same account into a conflict.
db.exec(`CREATE TABLE IF NOT EXISTS oidc_identities (
  issuer TEXT NOT NULL,
  subject TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_login_at TEXT,
  PRIMARY KEY (issuer, subject)
)`);
db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_oidc_identities_user ON oidc_identities(user_id, issuer)`);
// The ID token a session was opened with, kept so logout can hand it to the
// provider's end-session endpoint as id_token_hint. NULL for password logins.
ensureColumn('sessions', 'oidc_id_token', 'TEXT');
// How the account came to be: 'password' (setup wizard, sign-up, admin
// console) or 'sso' (created by a single sign-on login). Shown in Admin → Users.
ensureColumn('users', 'created_via', "TEXT NOT NULL DEFAULT 'password'");

// Automatic review. When a game finishes, ws/play.ts calls kickAutoReview()
// (see autoReview.ts), which writes the AI Game Review prose for every game
// that has an analysis row but no cached review yet. No dedicated column is
// needed: `analyses.prose_json` is the cache and its absence is the work queue.

// Woodpecker Method tactical training — the same frozen set of puzzles solved
// in several cycles, each with half the time of the last, and a rest day in
// between (see chess/woodpecker.ts).
db.exec(`CREATE TABLE IF NOT EXISTS woodpecker_programs (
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
)`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_woodpecker_programs_user ON woodpecker_programs(user_id, status)`);

// The puzzles of a program, copied when it is created. The set is frozen, and
// what it was made from can go away: a blunder's puzzle_attempts row is
// deleted with its game. `puzzle_ids` on the program keeps the order.
db.exec(`CREATE TABLE IF NOT EXISTS woodpecker_puzzles (
  program_id INTEGER NOT NULL REFERENCES woodpecker_programs(id) ON DELETE CASCADE,
  puzzle_id TEXT NOT NULL,
  fen TEXT NOT NULL,
  moves TEXT NOT NULL,
  has_setup_move INTEGER NOT NULL CHECK(has_setup_move IN (0, 1)),
  rating INTEGER,
  themes TEXT NOT NULL DEFAULT '[]',
  PRIMARY KEY (program_id, puzzle_id)
)`);

db.exec(`CREATE TABLE IF NOT EXISTS woodpecker_cycles (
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
)`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_woodpecker_cycles_program ON woodpecker_cycles(program_id, cycle_number)`);
// The puzzle the running clock belongs to, so a reload keeps it. Added after
// the table, and a database that already has the table needs it too.
ensureColumn('woodpecker_cycles', 'puzzle_started_id', 'TEXT');

db.exec(`CREATE TABLE IF NOT EXISTS woodpecker_attempts (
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
)`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_woodpecker_attempts_cycle ON woodpecker_attempts(cycle_id)`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_woodpecker_attempts_puzzle ON woodpecker_attempts(puzzle_id)`);

// Open signup defaults ON — the operator explicitly wants family members to
// self-register. Admins can flip it off from the Admin → System console. Seeded
// only when absent so a deliberate later 'off' survives restarts.
if (getSetting('allow_signup') === null) setSetting('allow_signup', '1');

// Auto-expire any active goal whose week elapsed while the server was down.
db.prepare(`UPDATE goals SET status='expired' WHERE status='active' AND completes_at < datetime('now')`).run();

// Cleanup expired sessions on startup
db.prepare(`DELETE FROM sessions WHERE expires_at < datetime('now')`).run();
// Sweep stale challenges on startup. Pending challenges older than 15 minutes
// are noise — most senders have closed the tab and the recipient never saw it.
// A read-time filter (in challenges.ts) handles fresh installs; the sweep keeps
// the table from growing unbounded.
db.prepare(`UPDATE challenges SET status = 'expired'
            WHERE status = 'pending' AND created_at < datetime('now','-15 minutes')`).run();

export function getSetting(key: string): string | null {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
  return row?.value ?? null;
}

export function setSetting(key: string, value: string): void {
  db.prepare(`INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(key, value);
}

export function userCount(): number {
  const row = db.prepare('SELECT COUNT(*) as c FROM users').get() as { c: number };
  return row.c;
}
