'use strict';
// Обнаружение и маскирование чувствительных данных. Только локально.

function luhn(digits) {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
  }
  return sum % 10 === 0;
}

// Контрольная сумма ИИН/БИН Республики Казахстан
function validIin(s) {
  if (!/^\d{12}$/.test(s)) return false;
  const a = s.split('').map(Number);
  const sum = (w) => w.reduce((acc, k, i) => acc + k * a[i], 0) % 11;
  let c = sum([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  if (c === 10) c = sum([3, 4, 5, 6, 7, 8, 9, 10, 11, 1, 2]);
  return c !== 10 && c === a[11];
}

function validIban(s) {
  const v = s.replace(/\s/g, '').toUpperCase();
  if (v.length < 15 || v.length > 34) return false;
  const moved = v.slice(4) + v.slice(0, 4);
  let rem = 0;
  for (const ch of moved) {
    const n = parseInt(ch, 36);
    rem = (n > 9 ? rem * 100 + n : rem * 10 + n) % 97;
  }
  return rem === 1;
}

const RULES = [
  { type: 'SECRET', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g },
  { type: 'SECRET', re: /\b(?:sk-ant-[A-Za-z0-9_-]{20,}|sk-(?:proj-)?[A-Za-z0-9_-]{20,}|AIza[A-Za-z0-9_-]{30,}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,})\b/g },
  { type: 'SECRET', re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g },
  { type: 'SECRET', re: /((?:password|passwd|пароль|api[_-]?key|secret|token)\s*[:=]\s*)([^\s"',;<>]{6,})/gi, keepPrefix: true },
  { type: 'EMAIL', re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g },
  { type: 'IBAN', re: /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?\b/g, check: validIban },
  { type: 'CARD', re: /\b(?:\d{4}[ -]\d{6}[ -]\d{5}|\d{4}(?:[ -]\d{4}){2}[ -]\d{1,7}|\d{13,19})\b/g, check: (m) => luhn(m.replace(/\D/g, '')) },
  { type: 'IIN', re: /\b\d{12}\b/g, check: validIin },
  { type: 'PHONE', re: /(?<![\w+])(?:\+\d{1,3}|8)[\s-]?\(?\d{3}\)?[\s-]?\d{3}[\s-]?\d{2}[\s-]?\d{2}(?!\d)/g },
];

const ALWAYS = ['SECRET', 'CARD', 'IIN', 'IBAN'];
const ALL = [...ALWAYS, 'EMAIL', 'PHONE'];

// Возвращает { text, counts, map }. map нужен, чтобы локально вернуть значения в ответ модели.
function mask(input, types = ALL) {
  let text = String(input ?? '');
  const counts = {};
  const map = new Map();
  const seen = new Map();
  for (const rule of RULES) {
    if (!types.includes(rule.type)) continue;
    text = text.replace(rule.re, (...args) => {
      const match = args[0];
      const prefix = rule.keepPrefix ? args[1] : '';
      const value = rule.keepPrefix ? args[2] : match;
      if (rule.keepPrefix && value.startsWith('[')) return match;
      if (rule.check && !rule.check(value)) return match;
      let ph = seen.get(value);
      if (!ph) {
        counts[rule.type] = (counts[rule.type] || 0) + 1;
        ph = `[${rule.type}_${counts[rule.type]}]`;
        seen.set(value, ph);
        map.set(ph, value);
      }
      return prefix + ph;
    });
  }
  return { text, counts, map };
}

function unmask(text, map) {
  let out = String(text ?? '');
  for (const [ph, value] of map) out = out.split(ph).join(value);
  return out;
}

module.exports = { mask, unmask, luhn, validIin, validIban, ALWAYS, ALL };
