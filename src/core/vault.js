'use strict';
// Пароли. Секрет хранится только зашифрованным; шифрование даёт система (на Mac — Связка ключей).
const { hostOf } = require('./shield');

function originOf(url) {
  try {
    const u = new URL(url);
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
    return u.protocol === 'https:' || (u.protocol === 'http:' && local) ? u.origin : null;
  } catch { return null; }
}

class Vault {
  constructor(store, crypt) {
    this.store = store;
    this.crypt = crypt; // { available(), encrypt(text) -> base64, decrypt(base64) -> text }
    store.db.exec(`CREATE TABLE IF NOT EXISTS credentials(id INTEGER PRIMARY KEY, origin TEXT, username TEXT, secret TEXT,
      created INTEGER, UNIQUE(origin, username))`);
  }

  add(url, username, password) {
    const origin = originOf(url);
    if (!origin) throw new Error('Пароли сохраняются только для адресов https');
    if (!password) throw new Error('Пустой пароль');
    if (!this.crypt.available()) throw new Error('Системное шифрование недоступно, пароль не сохранён');
    this.store.q(`INSERT INTO credentials(origin, username, secret, created) VALUES(?,?,?,?)
      ON CONFLICT(origin, username) DO UPDATE SET secret=excluded.secret, created=excluded.created`)
      .run(origin, String(username || ''), this.crypt.encrypt(String(password)), Date.now());
    this.store.log('user', 'password.save', hostOf(origin));
    return true;
  }

  list() { return this.store.q('SELECT id, origin, username, created FROM credentials ORDER BY origin, username').all(); }

  get(id) { return this.store.q('SELECT id, origin, username FROM credentials WHERE id=?').get(id); }

  secret(id) {
    const row = this.store.q('SELECT secret FROM credentials WHERE id=?').get(id);
    return row ? this.crypt.decrypt(row.secret) : null;
  }

  remove(id) {
    const row = this.get(id);
    if (!row) return false;
    this.store.q('DELETE FROM credentials WHERE id=?').run(id);
    this.store.log('user', 'password.delete', hostOf(row.origin));
    return true;
  }
}

// Выполняется на странице в изолированном мире и только по нажатию пользователя.
const FIND_FIELDS = `
  const shown = (el) => el.offsetParent !== null && !el.disabled && !el.readOnly;
  const pass = [...document.querySelectorAll('input[type=password]')].find(shown);
  const scope = pass ? (pass.form || document) : document;
  const inputs = [...scope.querySelectorAll('input')];
  const user = pass && inputs.slice(0, inputs.indexOf(pass)).reverse()
    .find((el) => shown(el) && /^(text|email|tel)$/.test(el.type));`;

const readScript = `(() => { ${FIND_FIELDS}
  return pass ? { username: user ? user.value : '', password: pass.value } : null; })()`;

const fillScript = (username, password) => `(() => { ${FIND_FIELDS}
  if (!pass) return false;
  const set = (el, value) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  if (user) set(user, ${JSON.stringify(String(username))});
  set(pass, ${JSON.stringify(String(password))});
  return true; })()`;

module.exports = { Vault, originOf, readScript, fillScript };
