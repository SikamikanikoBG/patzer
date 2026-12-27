export type Role = 'admin' | 'user';
// The one list of supported languages: the route schemas (`z.enum(LANGUAGES)`)
// and the `Language` type both come from it.
export const LANGUAGES = ['en', 'bg', 'es', 'de', 'ru', 'fr', 'uk', 'ar', 'fa'] as const;
export type Language = (typeof LANGUAGES)[number];
export type Audience = 'kid' | 'beginner' | 'intermediate' | 'advanced';
export type CoachBehavior = 'silent' | 'on_demand' | 'always_on_pedagogical';
export const HINT_LIMITS = { minDepth: 8, maxDepth: 22, defaultDepth: 12, minMs: 500, maxMs: 5_000, defaultMs: 2_500 } as const;
export interface HintPreferences {
  hint_mode: 'depth' | 'time';
  hint_depth: number;
  hint_duration_ms: number;
}
export type HintLimit =
  | { hint_mode: 'depth'; hint_depth: number }
  | { hint_mode: 'time'; hint_duration_ms: number };
export type Difficulty = 'kid' | 'beginner' | 'easy' | 'medium' | 'hard' | 'master' | 'stockfish';
export type Color = 'white' | 'black';
export type Classification = 'brilliant' | 'great' | 'best' | 'excellent' | 'good' | 'book' | 'forced' | 'inaccuracy' | 'mistake' | 'blunder' | 'miss';

export interface User {
  id: number;
  username: string;
  role: Role;
  created_at: string;
}

export interface Profile extends HintPreferences {
  user_id: number;
  display_name: string;
  avatar_emoji: string;
  language: Language;
  audience: Audience;
  chesscom_username: string | null;
  lichess_username: string | null;
  coach_behavior: CoachBehavior;
  coach_trace_enabled?: number;
  tts_enabled: number;
  tts_voice: string | null;
  /** The player's own pick (see tts.ts); null = the server's default. */
  tts_service: string | null;
  tts_rate: number;
  tts_pitch: number;
  board_theme: string;
  piece_set: string;
  ui_theme: string;
  show_github_star: number;
  gameplay_json: string;
  bio: string;
}

export interface AuthedUser extends User {
  profile: Profile;
}

export interface AnalyzedMove {
  ply: number;
  san: string;
  uci: string;
  fen_before: string;
  fen_after: string;
  eval_before_cp: number | null;
  eval_after_cp: number | null;
  // Mate-in-N from white's perspective at the position before / after this
  // move. Positive = white mates. `null` when the engine has no mate score for
  // that side of the move. Used by the eval bar / graph to render "M3" badges
  // instead of having to decode ±10000-cp spikes heuristically.
  mate_before: number | null;
  mate_after: number | null;
  best_move_uci: string | null;
  best_move_san: string | null;
  best_pv: string[];
  centipawn_loss: number;
  classification: Classification;
}

export type GamePhase = 'opening' | 'middlegame' | 'endgame';

export interface PhaseSplit {
  opening: { from_ply: number; to_ply: number; accuracy_white: number; accuracy_black: number; acpl_white: number; acpl_black: number } | null;
  middlegame: { from_ply: number; to_ply: number; accuracy_white: number; accuracy_black: number; acpl_white: number; acpl_black: number } | null;
  endgame: { from_ply: number; to_ply: number; accuracy_white: number; accuracy_black: number; acpl_white: number; acpl_black: number } | null;
}

export interface KeyMomentSummary {
  ply: number;
  side: 'white' | 'black';
  san: string;
  fen_before: string;
  classification: Classification;
  cp_loss: number;
  win_pct_delta: number;
  best_san: string | null;
  best_pv: string[];
}

export interface AnalysisResult {
  depth: number;
  moves: AnalyzedMove[];
  accuracy_white: number;
  accuracy_black: number;
  estimated_elo_white: number | null;
  estimated_elo_black: number | null;
  // v4.0.0 additions
  performance_white: number | null;
  performance_black: number | null;
  opening_eco: string | null;
  opening_name: string | null;
  key_moments: KeyMomentSummary[];
  phase_split: PhaseSplit | null;
}
