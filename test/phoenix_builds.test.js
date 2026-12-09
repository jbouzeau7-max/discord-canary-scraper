'use strict';

/**
 * Builds Phoenix : lecture des manifestes, détection des événements, mesures et
 * rendu de la carte Components V2.
 */

const os = require('os');
const path = require('path');
const fs = require('fs-extra');

const STATE = path.join(os.tmpdir(), 'phoenix-test-' + process.pid + '.json');
process.env.PHOENIX_STATE_FILE = STATE;
process.env.PHOENIX_ANALYZE = '0';

const test = require('node:test');
const assert = require('node:assert/strict');

const builds = require('../src/phoenix_builds');
const { buildTar, brotli, buildPe, sha256, manifest } = require('./phoenix_fixtures');

const DEV = '0.1.0-dev.20261209143904.g620dd16';

test.after(async () => {
  await fs.remove(STATE).catch(() => {});
});

// — Formes et unités —

test('frInt sépare les milliers par une espace fine', () => {
  assert.equal(builds.frInt(6861), '6\u202f861');
  assert.equal(builds.frInt(0), '0');
  assert.equal(builds.frInt(-1200), '-1\u202f200');
  assert.equal(builds.frInt('42'), '42');
});

test('frInt reste neutre sur une valeur absurde', () => {
  assert.equal(builds.frInt(null), '0');
  assert.equal(builds.frInt('abc'), '—');
  assert.equal(builds.frInt(undefined), '—');
});

test('frSize passe aux unités décimales et à la virgule', () => {
  assert.equal(builds.frSize(512), '512 o');
  assert.equal(builds.frSize(222187669), '222,2 Mo');
  assert.equal(builds.frSize(40951968), '41,0 Mo');
  assert.equal(builds.frSize(674094080), '674,1 Mo');
  assert.equal(builds.frSize(1500), '1,5 Ko');
});

test('frSize refuse zéro et le négatif', () => {
  assert.equal(builds.frSize(0), '—');
  assert.equal(builds.frSize(-5), '—');
  assert.equal(builds.frSize('nope'), '—');
});

test('frDelta signe les écarts et note les égalités', () => {
  assert.deepEqual(builds.frDelta(10, 12), { text: '+2', sign: 1, value: 2 });
  assert.deepEqual(builds.frDelta(12, 10), { text: '-2', sign: -1, value: -2 });
  assert.deepEqual(builds.frDelta(5, 5), { text: '=', sign: 0, value: 0 });
  assert.equal(builds.frDelta(null, 5), null);
});

test('spanText exprime un écart en octets', () => {
  assert.equal(builds.spanText(1000, 1500), '+500 o');
  assert.equal(builds.spanText(1500, 1000), '−500 o');
  assert.equal(builds.spanText(10, 10), '=');
  assert.equal(builds.spanText(undefined, 10), null);
});

test('versionString recolle un host_version', () => {
  assert.equal(builds.versionString([2, 0, 101223]), '2.0.101223');
  assert.equal(builds.versionString('2.0.1'), '2.0.1');
  assert.equal(builds.versionString(null), '');
});

test('compareVersion classe numériquement, pas alphabétiquement', () => {
  assert.equal(builds.compareVersion('2.0.101223', '2.0.101209'), 1);
  assert.equal(builds.compareVersion('2.0.99', '2.0.101'), -1);
  assert.equal(builds.compareVersion('2.0.1', '2.0.1'), 0);
  assert.equal(builds.compareVersion('2.0', '2.0.0'), 0);
  assert.equal(builds.compareVersion('', ''), 0);
});

test('les clés de cible et de mesures restent stables', () => {
  assert.equal(builds.targetKey('canary', 'win', 'x64'), 'canary/win/x64');
  assert.equal(builds.metricsKey('canary', '2.0.101223', 'win', 'x64'), 'canary|2.0.101223|win/x64');
});

test('parseList ignore les entrées vides', () => {
  assert.deepEqual(builds.parseList('canary, development ,', ['x']), ['canary', 'development']);
  assert.deepEqual(builds.parseList('', ['canary']), ['canary']);
  assert.deepEqual(builds.parseList(undefined, ['a', 'b']), ['a', 'b']);
});

// — Durées —

test('humanDuration reste lisible à toutes les échelles', () => {
  assert.equal(builds.humanDuration(9 * 60000), '9 min');
  assert.equal(builds.humanDuration(2 * 3600000), '2 h');
  assert.equal(builds.humanDuration(2.5 * 3600000), '2 h 30');
  assert.equal(builds.humanDuration(50 * 3600000), '2 j 2 h');
  assert.equal(builds.humanDuration(0), null);
  assert.equal(builds.humanDuration(NaN), null);
});

