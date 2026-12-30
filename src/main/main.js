'use strict';
const { app, BrowserWindow, WebContentsView, ipcMain, safeStorage, session, Menu, Tray, Notification, dialog, nativeImage, clipboard, nativeTheme, shell, systemPreferences } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { Store } = require('../core/store');
const agents = require('../core/agents');
const ai = require('../core/ai');
const commands = require('../core/commands');
const shield = require('../core/shield');
const skills = require('../core/skills');
const { Vault, originOf, readScript, fillScript } = require('../core/vault');

if (process.env.IZDEN_USER_DATA) app.setPath('userData', process.env.IZDEN_USER_DATA);
if (!app.requestSingleInstanceLock()) app.exit(0);

const TOOLBAR = 52, SIDEBAR = 230, PANEL = 380;
let win, store, vault, tray, settings, quitting = false;
const closed = []; // недавно закрытые обычные вкладки
let tabs = [], activeId = null, nextId = 1, panelOpen = false;
const sessionKeys = {}; // если системное шифрование недоступно, ключ живёт только до выхода
const running = new Set();
const warned = new Set();
const downloads = []; // только за этот запуск
let nextDownload = 1;
let blocked = 0;

const DEFAULTS = {
  searchEngine: 'duckduckgo', searxngUrl: '', memoryEnabled: true, retentionDays: 365,
  excluded: shield.DEFAULT_EXCLUDED, blockTrackers: true, httpsOnly: true,
  provider: 'anthropic', models: {}, aiEnabled: true, permissions: {}, keys: {}, session: [], activeIndex: 0,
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
    activeId, panelOpen, blocked,
    tabs: tabs.map((t) => ({ id: t.id, title: t.title, url: t.url, loading: t.loading, private: t.private, error: t.error, favicon: t.favicon,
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
  for (const t of tabs) {
    if (!t.view) continue;
    const visible = t.id === activeId && Boolean(t.url) && !t.error;
    t.view.setVisible(visible);
    if (visible) t.view.setBounds({ x: SIDEBAR, y: TOOLBAR, width: Math.max(0, width - SIDEBAR - (panelOpen ? PANEL : 0)), height: Math.max(0, height - TOOLBAR) });
  }
}

function update() {
  // восстановленная после запуска вкладка загружается, когда на неё переключились
  const t = active();
  if (win && t && t.url && !t.view && !t.error) ensureView(t).webContents.loadURL(t.url).catch(() => {});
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
  const ask = { media: 'камеру или микрофон', geolocation: 'ваше местоположение', notifications: 'уведомления' };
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
      const { response } = await dialog.showMessageBox(win, { type: 'question', buttons: ['Запретить', 'Разрешить'], defaultId: 0, cancelId: 0,
        message: `Разрешить ${shield.hostOf(origin)} использовать ${ask[permission]}?` });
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
    store.log('user', 'download.start', ses.isPersistent() ? `${d.name} ${shield.hostOf(item.getURL())}` : 'приватная вкладка');
    const sync = (state) => { d.received = item.getReceivedBytes(); d.path = item.getSavePath(); d.state = state; send('downloads-changed'); };
    item.on('updated', (_ev, state) => sync(state));
    item.once('done', (_ev, state) => sync(state));
    send('open-panel', 'downloads');
  });
  ses.setUserAgent(ses.getUserAgent().replace(/\s(Electron|izden|Izden)\/\S+/g, ''));
  ses.webRequest.onBeforeRequest((d, cb) => {
    if (settings.blockTrackers && d.resourceType !== 'mainFrame' && shield.isTracker(d.url)) {
      blocked++;
      return cb({ cancel: true });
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
      dialog.showMessageBox(win, { type: 'warning', message: 'Адрес может подделывать другой сайт',
        detail: `В адресе «${fake}» смешаны похожие буквы разных алфавитов. Не вводите здесь пароли и данные карт.` });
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
    tab.error = 'Вкладка перестала работать. Нажмите «Обновить».'; tab.loading = false; update();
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
  const tab = { id: nextId++, title: opts.private ? 'Приватная вкладка' : 'Новая вкладка', url: '', loading: false, private: Boolean(opts.private), view: null, error: null };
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
    items.push({ label: 'Открыть ссылку в новой вкладке', click: () => newTab(p.linkURL, { private: tab.private, after: tab.id, background: true }) },
      { label: 'Скопировать адрес ссылки', click: () => clipboard.writeText(p.linkURL) }, { type: 'separator' });
  }
  if (p.isEditable) items.push({ role: 'cut', label: 'Вырезать' }, { role: 'copy', label: 'Копировать' }, { role: 'paste', label: 'Вставить' }, { type: 'separator' });
  else if (p.selectionText) {
    const text = p.selectionText.trim().slice(0, 200);
    items.push({ role: 'copy', label: 'Копировать' },
      { label: 'Искать выделенное', click: () => newTab(commands.searchUrl(text, settings), { private: tab.private, after: tab.id }) },
      { label: 'Найти в памяти', click: () => send('memory-query', text) }, { type: 'separator' });
  }
  items.push({ label: 'Назад', enabled: wc.navigationHistory.canGoBack(), click: () => wc.navigationHistory.goBack() },
    { label: 'Вперёд', enabled: wc.navigationHistory.canGoForward(), click: () => wc.navigationHistory.goForward() },
    { label: 'Обновить', click: () => wc.reload() });
  Menu.buildFromTemplate(items).popup({ window: win });
}

function createWindow() {
  win = new BrowserWindow({
    width: 1360, height: 860, minWidth: 900, minHeight: 560, title: 'Izden', backgroundColor: nativeTheme.shouldUseDarkColors ? '#1f2421' : '#fcfdfb',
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
    if (n && Notification.isSupported()) new Notification({ title: `Izden: ${agent.name}`, body: `Изменений на страницах: ${n}` }).show();
  } finally {
    running.delete(agent.id);
    send('agents-changed');
  }
}

async function tick() {
  for (const a of agents.dueAgents(store)) await runOne(a).catch((e) => console.error('agent', e.message));
}

async function pageSource(tab, cloud) {
  if (cloud && shield.isExcludedFromMemory(tab.url, settings.excluded)) return null;
  const text = await tab.view.webContents.executeJavaScriptInIsolatedWorld(999, [{ code: "(document.body?.innerText || '').slice(0, 24000)" }]);
  return { url: shield.cleanUrl(tab.url), text };
}

function requireAi() {
  if (!settings.aiEnabled) throw new Error('AI выключен в настройках');
}

// Подтверждение личности перед выдачей пароля: Touch ID, а без него явное подтверждение
async function confirmOwner(reason) {
  if (process.platform === 'darwin' && systemPreferences.canPromptTouchID()) {
    try { await systemPreferences.promptTouchID(reason); return true; } catch { return false; }
  }
  const { response } = await dialog.showMessageBox(win, { type: 'question', buttons: ['Отмена', 'Подтвердить'], defaultId: 0, cancelId: 0, message: reason });
  return response === 1;
}

function activePage() {
  const tab = active();
  if (!tab?.view || tab.error) throw new Error('Откройте страницу входа');
  return tab.view.webContents;
}

async function gather({ question, scope }) {
  requireAi();
  const q = String(question || '').trim();
  if (!q) throw new Error('Напишите вопрос');
  const tab = active();
  let provider = settings.provider;
  // приватная вкладка: только локальная модель
  if (tab?.private) provider = 'ollama';
  let sources = [];
  if (scope === 'memory') {
    sources = store.search(q, { limit: 6 }).map((r) => ({ url: r.url, date: r.last_seen, text: store.getPage(r.id).text }));
    if (!sources.length) throw new Error('В памяти пока нет страниц по этому запросу');
  } else if (scope === 'page' && tab?.view && tab.url && !tab.error) {
    const source = await pageSource(tab, !ai.PROVIDERS[provider]?.local);
    if (!source) throw new Error('Этот сайт в защищённом списке: его содержимое не отправляется в облачные модели. Используйте Ollama.');
    sources = [source];
  } else if (scope === 'tabs') {
    // приватные и защищённые вкладки в сравнение не попадают
    const open = tabs.filter((t) => !t.private && t.view && t.url && !t.error).slice(0, 6);
    sources = (await Promise.all(open.map((t) => pageSource(t, !ai.PROVIDERS[provider]?.local)))).filter(Boolean);
    if (!sources.length) throw new Error('Нет открытых страниц, которые можно сравнить');
  }
  return { q, provider, sources };
}

async function askAi(req) {
  const { scope } = req;
  const { q, provider, sources } = await gather(req);
  const res = await ai.ask({ provider, key: getKey(provider), model: settings.models[provider], question: q, sources });
  store.log('ai', 'request', `${provider} ${settings.models[provider]} scope=${scope} chars=${res.chars} masked=${JSON.stringify(res.masked)}`);
  return { answer: res.answer, masked: res.masked, sources: sources.map((s) => s.url), provider };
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
  handle('bookmark', () => { const t = active(); if (t?.url) store.toggleBookmark(t.url, t.title); update(); });

  handle('memory:search', (q, sinceDays) => store.search(String(q || ''), { sinceDays: Number(sinceDays) || 0 }));
  handle('memory:forget', (id) => { store.forget(Number(id)); update(); });
  handle('memory:forgetAll', async () => {
    const { response } = await dialog.showMessageBox(win, { type: 'warning', buttons: ['Отмена', 'Удалить всё'], defaultId: 0, cancelId: 0, message: 'Удалить всю память?', detail: 'Это действие нельзя отменить.' });
    if (response !== 1) return false;
    store.forgetAll(); store.log('user', 'memory.forgetAll'); update(); return true;
  });
  handle('memory:export', async () => {
    const { filePath } = await dialog.showSaveDialog(win, { defaultPath: 'izden-memory.json' });
    if (!filePath) return false;
    fs.writeFileSync(filePath, JSON.stringify(store.exportAll(), null, 2), { mode: 0o600 });
    store.log('user', 'memory.export'); return true;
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
    return { ...rest, hasKey: Object.fromEntries(Object.keys(ai.PROVIDERS).map((p) => [p, Boolean(keys[p] || sessionKeys[p])])), providers: ai.PROVIDERS, version: app.getVersion() };
  });
  handle('settings:set', (patch) => {
    const allowed = ['searchEngine', 'searxngUrl', 'memoryEnabled', 'retentionDays', 'excluded', 'blockTrackers', 'httpsOnly', 'provider', 'models', 'aiEnabled'];
    for (const k of allowed) if (k in patch) settings[k] = patch[k];
    saveSettings();
    store.prune(settings.retentionDays);
    store.log('user', 'settings.change', Object.keys(patch).join(','));
    update();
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
    if (!found?.password) throw new Error('Заполните логин и пароль на странице и нажмите ещё раз');
    if (wc.getURL() !== url) throw new Error('Страница изменилась, повторите');
    return vault.add(url, found.username, found.password);
  });
  handle('vault:fill', async (id) => {
    const cred = vault.get(Number(id));
    const wc = activePage();
    const wrong = () => originOf(wc.getURL()) !== cred?.origin;
    if (!cred || wrong()) throw new Error('Этот пароль от другого сайта');
    if (!await confirmOwner(`Подставить пароль для ${shield.hostOf(cred.origin)}`)) return false;
    if (wrong()) throw new Error('Страница изменилась, пароль не подставлен');
    const ok = await wc.executeJavaScriptInIsolatedWorld(999, [{ code: fillScript(cred.username, vault.secret(cred.id)) }]);
    if (!ok) throw new Error('На странице нет поля пароля');
    store.log('user', 'password.fill', shield.hostOf(cred.origin));
    return true;
  });
  handle('vault:copy', async (id) => {
    const cred = vault.get(Number(id));
    if (!cred || !await confirmOwner(`Скопировать пароль для ${shield.hostOf(cred.origin)}`)) return false;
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
    const { q, provider, sources } = await gather(req);
    const p = ai.prepare(provider, q, sources);
    return { system: ai.SYSTEM, prompt: p.prompt, masked: p.counts, local: p.local, provider };
  });
  handle('skills', () => skills.load(file('skills')));
  handle('audit:verify', () => store.verifyChain());
  handle('memory:proof', async (id) => {
    const proof = store.proof(Number(id));
    if (!proof) return false;
    const { filePath } = await dialog.showSaveDialog(win, { defaultPath: `izden-proof-${proof.seq}.json` });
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
    { label: 'Файл', submenu: [
      { label: 'Новая вкладка', accelerator: 'CmdOrCtrl+T', click: () => { showWindow(); win.webContents.focus(); newTab(); } },
      { label: 'Приватная вкладка', accelerator: 'CmdOrCtrl+Shift+N', click: () => { showWindow(); win.webContents.focus(); newTab(null, { private: true }); } },
      { label: 'Вернуть закрытую вкладку', accelerator: 'CmdOrCtrl+Shift+T', click: () => { if (win) reopenTab(); } },
      { label: 'Следующая вкладка', accelerator: 'Ctrl+Tab', click: () => { if (win) cycleTab(1); } },
      { label: 'Предыдущая вкладка', accelerator: 'Ctrl+Shift+Tab', click: () => { if (win) cycleTab(-1); } },
      ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => ({ label: `Вкладка ${n}`, accelerator: `CmdOrCtrl+${n}`, visible: false,
        click: () => { if (win) selectIndex(n === 9 ? tabs.length - 1 : n - 1); } })),
      { label: 'Печать…', accelerator: 'CmdOrCtrl+P', click: () => wc()?.print() },
      { label: 'Закрыть вкладку', accelerator: 'CmdOrCtrl+W', click: () => { if (win) closeTab(activeId); } },
      { type: 'separator' }, isMac ? { role: 'close', accelerator: 'CmdOrCtrl+Shift+W' } : { role: 'quit' },
    ] },
    { role: 'editMenu' },
    { label: 'Вид', submenu: [
      { label: 'Адресная строка', accelerator: 'CmdOrCtrl+L', click: ui('focus-address') },
      { label: 'Найти на странице', accelerator: 'CmdOrCtrl+F', click: ui('open-find') },
      { label: 'Панель AI', accelerator: 'CmdOrCtrl+J', click: ui('open-panel', 'ai') },
      { label: 'Память', accelerator: 'CmdOrCtrl+Y', click: ui('open-panel', 'memory') },
      { label: 'Обновить', accelerator: 'CmdOrCtrl+R', click: () => wc()?.reload() },
      { label: 'Назад', accelerator: 'CmdOrCtrl+[', click: () => wc()?.navigationHistory.goBack() },
      { label: 'Вперёд', accelerator: 'CmdOrCtrl+]', click: () => wc()?.navigationHistory.goForward() },
      { label: 'Увеличить', accelerator: 'CmdOrCtrl+=', click: () => wc()?.setZoomLevel(wc().getZoomLevel() + 0.5) },
      { label: 'Уменьшить', accelerator: 'CmdOrCtrl+-', click: () => wc()?.setZoomLevel(wc().getZoomLevel() - 0.5) },
      { label: 'Обычный размер', accelerator: 'CmdOrCtrl+0', click: () => wc()?.setZoomLevel(0) },
      { role: 'togglefullscreen' },
    ] },
    { role: 'windowMenu' },
    { label: 'Справка', submenu: [
      { label: 'Сделать браузером по умолчанию', click: () => { app.setAsDefaultProtocolClient('http'); app.setAsDefaultProtocolClient('https'); } },
    ] },
  ]));
}

// ссылки из других приложений (когда Izden выбран браузером по умолчанию)
const pending = [];
app.on('open-url', (e, url) => {
  e.preventDefault();
  if (!shield.isWebUrl(url)) return;
  if (!store) return void pending.push(url);
  showWindow();
  newTab(url);
});

app.whenReady().then(() => {
  fs.mkdirSync(app.getPath('userData'), { recursive: true });
  settings = loadSettings();
  store = new Store(file('izden.db'));
  store.prune(settings.retentionDays);
  const restore = [...settings.session];
  for (const url of restore.length ? restore : ['']) {
    tabs.push({ id: nextId++, title: url ? shield.hostOf(url) : 'Новая вкладка', url, loading: false, private: false, view: null, error: null });
  }
  activeId = (tabs[settings.activeIndex] || tabs[0]).id;
  vault = new Vault(store, {
    available: () => safeStorage.isEncryptionAvailable() && safeStorage.getSelectedStorageBackend?.() !== 'basic_text',
    encrypt: (text) => safeStorage.encryptString(text).toString('base64'),
    decrypt: (data) => safeStorage.decryptString(Buffer.from(data, 'base64')),
  });
  registerIpc();
  buildMenu();
  createWindow();
  pending.splice(0).forEach((url) => newTab(url));
  try {
    tray = new Tray(nativeImage.createFromPath(path.join(__dirname, '..', 'renderer', 'tray.png')));
    tray.setToolTip('Izden — агенты работают');
    tray.setContextMenu(Menu.buildFromTemplate([{ label: 'Открыть Izden', click: showWindow }, { label: 'Выйти', click: () => app.quit() }]));
  } catch (e) { console.error('tray', e.message); }
  setInterval(tick, 60000);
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
