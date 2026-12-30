'use strict';
// Компилятор контекста: в модель уходят только строки, связанные с вопросом. Простое совпадение слов, без модели.
const STOP = new Set(('что как это для при или если чтобы какие какой есть можно нужно будет были его она они также только очень ' +
  'what which this that with from have will your about there their page страница сайт').split(' '));

// грубая основа слова: первые пять букв, чтобы «цена» и «ценами» чаще совпадали
const stem = (w) => w.slice(0, w.length > 4 ? Math.max(4, Math.min(5, w.length - 1)) : w.length);
const words = (s) => (String(s).toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) || []).filter((w) => !STOP.has(w)).map(stem);
const keywords = (s) => new Set(words(s));
const overlap = (line, set) => new Set(words(line).filter((w) => set.has(w))).size;

function compile(question, text, budget = 4000) {
  const lines = String(text).split('\n').map((l) => l.trim()).filter(Boolean);
  const set = keywords(question);
  const scored = lines.map((l, i) => ({ i, n: overlap(l, set) })).filter((x) => x.n).sort((a, b) => b.n - a.n || a.i - b.i);
  // совпадений нет (например «перескажи»): честно оставляем всё
  if (!scored.length) return { text: lines.join('\n'), kept: lines.length, total: lines.length };
  const keep = new Set();
  let size = 0;
  for (const { i } of scored) {
    for (const j of [i, i - 1, i + 1]) {
      if (j < 0 || j >= lines.length || keep.has(j) || size + lines[j].length > budget) continue;
      keep.add(j);
      size += lines[j].length;
    }
  }
  return { text: [...keep].sort((a, b) => a - b).map((i) => lines[i]).join('\n'), kept: keep.size, total: lines.length };
}

// Межсетевой экран контекста: слова из чёрного списка не уходят в облачную модель
function redact(text, terms, mark) {
  let out = String(text), hits = 0;
  for (const term of terms.map((x) => String(x).trim()).filter((x) => x.length > 1)) {
    out = out.replace(new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu'), () => { hits++; return `[${mark}]`; });
  }
  return { text: out, hits };
}

module.exports = { redact, compile, keywords, overlap };
