'use strict';
// Rollouts maison : on simule des rollouts dont le vrai pourcentage est connu,
// et on vérifie que la mesure, la détection et les messages sont justes.
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const path = require('path');
const fs = require('fs-extra');
const P = require('../src/lib/position_bounds');
const { murmur3 } = require('../src/lib/murmur3');
const { processSamples } = require('../src/user_rollout_positions');
const { measure, compare, markBucket, carry } = require('../src/lib/own_measure');
const { createCollector, suspicion } = require('../src/lib/own_collector');
const own = require('../src/own_rollouts');
const gist = require('../src/gist_user_rollouts');
const { probeGuild, TRACKERS, ALL_FILES } = require('../src/rollouts_fast');

const NAME = '2026-12_demo_maison';
const HASH = murmur3(NAME);
function rng(seed) { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; }
const posOf = (id, name = NAME) => murmur3(`${name}:${id}`) % 10000;

/** Visiteurs anonymes face à un rollout { variante: [[début, fin[, …] }. */
function visitors(plan, n, seed, revision = 1) {
  const r = rng(seed);
  return Array.from({ length: n }, () => {
    const id = String(1500000000000000000n + BigInt(Math.floor(r() * 1e15)));
    const pos = posOf(id);
    const hit = Object.entries(plan).find(([, rs]) => rs.some(([a, b]) => pos >= a && pos < b));
    return { id, assignments: hit ? [[HASH, revision, Number(hit[0]), -1, 0, pos, 0, 0]] : [] };
  });
}
const learn = (prev, samples) => processSamples(prev, samples, [NAME]);

test('mesure : la vraie valeur est toujours dans l’intervalle, et l’estimation s’affine', () => {
  const plans = [
    [{ 1: [[0, 500]] }, 5], [{ 1: [[0, 1000]] }, 10], [{ 1: [[0, 2500]] }, 25], [{ 1: [[9500, 10000]] }, 5],
    [{ 1: [[0, 5000]] }, 50], [{ 1: [[0, 10000]] }, 100], [{ 1: [[2000, 3500], [6000, 7000]] }, 25],
    [{ 1: [[0, 100]] }, 1], [{ 1: [[0, 7300]] }, 73],
  ];
  for (const [plan, truth] of plans) {
    for (const seed of [1, 2, 3]) {
      const errors = [150, 600, 4000].map((n) => {
        const m = measure(learn({}, visitors(plan, n, seed)).state[NAME]);
        if (!m) return null; // 1 % : parfois personne dedans sur 150 visiteurs
        // Une plage de 1 % vue par un seul visiteur reste encadrée, plusieurs plages aussi.
        assert.ok(m.min <= truth + 0.011 && truth <= m.max + 0.011, `${truth} hors [${m.min}, ${m.max}] n=${n}`);
        assert.ok(m.min <= m.pct && m.pct <= m.max);
        return Math.abs(m.pct - truth);
      });
      assert.ok(errors[2] <= 0.1, `${truth} % : erreur ${errors[2]} après 4000 visiteurs`);
    }
  }
});

test('variantes : pourcentage et plages de chacune, témoin exclu du total', () => {
  const plan = { 0: [[0, 2000]], 1: [[2000, 4000]], 2: [[4000, 5000]] };
  const { state } = learn({}, visitors(plan, 5000, 7));
  const m = measure(state[NAME]);
  assert.deepEqual(m.variants.map((v) => [v.bucket, v.pct]), [[0, 20], [1, 20], [2, 10]]);
  assert.deepEqual(m.variants.map((v) => v.ranges), [[[0, 2000]], [[2000, 4000]], [[4000, 5000]]]);
  assert.equal(m.pct, 30);
  // l'information de variante survit à une relecture du fichier
  const again = learn(JSON.parse(JSON.stringify(state)), visitors(plan, 50, 8)).state;
  assert.equal(measure(again[NAME]).pct, 30);
});

