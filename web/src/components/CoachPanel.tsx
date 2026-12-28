import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { Sparkles, Volume2, VolumeX, Pause, Play, Info, GraduationCap, Puzzle } from 'lucide-react';
import { useAuth } from '../state/auth';
import { speak, cancel as cancelSpeak } from '../lib/tts';
import { useCanSpeak } from '../lib/useCanSpeak';
import { renderMarkdown, stripReasoning } from '../lib/markdown';
import { CoachStreamError, readCoachStream, type CoachAction } from '../lib/coachStream';
import { moodFor } from './CoachBubble';
import CoachCharacter from './CoachCharacter';
import CoachFollowups, { type CoachHintDraft } from './CoachFollowups';
import { ThinkingDots } from './Spinner';

const MUTE_STORAGE_KEY = 'coach.mute';

type CoachRequest = { url: string; body: Record<string, unknown> };
export type { CoachAction } from '../lib/coachStream';

interface Props {
  systemConfigured: boolean;
  request: (() => CoachRequest) | null;
  /** When true, auto-fetches whenever `triggerKey` changes (debounced). */
  autoPlay?: boolean;
  /** Changes to this value re-trigger the request in autoPlay mode. */
  triggerKey?: string | number;
  /** Debounce in ms before firing in autoPlay mode (default 600). */
  debounceMs?: number;
  /** Compact rendering for tight spaces. */
  compact?: boolean;
  hintDraft?: CoachHintDraft | null;
  /** The coach itself next to its name. Off where it is on the screen already. */
  avatar?: boolean;
  /** Keep the Play composer visible while the conversation scrolls. */
  fitViewport?: boolean;
}

export default function CoachPanel({ systemConfigured, request, triggerKey, ...props }: Props) {
  const { t } = useTranslation();
  if (!systemConfigured) {
    return <div className="card p-4 text-sm text-ink-500">{t('coach.notConfigured')}</div>;
  }
  // Callers create fresh request functions during ordinary renders. A change
  // to the URL, payload or trigger identifies a new move or puzzle.
  const context = request?.() ?? null;
  return <CoachExplanation key={JSON.stringify([triggerKey, context])} request={context} {...props} />;
}