test('medianCadence prend la médiane, pas la moyenne', () => {
  const buildsList = [
    { channel: 'canary', version: '1', at: '2026-12-09T10:00:00Z' },
    { channel: 'canary', version: '2', at: '2026-12-09T10:10:00Z' }, // +10 min
    { channel: 'canary', version: '3', at: '2026-12-09T11:10:00Z' }, // +60 min
    { channel: 'development', version: '4', at: '2026-12-09T12:00:00Z' },
  ];
  assert.equal(builds.medianCadence(buildsList, 'canary'), 35 * 60000);
  assert.equal(builds.medianCadence(buildsList, 'development'), null);
  assert.equal(builds.medianCadence([], 'canary'), null);
});

test('gapSincePreviousBuild mesure l’écart avec le build précédent', () => {
  const list = [
    { channel: 'canary', version: '1', at: '2026-12-09T10:00:00Z' },
    { channel: 'canary', version: '2', at: '2026-12-09T10:12:00Z' },
  ];
  assert.equal(builds.gapSincePreviousBuild(list, 'canary', '2'), 12 * 60000);
  assert.equal(builds.gapSincePreviousBuild(list, 'canary', '1'), null);
  assert.equal(builds.gapSincePreviousBuild(list, 'canary', '3'), null);
  assert.equal(builds.gapSincePreviousBuild([], 'canary', '1'), null);
});

test('buildsToday compte les builds du jour UTC', () => {
  const list = [
    { channel: 'canary', version: '1', at: '2026-12-09T01:00:00Z' },
    { channel: 'canary', version: '2', at: '2026-12-09T23:00:00Z' },
    { channel: 'canary', version: '3', at: '2026-12-08T23:00:00Z' },
    { channel: 'development', version: '4', at: '2026-12-09T12:00:00Z' },
  ];
  assert.equal(builds.buildsToday(list, 'canary', Date.parse('2026-12-09T18:00:00Z')), 2);
  assert.equal(builds.buildsToday(list, 'development', Date.parse('2026-12-09T18:00:00Z')), 1);
});

// — Manifeste —

test('parseManifest normalise un manifeste réel', () => {
  const parsed = builds.parseManifest(manifest());
  assert.equal(parsed.version, '2.0.101223');
  assert.equal(parsed.size, 222187669);
  assert.equal(parsed.requiredUpdate, true);
  assert.equal(parsed.deltas.length, 1);
  assert.equal(parsed.deltas[0].from, '2.0.101209');
  assert.equal(parsed.deltas[0].size, 40951968);
});

test('parseManifest rejette les manifestes incomplets', () => {
  assert.equal(builds.parseManifest(null), null);
  assert.equal(builds.parseManifest({}), null);
  assert.equal(builds.parseManifest({ full: {} }), null);
  assert.equal(builds.parseManifest(manifest({ full: { package_sha256: 'trop court' } })), null);
  assert.equal(builds.parseManifest(manifest({ full: { package_size: 0 } })), null);
  assert.equal(builds.parseManifest(manifest({ full: { url: 'http://insecure/x' } })), null);
  assert.equal(builds.parseManifest(manifest({ full: { host_version: [] } })), null);
  assert.equal(builds.parseManifest(manifest({ full: { host_version: [2, -1, 3] } })), null);
});

test('parseManifest filtre les deltas inutilisables', () => {
  const parsed = builds.parseManifest(
    manifest({
      deltas: [
        { host_version: [2, 0, 101209], package_sha256: 'b'.repeat(64), package_size: 40951968, url: 'https://x/y' },
        { host_version: [], package_size: 10, url: 'https://x/z' },
        { host_version: [2, 0, 1], package_size: 0, url: 'https://x/w' },
        { host_version: [2, 0, 2], package_size: 10, url: 'ftp://x/w' },
        null,
      ],
    }),
  );
  assert.equal(parsed.deltas.length, 1);
  assert.equal(parsed.deltas[0].from, '2.0.101209');
});

test('manifestUrlFor conserve le canal demandé', () => {
  assert.match(builds.manifestUrlFor('canary'), /channel=canary/);
  assert.match(builds.manifestUrlFor('development'), /channel=development/);
});

// — Détection —

function target(overrides = {}) {
  const parsed = builds.parseManifest(manifest(overrides.manifest || {}));
  return {
    channel: overrides.channel || 'canary',
    platform: overrides.platform || 'win',
    arch: overrides.arch || 'x64',
    ...parsed,
    ...(overrides.patch || {}),
  };
}

