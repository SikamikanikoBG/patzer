// @vitest-environment happy-dom
import { createRef } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';

const { get, post, patch } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn() }));
vi.mock('../../api', () => ({ api: { get, post, patch } }));
vi.mock('../../lib/tts', () => ({ loadSpeechService: vi.fn(), playAudio: vi.fn() }));
import i18n from '../../i18n';
import { playAudio } from '../../lib/tts';
import TextToSpeech, { type TextToSpeechHandle } from './TextToSpeech';

beforeAll(async () => { await i18n.changeLanguage('en'); });
beforeEach(() => {
  vi.clearAllMocks();
  get.mockResolvedValue({ default: 'google', configured: ['google'], tts_google_key_set: true, tts_piper_url: '' });
  patch.mockImplementation(async (_: string, body: object) => ({ configured: [], ...body }));
});
afterEach(cleanup);

async function open() {
  const ref = createRef<TextToSpeechHandle>();
  render(<TextToSpeech ref={ref} />);
  await screen.findByText(/The key is saved/);
  return ref;
}
const save = async (ref: React.RefObject<TextToSpeechHandle>) => { let ok; await act(async () => { ok = await ref.current!.save(); }); return ok; };

it('tests what is typed, plays it, and saves only what changed', async () => {
  const ref = await open();
  expect(await save(ref)).toBe(true);
  expect(patch).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: 'Piper' }));
  const listen = screen.getByRole('button', { name: 'Test and listen' }) as HTMLButtonElement;
  expect(listen.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('Server address'), { target: { value: 'http://piper:5000' } });
  post.mockResolvedValue({ ok: true, languages: ['bg'], audio: btoa('x') });
  fireEvent.click(listen);
  await screen.findByText('It works. Languages: Български');
  expect(post.mock.calls[0]![1]).toMatchObject({ service: 'piper', tts_piper_url: 'http://piper:5000' });
  expect(playAudio).toHaveBeenCalledTimes(1);

  fireEvent.change(screen.getByLabelText('Default voice service'), { target: { value: 'piper' } });
  expect(await save(ref)).toBe(true);
  expect(patch).toHaveBeenCalledWith('/api/admin/tts', { tts_piper_url: 'http://piper:5000', default: 'piper' });
});

it('removing the key of the default service puts the browser voices back', async () => {
  const ref = await open();
  fireEvent.click(screen.getByRole('button', { name: 'Remove key' }));
  screen.getByText(/will be removed when you save/);
  await save(ref);
  expect(patch).toHaveBeenCalledWith('/api/admin/tts', { tts_google_key: '', default: 'browser' });
});

it('explains a failed test, and a refused save', async () => {
  const ref = await open();
  post.mockResolvedValue({ ok: false, error: 'unreachable' });
  fireEvent.click(screen.getByRole('button', { name: 'Test and listen' }));
  await screen.findByText(/does not answer/);
  fireEvent.change(screen.getByLabelText('API key'), { target: { value: 'k' } });
  patch.mockRejectedValue(new Error('400'));
  expect(await save(ref)).toBe(false);
  screen.getByRole('alert');
});
