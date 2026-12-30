'use strict';
const $ = (id) => document.getElementById(id);
const call = (...a) => window.paxwave.call(...a);
const isMac = navigator.platform.startsWith('Mac');
document.documentElement.classList.toggle('mac', isMac);
let state = { tabs: [] }, panel = null;
let dict = {}, lang = 'en', languageList = [];
const t = (key, params = {}) => (dict[key] ?? key).replace(/\{(\w+)\}/g, (m, n) => (n in params ? String(params[n]) : m));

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
const fmt = (ts) => new Date(ts).toLocaleString(lang, { dateStyle: 'short', timeStyle: 'short' });
const errorText = (e) => String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
const hostOf = (url) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; } };
function when(ts) {
  const d = new Date(ts), today = new Date(), yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return d.toLocaleTimeString(lang, { timeStyle: 'short' });
  if (d.toDateString() === yesterday.toDateString()) return t('yesterday');
  return d.toLocaleDateString(lang, { day: 'numeric', month: 'short' });
}
const every = (min) => (min % 1440 === 0 ? (min === 1440 ? t('every.day') : t('every.days', { n: min / 1440 }))
  : min % 60 === 0 ? (min === 60 ? t('every.hour') : t('every.hours', { n: min / 60 })) : t('every.minutes', { n: min }));

// ---------- команды на новой вкладке: нажатие подставляет команду в поле поиска ----------
const commandList = () => [
  ['@memory', t('cmd.arg.memory'), t('cmd.memory')],
  ['@research', t('cmd.arg.question'), t('cmd.research')],
  ['@monitor', ' site.com', t('cmd.monitor')],
  ['@private', '', t('cmd.private')],
];
const drawCommands = () => $('commands').replaceChildren(h('tbody', {}, ...commandList().map(([c, arg, d]) => h('tr', {},
  h('td', {}, h('button', { onclick: () => { $('homesearch').value = c + ' '; $('homesearch').focus(); } }, c + arg)), h('td', {}, d)))));

