import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isValidLanguage,
  LANGUAGE_OPTIONS,
  translate,
  TRANSLATIONS,
  type TranslationKey,
} from './translations.ts';

test('English, Tagalog, and Cebuano dictionaries share the exact same non-empty keys', () => {
  const enKeys = Object.keys(TRANSLATIONS.en).sort();
  const tlKeys = Object.keys(TRANSLATIONS.tl).sort();
  const cebKeys = Object.keys(TRANSLATIONS.ceb).sort();

  assert.deepEqual(tlKeys, enKeys, 'Tagalog keys must match English keys');
  assert.deepEqual(cebKeys, enKeys, 'Cebuano keys must match English keys');

  for (const lang of ['en', 'tl', 'ceb'] as const) {
    for (const key of enKeys as TranslationKey[]) {
      const value = TRANSLATIONS[lang][key];
      assert.equal(typeof value, 'string');
      assert.ok(value.trim().length > 0, `Empty translation for ${lang}.${key}`);
    }
  }
});

test('isValidLanguage accepts en, tl, ceb and rejects invalid values', () => {
  assert.equal(LANGUAGE_OPTIONS.length, 3);
  assert.equal(isValidLanguage('en'), true);
  assert.equal(isValidLanguage('tl'), true);
  assert.equal(isValidLanguage('ceb'), true);
  assert.equal(isValidLanguage('fr'), false);
  assert.equal(isValidLanguage(null), false);
});

test('translate returns basic everyday words in each language', () => {
  assert.equal(translate('en', 'auth.tabSignIn'), 'Sign In');
  assert.equal(translate('tl', 'auth.tabSignIn'), 'Mag-sign In');
  assert.equal(translate('ceb', 'auth.tabSignIn'), 'Sulod');
  assert.equal(translate('ceb', 'fin.kpiNetProfit'), 'Tinuod nga Ginansya');
  assert.equal(translate('tl', 'fin.kpiNetProfit'), 'Tunay na Tubo');
});