function snapshotOf(targets, at = Date.parse('2026-12-09T14:39:04Z')) {
  const out = {};
  for (const t of targets) out[builds.targetKey(t.channel, t.platform, t.arch)] = t;
  return { targets: out, errors: [], at };
}

test('diffTargets signale une nouvelle version', () => {
  const state = builds.emptyState();
  const snap = snapshotOf([target()]);
  const { events, state: next } = builds.diffTargets(state, snap, Date.parse('2026-12-09T14:39:04Z'));

  assert.equal(events.length, 1);
  assert.equal(events[0].kind, 'build');
  assert.equal(events[0].version, '2.0.101223');
  assert.equal(events[0].previousVersion, null);
  assert.deepEqual(Object.keys(events[0].targets), ['win/x64']);
  assert.equal(next.targets['canary/win/x64'].version, '2.0.101223');
  assert.equal(next.builds.length, 1);
});

test('diffTargets ne signale rien quand l’empreinte est identique', () => {
  const snap = snapshotOf([target()]);
  const first = builds.diffTargets(builds.emptyState(), snap, 1000);
  const second = builds.diffTargets(first.state, snapshotOf([target()], 5000), 5000);
  assert.equal(second.events.length, 0);
  assert.equal(second.state.targets['canary/win/x64'].seenAt, new Date(5000).toISOString());
  assert.equal(second.state.builds.length, 1);
});

test('diffTargets distingue une republication d’un nouveau build', () => {
  const snap = snapshotOf([target()]);
  const first = builds.diffTargets(builds.emptyState(), snap, 1000);
  const republished = snapshotOf([target({ manifest: { full: { package_sha256: 'c'.repeat(64) } } })], 2000);
  const { events } = builds.diffTargets(first.state, republished, 2000);
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, 'republish');
  assert.equal(events[0].version, '2.0.101223');
});

test('diffTargets détecte un retour arrière', () => {
  const snap = snapshotOf([target()]);
  const first = builds.diffTargets(builds.emptyState(), snap, 1000);
  const older = snapshotOf([target({ manifest: { full: { host_version: [2, 0, 101209] } } })], 2000);
  const { events } = builds.diffTargets(first.state, older, 2000);
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, 'rollback');
  assert.equal(events[0].previousVersion, '2.0.101223');
});

test('diffTargets regroupe les cibles d’une même version', () => {
  const snap = snapshotOf([
    target(),
    target({ platform: 'osx', arch: 'arm64' }),
    target({ platform: 'linux', arch: 'x64' }),
  ]);
  const { events } = builds.diffTargets(builds.emptyState(), snap, 1000);
  assert.equal(events.length, 1);
  assert.deepEqual(Object.keys(events[0].targets).sort(), ['linux/x64', 'osx/arm64', 'win/x64']);
});

test('diffTargets isole les canaux', () => {
  const snap = snapshotOf([target(), target({ channel: 'development' })]);
  const { events } = builds.diffTargets(builds.emptyState(), snap, 1000);
  assert.equal(events.length, 2);
  assert.deepEqual(events.map((e) => e.channel).sort(), ['canary', 'development']);
});

test('diffTargets rangé par version décroissante', () => {
  const snap = snapshotOf([
    target({ manifest: { full: { host_version: [2, 0, 101209] } } }),
    target({ platform: 'osx', arch: 'arm64', manifest: { full: { host_version: [2, 0, 101223] } } }),
  ]);
  const { events } = builds.diffTargets(builds.emptyState(), snap, 1000);
  assert.deepEqual(events.map((e) => e.version), ['2.0.101223', '2.0.101209']);
});

test('diffTargets mémorise la taille du delta', () => {
  const { state } = builds.diffTargets(builds.emptyState(), snapshotOf([target()]), 1000);
  assert.equal(state.targets['canary/win/x64'].deltaFrom, '2.0.101209');
  assert.equal(state.targets['canary/win/x64'].deltaSize, 40951968);
});

test('diffTargets ne double pas l’historique', () => {
  const snap = snapshotOf([target()]);
  const first = builds.diffTargets(builds.emptyState(), snap, 1000);
  const second = builds.diffTargets(first.state, snapshotOf([target()], 2000), 2000);
  assert.equal(second.state.builds.length, 1);
});

