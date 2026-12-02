'use strict';

/**
 * Fausses alertes strings : « supprimées » puis « ajoutées » au run suivant.
 *
 * Repro : l'extraction canary est partiellement instable (chunk chargé à la
 * demande, locale en retard). Une clé manquait d'UN extract, était annoncée
 * supprimée, puis réapparaissait et était annoncée ajoutée — deux messages
 * pour aucun changement réel.
 *
 * Correctif : une suppression strings doit être confirmée par DEUX extracts
 * consécutifs sans la clé (`confirmRemovals` + `pendingRemovals`).
 * Les vraies suppressions restent annoncées (une fois confirmées), et une clé
 * réellement supprimée puis revenue reste annoncée « ajoutée ».
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { computeMapDiff, MIN_STRINGS_FOR_DIFF } = require('../src/index');

function map(n, prefix = 'k') {
  const o = {};
  for (let i = 0; i < n; i++) o[`${prefix}${i}`] = `v${i}`;
  return o;
}

/**
 * Rejoue la boucle de src/index.js : baseline = extract publié, mutation des
 * clés connues après notification, persistance des candidates.
 */
function makeRun() {
  const state = { baseline: {}, known: new Set(), pending: {} };
  return {
    state,
    run(extract) {
      const diff = computeMapDiff(state.baseline, extract, {
        known: state.known,
        confirmRemovals: true,
        pendingRemovals: state.pending,
      });
      for (const k of Object.keys(diff.added)) state.known.add(k);
      for (const k of Object.keys(diff.removed)) state.known.delete(k);
      state.pending = diff.pendingRemovals || {};
      state.baseline = extract;
      return {
        added: Object.keys(diff.added),
        removed: Object.keys(diff.removed),
        modified: Object.keys(diff.modified),
      };
    },
  };
}

// --- Repro « avant » : le bug tel qu'il se produisait -----------------------

test('AVANT (sans confirmation) : un flap produit « supprimée » puis « ajoutée »', () => {
  const full = map(1000);
  const flaky = { ...full };
  delete flaky.k7;

  const known = new Set(Object.keys(full));
  const d1 = computeMapDiff(full, flaky, { known }); // extract incomplet
  assert.deepEqual(Object.keys(d1.removed), ['k7']); // fausse suppression
  for (const k of Object.keys(d1.removed)) known.delete(k);

  const d2 = computeMapDiff(flaky, full, { known }); // clé revenue
  assert.deepEqual(Object.keys(d2.added), ['k7']); // fausse addition
});

// --- Après correctif -------------------------------------------------------

test('APRÈS : un flap sur un build ne produit AUCUNE alerte', () => {
  const full = map(1000);
  const flaky = { ...full };
  delete flaky.k7;

  const sim = makeRun();
  sim.state.baseline = full;
  sim.state.known = new Set(Object.keys(full));

  const r1 = sim.run(flaky); // extract 1 sans k7
  assert.deepEqual(r1.removed, []);
  assert.deepEqual(r1.added, []);
  assert.deepEqual(Object.keys(sim.state.pending), ['k7']);

  const r2 = sim.run(full); // k7 revenue : flap
  assert.deepEqual(r2.added, []); // pas de fausse « ajoutée »
  assert.deepEqual(r2.removed, []);
  assert.deepEqual(Object.keys(sim.state.pending), []);
});

test('APRÈS : plusieurs flaps consécutifs ne produisent jamais d\'alerte', () => {
  const full = map(600);
  const without = { ...full };
  delete without.k3;

  const sim = makeRun();
  sim.state.baseline = full;
  sim.state.known = new Set(Object.keys(full));

  const seen = [];
  for (let i = 0; i < 8; i++) {
    const r = sim.run(i % 2 === 0 ? without : full);
    seen.push(...r.added, ...r.removed);
  }
  assert.deepEqual(seen, []);
  assert.deepEqual(Object.keys(sim.state.pending), []);
});

test('APRÈS : une vraie suppression est annoncée au 2e extract confirmant', () => {
  const full = map(1000);
  const gone = { ...full };
  delete gone.k42;

  const sim = makeRun();
  sim.state.baseline = full;
  sim.state.known = new Set(Object.keys(full));

  const r1 = sim.run(gone);
  assert.deepEqual(r1.removed, []); // 1 seul extract → on attend
  assert.ok(sim.state.known.has('k42'));

  const r2 = sim.run(gone); // toujours absente → confirmée
  assert.deepEqual(r2.removed, ['k42']);
  assert.ok(!sim.state.known.has('k42'));

  const r3 = sim.run(full); // une VRAIE réapparition reste annoncée
  assert.deepEqual(r3.added, ['k42']);
});

