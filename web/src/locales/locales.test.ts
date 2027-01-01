import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createInstance } from 'i18next';
import en from './en.json';
import ar from './ar.json';
import fa from './fa.json';
import de from './de.json';
import learnEn from './learn/en.json';
import learnDe from './learn/de.json';
import learnBg from './learn/bg.json';
import learnRu from './learn/ru.json';
import learnFr from './learn/fr.json';
import learnUk from './learn/uk.json';
import learnAr from './learn/ar.json';
import learnFa from './learn/fa.json';
import ru from './ru.json';
import uk from './uk.json';
import bg from './bg.json';
import es from './es.json';
import fr from './fr.json';
import { loadLearnTexts } from '../learn/content';
import { goalText } from '../lib/goalText';

type Tree = { [k: string]: string | Tree };

function flatten(tree: Tree, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(tree)) {
    if (typeof v === 'string') out[prefix + k] = v;
    else Object.assign(out, flatten(v, `${prefix}${k}.`));
  }
  return out;
}

const placeholders = (s: string) => (s.match(/{{\s*\w+\s*}}/g) ?? []).sort();

// i18next silently falls back to English for a missing key, so a gap in a
// locale never shows up as an error — only as an English word in the middle
// of a German screen. Pin German to full parity with English.
describe('de locale', () => {
  const enFlat = flatten(en as Tree);
  const deFlat = flatten(de as Tree);

  it('has every key that en has, and nothing else', () => {
    expect(Object.keys(deFlat).sort()).toEqual(Object.keys(enFlat).sort());
  });

  it('keeps every interpolation placeholder', () => {
    for (const key of Object.keys(enFlat)) {
      expect(placeholders(deFlat[key] ?? ''), key).toEqual(placeholders(enFlat[key]!));
    }
  });
});

// Bulgarian is complete too: same two plural forms as English.
describe('bg locale', () => {
  const enFlat = flatten(en as Tree);
  const bgFlat = flatten(bg as Tree);

  it('has every key that en has, and nothing else', () => {
    expect(Object.keys(bgFlat).sort()).toEqual(Object.keys(enFlat).sort());
  });

  it('keeps every interpolation placeholder', () => {
    for (const key of Object.keys(enFlat)) {
      expect(placeholders(bgFlat[key] ?? ''), key).toEqual(placeholders(enFlat[key]!));
    }
  });
});

// French is a full locale like German: any missing key would silently put an
// English sentence in the middle of a French screen, so we pin it here too.
describe('fr locale', () => {
  const enFlat = flatten(en as Tree);
  const frFlat = flatten(fr as Tree);

  it('has every key that en has, and nothing else', () => {
    expect(Object.keys(frFlat).sort()).toEqual(Object.keys(enFlat).sort());
  });

  it('keeps every interpolation placeholder', () => {
    for (const key of Object.keys(enFlat)) {
      expect(placeholders(frFlat[key] ?? ''), key).toEqual(placeholders(enFlat[key]!));
    }
  });
});

// Lesson texts have their own namespace; missing keys must not silently put
// English sentences into a translated lesson.
describe.each([['bg', learnBg], ['de', learnDe], ['ru', learnRu], ['fr', learnFr], ['uk', learnUk], ['ar', learnAr], ['fa', learnFa]] as const)('%s lesson texts', (lang, texts) => {
  const enFlat = flatten(learnEn as Tree);
  const translated = flatten(texts as Tree);

  it('has every key that en has, and nothing else', () => {
    expect(Object.keys(translated).sort()).toEqual(Object.keys(enFlat).sort());
  });

  it('keeps every placeholder and every bold mark', () => {
    for (const key of Object.keys(enFlat)) {
      expect(placeholders(translated[key] ?? ''), key).toEqual(placeholders(enFlat[key]!));
      // **bold** pairs must stay pairs, or the markers would show as text.
      expect((translated[key]!.match(/\*\*/g) ?? []).length % 2, key).toBe(0);
    }
  });

  it('loads the translated namespace used by lessons', async () => {
    await loadLearnTexts(lang);
    const { default: i18n } = await import('../i18n');
    for (const [key, value] of Object.entries(translated)) {
      expect(i18n.getResource(lang, 'learn', key), key).toBe(value);
    }
  });
});

