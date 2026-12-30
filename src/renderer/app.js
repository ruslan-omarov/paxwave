'use strict';
const $ = (id) => document.getElementById(id);
const call = (...a) => window.izden.call(...a);
const isMac = navigator.platform.startsWith('Mac');
document.documentElement.classList.toggle('mac', isMac);
let state = { tabs: [] }, panel = null;

// весь текст вставляется только как текст: заголовки сайтов не могут внедрить HTML
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'role' || k.includes('-')) el.setAttribute(k, v);
    else el[k] = v;
  }
  el.append(...children.filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}
function icon(name) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg'), use = document.createElementNS(NS, 'use');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  use.setAttribute('href', '#i-' + name);
  svg.append(use);
  return svg;
}
const setIcon = (el, name) => {
  const use = el.querySelector('use'), href = '#i-' + name;
  if (use.getAttribute('href') !== href) use.setAttribute('href', href);
};
const field = (label, control) => h('label', { className: 'field' }, h('span', {}, label), control);
const link = (url, text) => h('a', { href: '#', title: url, onclick: (e) => { e.preventDefault(); call('tab:open', url); } }, text);
const fmt = (ts) => new Date(ts).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' });
const errorText = (e) => String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
const rules = new Intl.PluralRules('ru');
const plural = (n, one, few, many) => `${n} ${{ one, few }[rules.select(n)] || many}`;
const hostOf = (url) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; } };
function when(ts) {
  const d = new Date(ts), today = new Date(), yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return d.toLocaleTimeString('ru-RU', { timeStyle: 'short' });
  if (d.toDateString() === yesterday.toDateString()) return 'вчера';
  return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });
}
const every = (min) => (min % 1440 === 0 ? (min === 1440 ? 'раз в сутки' : `раз в ${plural(min / 1440, 'день', 'дня', 'дней')}`)
  : min % 60 === 0 ? (min === 60 ? 'каждый час' : `раз в ${plural(min / 60, 'час', 'часа', 'часов')}`) : `раз в ${plural(min, 'минуту', 'минуты', 'минут')}`);

// ---------- команды на новой вкладке: нажатие подставляет команду в поле поиска ----------
const COMMANDS = [
  ['@memory', ' gpu банки', 'найти в своей памяти'],
  ['@research', ' вопрос', 'ответ AI по вашей памяти'],
  ['@monitor', ' site.com', 'следить за изменениями страницы'],
  ['@private', '', 'вкладка без памяти, AI только локальный'],
];
$('commands').append(h('tbody', {}, ...COMMANDS.map(([c, arg, d]) => h('tr', {},
  h('td', {}, h('button', { onclick: () => { $('homesearch').value = c + ' '; $('homesearch').focus(); } }, c + arg)), h('td', {}, d)))));