test('normalizeState tolère un fichier abîmé', () => {
  const state = builds.normalizeState({
    seeded: 'oui',
    targets: { 'canary/win/x64': { version: '2.0.1' }, 'bad': null, 'empty': {} },
    metrics: { k: { at: '2026-12-09T10:00:00Z' }, bad: 'nope' },
    builds: [{ version: '2.0.1', channel: 'canary', at: '2026-12-09T10:00:00Z' }, null, {}],
  });
  assert.equal(state.seeded, false);
  assert.deepEqual(Object.keys(state.targets), ['canary/win/x64']);
  assert.equal(state.metrics.k.at, '2026-12-09T10:00:00Z');
  assert.equal(state.builds.length, 1);
  assert.deepEqual(builds.normalizeState(null), builds.emptyState());
});

test('loadState et saveState font l’aller-retour', async () => {
  const state = builds.emptyState();
  state.seeded = true;
  state.targets['canary/win/x64'] = { version: '2.0.101223', sha256: 'a'.repeat(64), size: 10, seenAt: null };
  await builds.saveState(state);
  const loaded = await builds.loadState();
  assert.equal(loaded.seeded, true);
  assert.equal(loaded.targets['canary/win/x64'].version, '2.0.101223');
});

test('loadState renvoie un état vide sans fichier', async () => {
  await fs.remove(STATE);
  const state = await builds.loadState();
  assert.deepEqual(state, builds.emptyState());
});

// — Métriques précédentes —

test('previousMetrics choisit la version antérieure la plus proche', () => {
  const state = builds.emptyState();
  state.metrics['canary|2.0.101100|win/x64'] = { at: '2026-12-01T00:00:00Z', binary: { commit: 'aaa' } };
  state.metrics['canary|2.0.101209|win/x64'] = { at: '2026-12-08T00:00:00Z', binary: { commit: 'bbb' } };
  state.metrics['canary|2.0.101240|win/x64'] = { at: '2026-12-10T00:00:00Z', binary: { commit: 'ccc' } };
  state.metrics['canary|2.0.101209|win/arm64'] = { at: '2026-12-08T00:00:00Z', binary: { commit: 'ddd' } };

  const prev = builds.previousMetrics(state, 'canary', '2.0.101223', 'win', 'x64');
  assert.equal(prev.binary.commit, 'bbb');
  assert.equal(builds.previousMetrics(state, 'canary', '2.0.101100', 'win', 'x64'), null);
  assert.equal(builds.previousMetrics(state, 'development', '2.0.101223', 'win', 'x64'), null);
});

test('pickAnalysisTarget privilégie Windows x64', () => {
  const event = { targets: { 'osx/arm64': {}, 'win/arm64': {}, 'win/x64': {} } };
  assert.equal(builds.pickAnalysisTarget(event, 'win/x64'), 'win/x64');
  assert.equal(builds.pickAnalysisTarget(event, 'linux/x64'), 'win/x64');
  assert.equal(builds.pickAnalysisTarget({ targets: { 'linux/arm64': {} } }, 'win/x64'), 'linux/arm64');
  assert.equal(builds.pickAnalysisTarget({ targets: {} }, 'win/x64'), null);
});

test('crateDiff liste les entrées et sorties', () => {
  const diff = builds.crateDiff(['a', 'b', 'c'], ['b', 'd']);
  assert.deepEqual(diff.added, ['a', 'c']);
  assert.deepEqual(diff.removed, ['d']);
  assert.deepEqual(builds.crateDiff(['a'], ['a']), { added: [], removed: [] });
});

test('fileDiffLines repère les fichiers modifiés et supprimés', () => {
  const files = [{ name: 'a.dll', size: 120 }, { name: 'b.dll', size: 80 }];
  const hashes = { 'a.dll': 'new', 'b.dll': 'same' };
  const previousHashes = { 'a.dll': 'old', 'b.dll': 'same', 'c.dll': 'gone' };
  const previousFiles = [{ name: 'a.dll', size: 100 }];
  const diff = builds.fileDiffLines(files, hashes, previousHashes, previousFiles);
  assert.equal(diff.total, 2);
  assert.equal(diff.items[0].name, 'a.dll');
  assert.equal(diff.items[0].delta, 20);
  assert.equal(diff.items[1].name, 'c.dll');
  assert.equal(diff.items[1].removed, true);
});

test('fileDiffLines renvoie null sans changement exploitable', () => {
  assert.equal(builds.fileDiffLines([], {}, {}, []), null);
  assert.equal(builds.fileDiffLines([], { a: '1' }, { a: '1' }, []), null);
});