function CoachExplanation({ request, autoPlay, debounceMs = 600, compact, hintDraft, fitViewport, avatar = true }: {
  request: CoachRequest | null;
  autoPlay?: boolean;
  debounceMs?: number;
  compact?: boolean;
  hintDraft?: CoachHintDraft | null;
  fitViewport?: boolean;
  avatar?: boolean;
}) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const [conversationId] = useState(() => fitViewport
    ? Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('')
    : undefined);
  const traceConversation = user?.profile.coach_trace_enabled ? conversationId : undefined;
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actions, setActions] = useState<CoachAction[]>([]);
  const [speaking, setSpeaking] = useState(false);
  const [answerReady, setAnswerReady] = useState(false);
  // The exact request body sent on the most-recent ask, surfaced via the
  // "Show context" toggle so the user can see what FACTS the LLM had to work
  // with — answers "what is actually being injected into the prompt?"
  const [lastBody, setLastBody] = useState<Record<string, unknown> | null>(null);
  const [showContext, setShowContext] = useState(false);
  // Mute state persists across mount/unmount (jumping to ply 0 unmounts the
  // panel; without persistence, the user's mute would silently reset).
  const [muted, setMutedState] = useState<boolean>(() => {
    try { return localStorage.getItem(MUTE_STORAGE_KEY) === '1'; } catch { return false; }
  });
  const setMuted = (v: boolean) => {
    setMutedState(v);
    try { localStorage.setItem(MUTE_STORAGE_KEY, v ? '1' : '0'); } catch { /* ignore */ }
  };
  // `ask()` closes over `muted` at the render that created it, so muting
  // mid-request left the finally-block below reading a stale `false` and the
  // coach spoke anyway — the mute button looked broken. Read it from a ref.
  const mutedRef = useRef(muted);
  mutedRef.current = muted;
  const abortRef = useRef<AbortController | null>(null);
  const timerRef = useRef<number | null>(null);

  async function ask() {
    if (!request) return;
    cancelSpeak(); setSpeaking(false);
    abortRef.current?.abort();
    const ac = new AbortController(); abortRef.current = ac;

    setText(''); setBusy(true); setError(null); setActions([]); setAnswerReady(false);
    const { url, body } = request;
    setLastBody(body);
    try {
      const answer = await readCoachStream(url, { ...body, conversation_id: traceConversation }, ac.signal, { onText: setText, onActions: setActions });
      if (ac.signal.aborted) return;
      setAnswerReady(!!stripReasoning(answer).trim());
      if (autoPlay && answer.trim() && user?.profile.tts_enabled && !mutedRef.current) {
        playTts(answer);
      }
    } catch (e) {
      if (!ac.signal.aborted) setError(e instanceof CoachStreamError && !e.status ? t('coach.error') : (e as Error).message);
    } finally {
      if (!ac.signal.aborted) setBusy(false);
    }
  }

  const canRead = useCanSpeak(user?.profile.language ?? 'en');
  function playTts(s?: string) {
    const content = s ?? text;
    if (!content.trim() || !user || mutedRef.current) return;
    setSpeaking(true);
    const u = speak(content, {
      voice: user.profile.tts_voice,
      rate: user.profile.tts_rate,
      pitch: user.profile.tts_pitch,
      lang: user.profile.language,
    });
    if (u) u.onend = () => setSpeaking(false);
    else setSpeaking(false); // no voice for the language
  }

  function toggleMute() {
    if (muted) { setMuted(false); return; }
    setMuted(true);
    abortRef.current?.abort();
    cancelSpeak(); setSpeaking(false); setBusy(false);
    if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
  }

  // The keyed panel remounts on a new position. Resuming a completed
  // explanation preserves its thread and only reschedules interrupted asks.
  useEffect(() => {
    if (!autoPlay || !request || muted || answerReady) return;
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => { void ask(); }, debounceMs);
    return () => { if (timerRef.current) clearTimeout(timerRef.current); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoPlay, muted]);

  useEffect(() => () => { abortRef.current?.abort(); cancelSpeak(); }, []);

  const openingAdvice = answerReady ? stripReasoning(text).trim().slice(0, 2000) : '';
  let followupContext: Record<string, unknown> | null = null;
  if (answerReady && request?.url === '/api/coach/explain') followupContext = request.body;
  if (answerReady && request?.url === '/api/coach/hint') {
    followupContext = {
      kind: 'advice',
      fen: request.body.fen,
      history: request.body.history,
      opening_advice: openingAdvice,
    };
  }

  const contextDetails = showContext && lastBody && (
    <details open className="mt-3 rounded-lg border border-ink-200 bg-ink-50 p-2 text-xs dark:border-ink-700 dark:bg-ink-900/40">
      <summary className="cursor-pointer text-ink-500">{t('coach.contextSent')}</summary>
      <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-all font-mono text-[11px] leading-snug text-ink-600 dark:text-ink-300">
        {JSON.stringify(lastBody, null, 2)}
      </pre>
    </details>
  );

  const transcript = (
    <>
      {muted && <div className="text-sm italic text-ink-400">{t('coach.muted')}</div>}
      {!muted && busy && !text && <ThinkingDots label={t('coach.thinking')} />}
      {!muted && text && (
        <div
          // The coach's white speech bubble, as in Game Review.
          className="coach-md min-w-0 break-words rounded-lg bg-white p-3 text-[15px] leading-relaxed text-[#312e2b] shadow-soft ring-1 ring-black/5"
          style={{ overflowWrap: 'anywhere', wordBreak: 'break-word' }}
          dangerouslySetInnerHTML={{ __html: renderMarkdown(stripReasoning(text)) }}
        />
      )}
      {!muted && !busy && actions.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-2">
          {actions.map((a) => a.kind === 'learn' ? (
            <Link key={`learn-${a.lesson}`} to={`/learn?lesson=${encodeURIComponent(a.lesson)}`} className="btn-secondary text-xs">
              <GraduationCap className="h-3.5 w-3.5" /> {t('coach.next.learn')}
            </Link>
          ) : (
            <Link key="train" to="/train" className="btn-secondary text-xs">
              <Puzzle className="h-3.5 w-3.5" /> {t('coach.next.train')}
            </Link>
          ))}
        </div>
      )}
      {!muted && busy && text && (
        <div className="mt-2 text-xs text-ink-400"><ThinkingDots /></div>
      )}
      {!muted && error && <div className="rounded-lg border border-bad/30 bg-bad/10 px-3 py-2 text-sm text-bad">{error}</div>}
      {fitViewport && contextDetails}
    </>
  );

  return (
    <div className={`card overflow-hidden ${compact ? 'p-3' : 'p-4'} ${fitViewport
      ? 'flex max-h-[calc(100dvh-12rem)] flex-col lg:max-h-[max(16rem,calc(100dvh-30rem))] lg:shrink-0'
      : ''}`}>
      <div className="mb-2 flex shrink-0 items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2 font-semibold">
          {avatar ? (
            <CoachCharacter
              size={48}
              mood={moodFor(answerReady ? String(request?.body.classification ?? '') : '')}
              talking={!muted && (speaking || (busy && !!text))}
              busy={!muted && busy && !text}
            />
          ) : <Sparkles className="h-4 w-4 shrink-0 text-accent-500" />}
          <span className="truncate">{t('coach.title')}</span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {!autoPlay && request && (
            <button onClick={ask} disabled={busy} className="btn-secondary text-xs">
              {t('coach.askExplain', { cls: '?' })}
            </button>
          )}
          {(autoPlay || hintDraft) && (
            <button
              onClick={toggleMute}
              className="btn-ghost p-1.5"
              title={muted ? t('coach.resume') : t('coach.mute')}
            >
              {muted ? <Play className="h-4 w-4" /> : <Pause className="h-4 w-4" />}
            </button>
          )}
          {lastBody && (
            <button
              onClick={() => setShowContext((s) => !s)}
              className={`btn-ghost p-1.5 ${showContext ? 'text-accent-600' : ''}`}
              title={t('coach.showFacts')}
            >
              <Info className="h-4 w-4" />
            </button>
          )}
          {text && !muted && (
            speaking
              ? <button onClick={() => { cancelSpeak(); setSpeaking(false); }} className="btn-ghost p-1.5"><VolumeX className="h-4 w-4" /></button>
              : <button onClick={() => playTts()} disabled={!canRead} title={canRead ? undefined : t('settings.ttsNoVoices')} className="btn-ghost p-1.5 disabled:opacity-40"><Volume2 className="h-4 w-4" /></button>
          )}
        </div>
      </div>
      {(fitViewport || followupContext || hintDraft) ? (
        <CoachFollowups
          context={followupContext}
          muted={muted}
          hintDraft={hintDraft}
          openingAdvice={openingAdvice}
          conversationId={traceConversation}
          fitViewport={fitViewport}
        >
          {transcript}
        </CoachFollowups>
      ) : transcript}
      {!fitViewport && contextDetails}
    </div>
  );
}
