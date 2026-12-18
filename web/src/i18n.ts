import i18n from 'i18next';
import LanguageDetector from 'i18next-browser-languagedetector';
import { initReactI18next } from 'react-i18next';
import en from './locales/en.json';
import bg from './locales/bg.json';
import es from './locales/es.json';
import de from './locales/de.json';
import ru from './locales/ru.json';
import fr from './locales/fr.json';
import uk from './locales/uk.json';
import ar from './locales/ar.json';
import fa from './locales/fa.json';
import { LANGUAGE_CODES, isRtl } from './lib/languages';

// Arabic and Persian read right to left. Restore LTR when switching back.
i18n.on('languageChanged', (language) => {
  if (typeof document === 'undefined') return;
  document.documentElement.lang = language;
  document.documentElement.dir = isRtl(language) ? 'rtl' : 'ltr';
});

void i18n
  .use(LanguageDetector)
  .use(initReactI18next)
  .init({
    resources: { en: { translation: en }, bg: { translation: bg }, es: { translation: es }, de: { translation: de }, ru: { translation: ru }, fr: { translation: fr }, uk: { translation: uk }, ar: { translation: ar }, fa: { translation: fa } },
    fallbackLng: 'en',
    supportedLngs: [...LANGUAGE_CODES],
    interpolation: { escapeValue: false },
    detection: {
      order: ['localStorage', 'navigator'],
      caches: ['localStorage'],
      lookupLocalStorage: 'lang',
    },
  });

export default i18n;
