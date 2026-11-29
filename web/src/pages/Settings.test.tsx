// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { patch, refresh } = vi.hoisted(() => ({
  patch: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock('../api', () => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch, del: vi.fn() },
}));

import i18n from '../i18n';
import { useAuth } from '../state/auth';
import Settings, { AVATARS } from './Settings';

beforeAll(async () => {
  await i18n.changeLanguage('en');
});

beforeEach(() => {
  vi.clearAllMocks();
  patch.mockResolvedValue({ ok: true });
  refresh.mockResolvedValue(undefined);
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
      },
    },
  });
});

afterEach(async () => {
  cleanup();
  useAuth.setState({ user: null });
  await i18n.changeLanguage('en');
});

describe('Settings → avatar tooltips', () => {
  it('exposes localized title and aria-label on every avatar button in English and German', async () => {
    render(<Settings />);

    for (const { key, emoji } of AVATARS) {
      const label = i18n.t(`settings.avatars.${key}`);
      const btn = await screen.findByRole('button', { name: label });
      expect(btn.getAttribute('title')).toBe(label);
      expect(btn.textContent).toBe(emoji);
    }

    expect(screen.getByRole('button', { name: 'Fox' }).getAttribute('title')).toBe('Fox');
    expect(screen.getByRole('button', { name: 'Knight' }).getAttribute('title')).toBe('Knight');

    cleanup();
    await i18n.changeLanguage('de');
    render(<Settings />);

    expect((await screen.findByRole('button', { name: 'Fuchs' })).getAttribute('title')).toBe('Fuchs');
    expect(screen.getByRole('button', { name: 'Springer' }).getAttribute('title')).toBe('Springer');
    expect(screen.getByRole('button', { name: 'Pinguin' }).getAttribute('title')).toBe('Pinguin');
  });

  it('updates the preview title when picking an avatar and saves its emoji', async () => {
    render(<Settings />);

    const foxBtn = await screen.findByRole('button', { name: 'Fox' });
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
});
