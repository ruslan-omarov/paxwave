'use strict';
// Политики Shield: какие сайты не запоминать, какие трекеры блокировать, как чистить URL.

const DEFAULT_EXCLUDED = [
  'kaspi.kz', 'halykbank.kz', 'homebank.kz', 'egov.kz', 'mail.google.com', 'outlook.live.com',
  'outlook.office.com', 'mail.ru', 'accounts.google.com', 'login.microsoftonline.com',
  'web.whatsapp.com', 'web.telegram.org', 'messenger.com', 'paypal.com',
];

const TRACKERS = [
  'doubleclick.net', 'googlesyndication.com', 'googleadservices.com', 'google-analytics.com',
  'googletagmanager.com', 'googletagservices.com', 'adservice.google.com', 'connect.facebook.net',
  'analytics.tiktok.com', 'mc.yandex.ru', 'an.yandex.ru', 'adfox.ru', 'criteo.com', 'criteo.net',
  'taboola.com', 'outbrain.com', 'hotjar.com', 'mixpanel.com', 'amplitude.com', 'fullstory.com',
  'scorecardresearch.com', 'quantserve.com', 'adnxs.com', 'rubiconproject.com', 'pubmatic.com',
];

const SENSITIVE_PARAM = /^(?:access_token|refresh_token|id_token|token|auth|key|api_key|apikey|password|passwd|pwd|secret|sig|signature|session|sessionid|sid|code|otp|x-amz-signature|x-amz-security-token|x-goog-signature)$/i;

function hostOf(url) {
  try { return new URL(url).hostname.toLowerCase(); } catch { return ''; }
}

function matchesDomain(host, domain) {
  const d = domain.toLowerCase().trim();
  return Boolean(d) && (host === d || host.endsWith('.' + d));
}

function isWebUrl(url) {
  return /^https?:\/\//i.test(String(url));
}

function isExcludedFromMemory(url, excluded = DEFAULT_EXCLUDED) {
  const host = hostOf(url);
  if (!host || !isWebUrl(url)) return true;
  if (/bank|банк/i.test(host)) return true;
  return excluded.some((d) => matchesDomain(host, d));
}

function isTracker(url) {
  const host = hostOf(url);
  return TRACKERS.some((d) => matchesDomain(host, d));
}

const TRACKING_PARAM = /^(?:utm_[a-z_]+|fbclid|gclid|gbraid|wbraid|dclid|yclid|msclkid|ttclid|twclid|igshid|mc_eid|_openstat)$/i;

// Метки слежки в адресе («чистая ссылка»): убираем только известные, остальное не трогаем
function stripTracking(url) {
  try {
    const u = new URL(url);
    const parts = u.search.slice(1).split('&');
    const kept = parts.filter((p) => !TRACKING_PARAM.test(p.split('=')[0]));
    if (kept.length === parts.length) return url;
    u.search = kept.join('&'); // остальные параметры остаются байт в байт
    return u.toString();
  } catch { return url; }
}

// Убираем логины, токены и фрагменты с ключами перед сохранением URL
function cleanUrl(url) {
  try {
    const u = new URL(url);
    u.username = '';
    u.password = '';
    for (const k of [...u.searchParams.keys()]) if (SENSITIVE_PARAM.test(k)) u.searchParams.delete(k);
    if (/token|key=|secret|code=/i.test(u.hash)) u.hash = '';
    return u.toString();
  } catch { return ''; }
}

// Похожие буквы из разных алфавитов в адресе: частый приём подделки сайтов
function lookalike(url) {
  const host = require('node:url').domainToUnicode(hostOf(url));
  if (!host) return null;
  const labels = host.split('.');
  const mixed = labels.some((l) => /\p{Script=Latin}/u.test(l) && /[\p{Script=Cyrillic}\p{Script=Greek}]/u.test(l));
  // целиком кириллическое имя из «латиноподобных» букв в латинской зоне
  const disguised = /^[a-z]+$/.test(labels.at(-1)) && labels.slice(0, -1).some((l) => /^[аеорсухіјѕԁԛԝ-]+$/u.test(l));
  return mixed || disguised ? host : null;
}

module.exports = { stripTracking, lookalike, DEFAULT_EXCLUDED, TRACKERS, hostOf, matchesDomain, isWebUrl, isExcludedFromMemory, isTracker, cleanUrl };