test('fileDiffLines plafonne la liste mais annonce le total', () => {
  const files = [];
  const hashes = {};
  const previousHashes = {};
  for (let i = 0; i < 9; i++) {
    files.push({ name: 'f' + i + '.dll', size: 10 + i });
    hashes['f' + i + '.dll'] = 'new';
    previousHashes['f' + i + '.dll'] = 'old';
  }
  const diff = builds.fileDiffLines(files, hashes, previousHashes, []);
  assert.equal(diff.total, 9);
  assert.equal(diff.items.length, 6);
});

// — Analyse du paquet —

function distroBuffer({ withPackaging = true, exeName = 'DiscordCanary.exe', exeBytes } = {}) {
  const files = [];
  if (withPackaging) {
    files.push({
      name: 'files/discord-packaging.json',
      data: JSON.stringify({ channel: 'canary', runtime_executable: exeName }),
    });
  }
  files.push({ name: 'files/discord_media_core.dll', data: Buffer.alloc(2048, 7) });
  files.push({
    name: 'files/' + exeName,
    data:
      exeBytes ||
      buildPe({
        strings: [DEV, 'release/phoenix_desktop', 'crates/api/src/lib.rs', 'crates/task/src/rt.rs'],
        dlls: [{ name: 'KERNEL32.dll', functions: 4 }],
      }),
  });
  files.push({
    name: 'delta_manifest.json',
    data: JSON.stringify({
      files: {
        'discord_media_core.dll': { New: { Sha256: 'AA' } },
        'DiscordCanary.exe': { New: { Sha256: 'BB' } },
      },
    }),
  });
  return brotli(buildTar(files));
}

function analyzeEvent(compressed, overrides = {}) {
  const size = compressed.length;
  return {
    kind: 'build',
    channel: 'canary',
    version: '2.0.101223',
    previousVersion: '2.0.101209',
    targets: {
      'win/x64': {
        channel: 'canary',
        platform: 'win',
        arch: 'x64',
        version: '2.0.101223',
        sha256: sha256(compressed),
        size,
        url: 'https://example.test/full.distro',
        deltas: [{ from: '2.0.101209', size: 40951968, url: 'https://example.test/delta' }],
        ...overrides,
      },
    },
    at: Date.parse('2026-12-09T14:39:04Z'),
  };
}

test('analyzeBuild extrait les mesures d’un paquet valide', async () => {
  const compressed = distroBuffer();
  const download = async () => compressed;
  const result = await builds.analyzeBuild(analyzeEvent(compressed), 'win/x64', { download });

  assert.equal(result.ok, true);
  assert.equal(result.platform, 'win');
  assert.equal(result.arch, 'x64');
  assert.equal(result.fileCount, 4);
  assert.equal(result.binary.commit, '620dd16');
  assert.equal(result.binary.branch, 'release/phoenix_desktop');
  assert.equal(result.binary.sourcePaths, 2);
  assert.equal(result.binary.crates, 2);
  assert.equal(result.binary.peImports, 4);
  assert.equal(result.binary.peDlls, 1);
  assert.ok(result.binary.exeSize > 0);
  assert.equal(result.hashes['DiscordCanary.exe'], 'bb');
  assert.equal(result.files.some((f) => f.name.startsWith('delta_manifest')), false);
});

test('analyzeBuild refuse un paquet dont l’empreinte diffère', async () => {
  const compressed = distroBuffer();
  const event = analyzeEvent(compressed, { sha256: 'f'.repeat(64) });
  const result = await builds.analyzeBuild(event, 'win/x64', { download: async () => compressed });
  assert.equal(result.ok, false);
  assert.match(result.reason, /SHA-256/);
});

test('analyzeBuild accepte un paquet sans vérification explicite', async () => {
  const compressed = distroBuffer();
  const event = analyzeEvent(compressed, { sha256: 'f'.repeat(64) });
  const result = await builds.analyzeBuild(event, 'win/x64', { download: async () => compressed, verify: false });
  assert.equal(result.ok, true);
});

