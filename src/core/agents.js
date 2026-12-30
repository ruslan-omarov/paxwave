'use strict';
// Агенты мониторинга. Один и тот же код работает в браузере и на сервере.
const { sha } = require('./store');
const { isWebUrl, cleanUrl } = require('./shield');
const { t, language } = require('./i18n');
const { mask, ALWAYS } = require('./pii');

const MIN_INTERVAL = 15; // минут
const MAX_BYTES = 3 * 1024 * 1024;

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–' };

function htmlToText(html) {
  return String(html)
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|template)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<\/?(p|div|li|h[1-6]|tr|br|section|article|header|footer|ul|ol|table)\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e) => {
      if (e[0] !== '#') return ENTITIES[e.toLowerCase()] ?? m;
      const code = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return code <= 0x10ffff ? String.fromCodePoint(code) : m;
    })
    .split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
}

function diffLines(before, after) {
  const a = new Set(before.split('\n'));
  const b = new Set(after.split('\n'));
  return { added: [...b].filter((l) => !a.has(l)), removed: [...a].filter((l) => !b.has(l)) };
}

async function fetchText(url, fetchImpl = fetch) {
  if (!isWebUrl(url)) throw new Error(t('agents.httponly'));
  const res = await fetchImpl(url, {
    signal: AbortSignal.timeout(20000),
    headers: { 'user-agent': 'PaxwaveAgent/0.1', accept: 'text/html,application/xhtml+xml,text/plain,application/json,application/atom+xml' },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > MAX_BYTES) break;
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  return (res.headers.get('content-type') || '').includes('json') ? raw : htmlToText(raw);
}

function createAgent(store, { name, urls, intervalMin = 1440 }) {
  const list = [...new Set((urls || []).map((u) => cleanUrl(String(u).trim())).filter(isWebUrl))];
  if (!list.length) throw new Error(t('agents.needurl'));
  const every = Math.max(MIN_INTERVAL, Math.round(Number(intervalMin) || 1440));
  const id = store.q('INSERT INTO agents(name, urls, interval_min, created) VALUES(?,?,?,?)')
    .run(String(name || new URL(list[0]).hostname).slice(0, 120), JSON.stringify(list), every, Date.now()).lastInsertRowid;
  store.log('user', 'agent.create', `${name || ''} ${list.join(' ')}`);
  return Number(id);
}

function listAgents(store) {
  return store.q('SELECT * FROM agents ORDER BY id').all().map((a) => ({ ...a, urls: JSON.parse(a.urls) }));
}

function deleteAgent(store, id) {
  for (const t of ['snapshots', 'runs']) store.q(`DELETE FROM ${t} WHERE agent_id=?`).run(id);
  store.q('DELETE FROM agents WHERE id=?').run(id);
  store.log('user', 'agent.delete', String(id));
}

async function runAgent(store, agent, fetchImpl) {
  const results = [];
  for (const url of agent.urls) {
    let status, added = [], removed = [];
    try {
      const text = mask(await fetchText(url, fetchImpl), ALWAYS).text.slice(0, 300000);
      const hash = sha(text);
      const prev = store.q('SELECT hash, text FROM snapshots WHERE agent_id=? AND url=?').get(agent.id, url);
      if (!prev) status = 'baseline';
      else if (prev.hash === hash) status = 'same';
      else {
        status = 'changed';
        ({ added, removed } = diffLines(prev.text, text));
      }
      store.q('INSERT OR REPLACE INTO snapshots(agent_id, url, hash, text) VALUES(?,?,?,?)').run(agent.id, url, hash, text);
    } catch (e) {
      status = 'error: ' + e.message;
    }
    store.q('INSERT INTO runs(agent_id, ts, url, status, added, removed) VALUES(?,?,?,?,?,?)')
      .run(agent.id, Date.now(), url, status, added.slice(0, 40).join('\n'), removed.slice(0, 40).join('\n'));
    store.log('agent:' + agent.name, 'fetch', `${url} → ${status}`);
    results.push({ url, status, added, removed });
  }
  store.q('UPDATE agents SET last_run=? WHERE id=?').run(Date.now(), agent.id);
  return results;
}

function dueAgents(store, now = Date.now()) {
  return listAgents(store).filter((a) => a.enabled && now - a.last_run >= a.interval_min * 60000);
}

function report(store, sinceMs = Date.now() - 86400000) {
  const rows = store.q(`SELECT r.*, a.name FROM runs r JOIN agents a ON a.id=r.agent_id
    WHERE r.ts >= ? ORDER BY a.name, r.ts DESC`).all(sinceMs);
  const changed = rows.filter((r) => r.status === 'changed');
  const errors = rows.filter((r) => r.status.startsWith('error'));
  const out = [`# ${t('report.title', { time: new Date().toLocaleString(language()) })}`,
    t('report.stats', { checks: rows.length, changes: changed.length, errors: errors.length }), ''];
  for (const r of changed) {
    out.push(`## ${r.name}: ${r.url}`, t('agent.checked', { time: new Date(r.ts).toLocaleString(language()) }));
    if (r.added) out.push('', t('report.added'), ...r.added.split('\n').map((l) => '+ ' + l));
    if (r.removed) out.push('', t('report.removed'), ...r.removed.split('\n').map((l) => '- ' + l));
    out.push('');
  }
  for (const r of errors) out.push(`${t('report.error')}: ${r.name} ${r.url}: ${r.status}`);
  return out.join('\n');
}

module.exports = { MIN_INTERVAL, htmlToText, diffLines, fetchText, createAgent, listAgents, deleteAgent, runAgent, dueAgents, report };