// ---------- вкладки: узлы переиспользуются, чтобы не терять фокус и наведение ----------
const tabNodes = new Map();
function createTab(id) {
  const fav = h('span', { className: 'favicon' }), title = h('span', { className: 'title' });
  const el = h('div', {
    className: 'tab', role: 'tab',
    onclick: () => call('tab:select', id),
    onauxclick: (e) => { if (e.button === 1) call('tab:close', id); },
    onkeydown: (e) => {
      if (e.target !== el) return;
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); call('tab:select', id); }
      if (e.key === 'Delete' || e.key === 'Backspace') call('tab:close', id);
      const next = { ArrowDown: el.nextElementSibling, ArrowUp: el.previousElementSibling, Home: el.parentNode.firstElementChild, End: el.parentNode.lastElementChild }[e.key];
      if (next) { e.preventDefault(); next.focus(); }
    },
  }, fav, title, h('button', { className: 'iconbtn close', title: 'Закрыть вкладку', 'aria-label': 'Закрыть вкладку', tabIndex: -1,
    onclick: (e) => { e.stopPropagation(); call('tab:close', id); } }, icon('close')));
  return { el, fav, title, key: '' };
}
function drawFavicon(node, t) {
  const safe = /^data:image\//.test(t.favicon || '') ? t.favicon : '';
  const host = hostOf(t.url);
  const key = [t.loading, t.private, Boolean(t.error), safe, host].join('|');
  if (node.key === key) return;
  node.key = key;
  const letter = !t.loading && !t.error && !t.private && !safe && host;
  node.fav.className = `favicon ${letter ? 'letter' : 'plain'}`;
  node.fav.replaceChildren(t.loading ? h('span', { className: 'spinner' }) : t.error ? icon('warn') : t.private ? icon('private')
    : safe ? h('img', { src: safe, alt: '' }) : host ? host[0] : icon('search'));
}
function renderTabs(s) {
  for (const [id, n] of tabNodes) if (!s.tabs.some((t) => t.id === id)) { n.el.remove(); tabNodes.delete(id); }
  s.tabs.forEach((t, i) => {
    let n = tabNodes.get(t.id);
    const fresh = !n;
    if (fresh) tabNodes.set(t.id, n = createTab(t.id));
    if ($('tabs').children[i] !== n.el) $('tabs').insertBefore(n.el, $('tabs').children[i] || null);
    const on = t.id === s.activeId, turnedOn = on && !n.el.classList.contains('active');
    n.el.className = `tab${on ? ' active' : ''}${t.private ? ' private' : ''}${t.error ? ' failed' : ''}`;
    n.el.setAttribute('aria-selected', String(on));
    n.el.tabIndex = on ? 0 : -1;
    const title = t.title || t.url || 'Новая вкладка';
    if (n.title.textContent !== title) n.title.textContent = title;
    n.el.title = t.url ? `${title}\n${t.url}` : title;
    drawFavicon(n, t);
    if (turnedOn) n.el.scrollIntoView({ block: 'nearest' });
  });
}

let bookmarksKey = '';
function renderBookmarks(list) {
  const key = JSON.stringify(list);
  if (key === bookmarksKey) return;
  bookmarksKey = key;
  $('bookmarkshead').hidden = !list.length;
  $('bookmarks').replaceChildren(...list.map((b) => h('button', { className: 'tab', title: b.url, onclick: () => call('tab:open', b.url) },
    h('span', { className: 'favicon letter' }, hostOf(b.url)[0] || '?'), h('span', { className: 'title' }, b.title))));
}

const ERRORS = {
  '-105': 'Сайт с таким адресом не найден. Проверьте, нет ли опечатки.',
  '-106': 'Нет подключения к интернету. Проверьте сеть и попробуйте снова.',
  '-102': 'Сайт отклонил соединение. Возможно, он сейчас не работает.',
  '-118': 'Сайт слишком долго не отвечает.', '-7': 'Сайт слишком долго не отвечает.',
};
function errorHint(error) {
  const code = Number(/\((-\d+)\)$/.exec(error)?.[1]);
  if (code <= -200 && code > -300) return 'Сертификат сайта не прошёл проверку, поэтому соединение небезопасно.';
  return ERRORS[code] || 'Проверьте адрес и подключение к интернету.';
}

function render(s) {
  $('aibtn').hidden = s.aiEnabled === false;
  state = s;
  const tab = s.tabs.find((t) => t.id === s.activeId) || {};
  renderTabs(s);
  renderBookmarks(s.bookmarks);
  if (document.activeElement !== $('address') || $('address').dataset.tab !== String(s.activeId)) {
    $('address').value = tab.url || '';
    $('address').dataset.tab = String(s.activeId);
  }
  $('back').disabled = !tab.canBack;
  $('forward').disabled = !tab.canForward;
  $('reload').disabled = !tab.url;
  const reloadLabel = tab.loading ? 'Остановить загрузку' : 'Обновить';
  setIcon($('reload'), tab.loading ? 'close' : 'reload');
  $('reload').title = reloadLabel;
  $('reload').setAttribute('aria-label', reloadLabel);
  const starred = s.bookmarks.some((b) => b.url === tab.url);
  const starLabel = starred ? 'Убрать из избранного' : 'В избранное';
  $('star').setAttribute('aria-pressed', String(starred));
  $('star').setAttribute('aria-label', starLabel);
  $('star').title = starLabel;
  $('star').hidden = !tab.url;
  const insecure = /^http:/.test(tab.url || '');
  const [siteIcon, siteClass, siteTitle] = tab.private ? ['private', 'private', insecure ? 'Приватная вкладка, соединение не защищено' : 'Приватная вкладка']
    : !tab.url ? ['search', '', ''] : insecure || tab.error ? ['warn', 'warn', tab.error ? 'Страница не открылась' : 'Соединение не защищено'] : ['lock', '', 'Соединение по HTTPS'];
  setIcon($('siteicon'), siteIcon);
  $('siteicon').className = siteClass;
  $('siteicon').title = siteTitle;
  document.body.classList.toggle('private-tab', Boolean(tab.private));
  $('memcount').textContent = s.memory.enabled ? s.memory.pages : 'выкл';
  $('memline').textContent = !s.memory.enabled ? 'Память выключена. Включить её можно в Shield.'
    : s.memory.pages ? `В памяти ${plural(s.memory.pages, 'страница', 'страницы', 'страниц')} с ${plural(s.memory.domains, 'сайта', 'сайтов', 'сайтов')}. Всё хранится на этом компьютере.`
      : 'Память пуста. Открытые страницы появятся здесь и останутся на этом компьютере.';
  $('home').hidden = Boolean(tab.url);
  $('error').hidden = !tab.error;
  $('errortext').textContent = tab.error ? `${tab.url}: ${tab.error}` : '';
  $('errorhint').textContent = tab.error ? errorHint(tab.error) : '';
  if (!tab.url) renderHome(s, tab);
}

