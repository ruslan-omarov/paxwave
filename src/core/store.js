'use strict';
const { t } = require('./i18n');
// Локальное хранилище: память, закладки, агенты, журнал. SQLite встроен в Node/Electron.
const { DatabaseSync } = require('node:sqlite');
const crypto = require('node:crypto');
const { mask, ALWAYS } = require('./pii');
const chain = require('./chain');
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
      CREATE TABLE IF NOT EXISTS versions(page_id INTEGER, ts INTEGER, text TEXT);
      CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY, ts INTEGER, actor TEXT, action TEXT, detail TEXT, seq INTEGER);
      CREATE TABLE IF NOT EXISTS chain(seq INTEGER PRIMARY KEY, ts INTEGER, kind TEXT, data_hash TEXT, prev TEXT, hash TEXT);
      CREATE TABLE IF NOT EXISTS proofs(seq INTEGER PRIMARY KEY, page_id INTEGER, content_hash TEXT, salt TEXT);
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
    const old = this.q('SELECT id, hash, text, last_seen FROM pages WHERE url = ?').get(clean);
    let id;
    if (old) {
      id = old.id;
      this.q('UPDATE pages SET title=?, text=?, hash=?, last_seen=?, visits=visits+1, changes=changes+? WHERE id=?')
        .run(head, body, hash, now, old.hash === hash ? 0 : 1, id);
      this.q('DELETE FROM pages_fts WHERE rowid=?').run(id);
      if (old.hash !== hash) {
        // машина времени: храним до десяти прежних редакций страницы
        this.q('INSERT INTO versions(page_id, ts, text) VALUES(?,?,?)').run(id, old.last_seen, old.text);
        this.q('DELETE FROM versions WHERE page_id=? AND rowid NOT IN (SELECT rowid FROM versions WHERE page_id=? ORDER BY rowid DESC LIMIT 10)').run(id, id);
      }
    } else {
      id = this.q('INSERT INTO pages(url, domain, title, text, hash, first_seen, last_seen) VALUES(?,?,?,?,?,?,?)')
        .run(clean, hostOf(clean), head, body, hash, now, now).lastInsertRowid;
    }
    this.q('INSERT INTO pages_fts(rowid, title, text, url) VALUES(?,?,?,?)').run(id, head, body, clean);
    if (!old || old.hash !== hash) {
      // в цепочку попадает только отпечаток с солью: после «Забыть» по нему нельзя восстановить, что вы читали
      const salt = crypto.randomBytes(16).toString('hex');
      const link = this.append('page', chain.pageData(salt, clean, hash), now);
      this.q('INSERT INTO proofs(seq, page_id, content_hash, salt) VALUES(?,?,?,?)').run(link.seq, id, hash, salt);
    }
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

  // чем нынешняя редакция отличается от предыдущей
  lastChange(id) {
    const now = this.getPage(id), before = this.q('SELECT ts, text FROM versions WHERE page_id=? ORDER BY rowid DESC LIMIT 1').get(id);
    if (!now || !before) return null;
    const a = new Set(before.text.split('\n')), b = new Set(now.text.split('\n'));
    return { since: before.ts, added: [...b].filter((l) => !a.has(l)).slice(0, 40), removed: [...a].filter((l) => !b.has(l)).slice(0, 40) };
  }

  getPage(id) { return this.q('SELECT * FROM pages WHERE id=?').get(id); }

  forget(id) {
    this.q('DELETE FROM pages_fts WHERE rowid=?').run(id);
    this.q('DELETE FROM pages WHERE id=?').run(id);
    this.q('DELETE FROM proofs WHERE page_id=?').run(id);
    this.q('DELETE FROM versions WHERE page_id=?').run(id);
  }

  forgetDomain(domain) {
    const ids = this.q('SELECT id FROM pages WHERE domain=? OR domain LIKE ?').all(domain, '%.' + domain);
    ids.forEach((r) => this.forget(r.id));
    return ids.length;
  }

  forgetAll() { this.db.exec('DELETE FROM pages_fts; DELETE FROM pages; DELETE FROM proofs; DELETE FROM versions; VACUUM;'); }

  prune(days, now = Date.now()) {
    if (!days) return 0;
    const ids = this.q('SELECT id FROM pages WHERE last_seen < ?').all(now - days * 86400000);
    ids.forEach((r) => this.forget(r.id));
    return ids.length;
  }

  stats() { return this.q('SELECT COUNT(*) AS pages, COUNT(DISTINCT domain) AS domains FROM pages').get(); }

  exportAll() {
    return {
      format: 'paxwave-memory', version: 1, exported: new Date().toISOString(),
      pages: this.q('SELECT url, title, text, first_seen, last_seen, visits, changes FROM pages ORDER BY last_seen').all(),
      bookmarks: this.bookmarks(),
    };
  }

  // цифры для инфографики на новой вкладке: считаются из локальной базы и никуда не уходят
  insights(now = Date.now()) {
    const days = [];
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    for (let i = 6; i >= 0; i--) {
      const from = new Date(start), to = new Date(start);
      from.setDate(start.getDate() - i);
      to.setDate(start.getDate() - i + 1);
      days.push({ day: from.getTime(), pages: this.q('SELECT COUNT(*) AS n FROM pages WHERE last_seen>=? AND last_seen<?').get(from.getTime(), to.getTime()).n });
    }
    return {
      days,
      top: this.q('SELECT domain, SUM(visits) AS visits FROM pages GROUP BY domain ORDER BY visits DESC, domain LIMIT 4').all(),
      changes: this.q("SELECT COUNT(*) AS n FROM runs WHERE status='changed' AND ts>=?").get(days[0].day).n,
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
    const row = [Date.now(), actor, action, mask(String(detail)).text.slice(0, 500)];
    const link = this.append('audit', chain.auditData(...row), row[0]);
    this.q('INSERT INTO audit(ts, actor, action, detail, seq) VALUES(?,?,?,?,?)').run(...row, link.seq);
  }

  // ---------- цепочка хешей ----------
  append(kind, dataHash, ts) {
    const last = this.q('SELECT seq, hash FROM chain ORDER BY seq DESC LIMIT 1').get();
    const link = { seq: last ? last.seq + 1 : 1, ts, kind, dataHash, prev: last ? last.hash : chain.GENESIS };
    link.hash = chain.linkHash(link);
    this.q('INSERT INTO chain(seq, ts, kind, data_hash, prev, hash) VALUES(?,?,?,?,?,?)')
      .run(link.seq, ts, kind, dataHash, link.prev, link.hash);
    return link;
  }

  verifyChain() {
    let prev = chain.GENESIS, count = 0;
    const audit = this.q('SELECT ts, actor, action, detail FROM audit WHERE seq=?');
    for (const r of this.q('SELECT * FROM chain ORDER BY seq').iterate()) {
      const link = { seq: r.seq, ts: r.ts, kind: r.kind, dataHash: r.data_hash, prev: r.prev };
      if (r.seq !== count + 1 || r.prev !== prev || chain.linkHash(link) !== r.hash) return { ok: false, brokenAt: count + 1, count };
      if (r.kind === 'audit') {
        const a = audit.get(r.seq);
        if (!a || chain.auditData(a.ts, a.actor, a.action, a.detail) !== r.data_hash) return { ok: false, brokenAt: r.seq, count };
      }
      prev = r.hash;
      count++;
    }
    const extra = this.q('SELECT COUNT(*) AS n FROM audit WHERE seq IS NULL OR seq NOT IN (SELECT seq FROM chain)').get().n;
    return extra ? { ok: false, brokenAt: count + 1, count } : { ok: true, count, head: prev };
  }

  proof(pageId) {
    const page = this.q('SELECT url, title, text, hash FROM pages WHERE id=?').get(pageId);
    const p = page && this.q('SELECT * FROM proofs WHERE page_id=? ORDER BY seq DESC LIMIT 1').get(pageId);
    if (!p) return null;
    const r = this.q('SELECT * FROM chain WHERE seq=?').get(p.seq);
    return { format: 'paxwave-proof', version: 1, url: page.url, title: page.title, text: page.text, contentHash: p.content_hash,
      salt: p.salt, seq: r.seq, ts: r.ts, savedAt: new Date(r.ts).toISOString(), prev: r.prev, hash: r.hash, chainHead: this.verifyChain().head || null,
      note: t('proof.note') };
  }

  auditLog(limit = 100) { return this.q('SELECT ts, actor, action, detail FROM audit ORDER BY id DESC LIMIT ?').all(limit); }

  close() { this.db.close(); }
}

module.exports = { Store, ftsQuery, sha };