test('variante : ancien état sans variante connue, valeurs aberrantes ignorées', () => {
  const s = P.emptyState(1);
  P.addPoint(s, 10, true);
  assert.equal(measure(s).variants[0].bucket, null);
  markBucket(s, 10, 'x');
  markBucket(s, 11, 3); // position inconnue : rien à marquer
  assert.equal(s.bucket, undefined);
  assert.deepEqual(carry({ bucket: 'x', vmap: 'court' }), {});
  assert.equal(measure(P.emptyState()), null);
});

test('plages déplacées SANS nouvelle révision : carte refaite, nouveau pourcentage', () => {
  const before = learn({}, visitors({ 1: [[0, 500]] }, 3000, 1)).state;
  const { state, diagnostics } = learn(before, visitors({ 1: [[0, 2500]] }, 400, 2));
  assert.equal(diagnostics[0].code, 'ranges_changed');
  assert.ok(Math.abs(measure(state[NAME]).pct - 25) < 1);
});

test('panne partielle de l’API : présences et absences mélangées → historique intact', () => {
  const before = learn({}, visitors({ 1: [[0, 10000]] }, 2000, 1)).state;
  const mixed = visitors({ 1: [[0, 10000]] }, 150, 2).map((s, i) => (i % 2 ? { ...s, assignments: [] } : s));
  const { state, diagnostics } = learn(before, mixed);
  assert.equal(diagnostics[0].code, 'inconsistent_batch');
  assert.equal(state[NAME].map, before[NAME].map);
});

test('comparaison : seul un intervalle disjoint est un changement', () => {
  const m = (pct, min, max, variants) => ({ pct, min, max, width: max - min, variants: variants || [{ bucket: 1, pct, min, max }] });
  assert.equal(compare(null, m(5, 5, 5)), 'new');
  assert.equal(compare({ ...m(5, 5, 5), retired: true }, m(5, 5, 5)), 'new');
  assert.equal(compare(m(5, 5, 5), m(5.5, 4.8, 6)), null);
  assert.equal(compare(m(5, 5, 5), m(10, 9.5, 10.4)), 'changed');
  const ab = (a, b) => m(20, 20, 20, [{ bucket: 1, pct: a, min: a, max: a }, { bucket: 2, pct: b, min: b, max: b }]);
  assert.equal(compare(ab(10, 10), ab(5, 15)), 'split');
  assert.equal(compare(ab(10, 10), ab(10, 10)), null);
});

async function bench() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'own-'));
  const sent = [];
  let up = true;
  const pass = (samples, now) => own.main({
    samples, now, titles: { [NAME]: 'Démo maison' },
    stateFile: path.join(dir, 'own.json'), positionsFile: path.join(dir, 'pos.json'),
    positions: { comparison: {}, knownNames: [NAME] },
    post: async (embeds) => { if (up) sent.push(...embeds); return up; },
  });
  return { pass, sent, dir, webhook: (v) => { up = v; } };
}
const EMOJI = /\p{Extended_Pictographic}/u;

test('bout en bout : silence au départ, montée annoncée une fois, webhook en panne retenté', async () => {
  const b = await bench();
  const T = 1.8e12;
  await b.pass(visitors({ 1: [[0, 500]] }, 2000, 1), T);
  await b.pass(visitors({ 1: [[0, 500]] }, 300, 2), T + 1e6);
  assert.equal(b.sent.length, 0);
  b.webhook(false);
  const failed = await b.pass(visitors({ 1: [[0, 1000]] }, 600, 3, 2), T + 2e6);
  assert.deepEqual([failed.ok, failed.changes, failed.delivered], [false, 1, 0]);
  b.webhook(true);
  await b.pass(visitors({ 1: [[0, 1000]] }, 300, 4, 2), T + 3e6);
  await b.pass(visitors({ 1: [[0, 1000]] }, 300, 5, 2), T + 4e6);
  assert.equal(b.sent.length, 1);
  const e = b.sent[0];
  assert.equal(e.title, 'Montée de rollout — Démo maison');
  assert.match(e.description, /\*\*10,00 %\*\* · avant 5,00 % \(\+5,00 pts\)/);
  assert.match(e.footer.text, /^Mesure maison/);
  assert.doesNotMatch(JSON.stringify(e), /gist|agnonotdev/i);
  assert.doesNotMatch(JSON.stringify(e), EMOJI);
});

