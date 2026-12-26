// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { patch, refresh, del } = vi.hoisted(() => ({
  patch: vi.fn(),
  refresh: vi.fn(),
  del: vi.fn(),
}));

vi.mock('../api', () => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch, del },
}));

import { MemoryRouter } from 'react-router-dom';
import i18n from '../i18n';
import { LANGUAGES } from '../lib/languages';
import { useAuth } from '../state/auth';
import Settings, { AVATARS } from './Settings';

beforeAll(async () => {
  await i18n.changeLanguage('en');
});

beforeEach(() => {
  vi.clearAllMocks();
  patch.mockImplementation(async (_url: string, changes: object) => ({ profile: { ...useAuth.getState().user!.profile, ...changes } }));
  refresh.mockResolvedValue(undefined);
  del.mockResolvedValue({ ok: true });
  useAuth.setState({
    loading: false,
    setupRequired: false,
    refresh,
    user: {
      id: 1,
      username: 'dad',
      role: 'user',
      created_at: '2026-11-29 12:00:00',
      profile: {
        user_id: 1,
        display_name: 'Dad',
        avatar_emoji: '♟',
        language: 'en',
        audience: 'intermediate',
        chesscom_username: null,
        lichess_username: null,
        coach_behavior: 'on_demand',
        hint_mode: 'depth',
        hint_depth: 12,
        hint_duration_ms: 2500,
        tts_enabled: 0,
        tts_voice: null,
        tts_rate: 1,
        tts_pitch: 1,
        board_theme: 'wood',
        piece_set: 'cburnett',
        site_theme: 'auto',
        blunder_warning: 1,
        sound_enabled: 1,
        sound_set: 'classic',
        move_sound_set: 'classic',
        kid_piece_emotions: 0,
        ui_theme: 'classic',
        show_github_star: 1,
      },
    },
  });
});

afterEach(async () => {
  cleanup();
  useAuth.setState({ user: null });
  await i18n.changeLanguage('en');
});

const FOX_BY_LANG = {
  en: 'Fox',
  bg: 'Лисица',
  es: 'Zorro',
  de: 'Fuchs',
  ru: 'Лиса',
  fr: 'Renard',
  uk: 'Лисиця',
  ar: 'ثعلب',
  fa: 'روباه',
} as const;

const BIRD_AVATARS = {
  bird: { name: 'Bird', emoji: '🐦' },
  blackBird: { name: 'Black bird', emoji: '🐦‍⬛' },
  eagle: { name: 'Eagle', emoji: '🦅' },
  owl: { name: 'Owl', emoji: '🦉' },
} as const;