// «волна» из пикселей: общий знак ожидания
const wave = (big) => h('span', { className: big ? 'wave big' : 'wave', 'aria-hidden': 'true' }, ...Array.from({ length: big ? 7 : 3 }, () => h('i')));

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
  }, fav, title, h('button', { className: 'iconbtn close', title: t('tabs.close'), 'aria-label': t('tabs.close'), tabIndex: -1,
    onclick: (e) => { e.stopPropagation(); call('tab:close', id); } }, icon('close')));
  return { el, fav, title, key: '' };
}
const asleepHint = () => t('tabs.asleep');
function drawFavicon(node, t) {
  const safe = /^data:image\//.test(t.favicon || '') ? t.favicon : '';
  const host = hostOf(t.url);
  const key = [t.loading, t.private, Boolean(t.error), safe, host, t.asleep].join('|');
  if (node.key === key) return;
  node.key = key;
  const letter = !t.loading && !t.error && !t.private && !safe && host;
  node.fav.className = `favicon ${letter ? 'letter' : 'plain'}`;
  node.fav.classList.toggle('asleep', Boolean(t.asleep));
  node.el.title = t.asleep ? asleepHint() : '';
  node.fav.replaceChildren(t.loading ? wave() : t.error ? icon('warn') : t.private ? icon('private')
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
    const title = t.title || t.url || t('tabs.new');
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

const ERRORS = { '-105': 'err.dns', '-106': 'err.offline', '-102': 'err.refused', '-118': 'err.timeout', '-7': 'err.timeout' };
function errorHint(error) {
  const code = Number(/\((-\d+)\)$/.exec(error)?.[1]);
  if (code <= -200 && code > -300) return t('err.cert');
  return t(ERRORS[code] || 'err.generic');
}

function render(s) {
  $('aibtn').hidden = s.aiEnabled === false;
  state = s;
  // тему решает main: на части систем media-запрос не следует за выбором в настройках
  document.documentElement.dataset.theme = s.dark ? 'dark' : 'light';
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
  const reloadLabel = tab.loading ? t('stop') : t('reload');
  setIcon($('reload'), tab.loading ? 'close' : 'reload');
  $('reload').title = reloadLabel;
  $('reload').setAttribute('aria-label', reloadLabel);
  const starred = s.bookmarks.some((b) => b.url === tab.url);
  const starLabel = starred ? t('bookmark.remove') : t('bookmark.add');
  $('star').setAttribute('aria-pressed', String(starred));
  $('star').setAttribute('aria-label', starLabel);
  $('star').title = starLabel;
  $('star').hidden = !tab.url;
  const insecure = /^http:/.test(tab.url || '');
  const [siteIcon, siteClass, siteTitle] = tab.private ? ['private', 'private', insecure ? t('site.private.insecure') : t('tabs.private')]
    : !tab.url ? ['search', '', ''] : insecure || tab.error ? ['warn', 'warn', tab.error ? t('err.title') : t('site.insecure')] : ['lock', '', t('site.https')];
  setIcon($('siteicon'), siteIcon);
  $('siteicon').className = siteClass;
  $('siteicon').title = siteTitle;
  document.body.classList.toggle('private-tab', Boolean(tab.private));
  $('memcount').textContent = s.memory.enabled ? s.memory.pages : t('memory.off.short');
  $('memline').textContent = !s.memory.enabled ? t('memory.off')
    : s.memory.pages ? t('memory.line', { pages: s.memory.pages, sites: s.memory.domains })
      : t('memory.empty');
  $('progress').hidden = !tab.loading;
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
  const [rows, { agents }, data] = await Promise.all([call('memory:search', '', 0), call('agents:list'), call('insights')]);
  if (my !== homeSeq) return;
  drawStart(data, Boolean(tab.private));
  $('attention').hidden = Boolean(tab.private) || !data.attention.length;
  $('attention').replaceChildren(h('h2', {}, t('attention.title')), ...data.attention.map((title) => h('button', { className: 'todo', onclick: () => openPanel('decisions') },
    h('span', { className: 'num' }, '!'), h('span', {}, title))));
  drawInsights(data, Boolean(tab.private));
  $('trail').replaceChildren(...rows.slice(0, 5).map((r) => h('button', { className: 'step', title: r.url, onclick: () => call('address', r.url) },
    h('span', { className: 'title' }, r.title), h('span', { className: 'site' }, r.domain), h('time', {}, when(r.last_seen)))));
  const last = Math.max(0, ...agents.map((a) => a.last_run || 0));
  const urls = agents.reduce((n, a) => n + a.urls.length, 0);
  $('agentline').textContent = agents.length
    ? `${t('agents.line', { agents: agents.length, pages: urls })} ${last ? t('agents.lastcheck', { time: fmt(last) }) : t('agents.nochecks')}`
    : t('agents.none');
}

// ---------- инфографика и первые шаги ----------
// объёмный наклон карточки вслед за курсором
function tilt(el) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return el;
  el.addEventListener('pointermove', (e) => {
    const r = el.getBoundingClientRect(), x = (e.clientX - r.left) / r.width - .5, y = (e.clientY - r.top) / r.height - .5;
    el.style.transform = `perspective(500px) rotateX(${(-y * 10).toFixed(1)}deg) rotateY(${(x * 12).toFixed(1)}deg) translateZ(6px)`;
  });
  el.addEventListener('pointerleave', () => { el.style.transform = ''; });
  return el;
}
const stat = (n, label, open) => tilt(h('button', { className: 'stat', onclick: open }, h('b', {}, new Intl.NumberFormat(lang).format(n)), h('span', {}, label)));
function sized(className, prop, share) {
  const el = h('i', { className });
  el.style[prop] = `${Math.round(share * 100)}%`; // через CSSOM: политика CSP запрещает атрибут style
  return el;
}
function drawStart(data, hidden) {
  const enable = async () => { await call('settings:set', { memoryEnabled: true }); await call('tab:new', false); };
  const steps = [[data.memoryEnabled ? 'start.page' : 'start.memory', data.memoryEnabled && data.pages > 0, data.memoryEnabled ? () => $('homesearch').focus() : enable], ['start.ai', data.hasAi, () => openPanel('settings')],
    ['start.agent', data.hasAgent, () => openPanel('agents')]];
  const done = steps.filter((s) => s[1]).length;
  $('start').hidden = hidden || done === steps.length;
  const bar = h('div', { className: 'meter' }, sized('fill', 'width', done / steps.length));
  $('start').replaceChildren(h('h2', {}, t('start.title')), bar, ...steps.map(([key, ok, run], i) => h('button', { className: ok ? 'todo done' : 'todo', onclick: run },
    h('span', { className: 'num' }, ok ? '✓' : String(i + 1)), h('span', {}, t(key)))));
}
function drawInsights(data, hidden) {
  $('insights').hidden = hidden || !data.pages;
  if ($('insights').hidden) return;
  const max = Math.max(1, ...data.days.map((d) => d.pages));
  const day = (ts) => new Date(ts).toLocaleDateString(lang, { weekday: 'short' });
  const topMax = Math.max(1, ...data.top.map((d) => d.visits));
  $('insights').replaceChildren(h('h2', {}, t('ins.title')),
    h('div', { className: 'stats' }, stat(data.pages, t('ins.pages'), () => openPanel('memory')), stat(data.domains, t('ins.sites'), () => openPanel('memory')),
      stat(data.blocked, t('ins.blocked'), () => openPanel('shield')), stat(data.changes, t('ins.changes'), () => openPanel('agents'))),
    h('div', { className: 'charts' },
      h('figure', {}, h('figcaption', {}, t('ins.chart')), h('div', { className: 'bars' }, ...data.days.map((d) => h('div', { className: 'bar', title: t('ins.day', { day: day(d.day), n: d.pages }) },
        h('span', { className: 'value' }, d.pages ? String(d.pages) : ''), h('div', { className: 'track' }, sized('fill', 'height', d.pages / max)), h('small', {}, day(d.day)))))),
      h('figure', {}, h('figcaption', {}, t('ins.top')), ...data.top.map((d) => h('button', { className: 'rank', onclick: () => openPanel('memory', d.domain) },
        h('span', { className: 'title' }, d.domain), h('span', { className: 'value' }, String(d.visits)), h('div', { className: 'meter' }, sized('fill', 'width', d.visits / topMax)))))));
}

// ---------- всплывающее подтверждение действия ----------
let toastTimer;
function toast(text) {
  $('toast').textContent = text;
  $('toast').classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.remove('show'), 2200);
}

