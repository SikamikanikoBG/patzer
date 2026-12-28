import type { Language } from './languages';

const BUT_PERSIAN: Language[] = ['en', 'bg', 'es', 'de', 'ru', 'fr', 'uk', 'ar'];

/** The text-to-speech services by the names people know them by. `reads` is
 *  what a local engine can read at best, shown before it is set up; after that
 *  the server itself is asked. */
export const TTS_SERVICES: readonly { id: TtsServiceId; name: string; cloud: boolean; reads?: readonly Language[] }[] = [
  { id: 'piper', name: 'Piper', cloud: false, reads: [...BUT_PERSIAN, 'fa'] },
  { id: 'kokoro', name: 'Kokoro', cloud: false, reads: ['en', 'es', 'fr'] },
  { id: 'supertonic', name: 'Supertonic', cloud: false, reads: BUT_PERSIAN },
  { id: 'chatterbox', name: 'Chatterbox', cloud: false, reads: ['en', 'es', 'de', 'ru', 'fr', 'ar'] },
  { id: 'openai', name: 'OpenAI-compatible', cloud: false },
  { id: 'elevenlabs', name: 'ElevenLabs', cloud: true },
  { id: 'google', name: 'Google Cloud', cloud: true },
  { id: 'azure', name: 'Microsoft Azure', cloud: true },
];
export type TtsServiceId = 'piper' | 'kokoro' | 'supertonic' | 'chatterbox' | 'openai' | 'elevenlabs' | 'google' | 'azure';

export const serviceInfo = (id: string) => TTS_SERVICES.find((s) => s.id === id);
