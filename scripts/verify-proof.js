#!/usr/bin/env node
'use strict';
// node scripts/verify-proof.js izden-proof-12.json
const { verifyProof } = require('../src/core/chain');
const proof = JSON.parse(require('node:fs').readFileSync(process.argv[2], 'utf8'));
const ok = verifyProof(proof);
console.log(ok ? `OK: ${proof.url} сохранена ${proof.savedAt}, запись ${proof.seq}` : 'НЕ СОВПАДАЕТ: файл изменён');
process.exit(ok ? 0 : 1);
