'use strict';
// Цепочка хешей (принцип блокчейна без сети и монет): каждая запись включает отпечаток предыдущей.
const crypto = require('node:crypto');

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const GENESIS = '0'.repeat(64);
const linkHash = ({ seq, ts, kind, dataHash, prev }) => sha(JSON.stringify([prev, seq, ts, kind, dataHash]));
const auditData = (ts, actor, action, detail) => sha(JSON.stringify([ts, actor, action, detail]));
const pageData = (salt, url, contentHash) => sha(JSON.stringify([salt, url, contentHash]));

function verifyProof(p) {
  return Boolean(p && p.format === 'paxwave-proof' && sha(String(p.text)) === p.contentHash &&
    linkHash({ seq: p.seq, ts: p.ts, kind: 'page', dataHash: pageData(p.salt, p.url, p.contentHash), prev: p.prev }) === p.hash);
}

module.exports = { GENESIS, linkHash, auditData, pageData, verifyProof };
