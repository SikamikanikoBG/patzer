// "Find on my network" in Admin → System → Text-to-speech.

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Loader2, Search } from 'lucide-react';
import { api } from '../../api';
import { LANGUAGES, type Language } from '../../lib/languages';
import { serviceInfo, type TtsServiceId } from '../../lib/ttsServices';

export interface FoundServer { service: TtsServiceId; url: string; languages: Language[] }
interface Props {
  /** The address entered for a service now. */
  urlOf: (service: TtsServiceId) => string;
  onFound: (servers: FoundServer[]) => void;
  onUse: (server: FoundServer) => void;
}

export default function TtsFinder({ urlOf, onFound, onUse }: Props) {
  const { t } = useTranslation();
  const [host, setHost] = useState('');
  const [busy, setBusy] = useState(false);
  const [found, setFound] = useState<FoundServer[] | null>(null);
  const [failed, setFailed] = useState(false);

  async function find() {
    setBusy(true); setFailed(false); setFound(null);
    try {
      const r = await api.post<{ found: FoundServer[] }>('/api/admin/tts/detect', host.trim() ? { host: host.trim() } : {});
      setFound(r.found);
      onFound(r.found);
    } catch { setFailed(true); } finally { setBusy(false); }
  }

  return (
    <div className="rounded-lg border border-ink-200 p-3 dark:border-ink-700">
      <label className="label mb-1 block" htmlFor="tts-find-host">
        {t('admin.tts.findHost')}<span className="font-normal normal-case"> ({t('admin.tts.optional')})</span>
      </label>
      <div className="flex flex-wrap gap-2">
        <input
          id="tts-find-host" className="input min-w-0 flex-1 basis-48" dir="ltr" value={host} placeholder="192.168.1.10"
          onChange={(e) => setHost(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (!busy) void find(); } }}
        />
        <button type="button" onClick={find} disabled={busy} className="btn-secondary text-sm">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />} {t('admin.tts.find')}
        </button>
      </div>
      <p className="mt-1 text-xs text-ink-400">{t('admin.tts.findHelp')}</p>
      <div role="status">
        {failed && <p className="mt-2 text-sm text-bad">{t('admin.tts.err.invalid_input')}</p>}
        {found?.length === 0 && <p className="mt-2 text-sm text-ink-500">{t('admin.tts.foundNone')}</p>}
        {!!found?.length && (
          <>
            <p className="mt-2 text-sm text-accent-600">{t('admin.tts.found')}</p>
            <ul className="mt-1 space-y-1.5">
              {found.map((s) => {
                const used = urlOf(s.service) === s.url;
                return (
                  <li key={s.service + s.url} className="flex flex-wrap items-center gap-x-2 text-sm">
                    <span className="font-semibold">{serviceInfo(s.service)?.name}</span>
                    <span className="break-all font-mono text-xs text-ink-500" dir="ltr">{s.url}</span>
                    {used
                      ? <Check className="h-4 w-4 text-accent-600" aria-label={t('admin.tts.ready')} />
                      : <button type="button" className="font-semibold text-accent-600 hover:underline" onClick={() => onUse(s)}>{t('admin.tts.use')}</button>}
                    <span className="basis-full text-xs text-ink-400">{LANGUAGES.filter((l) => s.languages.includes(l.code)).map((l) => l.native).join(', ')}</span>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>
    </div>
  );
}