test('analyzeBuild signale un téléchargement en échec', async () => {
  const compressed = distroBuffer();
  const result = await builds.analyzeBuild(analyzeEvent(compressed), 'win/x64', {
    download: async () => {
      throw new Error('HTTP 503');
    },
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /HTTP 503/);
});

test('analyzeBuild ignore un paquet trop volumineux', async () => {
  const compressed = distroBuffer();
  const event = analyzeEvent(compressed, { size: 10 * 1024 * 1024 * 1024 });
  const result = await builds.analyzeBuild(event, 'win/x64', { download: async () => compressed });
  assert.equal(result.ok, false);
  assert.match(result.reason, /trop gros/);
});

test('analyzeBuild gère une cible inconnue', async () => {
  const compressed = distroBuffer();
  const result = await builds.analyzeBuild(analyzeEvent(compressed), 'osx/arm64', { download: async () => compressed });
  assert.equal(result.ok, false);
  assert.match(result.reason, /cible absente/);
});

test('analyzeBuild choisit le vrai binaire derrière un lanceur de quelques octets', async () => {
  const realExe = Buffer.concat([
    buildPe({ strings: [DEV, 'crates/api/src/lib.rs'], dlls: [{ name: 'KERNEL32.dll', functions: 2 }] }),
    Buffer.alloc(2 * 1024 * 1024, 0),
  ]);
  const tar = buildTar([
    { name: 'files/discord-packaging.json', data: JSON.stringify({ channel: 'canary', runtime_executable: 'DiscordCanary' }) },
    { name: 'files/DiscordCanary', data: '#!/bin/sh\nexec bin/discord-phoenix\n' },
    { name: 'files/bin/discord-phoenix', data: realExe },
    { name: 'files/lib/libfoo.so', data: Buffer.alloc(2 * 1024 * 1024, 1) },
  ]);
  const compressed = brotli(tar);
  const result = await builds.analyzeBuild(analyzeEvent(compressed), 'win/x64', { download: async () => compressed });
  assert.equal(result.ok, true);
  assert.equal(result.binary.commit, '620dd16');
  assert.equal(result.binary.exeSize, realExe.length);
});

test('analyzeBuild retombe sur le plus gros exécutable sans packaging', async () => {
  const compressed = distroBuffer({ withPackaging: false });
  const result = await builds.analyzeBuild(analyzeEvent(compressed), 'win/x64', { download: async () => compressed });
  assert.equal(result.ok, true);
  assert.equal(result.binary.commit, '620dd16');
});

// — Carte —

function renderedText(card) {
  return JSON.stringify(card);
}

function sampleEvent(overrides = {}) {
  const compressed = distroBuffer();
  return {
    kind: 'build',
    channel: 'canary',
    version: '2.0.101223',
    previousVersion: '2.0.101209',
    at: Date.parse('2026-12-09T14:39:04Z'),
    gapSincePrevious: '1 j 2 h',
    cadence: '9 min',
    buildsToday: 3,
    manifestUrl: builds.manifestUrlFor('canary'),
    previousSize: 221000000,
    targets: {
      'win/x64': {
        channel: 'canary',
        platform: 'win',
        arch: 'x64',
        version: '2.0.101223',
        sha256: sha256(compressed),
        size: 222187669,
        url: 'https://example.test/full.distro',
        deltas: [{ from: '2.0.101209', size: 40951968, url: 'https://example.test/delta' }],
      },
    },
    metrics: {
      ok: true,
      fileCount: 4,
      installSize: 674094080,
      files: [
        { name: 'DiscordCanary.exe', size: 501901240 },
        { name: 'discord_media_core.dll', size: 83710392 },
      ],
      hashes: { 'DiscordCanary.exe': 'bb', 'discord_media_core.dll': 'aa' },
      binary: {
        commit: '620dd162abc',
        branch: 'release/phoenix_desktop',
        builtAt: '2026-12-09T14:39:04Z',
        sourcePaths: 6861,
        crates: 146,
        crateNames: ['api', 'task'],
        peImports: 766,
        peDlls: 43,
        exeSize: 501901240,
      },
    },
    previous: {
      files: [{ name: 'DiscordCanary.exe', size: 501800000 }],
      hashes: { 'DiscordCanary.exe': 'old' },
      binary: {
        sourcePaths: 6840,
        crates: 145,
        crateNames: ['api'],
        peImports: 760,
        exeSize: 501800000,
      },
    },
    ...overrides,
  };
}

test('buildCard produit un conteneur coloré et une rangée de boutons', () => {
  const card = builds.buildCard(sampleEvent());
  assert.equal(card.length, 2);
  assert.equal(card[0].type, 17);
  assert.equal(card[0].accent_color, builds.CHANNEL_STYLE.canary.color);
  assert.equal(card[1].type, 1);
  assert.equal(card[1].components.length, 3);
});

test('buildCard reste sous la limite de dix composants', () => {
  const card = builds.buildCard(sampleEvent());
  assert.ok(card[0].components.length <= 10);
});

test('buildCard titre, canal et compte du jour', () => {
  const text = renderedText(builds.buildCard(sampleEvent()));
  assert.match(text, /Phoenix Canary · 2\.0\.101223/);
  assert.match(text, /DATAMINING PHOENIX/);
  assert.match(text, /CANAL CANARY/);
  assert.match(text, /3e build du jour/);
  assert.match(text, /g620dd16/);
  assert.match(text, /release\/phoenix_desktop/);
});

test('buildCard chiffre le paquet et l’économie du delta', () => {
  const text = renderedText(builds.buildCard(sampleEvent()));
  assert.match(text, /Installeur\*\* 222,2 Mo/);
  assert.match(text, /41,0 Mo au lieu de 222,2 Mo/);
  assert.match(text, /-82 %/);
  assert.match(text, /674,1 Mo/);
  assert.match(text, /6\u202f861/);
  assert.match(text, /146/);
  assert.match(text, /766 fonctions · 43 DLL/);
});

test('buildCard affiche les écarts avec le build précédent', () => {
  const text = renderedText(builds.buildCard(sampleEvent()));
  assert.match(text, /`\+21`/); // 6861 - 6840 chemins
  assert.match(text, /`\+6`/); // imports PE
});

test('buildCard liste les fichiers modifiés et les crates', () => {
  const text = renderedText(builds.buildCard(sampleEvent()));
  assert.match(text, /Fichiers modifiés/);
  assert.match(text, /DiscordCanary\.exe/);
  assert.match(text, /Crates/);
  assert.match(text, /`task`/);
});

test('buildCard utilise la couleur canari du canal', () => {
  const dev = builds.buildCard(sampleEvent({ channel: 'development', kind: 'build' }));
  assert.equal(dev[0].accent_color, builds.CHANNEL_STYLE.development.color);
});

test('buildCard marque une republication en jaune', () => {
  const card = builds.buildCard(sampleEvent({ kind: 'republish', previousVersion: '2.0.101223' }));
  assert.equal(card[0].accent_color, 0xfee75c);
  assert.match(renderedText(card), /BUILD REPUBLIÉ/);
});

test('buildCard marque un retour arrière en rouge', () => {
  const card = builds.buildCard(sampleEvent({ kind: 'rollback', previousVersion: '2.0.101300' }));
  assert.equal(card[0].accent_color, 0xed4245);
  const text = renderedText(card);
  assert.match(text, /RETOUR ARRIÈRE/);
  assert.match(text, /retour depuis 2\.0\.101300/);
});

test('buildCard tait un delta plus gros que le paquet', () => {
  const event = sampleEvent();
  event.targets['win/x64'].deltas = [{ from: '2.0.101209', size: 300000000 }];
  assert.doesNotMatch(renderedText(builds.buildCard(event)), /\*\*Delta\*\*/);
});

test('buildCard se rabat proprement sans mesures', () => {
  const event = sampleEvent();
  delete event.metrics;
  delete event.previous;
  const card = builds.buildCard(event);
  const text = renderedText(card);
  assert.doesNotMatch(text, /### Mesures/);
  assert.match(text, /mesures indisponibles/);
  assert.match(text, /Delta\*\* depuis/);
  assert.ok(card[0].components.length <= 10);
});

test('buildCard gère un événement sans cible', () => {
  const card = builds.buildCard({ kind: 'build', channel: 'canary', version: '2.0.1', targets: {}, at: 0 });
  const labels = card[1].components.map((c) => c.label);
  assert.equal(labels.includes('Télécharger'), false);
  assert.ok(labels.includes('Historique'));
  assert.match(renderedText(card), /Phoenix Canary · 2\.0\.1/);
});

test('buildCard échappe le balisage Markdown du titre', () => {
  const card = builds.buildCard({ kind: 'build', channel: 'canary', version: '2.0.1_*x*', targets: {}, at: 0 });
  assert.match(renderedText(card), /2\.0\.1\\\\_\\\\\*x\\\\\*/);
});

test('postEvent réessaie en minimal quand Discord refuse la carte', async () => {
  const calls = [];
  const send = async (components, label) => {
    calls.push({ components, label });
    return calls.length === 1 ? { ok: false, status: 400 } : { ok: true };
  };
  const ok = await builds.postEvent(sampleEvent(), send);
  assert.equal(ok, true);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].label, 'minimal');
});