test('bout en bout : trop peu de précision → on attend, puis nouveau rollout annoncé', async () => {
  const b = await bench();
  const T = 1.8e12;
  await b.pass(visitors({}, 50, 1), T);
  const wide = await b.pass(visitors({ 1: [[2000, 6000]] }, 40, 2), T + 1e5);
  assert.deepEqual([wide.pending, b.sent.length], [[NAME], 0]);
  await b.pass(visitors({ 1: [[2000, 6000]] }, 900, 3), T + 2e5);
  assert.equal(b.sent[0].title, 'Nouveau rollout — Démo maison');
  assert.match(b.sent[0].description, /\*\*40,00 %\*\*/);
});

test('bout en bout : absence passagère ignorée, arrêt durable annoncé une fois, retour signalé', async () => {
  const b = await bench();
  const T = 1.8e12;
  const MIN = 60000;
  const full = { 1: [[0, 5000]] };
  await b.pass(visitors(full, 2000, 1), T);
  await b.pass(visitors({}, 240, 2), T + 5 * MIN);
  await b.pass(visitors(full, 240, 3), T + 25 * MIN); // de retour : compteur remis à zéro
  await b.pass(visitors({}, 240, 4), T + 45 * MIN);
  await b.pass(visitors({}, 240, 5), T + 65 * MIN);
  assert.equal(b.sent.length, 0);
  await b.pass(visitors({}, 240, 6), T + 95 * MIN);
  await b.pass(visitors({}, 240, 7), T + 115 * MIN);
  assert.deepEqual(b.sent.map((e) => e.title), ['Rollout arrêté — Démo maison']);
  await b.pass(visitors(full, 240, 8), T + 135 * MIN);
  assert.equal(b.sent[1].title, 'Rollout de retour — Démo maison');
});

test('premier passage : une expérience déjà arrêtée est mémorisée sans message', async () => {
  const b = await bench();
  await fs.writeJson(path.join(b.dir, 'pos.json'), { experiments: learn({}, visitors({ 1: [[0, 5000]] }, 2000, 1)).state });
  await b.pass(visitors({}, 100, 2), 1.8e12);
  await b.pass(visitors({}, 100, 3), 1.8e12 + 1e8);
  assert.equal(b.sent.length, 0);
  const state = await own.readState(path.join(b.dir, 'own.json'));
  assert.equal(state.experiments[NAME].retired, true);
  assert.equal(own.ownedIds(state).size, 0); // le gist reprend la main
});

test('état illisible : erreur visible, jamais de remise à zéro silencieuse', async () => {
  const f = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'own-')), 'own.json');
  assert.equal(await own.readState(f), null);
  await fs.writeFile(f, '{');
  await assert.rejects(own.readState(f));
});

// ── Récolte ────────────────────────────────────────────────────────────────

test('soupçon : révision, montée, absence et nouveauté reconnues sur UN visiteur', () => {
  const states = learn({}, visitors({ 1: [[0, 5000]] }, 6000, 1)).state;
  const names = new Map([[HASH, NAME]]);
  const at = (inside) => visitors({ 1: [[0, 10000]] }, 300, 1).find((s) => (posOf(s.id) < 5000) === inside);
  const inn = at(true);
  const out = at(false);
  assert.equal(suspicion(inn, states, names), null);
  assert.equal(suspicion({ ...out, assignments: [] }, states, names), null);
  assert.equal(suspicion(out, states, names).why, 'montée');
  assert.equal(suspicion({ ...inn, assignments: [] }, states, names).why, 'absence');
  assert.equal(suspicion({ ...inn, assignments: [[HASH, 2, 1]] }, states, names).why, 'révision');
  assert.equal(suspicion(inn, {}, names).why, 'nouvelle');
  assert.equal(suspicion(inn, {}, new Map()), null); // hash inconnu : aucun nom à annoncer
});