let homeKey = '', homeSeq = 0;
async function renderHome(s, tab, force = false) {
  if ($('homesearch').dataset.tab !== String(tab.id)) {
    $('homesearch').value = '';
    $('homesearch').dataset.tab = String(tab.id);
  }
  $('privatenote').hidden = !tab.private;
  $('trail').hidden = Boolean(tab.private) || !s.memory.pages || !s.memory.enabled;
  const key = [tab.id, s.memory.pages, s.memory.enabled].join('|');
  if (key === homeKey && !force) return;
  homeKey = key;
  const my = ++homeSeq;
  const [rows, { agents }] = await Promise.all([call('memory:search', '', 0), call('agents:list')]);
  if (my !== homeSeq) return;
  $('trail').replaceChildren(...rows.slice(0, 5).map((r) => h('button', { className: 'step', title: r.url, onclick: () => call('address', r.url) },
    h('span', { className: 'title' }, r.title), h('span', { className: 'site' }, r.domain), h('time', {}, when(r.last_seen)))));
  const last = Math.max(0, ...agents.map((a) => a.last_run || 0));
  const urls = agents.reduce((n, a) => n + a.urls.length, 0);
  $('agentline').textContent = agents.length
    ? `${plural(agents.length, 'агент проверяет', 'агента проверяют', 'агентов проверяют')} ${plural(urls, 'страницу', 'страницы', 'страниц')}. ${last ? `Последняя проверка: ${fmt(last)}.` : 'Проверок ещё не было.'}`
    : 'Агентов пока нет. Создайте первого, чтобы следить за изменениями на сайтах.';
}

function refreshHome() {
  const tab = state.tabs.find((t) => t.id === state.activeId);
  if (tab && !tab.url) renderHome(state, tab, true);
}

async function openPanel(name, arg) {
  panel = name;
  $('panel').hidden = !name;
  document.body.classList.toggle('panel', Boolean(name));
  document.querySelectorAll('nav button').forEach((b) => {
    b.classList.toggle('active', b.dataset.panel === name);
    b.setAttribute('aria-pressed', String(b.dataset.panel === name));
  });
  $('aibtn').setAttribute('aria-pressed', String(name === 'ai'));
  await call('panel', Boolean(name));
  if (!name || panel !== name) return;
  const [title, view] = PANELS[name];
  $('paneltitle').textContent = title;
  // у каждого открытия свой контейнер: запоздавший ответ прошлой панели не попадёт в новую
  const body = h('div');
  $('panelbody').replaceChildren(body);
  $('panelbody').scrollTop = 0;
  await view(body, arg);
}

