import assert from 'node:assert/strict';
import { test } from 'node:test';
import locales from '../app/locales.json' with { type: 'json' };
import { selectLocale } from '../mac/locales.mjs';
import webLocales from './locales.json' with { type: 'json' };

test('web-only copy covers every desktop locale and both Serbian scripts', () => {
  const keys = ['cpfOnly', 'download', 'drop', 'dropUnavailable', 'empty', 'list', 'privacy',
    'queueStorage', 'removeFile', 'theme', 'themeDark', 'themeLight', 'themeSystem'];
  assert.deepEqual(Object.keys(webLocales).sort(), locales.map(({ id }) => id).sort());
  for (const [id, strings] of Object.entries(webLocales)) {
    assert.deepEqual(Object.keys(strings).sort(), keys, id);
    for (const key of keys) assert.ok(strings[key].trim(), id + '.' + key);
  }
  assert.notEqual(webLocales.sr.download, webLocales['sr-Latn'].download);
  for (const [accept, expected] of [
    ['fa-IR', 'fa'], ['ar-EG', 'ar'], ['sr-Latn-RS', 'sr-Latn'],
    ['zh-TW', 'zh-Hant'], ['pt-BR', 'pt-BR'],
  ]) assert.equal(selectLocale(locales, null, [accept, 'en-US']).id, expected);
  assert.equal(selectLocale(locales, 'th', ['en-US']).id, 'th');
});