// ---------- быстрые действия (⌘K): вкладки, панели, память и поиск из одного места ----------
let palItems = [], palIndex = 0, palSeq = 0;
const actions = () => [
  [t('tabs.new'), () => call('tab:new', false)], [t('tabs.private'), () => call('tab:new', true)],
  ...Object.entries(PANELS).map(([name, [title]]) => [t(title), () => openPanel(name)]),
  [t('pal.split'), () => call('split')],
  [t('pal.theme'), () => call('settings:set', { theme: document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark' })],
];
async function openPalette() {
  if (!$('palette').hidden) return closePalette();
  await call('overlay', true);
  $('palette').hidden = false;
  $('palinput').value = '';
  $('palinput').focus();
  await fillPalette();
}
async function closePalette() {
  if ($('palette').hidden) return;
  $('palette').hidden = true;
  await call('overlay', false);
}
async function fillPalette() {
  const q = $('palinput').value.trim(), low = q.toLowerCase(), my = ++palSeq;
  const hit = (s) => String(s || '').toLowerCase().includes(low);
  const found = q.length > 1 ? (await call('memory:search', q, 0)).slice(0, 5) : [];
  if (my !== palSeq) return;
  palItems = [
    ...state.tabs.filter((x) => x.url && (hit(x.title) || hit(x.url))).slice(0, 5).map((x) => [x.title || x.url, t('pal.tab'), () => call('tab:select', x.id)]),
    ...actions().filter(([label]) => hit(label)).map(([label, run]) => [label, t('pal.action'), run]),
    ...found.map((r) => [r.title, t('pal.memory'), () => call('tab:open', r.url)]),
    ...(q ? [[t('pal.web', { q }), '', () => call('address', '@search ' + q)], [t('pal.ask', { q }), '', () => openPanel('ai', { question: q, scope: 'memory' })]] : []),
  ];
  palIndex = 0;
  $('pallist').replaceChildren(...palItems.map(([label, kind], i) => h('button', { className: 'option', role: 'option', tabIndex: -1, onclick: () => runPalette(i), onmousemove: () => markPalette(i) },
    h('span', { className: 'title' }, label), h('small', {}, kind))));
  markPalette(0);
}
function markPalette(i) {
  if (!palItems.length) return;
  palIndex = (i + palItems.length) % palItems.length;
  [...$('pallist').children].forEach((el, n) => el.setAttribute('aria-selected', String(n === palIndex)));
  $('pallist').children[palIndex].scrollIntoView({ block: 'nearest' });
}
async function runPalette(i) {
  const item = palItems[i];
  if (!item) return;
  await closePalette();
  await item[2]();
}
$('palinput').addEventListener('input', fillPalette);
$('palinput').addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); markPalette(palIndex + (e.key === 'ArrowDown' ? 1 : -1)); }
  if (e.key === 'Enter') { e.preventDefault(); runPalette(palIndex); }
  if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); closePalette(); }
});
$('palette').addEventListener('mousedown', (e) => { if (e.target === $('palette')) closePalette(); });
$('palbtn').addEventListener('click', openPalette);
$('palkey').textContent = isMac ? '⌘K' : 'Ctrl+K';

function refreshHome() {
  const tab = state.tabs.find((t) => t.id === state.activeId);
  if (tab && !tab.url) renderHome(state, tab, true);
}

