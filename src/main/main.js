'use strict';
const { app, BrowserWindow, WebContentsView, ipcMain, safeStorage, session, Menu, Tray, Notification, dialog, nativeImage, clipboard, nativeTheme, shell, systemPreferences } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { Store } = require('../core/store');
const agents = require('../core/agents');
const ai = require('../core/ai');
const commands = require('../core/commands');
const shield = require('../core/shield');
const policies = require('../core/policy');
const decisions = require('../core/decisions');
const { compile, redact } = require('../core/context');
const { mask } = require('../core/pii');
const skills = require('../core/skills');
const i18n = require('../core/i18n');
const { t } = i18n;
const { Vault, originOf, readScript, fillScript } = require('../core/vault');

if (process.env.PAXWAVE_USER_DATA) app.setPath('userData', process.env.PAXWAVE_USER_DATA);
if (!app.requestSingleInstanceLock()) app.exit(0);

const TOOLBAR = 52, SIDEBAR = 230, PANEL = 380;
let win, store, vault, tray, settings, quitting = false;
const closed = []; // недавно закрытые обычные вкладки
let tabs = [], activeId = null, nextId = 1, panelOpen = false;
let policy = {}; // настройки, заданные организацией
let overlayOpen = false; // палитра команд: страница прячется, чтобы не перекрывать её
let split = null; // пара вкладок, открытых рядом: [левая, правая]
const SLEEP_AFTER = Number(process.env.PAXWAVE_SLEEP_MS) || 30 * 60000; // фоновая вкладка засыпает и освобождает память
const sessionKeys = {}; // если системное шифрование недоступно, ключ живёт только до выхода
const running = new Set();
const warned = new Set();
const downloads = []; // только за этот запуск
let nextDownload = 1;
let blocked = 0;

const DEFAULTS = {
  searchEngine: 'duckduckgo', searxngUrl: '', memoryEnabled: false, sensitiveLocal: true, blockedTerms: [], retentionDays: 365,
  excluded: shield.DEFAULT_EXCLUDED, blockTrackers: true, httpsOnly: true,
  provider: 'anthropic', models: {}, language: 'auto', theme: 'system', aiEnabled: true, permissions: {}, keys: {}, session: [], activeIndex: 0,
};

const file = (name) => path.join(app.getPath('userData'), name);
function loadSettings() {
  try { return { ...DEFAULTS, ...JSON.parse(fs.readFileSync(file('settings.json'), 'utf8')) }; } catch { return { ...DEFAULTS }; }
}
function saveSettings() {
  fs.writeFileSync(file('settings.json.tmp'), JSON.stringify(settings, null, 2), { mode: 0o600 });
  fs.renameSync(file('settings.json.tmp'), file('settings.json'));
}

// частые события вкладок не должны каждый раз писать на диск
let saveTimer = null;
function scheduleSave() {
  if (!saveTimer) saveTimer = setTimeout(() => { saveTimer = null; saveSettings(); }, 500);
}

function applyLook() {
  nativeTheme.themeSource = ['light', 'dark'].includes(settings.theme) ? settings.theme : 'system';
  i18n.setLanguage(settings.language, app.getPreferredSystemLanguages());
}

function getKey(provider) {
  if (sessionKeys[provider]) return sessionKeys[provider];
  const enc = settings.keys[provider];
  if (!enc) return '';
  try { return safeStorage.decryptString(Buffer.from(enc, 'base64')); } catch { return ''; }
}

const active = () => tabs.find((t) => t.id === activeId);
const send = (channel, data) => win && !win.isDestroyed() && win.webContents.send(channel, data);

function publicState() {
  return {
    activeId, panelOpen, blocked, dark: nativeTheme.shouldUseDarkColors,
    tabs: tabs.map((t) => ({ id: t.id, title: t.title, url: t.url, loading: t.loading, private: t.private, error: t.error, asleep: Boolean(t.asleep), favicon: t.favicon,
      canBack: Boolean(t.view?.webContents.navigationHistory.canGoBack()),
      canForward: Boolean(t.view?.webContents.navigationHistory.canGoForward()) })),
    bookmarks: store.bookmarks(),
    memory: { ...store.stats(), enabled: settings.memoryEnabled },
    aiEnabled: settings.aiEnabled,
  };
}

function layout() {
  if (!win) return;
  const { width, height } = win.getContentBounds();
  const pair = split && split.includes(activeId) ? split : null;
  const space = Math.max(0, width - SIDEBAR - (panelOpen ? PANEL : 0)), half = Math.floor((space - 6) / 2);
  for (const t of tabs) {
    if (!t.view) continue;
    const side = pair ? pair.indexOf(t.id) : -1;
    const visible = !overlayOpen && (side >= 0 || t.id === activeId) && Boolean(t.url) && !t.error;
    t.view.setVisible(visible);
    if (visible) t.view.setBounds({ x: SIDEBAR + (side === 1 ? half + 6 : 0), y: TOOLBAR, width: Math.max(0, side < 0 ? space : half), height: Math.max(0, height - TOOLBAR) });
  }
}

function toggleSplit() {
  if (split) { split = null; return update(); }
  const i = tabs.findIndex((t) => t.id === activeId);
  const mate = [...tabs.slice(i + 1), ...tabs.slice(0, i).reverse()].find((t) => t.url && !t.error);
  if (!mate || !active()?.url) return send('toast', 'split.need');
  split = [activeId, mate.id];
  update();
}