test('postEvent rend false quand tout échoue', async () => {
  const send = async () => ({ ok: false, status: 500 });
  assert.equal(await builds.postEvent(sampleEvent(), send), false);
});

test('postEvent réussit du premier coup', async () => {
  const calls = [];
  const send = async () => {
    calls.push(1);
    return { ok: true };
  };
  assert.equal(await builds.postEvent(sampleEvent(), send), true);
  assert.equal(calls.length, 1);
});

// — Orchestration —

test('runOnce amorce l’état sans rien publier au premier passage', async () => {
  const sent = [];
  const analyzed = [];
  const snap = snapshotOf([target()]);
  const result = await builds.runOnce(builds.emptyState(), {
    snapshot: async () => snap,
    analyzeAll: true,
    webhook: true,
    now: () => Date.parse('2026-12-09T14:39:04Z'),
    analyze: async (event, key) => {
      analyzed.push(key);
      return { ok: true, files: [], fileCount: 1, installSize: 10, hashes: {}, binary: { commit: 'aaa', sourcePaths: 1 } };
    },
    send: async (c) => {
      sent.push(c);
      return { ok: true };
    },
  });

  assert.equal(result.seeded, true);
  assert.equal(result.sent, 0);
  assert.equal(sent.length, 0);
  assert.equal(analyzed.length, 1);
  assert.equal(result.state.seeded, true);
  assert.equal(Object.keys(result.state.metrics).length, 1);
});

