// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const auth = vi.hoisted(() => ({ role: 'user' }));
vi.mock('../api', () => ({
  api: { get: vi.fn(() => Promise.resolve({ version: '' })) },
}));
vi.mock('../state/auth', () => ({
  useAuth: () => ({ user: { role: auth.role, profile: {} }, refresh: vi.fn() }),
}));
vi.mock('./UpdateNotice', () => ({ default: () => null, UpdateChip: () => <span>update chip</span> }));
vi.mock('./GitHubStar', () => ({ useShowGitHubStar: () => true, default: () => <a href="#star">star chip</a> }));
vi.mock('../lib/useUpdate', () => ({ useUpdate: () => ({ version: '7.40.0', update: null }) }));
vi.mock('./ChangelogModal', () => ({ default: () => <div role="dialog">changelog</div> }));

import i18n from '../i18n';
import Layout from './Layout';
import { LANGUAGE_CODES } from '../lib/languages';
import { useImmersive } from '../state/immersive';

beforeEach(async () => {
  auth.role = 'user';
  await i18n.changeLanguage('en');
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderNav(path = '/') {
  const { container } = render(<MemoryRouter initialEntries={[path]}><Layout /></MemoryRouter>);
  return container.querySelector('nav')!;
}

const openOther = (nav: HTMLElement) => fireEvent.click(within(nav).getByRole('button', { name: i18n.t('app.other') }));

describe('version, star and update chip', () => {
  it('are in the desktop rail, not in a footer that takes height from the board', () => {
    const nav = renderNav();
    const rail = within(nav.closest('aside')!);
    rail.getByRole('link', { name: 'star chip' });
    rail.getByText('update chip');
    expect(document.querySelector('footer')).toBeNull();

    expect(document.querySelector('[role="dialog"]')).toBeNull();
    fireEvent.click(rail.getByRole('button', { name: 'Patzer v7.40.0' }));
    expect(document.querySelector('[role="dialog"]')?.textContent).toBe('changelog');
  });
});

describe('desktop navigation labels', () => {
  it('keeps translated titles visible when switching languages and back to English', async () => {
    const nav = renderNav();
    for (const language of [...LANGUAGE_CODES, 'en']) {
      await act(async () => { await i18n.changeLanguage(language); });

      const review = within(nav).getByRole('link', { name: i18n.t('home.reviewTitle') });
      expect(review.querySelector('span')?.textContent).toBe(i18n.t('home.reviewTitle'));
      const labels = [...nav.querySelectorAll('a > span')];
      expect(labels).toHaveLength(7);
      for (const label of labels) {
        // No stylesheet is loaded here, so getComputedStyle can't see a
        // Tailwind `hidden`; the class list is what the old icon-only mode set.
        expect(label.textContent).not.toBe('');
        expect([...label.classList]).not.toContain('hidden');
        expect([...label.classList]).not.toContain('sr-only');
      }
    }
  });

  it('lists the admin pages in the sidebar for admins only', async () => {
    auth.role = 'admin';
    await i18n.changeLanguage('de');
    let nav = renderNav();
    openOther(nav);
    const group = within(nav).getByRole('group', { name: i18n.t('common.admin') });
    expect(within(group).getByRole('link', { name: i18n.t('admin.users') })).toBeTruthy();
    expect(within(group).getByRole('link', { name: i18n.t('admin.system') })).toBeTruthy();

    cleanup();
    auth.role = 'user';
    nav = renderNav();
    openOther(nav);
    expect(within(nav).getByRole('link', { name: i18n.t('insights.title') })).toBeTruthy();
    expect(within(nav).queryByRole('group')).toBeNull();
  });
});

describe('desktop sidebar', () => {
  it('marks the current page', () => {
    const nav = renderNav('/lab');
    openOther(nav);
    const lab = within(nav).getByRole('link', { name: i18n.t('lab.nav', { defaultValue: 'Lab' }) });
    expect(lab.getAttribute('aria-current')).toBe('page');
    // Home is the root: it is not "current" on every page.
    expect(within(nav).getByRole('link', { name: i18n.t('app.home') }).getAttribute('aria-current')).toBeNull();
  });

  it('keeps Review current on a game inside it', () => {
    const nav = renderNav('/review/12');
    expect(within(nav).getByRole('link', { name: i18n.t('home.reviewTitle') }).getAttribute('aria-current')).toBe('page');
  });
});

describe('phone tab bar', () => {
  function Immersive() { useImmersive(true, true); return null; }

  it('shows Home, Play, Review, Learn and More', () => {
    const { getByTestId } = render(<MemoryRouter initialEntries={['/review']}><Layout /></MemoryRouter>);
    const bar = getByTestId('tab-bar');
    expect([...bar.querySelectorAll('a, button')].map((e) => e.textContent)).toEqual(['Home', 'Play', 'Game Review', 'Learn', 'More']);
    expect(within(bar).getByRole('link', { name: 'Game Review' }).getAttribute('aria-current')).toBe('page');
  });

  it('steps aside, with a back button up top, while a game fills the screen', () => {
    const { queryByTestId, getByRole } = render(
      <MemoryRouter initialEntries={['/review/3']}>
        <Routes><Route element={<Layout />}><Route path="/review/:id" element={<Immersive />} /></Route></Routes>
      </MemoryRouter>,
    );
    expect(queryByTestId('tab-bar')).toBeNull();
    expect(getByRole('button', { name: 'Back' })).toBeTruthy();
  });
});


describe.each(['ar', 'fa'])('%s layout direction', (lang) => {
  it('mirrors the desktop navigation and restores LTR on switching back', async () => {
    const nav = renderNav();
    const sidebar = nav.closest('aside')!;
    await act(async () => { await i18n.changeLanguage(lang); });
    expect(document.documentElement.dir).toBe('rtl');
    expect(document.documentElement.lang).toBe(lang);
    expect(sidebar.classList.contains('right-0')).toBe(true);
    await act(async () => { await i18n.changeLanguage('en'); });
    expect(document.documentElement.dir).toBe('ltr');
    expect(sidebar.classList.contains('left-0')).toBe(true);
  });
});