// Уснувшая вкладка загружается заново при переключении. Не усыпляем видимые, приватные, играющие звук и с начатым вводом
async function sleepTabs() {
  for (const tab of tabs) {
    if (tab.id === activeId || split?.includes(tab.id)) { tab.seen = Date.now(); continue; }
    const wc = tab.view?.webContents;
    if (!wc || tab.private || tab.error || tab.loading || wc.isCurrentlyAudible() || Date.now() - (tab.seen || 0) < SLEEP_AFTER) continue;
    const typed = await wc.executeJavaScriptInIsolatedWorld(999, [{ code:
      "[...document.querySelectorAll('input,textarea')].some((e) => e.value !== e.defaultValue) || !!document.querySelector('[contenteditable=true]')" }]).catch(() => true);
    if (typed || tab.id === activeId || !tab.view) continue;
    destroyView(tab);
    tab.asleep = true;
    update();
  }
}

function update() {
  // восстановленная после запуска вкладка загружается, когда на неё переключились
  const t = active();
  if (t) t.seen = Date.now();
  for (const x of split?.includes(activeId) ? split.map((id) => tabs.find((y) => y.id === id)) : [t]) {
    if (win && x && x.url && !x.view && !x.error) { x.asleep = false; ensureView(x).webContents.loadURL(x.url).catch(() => {}); }
  }
  layout();
  if (store) send('state', publicState());
  if (settings) {
    const kept = tabs.filter((t) => !t.private && t.url);
    settings.session = kept.map((t) => t.url);
    settings.activeIndex = Math.max(0, kept.findIndex((t) => t.id === activeId));
    scheduleSave();
  }
}

const hardened = new WeakSet();
function hardenSession(ses) {
  if (hardened.has(ses)) return;
  hardened.add(ses);
  const allowed = new Set(['fullscreen', 'clipboard-sanitized-write']);
  const ask = { media: t('perm.media'), geolocation: t('perm.geolocation'), notifications: t('perm.notifications') };
  const temporary = {}; // решения приватных вкладок не сохраняются
  const decisions = () => (ses.isPersistent() ? settings.permissions : temporary);
  ses.setPermissionRequestHandler(async (wc, permission, cb, details) => {
    if (allowed.has(permission)) return cb(true);
    const origin = originOf(details.requestingUrl || wc.getURL());
    // спрашиваем только за сам сайт, не за встроенные в него чужие фреймы
    if (!ask[permission] || !origin || details.isMainFrame === false) {
      store.log('shield', 'permission.deny', `${permission} ${shield.hostOf(wc.getURL())}`);
      return cb(false);
    }
    let ok = decisions()[origin]?.[permission];
    if (ok === undefined) {
      const { response } = await dialog.showMessageBox(win, { type: 'question', buttons: [t('deny'), t('allow')], defaultId: 0, cancelId: 0,
        message: t('perm.ask', { site: shield.hostOf(origin), what: ask[permission] }) });
      ok = response === 1;
      (decisions()[origin] ||= {})[permission] = ok;
      saveSettings();
      store.log('user', ok ? 'permission.allow' : 'permission.deny', `${permission} ${shield.hostOf(origin)}`);
    }
    cb(ok);
  });
  ses.setPermissionCheckHandler((_wc, permission, requestingOrigin) =>
    allowed.has(permission) || Boolean(decisions()[originOf(requestingOrigin)]?.[permission]));
  // загрузки: Electron сам спрашивает, куда сохранить; мы показываем ход и никогда не открываем файл автоматически
  ses.on('will-download', (_e, item) => {
    const d = { id: nextDownload++, name: item.getFilename(), received: 0, total: item.getTotalBytes(), state: 'progressing', path: '' };
    downloads.unshift(d);
    store.log('user', 'download.start', ses.isPersistent() ? `${d.name} ${shield.hostOf(item.getURL())}` : t('log.privatetab'));
    const sync = (state) => { d.received = item.getReceivedBytes(); d.path = item.getSavePath(); d.state = state; send('downloads-changed'); };
    item.on('updated', (_ev, state) => sync(state));
    item.once('done', (_ev, state) => sync(state));
    send('open-panel', 'downloads');
  });
  ses.setUserAgent(ses.getUserAgent().replace(/\s(Electron|paxwave|Paxwave)\/\S+/g, ''), `${i18n.language()},en`);
  ses.webRequest.onBeforeRequest((d, cb) => {
    if (settings.blockTrackers && d.resourceType !== 'mainFrame' && shield.isTracker(d.url)) {
      blocked++;
      return cb({ cancel: true });
    }
    if (settings.blockTrackers && d.resourceType === 'mainFrame' && d.method === 'GET') {
      const clean = shield.stripTracking(d.url);
      if (clean !== d.url) return cb({ redirectURL: clean });
    }
    if (settings.httpsOnly && d.resourceType === 'mainFrame' && d.url.startsWith('http://')) {
      const host = shield.hostOf(d.url);
      if (!['localhost', '127.0.0.1', '[::1]'].includes(host)) return cb({ redirectURL: 'https://' + d.url.slice(7) });
    }
    cb({});
  });
}