async function openPanel(name, arg) {
  panel = name;
  $('panel').hidden = !name;
  document.body.classList.toggle('panel', Boolean(name));
  document.querySelectorAll('nav button[data-panel]').forEach((b) => {
    b.classList.toggle('active', b.dataset.panel === name);
    b.setAttribute('aria-pressed', String(b.dataset.panel === name));
  });
  $('aibtn').setAttribute('aria-pressed', String(name === 'ai'));
  await call('panel', Boolean(name));
  if (!name || panel !== name) return;
  const [title, view] = PANELS[name];
  $('paneltitle').textContent = t(title);
  // у каждого открытия свой контейнер: запоздавший ответ прошлой панели не попадёт в новую
  const body = h('div');
  $('panelbody').replaceChildren(body);
  $('panelbody').scrollTop = 0;
  await view(body, arg);
}

async function aiPanel(body, preset = {}) {
  const cfg = await call('settings:get');
  const q = h('textarea', { rows: 4, id: 'question', placeholder: t('ai.q.placeholder'), value: preset.question || '' });
  const scope = h('select', { id: 'scope' }, h('option', { value: 'page' }, t('ai.scope.page')),
    h('option', { value: 'tabs' }, t('ai.scope.tabs')), h('option', { value: 'memory' }, t('ai.scope.memory')), h('option', { value: 'none' }, t('ai.scope.none')));
  scope.value = preset.scope || 'page';
  const out = h('div', { id: 'answer' });
  const compact = h('input', { type: 'checkbox', id: 'compact' });
  const btn = h('button', { className: 'primary', title: isMac ? '⌘↩' : 'Ctrl+Enter' }, t('ai.ask'));
  const go = async () => {
    btn.disabled = true;
    out.replaceChildren(h('div', { className: 'loader', role: 'status' }, wave(true), h('p', { className: 'muted' }, t('ai.thinking'))));
    try {
      const r = await call('ai:ask', { question: q.value, scope: scope.value, compact: compact.checked });
      const masked = Object.entries(r.masked).map(([k, v]) => `${k}: ${v}`).join(', ');
      out.replaceChildren(h('div', { className: 'card' }, h('pre', {}, r.answer)),
        ...(r.routed ? [h('p', { className: 'muted' }, t('ai.routed'))] : []),
        ...(r.kept ? [h('p', { className: 'muted' }, t('ai.compacted', r.kept))] : []),
        ...(masked ? [h('p', { className: 'muted' }, t('ai.masked', { list: masked }))] : []),
        ...r.sources.map((u, i) => h('div', { className: 'card' }, link(u, `[${i + 1}] ${u}`))));
    } catch (e) { out.replaceChildren(h('div', { className: 'card' }, errorText(e))); }
    btn.disabled = false;
  };
  btn.addEventListener('click', go);
  const list = await call('skills');
  const skill = h('select', { id: 'skill' }, h('option', { value: '' }, t('ai.ownq')), ...list.map((s) => h('option', { value: s.id }, s.title)));
  skill.addEventListener('change', () => {
    const s = list.find((x) => x.id === skill.value);
    if (s) { q.value = s.prompt; scope.value = s.scope; }
  });
  // «стекло данных»: показываем ровно то, что получит модель
  const peek = h('button', { id: 'peek', onclick: async () => {
    try {
      const p = await call('ai:preview', { question: q.value, scope: scope.value, compact: compact.checked });
      const hidden = Object.entries(p.masked).map(([k, v]) => `${k}: ${v}`).join(', ');
      out.replaceChildren(...(p.routed ? [h('p', { className: 'muted' }, t('ai.routed'))] : []),
        ...(p.kept ? [h('p', { className: 'muted' }, t('ai.compacted', p.kept))] : []),
        h('p', { className: 'muted' }, p.local ? t('ai.local.note')
        : t('ai.cloud.note', { provider: cfg.providers[p.provider].label, hidden: hidden || t('nothing') })),
      h('div', { className: 'card' }, h('pre', {}, `${p.system}\n\n${p.prompt}`)));
    } catch (e) { out.replaceChildren(h('div', { className: 'card' }, errorText(e))); }
  } }, t('ai.peek'));
  const keep = h('button', { id: 'saveskill', onclick: async () => {
    if (!q.value.trim()) return q.focus();
    const id = await call('skills:save', { prompt: q.value, scope: scope.value });
    const all = await call('skills');
    list.push(...all.filter((s) => s.id === id));
    skill.append(h('option', { value: id }, all.find((s) => s.id === id).title));
    skill.value = id;
    toast(t('skill.saved'));
  } }, t('skill.save'));
  q.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !btn.disabled) { e.preventDefault(); go(); } });
  const isPrivate = state.tabs.find((t) => t.id === state.activeId)?.private;
  const model = cfg.models[cfg.provider];
  body.append(h('p', { className: 'muted' }, isPrivate ? t('ai.private')
    : model ? t('ai.model', { name: `${cfg.providers[cfg.provider].label} ${model}` }) : t('ai.nomodel') + ' ',
  !isPrivate && !model && h('button', { className: 'linkbtn', onclick: () => openPanel('settings') }, t('open.settings'))),
  field(t('ai.skill'), skill), field(t('ai.where'), scope), field(t('ai.question'), q), h('label', { className: 'check' }, compact, t('ai.compact')), h('div', { className: 'row' }, btn, peek, keep), out);
  if (!preset.question) q.focus();
  if (preset.question) go();
}