// Russian has four CLDR plural categories (one / few / many / other) where
// English has two, and i18next does not fall back from a missing "_few" to
// "_other" — it falls back to English. So every pluralised English key must
// carry all four Russian forms, and everything else must match one to one.
describe('ru locale', () => {
  const enFlat = flatten(en as Tree);
  const ruFlat = flatten(ru as Tree);
  const PLURAL = /_(one|few|many|other)$/;
  const RU_FORMS = ['one', 'few', 'many', 'other'];

  it('has every key that en has, and nothing else', () => {
    const expected = new Set<string>();
    for (const key of Object.keys(enFlat)) {
      if (PLURAL.test(key)) for (const f of RU_FORMS) expected.add(key.replace(PLURAL, `_${f}`));
      else expected.add(key);
    }
    expect(Object.keys(ruFlat).sort()).toEqual([...expected].sort());
  });

  it('keeps every interpolation placeholder', () => {
    for (const [key, value] of Object.entries(ruFlat)) {
      const enKey = PLURAL.test(key) ? key.replace(PLURAL, '_other') : key;
      expect(placeholders(value), key).toEqual(placeholders(enFlat[enKey]!));
    }
  });

  it('uses Russian plurals for lesson and trainer counts', async () => {
    const i18n = createInstance();
    await i18n.init({ lng: 'ru', fallbackLng: 'en', resources: {
      en: { translation: en }, ru: { translation: ru },
    } });
    for (const [count, form] of [[1, 'one'], [2, 'few'], [5, 'many'], [11, 'many'],
      [21, 'one'], [22, 'few'], [25, 'many'], [1.5, 'other']] as const) {
      for (const key of ['learn.tasks', 'learn.starsGained', 'learn.play.wonMate',
        'openings.trainer.branchCount', 'openings.trainer.practiseBranches']) {
        expect(i18n.t(key, { count }), `${key}: ${count}`).toBe(
          ruFlat[`${key}_${form}`]!.replace('{{count}}', String(count)),
        );
      }
    }
  });
});

// Bulgarian and Spanish are partial (missing keys fall back to English), but
// the Home card is on everyone's first screen every day: its texts are in all
// locales.
describe('uk locale', () => {
  const enFlat = flatten(en as Tree);
  const ukFlat = flatten(uk as Tree);
  const PLURAL = /_(one|few|many|other)$/;
  const UK_FORMS = ['one', 'few', 'many', 'other'];

  it('has every key that en has, and nothing else', () => {
    const expected = new Set<string>();
    for (const key of Object.keys(enFlat)) {
      if (PLURAL.test(key)) for (const f of UK_FORMS) expected.add(key.replace(PLURAL, `_${f}`));
      else expected.add(key);
    }
    expect(Object.keys(ukFlat).sort()).toEqual([...expected].sort());
  });

  it('keeps every interpolation placeholder', () => {
    for (const [key, value] of Object.entries(ukFlat)) {
      const enKey = PLURAL.test(key) ? key.replace(PLURAL, '_other') : key;
      expect(placeholders(value), key).toEqual(placeholders(enFlat[enKey]!));
    }
  });

  it('uses Ukrainian plurals for lesson and trainer counts', async () => {
    const i18n = createInstance();
    await i18n.init({ lng: 'uk', fallbackLng: 'en', resources: {
      en: { translation: en }, uk: { translation: uk },
    } });
    for (const [count, form] of [[1, 'one'], [2, 'few'], [5, 'many'], [11, 'many'],
      [21, 'one'], [22, 'few'], [25, 'many'], [1.5, 'other']] as const) {
      for (const key of ['learn.tasks', 'learn.starsGained', 'learn.play.wonMate',
        'openings.trainer.branchCount', 'openings.trainer.practiseBranches']) {
        expect(i18n.t(key, { count }), `${key}: ${count}`).toBe(
          ukFlat[`${key}_${form}`]!.replace('{{count}}', String(count)),
        );
      }
    }
  });
});