async function loadFavicon(tab, urls) {
  const wc = tab.view?.webContents;
  const url = urls.find((u) => /^https?:/.test(u));
  if (!wc || !url) return;
  const page = tab.url;
  try {
    const res = await wc.session.fetch(url, { signal: AbortSignal.timeout(10000) });
    const type = (res.headers.get('content-type') || '').split(';')[0].trim();
    if (!res.ok || !/^image\/[\w.+-]+$/.test(type) || Number(res.headers.get('content-length')) > 200000) return;
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length || buf.length > 200000 || shield.hostOf(tab.url) !== shield.hostOf(page)) return;
    tab.favicon = `data:${type};base64,${buf.toString('base64')}`;
    send('state', publicState());
  } catch { /* останется буква домена */ }
}

async function capture(tab) {
  if (!settings.memoryEnabled || tab.private || !tab.view) return;
  const wc = tab.view.webContents;
  const url = wc.getURL();
  if (shield.isExcludedFromMemory(url, settings.excluded)) return;
  try {
    const page = await wc.executeJavaScriptInIsolatedWorld(999, [{ code:
      `({ title: document.title, text: (document.body?.innerText || '').slice(0, 100000),
          hasPassword: !!document.querySelector('input[type=password]') })` }]);
    // страницы со входом по паролю не запоминаем; повторно проверяем, что вкладка не ушла на другой адрес
    if (page.hasPassword || wc.getURL() !== url || !settings.memoryEnabled) return;
    store.remember({ url, title: page.title, text: page.text }, settings.excluded);
    send('state', publicState());
  } catch { /* вкладка закрыта или страница не отвечает */ }
}

function ensureView(tab) {
  if (tab.view) return tab.view;
  const partition = tab.private ? `private-${tab.id}` : 'persist:web';
  const view = new WebContentsView({ webPreferences: { partition, sandbox: true, contextIsolation: true, nodeIntegration: false } });
  view.setBackgroundColor('#ffffff');
  hardenSession(view.webContents.session);
  const wc = view.webContents;
  wc.setWindowOpenHandler(({ url, disposition }) => {
    // окна входа (OAuth) должны быть настоящими всплывающими окнами, иначе вход не завершится
    if (disposition === 'new-window' && (shield.isWebUrl(url) || url === 'about:blank')) {
      return { action: 'allow', overrideBrowserWindowOptions: { width: 520, height: 680, autoHideMenuBar: true,
        webPreferences: { partition, sandbox: true, contextIsolation: true, nodeIntegration: false, preload: undefined } } };
    }
    if (shield.isWebUrl(url)) newTab(url, { private: tab.private, after: tab.id, background: disposition === 'background-tab' });
    return { action: 'deny' };
  });
  wc.on('context-menu', (_e, p) => contextMenu(tab, p));
  // щелчок по правой половине делает её вкладку активной: адресная строка показывает именно её
  wc.on('focus', () => { if (split?.includes(tab.id) && activeId !== tab.id) { activeId = tab.id; update(); } });
  wc.on('did-create-window', (popup) => {
    const child = popup.webContents;
    child.setWindowOpenHandler(() => ({ action: 'deny' }));
    const block = (e, url) => { if (!shield.isWebUrl(url) && url !== 'about:blank') e.preventDefault(); };
    child.on('will-navigate', block);
    child.on('will-redirect', block);
    // адрес всплывающего окна виден в заголовке, чтобы его нельзя было подделать
    const title = () => { if (!popup.isDestroyed()) popup.setTitle(`${shield.hostOf(child.getURL())} — ${child.getTitle()}`); };
    child.on('page-title-updated', (e) => { e.preventDefault(); title(); });
    child.on('did-navigate', title);
  });
  const guard = (e, url) => { if (!shield.isWebUrl(url) && url !== 'about:blank') e.preventDefault(); };
  wc.on('will-navigate', guard);
  wc.on('will-redirect', guard);
  wc.on('did-start-loading', () => { tab.loading = true; update(); });
  wc.on('did-stop-loading', () => { tab.loading = false; update(); });
  wc.on('page-title-updated', (_e, title) => { tab.title = title; update(); });
  wc.on('did-start-navigation', (e) => { if (e.isMainFrame && !e.isSameDocument) tab.error = null; });
  wc.on('page-favicon-updated', (_e, urls) => loadFavicon(tab, urls));
  wc.on('did-navigate', (_e, url) => {
    if (shield.hostOf(url) !== shield.hostOf(tab.url)) tab.favicon = null;
    tab.url = url; tab.error = null; update();
    const fake = shield.lookalike(url);
    if (fake && !warned.has(fake)) {
      warned.add(fake);
      store.log('shield', 'lookalike', fake);
      dialog.showMessageBox(win, { type: 'warning', message: t('spoof.title'),
        detail: t('spoof.detail', { host: fake }) });
    }
  });
  wc.on('did-navigate-in-page', (_e, url, isMain) => { if (isMain) { tab.url = url; update(); setTimeout(() => capture(tab), 1500); } });
  wc.on('did-finish-load', () => setTimeout(() => capture(tab), 800));
  wc.on('did-fail-load', (_e, code, desc, url, isMain) => {
    if (!isMain || code === -3) return;
    tab.url = url; tab.error = `${desc} (${code})`; tab.loading = false; update();
  });
  wc.on('render-process-gone', (_e, details) => {
    if (details.reason === 'clean-exit') return;
    tab.error = t('err.crashed'); tab.loading = false; update();
  });
  wc.on('found-in-page', (_e, r) => send('found', { n: r.activeMatchOrdinal, total: r.matches }));
  tab.view = view;
  win.contentView.addChildView(view);
  return view;
}