async function aiPanel(body, preset = {}) {
  const cfg = await call('settings:get');
  const q = h('textarea', { rows: 4, id: 'question', placeholder: 'Например: какие здесь сроки и цены?', value: preset.question || '' });
  const scope = h('select', { id: 'scope' }, h('option', { value: 'page' }, 'Про открытую страницу'),
    h('option', { value: 'tabs' }, 'Сравнить открытые вкладки'), h('option', { value: 'memory' }, 'По моей памяти'), h('option', { value: 'none' }, 'Без контекста'));
  scope.value = preset.scope || 'page';
  const out = h('div', { id: 'answer' });
  const btn = h('button', { className: 'primary', title: isMac ? '⌘↩' : 'Ctrl+Enter' }, 'Спросить');
  const go = async () => {
    btn.disabled = true;
    out.replaceChildren(h('p', { className: 'muted' }, 'Думаю…'));
    try {
      const r = await call('ai:ask', { question: q.value, scope: scope.value });
      const masked = Object.entries(r.masked).map(([k, v]) => `${k}: ${v}`).join(', ');
      out.replaceChildren(h('div', { className: 'card' }, h('pre', {}, r.answer)),
        ...(masked ? [h('p', { className: 'muted' }, `Shield скрыл перед отправкой: ${masked}`)] : []),
        ...r.sources.map((u, i) => h('div', { className: 'card' }, link(u, `[${i + 1}] ${u}`))));
    } catch (e) { out.replaceChildren(h('div', { className: 'card' }, errorText(e))); }
    btn.disabled = false;
  };
  btn.addEventListener('click', go);
  const list = await call('skills');
  const skill = h('select', { id: 'skill' }, h('option', { value: '' }, 'Свой вопрос'), ...list.map((s) => h('option', { value: s.id }, s.title)));
  skill.addEventListener('change', () => {
    const s = list.find((x) => x.id === skill.value);
    if (s) { q.value = s.prompt; scope.value = s.scope; }
  });
  // «стекло данных»: показываем ровно то, что получит модель
  const peek = h('button', { id: 'peek', onclick: async () => {
    try {
      const p = await call('ai:preview', { question: q.value, scope: scope.value });
      const hidden = Object.entries(p.masked).map(([k, v]) => `${k}: ${v}`).join(', ');
      out.replaceChildren(h('p', { className: 'muted' }, p.local ? 'Локальная модель: данные не покидают компьютер.'
        : `Уйдёт в ${cfg.providers[p.provider].label}. Скрыто: ${hidden || 'ничего'}`),
      h('div', { className: 'card' }, h('pre', {}, `${p.system}\n\n${p.prompt}`)));
    } catch (e) { out.replaceChildren(h('div', { className: 'card' }, errorText(e))); }
  } }, 'Что уйдёт в модель?');
  q.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !btn.disabled) { e.preventDefault(); go(); } });
  const isPrivate = state.tabs.find((t) => t.id === state.activeId)?.private;
  const model = cfg.models[cfg.provider];
  body.append(h('p', { className: 'muted' }, isPrivate ? 'Приватная вкладка: отвечает только локальная модель.'
    : model ? `Модель: ${cfg.providers[cfg.provider].label} ${model}` : 'Модель не выбрана. ',
  !isPrivate && !model && h('button', { className: 'linkbtn', onclick: () => openPanel('settings') }, 'Открыть настройки')),
  field('Навык', skill), field('Где искать ответ', scope), field('Вопрос', q), h('div', { className: 'row' }, btn, peek), out);
  if (!preset.question) q.focus();
  if (preset.question) go();
}

