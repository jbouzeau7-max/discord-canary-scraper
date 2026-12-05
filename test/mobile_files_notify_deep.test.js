'use strict';
// Rendu des embeds mobile/notify + diff mobile pur (aucune I/O réseau).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const mf = require('../src/mobile_from_files');
const notify = require('../src/lib/notify');

// ── mobile_from_files ──────────────────────────────────────────────────────

test('mobile: STATE_FORMAT est versionné', () => {
  assert.equal(mf.STATE_FORMAT, 2);
});

test('isExpId: identifiant valide', () => {
  assert.equal(mf.isExpId('2025-01-my-experiment'), true);
});

test('isExpId: année hors plage refusée', () => {
  assert.equal(mf.isExpId('2019-01-old'), false);
  assert.equal(mf.isExpId('2040-01-old'), false);
});

test('isExpId: années 2024 et 2025 acceptées', () => {
  assert.equal(mf.isExpId('2024-01-old'), true);
});

test('isExpId: mois à deux chiffres obligatoire', () => {
  assert.equal(mf.isExpId('2025-1-x'), false);
});

test('isExpId: forme année-mois seule refusée', () => {
  assert.equal(mf.isExpId('2025-01'), false);
});

test('isExpId: non-chaîne refusée', () => {
  assert.equal(mf.isExpId(null), false);
  assert.equal(mf.isExpId(42), false);
});

test('experimentsEmbed: sans méta ne jette pas', () => {
  const e = mf.experimentsEmbed([{ id: '2025-01-a', type: 'user' }]);
  assert.match(e.title, /Mobile Experiments · 1 new/);
  assert.equal(e.footer.text, 'Datamining · Mobile files');
});

test('experimentsEmbed: méta nulle tolérée', () => {
  const e = mf.experimentsEmbed([], null);
  assert.match(e.title, /· 0 new/);
});

test('experimentsEmbed: trie par type puis id', () => {
  const e = mf.experimentsEmbed([
    { id: '2025-01-b', type: 'user' },
    { id: '2025-01-a', type: 'guild' },
  ]);
  const lines = e.description.split('\n');
  assert.ok(lines[0].includes('2025-01-a'));
  assert.ok(lines[1].includes('2025-01-b'));
});

test('experimentsEmbed: plafonne à 25 lignes avec mention « more »', () => {
  const exps = Array.from({ length: 30 }, (_, i) => ({ id: '2025-01-x' + i, type: 'user' }));
  const e = mf.experimentsEmbed(exps);
  assert.equal(e.description.split('\n').length, 26);
  assert.match(e.description, /and 5 more/);
});

test('experimentsEmbed: champs de comptage par type', () => {
  const e = mf.experimentsEmbed([
    { id: '2025-01-a', type: 'user' },
    { id: '2025-01-b', type: 'guild' },
  ]);
  assert.deepEqual(e.fields.map((f) => f.value), ['1', '1']);
});

test('experimentsEmbed: source revision ajoutée depuis meta.message', () => {
  const e = mf.experimentsEmbed([], { message: '355.5 (355205) runtime' });
  const f = e.fields.find((x) => x.name === 'Source revision');
  assert.equal(f.value, '355.5 (355205) runtime');
});

test('experimentsEmbed: commit suffixe le pied de page', () => {
  const e = mf.experimentsEmbed([], { commit: 'abc123' });
  assert.equal(e.footer.text, 'Datamining · Mobile files · abc123');
});

test('experimentsEmbed: description plafonnée à 4000', () => {
  const exps = Array.from({ length: 25 }, (_, i) => ({ id: '2025-01-' + 'x'.repeat(200) + i, type: 'user' }));
  const e = mf.experimentsEmbed(exps);
  assert.ok(e.description.length <= 4000);
});