async function memoryPanel(body, query = '') {
  const input = h('input', { id: 'memquery', placeholder: t('memory.q.placeholder'), value: query });
  const since = h('select', {}, ...[[0, t('period.all')], [1, t('period.day')], [7, t('period.week')], [90, t('period.quarter')]].map(([v, l]) => h('option', { value: v }, l)));
  const list = h('div', { id: 'memlist' });
  let seq = 0;
  const load = async () => {
    const my = ++seq;
    const rows = await call('memory:search', input.value, Number(since.value));
    if (my !== seq) return;
    list.replaceChildren(...(rows.length ? rows.map((r) => h('div', { className: 'card' },
      link(r.url, r.title),
      h('div', { className: 'muted' }, `${t('memory.meta', { domain: r.domain, visits: r.visits, date: fmt(r.first_seen) })}${r.changes ? t('memory.changed', { n: r.changes }) : ''}`),
      h('div', { className: 'snippet' }, r.snippet),
      h('div', { className: 'row' }, r.changes > 0 && h('button', { onclick: async (e) => {
        const card = e.target.closest('.card'), diff = await call('memory:change', r.id);
        if (!diff || card.querySelector('.diff')) return;
        card.append(...diff.removed.map((l) => h('div', { className: 'diff removed' }, '− ' + l)), ...diff.added.map((l) => h('div', { className: 'diff added' }, '+ ' + l)));
      } }, t('mem.diff')), h('button', { onclick: async () => { await call('memory:forget', r.id); toast(t('toast.forgot')); load(); } }, t('forget')),
        h('button', { title: t('proof.title'), onclick: () => call('memory:proof', r.id) }, t('proof'))))) : [h('p', { className: 'muted' }, input.value.trim() ? t('memory.nothing') : t('memory.will'))]));
  };
  input.addEventListener('input', load);
  since.addEventListener('change', load);
  body.append(field(t('memory.searchlabel'), input), field(t('period'), since), h('div', { className: 'row' },
    h('button', { onclick: () => openPanel('ai', { question: input.value, scope: 'memory' }) }, t('memory.ask')),
    h('button', { onclick: () => call('memory:export') }, t('export')),
    h('button', { className: 'danger', onclick: async () => { if (await call('memory:forgetAll')) load(); } }, t('delete.all'))), list);
  input.focus();
  await load();
}

async function agentsPanel(body, url = '') {
  const name = h('input', { placeholder: t('agent.name.placeholder') });
  const urls = h('textarea', { rows: 4, id: 'agenturls', placeholder: 'https://example.com/prices', value: url || '' });
  const interval = h('select', {}, ...[[1440, t('interval.day')], [360, t('interval.6h')], [60, t('interval.1h')], [15, t('interval.15m')]].map(([v, l]) => h('option', { value: v }, l)));
  const msg = h('p', { className: 'muted' });
  const list = h('div', { id: 'agentlist' });
  const rep = h('pre', {});
  const load = async () => {
    const d = await call('agents:list');
    list.replaceChildren(...d.agents.map((a) => h('div', { className: 'card' },
      h('b', {}, a.name),
      h('div', { className: 'muted' }, t('agent.meta', { pages: a.urls.length, every: every(a.interval_min), status: a.running ? t('agent.running') : a.last_run ? t('agent.checked', { time: fmt(a.last_run) }) : t('agent.never') })),
      h('div', { className: 'row' }, h('button', { onclick: () => call('agents:run', a.id) }, t('agent.run')),
        h('button', { className: 'danger', onclick: async () => { await call('agents:delete', a.id); load(); } }, t('delete'))))));
    rep.textContent = d.report;
    refreshHome();
  };
  agentsPanel.reload = load;
  const create = h('button', { className: 'primary', onclick: async () => {
    try {
      await call('agents:create', { name: name.value, urls: urls.value.split(/\s+/).filter(Boolean).map((u) => /^https?:/i.test(u) ? u : 'https://' + u), intervalMin: Number(interval.value) });
      name.value = ''; urls.value = ''; msg.textContent = t('agent.created'); load();
    } catch (e) { msg.textContent = errorText(e); }
  } }, t('agent.create'));
  body.append(h('p', { className: 'muted' }, t('agent.about')),
    field(t('agent.name'), name), field(t('agent.urls'), urls), field(t('agent.interval'), interval), create, msg, list, h('h3', {}, t('agent.report')), h('div', { className: 'card' }, rep));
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
  body.append(toggle('memoryEnabled', t('shield.memory'), t('shield.memory.note')),
    toggle('blockTrackers', t('shield.trackers'), t('shield.blocked', { n: state.blocked || 0 })),
    toggle('httpsOnly', t('shield.https'), t('shield.https.note')),
    toggle('aiEnabled', t('shield.ai'), t('shield.ai.note')),
    ...(Object.keys(cfg.permissions || {}).length ? [h('h3', {}, t('shield.permissions'))] : []),
    ...Object.entries(cfg.permissions || {}).map(([origin, p]) => h('div', { className: 'card' }, h('b', {}, origin),
      h('div', { className: 'muted' }, Object.entries(p).map(([k, v]) => `${k}: ${t(v ? 'allowed' : 'denied')}`).join(', ')),
      h('div', { className: 'row' }, h('button', { onclick: async () => { await call('permissions:reset', origin); openPanel('shield'); } }, t('reset'))))),
    h('h3', {}, t('shield.protected')),
    h('p', { className: 'muted' }, t('shield.protected.note')),
    field(t('shield.domains'), excluded),
    h('button', { onclick: async () => {
      await call('settings:set', { excluded: excluded.value.split(/\s+/).filter(Boolean) });
      msg.textContent = t('list.saved');
    } }, t('list.save')), msg,
    h('h3', {}, t('log.title')),
    h('p', { className: 'muted' }, t('log.note')),
    h('div', { className: 'row' }, h('button', { id: 'verify', onclick: async () => {
      const r = await call('audit:verify');
      verdict.textContent = r.ok ? t('log.ok', { count: r.count, head: r.head.slice(0, 16) }) : t('log.broken', { n: r.brokenAt });
    } }, t('log.verify'))), verdict,
    ...(log.length ? log.map((r) => h('div', { className: 'logrow' }, h('b', {}, `${r.actor} ${r.action}`), ` ${r.detail}`, h('div', {}, fmt(r.ts)))) : [h('p', { className: 'muted' }, t('log.empty'))]));
}

