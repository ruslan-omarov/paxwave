#!/usr/bin/env node
'use strict';
// Серверный агент: работает при выключенном компьютере.
//   node server/agent-runner.js server/agents.json [--once]
const fs = require('node:fs');
const path = require('node:path');
const { Store } = require('../src/core/store');
const agents = require('../src/core/agents');

async function main(argv) {
  const config = JSON.parse(fs.readFileSync(argv[0] || path.join(__dirname, 'agents.json'), 'utf8'));
  const dataDir = process.env.PAXWAVE_DATA || path.join(__dirname, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const store = new Store(path.join(dataDir, 'agents.db'));
  const known = agents.listAgents(store);
  for (const spec of config.agents) {
    const old = known.find((a) => a.name === spec.name);
    if (!old) agents.createAgent(store, spec);
    else store.q('UPDATE agents SET urls=?, interval_min=? WHERE id=?')
      .run(JSON.stringify(spec.urls), Math.max(agents.MIN_INTERVAL, spec.intervalMin || 1440), old.id);
  }
  const names = new Set(config.agents.map((a) => a.name));
  const tick = async () => {
    const force = argv.includes('--once');
    const list = (force ? agents.listAgents(store) : agents.dueAgents(store)).filter((a) => names.has(a.name));
    for (const a of list) await agents.runAgent(store, a);
    if (list.length) {
      const text = agents.report(store);
      fs.writeFileSync(path.join(dataDir, 'report.md'), text);
      console.log(text);
    }
  };
  await tick();
  if (argv.includes('--once')) return store.close();
  setInterval(() => tick().catch((e) => console.error(e.message)), 60000);
}

main(process.argv.slice(2)).catch((e) => { console.error(e.message); process.exit(1); });
