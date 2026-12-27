// Admin → System → Text-to-speech: the services players can pick from, and the
// one used by everybody who has not picked. Saved by the page's Save button.

import { forwardRef, useEffect, useImperativeHandle, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, AudioLines, Check, CheckCircle2, Loader2, Volume2 } from 'lucide-react';
import { api } from '../../api';
import { LANGUAGES, normalizeLanguage } from '../../lib/languages';
import { loadSpeechService, playAudio } from '../../lib/tts';
import { TTS_SERVICES, serviceInfo, type TtsServiceId } from '../../lib/ttsServices';

export interface TextToSpeechHandle { /** false when something was not accepted */ save: () => Promise<boolean> }

type Saved = { default?: string; configured?: string[] } & Record<string, unknown>;
interface Field { name: string; label: 'url' | 'model' | 'key' | 'region'; placeholder?: string; secret?: boolean; optional?: boolean }

const FIELDS: Record<TtsServiceId, Field[]> = {
  piper: [{ name: 'tts_piper_url', label: 'url', placeholder: 'http://192.168.1.10:5000' }],
  openai: [
    { name: 'tts_openai_url', label: 'url', placeholder: 'http://192.168.1.10:8880' },
    { name: 'tts_openai_model', label: 'model', placeholder: 'tts-1', optional: true },
    { name: 'tts_openai_key', label: 'key', secret: true, optional: true },
  ],
  elevenlabs: [
    { name: 'tts_elevenlabs_key', label: 'key', secret: true },
    { name: 'tts_elevenlabs_model', label: 'model', placeholder: 'eleven_flash_v2_5', optional: true },
  ],
  google: [{ name: 'tts_google_key', label: 'key', secret: true }],
  azure: [
    { name: 'tts_azure_key', label: 'key', secret: true },
    { name: 'tts_azure_region', label: 'region', placeholder: 'westeurope' },
  ],
};
const KNOWN_ERRORS = ['unreachable', 'timeout', 'no_voice', 'invalid_input'];