test('runOnce publie un nouveau build après amorçage', async () => {
  const sent = [];
  const first = await builds.runOnce(builds.emptyState(), {
    snapshot: async () => snapshotOf([target()]),
    analyzeAll: false,
    webhook: true,
    now: () => 1000,
    send: async () => ({ ok: true }),
  });

  const result = await builds.runOnce(first.state, {
    snapshot: async () => snapshotOf([target({ manifest: { full: { host_version: [2, 0, 101240] } } })], 2000),
    analyzeAll: false,
    webhook: true,
    now: () => 2000,
    send: async (c) => {
      sent.push(c);
      return { ok: true };
    },
  });

  assert.equal(result.sent, 1);
  assert.equal(sent.length, 1);
  assert.match(JSON.stringify(sent[0]), /2\.0\.101240/);
});

test('runOnce n’envoie rien sans webhook', async () => {
  const first = await builds.runOnce(builds.emptyState(), {
    snapshot: async () => snapshotOf([target()]),
    analyzeAll: false,
    webhook: true,
    now: () => 1000,
  });
  const result = await builds.runOnce(first.state, {
    snapshot: async () => snapshotOf([target({ manifest: { full: { host_version: [2, 0, 101240] } } })], 2000),
    analyzeAll: false,
    webhook: false,
    now: () => 2000,
  });
  assert.equal(result.sent, 0);
  assert.equal(result.events.length, 1);
  // L'état ne bouge pas : le build sera annoncé au prochain passage avec webhook.
  assert.equal(result.state.targets['canary/win/x64'].version, '2.0.101223');
});

test('runOnce continue quand l’analyse échoue', async () => {
  const sent = [];
  const first = await builds.runOnce(builds.emptyState(), {
    snapshot: async () => snapshotOf([target()]),
    analyzeAll: false,
    webhook: true,
    now: () => 1000,
  });
  const result = await builds.runOnce(first.state, {
    snapshot: async () => snapshotOf([target({ manifest: { full: { host_version: [2, 0, 101240] } } })], 2000),
    analyzeAll: true,
    webhook: true,
    now: () => 2000,
    analyze: async () => ({ ok: false, reason: 'HTTP 500' }),
    send: async (c) => {
      sent.push(c);
      return { ok: true };
    },
  });
  assert.equal(result.sent, 1);
  assert.match(JSON.stringify(sent[0]), /mesures indisponibles/);
});

test('runOnce plafonne le nombre d’événements traités', async () => {
  const snapshotMany = snapshotOf(
    ['canary', 'development', 'ptb', 'stable', 'guild'].map((channel, i) =>
      target({ channel, manifest: { full: { host_version: [2, 0, 101223 + i] } } }),
    ),
    2000,
  );
  const sent = [];
  const result = await builds.runOnce(builds.emptyState(), {
    snapshot: async () => snapshotMany,
    analyzeAll: false,
    webhook: true,
    now: () => 2000,
    send: async (c) => {
      sent.push(c);
      return { ok: true };
    },
  });
  // Premier passage : amorçage, aucun envoi.
  assert.equal(result.sent, 0);
  assert.equal(sent.length, 0);

  const next = await builds.runOnce(result.state, {
    snapshot: async () =>
      snapshotOf(
        ['canary', 'development', 'ptb', 'stable', 'guild'].map((channel, i) =>
          target({ channel, manifest: { full: { host_version: [2, 0, 101300 + i] } } }),
        ),
        3000,
      ),
    analyzeAll: false,
    webhook: true,
    now: () => 3000,
    send: async (c) => {
      sent.push(c);
      return { ok: true };
    },
  });
  assert.ok(next.events.length <= 4);
  assert.ok(sent.length <= 4);
  assert.equal(next.sent, sent.length);
});
