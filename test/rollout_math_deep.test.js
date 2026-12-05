'use strict';
// Couverture profonde de rollout_math : fusion de plages, couverture,
// estimation, intervalles de confiance et empreintes canoniques.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const rm = require('../src/lib/rollout_math');

const eq = (a, b, msg) => assert.deepEqual(a, b, msg);

test('mergeIntervals: fusionne deux plages jointives (sémantique inclusive)', () => {
  eq(rm.mergeIntervals([[0, 10], [11, 20]]), [[0, 20]]);
});

test('mergeIntervals: fusionne deux plages chevauchantes', () => {
  eq(rm.mergeIntervals([[0, 10], [2, 4]]), [[0, 10]]);
});

test('mergeIntervals: conserve un trou réel', () => {
  eq(rm.mergeIntervals([[0, 5], [7, 10]]), [[0, 5], [7, 10]]);
});

test('mergeIntervals: entrée vide ou nulle', () => {
  eq(rm.mergeIntervals([]), []);
  eq(rm.mergeIntervals(null), []);
  eq(rm.mergeIntervals(undefined), []);
});

test('mergeIntervals: réordonne les bornes inversées', () => {
  eq(rm.mergeIntervals([[5, 1]]), [[1, 5]]);
});

test('mergeIntervals: ignore les paires non numériques', () => {
  eq(rm.mergeIntervals([['a', 1], [3, 'b']]), []);
});

test('mergeIntervals: trie les plages désordonnées', () => {
  eq(rm.mergeIntervals([[30, 40], [0, 10], [12, 20]]), [[0, 10], [12, 20], [30, 40]]);
});

test('mergeIntervalsHalfOpen: deux plages qui se touchent sans trou', () => {
  eq(rm.mergeIntervalsHalfOpen([[0, 1], [1, 3]]), [[0, 3]]);
});

test('mergeIntervalsHalfOpen: ne remplit pas un trou', () => {
  eq(rm.mergeIntervalsHalfOpen([[0, 1], [2, 3]]), [[0, 1], [2, 3]]);
});

test('mergeIntervalsHalfOpen: rejette les plages de largeur nulle', () => {
  eq(rm.mergeIntervalsHalfOpen([[0, 0], [5, 5]]), []);
});

test('mergeIntervalsHalfOpen: rejette une plage inversée (largeur négative)', () => {
  eq(rm.mergeIntervalsHalfOpen([[5, 2]]), []);
});

test('mergeIntervalsHalfOpen: entrée vide', () => {
  eq(rm.mergeIntervalsHalfOpen([]), []);
  eq(rm.mergeIntervalsHalfOpen(null), []);
});

test('intervalsCoverage: compte les positions incluses', () => {
  assert.equal(rm.intervalsCoverage([[0, 9]]), 10);
});

test('intervalsCoverage: borne haute plafonnée à l’échelle', () => {
  assert.equal(rm.intervalsCoverage([[0, 19999]], 10000), 10000);
});

test('intervalsCoverage: borne basse négative ramenée à 0', () => {
  assert.equal(rm.intervalsCoverage([[-50, 9]], 10000), 10);
});

test('intervalsCoverage: échelle invalide renvoie 0', () => {
  assert.equal(rm.intervalsCoverage([[0, 9]], 0), 0);
  assert.equal(rm.intervalsCoverage([[0, 9]], 'x'), 0);
});

test('intervalsCoverage: plages qui se chevauchent comptées une fois', () => {
  assert.equal(rm.intervalsCoverage([[0, 100], [50, 150]]), 151);
});

test('coveragePercent: moitié de l’espace', () => {
  assert.equal(rm.coveragePercent([[0, 4999]], 10000), 50);
});

test('coveragePercent: un seul point vaut 0,01 %', () => {
  assert.equal(rm.coveragePercent([[0, 0]], 10000), 0.01);
});

test('coveragePercent: échelle nulle renvoie null', () => {
  assert.equal(rm.coveragePercent([[0, 10]], 0), null);
  assert.equal(rm.coveragePercent([[0, 10]], -5), null);
});

test('coveragePercent: aucune plage vaut 0', () => {
  assert.equal(rm.coveragePercent([], 10000), 0);
});