test('stringsEmbed: sans méta ne jette pas', () => {
  const e = mf.stringsEmbed({ ABCDEF: 'hello' });
  assert.match(e.title, /Mobile Strings · 1 added/);
  assert.match(e.description, /```diff/);
});

test('stringsEmbed: méta nulle tolérée', () => {
  const e = mf.stringsEmbed(null, null);
  assert.match(e.title, /· 0 added/);
});

test('stringsEmbed: valeurs normalisées en une ligne', () => {
  const e = mf.stringsEmbed({ ABCDEF: 'a\n  b' });
  assert.ok(e.description.includes('+ ABCDEF: a b'));
});

test('stringsEmbed: plafonne à 35 entrées avec mention « more »', () => {
  const added = Object.fromEntries(Array.from({ length: 40 }, (_, i) => ['K' + i, 'v' + i]));
  const e = mf.stringsEmbed(added);
  assert.match(e.description, /and 5 more/);
});

test('stringsEmbed: commit suffixe le pied de page', () => {
  assert.equal(mf.stringsEmbed({ ABCDEF: 'x' }, { commit: 'c1' }).footer.text, 'Datamining · Mobile files · c1');
});

test('extractFromContent: paire name puis kind', () => {
  const exp = new Map();
  const str = {};
  mf.extractFromContent('{ name: "2025-01-alpha", kind: "guild" }', exp, str);
  assert.equal(exp.get('2025-01-alpha').type, 'guild');
});

test('extractFromContent: paire kind puis name', () => {
  const exp = new Map();
  mf.extractFromContent('{ kind: "user", name: "2025-01-beta" }', exp, {});
  assert.equal(exp.get('2025-01-beta').type, 'user');
});

test('extractFromContent: identifiant isolé inféré', () => {
  const exp = new Map();
  mf.extractFromContent('"" + "2025-01-gamma" + ""', exp, {});
  assert.equal(exp.has('2025-01-gamma'), true);
  assert.ok(['user', 'guild'].includes(exp.get('2025-01-gamma').type));
});

test('extractFromContent: doublons ignorés (premier type gagne)', () => {
  const exp = new Map();
  mf.extractFromContent('{ name: "2025-01-alpha", kind: "guild" }', exp, {});
  mf.extractFromContent('{ name: "2025-01-alpha", kind: "user" }', exp, {});
  assert.equal(exp.size, 1);
  assert.equal(exp.get('2025-01-alpha').type, 'guild');
});

test('extractFromContent: identifiant invalide ignoré', () => {
  const exp = new Map();
  mf.extractFromContent('"" + "1999-01-nope" + ""', exp, {});
  assert.equal(exp.size, 0);
});

test('extractFromContent: strings à clé de six caractères', () => {
  const str = {};
  mf.extractFromContent('{"AbC12z": "Bonjour le monde"}', new Map(), str);
  assert.equal(str.AbC12z, 'Bonjour le monde');
});

test('extractFromContent: clé hexadécimale refusée', () => {
  const str = {};
  mf.extractFromContent('{"abcdef": "Bonjour"}', new Map(), str);
  assert.equal(str.abcdef, undefined);
});

test('extractFromContent: valeur trop courte ignorée', () => {
  const str = {};
  mf.extractFromContent('{"AbC12z": "a"}', new Map(), str);
  assert.equal(str.AbC12z, undefined);
});

test('extractFromContent: échappements JSON décodés', () => {
  const str = {};
  mf.extractFromContent('{"AbC12z": "a\\nb"}', new Map(), str);
  assert.equal(str.AbC12z, 'a\nb');
});

test('diffMap: ajouts détectés', () => {
  const d = mf.diffMap({}, { a: 1 });
  assert.deepEqual(d.added, { a: 1 });
});

test('diffMap: modifications détectées quand demandées', () => {
  const d = mf.diffMap({ a: 1 }, { a: 2 });
  assert.deepEqual(d.modified, { a: 2 });
});

test('diffMap: comparaison désactivée ignore les valeurs', () => {
  const d = mf.diffMap({ a: 1 }, { a: 2 }, { compareValues: false });
  assert.deepEqual(d.modified, {});
});

test('diffMap: suppressions comptées si couverture comparable', () => {
  const d = mf.diffMap({ a: 1, b: 2, c: 3, d: 4 }, { a: 1, b: 2, c: 3 });
  assert.deepEqual(d.removed, { d: 4 });
});

test('diffMap: couverture trop faible, suppressions ignorées', () => {
  const d = mf.diffMap({ a: 1, b: 2, c: 3 }, { a: 1, b: 2 });
  assert.deepEqual(d.removed, {});
});

test('diffMap: suppressions ignorées en cas d’extraction partielle', () => {
  const prev = Object.fromEntries(Array.from({ length: 10 }, (_, i) => ['k' + i, i]));
  const d = mf.diffMap(prev, { k0: 0 });
  assert.deepEqual(d.removed, {});
});

test('diffMap: entrées nulles', () => {
  assert.deepEqual(mf.diffMap(null, null), { added: {}, modified: {}, removed: {} });
});

test('buildLabel: extrait la version du message de commit', () => {
  assert.equal(mf.buildLabel({ message: '355.5 (355205) runtime' }), '355.5 (355205)');
});

test('buildLabel: retombe sur le hash de commit', () => {
  assert.equal(mf.buildLabel({ commit: 'abc123' }), 'abc123');
});

test('buildLabel: méta absente → ?', () => {
  assert.equal(mf.buildLabel(null), '?');
});

test('expSnapshot: champs optionnels omis', () => {
  assert.deepEqual(mf.expSnapshot({ id: 'x', kind: 'user' }), {
    id: 'x', kind: 'user', type: 'user', system: null,
  });
});

test('expSnapshot: champs présents conservés', () => {
  const s = mf.expSnapshot({
    id: 'x', kind: 'guild', label: 'L', defaultConfig: { a: 1 }, file: 'f.js',
  });
  assert.equal(s.label, 'L');
  assert.deepEqual(s.defaultConfig, { a: 1 });
  assert.equal(s.file, 'f.js');
});

test('computeMobileDiff: opts null ne jette pas', () => {
  const r = mf.computeMobileDiff(null, { experiments: [], strings: {}, routes: {} }, null);
  assert.equal(r.degraded, null);
  assert.equal(r.seeded, true);
});

test('computeMobileDiff: findings null ne jette pas', () => {
  const r = mf.computeMobileDiff(null, null);
  assert.equal(r.seeded, true);
});

test('computeMobileDiff: dégradation si expériences divisées par deux', () => {
  const prev = { format: 2, experiments: Array.from({ length: 40 }, (_, i) => ({ id: 'e' + i })) };
  const r = mf.computeMobileDiff(prev, { experiments: [], strings: {}, routes: {} });
  assert.match(r.degraded, /^experiments 40 → 0$/);
});

test('computeMobileDiff: dégradation si strings s’effondrent', () => {
  const prev = {
    format: 2,
    experiments: [],
    strings: Object.fromEntries(Array.from({ length: 120 }, (_, i) => ['k' + i, 'v'])),
  };
  const r = mf.computeMobileDiff(prev, { experiments: [], strings: {}, routes: {} });
  assert.match(r.degraded, /^strings 120 → 0$/);
});

test('computeMobileDiff: dégradation si routes s’effondrent', () => {
  const prev = {
    format: 2,
    experiments: [],
    strings: {},
    routes: Object.fromEntries(Array.from({ length: 60 }, (_, i) => ['k' + i, 'v'])),
  };
  const r = mf.computeMobileDiff(prev, { experiments: [], strings: {}, routes: {} });
  assert.match(r.degraded, /^routes 60 → 0$/);
});

test('computeMobileDiff: premier run avec knownIds vide ne notifie rien', () => {
  const r = mf.computeMobileDiff(null, {
    experiments: [{ id: 'a' }, { id: 'b' }],
    strings: { x: 'y' },
    routes: { r: '/x' },
  });
  assert.equal(r.seeded, true);
  assert.deepEqual(r.expDiff.added, []);
});

test('computeMobileDiff: migration notifie les identifiants inédits', () => {
  const r = mf.computeMobileDiff(
    { experiments: [{ id: 'old' }] },
    { experiments: [{ id: 'old' }, { id: 'new' }], strings: {}, routes: {} },
    { knownIds: new Set(['old']) },
  );
  assert.deepEqual(r.expDiff.added.map((e) => e.id), ['new']);
});

test('computeMobileDiff: état v2 calcule un diff réel', () => {
  const prev = {
    format: 2,
    experiments: [{ id: '2025-01-a', kind: 'user' }],
    strings: { AbC12z: 'x' },
    routes: { A: '/a' },
  };
  const cur = {
    experiments: [{ id: '2025-01-a', kind: 'user' }, { id: '2025-01-b', kind: 'user' }],
    strings: { AbC12z: 'x', ZzZzZz: 'y' },
    routes: { A: '/a', B: '/b' },
  };
  const r = mf.computeMobileDiff(prev, cur, { knownIds: new Set(['2025-01-a']) });
  assert.equal(r.seeded, false);
  assert.ok(r.strDiff.added.ZzZzZz);
  assert.ok(r.rtDiff.added.B);
});

// ── notify ────────────────────────────────────────────────────────────────

test('notify: COMPONENT_FIELD_MAX dans les limites Discord', () => {
  assert.ok(notify.COMPONENT_FIELD_MAX >= 1020 && notify.COMPONENT_FIELD_MAX <= 3800);
});

test('experimentTags: web et chat détectés', () => {
  assert.deepEqual(notify.experimentTags('2025-01-web-dm'), ['web', 'chat']);
});

test('experimentTags: web au milieu ne matche pas le suffixe', () => {
  assert.equal(notify.experimentTags('2025-01-webinar').includes('web'), false);
});

test('experimentTags: mobile détecté', () => {
  assert.ok(notify.experimentTags('2025-01-mobile-nav').includes('mobile'));
});

test('experimentTags: shop détecté', () => {
  assert.ok(notify.experimentTags('2025-01-shop-checkout').includes('shop'));
});

test('experimentTags: nitro détecté', () => {
  assert.ok(notify.experimentTags('2025-01-nitro-gift').includes('nitro'));
});

test('experimentTags: safety détecté', () => {
  assert.ok(notify.experimentTags('2025-01-automod-report').includes('safety'));
});

test('experimentTags: chat via gdm', () => {
  assert.ok(notify.experimentTags('2025-01-gdm-avatars').includes('chat'));
});

test('experimentTags: identifiant vide → aucun tag', () => {
  assert.deepEqual(notify.experimentTags(''), []);
  assert.deepEqual(notify.experimentTags(null), []);
});

test('experimentTags: plafonné à cinq tags', () => {
  const tags = notify.experimentTags('2025-01-shop-nitro-marketing-voice-video-profile-quests');
  assert.ok(tags.length <= 5);
});

test('experimentTags: pas de doublon quand deux motifs donnent le même tag', () => {
  const tags = notify.experimentTags('2025-01-gdm-dm');
  assert.deepEqual(tags, ['chat']);
});

test('chunkLines: un seul morceau si tout tient', () => {
  assert.deepEqual(notify.chunkLines(['a', 'b'], 100), ['a\nb']);
});

test('chunkLines: découpe au-delà de la limite', () => {
  const chunks = notify.chunkLines(['aaaa', 'bbbb', 'cccc'], 10);
  assert.equal(chunks.length, 2);
  assert.deepEqual(chunks, ['aaaa\nbbbb', 'cccc']);
});

test('chunkLines: liste vide', () => {
  assert.deepEqual(notify.chunkLines([]), []);
});

test('chunkLines: une ligne trop longue reste seule', () => {
  const chunks = notify.chunkLines(['x'.repeat(50), 'y'], 10);
  assert.equal(chunks[0], 'x'.repeat(50));
  assert.equal(chunks[1], 'y');
});

test('sectionEmbeds: section vide → aucun embed', () => {
  assert.deepEqual(notify.sectionEmbeds({ lines: [] }, { title: 'T', bn: '1', ts: '' }), []);
});

test('sectionEmbeds: petite section en un seul bloc', () => {
  const embeds = notify.sectionEmbeds(
    { label: 'Strings', lines: ['a', 'b'], color: 1 },
    { title: 'Strings', bn: '123', ts: '2026-01-01T00:00:00.000Z' },
  );
  assert.equal(embeds.length, 1);
  assert.equal(embeds[0].title, 'Strings · Build 123');
  assert.equal(embeds[0].fields.length, 1);
  assert.equal(embeds[0].fields[0].name, 'Strings');
  assert.match(embeds[0].fields[0].value, /```diff/);
});

