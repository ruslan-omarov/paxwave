'use strict';
// Политика организации: администратор кладёт policy.json в системную папку, и пользователь не может её ослабить.
const fs = require('node:fs');
const path = require('node:path');

const TYPES = { aiEnabled: 'boolean', memoryEnabled: 'boolean', blockTrackers: 'boolean', httpsOnly: 'boolean', retentionDays: 'number', provider: 'string', excluded: 'object', blockedTerms: 'object', sensitiveLocal: 'boolean' };

function defaultPath(platform = process.platform, env = process.env) {
  if (platform === 'darwin') return '/Library/Application Support/Paxwave/policy.json';
  if (platform === 'win32') return path.join(env.ProgramData || 'C:\\ProgramData', 'Paxwave', 'policy.json');
  return '/etc/paxwave/policy.json';
}

// Системный файл главнее: переменная окружения (для тестов и сервера) не может его подменить
function locate(env = process.env, system = defaultPath()) {
  return fs.existsSync(system) || !env.PAXWAVE_POLICY ? system : env.PAXWAVE_POLICY;
}

// Файла нет: политики нет. Файл есть, но испорчен: ошибка, чтобы защита не отключилась молча.
function load(file = locate()) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return {}; throw e; }
  const data = JSON.parse(raw), out = {};
  for (const [k, v] of Object.entries(data)) {
    if (!(k in TYPES) || typeof v !== TYPES[k] || (['excluded', 'blockedTerms'].includes(k) && !(Array.isArray(v) && v.every((d) => typeof d === 'string')))) throw new Error(`policy.json: ${k}`);
    out[k] = v;
  }
  return out;
}

// Накладываем поверх настроек; список защищённых сайтов только расширяется
function apply(settings, policy) {
  const { excluded, blockedTerms, ...forced } = policy;
  Object.assign(settings, forced);
  if (excluded) settings.excluded = [...new Set([...settings.excluded, ...excluded])];
  if (blockedTerms) settings.blockedTerms = [...new Set([...(settings.blockedTerms || []), ...blockedTerms])];
  return settings;
}

module.exports = { locate, load, apply, defaultPath };