async function settingsPanel(body) {
  const cfg = await call('settings:get');
  const provider = h('select', { id: 'provider' }, ...Object.entries(cfg.providers).map(([v, p]) => h('option', { value: v }, p.label)));
  provider.value = cfg.provider;
  const key = h('input', { type: 'password', id: 'apikey', placeholder: cfg.hasKey[cfg.provider] ? t('key.saved.placeholder') : t('key.placeholder') });
  const model = h('input', { id: 'model', placeholder: t('model.placeholder'), value: cfg.models[cfg.provider] || '' });
  model.setAttribute('list', 'models');
  const options = h('datalist', { id: 'models' });
  const msg = h('p', { className: 'muted' });
  const saveModel = () => call('settings:set', { models: { ...cfg.models, [provider.value]: model.value.trim() } }).then(() => { cfg.models[provider.value] = model.value.trim(); });
  provider.addEventListener('change', async () => { await call('settings:set', { provider: provider.value }); openPanel('settings'); });
  model.addEventListener('change', saveModel);
  const engine = h('select', {}, ...[['duckduckgo', 'DuckDuckGo'], ['google', 'Google'], ['bing', 'Bing'], ['searxng', t('engine.searx')]].map(([v, l]) => h('option', { value: v }, l)));
  engine.value = cfg.searchEngine;
  const searx = h('input', { placeholder: 'https://search.example.com', value: cfg.searxngUrl, onchange: (e) => call('settings:set', { searxngUrl: e.target.value.trim() }) });
  const searxField = field(t('searx.url'), searx);
  searxField.hidden = engine.value !== 'searxng';
  engine.addEventListener('change', () => { searxField.hidden = engine.value !== 'searxng'; call('settings:set', { searchEngine: engine.value }); });
  const days = h('select', {}, ...[[30, t('days.30')], [90, t('days.90')], [365, t('days.365')], [0, t('days.0')]].map(([v, l]) => h('option', { value: v }, l)));
  days.value = cfg.retentionDays;
  const firewall = h('textarea', { rows: 3, id: 'blockedterms', value: (cfg.blockedTerms || []).join('\n'),
    onchange: (e) => call('settings:set', { blockedTerms: e.target.value.split('\n').map((x) => x.trim()).filter(Boolean) }) });
  const router = h('input', { type: 'checkbox', id: 'router', checked: cfg.sensitiveLocal, onchange: (e) => call('settings:set', { sensitiveLocal: e.target.checked }) });
  days.addEventListener('change', () => call('settings:set', { retentionDays: Number(days.value) }));
  const language = h('select', { id: 'language', onchange: (e) => call('settings:set', { language: e.target.value }) },
    h('option', { value: 'auto' }, t('settings.language.auto')), ...languageList.map(([v, l]) => h('option', { value: v }, l)));
  language.value = cfg.language;
  const theme = h('select', { id: 'theme', onchange: (e) => call('settings:set', { theme: e.target.value }) },
    ...['system', 'light', 'dark'].map((v) => h('option', { value: v }, t('theme.' + v))));
  theme.value = cfg.theme;
  if (cfg.managed.length) body.append(h('p', { className: 'card' }, t('policy.managed')));
  body.append(h('h3', {}, t('settings.look')), field(t('settings.language'), language), field(t('settings.theme'), theme), h('h3', {}, t('settings.model')), field(t('settings.provider'), provider), field(t('settings.key'), key), field(t('settings.modelfield'), model), options, h('label', { className: 'check' }, router, t('router.label')), field(t('fw.label'), firewall), h('div', { className: 'row' },
    h('button', { onclick: async () => {
      const mode = await call('settings:key', provider.value, key.value);
      key.value = '';
      msg.textContent = { saved: t('key.saved'), session: t('key.session'), removed: t('key.removed') }[mode];
    } }, t('key.save')),
    h('button', { onclick: async () => {
      try {
        const list = await call('ai:models', provider.value);
        options.replaceChildren(...list.map((m) => h('option', { value: m })));
        model.value = '';
        msg.textContent = t('models.count', { n: list.length });
      } catch (e) { msg.textContent = errorText(e); }
    } }, t('models.show'))), msg,
  h('h3', {}, t('settings.search')), field(t('settings.engine'), engine), searxField, h('h3', {}, t('nav.memory')), field(t('settings.retention'), days),
  h('p', { className: 'muted' }, t('settings.about', { version: cfg.version })));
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
      h('b', {}, c.origin.replace(/^https?:\/\//, '')), h('div', { className: 'muted' }, c.username || t('nologin')),
      h('div', { className: 'row' },
        c.here && h('button', { className: 'primary', onclick: () => run(() => call('vault:fill', c.id), t('pw.filled')) }, t('pw.fill')),
        h('button', { onclick: () => run(() => call('vault:copy', c.id), t('pw.copied')) }, t('copy')),
        h('button', { className: 'danger', onclick: () => run(() => call('vault:remove', c.id), t('pw.removed')) }, t('delete')))))
      : [h('p', { className: 'muted' }, t('pw.none'))]));
  };
  const url = h('input', { id: 'vault-url', placeholder: 'https://example.com' });
  const user = h('input', { id: 'vault-user', autocomplete: 'off' });
  const pass = h('input', { id: 'vault-pass', type: 'password', autocomplete: 'new-password' });
  const here = await call('vault:list');
  url.value = here.origin || '';
  body.append(h('p', { className: 'muted' }, t('pw.about')),
    h('button', { id: 'vault-capture', onclick: () => run(() => call('vault:capture'), t('pw.saved')) }, t('pw.capture')), msg, list,
    h('h3', {}, t('pw.manual')), field(t('pw.site'), url), field(t('pw.login'), user), field(t('pw.password'), pass),
    h('button', { id: 'vault-add', onclick: () => run(async () => {
      await call('vault:add', { url: url.value.trim(), username: user.value, password: pass.value });
      pass.value = '';
    }, t('pw.saved')) }, t('save')));
  await load();
}

