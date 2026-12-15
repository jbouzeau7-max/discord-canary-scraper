'use strict';
/**
 * Échantillonnage par empreintes : coupe-circuit sur échecs consécutifs et
 * conservation des pourcentages user quand l'API est entièrement injoignable.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { sampleFingerprintRollouts, fallbackFingerprintRollouts } = require('../src/experiment_rollouts');

function quiet(fn) {
  return async () => {
    const orig = { log: console.log, warn: console.warn };
    console.log = () => {};
    console.warn = () => {};
    try { return await fn(); } finally { Object.assign(console, orig); }
  };
}

const noSleep = async () => {};

test('coupe-circuit : API injoignable → arrêt après N échecs consécutifs', quiet(async () => {
  let calls = 0;
  const res = await sampleFingerprintRollouts(new Map(), {
    samples: 50, delayMs: 0, maxConsecutiveFail: 5, sleep: noSleep,
    getFingerprint: async () => { calls++; throw new Error('ENOTFOUND'); },
  });
  assert.equal(calls, 5, 'pas 50 tentatives inutiles');
  assert.equal(res.length, 0);
  assert.equal(res.success, 0);
  assert.equal(res.fail, 5);
}));

test('coupe-circuit : des échecs isolés n\'interrompent pas l\'échantillonnage', quiet(async () => {
  let i = 0;
  const res = await sampleFingerprintRollouts(new Map([[42, { id: 'exp-42', type: 'user', title: 'Exp 42' }]]), {
    samples: 20, delayMs: 0, maxConsecutiveFail: 3, sleep: noSleep,
    getFingerprint: async () => { i++; if (i % 3 === 0) throw new Error('429'); return 'fp' + i; },
    getExperimentsWithFp: async () => ({ assignments: { a: [42, 1, 0, 0, i % 2, 1234] } }),
  });
  assert.equal(res.success + res.fail, 20);
  assert.ok(res.fail > 0);
  assert.equal(res.length, 1);
  assert.equal(res[0].id, 'exp-42');
  assert.equal(res[0].samples, res.success);
}));

test('coupe-circuit : réinitialisé par un succès (échecs non consécutifs)', quiet(async () => {
  const pattern = [0, 0, 1, 0, 0, 1, 0, 0, 1, 0]; // 1 = succès
  let k = 0;
  const res = await sampleFingerprintRollouts(new Map(), {
    samples: pattern.length, delayMs: 0, maxConsecutiveFail: 3, sleep: noSleep,
    getFingerprint: async () => { if (!pattern[k++]) throw new Error('x'); return 'fp'; },
    getExperimentsWithFp: async () => ({ assignments: {} }),
  });
  assert.equal(res.success + res.fail, pattern.length);
}));

test('repli : 0 tirage réussi → anciens rollouts user reconduits et marqués stale', () => {
  const previous = { matchedExperiments: [
    { id: 'u1', hash: 1, source: 'fingerprint_sampling', percentage: 12.5, samples: 40, enrolled: 5, treatmentDistribution: { 0: 35, 1: 5 } },
    { id: 'g1', hash: 2, source: 'discord_api', percentage: 50 },
    { id: 'c1', hash: 3, source: 'client_bundle', percentage: null },
  ] };
  const fresh = []; fresh.success = 0; fresh.fail = 5;
  const fb = fallbackFingerprintRollouts(previous, fresh);
  assert.equal(fb.stale, true);
  assert.deepEqual(fb.list.map((e) => e.id), ['u1']);
  assert.equal(fb.list[0].stale, true);
  assert.equal(fb.list[0].percentage, 12.5);
});

test('repli : un échantillonnage réussi (même sans hash vu) reste une mesure fraîche', () => {
  const previous = { matchedExperiments: [{ id: 'u1', hash: 1, source: 'fingerprint_sampling', percentage: 9 }] };
  const fresh = []; fresh.success = 10; fresh.fail = 0;
  const a = fallbackFingerprintRollouts(previous, fresh);
  assert.equal(a.stale, false);
  assert.equal(a.list.length, 0);
  const some = [{ id: 'u2', hash: 2 }]; some.success = 3;
  const b = fallbackFingerprintRollouts(previous, some);
  assert.equal(b.stale, false);
  assert.equal(b.list, some);
});

test('repli : sans état précédent exploitable → rien d\'inventé', () => {
  for (const prev of [null, undefined, {}, { matchedExperiments: null }, { matchedExperiments: [null, { source: 'fingerprint_sampling' }] }]) {
    assert.deepEqual(fallbackFingerprintRollouts(prev, []), { list: [], stale: false });
  }
});
