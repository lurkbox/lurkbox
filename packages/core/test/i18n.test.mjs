import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { t, setLanguage, resolveLanguage, LANGUAGES } from '../src/js/i18n.js';
import es from '../src/i18n/es.js';

const SRC = new URL('../src/js/', import.meta.url).pathname;
const files = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? files(path.join(dir, d.name)) : d.name.endsWith('.js') ? [path.join(dir, d.name)] : []));

/** Every t('…') key in the renderer's source (single-quoted literals, as the i18n.js header asks). */
export function sourceKeys() {
  const keys = new Set();
  for (const f of files(SRC)) {
    const src = fs.readFileSync(f, 'utf8');
    if (!/from '(\.\.\/|\.\/)+i18n\.js'/.test(src)) continue;
    for (const m of src.matchAll(/\bt\('((?:[^'\\]|\\.)*)'/g)) keys.add(m[1].replace(/\\(.)/g, '$1'));
  }
  return keys;
}

const DICTS = { es };

test('every language has every key in the source, and nothing else', () => {
  const keys = sourceKeys();
  assert.ok(keys.size > 100, `found ${keys.size} keys`);
  for (const [code, dict] of Object.entries(DICTS)) {
    const missing = [...keys].filter((k) => !(k in dict));
    const unused = Object.keys(dict).filter((k) => !keys.has(k));
    assert.deepEqual(missing, [], `${code} is missing translations`);
    assert.deepEqual(unused, [], `${code} has keys no code uses`);
  }
});

test('translations keep the {placeholders} of their key', () => {
  for (const [code, dict] of Object.entries(DICTS)) {
    for (const [k, v] of Object.entries(dict)) {
      const ph = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
      assert.deepEqual(ph(v), ph(k), `${code}: ${k}`);
      assert.ok(typeof v === 'string' && v.trim(), `${code}: empty translation for ${k}`);
    }
  }
});

test('t(): the current language, placeholders, English for unknown keys', () => {
  setLanguage('en');
  assert.equal(t('Sign out {login}?', { login: 'ana' }), 'Sign out ana?');
  setLanguage('es');
  assert.equal(t('Settings'), es.Settings);
  assert.equal(t('Sign out {login}?', { login: 'ana' }), es['Sign out {login}?'].replace('{login}', 'ana'));
  assert.equal(t('No such key'), 'No such key');
  setLanguage('xx');
  assert.equal(t('Settings'), 'Settings');
  setLanguage('en');
});

test('language choice: Auto follows the system when Lurkbox has it', () => {
  assert.deepEqual(LANGUAGES.map((l) => l.code), ['en', 'es']);
  assert.equal(resolveLanguage('auto', ['es-MX', 'en-US']), 'es');
  assert.equal(resolveLanguage('auto', ['de-DE', 'en-US']), 'en');
  assert.equal(resolveLanguage('auto', ['fr']), 'en');
  assert.equal(resolveLanguage('es', ['en-US']), 'es');
  assert.equal(resolveLanguage('zz', ['es']), 'en');
});