test('sectionEmbeds: neutralise les triples backticks des lignes', () => {
  const embeds = notify.sectionEmbeds(
    { label: 'S', lines: ['a```b'] },
    { title: 'S', bn: '1', ts: '' },
  );
  assert.ok(embeds[0].fields[0].value.includes("'''"));
  assert.equal((embeds[0].fields[0].value.match(/```/g) || []).length, 2);
});

test('sectionEmbeds: grande section découpée en plusieurs embeds', () => {
  const lines = Array.from({ length: 12 }, (_, i) => `${i}`.padStart(3, '0') + 'x'.repeat(300));
  const embeds = notify.sectionEmbeds(
    { label: 'S', lines },
    { title: 'S', bn: '1', ts: '2026-01-01T00:00:00.000Z', maxFieldChars: 400 },
  );
  assert.ok(embeds.length > 1);
  assert.match(embeds[1].title, /suite 2/);
});

test('sectionEmbeds: pied de page uniquement sur le dernier embed', () => {
  const lines = Array.from({ length: 12 }, (_, i) => `${i}`.padStart(3, '0') + 'x'.repeat(300));
  const embeds = notify.sectionEmbeds(
    { label: 'S', lines },
    { title: 'S', bn: '1', ts: '2026-01-01T00:00:00.000Z', maxFieldChars: 400 },
  );
  assert.equal(embeds[0].footer, undefined);
  assert.ok(embeds[embeds.length - 1].footer);
});

test('sectionEmbeds: couleur de section conservée', () => {
  const embeds = notify.sectionEmbeds({ label: 'S', lines: ['a'], color: 42 }, { title: 'S', bn: '1', ts: '' });
  assert.equal(embeds[0].color, 42);
});

test('sectionEmbeds: maxFieldChars absurde ramené au défaut', () => {
  const embeds = notify.sectionEmbeds(
    { label: 'S', lines: Array.from({ length: 8 }, (_, i) => 'l' + i) },
    { title: 'S', bn: '1', ts: '', maxFieldChars: 5 },
  );
  assert.ok(embeds.length === 1);
});

test('sectionEmbeds: timestamp propagé', () => {
  const ts = '2026-02-03T04:05:06.000Z';
  const embeds = notify.sectionEmbeds({ label: 'S', lines: ['a'] }, { title: 'S', bn: '1', ts });
  assert.equal(embeds[0].timestamp, ts);
});

test('sectionEmbeds: section nulle → aucun embed', () => {
  assert.deepEqual(notify.sectionEmbeds(null, { title: 'S', bn: '1', ts: '' }), []);
});