test('pointsToIntervals: regroupe des points proches', () => {
  eq(rm.pointsToIntervals([0, 2, 4], 2), [[0, 4]]);
});

test('pointsToIntervals: sépare quand l’écart dépasse le seuil', () => {
  eq(rm.pointsToIntervals([0, 2, 4], 1), [[0, 0], [2, 2], [4, 4]]);
});

test('pointsToIntervals: déduplique et trie', () => {
  eq(rm.pointsToIntervals([4, 0, 4, 2], 5), [[0, 4]]);
});

test('pointsToIntervals: ignore hors échelle et non numériques', () => {
  eq(rm.pointsToIntervals([-1, 10000, 'x', 5], 1), [[5, 5]]);
});

test('pointsToIntervals: tableau vide', () => {
  eq(rm.pointsToIntervals([], 3), []);
  eq(rm.pointsToIntervals(null, 3), []);
});

test('estimateFromPoints: moins de 3 points exploitables → insufficient_data', () => {
  const r = rm.estimateFromPoints([1, 2], 50);
  assert.equal(r.percentage, null);
  assert.equal(r.status, 'insufficient_data');
  assert.equal(r.sampleCount, 2);
  eq(r.ranges, []);
});

test('estimateFromPoints: les valeurs hors échelle ne comptent pas comme échantillons', () => {
  const r = rm.estimateFromPoints([1, 2, 3, -1, 99999], 50);
  assert.equal(r.sampleCount, 3);
});

test('estimateFromPoints: pourcentage borné à [0, 100]', () => {
  const pts = Array.from({ length: 200 }, (_, i) => i * 50);
  const r = rm.estimateFromPoints(pts, 200);
  assert.ok(r.percentage >= 0 && r.percentage <= 100);
});

test('estimateFromPoints: plages triées et cohérentes', () => {
  const pts = Array.from({ length: 60 }, (_, i) => i * 100);
  const r = rm.estimateFromPoints(pts, 60);
  for (const [a, b] of r.ranges) assert.ok(b >= a, `plage inversée ${a}-${b}`);
  for (let i = 1; i < r.ranges.length; i++) {
    assert.ok(r.ranges[i][0] > r.ranges[i - 1][1], 'les plages doivent être disjointes et ordonnées');
  }
});

test('estimateFromPoints: statut et confiance font partie des valeurs documentées', () => {
  const r = rm.estimateFromPoints(Array.from({ length: 40 }, (_, i) => i * 10), 40);
  assert.ok(['estimated', 'degraded'].includes(r.status));
  assert.ok(['low', 'medium', 'high'].includes(r.confidence));
});

test('estimateFromPoints: gapFill reste dans les bornes', () => {
  const r = rm.estimateFromPoints(Array.from({ length: 30 }, (_, i) => i), 100000);
  assert.ok(r.gapFill >= 1 && r.gapFill <= 80);
});

test('estimateFromPoints: observed reflète min et max', () => {
  const r = rm.estimateFromPoints([10, 20, 30, 40, 50, 60, 70, 80, 90, 100], 10);
  eq(r.observed, [10, 100]);
});

test('estimateFromPoints: sourceKind explicite', () => {
  const r = rm.estimateFromPoints([1, 2, 3, 4, 5, 6, 7, 8], 8);
  assert.equal(r.sourceKind, 'estimated_from_samples');
});

test('wilsonPctInterval: n nul → intervalle dégénéré complet', () => {
  const r = rm.wilsonPctInterval(0, 0);
  eq(r, { lo: 0, hi: 100, sigma: 100 });
});

test('wilsonPctInterval: 0 sur 10 donne une borne haute ~28,57 %', () => {
  const r = rm.wilsonPctInterval(0, 10);
  assert.equal(r.lo, 0);
  assert.equal(r.hi, 28.57);
  assert.equal(r.sigma, 10);
});

test('wilsonPctInterval: 10 sur 10 donne une borne basse ~71,43 %', () => {
  const r = rm.wilsonPctInterval(10, 10);
  assert.equal(r.hi, 100);
  assert.equal(r.lo, 71.43);
});

