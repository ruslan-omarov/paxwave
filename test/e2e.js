'use strict';
// Сквозной тест: запускает настоящий браузер и проходит основные сценарии.
const { _electron } = require('playwright');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert');

const FAKE_KEY = ['sk', 'ant', 'api03', 'abcdefghijklmnopqrstuvwxyz'].join('-');
const pages = {
  '/signin': '<title>Тестовый вход</title><form><input id="u" type="text"><input id="p" type="password"></form>',
  '/': `<title>GPU для банков</title><h1>GPU для банков Казахстана</h1><p>Контакт: sales@vendor.kz, ключ ${FAKE_KEY}</p><a href="/two">дальше</a>`,
  '/two': '<title>Вторая страница</title><p>Резервное копирование HYCU</p>',
  '/login': '<title>Вход</title><p>секретный кабинет</p><input type="password">',
  '/evil': '<title><img src=x onerror=alert(1)></title><p>evil</p><script>document.title="<b>x</b>"; window.probe=typeof require+typeof process+typeof window.paxwave</script>',
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, label, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch {} await sleep(200); }
  throw new Error('не дождались: ' + label);
}

(async () => {
  const server = http.createServer((q, s) => { if (q.url === '/file') { s.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="report.txt"' }); return s.end('отчёт'); } s.writeHead(pages[q.url] ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' }); s.end(pages[q.url] || 'нет'); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paxwave-'));
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ language: 'ru', memoryEnabled: true, theme: process.env.THEME || 'light' }));
  const root = path.join(__dirname, '..');
  const extra = process.getuid?.() === 0 ? ['--no-sandbox'] : [];
  const launch = () => _electron.launch({ args: [...extra, root], env: { PAXWAVE_SLEEP_MS: '4000',  ...process.env, PAXWAVE_USER_DATA: dir } });
  const shots = process.env.SHOTS;
  let app = await launch();
  let ui = await app.firstWindow();
  const errors = [];
  ui.on('pageerror', (e) => errors.push(e.message));
  ui.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await ui.waitForSelector('#address');
  const call = (...a) => ui.evaluate((x) => window.paxwave.call(...x), a);
  const go = async (v) => { await ui.fill('#address', v); await ui.press('#address', 'Enter'); };
  const shot = async (name) => {
    if (!shots) return;
    await sleep(700);
    // снимок всего экрана (вместе с веб-страницей), если есть ImageMagick
    const out = path.join(shots, name + '.png');
    try { require('node:child_process').execFileSync('import', ['-window', 'root', out]); } catch { await ui.screenshot({ path: out }); }
  };
  const step = (s) => console.log('ok -', s);
  await shot('01-home');

  await go(base + '/');
  await until(async () => (await call('state')).memory.pages === 1, 'страница в памяти');
  step('страница открылась и запомнилась');
  const found = await call('memory:search', 'gpu банк', 0);
  assert.strictEqual(found[0].title, 'GPU для банков');
  assert.ok(!JSON.stringify(found).includes('abcdefghij'));
  step('поиск по памяти, ключ не сохранён');

  await go(base + '/two');
  await until(async () => (await call('state')).memory.pages === 2, 'вторая страница');
  await ui.click('#back');
  await until(async () => (await ui.inputValue('#address')) === base + '/', 'назад');
  step('навигация назад');

  await go(base + '/login');
  await sleep(2000);
  assert.strictEqual((await call('state')).memory.pages, 2);
  step('страница с паролем не запоминается');

  await go('@private ' + base + '/two');
  await sleep(2000);
  let st = await call('state');
  assert.ok(st.tabs.at(-1).private);
  assert.strictEqual((await call('memory:search', 'hycu', 0))[0].visits, 1);
  step('приватная вкладка не пишет в память');

  await go(base + '/evil');
  await sleep(2000);
  const probe = await app.evaluate(async ({ webContents }) => {
    const wc = webContents.getAllWebContents().find((w) => w.getURL().endsWith('/evil'));
    return wc.executeJavaScript('window.probe');
  });
  assert.strictEqual(probe, 'undefinedundefinedundefined');
  assert.strictEqual(await ui.locator('#tabs img, #tabs b').count(), 0);
  step('сайт не видит Node и API браузера, HTML из заголовка не внедряется');

  await ui.click('#star');
  await until(async () => (await call('state')).bookmarks.length === 1, 'избранное');
  step('избранное');

  await go('@memory gpu');
  await until(() => ui.locator('#memlist .card').count(), 'панель памяти');
  await shot('02-memory');
  step('@memory открывает панель');

  await go('@monitor ' + base + '/two');
  await ui.waitForSelector('#agenturls');
  await ui.click('text=Создать агента');
  await until(async () => (await call('agents:list')).agents[0]?.last_run, 'агент отработал');
  pages['/two'] = '<title>Вторая страница</title><p>Новая цена HYCU</p>';
  await call('agents:run', 1);
  await until(async () => (await call('agents:list')).report.includes('+ Новая цена HYCU'), 'отчёт');
  await shot('03-agents');
  step('агент заметил изменение');

  await ui.click('nav [data-panel=shield]');
  await ui.waitForSelector('#panelbody textarea');
  await shot('04-shield');
  await ui.click('nav [data-panel=settings]');
  await ui.waitForSelector('#apikey');
  await shot('05-settings');
  step('панели Shield и настроек');

  await ui.click('nav [data-panel=shield]');
  await ui.click('#verify');
  await until(async () => /Цепочка цела/.test(await ui.locator('#verdict').innerText()), 'проверка цепочки');
  step('журнал проходит проверку целостности');

  await ui.click('#aibtn');
  await ui.selectOption('#skill', 'summary');
  await ui.click('#peek');
  await until(async () => /Уйдёт в|Локальная модель/.test(await ui.locator('#answer').innerText()), 'предпросмотр');
  await shot('06-glass');
  step('навык подставляется, видно, что уйдёт в модель');
  await ui.fill('#question', 'что тут?');
  await ui.click('#panelbody button.primary');
  await until(async () => (await ui.locator('#answer .card').count()) > 0, 'ответ AI');
  assert.match(await ui.locator('#answer').innerText(), /модель|ключ/i);
  step('AI без настройки сообщает, чего не хватает');

  // пароли: на тестовой странице входа этого же приложения, тестовыми значениями
  await app.evaluate(({ safeStorage, dialog }) => {
    safeStorage.isEncryptionAvailable = () => true;
    safeStorage.getSelectedStorageBackend = () => 'test';
    safeStorage.encryptString = (t) => Buffer.from(t).reverse();
    safeStorage.decryptString = (b) => Buffer.from(b).reverse().toString();
    dialog.showMessageBox = async () => ({ response: 1 });
  });
  const inPage = (code) => app.evaluate(({ webContents }, c) => webContents.getAllWebContents().find((w) => w.getURL().endsWith('/signin')).executeJavaScript(c), code);
  await call('tab:open', base + '/signin');
  await sleep(1500);
  await inPage("document.querySelector('#u').value='tester'; document.querySelector('#p').value='test-pass-123'");
  await call('vault:capture');
  const saved = (await call('vault:list')).items[0];
  assert.deepStrictEqual([saved.username, saved.here], ['tester', true]);
  await inPage("document.querySelector('#u').value=''; document.querySelector('#p').value=''");
  await call('vault:fill', saved.id);
  assert.strictEqual(await inPage("document.querySelector('#u').value + ':' + document.querySelector('#p').value"), 'tester:test-pass-123');
  await call('tab:open', base.replace('127.0.0.1', 'localhost') + '/two');
  await sleep(1500);
  await assert.rejects(() => call('vault:fill', saved.id), /другого сайта/);
  step('пароль сохраняется, подставляется и не выдаётся другому сайту');

  // загрузка файла
  const target = path.join(dir, 'report.txt');
  await app.evaluate(({ session }, p) => session.fromPartition('persist:web').on('will-download', (_e, item) => item.setSavePath(p)), target);
  await call('address', base + '/file');
  await until(async () => (await call('downloads:list'))[0]?.state === 'completed', 'загрузка');
  assert.strictEqual(fs.readFileSync(target, 'utf8'), 'отчёт');
  step('файл скачивается и виден в загрузках');

  await call('settings:set', { aiEnabled: false });
  await assert.rejects(() => call('ai:ask', { question: 'x', scope: 'none' }), /выключен/);
  await call('settings:set', { aiEnabled: true });
  step('AI выключается полностью');

  await ui.click('nav [data-panel=passwords]');
  await ui.waitForSelector('#vaultlist .card');
  await shot('07-passwords');
  await ui.click('#panelclose');
  const before = (await call('state')).tabs.length;
  await call('tab:new', false);
  await call('tab:close', (await call('state')).activeId);
  assert.strictEqual((await call('state')).tabs.length, before);
  step('открытие и закрытие вкладок');

  // возврат закрытой вкладки и вторая вкладка для проверки восстановления
  await call('tab:open', base + '/two');
  await sleep(1500);
  const opened = (await call('state')).activeId;
  await call('tab:close', opened);
  await app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.flatMap((i) => i.submenu?.items || []).find((i) => i.label === 'Вернуть закрытую вкладку').click());
  await until(async () => (await call('state')).tabs.some((t) => t.url === base + '/two' && t.id !== opened), 'вкладка вернулась');
  step('закрытая вкладка возвращается');

  const last = await call('state');
  const activeUrl = last.tabs.find((t) => t.id === last.activeId).url;
  await app.close();
  app = await launch();
  ui = await app.firstWindow();
  await ui.waitForSelector('#address');
  st = await until(async () => { const s = await ui.evaluate(() => window.paxwave.call('state')); return s.memory.pages >= 2 && s; }, 'перезапуск');
  assert.ok(st.tabs.every((t) => !t.private));
  assert.strictEqual(st.bookmarks.length, 1);
  assert.strictEqual(st.tabs.find((t) => t.id === st.activeId).url, activeUrl);
  step('после перезапуска вкладки, память и избранное на месте, приватная вкладка не восстановлена');
  const sleeping = st.tabs.find((t) => t.id !== st.activeId && t.url);
  await ui.evaluate((id) => window.paxwave.call('tab:select', id), sleeping.id);
  await until(() => app.evaluate(({ webContents }, url) => webContents.getAllWebContents().some((w) => w.getURL() === url), sleeping.url), 'фоновая вкладка загрузилась');
  step('восстановленная фоновая вкладка загружается при переключении');
  // быстрые действия и инфографика
  await ui.click('#panelclose').catch(() => {});
  await call('tab:new', false);
  await ui.waitForSelector('#insights .stat');
  assert.ok(Number(await ui.locator('#insights .stat b').first().innerText()) >= 2);
  assert.strictEqual(await ui.locator('#insights .bar').count(), 7);
  await ui.locator('#insights .charts').scrollIntoViewIfNeeded();
  await ui.waitForTimeout(900);
  await shot('10-insights');
  await ui.click('#palbtn');
  await ui.fill('#palinput', 'gpu');
  await until(async () => /GPU для банков/.test(await ui.locator('#pallist').innerText()), 'палитра находит страницу в памяти');
  await shot('11-palette');
  await ui.press('#palinput', 'Escape');
  await until(() => ui.locator('#palette').isHidden(), 'палитра закрылась');
  await ui.click('#palbtn');
  await ui.fill('#palinput', 'Пароли');
  await ui.press('#palinput', 'Enter');
  await until(async () => (await ui.locator('#paneltitle').innerText()) === 'Пароли', 'действие из палитры');
  step('инфографика и быстрые действия работают');

  await ui.click('nav [data-panel=ai]');
  await ui.fill('#question', 'Выпиши все цены со страницы');
  await ui.click('#saveskill');
  await until(async () => (await ui.locator('#skill').innerText()).includes('Выпиши все цены'), 'свой навык в списке');
  step('свой навык сохраняется');

  await ui.click('nav [data-panel=decisions]');
  await ui.fill('#dectitle', 'Цена HYCU');
  await ui.fill('#decconclusion', 'Новая цена подходит');
  await ui.fill('#decurls', base + '/two');
  await ui.click('#decsave');
  await until(async () => /Актуально/.test(await ui.locator('#declist').innerText()), 'решение сохранено');
  pages['/two'] = pages['/two'].replace('HYCU', 'HYCU подорожала: 900');
  await ui.click('#declist button.check');
  await until(async () => /Пора пересмотреть/.test(await ui.locator('#declist').innerText()), 'изменение источника замечено');
  await shot('13-decisions');
  step('живое решение замечает изменение источника');
  await call('tab:new', false);
  await until(async () => /Цена HYCU/.test(await ui.locator('#attention').innerText().catch(() => '')), 'решение в блоке внимания');

  // чистая ссылка, два сайта рядом, сон фоновых вкладок
  await ui.click('#panelclose');
  await go(base + '/two?utm_source=ad&fbclid=1');
  await until(async () => (await ui.inputValue('#address')) === base + '/two', 'метки слежки убраны из адреса');
  const views = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].contentView.children.filter((v) => v.getVisible && v.getVisible() && v.getBounds().x >= 230).map((v) => v.getBounds().width));
  await call('split');
  await until(async () => (await views()).length === 2, 'две страницы рядом');
  await shot('12-split');
  await call('split');
  await until(async () => (await views()).length === 1, 'обратно одна');
  await until(() => ui.locator('.favicon.asleep').count(), 'фоновая вкладка уснула');
  const sleeper = ui.locator('.tab:has(.favicon.asleep)').first();
  const id = await sleeper.evaluate((el) => [...el.parentNode.children].indexOf(el));
  await sleeper.click();
  await until(async () => (await ui.locator('.tab').nth(id).locator('.favicon.asleep').count()) === 0, 'вкладка проснулась');
  step('чистая ссылка, два сайта рядом и сон вкладок работают');

  await ui.click('nav [data-panel=settings]');
  await ui.waitForSelector('#language');
  for (const [code, word] of [['en', 'Settings'], ['kk', 'Баптаулар'], ['tr', 'Ayarlar'], ['es', 'Ajustes'], ['zh', '设置'], ['ru', 'Настройки']]) {
    await ui.selectOption('#language', code);
    await until(async () => (await ui.locator('#paneltitle').innerText()) === word && (await ui.locator('nav [data-panel=settings] .label').innerText()) === word, 'язык ' + code);
    if (code === 'en' || code === 'kk' || code === 'zh') await shot('08-' + code);
  }
  await ui.selectOption('#theme', 'dark');
  await until(async () => (await ui.locator('#theme').inputValue()) === 'dark' && (await ui.locator('#paneltitle').innerText()) === 'Настройки', 'тёмная тема');
  await ui.click('#panelclose');
  await ui.click('#newtab');
  await shot('09-dark');
  step('язык и тема переключаются в настройках');
  await app.close();

  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
  assert.deepStrictEqual(errors, []);
  console.log('E2E пройден');
})().catch((e) => { console.error(e); process.exit(1); });