async function memoryPanel(body, query = '') {
  const input = h('input', { id: 'memquery', placeholder: 'Слова из текста или заголовка', value: query });
  const since = h('select', {}, ...[[0, 'За всё время'], [1, 'За сутки'], [7, 'За неделю'], [90, 'За 3 месяца']].map(([v, l]) => h('option', { value: v }, l)));
  const list = h('div', { id: 'memlist' });
  let seq = 0;
  const load = async () => {
    const my = ++seq;
    const rows = await call('memory:search', input.value, Number(since.value));
    if (my !== seq) return;
    list.replaceChildren(...(rows.length ? rows.map((r) => h('div', { className: 'card' },
      link(r.url, r.title),
      h('div', { className: 'muted' }, `${r.domain}, ${plural(r.visits, 'визит', 'визита', 'визитов')} с ${fmt(r.first_seen)}${r.changes ? `, менялась ${plural(r.changes, 'раз', 'раза', 'раз')}` : ''}`),
      h('div', { className: 'snippet' }, r.snippet),
      h('div', { className: 'row' }, h('button', { onclick: async () => { await call('memory:forget', r.id); load(); } }, 'Забыть'),
        h('button', { title: 'Файл с отпечатком: что было на странице и когда', onclick: () => call('memory:proof', r.id) }, 'Доказательство')))) : [h('p', { className: 'muted' }, input.value.trim() ? 'Ничего не нашлось. Попробуйте другие слова или период.' : 'Здесь появятся страницы, которые вы откроете.')]));
  };
  input.addEventListener('input', load);
  since.addEventListener('change', load);
  body.append(field('Поиск по страницам, которые вы открывали', input), field('Период', since), h('div', { className: 'row' },
    h('button', { onclick: () => openPanel('ai', { question: input.value, scope: 'memory' }) }, 'Спросить AI по памяти'),
    h('button', { onclick: () => call('memory:export') }, 'Экспорт'),
    h('button', { className: 'danger', onclick: async () => { if (await call('memory:forgetAll')) load(); } }, 'Удалить всё')), list);
  input.focus();
  await load();
}

async function agentsPanel(body, url = '') {
  const name = h('input', { placeholder: 'Например: Вендоры' });
  const urls = h('textarea', { rows: 4, id: 'agenturls', placeholder: 'https://example.com/prices', value: url || '' });
  const interval = h('select', {}, ...[[1440, 'Раз в сутки'], [360, 'Каждые 6 часов'], [60, 'Каждый час'], [15, 'Каждые 15 минут']].map(([v, l]) => h('option', { value: v }, l)));
  const msg = h('p', { className: 'muted' });
  const list = h('div', { id: 'agentlist' });
  const rep = h('pre', {});
  const load = async () => {
    const d = await call('agents:list');
    list.replaceChildren(...d.agents.map((a) => h('div', { className: 'card' },
      h('b', {}, a.name),
      h('div', { className: 'muted' }, `${plural(a.urls.length, 'страница', 'страницы', 'страниц')}, ${every(a.interval_min)}. ${a.running ? 'Проверяет сейчас…' : a.last_run ? 'Проверено ' + fmt(a.last_run) : 'Ещё не запускался'}`),
      h('div', { className: 'row' }, h('button', { onclick: () => call('agents:run', a.id) }, 'Запустить сейчас'),
        h('button', { className: 'danger', onclick: async () => { await call('agents:delete', a.id); load(); } }, 'Удалить')))));
    rep.textContent = d.report;
    refreshHome();
  };
  agentsPanel.reload = load;
  const create = h('button', { className: 'primary', onclick: async () => {
    try {
      await call('agents:create', { name: name.value, urls: urls.value.split(/\s+/).filter(Boolean).map((u) => /^https?:/i.test(u) ? u : 'https://' + u), intervalMin: Number(interval.value) });
      name.value = ''; urls.value = ''; msg.textContent = 'Агент создан.'; load();
    } catch (e) { msg.textContent = errorText(e); }
  } }, 'Создать агента');
  body.append(h('p', { className: 'muted' }, 'Агент проверяет страницы и показывает, что изменилось. Работает, пока Izden запущен (окно можно закрыть). Для работы при выключенном компьютере есть серверный агент.'),
    field('Название', name), field('Адреса, по одному в строке', urls), field('Как часто проверять', interval), create, msg, list, h('h3', {}, 'Отчёт за 7 дней'), h('div', { className: 'card' }, rep));
  await load();
}