describe('Settings → avatar tooltips', () => {
  it.each(LANGUAGES)('renders localized avatar tooltips in $code', async ({ code }) => {
      await act(async () => {
        await i18n.changeLanguage(code);
      });
      render(<MemoryRouter initialEntries={['/settings?section=profile']}><Settings /></MemoryRouter>);

      for (const { key, emoji } of AVATARS) {
        const label = i18n.t(`settings.avatars.${key}`);
        const btn = await screen.findByRole('button', { name: label });
        expect(within(btn).getByRole('tooltip', { hidden: true }).textContent).toBe(label);
        expect(btn.textContent).toContain(emoji);
      }

      for (const key of Object.keys(BIRD_AVATARS)) {
        expect(i18n.getResource(code, 'translation', `settings.avatars.${key}`), `${code}.${key}`).toBeTruthy();
      }

      const expectedFox = FOX_BY_LANG[code];
      const foxBtn = screen.getByRole('button', { name: expectedFox });
      expect(within(foxBtn).getByRole('tooltip', { hidden: true }).textContent).toBe(expectedFox);

      cleanup();
  });

  it('keeps every avatar emoji within the profile limit of 1–8 characters', () => {
    for (const { emoji } of AVATARS) {
      expect(emoji.length).toBeGreaterThanOrEqual(1);
      expect(emoji.length).toBeLessThanOrEqual(8);
    }
  });

  it('renders the bird avatars by name and saves the black bird emoji', async () => {
    render(<MemoryRouter initialEntries={['/settings?section=profile']}><Settings /></MemoryRouter>);

    for (const { name, emoji } of Object.values(BIRD_AVATARS)) {
      const button = await screen.findByRole('button', { name });
      expect(button.textContent).toContain(emoji);
    }

    fireEvent.click(screen.getByRole('button', { name: BIRD_AVATARS.blackBird.name }));
    fireEvent.click(screen.getByRole('button', { name: i18n.t('common.save') }));

    await waitFor(() => {
      expect(patch).toHaveBeenCalledWith(
        '/api/settings/profile',
        expect.objectContaining({ avatar_emoji: BIRD_AVATARS.blackBird.emoji }),
      );
    });
  });

  it('shows the hovered avatar name immediately inline, restores selected on leave, and saves selection', async () => {
    render(<MemoryRouter initialEntries={['/settings?section=profile']}><Settings /></MemoryRouter>);

    await screen.findByRole('button', { name: 'Fox' });
    expect(screen.getByText('· Pawn')).toBeDefined();

    const foxBtn = screen.getByRole('button', { name: 'Fox' });
    fireEvent.mouseEnter(foxBtn);
    expect(screen.getByText('· Fox')).toBeDefined();

    fireEvent.mouseLeave(foxBtn);
    expect(screen.getByText('· Pawn')).toBeDefined();

    fireEvent.click(foxBtn);
    const preview = screen.getAllByTitle('Fox').find((el) => el.tagName === 'DIV');
    expect(preview?.textContent).toBe('🦊');

    const saveBtn = screen.getByRole('button', { name: i18n.t('common.save') });
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(patch).toHaveBeenCalledWith(
        '/api/settings/profile',
        expect.objectContaining({ avatar_emoji: '🦊' }),
      );
    });
  });

  it('updates hover tooltips and inline labels when saving a new Language in Settings', async () => {
    render(<MemoryRouter initialEntries={['/settings?section=profile']}><Settings /></MemoryRouter>);

    await screen.findByRole('button', { name: 'Fox' });
    const langSelect = screen.getByDisplayValue('English');
    fireEvent.change(langSelect, { target: { value: 'es' } });

    const saveBtn = screen.getByRole('button', { name: i18n.t('common.save') });
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(patch).toHaveBeenCalledWith(
        '/api/settings/profile',
        expect.objectContaining({ language: 'es' }),
      );
    });

    await waitFor(() => {
      expect(screen.getByText('· Peón')).toBeDefined();
    });

    const zorroBtn = screen.getByRole('button', { name: 'Zorro' });
    expect(within(zorroBtn).getByRole('tooltip', { hidden: true }).textContent).toBe('Zorro');
    fireEvent.mouseEnter(zorroBtn);
    expect(screen.getByText('· Zorro')).toBeDefined();
  });

  it('re-translates an active hovered avatar inline label when the language changes', async () => {
    render(<MemoryRouter initialEntries={['/settings?section=profile']}><Settings /></MemoryRouter>);

    const foxBtn = await screen.findByRole('button', { name: 'Fox' });
    fireEvent.mouseEnter(foxBtn);
    expect(screen.getByText('· Fox')).toBeDefined();

    await act(async () => {
      await i18n.changeLanguage('fr');
    });

    expect(screen.getByText('· Renard')).toBeDefined();
    const renardBtn = screen.getByRole('button', { name: 'Renard' });
    expect(within(renardBtn).getByRole('tooltip', { hidden: true }).textContent).toBe('Renard');
  });
});

describe('Settings → Coach traces', () => {
  it('deletes stored traces on demand without saving the rest of the form', async () => {
    render(<MemoryRouter initialEntries={['/settings?section=coach']}><Settings /></MemoryRouter>);

    fireEvent.click(await screen.findByRole('button', { name: 'Delete my traces' }));

    await waitFor(() => expect(del).toHaveBeenCalledWith('/api/coach/traces'));
    expect(await screen.findByRole('status')).toHaveProperty('textContent', 'Traces deleted.');
    expect(patch).not.toHaveBeenCalled();
  });

  it('reports when traces could not be deleted', async () => {
    del.mockRejectedValueOnce(new Error('HTTP 500'));
    render(<MemoryRouter initialEntries={['/settings?section=coach']}><Settings /></MemoryRouter>);

    fireEvent.click(await screen.findByRole('button', { name: 'Delete my traces' }));

    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Could not delete traces.');
  });
});