test('wilsonPctInterval: 5 sur 10 est centré sur 50 %', () => {
  const r = rm.wilsonPctInterval(5, 10);
  assert.equal(r.lo, 23.27);
  assert.equal(r.hi, 76.73);
});

test('wilsonPctInterval: ne renvoie jamais une largeur nulle aux extrêmes', () => {
  assert.ok(rm.wilsonPctInterval(0, 100).hi > 0);
  assert.ok(rm.wilsonPctInterval(100, 100).lo < 100);
});

test('wilsonPctInterval: k supérieur à n est plafonné', () => {
  const r = rm.wilsonPctInterval(50, 10);
  assert.equal(r.hi, 100);
});

test('wilsonPctInterval: entrées négatives tolérées', () => {
  const r = rm.wilsonPctInterval(-3, -9);
  eq(r, { lo: 0, hi: 100, sigma: 100 });
});

test('noiseMargin: 10 % sur 150 tirages ≈ 6,93 points', () => {
  assert.equal(rm.noiseMargin(10, 150), 6.93);
});

test('noiseMargin: plancher 1/n évite une marge nulle à 0 %', () => {
  assert.equal(rm.noiseMargin(0, 100), 2.83);
});

test('noiseMargin: échantillons nuls → 0', () => {
  assert.equal(rm.noiseMargin(50, 0), 0);
  assert.equal(rm.noiseMargin(50, -10), 0);
});

test('noiseMargin: z nul → 0', () => {
  assert.equal(rm.noiseMargin(50, 100, 0), 0);
});

test('slidingWindowDeltaMargin: fenêtres disjointes de 100 = 14,14 points', () => {
  const m = rm.slidingWindowDeltaMargin([{ bid: 'a', ok: 100 }], [{ bid: 'b', ok: 100 }], 50);
  assert.equal(m, 14.14);
});

test('slidingWindowDeltaMargin: fenêtres identiques → marge nulle', () => {
  const b = [{ bid: 'a', ok: 100 }];
  assert.equal(rm.slidingWindowDeltaMargin(b, b, 50), 0);
});

test('slidingWindowDeltaMargin: fenêtre vide → 0', () => {
  assert.equal(rm.slidingWindowDeltaMargin([], [{ bid: 'a', ok: 10 }], 50), 0);
});

test('slidingWindowDeltaMargin: identifiants par timestamp acceptés', () => {
  const m = rm.slidingWindowDeltaMargin([{ ts: 1, ok: 50 }], [{ ts: 2, ok: 50 }], 50);
  assert.ok(m > 0);
});

test('classifyChange: deux valeurs absentes → aucun changement', () => {
  eq(rm.classifyChange(null, null), { changeType: null, change: null });
});

test('classifyChange: données apparues à 0 % ignorées', () => {
  eq(rm.classifyChange(null, 0), { changeType: null, change: 0 });
});

test('classifyChange: données apparues à 100 % = rollout complet', () => {
  eq(rm.classifyChange(null, 100), { changeType: 'ROLLOUT_COMPLETED', change: 100 });
});

test('classifyChange: données apparues entre 0 et 100 = démarrage', () => {
  eq(rm.classifyChange(null, 12), { changeType: 'ROLLOUT_STARTED', change: 12 });
});

test('classifyChange: données disparues = dégradation', () => {
  eq(rm.classifyChange(12, null), { changeType: 'ROLLOUT_DATA_DEGRADED', change: null });
});

test('classifyChange: variation sous le seuil ignorée', () => {
  eq(rm.classifyChange(10, 12, 5), { changeType: null, change: 0 });
});

test('classifyChange: hausse au-dessus du seuil', () => {
  eq(rm.classifyChange(10, 12, 1), { changeType: 'ROLLOUT_INCREASED', change: 2 });
});

test('classifyChange: baisse au-dessus du seuil', () => {
  eq(rm.classifyChange(12, 10, 1), { changeType: 'ROLLOUT_DECREASED', change: -2 });
});

test('classifyChange: retour à 0 = retrait', () => {
  eq(rm.classifyChange(5, 0), { changeType: 'ROLLOUT_REMOVED', change: -5 });
});

test('classifyChange: passage à 100 = complet', () => {
  eq(rm.classifyChange(50, 100), { changeType: 'ROLLOUT_COMPLETED', change: 50 });
});