function navigate(tab, url) {
  if (!shield.isWebUrl(url)) return;
  tab.url = url; tab.error = null;
  ensureView(tab).webContents.loadURL(url).catch(() => {});
  update();
}

function newTab(url, opts = {}) {
  const tab = { id: nextId++, title: opts.private ? t('tabs.private') : t('tabs.new'), url: '', loading: false, private: Boolean(opts.private), view: null, error: null };
  // ссылка из страницы открывается рядом с родителем
  const parent = opts.after ? tabs.findIndex((t) => t.id === opts.after) : -1;
  if (parent >= 0) tabs.splice(parent + 1, 0, tab); else tabs.push(tab);
  if (!opts.background) activeId = tab.id;
  if (url) navigate(tab, url); else { update(); send('focus-address'); }
  return tab;
}

function destroyView(tab) {
  if (!tab.view) return;
  if (win && !win.isDestroyed()) win.contentView.removeChildView(tab.view);
  if (tab.private) tab.view.webContents.session.clearStorageData().catch(() => {});
  tab.view.webContents.close();
  tab.view = null;
}

function closeTab(id) {
  const i = tabs.findIndex((t) => t.id === id);
  if (i < 0) return;
  const gone = tabs[i];
  if (!gone.private && gone.url) { closed.push({ url: gone.url, index: i }); if (closed.length > 25) closed.shift(); }
  if (split?.includes(id)) split = null;
  destroyView(gone);
  tabs.splice(i, 1);
  if (!tabs.length) return void newTab();
  if (activeId === id) activeId = tabs[Math.min(i, tabs.length - 1)].id;
  update();
}

function reopenTab() {
  const last = closed.pop();
  if (!last) return;
  const tab = newTab(last.url);
  tabs.splice(tabs.indexOf(tab), 1);
  tabs.splice(Math.min(last.index, tabs.length), 0, tab);
  update();
}

function selectIndex(i) {
  const tab = tabs[i];
  if (tab) { activeId = tab.id; update(); }
}

function cycleTab(step) {
  selectIndex((tabs.findIndex((t) => t.id === activeId) + step + tabs.length) % tabs.length);
}

function contextMenu(tab, p) {
  const wc = tab.view.webContents;
  const items = [];
  if (p.linkURL && shield.isWebUrl(p.linkURL)) {
    items.push({ label: t('ctx.openlink'), click: () => newTab(p.linkURL, { private: tab.private, after: tab.id, background: true }) },
      { label: t('ctx.copylink'), click: () => clipboard.writeText(shield.stripTracking(p.linkURL)) }, { type: 'separator' });
  }
  if (p.isEditable) items.push({ role: 'cut', label: t('cut') }, { role: 'copy', label: t('copy') }, { role: 'paste', label: t('paste') }, { type: 'separator' });
  else if (p.selectionText) {
    const text = p.selectionText.trim().slice(0, 200);
    items.push({ role: 'copy', label: t('copy') },
      { label: t('ctx.searchsel'), click: () => newTab(commands.searchUrl(text, settings), { private: tab.private, after: tab.id }) },
      { label: t('ctx.findmemory'), click: () => send('memory-query', text) }, { type: 'separator' });
  }
  items.push({ label: t('back'), enabled: wc.navigationHistory.canGoBack(), click: () => wc.navigationHistory.goBack() },
    { label: t('forward'), enabled: wc.navigationHistory.canGoForward(), click: () => wc.navigationHistory.goForward() },
    { label: t('reload'), click: () => wc.reload() });
  Menu.buildFromTemplate(items).popup({ window: win });
}

function createWindow() {
  win = new BrowserWindow({
    width: 1360, height: 860, minWidth: 900, minHeight: 560, title: 'Paxwave', backgroundColor: nativeTheme.shouldUseDarkColors ? '#171721' : '#f2f0eb',
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 18, y: 19 } } : {}),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.on('resize', layout);
  win.on('closed', () => {
    for (const t of tabs) { t.view?.webContents.close(); t.view = null; }
    win = null;
  });
  win.webContents.once('did-finish-load', () => {
    const t = active();
    if (t?.url) navigate(t, t.url);
    update();
  });
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
}

function showWindow() {
  if (!win) createWindow(); else { win.show(); win.focus(); }
}

async function runOne(agent) {
  if (running.has(agent.id)) return;
  running.add(agent.id);
  send('agents-changed');
  try {
    const results = await agents.runAgent(store, agent);
    const n = results.filter((r) => r.status === 'changed').length;
    if (n && Notification.isSupported()) new Notification({ title: `Paxwave: ${agent.name}`, body: t('agent.notify', { n }) }).show();
  } finally {
    running.delete(agent.id);
    send('agents-changed');
  }
}