describe.each([['de', de], ['ru', ru], ['uk', uk], ['bg', bg], ['es', es], ['fr', fr]] as const)('%s puzzle-of-the-day texts', (_lang, texts) => {
  it('has the Home card and its Puzzles-tab texts', () => {
    const flat = flatten(texts as Tree);
    for (const key of ['home.todayPuzzle', 'home.dailyOpen', 'home.dailySolved', 'home.dailyDone', 'home.dailyStart',
      'home.dailyStreak_one', 'home.dailyStreak_other', 'train.puzzles.allDone',
      'train.puzzles.daily.title', 'train.puzzles.daily.more', 'train.puzzles.daily.already']) {
      expect(flat[key], key).toBeTruthy();
    }
  });
});

describe.each([['bg', bg], ['es', es]] as const)('%s AI usage panel', (lang, texts) => {
  it('translates all usage keys and keeps their interpolation placeholders', () => {
    const english = flatten(en.admin.usage);
    const translated = flatten(texts.admin.usage);
    const categories = new Intl.PluralRules(lang).resolvedOptions().pluralCategories;
    const expected = new Map<string, string>();
    for (const [key, value] of Object.entries(english)) {
      if (key.endsWith('_other')) {
        for (const category of categories) expected.set(key.replace(/_other$/, `_${category}`), value);
      } else if (!key.endsWith('_one')) {
        expected.set(key, value);
      }
    }

    expect(Object.keys(translated).sort()).toEqual([...expected.keys()].sort());
    for (const [key, value] of expected) {
      expect(placeholders(translated[key]!), key).toEqual(placeholders(value));
    }
  });
});

// bg and es are not pinned to full parity with en, so a half-translated filter bar would go unnoticed.
describe.each([['bg', bg], ['es', es]] as const)('%s Game Review filters', (_lang, texts) => {
  it('translates every filter label', () => {
    const english = flatten(en.review.filter as Tree);
    const translated = flatten(((texts.review as Tree).filter ?? {}) as Tree);
    expect(Object.keys(translated).sort()).toEqual(Object.keys(english).sort());
    for (const key of Object.keys(english)) expect(translated[key], key).toBeTruthy();
  });
});

// Spanish still misses keys, which fall back to English. The texts it does have
// must keep what the app fills in (a name, a count).
describe('es locale', () => {
  it('keeps every interpolation placeholder in the texts it has', () => {
    const enFlat = flatten(en as Tree);
    for (const [key, value] of Object.entries(flatten(es as Tree))) {
      const source = enFlat[key] ?? enFlat[key.replace(/_many$/, '_other')];
      expect(source, key).toBeDefined();
      expect(placeholders(value), key).toEqual(placeholders(source!));
    }
  });
});

// Inviting someone, you pick your own colour everywhere (lobby.sendChallenge
// turns it into the invited player's), so every picker says "Your color".
describe('vs Friend colour label', () => {
  it('is your own colour, on the friend tab and on a player profile', () => {
    expect(flatten(en as Tree)['play.color']).toBe('Your color');
    for (const [page, from] of [['Play', 'function FriendTab('], ['PlayerProfile', 'function ChallengeBox(']] as const) {
      const src = readFileSync(fileURLToPath(new URL(`../pages/${page}.tsx`, import.meta.url)), 'utf8');
      const box = src.slice(src.indexOf(from));
      expect(box).toContain("t('play.color'");
      expect(box).toContain('lobby.sendChallenge(');
    }
  });
});