test('classifyChange: 100 → 100 sans changement', () => {
  eq(rm.classifyChange(100, 100), { changeType: null, change: 0 });
});

test('classifyChange: valeurs non numériques traitées comme absentes', () => {
  eq(rm.classifyChange('abc', 'def'), { changeType: null, change: null });
});

test('classifyChange: seuil négatif ramené à 0', () => {
  eq(rm.classifyChange(10, 10, -5), { changeType: null, change: 0 });
});

test('classifyChange: delta arrondi au centième', () => {
  const r = rm.classifyChange(12.345, 12.349, 0.001);
  assert.equal(r.changeType, null);
});

test('stableStringify: trie les clés', () => {
  assert.equal(rm.stableStringify({ b: 1, a: 2 }), '{"a":2,"b":1}');
});

test('stableStringify: null et undefined restent distincts', () => {
  assert.notEqual(rm.stableStringify({ a: null }), rm.stableStringify({ a: undefined }));
});

test('stableStringify: NaN et null restent distincts', () => {
  assert.notEqual(rm.stableStringify(NaN), rm.stableStringify(null));
});

test('stableStringify: -0 et 0 restent distincts', () => {
  assert.notEqual(rm.stableStringify(-0), rm.stableStringify(0));
});

test('stableStringify: Date sérialisée par son ISO', () => {
  assert.equal(
    rm.stableStringify({ d: new Date('2026-01-02T03:04:05.000Z') }),
    rm.stableStringify({ d: new Date('2026-01-02T03:04:05.000Z') }),
  );
});

test('stableStringify: deux dates différentes diffèrent', () => {
  assert.notEqual(
    rm.stableStringify({ d: new Date('2026-01-02T03:04:05.000Z') }),
    rm.stableStringify({ d: new Date('2026-01-03T03:04:05.000Z') }),
  );
});

test('stableStringify: Buffer encodé en base64', () => {
  assert.match(rm.stableStringify({ b: Buffer.from('hi') }), /\["buffer","aGk="\]/);
});

test('stableStringify: Map et objet simple ne collisionnent pas', () => {
  const m = new Map([['a', 1]]);
  assert.notEqual(rm.stableStringify(m), rm.stableStringify({}));
});

test('stableStringify: Set et tableau ne collisionnent pas', () => {
  assert.notEqual(rm.stableStringify(new Set([1])), rm.stableStringify([1]));
});

test('stableStringify: cycle détecté sans explosion', () => {
  const o = {};
  o.self = o;
  const s = rm.stableStringify(o);
  assert.match(s, /cycle/);
});

test('stableStringify: clé __proto__ conservée', () => {
  const withProto = JSON.parse('{"__proto__":1}');
  assert.notEqual(rm.stableStringify(withProto), rm.stableStringify({}));
});

test('stableStringify: objet sans prototype sérialisé comme un objet simple', () => {
  const bare = Object.create(null);
  bare.a = 1;
  assert.equal(rm.stableStringify(bare), rm.stableStringify({ a: 1 }));
});

test('stableStringify: trou de tableau préservé', () => {
  const arr = [1, , 3];
  assert.match(rm.stableStringify(arr), /hole/);
});

test('stableChangeFingerprint: déterministe sur 24 caractères', () => {
  const a = rm.stableChangeFingerprint({ id: 'x', delta: 2 });
  const b = rm.stableChangeFingerprint({ delta: 2, id: 'x' });
  assert.equal(a, b);
  assert.equal(a.length, 24);
});

test('stableChangeFingerprint: sensible à une valeur différente', () => {
  assert.notEqual(
    rm.stableChangeFingerprint({ id: 'x', delta: 2 }),
    rm.stableChangeFingerprint({ id: 'x', delta: 3 }),
  );
});

test('normalizeRanges: trie et fusionne les plages jointives (inclusif)', () => {
  eq(rm.normalizeRanges([[3, 4], [0, 1], [1, 2]]), [[0, 4]]);
});

test('normalizeRanges: conserve un trou', () => {
  eq(rm.normalizeRanges([[10, 12], [0, 2]]), [[0, 2], [10, 12]]);
});