const TextToSpeech = forwardRef<TextToSpeechHandle>(function TextToSpeech(_, ref) {
  const { t, i18n } = useTranslation();
  const [saved, setSaved] = useState<Saved>({});
  // Only what was changed here; '' for a key means "forget it".
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [tab, setTab] = useState<TtsServiceId>('piper');
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; msg: string } | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);

  useEffect(() => {
    api.get<Saved>('/api/admin/tts').then((d) => {
      setSaved(d ?? {});
      const first = TTS_SERVICES.find((s) => s.id === d?.default) ?? TTS_SERVICES.find((s) => d?.configured?.includes(s.id));
      if (first) setTab(first.id);
    }).catch(() => { /* the card stays empty; the rest of the page works */ });
  }, []);

  const valueOf = (f: Field) => edits[f.name] ?? (f.secret ? '' : String(saved[f.name] ?? ''));
  const keyStays = (f: Field) => !!f.secret && !!saved[`${f.name}_set`] && edits[f.name] === undefined;
  const ready = (id: TtsServiceId) => FIELDS[id].every((f) => f.optional || keyStays(f) || !!valueOf(f).trim());
  const choices = TTS_SERVICES.filter((s) => ready(s.id));
  const chosen = edits.default ?? saved.default ?? 'browser';
  const fallback = choices.some((s) => s.id === chosen) ? chosen : 'browser';

  function edit(name: string, value: string | undefined) {
    setEdits((e) => {
      const next = { ...e };
      if (value === undefined) delete next[name]; else next[name] = value;
      return next;
    });
    setResult(null); setSaveFailed(false);
  }

  const reason = (error?: string) => (KNOWN_ERRORS.includes(error ?? '') ? t(`admin.tts.err.${error}`) : error ?? t('admin.tts.err.unreachable'));

  useImperativeHandle(ref, () => ({
    async save() {
      if (Object.keys(edits).length === 0) return true;
      try {
        setSaved(await api.patch<Saved>('/api/admin/tts', { ...edits, default: fallback }));
        setEdits({});
        void loadSpeechService();
        return true;
      } catch {
        setSaveFailed(true);
        return false;
      }
    },
  }));

  async function test() {
    setTesting(true); setResult(null);
    const lang = normalizeLanguage(i18n.language);
    try {
      const own = Object.fromEntries(FIELDS[tab].filter((f) => edits[f.name]).map((f) => [f.name, edits[f.name]]));
      const r = await api.post<{ ok: boolean; languages?: string[]; audio?: string; error?: string }>(
        '/api/admin/test/tts', { service: tab, lang, text: t('settings.ttsPreviewText'), ...own },
      );
      if (!r.ok) { setResult({ ok: false, msg: reason(r.error) }); return; }
      const names = LANGUAGES.filter((l) => r.languages?.includes(l.code)).map((l) => l.native).join(', ');
      setResult({ ok: true, msg: t(r.audio ? 'admin.tts.testOk' : 'admin.tts.testNoLang', { languages: names }) });
      if (r.audio) await playAudio(Uint8Array.from(atob(r.audio), (ch) => ch.charCodeAt(0)).buffer);
    } catch (e) {
      setResult({ ok: false, msg: reason((e as { data?: { error?: string } }).data?.error) });
    } finally { setTesting(false); }
  }

  return (
    <section className="card overflow-hidden">
      <div className="flex items-center gap-3 border-b border-ink-100 bg-ink-50/60 px-5 py-3 dark:border-ink-700 dark:bg-ink-900/40">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-sky-500/15 text-sky-600">
          <AudioLines className="h-4 w-4" />
        </div>
        <div>
          <h2 className="font-semibold">{t('admin.tts.title')}</h2>
          <p className="text-xs text-ink-500">{t('admin.tts.desc')}</p>
        </div>
      </div>
      <div className="space-y-4 p-5">
        <div className="grid gap-3 sm:grid-cols-2">
          {[false, true].map((cloud) => (
            <div key={String(cloud)}>
              <div className="label mb-1">{t(cloud ? 'admin.tts.cloud' : 'admin.tts.local')}</div>
              <div className="flex flex-wrap gap-1.5">
                {TTS_SERVICES.filter((s) => s.cloud === cloud).map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    aria-pressed={tab === s.id}
                    onClick={() => { setTab(s.id); setResult(null); }}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm font-medium transition-colors ${
                      tab === s.id ? 'border-accent-500 bg-accent-500 text-white' : 'border-ink-200 text-ink-500 hover:text-ink-700 dark:border-ink-700 dark:hover:text-ink-200'
                    }`}
                  >
                    {ready(s.id) && <Check className="h-3.5 w-3.5" aria-label={t('admin.tts.ready')} />}
                    {s.name}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>

        <p className="text-sm text-ink-500">{t(`admin.tts.help.${tab}`)}</p>

        {FIELDS[tab].map((f) => (
          <div key={f.name}>
            <label className="label mb-1 block" htmlFor={f.name}>
              {t(`admin.tts.${f.label}`)}{f.optional && <span className="font-normal normal-case"> ({t('admin.tts.optional')})</span>}
            </label>
            <input
              id={f.name}
              className="input"
              type={f.secret ? 'password' : 'text'}
              autoComplete={f.secret ? 'new-password' : 'off'}
              value={valueOf(f)}
              placeholder={keyStays(f) ? '••••••••' : f.placeholder}
              // Emptying a key field goes back to the saved key; forgetting it has its own button.
              onChange={(e) => edit(f.name, f.secret && !e.target.value ? undefined : e.target.value)}
            />
            {keyStays(f) && (
              <p className="mt-1 text-xs text-ink-400">
                {t('admin.tts.keySaved')}{' '}
                <button type="button" className="font-semibold text-bad hover:underline" onClick={() => edit(f.name, '')}>{t('admin.tts.keyRemove')}</button>
              </p>
            )}
            {f.secret && edits[f.name] === '' && !!saved[`${f.name}_set`] && <p className="mt-1 text-xs text-amber-600 dark:text-amber-400">{t('admin.tts.keyRemoved')}</p>}
          </div>
        ))}

        {serviceInfo(tab)?.cloud && (
          <p className="flex items-start gap-1.5 text-xs text-amber-700 dark:text-amber-400">
            <AlertCircle className="mt-px h-3.5 w-3.5 shrink-0" /> {t('admin.tts.cloudNote')}
          </p>
        )}

        <div>
          <button type="button" onClick={test} disabled={testing || !ready(tab)} className="btn-secondary text-sm">
            {testing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Volume2 className="h-4 w-4" />} {t('admin.tts.test')}
          </button>
          {result && (
            <p role="status" className={`mt-2 flex items-start gap-1.5 text-sm ${result.ok ? 'text-accent-600' : 'text-bad'}`}>
              {result.ok ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" /> : <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />}
              <span className="min-w-0 break-words">{result.msg}</span>
            </p>
          )}
        </div>

        <div className="border-t border-ink-100 pt-4 dark:border-ink-700">
          <label className="label mb-1 block" htmlFor="tts-default">{t('admin.tts.default')}</label>
          <select id="tts-default" className="input" value={fallback} onChange={(e) => edit('default', e.target.value)}>
            <option value="browser">{t('settings.ttsBrowser')}</option>
            {choices.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <p className="mt-1 text-xs text-ink-400">{t('admin.tts.defaultHelp')}</p>
          {saveFailed && <p role="alert" className="mt-2 text-sm text-bad">{t('admin.tts.err.invalid_input')}</p>}
        </div>
      </div>
    </section>
  );
});

export default TextToSpeech;