describe('goalText', () => {
  const t = ((key: string, opts?: Record<string, unknown>) => {
    const v = flatten(de as Tree)[key];
    if (v === undefined) return opts?.defaultValue as string;
    return v.replace(/{{(\w+)}}/g, (_, n: string) => String(opts?.[n] ?? ''));
  }) as never;

  it('renders a stored goal in the user language from its kind and metadata', () => {
    const goal = {
      kind: 'opening_play',
      title: 'Play 3 games in Sicilian Defense',
      description: '…',
      target: 3,
      metadata: { eco: 'B20', opening_name: 'Sicilian Defense', color: 'black' },
    };
    expect(goalText(t, goal).title).toBe('Spiele 3 Partien mit Sicilian Defense');
    expect(goalText(t, goal).description).toContain('als Schwarz');
  });

  it('falls back to the stored text for an unknown kind', () => {
    const goal = { kind: 'something_new', title: 'Stored title', description: 'Stored description', target: 1, metadata: null };
    expect(goalText(t, goal)).toEqual({ title: 'Stored title', description: 'Stored description' });
  });
});

describe('ar locale', () => {
  const enFlat = flatten(en as Tree);
  const arFlat = flatten(ar as Tree);
  const categories = ['zero', 'one', 'two', 'few', 'many', 'other'];

  it('has every UI key and all six Arabic plural forms', () => {
    const expected = new Set(Object.keys(enFlat));
    for (const key of Object.keys(enFlat)) {
      if (key.endsWith('_other')) {
        for (const category of categories) expected.add(key.replace(/_other$/, `_${category}`));
      }
    }
    expect(Object.keys(arFlat).sort()).toEqual([...expected].sort());
  });

  it('preserves interpolation placeholders in every form', () => {
    for (const [key, value] of Object.entries(arFlat)) {
      const source = enFlat[key] ?? enFlat[key.replace(/_(zero|two|few|many)$/, '_other')];
      expect(source, key).toBeDefined();
      expect(placeholders(value), key).toEqual(placeholders(source!));
    }
  });

  it('resolves Arabic plurals instead of falling back to English', async () => {
    const i18n = createInstance();
    await i18n.init({ lng: 'ar', fallbackLng: 'en', resources: {
      en: { translation: en }, ar: { translation: ar },
    } });
    for (const [count, form] of [[0, 'zero'], [1, 'one'], [2, 'two'], [3, 'few'], [11, 'many'], [100, 'other']] as const) {
      expect(i18n.t('learn.tasks', { count })).toBe(arFlat[`learn.tasks_${form}`]!.replace('{{count}}', String(count)));
    }
  });
});

// Persian has the same two plural categories as English (one / other), so it
// is pinned one to one like German and French. Persian numerals in the text
// are fine; the placeholders must survive untouched.
describe('fa locale', () => {
  const enFlat = flatten(en as Tree);
  const faFlat = flatten(fa as Tree);

  it('has every key that en has, and nothing else', () => {
    expect(Object.keys(faFlat).sort()).toEqual(Object.keys(enFlat).sort());
  });

  it('keeps every interpolation placeholder', () => {
    for (const key of Object.keys(enFlat)) {
      expect(placeholders(faFlat[key] ?? ''), key).toEqual(placeholders(enFlat[key]!));
    }
  });

  it('resolves Persian plurals instead of falling back to English', async () => {
    const i18n = createInstance();
    await i18n.init({ lng: 'fa', fallbackLng: 'en', resources: {
      en: { translation: en }, fa: { translation: fa },
    } });
    for (const [count, form] of [[1, 'one'], [2, 'other'], [100, 'other']] as const) {
      expect(i18n.t('learn.tasks', { count })).toBe(faFlat[`learn.tasks_${form}`]!.replace('{{count}}', String(count)));
    }
  });
});