test('normalizeRanges: entrée nulle', () => {
  eq(rm.normalizeRanges(null), []);
});

test('parseRangeStrings: format texte avec tiret', () => {
  eq(rm.parseRangeStrings(['150 - 3000']), [[150, 3000]]);
});

test('parseRangeStrings: séparateurs Unicode', () => {
  eq(rm.parseRangeStrings(['0–500', '600—900']), [[0, 500], [600, 900]]);
});

test('parseRangeStrings: espaces et virgules dans les nombres', () => {
  eq(rm.parseRangeStrings(['1 500 - 3,000']), [[1500, 3000]]);
});

test('parseRangeStrings: paires de tableaux', () => {
  eq(rm.parseRangeStrings([[10, 20]]), [[10, 20]]);
});

test('parseRangeStrings: objets avec start/end', () => {
  eq(rm.parseRangeStrings([{ start: 10, end: 20 }]), [[10, 20]]);
});

test('parseRangeStrings: objets avec s/e', () => {
  eq(rm.parseRangeStrings([{ s: 5, e: 9 }]), [[5, 9]]);
});

test('parseRangeStrings: plage inversée rejetée', () => {
  eq(rm.parseRangeStrings(['300 - 100']), []);
});

test('parseRangeStrings: texte illisible rejeté', () => {
  eq(rm.parseRangeStrings(['abc']), []);
  eq(rm.parseRangeStrings([null]), []);
});

test('parseRangeStrings: entrée nulle', () => {
  eq(rm.parseRangeStrings(null), []);
});

test('rangesPercentExclusive: 0-1500 + 3000-4000 + 5000-7500 = 50 %', () => {
  assert.equal(rm.rangesPercentExclusive([[0, 1500], [3000, 4000], [5000, 7500]]), 50);
});

test('rangesPercentExclusive: chevauchement compté une fois', () => {
  assert.equal(rm.rangesPercentExclusive([[0, 5000], [2500, 7500]]), 75);
});

test('rangesPercentExclusive: rangs jointifs fusionnés', () => {
  assert.equal(rm.rangesPercentExclusive([[0, 1000], [1000, 2000]]), 20);
});

test('rangesPercentExclusive: rangs séparés non comblés', () => {
  assert.equal(rm.rangesPercentExclusive([[0, 1000], [1001, 2000]]), 19.99);
});

test('rangesPercentExclusive: vidé → 0', () => {
  assert.equal(rm.rangesPercentExclusive([]), 0);
  assert.equal(rm.rangesPercentExclusive(null), 0);
});

test('rangesPercentExclusive: échelle invalide → 0', () => {
  assert.equal(rm.rangesPercentExclusive([[0, 100]], 0), 0);
});

test('reconstructBucketRanges: moins de 3 points → null', () => {
  assert.equal(rm.reconstructBucketRanges([1, 2]), null);
  assert.equal(rm.reconstructBucketRanges([]), null);
  assert.equal(rm.reconstructBucketRanges(null), null);
});

test('reconstructBucketRanges: trois points produisent un modèle indicatif', () => {
  const r = rm.reconstructBucketRanges([0, 10, 20]);
  assert.equal(r.status, 'indicative');
  assert.equal(r.model, 'order_statistics');
  assert.equal(r.m, 3);
  assert.ok(r.ranges.length >= 1);
});

test('reconstructBucketRanges: déduplique les positions', () => {
  const r = rm.reconstructBucketRanges([0, 0, 0, 100, 200]);
  assert.equal(r.m, 3);
});

test('reconstructBucketRanges: pourcentage borné à 100', () => {
  const r = rm.reconstructBucketRanges(Array.from({ length: 200 }, (_, i) => i * 10));
  assert.ok(r.pct <= 100);
});

test('reconstructBucketRanges: un cluster isolé ne disparaît pas', () => {
  const pts = [0, 1, 2, 3, 4, 5000];
  const r = rm.reconstructBucketRanges(pts);
  assert.ok(r.ranges.some(([a, b]) => a <= 5000 && b > 5000));
});

test('DEFAULT_SCALE: 10000', () => {
  assert.equal(rm.DEFAULT_SCALE, 10000);
});
