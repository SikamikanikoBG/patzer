// Single source of truth for the UI languages. Adding a language = one entry
// here + a locale JSON + `LANGUAGES` in server/src/types.ts. Everything else
// (toggles, TTS, signup default) iterates this list.
export type Language = 'en' | 'bg' | 'es' | 'de' | 'ru' | 'fr' | 'uk' | 'ar' | 'fa';

export interface LanguageInfo {
  code: Language;
  /** Short badge used in the EN / BG / ES toggles. */
  short: string;
  /** The language's name in itself ("Deutsch", "Български"). Every picker
   *  shows this, never a translation: someone who switched to a language they
   *  can't read must still be able to find their own to switch back. */
  native: string;
  /** BCP-47 tag handed to the Web Speech API. */
  bcp47: string;
}

export const LANGUAGES: readonly LanguageInfo[] = [
  { code: 'en', short: 'EN', native: 'English', bcp47: 'en-US' },
  { code: 'bg', short: 'BG', native: 'Български', bcp47: 'bg-BG' },
  { code: 'es', short: 'ES', native: 'Español', bcp47: 'es-ES' },
  { code: 'de', short: 'DE', native: 'Deutsch', bcp47: 'de-DE' },
  { code: 'ru', short: 'RU', native: 'Русский', bcp47: 'ru-RU' },
  { code: 'fr', short: 'FR', native: 'Français', bcp47: 'fr-FR' },
  { code: 'uk', short: 'UK', native: 'Українська', bcp47: 'uk-UA' },
  { code: 'ar', short: 'AR', native: 'العربية', bcp47: 'ar' },
  { code: 'fa', short: 'FA', native: 'فارسی', bcp47: 'fa-IR' },
] as const;

export const LANGUAGE_CODES: readonly Language[] = LANGUAGES.map((l) => l.code);

export function isLanguage(v: unknown): v is Language {
  return typeof v === 'string' && (LANGUAGE_CODES as readonly string[]).includes(v);
}

/** Map whatever i18next detected ("es-MX", "bg", "en-GB"…) onto a supported code. */
export function normalizeLanguage(detected: string | undefined | null): Language {
  const base = (detected ?? '').toLowerCase().split('-')[0];
  return isLanguage(base) ? base : 'en';
}

/** Languages written right to left: the page flips (dir="rtl"); the board,
 *  eval bar, graph and move list stay left to right. */
export const RTL_LANGUAGES: readonly Language[] = ['ar', 'fa'];

export function isRtl(lang: string | undefined | null): boolean {
  return (RTL_LANGUAGES as readonly string[]).includes((lang ?? '').toLowerCase().split('-')[0]!);
}

export function bcp47For(lang: Language): string {
  return LANGUAGES.find((l) => l.code === lang)?.bcp47 ?? 'en-US';
}