async function shieldPanel(body) {
  const cfg = await call('settings:get');
  const toggle = (key, label, note) => h('label', { className: 'toggle' }, h('span', {}, label, note && h('small', {}, note)),
    h('input', { type: 'checkbox', role: 'switch', checked: cfg[key], onchange: (e) => call('settings:set', { [key]: e.target.checked }) }));
  const excluded = h('textarea', { rows: 8, spellcheck: false, value: cfg.excluded.join('\n') });
  const msg = h('p', { className: 'muted', role: 'status' });
  const log = await call('audit');
  const verdict = h('p', { className: 'muted', id: 'verdict', role: 'status' });
  body.append(toggle('memoryEnabled', 'Запоминать страницы', 'Кроме приватных вкладок и страниц с паролем'),
    toggle('blockTrackers', 'Блокировать трекеры', `С момента запуска заблокировано: ${state.blocked || 0}`),
    toggle('httpsOnly', 'Только HTTPS', 'Незащищённые адреса открываются по HTTPS'),
    toggle('aiEnabled', 'AI включён', 'Выключите, и ничего не будет отправляться моделям'),
    ...(Object.keys(cfg.permissions || {}).length ? [h('h3', {}, 'Разрешения сайтов')] : []),
    ...Object.entries(cfg.permissions || {}).map(([origin, p]) => h('div', { className: 'card' }, h('b', {}, origin),
      h('div', { className: 'muted' }, Object.entries(p).map(([k, v]) => `${k}: ${v ? 'разрешено' : 'запрещено'}`).join(', ')),
      h('div', { className: 'row' }, h('button', { onclick: async () => { await call('permissions:reset', origin); openPanel('shield'); } }, 'Сбросить')))),
    h('h3', {}, 'Защищённые сайты'),
    h('p', { className: 'muted' }, 'Izden не запоминает их и не отправляет в облачный AI. Домены со словом bank защищены всегда.'),
    field('Домены, по одному в строке', excluded),
    h('button', { onclick: async () => {
      await call('settings:set', { excluded: excluded.value.split(/\s+/).filter(Boolean) });
      msg.textContent = 'Список сохранён.';
    } }, 'Сохранить список'), msg,
    h('h3', {}, 'Журнал действий'),
    h('p', { className: 'muted' }, 'Каждая запись связана с предыдущей хешем, как в блокчейне: правка задним числом будет видна.'),
    h('div', { className: 'row' }, h('button', { id: 'verify', onclick: async () => {
      const r = await call('audit:verify');
      verdict.textContent = r.ok ? `Цепочка цела: ${r.count} записей. Отпечаток: ${r.head.slice(0, 16)}…` : `Нарушена на записи ${r.brokenAt}.`;
    } }, 'Проверить целостность')), verdict,
    ...(log.length ? log.map((r) => h('div', { className: 'logrow' }, h('b', {}, `${r.actor} ${r.action}`), ` ${r.detail}`, h('div', {}, fmt(r.ts)))) : [h('p', { className: 'muted' }, 'Записей пока нет.')]));
}

async function settingsPanel(body) {
  const cfg = await call('settings:get');
  const provider = h('select', { id: 'provider' }, ...Object.entries(cfg.providers).map(([v, p]) => h('option', { value: v }, p.label)));
  provider.value = cfg.provider;
  const key = h('input', { type: 'password', id: 'apikey', placeholder: cfg.hasKey[cfg.provider] ? 'Сохранён. Введите новый для замены' : 'Вставьте ключ' });
  const model = h('input', { id: 'model', placeholder: 'Введите или выберите из списка', value: cfg.models[cfg.provider] || '' });
  model.setAttribute('list', 'models');
  const options = h('datalist', { id: 'models' });
  const msg = h('p', { className: 'muted' });
  const saveModel = () => call('settings:set', { models: { ...cfg.models, [provider.value]: model.value.trim() } }).then(() => { cfg.models[provider.value] = model.value.trim(); });
  provider.addEventListener('change', async () => { await call('settings:set', { provider: provider.value }); openPanel('settings'); });
  model.addEventListener('change', saveModel);
  const engine = h('select', {}, ...[['duckduckgo', 'DuckDuckGo'], ['google', 'Google'], ['bing', 'Bing'], ['searxng', 'Свой SearXNG']].map(([v, l]) => h('option', { value: v }, l)));
  engine.value = cfg.searchEngine;
  const searx = h('input', { placeholder: 'https://search.example.com', value: cfg.searxngUrl, onchange: (e) => call('settings:set', { searxngUrl: e.target.value.trim() }) });
  const searxField = field('Адрес вашего SearXNG', searx);
  searxField.hidden = engine.value !== 'searxng';
  engine.addEventListener('change', () => { searxField.hidden = engine.value !== 'searxng'; call('settings:set', { searchEngine: engine.value }); });
  const days = h('select', {}, ...[[30, '30 дней'], [90, '90 дней'], [365, '1 год'], [0, 'Бессрочно']].map(([v, l]) => h('option', { value: v }, l)));
  days.value = cfg.retentionDays;
  days.addEventListener('change', () => call('settings:set', { retentionDays: Number(days.value) }));
  body.append(h('h3', {}, 'AI-модель'), field('Провайдер', provider), field('API-ключ', key), field('Модель', model), options, h('div', { className: 'row' },
    h('button', { onclick: async () => {
      const mode = await call('settings:key', provider.value, key.value);
      key.value = '';
      msg.textContent = { saved: 'Ключ зашифрован и сохранён.', session: 'Шифрование недоступно: ключ действует до выхода.', removed: 'Ключ удалён.' }[mode];
    } }, 'Сохранить ключ'),
    h('button', { onclick: async () => {
      try {
        const list = await call('ai:models', provider.value);
        options.replaceChildren(...list.map((m) => h('option', { value: m })));
        model.value = '';
        msg.textContent = `Доступно моделей: ${list.length}. Выберите в поле «Модель».`;
      } catch (e) { msg.textContent = errorText(e); }
    } }, 'Показать модели')), msg,
  h('h3', {}, 'Поиск'), field('Поисковая система', engine), searxField, h('h3', {}, 'Память'), field('Сколько хранить страницы', days),
  h('p', { className: 'muted' }, `Izden ${cfg.version}, открытый код по лицензии Apache-2.0`));
}

