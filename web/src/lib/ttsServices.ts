/** The text-to-speech services by the names people know them by. */
export const TTS_SERVICES = [
  { id: 'piper', name: 'Piper', cloud: false },
  { id: 'openai', name: 'Kokoro / LocalAI', cloud: false },
  { id: 'elevenlabs', name: 'ElevenLabs', cloud: true },
  { id: 'google', name: 'Google Cloud', cloud: true },
  { id: 'azure', name: 'Microsoft Azure', cloud: true },
] as const;
export type TtsServiceId = (typeof TTS_SERVICES)[number]['id'];

export const serviceInfo = (id: string) => TTS_SERVICES.find((s) => s.id === id);
