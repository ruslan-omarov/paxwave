'use strict';
// Умная адресная строка

const SEARCH_ENGINES = {
  duckduckgo: 'https://duckduckgo.com/?q=',
  google: 'https://www.google.com/search?q=',
  bing: 'https://www.bing.com/search?q=',
};

function searchUrl(q, settings = {}) {
  if (settings.searchEngine === 'searxng' && /^https?:\/\//.test(settings.searxngUrl || '')) {
    return settings.searxngUrl.replace(/\/+$/, '') + '/search?q=' + encodeURIComponent(q);
  }
  return (SEARCH_ENGINES[settings.searchEngine] || SEARCH_ENGINES.duckduckgo) + encodeURIComponent(q);
}

function toUrl(s) {
  if (/^https?:\/\//i.test(s)) return s;
  if (/\s/.test(s)) return null;
  if (/^(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(s)) return 'http://' + s;
  if (/^[\p{L}\p{N}-]+(\.[\p{L}\p{N}-]+)*\.[\p{L}]{2,}(:\d+)?([/?#].*)?$/u.test(s)) return 'https://' + s;
  return null;
}

function parse(input, settings) {
  const s = String(input || '').trim();
  if (!s) return { type: 'none' };
  const m = s.match(/^@(\w+)\s*(.*)$/s);
  if (m) {
    const [, cmd, arg] = m;
    switch (cmd.toLowerCase()) {
      case 'search': return arg ? { type: 'navigate', url: searchUrl(arg, settings) } : { type: 'none' };
      case 'memory': return { type: 'memory', query: arg };
      case 'ask': return { type: 'ask', question: arg, scope: 'page' };
      case 'tabs': return { type: 'ask', question: arg, scope: 'tabs' };
      case 'research': return { type: 'ask', question: arg, scope: 'memory' };
      case 'agent': return { type: 'agents' };
      case 'monitor': return { type: 'monitor', url: toUrl(arg) };
      case 'private': return { type: 'private', url: arg ? toUrl(arg) || searchUrl(arg, settings) : null };
      default: break;
    }
  }
  const url = toUrl(s);
  return { type: 'navigate', url: url || searchUrl(s, settings) };
}

module.exports = { parse, searchUrl, toUrl };
