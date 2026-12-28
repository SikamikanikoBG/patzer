import { useEffect, useState } from 'react';
import type { Language } from './languages';
import { canSpeak, onSpeechChange } from './tts';

/** Is there a voice for this language? Without one a "read aloud" button would do nothing. */
export function useCanSpeak(lang: Language): boolean {
  const [can, setCan] = useState(() => canSpeak(lang));
  useEffect(() => {
    const look = () => setCan(canSpeak(lang));
    look();
    return onSpeechChange(look);
  }, [lang]);
  return can;
}
