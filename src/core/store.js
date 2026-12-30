'use strict';
// Локальное хранилище: память, закладки, агенты, журнал. SQLite встроен в Node/Electron.
const { DatabaseSync } = require('node:sqlite');
const crypto = require('node:crypto');
const { mask, ALWAYS } = require('./pii');
const { cleanUrl, hostOf, isExcludedFromMemory } = require('./shield');

const STOP = new Set(('и в во на по про для что где как какие какой я мне мой это я_видел видел искал изучал ' +
  'информацию информация the a an of in on for to and or about what where which did i my').split(' '));

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

function ftsQuery(q, joiner) {
  const tokens = (String(q).toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).filter((t) => !STOP.has(t));
  return tokens.map((t) => {
    // грубая обрезка русских окончаний: "банков" найдет "банки"
    const stem = /^[а-яёәіңғүұқөһ]+$/i.test(t) && t.length > 4 ? t.slice(0, t.length > 6 ? -2 : -1) : t;
    return `"${stem}"*`;
  }).join(joiner);
}

class Store {
  constructor(file = ':memory:') {
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA secure_delete = ON;
      CREATE TABLE IF NOT EXISTS pages(id INTEGER PRIMARY KEY, url TEXT UNIQUE, domain TEXT, title TEXT,
        text TEXT, hash TEXT, first_seen INTEGER, last_seen INTEGER, visits INTEGER DEFAULT 1, changes INTEGER DEFAULT 0);
      CREATE VIRTUAL TABLE IF NOT EXISTS pages_fts USING fts5(title, text, url);
      CREATE TABLE IF NOT EXISTS bookmarks(url TEXT PRIMARY KEY, title TEXT, created INTEGER);
      CREATE TABLE IF NOT EXISTS agents(id INTEGER PRIMARY KEY, name TEXT, urls TEXT, interval_min INTEGER,
        enabled INTEGER DEFAULT 1, last_run INTEGER DEFAULT 0, created INTEGER);
      CREATE TABLE IF NOT EXISTS snapshots(agent_id INTEGER, url TEXT, hash TEXT, text TEXT, PRIMARY KEY(agent_id, url));
      CREATE TABLE IF NOT EXISTS runs(id INTEGER PRIMARY KEY, agent_id INTEGER, ts INTEGER, url TEXT,
        status TEXT, added TEXT, removed TEXT);
      CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY, ts INTEGER, actor TEXT, action TEXT, detail TEXT);
    `);
  }

  q(sql) { return this.db.prepare(sql); }

  // ---------- память ----------
  remember({ url, title, text }, excluded, now = Date.now()) {
    if (isExcludedFromMemory(url, excluded)) return { saved: false, reason: 'excluded' };
    const clean = cleanUrl(url);
    const body = mask(String(text || '').slice(0, 100000), ALWAYS).text;
    const head = mask(String(title || clean).slice(0, 500), ALWAYS).text;
    if (!body.trim()) return { saved: false, reason: 'empty' };
    const hash = sha(body);
    const old = this.q('SELECT id, hash FROM pages WHERE url = ?').get(clean);
    let id;
    if (old) {
      id = old.id;
      this.q('UPDATE pages SET title=?, text=?, hash=?, last_seen=?, visits=visits+1, changes=changes+? WHERE id=?')
        .run(head, body, hash, now, old.hash === hash ? 0 : 1, id);
      this.q('DELETE FROM pages_fts WHERE rowid=?').run(id);
    } else {
      id = this.q('INSERT INTO pages(url, domain, title, text, hash, first_seen, last_seen) VALUES(?,?,?,?,?,?,?)')
        .run(clean, hostOf(clean), head, body, hash, now, now).lastInsertRowid;
    }
    this.q('INSERT INTO pages_fts(rowid, title, text, url) VALUES(?,?,?,?)').run(id, head, body, clean);
    return { saved: true, id: Number(id) };
  }

  search(query, { limit = 30, sinceDays = 0 } = {}) {
    const since = sinceDays ? Date.now() - sinceDays * 86400000 : 0;
    const cols = 'p.id, p.url, p.domain, p.title, p.first_seen, p.last_seen, p.visits, p.changes';
    if (!ftsQuery(query, ' ')) {
      return this.q(`SELECT ${cols}, substr(p.text,1,200) AS snippet FROM pages p WHERE last_seen>=? ORDER BY last_seen DESC LIMIT ?`)
        .all(since, limit);
    }
    const run = (match) => this.q(`SELECT ${cols}, snippet(pages_fts, 1, '', '', '…', 30) AS snippet
      FROM pages_fts JOIN pages p ON p.id = pages_fts.rowid
      WHERE pages_fts MATCH ? AND p.last_seen >= ? ORDER BY bm25(pages_fts, 5, 1, 2) LIMIT ?`).all(match, since, limit);
    const strict = run(ftsQuery(query, ' AND '));
    return strict.length ? strict : run(ftsQuery(query, ' OR '));
  }

  getPage(id) { return this.q('SELECT * FROM pages WHERE id=?').get(id); }

  forget(id) {
    this.q('DELETE FROM pages_fts WHERE rowid=?').run(id);
    this.q('DELETE FROM pages WHERE id=?').run(id);
  }

  forgetDomain(domain) {
    const ids = this.q('SELECT id FROM pages WHERE domain=? OR domain LIKE ?').all(domain, '%.' + domain);
    ids.forEach((r) => this.forget(r.id));
    return ids.length;
  }

  forgetAll() { this.db.exec('DELETE FROM pages_fts; DELETE FROM pages; VACUUM;'); }

  prune(days, now = Date.now()) {
    if (!days) return 0;
    const ids = this.q('SELECT id FROM pages WHERE last_seen < ?').all(now - days * 86400000);
    ids.forEach((r) => this.forget(r.id));
    return ids.length;
  }

  stats() { return this.q('SELECT COUNT(*) AS pages, COUNT(DISTINCT domain) AS domains FROM pages').get(); }

  exportAll() {
    return {
      format: 'izden-memory', version: 1, exported: new Date().toISOString(),
      pages: this.q('SELECT url, title, text, first_seen, last_seen, visits, changes FROM pages ORDER BY last_seen').all(),
      bookmarks: this.bookmarks(),
    };
  }

  // ---------- закладки ----------
  toggleBookmark(url, title) {
    const u = cleanUrl(url);
    if (this.q('SELECT 1 FROM bookmarks WHERE url=?').get(u)) {
      this.q('DELETE FROM bookmarks WHERE url=?').run(u);
      return false;
    }
    this.q('INSERT INTO bookmarks(url, title, created) VALUES(?,?,?)').run(u, title || u, Date.now());
    return true;
  }

  bookmarks() { return this.q('SELECT url, title, created FROM bookmarks ORDER BY created DESC').all(); }

  // ---------- журнал ----------
  log(actor, action, detail = '') {
    this.q('INSERT INTO audit(ts, actor, action, detail) VALUES(?,?,?,?)')
      .run(Date.now(), actor, action, mask(String(detail)).text.slice(0, 500));
  }

  auditLog(limit = 100) { return this.q('SELECT ts, actor, action, detail FROM audit ORDER BY id DESC LIMIT ?').all(limit); }

  close() { this.db.close(); }
}

module.exports = { Store, ftsQuery, sha };
