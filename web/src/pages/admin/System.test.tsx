// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { get, post, put } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn() }));
vi.mock('../../api', () => ({ api: { get, post, put, patch: put, del: vi.fn() } }));

import i18n from '../../i18n';
import AdminSystem from './System';

beforeAll(async () => { await i18n.changeLanguage('de'); });
beforeEach(() => {
  vi.clearAllMocks();
  get.mockImplementation(async (path: string) => path === '/api/admin/system'
    ? { llm_provider: 'ollama', ollama_url: 'http://192.168.1.126:11434', ollama_model: 'mistral:7b' }
    : {});
  post.mockImplementation(async (path: string) => path === '/api/admin/test/ollama'
    ? { ok: true, models: [{ name: 'gpt-oss:20b' }] }
    : { ok: true });
});
afterEach(cleanup);

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter><AdminSystem /></MemoryRouter>
    </QueryClientProvider>,
  );
}

// Until the saved settings arrive, "Test ALL models" is disabled and a provider tab
// clicked early is reset by them, so a test that clicks has to wait for them first.
async function renderLoaded() {
  renderPage();
  await screen.findByDisplayValue(/^mistral:7b/);
}

describe('Admin → System → model', () => {
  it('shows a saved model the server does not have, and lets you pick the one it has', async () => {
    // The bug: the select showed gpt-oss:20b while mistral:7b stayed saved, and
    // with one option there was no change event — Save kept the missing model.
    await renderLoaded();
    const select = await screen.findByDisplayValue('mistral:7b (auf diesem Server nicht vorhanden)') as HTMLSelectElement;
    fireEvent.change(select, { target: { value: 'gpt-oss:20b' } });
    expect(select.value).toBe('gpt-oss:20b');
  });

  it('switches to LM Studio provider tab with correct placeholders', async () => {
    await renderLoaded();
    const tab = await screen.findByRole('button', { name: 'LM Studio' });
    fireEvent.click(tab);
    expect(await screen.findByPlaceholderText('http://localhost:1234')).toBeDefined();
    expect(screen.getByText('LM Studio-URL')).toBeDefined();
    expect(screen.getByText('LM Studio-Modell')).toBeDefined();
  });

  it('switches to Google Gemini provider tab with correct placeholders and AI Studio link', async () => {
    await renderLoaded();
    const tab = await screen.findByRole('button', { name: 'Google Gemini' });
    fireEvent.click(tab);
    expect(await screen.findByPlaceholderText('https://generativelanguage.googleapis.com/v1beta/openai')).toBeDefined();
    expect(screen.getByText('Google Gemini-URL (optional)')).toBeDefined();
    expect(screen.getByText('Gemini-Modell')).toBeDefined();
    expect(screen.getByText('Google AI Studio-API-Schlüssel')).toBeDefined();
    const link = screen.getByRole('link', { name: /Google AI Studio/ });
    expect(link.getAttribute('href')).toBe('https://aistudio.google.com/');
  });

  it('passes typed Gemini API key to test connection endpoint', async () => {
    await renderLoaded();
    const tab = await screen.findByRole('button', { name: 'Google Gemini' });
    fireEvent.click(tab);

    const keyInput = await screen.findByPlaceholderText('AIza…');
    fireEvent.change(keyInput, { target: { value: 'AIzaSyTestKey123' } });

    const testButtons = screen.getAllByRole('button', { name: 'Testen' });
    // First test button is next to URL input
    fireEvent.click(testButtons[0]!);

    expect(post).toHaveBeenCalledWith(
      '/api/admin/test/ollama',
      expect.objectContaining({
        provider: 'gemini',
        api_key: 'AIzaSyTestKey123',
      }),
    );
  });

  it('shows localized error message when Gemini API key is missing', async () => {
    post.mockImplementation(async (path: string) => path === '/api/admin/test/ollama'
      ? { ok: false, error: 'gemini_api_key_missing' }
      : { ok: true });

    await renderLoaded();
    const tab = await screen.findByRole('button', { name: 'Google Gemini' });
    fireEvent.click(tab);

    const testButtons = screen.getAllByRole('button', { name: 'Testen' });
    fireEvent.click(testButtons[0]!);

    expect(await screen.findByText('Google Gemini-API-Schlüssel ist erforderlich. Gib deinen Schlüssel ein oder speichere ihn zuerst.')).toBeDefined();
  });

  it('lists Gemini models with no URL typed, and picks one', async () => {
    // Gemini's URL field is normally left blank (meaning Google's endpoint), and
    // gating the auto-load on the raw field left the list — and the model
    // auto-pick — empty until Test was clicked by hand.
    post.mockImplementation(async (path: string) => path === '/api/admin/test/ollama'
      ? { ok: true, models: [{ name: 'gemini-2.0-flash' }, { name: 'gemini-3.8-flash' }] }
      : { ok: true });
    await renderLoaded();
    fireEvent.click(await screen.findByRole('button', { name: 'Google Gemini' }));
    expect(await screen.findByDisplayValue('gemini-3.8-flash')).toBeDefined();
    expect(post).toHaveBeenCalledWith(
      '/api/admin/test/ollama',
      expect.objectContaining({ provider: 'gemini', url: 'https://generativelanguage.googleapis.com/v1beta/openai' }),
    );
  });

  it('falls back to the first model in list if the default model is not present', async () => {
    post.mockImplementation(async (path: string) => path === '/api/admin/test/ollama'
      ? { ok: true, models: [{ name: 'gemini-1.5-flash' }, { name: 'gemini-2.0-flash' }] }
      : { ok: true });
    await renderLoaded();
    fireEvent.click(await screen.findByRole('button', { name: 'Google Gemini' }));
    expect(await screen.findByDisplayValue('gemini-1.5-flash')).toBeDefined();
  });

  it('lists DeepSeek models with no URL typed, and prefers deepseek-chat', async () => {
    post.mockImplementation(async (path: string) => path === '/api/admin/test/ollama'
      ? { ok: true, models: [{ name: 'deepseek-coder' }, { name: 'deepseek-chat' }, { name: 'deepseek-reasoner' }] }
      : { ok: true });
    await renderLoaded();
    fireEvent.click(await screen.findByRole('button', { name: 'DeepSeek' }));
    expect(await screen.findByDisplayValue('deepseek-chat')).toBeDefined();
    expect(post).toHaveBeenCalledWith(
      '/api/admin/test/ollama',
      expect.objectContaining({ provider: 'deepseek', url: 'https://api.deepseek.com' }),
    );
  });

  it('warns what "Test ALL models" will cost on a hosted provider, and obeys the answer', async () => {
    post.mockImplementation(async (path: string) => path === '/api/admin/test/ollama'
      ? { ok: true, models: [{ name: 'gemini-3.8-flash' }, { name: 'gemini-3.6-flash' }] }
      : { ok: true, results: [] });
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    await renderLoaded();
    fireEvent.click(await screen.findByRole('button', { name: 'Google Gemini' }));
    await screen.findByDisplayValue('gemini-3.8-flash');

    const testAll = screen.getByRole('button', { name: 'ALLE Modelle testen' });
    fireEvent.click(testAll);
    // Said no: nothing was called, and the warning names the count and the cost.
    expect(confirmSpy).toHaveBeenCalledWith(expect.stringContaining('2 Modelle'));
    expect(confirmSpy.mock.calls[0]![0]).toMatch(/rechnet jeden davon ab/);
    expect(post).not.toHaveBeenCalledWith('/api/admin/test/ollama-models', expect.anything());

    confirmSpy.mockReturnValue(true);
    fireEvent.click(testAll);
    expect(post).toHaveBeenCalledWith('/api/admin/test/ollama-models', expect.objectContaining({ provider: 'gemini' }));
    confirmSpy.mockRestore();
  });

  it('does not warn for a local provider, where the calls are free', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    await renderLoaded();
    fireEvent.click(await screen.findByRole('button', { name: 'ALLE Modelle testen' }));
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(post).toHaveBeenCalledWith('/api/admin/test/ollama-models', expect.objectContaining({ provider: 'ollama' }));
    confirmSpy.mockRestore();
  });

  it('lists OpenRouter models with no URL typed, prefers DeepSeek V4 Flash, and sends the typed key', async () => {
    post.mockImplementation(async (path: string) => path === '/api/admin/test/ollama'
      ? { ok: true, models: [{ name: 'anthropic/claude-haiku' }, { name: 'deepseek/deepseek-v4-flash' }] }
      : { ok: true });
    await renderLoaded();
    fireEvent.click(await screen.findByRole('button', { name: 'OpenRouter' }));
    expect(await screen.findByDisplayValue('deepseek/deepseek-v4-flash')).toBeDefined();
    expect(post).toHaveBeenCalledWith(
      '/api/admin/test/ollama',
      expect.objectContaining({ provider: 'openrouter', url: 'https://openrouter.ai/api/v1' }),
    );
    expect(screen.getByText('OpenRouter-URL (optional)')).toBeDefined();
    expect(screen.getByRole('link', { name: /OpenRouter/ }).getAttribute('href')).toBe('https://openrouter.ai/settings/keys');

    fireEvent.change(screen.getByPlaceholderText('sk-or-…'), { target: { value: 'sk-or-typed' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Testen' })[0]!);
    expect(post).toHaveBeenLastCalledWith(
      '/api/admin/test/ollama',
      expect.objectContaining({ provider: 'openrouter', api_key: 'sk-or-typed' }),
    );
  });

  it('shows localized error message when the OpenRouter API key is missing', async () => {
    post.mockImplementation(async (path: string) => path === '/api/admin/test/ollama'
      ? { ok: false, error: 'openrouter_api_key_missing' }
      : { ok: true });
    await renderLoaded();
    fireEvent.click(await screen.findByRole('button', { name: 'OpenRouter' }));
    expect(await screen.findByText('Ein OpenRouter-API-Schlüssel ist erforderlich. Gib deinen Schlüssel ein oder speichere ihn zuerst.')).toBeDefined();
  });

  it('warns before "Test ALL models" on OpenRouter too', async () => {
    post.mockImplementation(async (path: string) => path === '/api/admin/test/ollama'
      ? { ok: true, models: [{ name: 'deepseek/deepseek-v4-flash' }] }
      : { ok: true, results: [] });
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    await renderLoaded();
    fireEvent.click(await screen.findByRole('button', { name: 'OpenRouter' }));
    await screen.findByDisplayValue('deepseek/deepseek-v4-flash');
    fireEvent.click(screen.getByRole('button', { name: 'ALLE Modelle testen' }));
    expect(confirmSpy).toHaveBeenCalledWith(expect.stringContaining('OpenRouter'));
    expect(post).not.toHaveBeenCalledWith('/api/admin/test/ollama-models', expect.anything());
    confirmSpy.mockRestore();
  });

  it('lists TrustedRouter models with no URL typed, prefers DeepSeek V4.1 Flash, and saves the typed key', async () => {
    post.mockImplementation(async (path: string) => path === '/api/admin/test/ollama'
      ? { ok: true, models: [{ name: 'anthropic/claude-haiku-5.5' }, { name: 'deepseek/deepseek-v4.1-flash' }] }
      : { ok: true });
    await renderLoaded();
    fireEvent.click(await screen.findByRole('button', { name: 'TrustedRouter' }));
    expect(await screen.findByDisplayValue('deepseek/deepseek-v4.1-flash')).toBeDefined();
    expect(post).toHaveBeenCalledWith(
      '/api/admin/test/ollama',
      expect.objectContaining({ provider: 'trustedrouter', url: 'https://api.trustedrouter.com/v1' }),
    );
    expect(screen.getByText('TrustedRouter-URL (optional)')).toBeDefined();
    expect(screen.getByRole('link', { name: /TrustedRouter/ }).getAttribute('href')).toBe('https://trustedrouter.com/console/api-keys?utm_source=patzer');

    fireEvent.change(screen.getByPlaceholderText('sk-tr-…'), { target: { value: 'sk-tr-typed' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Testen' })[0]!);
    expect(post).toHaveBeenLastCalledWith(
      '/api/admin/test/ollama',
      expect.objectContaining({ provider: 'trustedrouter', api_key: 'sk-tr-typed' }),
    );
  });

  it('keeps the key typed for TrustedRouter out of requests to OpenRouter', async () => {
    post.mockImplementation(async () => ({ ok: true, models: [] }));
    await renderLoaded();
    fireEvent.click(await screen.findByRole('button', { name: 'TrustedRouter' }));
    fireEvent.change(await screen.findByPlaceholderText('sk-tr-…'), { target: { value: 'sk-tr-typed' } });
    post.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'OpenRouter' }));
    await waitFor(() => expect(post).toHaveBeenCalled());
    expect(JSON.stringify(post.mock.calls)).not.toContain('sk-tr-typed');
  });

  it('shows localized error message when the TrustedRouter API key is missing', async () => {
    post.mockImplementation(async (path: string) => path === '/api/admin/test/ollama'
      ? { ok: false, error: 'trustedrouter_api_key_missing' }
      : { ok: true });
    await renderLoaded();
    fireEvent.click(await screen.findByRole('button', { name: 'TrustedRouter' }));
    expect(await screen.findByText('Ein TrustedRouter-API-Schlüssel ist erforderlich. Gib deinen Schlüssel ein oder speichere ihn zuerst.')).toBeDefined();
  });

  it('renders reasoning effort selector with none by default and detailed explanation', async () => {
    await renderLoaded();
    const tab = await screen.findByRole('button', { name: 'Google Gemini' });
    fireEvent.click(tab);

    expect(screen.getByText('Thinking / Reasoning-Aufwand')).toBeDefined();
    const select = screen.getAllByRole('combobox')[0] as HTMLSelectElement;
    expect(select.value).toBe('none');
    expect(screen.getByText(/Thinking-Modelle/)).toBeDefined();

    fireEvent.change(select, { target: { value: 'low' } });
    expect(select.value).toBe('low');
  });
});

describe('Admin → System → sign-in turned off', () => {
  it('warns at the top of the page when the server runs with AUTH_MODE=none', async () => {
    get.mockImplementation(async (path: string) => path === '/api/admin/system'
      ? { llm_provider: 'ollama', ollama_url: '', ollama_model: '', auth_disabled: true }
      : {});
    renderPage();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('AUTH_MODE=none');
  });

  it('shows no warning with normal sign-in', async () => {
    renderPage();
    await screen.findByText('Systemweite Einstellungen. Sie gelten für alle.');
    expect(screen.queryByText(/AUTH_MODE=none/)).toBeNull();
  });
});

describe('Admin → System → coach set by environment variables', () => {
  const settings = (over: object) => get.mockImplementation(async (path: string) => path === '/api/admin/system'
    ? { llm_provider: 'deepseek', deepseek_url: 'https://env.example', deepseek_model: 'env-model', deepseek_key_set: true, ...over }
    : {});
  const note = (name: string) => screen.queryByText(`Durch die Umgebungsvariable ${name} festgelegt und hier nicht änderbar.`);
  const NAMES = ['COACH_PROVIDER', 'COACH_URL', 'COACH_MODEL', 'COACH_API_KEY'];
  // The model field is replaced while the list loads, so wait for the one after it.
  const loaded = (model: RegExp) => screen.findByDisplayValue(model);
  const disabled = () => [
    screen.getByRole('button', { name: 'vLLM' }),
    screen.getByDisplayValue('https://env.example'),
    screen.getByPlaceholderText('••••••••'),
    screen.getByDisplayValue(/^env-model/),
  ].map((el) => (el as HTMLInputElement).disabled);

  it('locks the fields the variables set and names the variable at each', async () => {
    settings({ coach_env: { provider: true, url: true, model: true, api_key: true } });
    renderPage();
    await loaded(/^env-model \(/);
    expect(disabled()).toEqual([true, true, true, true]);
    for (const name of NAMES) expect(note(name), name).not.toBeNull();
  });

  it('locks the model field too when the server lists no models', async () => {
    post.mockImplementation(async () => ({ ok: false, error: 'unreachable' }));
    settings({ coach_env: { provider: true, url: false, model: true, api_key: false } });
    renderPage();
    await screen.findByText('unreachable');
    await loaded(/^env-model$/);
    expect(disabled()).toEqual([true, false, false, true]);
  });

  it('names the provider\'s own key variable when both are set, as that one wins', async () => {
    settings({ deepseek_env_override: true, coach_env: { provider: true, url: false, model: false, api_key: true } });
    renderPage();
    await loaded(/^env-model \(/);
    expect(note('COACH_API_KEY')).toBeNull();
    expect(screen.getByText(/DEEPSEEK_API_KEY/)).toBeDefined();
  });

  it('leaves everything editable without them', async () => {
    settings({ coach_env: { provider: false, url: false, model: false, api_key: false } });
    renderPage();
    await loaded(/^env-model \(/);
    expect(disabled()).toEqual([false, false, false, false]);
    for (const name of NAMES) expect(note(name), name).toBeNull();
  });
});