test('APRÈS : suppression réelle sur un gros lot (dans les bornes de ratio)', () => {
  const full = map(1000);
  const gone = { ...full };
  for (let i = 0; i < 100; i++) delete gone[`k${i}`]; // 900/1000 = 0.9
  const sim = makeRun();
  sim.state.baseline = full;
  sim.state.known = new Set(Object.keys(full));

  assert.deepEqual(sim.run(gone).removed, []);
  assert.equal(sim.run(gone).removed.length, 100);
});

test('APRÈS : un extract au ratio non fiable ne confirme ni n\'oublie rien', () => {
  const full = map(1000);
  const partial = map(500); // ratio 0.5 → suppressions non fiables
  delete partial.k1;

  // Extract partiel : k1 toujours absente mais l'extract n'est pas fiable.
  const d1 = computeMapDiff(full, partial, {
    known: new Set(Object.keys(full)),
    confirmRemovals: true,
    pendingRemovals: { k1: 'v1' },
  });
  assert.deepEqual(d1.removed, {});
  assert.deepEqual(Object.keys(d1.pendingRemovals), ['k1']); // candidate conservée

  // Extract complet suivant : k1 toujours absente → confirmée une seule fois.
  const full2 = { ...full };
  delete full2.k1;
  const d2 = computeMapDiff(full, full2, {
    known: new Set(Object.keys(full)),
    confirmRemovals: true,
    pendingRemovals: d1.pendingRemovals,
  });
  assert.deepEqual(Object.keys(d2.removed), ['k1']);
  assert.deepEqual(Object.keys(d2.pendingRemovals), []);
});

test('APRÈS : le plafond de suppressions ne perd pas les candidates', () => {
  const full = map(1000);
  const gone = map(960); // 40 suppressions confirmables, ratio 0.96
  const sim = makeRun();
  sim.state.baseline = full;
  sim.state.known = new Set(Object.keys(full));

  // Run 1 : 40 candidates, rien d'annoncé.
  assert.deepEqual(sim.run(gone).removed, []);
  assert.equal(Object.keys(sim.state.pending).length, 40);

  // Run 2 : 40 confirmations mais plafond à 5 → rien annoncé, 40 conservées.
  const d = computeMapDiff(gone, gone, {
    known: sim.state.known,
    confirmRemovals: true,
    pendingRemovals: sim.state.pending,
    maxRemoved: 5,
  });
  assert.equal(Object.keys(d.removed).length, 0);
  assert.equal(Object.keys(d.pendingRemovals).length, 40);
});

test('APRÈS : pending malformé (tableau / null / chaîne) est ignoré sans crash', () => {
  const full = map(1000);
  const flaky = { ...full };
  delete flaky.k9;
  for (const pending of [[], null, 'x', 0, undefined]) {
    const d = computeMapDiff(full, flaky, {
      known: new Set(),
      confirmRemovals: true,
      pendingRemovals: pending,
    });
    // Aucun historique exploitable → candidate, jamais une suppression sèche.
    assert.deepEqual(d.removed, {});
    assert.deepEqual(Object.keys(d.pendingRemovals), ['k9']);
  }
});

test('APRÈS : le plafond de candidates garde la mémoire bornée', () => {
  const full = map(1000);
  const gone = map(800); // 200 absentes, ratio 0.8 → candidates fiables
  const d = computeMapDiff(full, gone, {
    known: new Set(),
    confirmRemovals: true,
    pendingRemovals: {},
    maxPending: 10,
  });
  assert.equal(Object.keys(d.pendingRemovals).length, 10);
});

test('les ajouts et modifications strings restent annoncés normalement', () => {
  const full = map(1000);
  const next = { ...full, nouveau: 'v' };
  next.k5 = 'changed';

  const sim = makeRun();
  sim.state.baseline = full;
  sim.state.known = new Set(Object.keys(full));
  const r = sim.run(next);
  assert.deepEqual(r.added, ['nouveau']);
  assert.deepEqual(r.modified, ['k5']);
  assert.deepEqual(r.removed, []);
});

test('sans confirmRemovals, le comportement historique est inchangé (routes)', () => {
  const full = map(300, 'route');
  const next = map(290, 'route');
  const d = computeMapDiff(full, next);
  assert.equal(Object.keys(d.removed).length, 10);
  assert.equal(d.pendingRemovals, undefined);
});

test('le seuil de diff strings reste celui utilisé par src/index.js', () => {
  assert.ok(MIN_STRINGS_FOR_DIFF >= 200);
});