async function checkDecision(d) {
  await decisions.check(store, d.id);
  const now = decisions.list(store).find((x) => x.id === d.id);
  if (now?.status === 'review' && d.status !== 'review' && Notification.isSupported()) {
    new Notification({ title: 'Paxwave', body: t('dec.notify', { title: d.title }) }).show();
  }
  send('agents-changed');
}

async function tick() {
  // источники решений проверяются раз в сутки
  for (const d of decisions.list(store).filter((x) => Date.now() - x.checked > 86400000)) await checkDecision(d).catch((e) => console.error('decision', e.message));
  for (const a of agents.dueAgents(store)) await runOne(a).catch((e) => console.error('agent', e.message));
}

async function pageSource(tab, cloud) {
  if (cloud && shield.isExcludedFromMemory(tab.url, settings.excluded)) return null;
  const text = await tab.view.webContents.executeJavaScriptInIsolatedWorld(999, [{ code: "(document.body?.innerText || '').slice(0, 24000)" }]);
  return { url: shield.cleanUrl(tab.url), text };
}

function requireAi() {
  if (!settings.aiEnabled) throw new Error(t('ai.off'));
}

// Подтверждение личности перед выдачей пароля: Touch ID, а без него явное подтверждение
async function confirmOwner(reason) {
  if (process.platform === 'darwin' && systemPreferences.canPromptTouchID()) {
    try { await systemPreferences.promptTouchID(reason); return true; } catch { return false; }
  }
  const { response } = await dialog.showMessageBox(win, { type: 'question', buttons: [t('cancel'), t('confirm')], defaultId: 0, cancelId: 0, message: reason });
  return response === 1;
}

function activePage() {
  const tab = active();
  if (!tab?.view || tab.error) throw new Error(t('need.loginpage'));
  return tab.view.webContents;
}

async function gather({ question, scope, compact }) {
  requireAi();
  const q = String(question || '').trim();
  if (!q) throw new Error(t('need.question'));
  const tab = active();
  let provider = settings.provider;
  // приватная вкладка: только локальная модель
  if (tab?.private) provider = 'ollama';
  let sources = [];
  if (scope === 'memory') {
    sources = store.search(q, { limit: 6 }).map((r) => ({ url: r.url, date: r.last_seen, text: store.getPage(r.id).text }));
    if (!sources.length) throw new Error(t('memory.nomatch'));
  } else if (scope === 'page' && tab?.view && tab.url && !tab.error) {
    const source = await pageSource(tab, !ai.PROVIDERS[provider]?.local);
    if (!source) throw new Error(t('ai.protected'));
    sources = [source];
  } else if (scope === 'tabs') {
    // приватные и защищённые вкладки в сравнение не попадают
    const open = tabs.filter((t) => !t.private && t.view && t.url && !t.error).slice(0, 6);
    sources = (await Promise.all(open.map((t) => pageSource(t, !ai.PROVIDERS[provider]?.local)))).filter(Boolean);
    if (!sources.length) throw new Error(t('ai.notabs'));
  }
  let kept = null;
  if (compact) {
    const parts = sources.map((s) => ({ ...s, ...compile(q, s.text) }));
    kept = { kept: parts.reduce((n, s) => n + s.kept, 0), total: parts.reduce((n, s) => n + s.total, 0) };
    sources = parts;
  }
  // маршрутизатор: если маскирование что-то нашло, а локальная модель настроена, в облако не отправляем
  let routed = false;
  if (settings.sensitiveLocal && settings.models.ollama && !ai.PROVIDERS[provider]?.local
    && Object.keys(mask([q, ...sources.map((s) => s.text)].join('\n')).counts).length) { provider = 'ollama'; routed = true; }
  let question_ = q, blocked_ = 0;
  if (!ai.PROVIDERS[provider]?.local && settings.blockedTerms.length) {
    const clean = (text) => { const r = redact(text, settings.blockedTerms, t('fw.hidden')); blocked_ += r.hits; return r.text; };
    question_ = clean(q);
    sources = sources.map((s) => ({ ...s, text: clean(s.text), url: clean(s.url) }));
  }
  return { q: question_, provider, sources, kept, routed, redacted: blocked_ };
}

async function askAi(req) {
  const { scope } = req;
  const { q, provider, sources, kept, routed } = await gather(req);
  const res = await ai.ask({ provider, key: getKey(provider), model: settings.models[provider], question: q, sources });
  store.log('ai', 'request', `${provider} ${settings.models[provider]} scope=${scope} chars=${res.chars} masked=${JSON.stringify(res.masked)}`);
  return { answer: res.answer, masked: res.masked, sources: sources.map((s) => s.url), provider, kept, routed };
}

function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    // команды принимаем только от интерфейса браузера, не от сайтов
    if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) throw new Error('forbidden');
    return fn(...args);
  });
}

