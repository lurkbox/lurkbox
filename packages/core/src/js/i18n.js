// Translations. Visible text is written in English in the code and goes through t(): t('Sign out'), or with values
// t('Sign out {name}?', { name }). The English text is the key; each language is a plain object of key → translation
// in src/i18n/<code>.js. A key missing from a language shows the English text (and test/i18n.test.mjs fails, so every
// language stays complete). Keys are found by that test in the source, so pass t() a literal string, never a variable.
import es from '../i18n/es.js';

export const LANGUAGES = Object.freeze([
  { code: 'en', label: 'English' },
  { code: 'es', label: 'Español' },
]);
const DICTS = { es };

let lang = 'en';

/** 'auto' (the system's language when Lurkbox has it, else English) or a code from LANGUAGES → the code in use. */
export function resolveLanguage(setting, system = (typeof navigator !== 'undefined' && (navigator.languages || [navigator.language])) || []) {
  const known = (c) => LANGUAGES.some((l) => l.code === c);
  if (setting && setting !== 'auto') return known(setting) ? setting : 'en';
  for (const s of [].concat(system || [])) {
    const base = String(s || '').toLowerCase().split(/[-_]/)[0];
    if (known(base)) return base;
  }
  return 'en';
}

export function setLanguage(code) {
  lang = DICTS[code] || code === 'en' ? code : 'en';
  if (typeof document !== 'undefined' && document.documentElement) document.documentElement.lang = lang;
  return lang;
}

export function currentLanguage() { return lang; }

/** The text in the current language, with {name} placeholders filled from `vars`. */
export function t(text, vars) {
  const dict = DICTS[lang];
  let s = (dict && dict[text]) || text;
  if (vars) s = s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
  return s;
}
