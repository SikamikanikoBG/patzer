import { create } from 'zustand';
import { api } from '../api';

export type Role = 'admin' | 'user';
import type { Language } from '../lib/languages';
export type { Language };
export type Audience = 'kid' | 'beginner' | 'intermediate' | 'advanced';
export type CoachBehavior = 'silent' | 'on_demand' | 'always_on_pedagogical';

export type SiteTheme = 'light' | 'dark' | 'auto';
export type SoundSet = 'classic' | 'soft';
export type MoveSoundSet = 'classic' | 'board';
export const HINT_LIMITS = { minDepth: 8, maxDepth: 22, minMs: 500, maxMs: 5_000 } as const;
export interface HintPreferences {
  hint_mode: 'depth' | 'time';
  hint_depth: number;
  hint_duration_ms: number;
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
  /** Text-to-speech service this player picked; null = the server's default. */
  tts_service?: string | null;
  tts_rate: number;
  tts_pitch: number;
  /** A board id from src/themes/boards.ts. */
  board_theme: string;
  /** A piece set id from src/themes/pieceSets.ts. */
  piece_set: string;
  site_theme: SiteTheme;
  /** A theme id from src/themes. */
  ui_theme: string;
  blunder_warning: number;
  sound_enabled: number;
  sound_set: SoundSet;
  move_sound_set: MoveSoundSet;
  kid_piece_emotions: number;
  show_github_star: number;
  /** The switches of Settings → Gameplay, read through lib/gameplay.ts. */
  gameplay_json?: string;
  bio?: string;
}

export interface User {
  id: number;
  username: string;
  role: Role;
  created_at: string;
  profile: Profile;
}

interface AuthState {
  loading: boolean;
  setupRequired: boolean | null;
  user: User | null;
  refresh: () => Promise<void>;
  setUser: (u: User | null) => void;
}

export const useAuth = create<AuthState>((set) => ({
  loading: true,
  setupRequired: null,
  user: null,
  refresh: async () => {
    set({ loading: true });
    try {
      const status = await api.get<{ setup_required: boolean }>('/api/setup/status');
      if (status.setup_required) {
        set({ loading: false, setupRequired: true, user: null });
        return;
      }
      const me = await api.get<{ user: User | null }>('/api/auth/me');
      set({ loading: false, setupRequired: false, user: me.user });
    } catch {
      set({ loading: false, setupRequired: null, user: null });
    }
  },
  setUser: (u) => set({ user: u }),
}));
