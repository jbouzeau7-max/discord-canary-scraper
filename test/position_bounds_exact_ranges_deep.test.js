'use strict';
// position_bounds + exact_ranges : cartes de positions, bornes, accord avec un
// gist, et reconstruction de plages exactes.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const pb = require('../src/lib/position_bounds');
const er = require('../src/lib/exact_ranges');

function mkState(points) {
  const st = pb.emptyState('rev-1');
  for (const [pos, isIn] of points) pb.addPoint(st, pos, isIn);
  return st;
}

test('position_bounds: SPACE vaut 10000', () => {
  assert.equal(pb.SPACE, 10000);
});

test('position_bounds: emptyState est vide et de bonne taille', () => {
  const st = pb.emptyState();
  assert.equal(st.map.length, 10000);
  assert.equal(st.points, 0);
  assert.equal(st.conflicts, 0);
  assert.equal(st.revision, null);
  assert.match(st.map, /^\.+$/);
});

test('position_bounds: emptyState conserve la révision', () => {
  assert.equal(pb.emptyState('abc').revision, 'abc');
});

test('position_bounds: normalize(null) produit un état vide', () => {
  const st = pb.normalize(null);
  assert.equal(st.map.length, 10000);
  assert.equal(st.points, 0);
});

test('position_bounds: normalize rejette une carte de mauvaise longueur', () => {
  assert.equal(pb.normalize({ map: '...' }).points, 0);
});

test('position_bounds: normalize rejette des caractères inconnus', () => {
  assert.equal(pb.normalize({ map: 'X'.repeat(10000) }).map, '.'.repeat(10000));
});

test('position_bounds: normalize assainit les compteurs', () => {
  const st = pb.normalize({ map: '.'.repeat(10000), points: -5, conflicts: 'x' });
  assert.equal(st.points, 0);
  assert.equal(st.conflicts, 0);
});

test('position_bounds: normalize conserve une carte valide', () => {
  const st = pb.normalize({ map: 'I'.repeat(10000), points: 3, conflicts: 2 });
  assert.equal(st.points, 3);
  assert.equal(st.conflicts, 2);
  assert.equal(st.map.length, 10000);
});

test('position_bounds: addPoint marque une position intérieure', () => {
  const st = mkState([[42, true]]);
  assert.equal(st.map[42], 'I');
  assert.equal(st.points, 1);
});

test('position_bounds: addPoint marque une position extérieure', () => {
  const st = mkState([[42, false]]);
  assert.equal(st.map[42], 'O');
  assert.equal(st.conflicts, 0);
});

test('position_bounds: addPoint compte les conflits', () => {
  const st = mkState([[42, true], [42, false]]);
  assert.equal(st.map[42], 'I');
  assert.equal(st.conflicts, 1);
  assert.equal(st.points, 2);
});

test('position_bounds: addPoint ignore une position hors espace', () => {
  const st = pb.emptyState();
  const before = st.points;
  assert.equal(pb.addPoint(st, 10000, true), st);
  assert.equal(pb.addPoint(st, -1, true), st);
  assert.equal(pb.addPoint(st, 1.5, true), st);
  assert.equal(st.points, before);
});

test('position_bounds: addPoint ignore un flag non booléen', () => {
  const st = pb.emptyState();
  assert.equal(pb.addPoint(st, 10, 'yes'), st);
  assert.equal(st.points, 0);
});

test('position_bounds: addPoint sur état null ne jette pas', () => {
  assert.equal(pb.addPoint(null, 10, true), null);
  assert.equal(pb.addPoint(undefined, 10, true), undefined);
});

test('position_bounds: addPoint répare des compteurs corrompus', () => {
  const st = pb.emptyState();
  st.points = -3;
  st.conflicts = NaN;
  pb.addPoint(st, 1, true);
  assert.equal(st.points, 1);
  assert.equal(st.conflicts, 0);
});

test('position_bounds: knownPoints renvoie les positions observées', () => {
  const st = mkState([[3, true], [7, false]]);
  assert.deepEqual(pb.knownPoints(st), [[3, true], [7, false]]);
});

test('position_bounds: knownPoints sur état invalide renvoie []', () => {
  assert.deepEqual(pb.knownPoints(null), []);
  assert.deepEqual(pb.knownPoints({ map: 'nope' }), []);
});

test('position_bounds: runsOf regroupe les positions contiguës', () => {
  const st = mkState([[0, true], [1, true], [2, true], [5, false]]);
  assert.deepEqual(pb.runsOf(st), [
    { in: true, lo: 0, hi: 2, n: 3 },
    { in: false, lo: 5, hi: 5, n: 1 },
  ]);
});

test('position_bounds: runsOf sépare deux labels alternés', () => {
  const st = mkState([[0, true], [1, false], [2, true]]);
  assert.equal(pb.runsOf(st).length, 3);
});

test('position_bounds: bounds sans observation renvoie null', () => {
  assert.equal(pb.bounds(pb.emptyState()), null);
  assert.equal(pb.bounds(null), null);
});

