'use strict';
// Навыки — это только текст запроса. Они не выполняют код, поэтому чужой навык нельзя использовать для взлома.
const fs = require('node:fs');
const path = require('node:path');
const { t } = require('./i18n');

const SCOPES = ['page', 'tabs', 'memory', 'none'];

const BUILTIN = [
  { id: 'summary', scope: 'page' },
  { id: 'compare', scope: 'tabs' },
  { id: 'account', scope: 'page' },
  { id: 'letter', scope: 'page' },
  { id: 'recheck', scope: 'memory' },
];

function load(dir) {
  const own = [];
  try {
    fs.mkdirSync(dir, { recursive: true });
    for (const name of fs.readdirSync(dir).filter((n) => n.endsWith('.json')).slice(0, 100)) {
      try {
        const s = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
        if (typeof s.title !== 'string' || typeof s.prompt !== 'string' || !SCOPES.includes(s.scope)) continue;
        own.push({ id: 'user:' + name.slice(0, -5), title: s.title.slice(0, 80), scope: s.scope, prompt: s.prompt.slice(0, 4000) });
      } catch { /* повреждённый файл пропускаем */ }
    }
  } catch { /* каталога нет и создать нельзя */ }
  return [...BUILTIN.map((s) => ({ id: s.id, scope: s.scope, title: t(`skill.${s.id}`), prompt: t(`skill.${s.id}.p`) })), ...own];
}

// Свой навык это файл с текстом запроса: им можно делиться, и он ничего не исполняет
function save(dir, { prompt, scope }) {
  const text = String(prompt || '').trim().slice(0, 4000);
  if (!text || !SCOPES.includes(scope)) throw new Error(t('need.question'));
  fs.mkdirSync(dir, { recursive: true });
  const id = `my-${Date.now()}`;
  fs.writeFileSync(path.join(dir, id + '.json'), JSON.stringify({ title: text.split('\n')[0].slice(0, 60), scope, prompt: text }, null, 2), { mode: 0o600 });
  return 'user:' + id;
}

module.exports = { save, load, BUILTIN, SCOPES };
