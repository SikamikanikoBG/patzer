// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('../../api', () => ({ api: { get, post, patch: vi.fn(), del: vi.fn() } }));

import i18n from '../../i18n';
import LlmUsage, { formatUsd, type UsageResponse } from './LlmUsage';

const zero = { calls: 0, input_tokens: 0, output_tokens: 0, cost_usd: 0, unpriced_calls: 0 };
const some = { calls: 12, input_tokens: 24_000, output_tokens: 3_000, cost_usd: 0.0586, unpriced_calls: 0 };

function response(over: Partial<UsageResponse['summary']> = {}): UsageResponse {
  return {
    summary: {
      windows: { today: some, last_7_days: some, month_to_date: some, last_30_days: some, all_time: { ...some, calls: 40, cost_usd: 1.234 } },
      by_purpose: [{ ...some, purpose: 'coach_auto' }],
      by_model: [{ ...some, provider: 'gemini', model: 'gemini-4-hydrogen' }],
      by_user: [{ ...some, user_id: 1, username: 'raven' }],
      daily: [{ ...some, day: '2026-11-29' }],
      since: '2026-11-29 18:00:00',
      ...over,
    },
    prices: { defaults: { 'gemini-4-hydrogen': [{ in: 1.5, out: 7.5 }] }, overrides: {} },
    current: { provider: 'gemini', model: 'gemini-4-hydrogen', price: { in: 1.5, out: 7.5 } },
  };
}

beforeAll(async () => { await i18n.changeLanguage('en'); });
beforeEach(() => {
  vi.clearAllMocks();
  get.mockResolvedValue(response());
  post.mockResolvedValue({ ok: true });
});
afterEach(cleanup);

describe('Admin → System → AI usage & cost', () => {
  it('shows cost per period, by feature and by player', async () => {
    render(<LlmUsage />);
    const today = await screen.findByTestId('usage-today');
    expect(within(today).getByText('$0.059')).toBeDefined();
    expect(within(today).getByText('12 calls')).toBeDefined();
    expect(within(screen.getByTestId('usage-all_time')).getByText('$1.234')).toBeDefined();
    expect(screen.getByText('Live coach in Play')).toBeDefined();
    expect(screen.getByText('raven')).toBeDefined();
    expect(screen.getByText(/gemini-4-hydrogen costs \$1.5 in \/ \$7.5 out/)).toBeDefined();
  });

  it('charts the last 30 days, empty days included, and names a day on hover', async () => {
    const day = new Date().toISOString().slice(0, 10);
    get.mockResolvedValue(response({ daily: [{ ...some, day }] }));
    render(<LlmUsage />);
    const bars = await screen.findAllByTestId('usage-day');
    expect(bars).toHaveLength(30);
    expect(bars[29]!.getAttribute('aria-label')).toBe(`${day} · 12 calls · $0.059`);
    fireEvent.mouseEnter(bars[0]!);
    expect(screen.getByText(/· 0 calls · \$0\.00$/)).toBeDefined();
  });

  it('says so when nothing has been recorded', async () => {
    const empty = { today: zero, last_7_days: zero, month_to_date: zero, last_30_days: zero, all_time: zero };
    get.mockResolvedValue(response({ windows: empty, by_purpose: [], by_model: [], by_user: [], daily: [], since: null }));
    render(<LlmUsage />);
    expect(await screen.findByText('No coach calls recorded yet.')).toBeDefined();
  });

  it('saves a price override and leaves blank rows on the default', async () => {
    render(<LlmUsage />);
    fireEvent.click(await screen.findByText('Prices'));
    fireEvent.change(screen.getByLabelText('gemini-4-hydrogen Input $'), { target: { value: '2' } });
    fireEvent.change(screen.getByLabelText('gemini-4-hydrogen Output $'), { target: { value: '9' } });
    fireEvent.click(screen.getByText('Save prices'));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/admin/llm-prices', { prices: { 'gemini-4-hydrogen': { in: 2, out: 9 } } }));
  });

  it('formats small amounts so they are not rounded to nothing', () => {
    expect(formatUsd(0)).toBe('$0.00');
    expect(formatUsd(0.000412)).toBe('$0.0004');
    expect(formatUsd(0.0586)).toBe('$0.059');
    expect(formatUsd(12.346)).toBe('$12.35');
  });
});