test('position_bounds: bounds calcule les bornes d’un run initial', () => {
  const st = mkState([[0, true], [1, true], [2, true]]);
  const b = pb.bounds(st);
  assert.equal(b.minPct, 0.03);
  assert.equal(b.maxPct, 100);
  assert.equal(b.knownPositions, 3);
  assert.equal(b.inPositions, 3);
  assert.equal(b.outPositions, 0);
  assert.equal(b.runs, 1);
});

test('position_bounds: bounds est resserré par un run extérieur voisin', () => {
  const st = mkState([[0, true], [1, true], [5, false], [6, false]]);
  const b = pb.bounds(st);
  assert.equal(b.minPct, 0.02);
  assert.equal(b.maxPct, 0.05);
  assert.equal(b.estPct, 0.04);
  assert.equal(b.widthPoints, 0.03);
});

test('position_bounds: bounds sans position intérieure n’a pas d’estimation', () => {
  const st = mkState([[0, false]]);
  const b = pb.bounds(st);
  assert.equal(b.minPct, 0);
  assert.equal(b.maxPct, null);
  assert.equal(b.estPct, null);
  assert.equal(b.knownInPct, 0);
});

test('position_bounds: bounds relaie points et conflits', () => {
  const st = mkState([[0, true], [0, false]]);
  const b = pb.bounds(st);
  assert.equal(b.points, 2);
  assert.equal(b.conflicts, 1);
});

test('position_bounds: unionRanges fusionne les chevauchements', () => {
  assert.deepEqual(pb.unionRanges([[0, 5], [3, 8]]), [[0, 8]]);
});

test('position_bounds: unionRanges garde les trous', () => {
  assert.deepEqual(pb.unionRanges([[0, 5], [7, 8]]), [[0, 5], [7, 8]]);
});

test('position_bounds: unionRanges trie les entrées', () => {
  assert.deepEqual(pb.unionRanges([[50, 60], [0, 10]]), [[0, 10], [50, 60]]);
});

test('position_bounds: unionRanges écarte les entrées invalides', () => {
  assert.deepEqual(pb.unionRanges([[0, 0], [5, 2], ['a', 2], null]), []);
});

test('position_bounds: unionRanges plafonne à SPACE', () => {
  assert.deepEqual(pb.unionRanges([[9000, 99999]]), [[9000, 10000]]);
});

test('position_bounds: unionRanges sur non-tableau renvoie []', () => {
  assert.deepEqual(pb.unionRanges(null), []);
  assert.deepEqual(pb.unionRanges('x'), []);
});

test('position_bounds: agreement compte les positions cohérentes', () => {
  const st = mkState([[1, true], [2, true]]);
  const a = pb.agreement(st, [[0, 10]]);
  assert.equal(a.consistentPositions, 2);
  assert.equal(a.contradictingPositions, 0);
  assert.equal(a.gistPct, 0.1);
});

test('position_bounds: agreement compte les contradictions', () => {
  const st = mkState([[15, true]]);
  const a = pb.agreement(st, [[0, 10]]);
  assert.equal(a.contradictingPositions, 1);
  assert.deepEqual(a.examples, [[15, true]]);
});

test('position_bounds: agreement limite les exemples à trois', () => {
  const st = mkState([[15, true], [16, true], [17, true], [18, true]]);
  assert.equal(pb.agreement(st, [[0, 10]]).examples.length, 3);
});

test('position_bounds: agreement sans gist compte tout en contradiction', () => {
  const st = mkState([[1, true]]);
  const a = pb.agreement(st, []);
  assert.equal(a.consistentPositions, 0);
  assert.equal(a.contradictingPositions, 1);
  assert.equal(a.gistPct, 0);
});

// ── exact_ranges ───────────────────────────────────────────────────────────

test('exact_ranges: SNAP_STEPS est décroissant', () => {
  for (let i = 1; i < er.SNAP_STEPS.length; i++) {
    assert.ok(er.SNAP_STEPS[i] < er.SNAP_STEPS[i - 1]);
  }
});

test('snapBoundary: choisit une borne ronde au milieu', () => {
  assert.equal(er.snapBoundary(0, 1000), 1000);
});

test('snapBoundary: préfère 500 quand 1000 dépasse', () => {
  assert.equal(er.snapBoundary(0, 900), 500);
});

test('snapBoundary: descend jusqu’au pas de 250', () => {
  assert.equal(er.snapBoundary(1200, 1300), 1250);
});

test('snapBoundary: pas de 1 en dernier recours', () => {
  assert.equal(er.snapBoundary(1002, 1004), 1003);
});

test('snapBoundary: entrées non finies renvoient la borne haute', () => {
  assert.equal(er.snapBoundary(NaN, 500), 500);
  assert.equal(er.snapBoundary(0, Infinity), Infinity);
});

