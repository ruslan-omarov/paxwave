'use strict';
// Сколько раз скачали каждый установщик. Берём открытые цифры GitHub; в самом браузере никакой слежки нет.
// Запуск: node scripts/stats.js [владелец/репозиторий]
const repo = process.argv[2] || 'ruslan-omarov/paxwave';

(async () => {
  const res = await fetch(`https://api.github.com/repos/${repo}/releases?per_page=100`, { headers: { 'user-agent': 'paxwave-stats' } });
  if (!res.ok) throw new Error(`GitHub: ${res.status}`);
  let total = 0;
  for (const r of await res.json()) {
    for (const a of r.assets) { console.log(`${r.tag_name}\t${a.download_count}\t${a.name}`); total += a.download_count; }
  }
  console.log(`всего скачиваний: ${total}`);
})().catch((e) => { console.error(e.message); process.exitCode = 1; });
