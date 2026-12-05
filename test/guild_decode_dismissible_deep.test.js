'use strict';
// Décodage des expériences serveur + suivi du contenu « dismissible ».
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs-extra');
const os = require('os');
const path = require('path');
const g = require('../src/lib/guild_decode');
const dc = require('../src/lib/dismissible_content');

test('guild_decode: murmur3 est déterministe', () => {
  assert.equal(g.murmur3('2024-01-test'), g.murmur3('2024-01-test'));
});

test('guild_decode: murmur3 dépend de la chaîne', () => {
  assert.notEqual(g.murmur3('a'), g.murmur3('b'));
});

test('intervalsToPct: plage simple = 50 %', () => {
  assert.equal(g.intervalsToPct([[0, 5000]]), 50);
});

test('intervalsToPct: deux plages additionnées', () => {
  assert.equal(g.intervalsToPct([[0, 1000], [2000, 3000]]), 20);
});

test('intervalsToPct: objets {start,end}', () => {
  assert.equal(g.intervalsToPct([{ start: 0, end: 2500 }]), 25);
});

test('intervalsToPct: objets {s,e}', () => {
  assert.equal(g.intervalsToPct([{ s: 0, e: 1000 }]), 10);
});

test('intervalsToPct: chevauchement compté une fois', () => {
  assert.equal(g.intervalsToPct([[0, 5000], [2500, 7500]]), 75);
});

test('intervalsToPct: borne hors espace plafonnée', () => {
  assert.equal(g.intervalsToPct([[9500, 20000]]), 5);
});

test('intervalsToPct: borne négative ramenée à 0', () => {
  assert.equal(g.intervalsToPct([[-500, 1000]]), 10);
});

test('intervalsToPct: plage vide ignorée', () => {
  assert.equal(g.intervalsToPct([[1000, 1000]]), 0);
});

test('intervalsToPct: entrée vide ou non tableau', () => {
  assert.equal(g.intervalsToPct([]), 0);
  assert.equal(g.intervalsToPct(null), 0);
});

test('intervalsToPct: total plafonné à 100', () => {
  assert.equal(g.intervalsToPct([[0, 10000], [0, 10000]]), 100);
});

test('parsePopulation: labels None / Control / Treatment', () => {
  const pop = g.parsePopulation([
    [
      [-1, [[0, 1000]]],
      [0, [[1000, 2000]]],
      [2, [[2000, 3000]]],
    ],
    [],
  ]);
  assert.deepEqual(pop.treatments.map((t) => t.label), ['None', 'Control', 'Treatment 2']);
});

test('parsePopulation: pourcentages par bucket', () => {
  const pop = g.parsePopulation([[[1, [[0, 2500]]]], []]);
  assert.equal(pop.treatments[0].pct, 25);
});

test('parsePopulation: buckets indexés par identifiant', () => {
  const pop = g.parsePopulation([[[7, [[0, 100]]]], []]);
  assert.deepEqual(pop.buckets['7'].rollout, [{ start: 0, end: 100 }]);
});

test('parsePopulation: trie les traitements par bucket', () => {
  const pop = g.parsePopulation([[[5, [[0, 10]]], [1, [[10, 20]]]], []]);
  assert.deepEqual(pop.treatments.map((t) => t.bucket), [1, 5]);
});

test('parsePopulation: population non tableau', () => {
  assert.deepEqual(g.parsePopulation(null), { buckets: {}, filters: [], treatments: [] });
});

test('parsePopulation: bucket non tableau ignoré', () => {
  const pop = g.parsePopulation([['oops'], []]);
  assert.equal(pop.treatments.length, 0);
});

test('parsePopulation: filtre de plateforme résumé', () => {
  const pop = g.parsePopulation([[], [[0, null]]].map((x, i) => (i === 1 ? [[1604612045, []]] : x)));
  assert.equal(Array.isArray(pop.filters), true);
});

test('parsePopulation: filtre non tableau ignoré', () => {
  const pop = g.parsePopulation([[], ['x', 42, null]]);
  assert.equal(pop.filters.length, 0);
});

test('parsePopulation: filter[1] scalaire ne jette pas', () => {
  const pop = g.parsePopulation([[], [[1604612045, 'scalar']]]);
  assert.equal(pop.filters.length, 1);
  assert.equal(pop.filters[0].type, 'guild_has_feature');
});