test('snapBoundary: reste dans l’intervalle admissible', () => {
  for (const [lo, hi] of [[0, 7], [13, 20], [9990, 10000], [40, 41]]) {
    const b = er.snapBoundary(lo, hi);
    assert.ok(b > lo && b <= hi, `${b} hors de ]${lo}, ${hi}]`);
  }
});

test('snapBoundary: ne boucle pas sur des bornes énormes', () => {
  const t0 = process.hrtime.bigint();
  const b = er.snapBoundary(0, 1e9);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  assert.ok(b > 0);
  assert.ok(ms < 50, `trop lent: ${ms} ms`);
});

function labelled(n, splitAt, scale = 10000) {
  const pts = [];
  for (let i = 0; i < n; i++) {
    const pos = Math.floor((i * scale) / n);
    pts.push({ pos, label: pos < splitAt ? 0 : -99 });
  }
  return pts;
}

test('inferExactRanges: moins de 20 points → null', () => {
  assert.equal(er.inferExactRanges(labelled(19, 5000)), null);
});

test('inferExactRanges: entrée non tableau → null', () => {
  assert.equal(er.inferExactRanges(null), null);
  assert.equal(er.inferExactRanges('x'), null);
});

test('inferExactRanges: deux labels, borne à 5000', () => {
  const r = er.inferExactRanges(labelled(100, 5000));
  assert.equal(r.ok, true);
  assert.equal(r.runs, 2);
  assert.equal(r.conflicts, 0);
  assert.equal(r.isolated, 0);
  assert.equal(r.pct['0'], 50);
  assert.equal(r.pct['-99'], 50);
});

test('inferExactRanges: premier label commence à 0', () => {
  const r = er.inferExactRanges(labelled(100, 2000));
  assert.equal(r.ranges['0'][0][0], 0);
});

test('inferExactRanges: dernier label finit à l’échelle', () => {
  const r = er.inferExactRanges(labelled(100, 2000));
  const last = r.ranges['-99'][r.ranges['-99'].length - 1];
  assert.equal(last[1], 10000);
});

test('inferExactRanges: incertitude bornée par les points encadrants', () => {
  const r = er.inferExactRanges(labelled(100, 5000));
  assert.ok(r.uncertainty['0'] >= 0);
  assert.ok(r.uncertainty['-99'] >= 0);
});

test('inferExactRanges: points hors échelle ignorés', () => {
  const pts = labelled(100, 5000).concat([{ pos: 10000, label: 0 }, { pos: -1, label: 0 }]);
  const r = er.inferExactRanges(pts);
  assert.equal(r.distinctPositions <= 100, true);
});

test('inferExactRanges: labels non numériques ignorés', () => {
  const pts = labelled(100, 5000).map((p, i) => (i === 0 ? { pos: p.pos, label: 'abc' } : p));
  const r = er.inferExactRanges(pts);
  assert.ok(r === null || r.points <= 99);
});

test('inferExactRanges: collision même position / label différent = conflit', () => {
  const pts = labelled(100, 5000).concat([
    { pos: 0, label: 7 },
  ]);
  const r = er.inferExactRanges(pts);
  assert.equal(r.conflicts, 1);
  assert.equal(r.ok, false);
});

test('inferExactRanges: premier point dupliqué identique non conflictuel', () => {
  const pts = labelled(100, 5000).concat([{ pos: 0, label: 0 }]);
  const r = er.inferExactRanges(pts);
  assert.equal(r.conflicts, 0);
});

test('inferExactRanges: run isolé entre deux runs du même label = incohérent', () => {
  const pts = labelled(100, 5000).map((p) =>
    p.pos === 2500 ? { pos: 2500, label: 3 } : p,
  );
  const r = er.inferExactRanges(pts);
  assert.equal(r.isolated, 1);
  assert.equal(r.ok, false);
});

test('inferExactRanges: maxRuns trop bas invalide le modèle', () => {
  const r = er.inferExactRanges(labelled(100, 5000), 10000, { maxRuns: 1 });
  assert.equal(r.ok, false);
});

test('inferExactRanges: les pourcentages somment à 100', () => {
  const r = er.inferExactRanges(labelled(100, 5000));
  const total = Object.values(r.pct).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(total - 100) < 1e-6, `total ${total}`);
});

test('inferExactRanges: plages triées et adjacentes', () => {
  const r = er.inferExactRanges(labelled(100, 5000));
  const all = Object.values(r.ranges).flat().sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < all.length; i++) {
    assert.ok(all[i][0] >= all[i - 1][1], 'les plages doivent être adjacentes sans recouvrement');
  }
});

test('inferExactRanges: premier label reçu en premier', () => {
  const r = er.inferExactRanges(labelled(100, 5000));
  assert.deepEqual(Object.keys(r.ranges), ['0', '-99']);
});

test('inferExactRanges: points compte les entrées valides', () => {
  const r = er.inferExactRanges(labelled(100, 5000));
  assert.equal(r.points, 100);
});
