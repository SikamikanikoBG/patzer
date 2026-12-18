import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CoachStreamError, readCoachStream } from '../lib/coachStream';
import { renderMarkdown, stripReasoning } from '../lib/markdown';
import { ThinkingDots } from './Spinner';

const MAX_FOLLOWUPS = 6;
const MAX_MESSAGE_LENGTH = 600;
const MISTAKE_CLASSES = new Set(['inaccuracy', 'mistake', 'blunder', 'miss']);

interface Turn {
  question: string;
  answer: string;
}

export interface CoachHintDraft {
  fen: string;
  pv_san: string[];
}

export default function CoachFollowups({ context, muted, hintDraft, openingAdvice }: {
  context: Record<string, unknown> | null;
  muted: boolean;
  hintDraft?: CoachHintDraft | null;
  openingAdvice?: string;
}) {
  const { t } = useTranslation();
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState('');
  const [pending, setPending] = useState('');
  const [error, setError] = useState('');
  const activeRequest = useRef<AbortController | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => () => activeRequest.current?.abort(), []);

  useEffect(() => {
    if (!hintDraft) {
      setDraft('');
      return;
    }
    const [move, reply] = hintDraft.pv_san;
    const question = t('coach.followup.whyHint', { move });
    setDraft(reply ? `${question} ${t('coach.followup.whyReply', { reply })}` : question);
    setError('');
  }, [hintDraft, t]);

  useEffect(() => {
    if (hintDraft && !muted && !pending) inputRef.current?.focus();
  }, [hintDraft, muted, pending]);

  const best = !hintDraft && typeof context?.best_san === 'string' ? context.best_san : '';
  const played = !hintDraft && typeof context?.played_san === 'string' ? context.played_san : '';
  const chips = best ? [t('coach.followup.whyBest', { best }), t('coach.followup.afterBest', { best })] : [];
  if (played && typeof context?.classification === 'string' && MISTAKE_CLASSES.has(context.classification)) {
    chips.push(t('coach.followup.whyPlayed', { played }));
  }
  const atLimit = turns.length >= MAX_FOLLOWUPS;

  async function ask(text: string) {
    const question = text.trim();
    const askContext = hintDraft ? { kind: 'hint', ...hintDraft, opening_advice: openingAdvice || undefined } : context;
    if (!askContext || muted || atLimit || activeRequest.current || !question || question.length > MAX_MESSAGE_LENGTH) return;
    const controller = new AbortController();
    activeRequest.current = controller;
    setDraft('');
    setError('');
    setPending(question);
    const messages = turns.flatMap((turn) => [
      { role: 'user', text: turn.question },
      { role: 'coach', text: turn.answer.slice(0, MAX_MESSAGE_LENGTH) },
    ]);
    messages.push({ role: 'user', text: question });

    try {
      const answer = stripReasoning(await readCoachStream('/api/coach/followup', { context: askContext, messages }, controller.signal)).trim();
      if (!answer) throw new CoachStreamError();
      if (!controller.signal.aborted) setTurns((previous) => [...previous, { question, answer }]);
    } catch (err) {
      if (!controller.signal.aborted) {
        setDraft((current) => current || question);
        setError(t(err instanceof CoachStreamError && err.status === 429 ? 'coach.followup.rateLimited' : 'coach.followup.error'));
      }
    } finally {
      activeRequest.current = null;
      if (!controller.signal.aborted) setPending('');
    }
  }

  if (muted) return null;

  return (
    <div className="mt-3 space-y-3 border-t border-ink-200 pt-3 dark:border-ink-700">
      <div role="log" className="space-y-3 text-sm">
        {turns.map((turn, index) => (
          <div key={index} className="space-y-1">
            <div dir="auto" className="whitespace-pre-wrap break-words rounded-md bg-ink-100 px-2 py-1 font-medium dark:bg-ink-800">{turn.question}</div>
            <div dir="auto" className="coach-md break-words [overflow-wrap:anywhere]" dangerouslySetInnerHTML={{ __html: renderMarkdown(turn.answer) }} />
          </div>
        ))}
        {pending && <div className="space-y-1">
          <div dir="auto" className="whitespace-pre-wrap break-words rounded-md bg-ink-100 px-2 py-1 font-medium dark:bg-ink-800">{pending}</div>
          <ThinkingDots label={t('coach.thinking')} />
        </div>}
      </div>
      {error && <p role="alert" className="text-sm text-bad">{error}</p>}
      {atLimit ? <p className="text-xs text-ink-500">{t('coach.followup.limit')}</p> : (
        <>
          {chips.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {chips.map((chip) => (
                <button key={chip} type="button" className="btn-secondary text-xs" disabled={!!pending} onClick={() => void ask(chip)}>
                  {chip}
                </button>
              ))}
            </div>
          )}
          <form className="flex items-end gap-2" onSubmit={(event) => { event.preventDefault(); void ask(draft); }}>
            <textarea
              ref={inputRef}
              rows={3}
              dir="auto"
              aria-label={t('coach.followup.placeholder')}
              placeholder={t('coach.followup.placeholder')}
              maxLength={MAX_MESSAGE_LENGTH}
              value={draft}
              disabled={!!pending}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }}
              className="input min-h-[3.75rem] max-h-[40vh] min-w-0 flex-1 scroll-mb-44 resize-y text-sm [field-sizing:content]"
            />
            <button type="submit" className="btn-primary shrink-0 text-xs" disabled={!!pending || !draft.trim()}>
              {t('coach.followup.send')}
            </button>
          </form>
        </>
      )}
    </div>
  );
}
