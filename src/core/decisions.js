'use strict';
// Живые решения: вывод помнит свои источники и сообщает, когда они изменились по делу.
const { sha } = require('./store');
const { fetchText, diffLines } = require('./agents');
const { isWebUrl, cleanUrl } = require('./shield');
const { mask, ALWAYS } = require('./pii');
const { keywords, overlap } = require('./context');
const { t } = require('./i18n');

function init(store) {
  store.q(`CREATE TABLE IF NOT EXISTS decisions(id INTEGER PRIMARY KEY, title TEXT, conclusion TEXT, assumptions TEXT, created INTEGER, checked INTEGER DEFAULT 0)`).run();
  store.q(`CREATE TABLE IF NOT EXISTS decision_sources(decision_id INTEGER, url TEXT, text TEXT, hash TEXT, observed INTEGER,
    latest TEXT, status TEXT DEFAULT 'ok', PRIMARY KEY(decision_id, url))`).run();
}

const read = async (url, fetchImpl) => mask(await fetchText(url, fetchImpl), ALWAYS).text.slice(0, 300000);

async function create(store, { title, conclusion, assumptions, urls }, fetchImpl) {
  init(store);
  const list = [...new Set((urls || []).map((u) => cleanUrl(String(u).trim())).filter(isWebUrl))].slice(0, 20);
  const head = String(title || '').trim(), body = String(conclusion || '').trim();
  if (!head || !body || !list.length) throw new Error(t('dec.need'));
  // сначала читаем все источники: если один недоступен, решение не сохраняется наполовину
  const texts = await Promise.all(list.map((u) => read(u, fetchImpl)));
  const id = Number(store.q('INSERT INTO decisions(title, conclusion, assumptions, created, checked) VALUES(?,?,?,?,?)')
    .run(head.slice(0, 200), body.slice(0, 4000), String(assumptions || '').slice(0, 4000), Date.now(), Date.now()).lastInsertRowid);
  list.forEach((u, i) => store.q('INSERT INTO decision_sources(decision_id, url, text, hash, observed, latest) VALUES(?,?,?,?,?,?)')
    .run(id, u, texts[i], sha(texts[i]), Date.now(), texts[i]));
  store.log('user', 'decision.create', head);
  return id;
}

// Изменение важно, если изменившаяся строка говорит о том же, что и решение
function judge(decision, before, after) {
  const words = keywords(`${decision.title} ${decision.conclusion} ${decision.assumptions}`);
  const diff = diffLines(before, after);
  const hit = (line) => { const n = overlap(line, words); return n >= 2 || (n >= 1 && /\d/.test(line)); };
  const added = diff.added.filter(hit), removed = diff.removed.filter(hit);
  const status = added.length || removed.length ? 'review' : diff.added.length || diff.removed.length ? 'minor' : 'ok';
  return { status, added, removed };
}

async function check(store, id, fetchImpl) {
  init(store);
  const decision = store.q('SELECT * FROM decisions WHERE id=?').get(id);
  if (!decision) return;
  for (const s of store.q('SELECT * FROM decision_sources WHERE decision_id=?').all(id)) {
    try {
      const latest = await read(s.url, fetchImpl);
      store.q('UPDATE decision_sources SET latest=?, status=? WHERE decision_id=? AND url=?').run(latest, judge(decision, s.text, latest).status, id, s.url);
    } catch {
      store.q("UPDATE decision_sources SET status='error' WHERE decision_id=? AND url=?").run(id, s.url);
    }
  }
  store.q('UPDATE decisions SET checked=? WHERE id=?').run(Date.now(), id);
}

function list(store) {
  init(store);
  return store.q('SELECT * FROM decisions ORDER BY id DESC').all().map((d) => {
    const sources = store.q('SELECT * FROM decision_sources WHERE decision_id=?').all(d.id).map((s) => {
      const diff = judge(d, s.text, s.latest);
      return { url: s.url, status: s.status, observed: s.observed, sha256: s.hash, added: diff.added.slice(0, 8), removed: diff.removed.slice(0, 8) };
    });
    const status = ['review', 'error', 'minor'].find((x) => sources.some((s) => s.status === x)) || 'ok';
    return { ...d, sources, status };
  });
}

// Пересмотрено: нынешнее состояние источников становится новой точкой отсчёта
function reviewed(store, id) {
  init(store);
  for (const s of store.q('SELECT * FROM decision_sources WHERE decision_id=?').all(id)) {
    store.q("UPDATE decision_sources SET text=latest, hash=?, observed=?, status='ok' WHERE decision_id=? AND url=?").run(sha(s.latest), Date.now(), id, s.url);
  }
  store.log('user', 'decision.reviewed', String(id));
}

function remove(store, id) {
  init(store);
  store.q('DELETE FROM decision_sources WHERE decision_id=?').run(id);
  store.q('DELETE FROM decisions WHERE id=?').run(id);
}

// Капсула: вывод, допущения и источники одним файлом, без истории браузера
function capsule(store, id) {
  const d = list(store).find((x) => x.id === id);
  if (!d) return null;
  const body = { format: 'paxwave.capsule/1', title: d.title, conclusion: d.conclusion, assumptions: d.assumptions,
    created: new Date(d.created).toISOString(), status: d.status,
    sources: d.sources.map((s) => ({ url: s.url, observed: new Date(s.observed).toISOString(), sha256: s.sha256, status: s.status, added: s.added, removed: s.removed })) };
  return { ...body, digest: sha(JSON.stringify(body)) };
}

module.exports = { create, check, list, reviewed, remove, capsule, judge };
