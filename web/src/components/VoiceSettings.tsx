// Settings → Voice: which service reads, its voice and speed.

import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Volume2 } from 'lucide-react';
import { api } from '../api';
import type { Profile } from '../state/auth';
import { serviceInfo } from '../lib/ttsServices';
import { getVoices, onVoicesReady, speak, type SpeechInfo } from '../lib/tts';

interface Props { form: Profile; set: <K extends keyof Profile>(k: K, v: Profile[K]) => void }

export default function VoiceSettings({ form, set }: Props) {
  const { t, i18n } = useTranslation();
  const [deviceVoices, setDeviceVoices] = useState<SpeechSynthesisVoice[]>([]);
  useEffect(() => onVoicesReady(() => setDeviceVoices(getVoices())), []);

  const { data: info } = useQuery({ queryKey: ['tts'], queryFn: () => api.get<SpeechInfo>('/api/tts'), staleTime: 0 });
  const services = info?.services ?? [];
  const fallback = info?.by_language?.[form.language] ?? info?.default ?? 'browser';
  // A pick the admin has since removed counts as no pick.
  const picked = form.tts_service && (form.tts_service === 'browser' || services.includes(form.tts_service)) ? form.tts_service : null;
  const service = picked ?? fallback;
  const onDevice = service === 'browser';

  const remote = useQuery({
    queryKey: ['tts-voices', service, form.language],
    queryFn: () => api.get<{ voices: { id: string; name: string }[] }>(`/api/tts/voices?service=${service}&lang=${form.language}`),
    enabled: !onDevice,
    retry: false,
  });
  const voices = onDevice
    ? deviceVoices.filter((v) => v.lang.toLowerCase().startsWith(form.language)).map((v) => ({ id: v.voiceURI, name: `${v.name} (${v.lang})` }))
    : remote.data?.voices ?? [];
  const nameOf = (id: string) => (id === 'browser' ? t('settings.ttsBrowser') : serviceInfo(id)?.name ?? id);
  const problem = onDevice
    ? (voices.length === 0 ? 'settings.ttsNoVoices' : null)
    : remote.isError ? 'settings.ttsServiceDown' : remote.data && voices.length === 0 ? 'settings.ttsServiceNoVoice' : null;

  return (
    <>
      {services.length > 0 && (
        <div>
          <label className="label mb-1 block" htmlFor="tts-service">{t('settings.ttsService')}</label>
          <select
            id="tts-service"
            className="input"
            value={picked ?? ''}
            onChange={(e) => { set('tts_service', e.target.value || null); set('tts_voice', null); }}
          >
            <option value="">{t('settings.ttsServiceDefault', { name: nameOf(fallback) })}</option>
            <option value="browser">{t('settings.ttsBrowser')}</option>
            {services.map((id) => <option key={id} value={id}>{nameOf(id)}</option>)}
          </select>
          {serviceInfo(service)?.cloud && <p className="mt-1 text-xs text-ink-400">{t('settings.ttsCloudNote', { name: nameOf(service) })}</p>}
        </div>
      )}
      <div>
        <label className="label mb-1 block" htmlFor="tts-voice">{t('settings.ttsVoice')}</label>
        <select
          id="tts-voice"
          className="input"
          value={voices.some((v) => v.id === form.tts_voice) ? form.tts_voice! : ''}
          onChange={(e) => set('tts_voice', e.target.value || null)}
        >
          <option value="">{t('settings.ttsVoiceNone')}</option>
          {voices.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
        </select>
        {problem && <p className="mt-1 text-xs text-ink-400">{t(problem)}</p>}
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className="label mb-1 block" htmlFor="tts-rate">{t('settings.ttsRate')}: <span className="font-mono text-ink-700 dark:text-ink-200">{form.tts_rate.toFixed(2)}</span></label>
          <input id="tts-rate" type="range" min={0.5} max={2} step={0.05} value={form.tts_rate} onChange={(e) => set('tts_rate', Number(e.target.value))} className="w-full" />
        </div>
        {/* Only the device's voices can change their pitch. */}
        {onDevice && (
          <div>
            <label className="label mb-1 block" htmlFor="tts-pitch">{t('settings.ttsPitch')}: <span className="font-mono text-ink-700 dark:text-ink-200">{form.tts_pitch.toFixed(2)}</span></label>
            <input id="tts-pitch" type="range" min={0} max={2} step={0.05} value={form.tts_pitch} onChange={(e) => set('tts_pitch', Number(e.target.value))} className="w-full" />
          </div>
        )}
      </div>
      <button
        disabled={onDevice && voices.length === 0}
        onClick={() => speak(i18n.getFixedT(form.language)('settings.ttsPreviewText'), {
          service, voice: form.tts_voice, rate: form.tts_rate, pitch: form.tts_pitch, lang: form.language,
        })}
        className="btn-secondary self-start text-sm"
      >
        <Volume2 className="h-4 w-4" /> {t('settings.ttsPreview')}
      </button>
    </>
  );
}