function registerIpc() {
  handle('state', () => publicState());
  handle('i18n', () => ({ language: i18n.language(), languages: i18n.languages(), dictionary: i18n.dictionary() }));
  handle('address', (input) => {
    const cmd = commands.parse(input, settings);
    const tab = active();
    if (cmd.type === 'navigate' && tab) navigate(tab, cmd.url);
    else if (cmd.type === 'private') newTab(cmd.url, { private: true });
    return cmd;
  });
  handle('tab:new', (priv) => { newTab(null, { private: priv }); });
  handle('tab:open', (url) => { if (shield.isWebUrl(url)) newTab(url); });
  handle('tab:select', (id) => { if (tabs.some((t) => t.id === id)) { activeId = id; update(); } });
  handle('tab:close', (id) => closeTab(id));
  handle('nav', (action) => {
    const tab = active(), wc = tab?.view?.webContents;
    if (!wc) return;
    if (action === 'back') wc.navigationHistory.goBack();
    if (action === 'forward') wc.navigationHistory.goForward();
    if (action === 'reload') { if (tab.error) navigate(tab, tab.url); else wc.reload(); }
    if (action === 'stop') wc.stop();
  });
  handle('find', (text, forward) => {
    const wc = active()?.view?.webContents;
    if (!wc) return;
    if (text) wc.findInPage(String(text), { forward: forward !== false, findNext: true }); else wc.stopFindInPage('clearSelection');
  });
  handle('panel', (open) => { panelOpen = Boolean(open); update(); });
  handle('overlay', (open) => { overlayOpen = Boolean(open); layout(); });
  handle('insights', () => ({
    ...store.insights(), ...store.stats(), blocked, attention: decisions.list(store).filter((d) => d.status === 'review').map((d) => d.title).slice(0, 5), memoryEnabled: settings.memoryEnabled,
    hasAi: Object.keys(settings.keys).length > 0 || Object.keys(sessionKeys).length > 0 || Boolean(settings.models[settings.provider]),
    hasAgent: agents.listAgents(store).length > 0,
  }));
  handle('split', () => toggleSplit());
  handle('bookmark', () => { const t = active(); if (t?.url) store.toggleBookmark(t.url, t.title); update(); });

  handle('memory:search', (q, sinceDays) => store.search(String(q || ''), { sinceDays: Number(sinceDays) || 0 }));
  handle('memory:change', (id) => store.lastChange(Number(id)));
  handle('memory:forget', (id) => { store.forget(Number(id)); update(); });
  handle('memory:forgetAll', async () => {
    const { response } = await dialog.showMessageBox(win, { type: 'warning', buttons: [t('cancel'), t('delete.all')], defaultId: 0, cancelId: 0, message: t('mem.confirm'), detail: t('irreversible') });
    if (response !== 1) return false;
    store.forgetAll(); store.log('user', 'memory.forgetAll'); update(); return true;
  });
  handle('memory:export', async () => {
    const { filePath } = await dialog.showSaveDialog(win, { defaultPath: 'paxwave-memory.json' });
    if (!filePath) return false;
    fs.writeFileSync(filePath, JSON.stringify(store.exportAll(), null, 2), { mode: 0o600 });
    store.log('user', 'memory.export'); return true;
  });

  handle('decisions:list', () => decisions.list(store));
  handle('decisions:create', (spec) => decisions.create(store, spec || {}));
  handle('decisions:check', (id) => { const d = decisions.list(store).find((x) => x.id === Number(id)); if (d) return checkDecision(d); });
  handle('decisions:reviewed', (id) => decisions.reviewed(store, Number(id)));
  handle('decisions:delete', (id) => decisions.remove(store, Number(id)));
  handle('decisions:export', async (id) => {
    const data = decisions.capsule(store, Number(id));
    if (!data) return false;
    const { filePath } = await dialog.showSaveDialog(win, { defaultPath: 'decision.paxcapsule.json' });
    if (!filePath) return false;
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), { mode: 0o600 });
    store.log('user', 'decision.export', data.title); return true;
  });

  handle('agents:list', () => ({
    agents: agents.listAgents(store).map((a) => ({ ...a, running: running.has(a.id) })),
    report: agents.report(store, Date.now() - 7 * 86400000),
  }));
  handle('agents:create', (spec) => { const id = agents.createAgent(store, spec); tick(); return id; });
  handle('agents:run', (id) => { const a = agents.listAgents(store).find((x) => x.id === id); if (a) return runOne(a); });
  handle('agents:delete', (id) => { agents.deleteAgent(store, Number(id)); });

  handle('settings:get', () => {
    const { keys, session: _s, ...rest } = settings;
    return { ...rest, hasKey: Object.fromEntries(Object.keys(ai.PROVIDERS).map((p) => [p, Boolean(keys[p] || sessionKeys[p])])), providers: ai.PROVIDERS, managed: Object.keys(policy), version: app.getVersion() };
  });
  handle('settings:set', (patch) => {
    const look = [settings.language, settings.theme].join();
    const allowed = ['blockedTerms', 'sensitiveLocal', 'language', 'theme', 'searchEngine', 'searxngUrl', 'memoryEnabled', 'retentionDays', 'excluded', 'blockTrackers', 'httpsOnly', 'provider', 'models', 'aiEnabled'];
    for (const k of allowed) if (k in patch) settings[k] = patch[k];
    policies.apply(settings, policy);
    saveSettings();
    store.prune(settings.retentionDays);
    store.log('user', 'settings.change', Object.keys(patch).join(','));
    update();
    if ([settings.language, settings.theme].join() !== look) {
      applyLook();
      buildMenu();
      buildTray();
      panelOpen = false;
      win.webContents.once('did-finish-load', () => { update(); send('open-panel', 'settings'); });
      setImmediate(() => win.webContents.reload());
    }
  });
  handle('settings:key', (provider, key) => {
    if (!ai.PROVIDERS[provider]) return 'none';
    delete settings.keys[provider]; delete sessionKeys[provider];
    let mode = 'removed';
    if (key) {
      const secure = safeStorage.isEncryptionAvailable() && safeStorage.getSelectedStorageBackend?.() !== 'basic_text';
      if (secure) { settings.keys[provider] = safeStorage.encryptString(String(key).trim()).toString('base64'); mode = 'saved'; }
      else { sessionKeys[provider] = String(key).trim(); mode = 'session'; }
    }
    saveSettings(); store.log('user', 'key.' + mode, provider); return mode;
  });
  handle('ai:models', (provider) => { requireAi(); return ai.listModels(provider, getKey(provider)); });

  handle('vault:list', () => {
    const tab = active();
    const here = tab?.url ? originOf(tab.url) : null;
    return { origin: here, items: vault.list().map((c) => ({ ...c, here: c.origin === here })) };
  });
  handle('vault:add', (c) => vault.add(c.url, c.username, c.password));
  handle('vault:capture', async () => {
    const wc = activePage(), url = wc.getURL();
    const found = await wc.executeJavaScriptInIsolatedWorld(999, [{ code: readScript }]);
    if (!found?.password) throw new Error(t('pw.fillfirst'));
    if (wc.getURL() !== url) throw new Error(t('page.changed'));
    return vault.add(url, found.username, found.password);
  });
  handle('vault:fill', async (id) => {
    const cred = vault.get(Number(id));
    const wc = activePage();
    const wrong = () => originOf(wc.getURL()) !== cred?.origin;
    if (!cred || wrong()) throw new Error(t('pw.othersite'));
    if (!await confirmOwner(t('pw.confirm.fill', { site: shield.hostOf(cred.origin) }))) return false;
    if (wrong()) throw new Error(t('pw.changednofill'));
    const ok = await wc.executeJavaScriptInIsolatedWorld(999, [{ code: fillScript(cred.username, vault.secret(cred.id)) }]);
    if (!ok) throw new Error(t('pw.nofield'));
    store.log('user', 'password.fill', shield.hostOf(cred.origin));
    return true;
  });
  handle('vault:copy', async (id) => {
    const cred = vault.get(Number(id));
    if (!cred || !await confirmOwner(t('pw.confirm.copy', { site: shield.hostOf(cred.origin) }))) return false;
    const secret = vault.secret(cred.id);
    clipboard.writeText(secret);
    setTimeout(() => { if (clipboard.readText() === secret) clipboard.clear(); }, 30000);
    store.log('user', 'password.copy', shield.hostOf(cred.origin));
    return true;
  });
  handle('vault:remove', (id) => vault.remove(Number(id)));

  handle('downloads:list', () => downloads.map(({ path: p, ...d }) => ({ ...d, saved: Boolean(p) && d.state === 'completed' })));
  handle('downloads:show', (id) => { const d = downloads.find((x) => x.id === id); if (d?.path) shell.showItemInFolder(d.path); });
  handle('permissions:reset', (origin) => { delete settings.permissions[origin]; saveSettings(); store.log('user', 'permission.reset', shield.hostOf(origin)); });
  handle('ai:ask', (req) => askAi(req));
  handle('ai:preview', async (req) => {
    const { q, provider, sources, kept, routed, redacted } = await gather(req);
    const p = ai.prepare(provider, q, sources);
    return { system: ai.SYSTEM, prompt: p.prompt, masked: redacted ? { ...p.counts, [t('fw.hidden')]: redacted } : p.counts, local: p.local, provider, kept, routed };
  });
  handle('skills', () => skills.load(file('skills')));
  handle('skills:save', (spec) => skills.save(file('skills'), spec || {}));
  handle('audit:verify', () => store.verifyChain());
  handle('memory:proof', async (id) => {
    const proof = store.proof(Number(id));
    if (!proof) return false;
    const { filePath } = await dialog.showSaveDialog(win, { defaultPath: `paxwave-proof-${proof.seq}.json` });
    if (!filePath) return false;
    fs.writeFileSync(filePath, JSON.stringify(proof, null, 2), { mode: 0o600 });
    store.log('user', 'proof.export', String(proof.seq));
    return true;
  });
  handle('audit', () => store.auditLog(100));
}

