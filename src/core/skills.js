'use strict';
// Навыки — это только текст запроса. Они не выполняют код, поэтому чужой навык нельзя использовать для взлома.
const fs = require('node:fs');
const path = require('node:path');

const SCOPES = ['page', 'tabs', 'memory', 'none'];

const BUILTIN = [
  { id: 'summary', title: 'Кратко о странице', scope: 'page', prompt: 'Перескажи главное: 5 пунктов, цифры и сроки отдельно.' },
  { id: 'compare', title: 'Сравнить вкладки', scope: 'tabs', prompt: 'Сравни предложения из источников таблицей: возможности, цены, условия. Отметь, чего нет в источниках.' },
  { id: 'account', title: 'Досье клиента', scope: 'page', prompt: 'Составь карточку компании: чем занимается, технологии, сигналы закупок, гипотезы продаж. Отделяй факты от предположений.' },
  { id: 'letter', title: 'Черновик письма клиенту', scope: 'page', prompt: 'Напиши короткое деловое письмо этой компании с конкретным поводом из страницы. Ничего не выдумывай.' },
  { id: 'recheck', title: 'Что устарело', scope: 'memory', prompt: 'Собери, что известно по теме из моей памяти, с датами. Отметь, что могло устареть и что стоит перепроверить.' },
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
  return [...BUILTIN, ...own];
}

module.exports = { load, BUILTIN, SCOPES };