async function downloadsPanel(body) {
  const list = h('div', { id: 'downloadlist' });
  const size = (n) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} ${t('unit.mb')}` : `${Math.ceil(n / 1024)} ${t('unit.kb')}`);
  
  const load = async () => {
    const rows = await call('downloads:list');
    list.replaceChildren(...(rows.length ? rows.map((d) => h('div', { className: 'card' }, h('b', {}, d.name),
      h('div', { className: 'muted' }, `${t('dl.' + d.state)}, ${size(d.received)}${d.total ? ` ${t('dl.of')} ${size(d.total)}` : ''}`),
      d.saved && h('div', { className: 'row' }, h('button', { onclick: () => call('downloads:show', d.id) }, t('dl.show')))))
      : [h('p', { className: 'muted' }, t('dl.none'))]));
  };
  downloadsPanel.reload = load;
  body.append(h('p', { className: 'muted' }, t('dl.about')), list);
  await load();
}

async function decisionsPanel(body, url = '') {
  const title = h('input', { id: 'dectitle' });
  const conclusion = h('textarea', { rows: 3, id: 'decconclusion' });
  const assumptions = h('textarea', { rows: 2, id: 'decassumptions' });
  const current = state.tabs.find((x) => x.id === state.activeId)?.url || '';
  const urls = h('textarea', { rows: 3, id: 'decurls', value: url || current });
  const msg = h('p', { className: 'muted' });
  const list = h('div', { id: 'declist' });
  const load = async () => {
    const rows = await call('decisions:list');
    list.replaceChildren(...(rows.length ? rows.map((d) => h('div', { className: 'card decision' },
      h('span', { className: `chip ${d.status}` }, t('dec.' + d.status)), h('strong', {}, d.title), h('div', {}, d.conclusion),
      ...d.sources.map((s) => h('div', {}, link(s.url, s.url),
        ...s.removed.map((l) => h('div', { className: 'diff removed' }, '− ' + l)), ...s.added.map((l) => h('div', { className: 'diff added' }, '+ ' + l)))),
      h('div', { className: 'row' },
        h('button', { className: 'check', onclick: async () => { list.prepend(wave(true)); await call('decisions:check', d.id); load(); } }, t('dec.check')),
        d.status !== 'ok' && h('button', { onclick: async () => { await call('decisions:reviewed', d.id); load(); } }, t('dec.reviewed')),
        h('button', { onclick: () => call('decisions:export', d.id) }, t('dec.capsule')),
        h('button', { className: 'danger', onclick: async () => { await call('decisions:delete', d.id); load(); } }, t('dec.delete')))))
      : [h('p', { className: 'muted' }, t('dec.empty'))]));
  };
  const save = h('button', { className: 'primary', id: 'decsave', onclick: async () => {
    save.disabled = true;
    msg.replaceChildren(wave(true));
    try {
      await call('decisions:create', { title: title.value, conclusion: conclusion.value, assumptions: assumptions.value, urls: urls.value.split('\n') });
      title.value = conclusion.value = assumptions.value = '';
      msg.textContent = '';
      await load();
    } catch (e) { msg.textContent = errorText(e); }
    save.disabled = false;
  } }, t('dec.save'));
  body.append(h('p', { className: 'muted' }, t('dec.intro')), field(t('dec.title'), title), field(t('dec.conclusion'), conclusion),
    field(t('dec.assumptions'), assumptions), field(t('dec.urls'), urls), h('div', { className: 'row' }, save), msg, list);
  await load();
}

const PANELS = {
  decisions: ['nav.decisions', decisionsPanel],
  passwords: ['nav.passwords', passwordsPanel], downloads: ['nav.downloads', downloadsPanel],
  ai: ['nav.ai', aiPanel], memory: ['nav.memory', memoryPanel], agents: ['nav.agents', agentsPanel],
  shield: ['nav.shield', shieldPanel], settings: ['nav.settings', settingsPanel],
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
$('star').addEventListener('click', async () => {
  const added = $('star').getAttribute('aria-pressed') !== 'true';
  await call('bookmark');
  toast(t(added ? 'toast.bookmarked' : 'toast.unbookmarked'));
});
$('aibtn').addEventListener('click', () => openPanel(panel === 'ai' ? null : 'ai'));
$('panelclose').addEventListener('click', () => openPanel(null));
document.querySelectorAll('nav button[data-panel]').forEach((b) => b.addEventListener('click', () => openPanel(panel === b.dataset.panel ? null : b.dataset.panel)));

const closeFind = () => { $('findbox').hidden = true; $('find').value = ''; $('findcount').textContent = ''; call('find', ''); };
$('findclose').addEventListener('click', closeFind);
$('find').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') call('find', $('find').value, !e.shiftKey);
  if (e.key === 'Escape') closeFind();
});

window.paxwave.on('state', (s) => { if (languageList.length) render(s); });
// на новой вкладке фокус получает большое поле, на открытой странице — адресная строка
const focusSearch = () => { const el = $('home').hidden ? $('address') : $('homesearch'); el.focus(); el.select(); };
window.paxwave.on('focus-address', focusSearch);
window.paxwave.on('open-palette', openPalette);
window.paxwave.on('toast', (key) => toast(t(key)));
window.paxwave.on('open-panel', (name) => openPanel(name));
window.paxwave.on('memory-query', (query) => openPanel('memory', query));
window.paxwave.on('open-find', () => { $('findbox').hidden = false; $('find').focus(); });
window.paxwave.on('downloads-changed', () => { if (panel === 'downloads') downloadsPanel.reload?.(); });
window.paxwave.on('found', (r) => { $('findcount').textContent = `${r.n}/${r.total}`; });
window.paxwave.on('agents-changed', () => {
  if (panel === 'agents') agentsPanel.reload?.();
  refreshHome();
});
(async () => {
  const i18n = await call('i18n');
  dict = i18n.dictionary; lang = i18n.language; languageList = i18n.languages;
  document.documentElement.lang = lang;
  for (const el of document.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
  for (const attr of ['title', 'placeholder', 'aria-label']) {
    for (const el of document.querySelectorAll(`[data-i18n-${attr}]`)) el.setAttribute(attr, t(el.getAttribute(`data-i18n-${attr}`)));
  }
  drawCommands();
  const s = await call('state');
  render(s); if (!$('home').hidden && document.activeElement === document.body) focusSearch(); 
})();