function buildMenu() {
  const ui = (ch, data) => () => { showWindow(); win.webContents.focus(); send(ch, data); };
  const wc = () => active()?.view?.webContents;
  const isMac = process.platform === 'darwin';
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(isMac ? [{ role: 'appMenu' }] : []),
    { label: t('menu.file'), submenu: [
      { label: t('tabs.new'), accelerator: 'CmdOrCtrl+T', click: () => { showWindow(); win.webContents.focus(); newTab(); } },
      { label: t('tabs.private'), accelerator: 'CmdOrCtrl+Shift+N', click: () => { showWindow(); win.webContents.focus(); newTab(null, { private: true }); } },
      { label: t('menu.reopen'), accelerator: 'CmdOrCtrl+Shift+T', click: () => { if (win) reopenTab(); } },
      { label: t('menu.next'), accelerator: 'Ctrl+Tab', click: () => { if (win) cycleTab(1); } },
      { label: t('menu.prev'), accelerator: 'Ctrl+Shift+Tab', click: () => { if (win) cycleTab(-1); } },
      ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => ({ label: t('menu.tabn', { n }), accelerator: `CmdOrCtrl+${n}`, visible: false,
        click: () => { if (win) selectIndex(n === 9 ? tabs.length - 1 : n - 1); } })),
      { label: t('menu.print'), accelerator: 'CmdOrCtrl+P', click: () => wc()?.print() },
      { label: t('tabs.close'), accelerator: 'CmdOrCtrl+W', click: () => { if (win) closeTab(activeId); } },
      { type: 'separator' }, isMac ? { role: 'close', accelerator: 'CmdOrCtrl+Shift+W' } : { role: 'quit' },
    ] },
    { role: 'editMenu', label: t('menu.edit') },
    { label: t('menu.view'), submenu: [
      { label: t('pal.split'), accelerator: 'CmdOrCtrl+Shift+D', click: toggleSplit },
      { label: t('pal.title'), accelerator: 'CmdOrCtrl+K', click: ui('open-palette') },
      { label: t('menu.addressbar'), accelerator: 'CmdOrCtrl+L', click: ui('focus-address') },
      { label: t('find'), accelerator: 'CmdOrCtrl+F', click: ui('open-find') },
      { label: t('ai.panel'), accelerator: 'CmdOrCtrl+J', click: ui('open-panel', 'ai') },
      { label: t('nav.memory'), accelerator: 'CmdOrCtrl+Y', click: ui('open-panel', 'memory') },
      { label: t('reload'), accelerator: 'CmdOrCtrl+R', click: () => wc()?.reload() },
      { label: t('back'), accelerator: 'CmdOrCtrl+[', click: () => wc()?.navigationHistory.goBack() },
      { label: t('forward'), accelerator: 'CmdOrCtrl+]', click: () => wc()?.navigationHistory.goForward() },
      { label: t('zoom.in'), accelerator: 'CmdOrCtrl+=', click: () => wc()?.setZoomLevel(wc().getZoomLevel() + 0.5) },
      { label: t('zoom.out'), accelerator: 'CmdOrCtrl+-', click: () => wc()?.setZoomLevel(wc().getZoomLevel() - 0.5) },
      { label: t('zoom.reset'), accelerator: 'CmdOrCtrl+0', click: () => wc()?.setZoomLevel(0) },
      { role: 'togglefullscreen' },
    ] },
    { role: 'windowMenu', label: t('menu.window') },
    { label: t('menu.help'), submenu: [
      { label: t('menu.default'), click: () => { app.setAsDefaultProtocolClient('http'); app.setAsDefaultProtocolClient('https'); } },
    ] },
  ]));
}