test('parsePopulation: type de filtre inconnu étiqueté', () => {
  const pop = g.parsePopulation([[], [[123, []]]]);
  assert.equal(pop.filters[0].type, 'unknown_filter');
});

test('parsePopulation: plateformes extraites du filtre', () => {
  const pop = g.parsePopulation([[], [[1604612045, [['android', 'ios']]]]]);
  assert.deepEqual(pop.filters[0].platforms, ['android', 'ios']);
});

test('parsePopulation: résumé d’IDs de serveurs tronqué à cinq', () => {
  const ids = Array.from({ length: 8 }, (_, i) => String(i));
  const pop = g.parsePopulation([[], [[3013771838, [[3013771838, ids]]]]]);
  assert.match(pop.filters[0].summary, /^Guild IDs: /);
  assert.equal(pop.filters[0].guild_ids.length, 8);
});

test('decodeGuildExperiment: tuple trop court → null', () => {
  assert.equal(g.decodeGuildExperiment([1, 2, 3], new Map()), null);
  assert.equal(g.decodeGuildExperiment(null, new Map()), null);
});

test('decodeGuildExperiment: identifiant depuis la clé', () => {
  const r = g.decodeGuildExperiment([1, '2024-05-test', 3, [], [], []], null);
  assert.equal(r.id, '2024-05-test');
  assert.equal(r.title, '05 Test');
});

test('decodeGuildExperiment: identifiant depuis la hashmap (numérique)', () => {
  const map = new Map([[1234, '2025-01-via-hash']]);
  const r = g.decodeGuildExperiment([1234, null, 1, [], [], []], map);
  assert.equal(r.id, '2025-01-via-hash');
});

test('decodeGuildExperiment: identifiant depuis la hashmap (chaîne)', () => {
  const map = new Map([['1234', '2025-01-via-string']]);
  const r = g.decodeGuildExperiment([1234, null, 1, [], [], []], map);
  assert.equal(r.id, '2025-01-via-string');
});

test('decodeGuildExperiment: identifiant depuis un objet simple', () => {
  const r = g.decodeGuildExperiment([99, null, 1, [], [], []], { 99: '2025-02-obj' });
  assert.equal(r.id, '2025-02-obj');
});

test('decodeGuildExperiment: sans correspondance, hash conservé', () => {
  const r = g.decodeGuildExperiment([4242, null, 1, [], [], []], null);
  assert.equal(r.id, 'hash:4242');
  assert.equal(r.title, 'hash:4242');
});

test('decodeGuildExperiment: clé vide ignorée', () => {
  const r = g.decodeGuildExperiment([7, '   ', 1, [], [], []], null);
  assert.equal(r.id, 'hash:7');
});

test('decodeGuildExperiment: populations non tableau tolérées', () => {
  const r = g.decodeGuildExperiment([7, 'x', 1, 'nope', 'nope', 'nope'], null);
  assert.equal(r.populationCount, 0);
  assert.deepEqual(r.treatments, []);
});

test('decodeGuildExperiment: pourcentages fusionnés entre populations', () => {
  const r = g.decodeGuildExperiment(
    [7, 'id', 1, [[[[1, [[0, 2000]]]], []]], [], []],
    null,
  );
  assert.equal(r.treatments[0].pct, 20);
});

test('decodeGuildExperiment: overrides par objet', () => {
  const r = g.decodeGuildExperiment([7, 'id', 1, [], [{ b: 1, k: [10, 20] }], []], null);
  assert.equal(r.overrides['1'][1], 20);
  assert.equal(r.overrideIdCount, 2);
});

test('decodeGuildExperiment: overrides par paire', () => {
  const r = g.decodeGuildExperiment([7, 'id', 1, [], [[2, [10]]], []], null);
  assert.equal(r.overrideIdCount, 1);
});

test('decodeGuildExperiment: override __proto__ conservé', () => {
  const r = g.decodeGuildExperiment([7, 'id', 1, [], [{ b: '__proto__', k: [1, 2, 3] }], []], null);
  assert.equal(Object.prototype.hasOwnProperty.call(r.overrides, '__proto__'), true);
  assert.equal(r.overrideIdCount, 3);
});