function harness(results = []) {
  let t = 0;
  let states = learn({}, visitors({ 1: [[0, 5000]] }, 6000, 1)).state;
  const log = { bursts: 0, runs: [] };
  const c = createCollector({
    now: () => t, log: () => {},
    loadStates: async () => states, loadNames: async () => [NAME],
    burst: async () => { log.bursts++; return visitors({ 1: [[0, 10000]] }, 150, 50 + log.bursts, 2); },
    run: async (samples) => {
      log.runs.push(samples.length);
      const r = results.shift() || {};
      if (!r.failed && !r.keep) states = learn(states, samples).state;
      return r;
    },
  });
  return { c, log, tick: (ms) => { t += ms; } };
}

test('récolte : rien d’anormal → lots de 240, aucune requête en plus', async () => {
  const { c, log } = harness();
  for (const s of visitors({ 1: [[0, 5000]] }, 500, 1)) { await c.push(s); await c.idle(); }
  assert.deepEqual([log.bursts, log.runs], [0, [240, 240]]);
  await c.stop();
  assert.deepEqual(log.runs, [240, 240, 20]);
});

test('récolte : changement → une salve, échantillons d’avant écartés, puis calme', async () => {
  const { c, log, tick } = harness();
  for (const s of visitors({ 1: [[0, 5000]] }, 100, 1)) await c.push(s);
  for (const s of visitors({ 1: [[0, 10000]] }, 20, 9, 2)) { tick(5000); await c.push(s); await c.idle(); }
  assert.deepEqual([log.bursts, log.runs], [1, [151]]);
});

test('récolte : message non livré ou imprécis → nouvelles salves, en nombre limité', async () => {
  const { c, log, tick } = harness(Array.from({ length: 20 }, () => ({ failed: true })));
  for (const s of visitors({ 1: [[0, 10000]] }, 60, 9, 2)) { tick(5000); await c.push(s); await c.idle(); }
  assert.equal(log.bursts, 4);
});

// ── Branchement ────────────────────────────────────────────────────────────

test('sonde serveurs : l’affectation du visiteur anonyme est récupérée sans requête en plus', async () => {
  let calls = 0;
  const f = async () => { calls++; return { ok: true, json: async () => ({ fingerprint: '1586391440383021127.sig', assignments: [[HASH, 1, 1]], guild_experiments: [[1, null, 0, []]] }) }; };
  assert.deepEqual((await probeGuild(f)).sample, { id: '1586391440383021127', assignments: [[HASH, 1, 1]] });
  assert.equal(calls, 1);
});

test('un seul écrivain par fichier d’état, tous commités', () => {
  const files = Object.values(TRACKERS).flatMap((t) => t.files);
  assert.equal(new Set(files).size, files.length);
  for (const f of ['data/own_rollouts.json', 'data/user_rollout_positions.json']) assert.ok(ALL_FILES.includes(f));
  assert.equal(TRACKERS.user.post.some((s) => /positions/.test(s.script)), false);
  // commit-state.sh refuse un chemin absent et non suivi : l'état initial doit être versionné.
  for (const f of ALL_FILES) assert.ok(fs.existsSync(path.join(__dirname, '..', f)), f);
});

test('gist : une expérience mesurée par nous n’est plus annoncée par le gist', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'own-gist-'));
  const data = (hi) => [NAME, '2026-12-autre'].map((id) => ({ id, variants: [{ variant: 1, role: 'treatment', ranges: [`0 - ${hi}`] }] }));
  const sent = [];
  const run = (hi) => gist.main({
    quiet: true, minEntries: 1, ownIds: new Set([NAME]),
    stateFile: path.join(dir, 's.json'), reportFile: path.join(dir, 'r.md'),
    defs: new Map([[NAME, { type: 'user' }], ['2026-12-autre', { type: 'user' }]]),
    fetchGists: async () => ({ source: { gistId: 'g' }, data: data(hi), mirror: null }),
    postWebhook: async (embeds) => { sent.push(...embeds.map((e) => e.title)); return true; },
  });
  await run(500);
  await run(2500);
  await run(2500);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /2026-12-autre/);
  assert.equal((await fs.readJson(path.join(dir, 's.json'))).acknowledged[NAME].treatment.pct, 25);
});