// ссылки из других приложений (когда Paxwave выбран браузером по умолчанию)
const pending = [];
app.on('open-url', (e, url) => {
  e.preventDefault();
  if (!shield.isWebUrl(url)) return;
  if (!store) return void pending.push(url);
  showWindow();
  newTab(url);
});

function buildTray() {
  try {
    tray ||= new Tray(nativeImage.createFromPath(path.join(__dirname, '..', 'renderer', 'tray.png')));
    tray.setToolTip(t('tray.tip'));
    tray.setContextMenu(Menu.buildFromTemplate([{ label: t('tray.open'), click: showWindow }, { label: t('quit'), click: () => app.quit() }]));
  } catch (e) { console.error('tray', e.message); }
}

app.whenReady().then(() => {
  fs.mkdirSync(app.getPath('userData'), { recursive: true });
  settings = loadSettings();
  // испорченная политика не должна молча снимать защиту: не запускаемся
  try { policy = policies.load(); } catch (e) { dialog.showErrorBox('Paxwave', e.message); return app.exit(1); }
  policies.apply(settings, policy);
  applyLook();
  store = new Store(file('paxwave.db'));
  store.prune(settings.retentionDays);
  const restore = [...settings.session];
  for (const url of restore.length ? restore : ['']) {
    tabs.push({ id: nextId++, title: url ? shield.hostOf(url) : t('tabs.new'), url, loading: false, private: false, view: null, error: null });
  }
  activeId = (tabs[settings.activeIndex] || tabs[0]).id;
  vault = new Vault(store, {
    available: () => safeStorage.isEncryptionAvailable() && safeStorage.getSelectedStorageBackend?.() !== 'basic_text',
    encrypt: (text) => safeStorage.encryptString(text).toString('base64'),
    decrypt: (data) => safeStorage.decryptString(Buffer.from(data, 'base64')),
  });
  registerIpc();
  nativeTheme.on('updated', () => store && send('state', publicState()));
  buildMenu();
  createWindow();
  pending.splice(0).forEach((url) => newTab(url));
  buildTray();
  setInterval(tick, 60000);
  setInterval(() => sleepTabs().catch((e) => console.error('sleep', e.message)), Math.min(60000, SLEEP_AFTER));
  setTimeout(tick, 5000);
});

app.on('second-instance', showWindow);
app.on('activate', showWindow);
app.on('before-quit', () => {
  quitting = true;
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; saveSettings(); }
});
// окно можно закрыть, а включённые агенты продолжат работать в фоне
app.on('window-all-closed', () => {
  if (quitting) return;
  const hasAgents = store && agents.listAgents(store).some((a) => a.enabled);
  if (!hasAgents && process.platform !== 'darwin') app.quit();
});