test('decodeGuildExperiment: override invalide ignoré', () => {
  const r = g.decodeGuildExperiment([7, 'id', 1, [], [null, 'x', 5], []], null);
  assert.equal(r.overrideIdCount, 0);
});

test('decodeGuildExperiment: fingerprint stable pour même entrée', () => {
  const a = g.decodeGuildExperiment([7, 'id', 1, [[[[0, [[0, 1000]]]]], []], [], []], null);
  const b = g.decodeGuildExperiment([7, 'id', 1, [[[[0, [[0, 1000]]]]], []], [], []], null);
  assert.equal(a.fingerprint, b.fingerprint);
});

test('decodeGuildExperiment: fingerprint change avec la révision', () => {
  const a = g.decodeGuildExperiment([7, 'id', 1, [], [], []], null);
  const b = g.decodeGuildExperiment([7, 'id', 2, [], [], []], null);
  assert.notEqual(a.fingerprint, b.fingerprint);
});

test('decodeGuildExperiment: recent pour un identifiant post-2024', () => {
  assert.equal(g.decodeGuildExperiment([7, '2024-01-x', 1, [], [], []], null).recent, true);
  assert.equal(g.decodeGuildExperiment([7, '2019-01-x', 1, [], [], []], null).recent, false);
});

test('decodeGuildExperiment: type et source', () => {
  const r = g.decodeGuildExperiment([7, 'id', 1, [], [], []], null);
  assert.equal(r.type, 'guild');
  assert.equal(r.source, 'discord');
});

test('decodeGuildExperiment: hash numérique', () => {
  assert.equal(g.decodeGuildExperiment(['55', 'id', 1, [], [], []], null).hash, 55);
});

test('buildHashMapFromIds: indexe numériquement et en chaîne', () => {
  const map = g.buildHashMapFromIds(['2024-01-a']);
  const h = g.murmur3('2024-01-a');
  assert.equal(map.get(h), '2024-01-a');
  assert.equal(map.get(String(h)), '2024-01-a');
});

test('buildHashMapFromIds: ignore les identifiants hash: et non-chaînes', () => {
  const map = g.buildHashMapFromIds(['hash:123', 42, null, '']);
  assert.equal(map.size, 0);
});

test('buildHashMapFromIds: liste nulle', () => {
  assert.equal(g.buildHashMapFromIds(null).size, 0);
});

// ── dismissible_content ────────────────────────────────────────────────────

test('diffDismissible: ajout détecté', () => {
  const d = dc.diffDismissible({ A: 1 }, {});
  assert.deepEqual(d.added, { A: 1 });
});

test('diffDismissible: suppression détectée', () => {
  const d = dc.diffDismissible({}, { A: 1 });
  assert.deepEqual(d.removed, { A: 1 });
});

test('diffDismissible: modification détectée', () => {
  const d = dc.diffDismissible({ A: 2 }, { A: 1 });
  assert.deepEqual(d.modified, { A: { from: 1, to: 2 } });
});

test('diffDismissible: valeurs numériques équivalentes non modifiées', () => {
  const d = dc.diffDismissible({ A: '2' }, { A: 2 });
  assert.equal(Object.keys(d.modified).length, 0);
});

test('diffDismissible: clé __proto__ traitée comme une donnée', () => {
  const d = dc.diffDismissible(JSON.parse('{"__proto__":1}'), {});
  assert.equal(Object.prototype.hasOwnProperty.call(d.added, '__proto__'), true);
});

test('diffDismissible: entrées nulles', () => {
  const d = dc.diffDismissible(null, null);
  assert.deepEqual(d, { added: {}, removed: {}, modified: {} });
});

test('extractDismissibleContent: entrée vide → 0', () => {
  assert.equal(dc.extractDismissibleContent('', {}), 0);
  assert.equal(dc.extractDismissibleContent(null, {}), 0);
});

test('extractDismissibleContent: sortie déjà remplie → 0', () => {
  assert.equal(dc.extractDismissibleContent('x', { A: 1 }), 0);
});

test('extractDismissibleContent: enum complet extrait', () => {
  const members = Array.from({ length: 11 }, (_, i) => `i[i.M${i}=${i + 2}]="M${i}"`).join(',');
  const src = `x=(i={})[i.DISMISSIBLE_CONTENT_UNSPECIFIED=0]="DISMISSIBLE_CONTENT_UNSPECIFIED",${members});`;
  const out = {};
  const n = dc.extractDismissibleContent(src, out);
  assert.ok(n >= 10, `membres extraits: ${n}`);
  assert.equal(out.M0, 2);
  assert.equal('DISMISSIBLE_CONTENT_UNSPECIFIED' in out, false);
});