async function passwordsPanel(body) {
  const msg = h('p', { className: 'muted', role: 'status' });
  const list = h('div', { id: 'vaultlist' });
  const run = async (fn, done) => {
    try { if (await fn() !== false) msg.textContent = done; await load(); } catch (e) { msg.textContent = errorText(e); }
  };
  const load = async () => {
    const d = await call('vault:list');
    const items = [...d.items].sort((a, b) => Number(b.here) - Number(a.here));
    list.replaceChildren(...(items.length ? items.map((c) => h('div', { className: 'card' },
      h('b', {}, c.origin.replace(/^https?:\/\//, '')), h('div', { className: 'muted' }, c.username || 'без логина'),
      h('div', { className: 'row' },
        c.here && h('button', { className: 'primary', onclick: () => run(() => call('vault:fill', c.id), 'Подставлено.') }, 'Подставить'),
        h('button', { onclick: () => run(() => call('vault:copy', c.id), 'Скопировано на 30 секунд.') }, 'Копировать'),
        h('button', { className: 'danger', onclick: () => run(() => call('vault:remove', c.id), 'Удалено.') }, 'Удалить'))))
      : [h('p', { className: 'muted' }, 'Сохранённых паролей нет.')]));
  };
  const url = h('input', { id: 'vault-url', placeholder: 'https://example.com' });
  const user = h('input', { id: 'vault-user', autocomplete: 'off' });
  const pass = h('input', { id: 'vault-pass', type: 'password', autocomplete: 'new-password' });
  const here = await call('vault:list');
  url.value = here.origin || '';
  body.append(h('p', { className: 'muted' }, 'Пароли зашифрованы системой и не попадают в память, экспорт и AI. Подстановка только на том же сайте и после подтверждения.'),
    h('button', { id: 'vault-capture', onclick: () => run(() => call('vault:capture'), 'Сохранено.') }, 'Сохранить с этой страницы'), msg, list,
    h('h3', {}, 'Добавить вручную'), field('Сайт', url), field('Логин', user), field('Пароль', pass),
    h('button', { id: 'vault-add', onclick: () => run(async () => {
      await call('vault:add', { url: url.value.trim(), username: user.value, password: pass.value });
      pass.value = '';
    }, 'Сохранено.') }, 'Сохранить'));
  await load();
}

async function downloadsPanel(body) {
  const list = h('div', { id: 'downloadlist' });
  const size = (n) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} МБ` : `${Math.ceil(n / 1024)} КБ`);
  const states = { progressing: 'загружается', completed: 'готово', cancelled: 'отменено', interrupted: 'прервано' };
  const load = async () => {
    const rows = await call('downloads:list');
    list.replaceChildren(...(rows.length ? rows.map((d) => h('div', { className: 'card' }, h('b', {}, d.name),
      h('div', { className: 'muted' }, `${states[d.state] || d.state}, ${size(d.received)}${d.total ? ' из ' + size(d.total) : ''}`),
      d.saved && h('div', { className: 'row' }, h('button', { onclick: () => call('downloads:show', d.id) }, 'Показать в папке'))))
      : [h('p', { className: 'muted' }, 'За этот запуск загрузок не было.')]));
  };
  downloadsPanel.reload = load;
  body.append(h('p', { className: 'muted' }, 'Izden не открывает скачанные файлы сам. Проверяйте, откуда файл, прежде чем запускать.'), list);
  await load();
}

const PANELS = {
  passwords: ['Пароли', passwordsPanel], downloads: ['Загрузки', downloadsPanel],
  ai: ['AI-ассистент', aiPanel], memory: ['Память', memoryPanel], agents: ['Агенты', agentsPanel],
  shield: ['Shield', shieldPanel], settings: ['Настройки', settingsPanel],
};

async function go(input) {
  const cmd = await call('address', input.value);
  input.blur();
  if (cmd.type === 'memory') openPanel('memory', cmd.query);
  if (cmd.type === 'ask') openPanel('ai', { question: cmd.question, scope: cmd.scope });
  if (cmd.type === 'agents') openPanel('agents');
  if (cmd.type === 'monitor') openPanel('agents', cmd.url);
}
$('addressform').addEventListener('submit', (e) => { e.preventDefault(); go($('address')); });
$('homeform').addEventListener('submit', (e) => { e.preventDefault(); go($('homesearch')); });
$('address').addEventListener('focus', () => $('address').select());
$('newtab').addEventListener('click', () => call('tab:new', false));
$('newprivate').addEventListener('click', () => call('tab:new', true));
$('newtabkey').textContent = isMac ? '⌘T' : '';
if (!isMac) $('newtab').title = 'Ctrl+T';
for (const a of ['back', 'forward']) $(a).addEventListener('click', () => call('nav', a));
$('reload').addEventListener('click', () => call('nav', state.tabs.find((t) => t.id === state.activeId)?.loading ? 'stop' : 'reload'));
$('errorretry').addEventListener('click', () => call('nav', 'reload'));
$('memcard').addEventListener('click', () => openPanel('memory'));
$('agentcard').addEventListener('click', () => openPanel('agents'));
$('panel').addEventListener('keydown', (e) => { if (e.key === 'Escape') openPanel(null); });
$('star').addEventListener('click', () => call('bookmark'));
$('aibtn').addEventListener('click', () => openPanel(panel === 'ai' ? null : 'ai'));
$('panelclose').addEventListener('click', () => openPanel(null));
document.querySelectorAll('nav button').forEach((b) => b.addEventListener('click', () => openPanel(panel === b.dataset.panel ? null : b.dataset.panel)));

const closeFind = () => { $('findbox').hidden = true; $('find').value = ''; $('findcount').textContent = ''; call('find', ''); };
$('findclose').addEventListener('click', closeFind);
$('find').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') call('find', $('find').value, !e.shiftKey);
  if (e.key === 'Escape') closeFind();
});

window.izden.on('state', render);
// на новой вкладке фокус получает большое поле, на открытой странице — адресная строка
const focusSearch = () => { const el = $('home').hidden ? $('address') : $('homesearch'); el.focus(); el.select(); };
window.izden.on('focus-address', focusSearch);
window.izden.on('open-panel', (name) => openPanel(name));
window.izden.on('memory-query', (query) => openPanel('memory', query));
window.izden.on('open-find', () => { $('findbox').hidden = false; $('find').focus(); });
window.izden.on('downloads-changed', () => { if (panel === 'downloads') downloadsPanel.reload?.(); });
window.izden.on('found', (r) => { $('findcount').textContent = `${r.n}/${r.total}`; });
window.izden.on('agents-changed', () => {
  if (panel === 'agents') agentsPanel.reload?.();
  refreshHome();
});
call('state').then((s) => { render(s); if (!$('home').hidden && document.activeElement === document.body) focusSearch(); });
