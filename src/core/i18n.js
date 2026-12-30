'use strict';
// Языки: каждый файл src/locales/<код>.json — один язык. Чтобы добавить новый, достаточно положить файл.
const fs = require('node:fs');
const path = require('node:path');

const DIR = path.join(__dirname, '..', 'locales');
const dicts = Object.fromEntries(fs.readdirSync(DIR).filter((f) => f.endsWith('.json'))
  .map((f) => [f.slice(0, -5), JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'))]));
let current = 'en';

// «auto» или пусто: первый знакомый язык системы, иначе английский
function resolve(choice, systemLocales = []) {
  for (const l of [choice, ...systemLocales]) {
    const code = String(l || '').toLowerCase().split(/[-_]/)[0];
    if (dicts[code]) return code;
  }
  return 'en';
}
function setLanguage(choice, systemLocales) { current = resolve(choice, systemLocales); return current; }
function t(key, params = {}) {
  const text = dicts[current][key] ?? dicts.en[key] ?? key;
  return text.replace(/\{(\w+)\}/g, (m, name) => (name in params ? String(params[name]) : m));
}
const language = () => current;
const languages = () => Object.entries(dicts).map(([code, d]) => [code, d._name]);
const dictionary = () => ({ ...dicts.en, ...dicts[current] });

module.exports = { t, setLanguage, resolve, language, languages, dictionary };
