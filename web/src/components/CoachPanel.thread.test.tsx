// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../i18n';
import CoachPanel from './CoachPanel';

const context = { fen: 'position one', played_san: 'Nf6', best_san: 'g6', classification: 'blunder' };
const explain = () => ({ url: '/api/coach/explain', body: context });
const hint = () => ({ url: '/api/coach/hint', body: { fen: context.fen } });
const original = 'The pawn to g6 stops the threat.';
const answer = 'The queen retreats to f3.';
const sse = (text: string) => new Response(`data: ${text}\n\nevent: done\ndata: \n\n`);
const fetchCoach = vi.fn<typeof fetch>();

beforeEach(() => {
  fetchCoach.mockReset().mockImplementation(async (url) => sse(url === '/api/coach/followup' ? answer : original));
  vi.stubGlobal('fetch', fetchCoach);
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const ask = () => fireEvent.click(screen.getByRole('button', { name: /why was this move/i }));
const input = () => screen.getByRole('textbox', { name: 'Ask the coach…' });
const send = () => fireEvent.click(screen.getByRole('button', { name: 'Send' }));

describe('CoachPanel follow-ups', () => {
  it('prefills an editable question about the hint and keeps the original coaching thread', async () => {
    const draft = { fen: context.fen, pv_san: ['d4', 'Nf6', 'c4'] };
    const { rerender } = render(<CoachPanel systemConfigured request={hint} autoPlay debounceMs={0} fitViewport />);
    await screen.findByText(original);
    fireEvent.change(input(), { target: { value: 'What should I look at?' } });
    send();
    await screen.findByText(answer);

    rerender(<CoachPanel systemConfigured request={hint} autoPlay debounceMs={0} hintDraft={draft} fitViewport />);
    expect(screen.getByText(original)).toBeTruthy();
    expect(screen.getByText(answer)).toBeTruthy();
    const transcript = screen.getByRole('region', { name: 'Coach' });
    expect(transcript.contains(screen.getByText(original))).toBe(true);
    expect(transcript.contains(screen.getByText(answer))).toBe(true);
    expect(transcript.contains(input())).toBe(false);
    expect(input()).toBeInstanceOf(HTMLTextAreaElement);
    expect((input() as HTMLTextAreaElement).value).toBe('Why did Hint suggest d4? Why might they reply Nf6?');
    expect(document.activeElement).toBe(input());
    expect(fetchCoach).toHaveBeenCalledTimes(2);

    fireEvent.change(input(), { target: { value: 'Why Nf6 after d4?' } });
    send();
    await waitFor(() => expect(screen.getAllByText(answer)).toHaveLength(2));
    expect(JSON.parse(String(fetchCoach.mock.calls[2]?.[1]?.body))).toEqual({
      context: { kind: 'hint', ...draft, opening_advice: original },
      messages: [
        { role: 'user', text: 'What should I look at?' },
        { role: 'coach', text: answer },
        { role: 'user', text: 'Why Nf6 after d4?' },
      ],
    });

    rerender(<CoachPanel systemConfigured request={hint} autoPlay debounceMs={0} hintDraft={{ ...draft, pv_san: ['e4'] }} fitViewport />);
    expect((input() as HTMLTextAreaElement).value).toBe('Why did Hint suggest e4?');
    expect(screen.getAllByText(answer)).toHaveLength(2);
  });

  it('offers chips after an explanation and sends a conversation with the same move context', async () => {
    render(<CoachPanel systemConfigured request={explain} />);
    expect(screen.queryByPlaceholderText('Ask the coach…')).toBeNull();
    ask();

    const chip = await screen.findByRole('button', { name: 'Why is g6 best?' });
    expect(screen.getByRole('button', { name: 'What happens after g6?' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'What was wrong with Nf6?' })).toBeTruthy();
    fireEvent.click(chip);
    expect(await screen.findByText(answer)).toBeTruthy();

    fireEvent.change(input(), { target: { value: 'What about Qe7?' } });
    send();
    expect(await screen.findByText('What about Qe7?')).toBeTruthy();
    const [url, init] = fetchCoach.mock.calls[2]!;
    expect(url).toBe('/api/coach/followup');
    expect(JSON.parse(String(init?.body))).toEqual({
      context,
      messages: [
        { role: 'user', text: 'Why is g6 best?' },
        { role: 'coach', text: answer },
        { role: 'user', text: 'What about Qe7?' },
      ],
    });
  });

  it('preserves a thread on an equivalent request and resets it on request or trigger changes', async () => {
    const { rerender } = render(<CoachPanel systemConfigured request={explain} />);
    ask();
    fireEvent.click(await screen.findByRole('button', { name: 'Why is g6 best?' }));
    await screen.findByText(answer);

    rerender(<CoachPanel systemConfigured request={() => explain()} />);
    expect(screen.getByText(answer)).toBeTruthy();

    const next = () => ({ url: '/api/coach/explain', body: { ...context, classification: 'good', fen: 'position two' } });
    rerender(<CoachPanel systemConfigured request={next} />);
    expect(screen.queryByText(answer)).toBeNull();
    expect(screen.queryByPlaceholderText('Ask the coach…')).toBeNull();
    ask();
    fireEvent.click(await screen.findByRole('button', { name: 'Why is g6 best?' }));
    expect(screen.queryByRole('button', { name: 'What was wrong with Nf6?' })).toBeNull();
    await screen.findByText(answer);

    rerender(<CoachPanel systemConfigured request={next} triggerKey="different puzzle" />);
    expect(screen.queryByText(answer)).toBeNull();
    expect(screen.queryByPlaceholderText('Ask the coach…')).toBeNull();
  });

  it('aborts an in-flight reply when changing positions and never appends it to the new explanation', async () => {
    let finish!: (response: Response) => void;
    const delayed = new Promise<Response>((resolve) => { finish = resolve; });
    const { rerender } = render(<CoachPanel systemConfigured request={explain} />);
    ask();
    const chip = await screen.findByRole('button', { name: 'What happens after g6?' });
    fetchCoach.mockReturnValueOnce(delayed);
    fireEvent.click(chip);
    const signal = fetchCoach.mock.calls[1]?.[1]?.signal;
    rerender(<CoachPanel systemConfigured request={explain} triggerKey="new move" />);
    expect(signal?.aborted).toBe(true);
    ask();
    await screen.findByRole('textbox', { name: 'Ask the coach…' });
    await act(async () => { finish(sse(answer)); });
    expect(screen.queryByText(answer)).toBeNull();
  });

  it('lets a player reply directly to the automatic coaching advice', async () => {
    render(<CoachPanel systemConfigured request={hint} autoPlay debounceMs={0} />);
    expect(screen.queryByPlaceholderText('Ask the coach…')).toBeNull();
    await screen.findByText(original);
    fireEvent.change(input(), { target: { value: 'What do you mean by that?' } });
    send();
    await screen.findByText(answer);
    expect(JSON.parse(String(fetchCoach.mock.calls[1]?.[1]?.body))).toEqual({
      context: { kind: 'advice', fen: context.fen, opening_advice: original },
      messages: [{ role: 'user', text: 'What do you mean by that?' }],
    });
  });

  it('hides follow-ups when muted or when the coach is unconfigured', async () => {
    const { rerender } = render(<CoachPanel systemConfigured request={explain} autoPlay debounceMs={0} />);
    await screen.findByRole('textbox', { name: 'Ask the coach…' });
    fireEvent.click(screen.getByRole('button', { name: 'Mute coach' }));
    expect(screen.queryByPlaceholderText('Ask the coach…')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Resume coach' }));
    expect(input()).toBeTruthy();

    rerender(<CoachPanel systemConfigured={false} request={explain} />);
    expect(screen.queryByPlaceholderText('Ask the coach…')).toBeNull();
  });

  it('keeps a failed question for retry and stops after six answered questions', async () => {
    render(<CoachPanel systemConfigured request={explain} />);
    ask();
    await screen.findByRole('textbox', { name: 'Ask the coach…' });
    expect(input().getAttribute('maxlength')).toBe('600');
    fetchCoach.mockResolvedValueOnce(new Response(null, { status: 429 }));
    fireEvent.change(input(), { target: { value: 'Why?' } });
    send();
    expect((await screen.findByRole('alert')).textContent).toContain('Too many questions');
    expect((input() as HTMLTextAreaElement).value).toBe('Why?');

    for (let i = 1; i <= 6; i++) {
      fireEvent.change(input(), { target: { value: `Question ${i}?` } });
      send();
      await waitFor(() => expect(screen.getAllByText(answer)).toHaveLength(i));
    }
    expect(screen.getByText('You’ve reached six follow-ups for this explanation.')).toBeTruthy();
    expect(screen.queryByPlaceholderText('Ask the coach…')).toBeNull();
    expect(fetchCoach.mock.calls.filter(([url]) => url === '/api/coach/followup')).toHaveLength(7);
  });
});
