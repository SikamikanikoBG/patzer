// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('../api', () => ({ api: { get } }));
import i18n from '../i18n';
import { useUpdate } from '../lib/useUpdate';
import UpdateNotice, { UpdateChip } from './UpdateNotice';

let version = '7.38.0';
let release: object = { enabled: true, updateAvailable: false, current: '7.38.0', latest: '7.38.0', url: null };
beforeEach(async () => {
  vi.useFakeTimers(); localStorage.clear(); version = '7.38.0';
  await i18n.changeLanguage('en');
  get.mockImplementation(async (path: string) => (path === '/api/meta' ? { version } : release));
});
afterEach(() => { cleanup(); vi.useRealTimers(); });
const flush = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

it('offers a reload once the server runs another version than this page', async () => {
  const { result } = renderHook(() => useUpdate());
  await flush();
  expect(result.current).toEqual({ version: '7.38.0', update: null });
  version = '7.39.0';
  await flush(10 * 60_000);
  expect(result.current).toEqual({ version: '7.38.0', update: { kind: 'reload', latest: '7.39.0' } });
});

it('reports a newer release, unless the check is off', async () => {
  release = { enabled: true, updateAvailable: true, current: '7.38.0', latest: '7.39.0', url: 'https://example.org' };
  const on = renderHook(() => useUpdate());
  await flush();
  expect(on.result.current.update).toMatchObject({ kind: 'release', latest: '7.39.0' });
  release = { ...release, enabled: false };
  const off = renderHook(() => useUpdate());
  await flush();
  expect(off.result.current.update).toBeNull();
});

it('shows the card until it is dismissed, once per version; the chip stays', () => {
  const update = { kind: 'release' as const, latest: '7.39.0', current: '7.38.0', url: 'https://example.org' };
  const { rerender } = render(<><UpdateNotice update={update} /><UpdateChip update={update} /></>);
  fireEvent.click(screen.getByRole('button', { name: /dismiss/i }));
  expect(screen.queryByRole('status')).toBeNull();
  expect(screen.getByRole('link', { name: /7\.39\.0/ })).toBeTruthy();
  rerender(<UpdateNotice update={{ ...update, latest: '7.40.0' }} />);
  expect(screen.getByRole('status')).toBeTruthy();
});