test('extractDismissibleContent: enum incomplet ignoré', () => {
  const members = Array.from({ length: 11 }, (_, i) => `i[i.M${i}=${i + 2}]="M${i}"`).join(',');
  const src = `x=(i={})[i.DISMISSIBLE_CONTENT_UNSPECIFIED=0]="DISMISSIBLE_CONTENT_UNSPECIFIED",${members}`;
  const out = {};
  assert.equal(dc.extractDismissibleContent(src, out), 0);
  assert.deepEqual(out, {});
});

test('extractDismissibleContent: enum trop court ignoré', () => {
  const src = '(i={})[i.DISMISSIBLE_CONTENT_UNSPECIFIED=0]="X",i[i.A=1]="A");';
  const out = {};
  assert.equal(dc.extractDismissibleContent(src, out), 0);
});

test('loadState: fichier absent → data vide', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-state-'));
  assert.deepEqual(await dc.loadState(dir), { data: {} });
  await fs.remove(dir);
});

test('loadState: JSON corrompu → data vide', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-state-'));
  await fs.writeFile(path.join(dir, 'dismissible_content.json'), '{oops');
  assert.deepEqual((await dc.loadState(dir)).data, {});
  await fs.remove(dir);
});

test('loadState: tableau racine refusé', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-state-'));
  await fs.writeJson(path.join(dir, 'dismissible_content.json'), [1, 2]);
  assert.deepEqual((await dc.loadState(dir)).data, {});
  await fs.remove(dir);
});

test('saveState puis loadState: aller-retour', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-state-'));
  await dc.saveState(dir, { A: 1, B: 2 }, 1234);
  const st = await dc.loadState(dir);
  assert.deepEqual(st.data, { A: 1, B: 2 });
  assert.equal(st.buildNumber, '1234');
  await fs.remove(dir);
});

test('saveState: données non objet remplacées par {}', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-state-'));
  await dc.saveState(dir, 'x', null);
  const raw = await fs.readJson(path.join(dir, 'dismissible_content.json'));
  assert.deepEqual(raw.data, {});
  assert.equal(raw.count, 0);
  await fs.remove(dir);
});

test('processDismissibleContent: moins de 10 entrées → ignoré', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-proc-'));
  const r = await dc.processDismissibleContent({ dataDir: dir, current: { A: 1 } });
  assert.equal(r.notified, false);
  assert.equal(r.count, 1);
  await fs.remove(dir);
});

test('processDismissibleContent: premier passage = seed sans notification', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-proc-'));
  const current = Object.fromEntries(Array.from({ length: 12 }, (_, i) => ['K' + i, i]));
  const r = await dc.processDismissibleContent({ dataDir: dir, current, isSeed: true });
  assert.equal(r.notified, false);
  assert.equal((await dc.loadState(dir)).data.K0, 0);
  await fs.remove(dir);
});

test('processDismissibleContent: retrait massif ignoré', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-proc-'));
  const prev = Object.fromEntries(Array.from({ length: 40 }, (_, i) => ['K' + i, i]));
  await dc.saveState(dir, prev, 1);
  const current = Object.fromEntries(Array.from({ length: 12 }, (_, i) => ['K' + i, i]));
  const r = await dc.processDismissibleContent({ dataDir: dir, current, buildNumber: 2 });
  assert.equal(r.notified, false);
  assert.equal((await dc.loadState(dir)).data.K39, 39, 'baseline conservée');
  await fs.remove(dir);
});

test('processDismissibleContent: sans webhook, baseline conservée', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-proc-'));
  const prev = Object.fromEntries(Array.from({ length: 12 }, (_, i) => ['K' + i, i]));
  await dc.saveState(dir, prev, 1);
  const current = { ...prev, NEW: 99 };
  const r = await dc.processDismissibleContent({ dataDir: dir, current, buildNumber: 2 });
  assert.equal(r.notified, false);
  assert.equal((await dc.loadState(dir)).data.NEW, undefined);
  await fs.remove(dir);
});
