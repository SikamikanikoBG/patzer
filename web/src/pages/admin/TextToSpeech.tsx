// Admin → System → Text-to-speech: the services players can pick from, and the
// one used by everybody who has not picked. Saved by the page's Save button.

import { forwardRef, useEffect, useImperativeHandle, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, AudioLines, Check, CheckCircle2, Loader2, Volume2 } from 'lucide-react';
import { api } from '../../api';
import { LANGUAGES, LANGUAGE_CODES, normalizeLanguage, type Language } from '../../lib/languages';
import { loadSpeechService, playAudio } from '../../lib/tts';
import { TTS_SERVICES, serviceInfo, type TtsServiceId } from '../../lib/ttsServices';
import TtsFinder, { type FoundServer } from './TtsFinder';

export interface TextToSpeechHandle { /** false when something was not accepted */ save: () => Promise<boolean> }

type Saved = { default?: string; configured?: string[]; by_language?: Partial<Record<Language, string>> } & Record<string, unknown>;
interface Field { name: string; label: 'url' | 'model' | 'key' | 'region'; placeholder?: string; secret?: boolean; optional?: boolean }

const FIELDS: Record<TtsServiceId, Field[]> = {
  piper: [{ name: 'tts_piper_url', label: 'url', placeholder: 'http://192.168.1.10:5000' }],
  kokoro: [{ name: 'tts_kokoro_url', label: 'url', placeholder: 'http://192.168.1.10:8880' }],
  supertonic: [{ name: 'tts_supertonic_url', label: 'url', placeholder: 'http://192.168.1.10:7788' }],
  chatterbox: [{ name: 'tts_chatterbox_url', label: 'url', placeholder: 'http://192.168.1.10:8004' }],
  openai: [
    { name: 'tts_openai_url', label: 'url', placeholder: 'http://192.168.1.10:8080' },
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
  const [languageEdits, setLanguageEdits] = useState<Partial<Record<Language, string>>>({});
  // What each service said it reads; null when it did not answer.
  const [reads, setReads] = useState<Partial<Record<TtsServiceId, Language[] | null>>>({});
  const [tab, setTab] = useState<TtsServiceId>('piper');
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; msg: string } | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);

  const askLanguages = () => api.get<typeof reads>('/api/admin/tts/languages')
    .then((d) => setReads((known) => ({ ...known, ...d }))).catch(() => { /* only a hint */ });

  useEffect(() => {
    void askLanguages();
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

  const nameOf = (id: string) => (id === 'browser' ? t('settings.ttsBrowser') : serviceInfo(id)?.name ?? id);
  const native = (codes: readonly Language[]) => LANGUAGES.filter((l) => codes.includes(l.code)).map((l) => l.native).join(', ');
  const urlOf = (id: TtsServiceId) => valueOf(FIELDS[id][0]!);
  const live = ready(tab) ? reads[tab] : undefined;
  const known = live ?? serviceInfo(tab)?.reads;
  const lacks = known && LANGUAGE_CODES.filter((l) => !known.includes(l));

  const choiceFor = (lang: Language) => {
    const id = languageEdits[lang] ?? saved.by_language?.[lang] ?? '';
    return id === 'browser' || choices.some((s) => s.id === id) ? id : '';
  };
  // Leaves out the services that are known not to read the language.
  const choicesFor = (lang: Language) => choices.filter((s) => s.id === choiceFor(lang) || (reads[s.id] ?? s.reads ?? (s.id === 'openai' ? ticked.split(',') : LANGUAGE_CODES)).includes(lang));

  const ticked = (edits.tts_openai_langs ?? String(saved.tts_openai_langs ?? '')) || LANGUAGE_CODES.join();
  function tick(lang: Language) {
    const next = LANGUAGE_CODES.filter((l) => (l === lang) !== ticked.split(',').includes(l));
    if (next.length) edit('tts_openai_langs', next.join());
  }

  function use({ service, url, languages }: FoundServer) {
    edit(FIELDS[service][0]!.name, url);
    setReads((r) => ({ ...r, [service]: languages }));
    setTab(service);
  }
  /** Fills in what is still empty; nothing is kept until the page is saved. */
  function takeFound(servers: FoundServer[]) {
    const fresh = servers.filter((s, i) => !urlOf(s.service) && servers.findIndex((o) => o.service === s.service) === i);
    if (!fresh.length) return;
    fresh.forEach(use);
    const best = fresh.reduce((a, b) => (b.languages.length > a.languages.length ? b : a));
    setTab(best.service);
    // The first services ever: start with the one that reads the most languages.
    if (choices.length === 0) edit('default', best.service);
  }

  function edit(name: string, value: string | undefined) {
    setEdits((e) => {
      const next = { ...e };
      if (value === undefined) delete next[name]; else next[name] = value;
      return next;
    });
    // What a service said about its languages was for the old address or key.
    const owner = TTS_SERVICES.find((x) => name.startsWith(`tts_${x.id}_`));
    if (owner) setReads((r) => ({ ...r, [owner.id]: undefined }));
    setResult(null); setSaveFailed(false);
  }

  const reason = (error?: string) => (KNOWN_ERRORS.includes(error ?? '') ? t(`admin.tts.err.${error}`) : error ?? t('admin.tts.err.unreachable'));

  useImperativeHandle(ref, () => ({
    async save() {
      const languages = Object.entries(languageEdits);
      if (Object.keys(edits).length + languages.length === 0) return true;
      try {
        setSaved(await api.patch<Saved>('/api/admin/tts', {
          ...edits, default: fallback,
          ...(languages.length ? { by_language: Object.fromEntries(languages.map(([l, id]) => [l, id || null])) } : {}),
        }));
        setEdits({}); setLanguageEdits({});
        void askLanguages();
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
      const r = await api.post<{ ok: boolean; languages?: Language[]; audio?: string; error?: string }>(
        '/api/admin/test/tts', {
          service: tab, lang, text: t('settings.ttsPreviewText'), ...own, ...(tab === 'openai' ? { tts_openai_langs: ticked } : {}),
        },
      );
      if (!r.ok) { setResult({ ok: false, msg: reason(r.error) }); return; }
      setReads((all) => ({ ...all, [tab]: r.languages ?? [] }));
      setResult({ ok: true, msg: t(r.audio ? 'admin.tts.testOk' : 'admin.tts.testNoLang', { languages: native(r.languages ?? []) }) });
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
        <TtsFinder urlOf={urlOf} onFound={takeFound} onUse={use} />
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

        <div className="space-y-1 text-sm text-ink-500">
          <p>{t(`admin.tts.help.${tab}`)}</p>
          {known && <p><span className="font-semibold">{t(live ? 'admin.tts.reads' : 'admin.tts.canRead')}</span> {native(known)}</p>}
          {!!lacks?.length && <p className="text-amber-700 dark:text-amber-400"><span className="font-semibold">{t('admin.tts.lacks')}</span> {native(lacks)}</p>}
        </div>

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

        {tab === 'openai' && (
          <fieldset>
            <legend className="label mb-1">{t('admin.tts.ticked')}</legend>
            <div className="flex flex-wrap gap-x-4 gap-y-1.5">
              {LANGUAGES.map((l) => (
                <label key={l.code} className="inline-flex items-center gap-1.5 text-sm">
                  <input type="checkbox" checked={ticked.split(',').includes(l.code)} onChange={() => tick(l.code)} /> {l.native}
                </label>
              ))}
            </div>
            <p className="mt-1 text-xs text-ink-400">{t('admin.tts.tickedHelp')}</p>
          </fieldset>
        )}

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
          {choices.length > 0 && (
            <fieldset className="mt-4">
              <legend className="label mb-1">{t('admin.tts.byLanguage')}</legend>
              <p className="mb-2 text-xs text-ink-400">{t('admin.tts.byLanguageHelp')}</p>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {LANGUAGES.map((l) => (
                  <label key={l.code} className="block text-sm">
                    <span className="mb-1 block">{l.native}</span>
                    <select className="input" aria-label={l.native} value={choiceFor(l.code)} onChange={(e) => { setLanguageEdits((all) => ({ ...all, [l.code]: e.target.value })); setSaveFailed(false); }}>
                      <option value="">{t('admin.tts.sameAsDefault', { name: nameOf(fallback) })}</option>
                      <option value="browser">{t('settings.ttsBrowser')}</option>
                      {choicesFor(l.code).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                    </select>
                  </label>
                ))}
              </div>
            </fieldset>
          )}
          {saveFailed && <p role="alert" className="mt-2 text-sm text-bad">{t('admin.tts.err.invalid_input')}</p>}
        </div>
      </div>
    </section>
  );
});

export default TextToSpeech;
