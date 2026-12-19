'use strict';

/**
 * Suite approfondie « état & notifications » du collecteur mobile.
 *
 * Couvre la classification des canaux, la détection de changements (y compris
 * rebuilds, doublons et versions intermédiaires), les garde-fous d'état
 * (canaux indisponibles / régressions), la fusion des données externes, le
 * décodage des builds et la construction des messages Components V2.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Le module lit ce dossier au chargement : on isole avant le require.
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mobile-state-'));
process.env.MOBILE_VERSIONS_DATA_DIR = DATA_DIR;
delete process.env.MOBILE_WEBHOOK_URL;
delete process.env.DISCORD_WEBHOOK_URL;

const mobile = require('../src/mobile_versions.js');

const ch = (platform, channel, version, extra = {}) => ({
  platform,
  channel,
  version,
  build: extra.build ?? null,
  ...extra,
});

const snap = (...channels) => ({ channels });

// ── selectIosBetaFallback ─────────────────────────────

test('selectIosBetaFallback : aucune version stable → null', () => {
  assert.equal(mobile.selectIosBetaFallback(null, [], { version: '999.0' }), null);
});

test('selectIosBetaFallback : aucune version de repli → null', () => {
  assert.equal(mobile.selectIosBetaFallback('346.0', [], null), null);
});

test('selectIosBetaFallback : repli sans version → null', () => {
  assert.equal(mobile.selectIosBetaFallback('346.0', [], { build: '1' }), null);
});

test('selectIosBetaFallback : repli plus ancien que la stable → null', () => {
  assert.equal(mobile.selectIosBetaFallback('346.0', [], { version: '345.9' }), null);
});

test('selectIosBetaFallback : repli égal à la stable → null', () => {
  assert.equal(mobile.selectIosBetaFallback('346.0', [], { version: '346.0' }), null);
});

test('selectIosBetaFallback : repli plus récent → retenu', () => {
  const fb = { version: '347.0', build: '123' };
  assert.equal(mobile.selectIosBetaFallback('346.0', [], fb), fb);
});

test('selectIosBetaFallback : OTA déjà en avance → repli ignoré', () => {
  const fb = { version: '348.0' };
  assert.equal(mobile.selectIosBetaFallback('346.0', [{ version: '347.0' }], fb), null);
});

test('selectIosBetaFallback : OTA en retard ne bloque pas le repli', () => {
  const fb = { version: '347.0' };
  assert.equal(mobile.selectIosBetaFallback('346.0', [{ version: '345.0' }], fb), fb);
});

test('selectIosBetaFallback : otaVersions non tableau toléré', () => {
  const fb = { version: '347.0' };
  assert.equal(mobile.selectIosBetaFallback('346.0', 'nope', fb), fb);
});

test('selectIosBetaFallback : entrées nulles ignorées', () => {
  const fb = { version: '347.0' };
  assert.equal(mobile.selectIosBetaFallback('346.0', [null, {}], fb), fb);
});

// ── classifyIosChannels ───────────────────────────────

test('classifyIosChannels : toujours deux canaux, stable en tête', () => {
  const out = mobile.classifyIosChannels('346.0', {}, []);
  assert.equal(out.length, 2);
  assert.equal(out[0].channel, 'stable');
  assert.equal(out[1].channel, 'beta');
});

test('classifyIosChannels : stable porte les métadonnées App Store', () => {
  const out = mobile.classifyIosChannels('346.0', {
    size: '238 MB',
    requires: 'iOS 15.0+',
    artwork: 'https://example.test/a.png',
    releaseDate: '2026-09-01T00:00:00Z',
    releaseNotes: 'Fixes',
  }, []);
  const stable = out[0];
  assert.equal(stable.version, '346.0');
  assert.equal(stable.size, '238 MB');
  assert.equal(stable.requires, 'iOS 15.0+');
  assert.equal(stable.artwork, 'https://example.test/a.png');
  assert.equal(stable.releaseDate, '2026-09-01T00:00:00Z');
  assert.equal(stable.releaseNotes, 'Fixes');
  assert.equal(stable.source, 'itunes_lookup');
  assert.equal(stable.available, true);
});

test('classifyIosChannels : URL App Store contient l’identifiant', () => {
  const out = mobile.classifyIosChannels('346.0', {}, []);
  assert.match(out[0].storeUrl, /id985746746$/);
});

test('classifyIosChannels : stable absente → available false', () => {
  const out = mobile.classifyIosChannels(null, {}, []);
  assert.equal(out[0].version, null);
  assert.equal(out[0].available, false);
});

test('classifyIosChannels : bêta OTA en avance retenue', () => {
  const out = mobile.classifyIosChannels('346.0', {}, [{ version: '347.0', build: '42' }]);
  assert.equal(out[1].version, '347.0');
  assert.equal(out[1].build, '42');
  assert.equal(out[1].source, 'discord_ota_manifest');
  assert.equal(out[1].available, true);
});

test('classifyIosChannels : bêta OTA reprend l’artwork de la stable', () => {
  const out = mobile.classifyIosChannels('346.0', { artwork: 'https://example.test/a.png' }, [
    { version: '347.0' },
  ]);
  assert.equal(out[1].artwork, 'https://example.test/a.png');
});

test('classifyIosChannels : bêta OTA pointe TestFlight', () => {
  const out = mobile.classifyIosChannels('346.0', {}, [{ version: '347.0' }]);
  assert.match(out[1].storeUrl, /testflight/);
});

test('classifyIosChannels : OTA égale à la stable → pas de bêta', () => {
  const out = mobile.classifyIosChannels('346.0', {}, [{ version: '346.0' }]);
  assert.equal(out[1].version, null);
  assert.equal(out[1].available, false);
});

test('classifyIosChannels : OTA plus ancienne → pas de bêta', () => {
  const out = mobile.classifyIosChannels('346.0', {}, [{ version: '345.0' }]);
  assert.equal(out[1].version, null);
  assert.match(out[1].note, /pas en avance/i);
});

test('classifyIosChannels : première OTA en avance gagne', () => {
  const out = mobile.classifyIosChannels('346.0', {}, [
    { version: '348.0' },
    { version: '347.0' },
  ]);
  assert.equal(out[1].version, '348.0');
});

test('classifyIosChannels : repli TestFlight utilisé sans OTA en avance', () => {
  const out = mobile.classifyIosChannels('346.0', {}, [], { version: '347.0', build: '7' });
  assert.equal(out[1].version, '347.0');
  assert.equal(out[1].build, '7');
  assert.match(out[1].note, /secours/i);
});

test('classifyIosChannels : repli avec source personnalisée conservée', () => {
  const out = mobile.classifyIosChannels('346.0', {}, [], {
    version: '347.0',
    source: 'manual_seed',
  });
  assert.equal(out[1].source, 'manual_seed');
});

test('classifyIosChannels : repli ignoré quand stable absente', () => {
  const out = mobile.classifyIosChannels(null, {}, [], { version: '347.0' });
  assert.equal(out[1].version, null);
  assert.match(out[1].note, /Aucune version App Store/i);
});

test('classifyIosChannels : otaVersions non tableau toléré', () => {
  const out = mobile.classifyIosChannels('346.0', {}, undefined);
  assert.equal(out.length, 2);
  assert.equal(out[1].version, null);
});

test('classifyIosChannels : entrées OTA nulles ignorées', () => {
  const out = mobile.classifyIosChannels('346.0', {}, [null, {}, { version: '347.0' }]);
  assert.equal(out[1].version, '347.0');
});

// ── classifyAndroidChannels ───────────────────────────

test('classifyAndroidChannels : toujours trois canaux ordonnés', () => {
  const out = mobile.classifyAndroidChannels('346.0', [], null, null);
  assert.deepEqual(out.map((c) => c.channel), ['stable', 'beta', 'alpha']);
  assert.ok(out.every((c) => c.platform === 'android'));
});

test('classifyAndroidChannels : stable depuis le store', () => {
  const out = mobile.classifyAndroidChannels('346.0', [], null, null);
  assert.equal(out[0].version, '346.0');
  assert.equal(out[0].source, 'store');
  assert.equal(out[0].available, true);
});

test('classifyAndroidChannels : source de store personnalisée', () => {
  const out = mobile.classifyAndroidChannels('346.0', [], null, null, { storeSource: 'play_html' });
  assert.equal(out[0].source, 'play_html');
});

test('classifyAndroidChannels : OTA identique enrichit la stable', () => {
  const out = mobile.classifyAndroidChannels('346.0', [
    { version: '346.0', build: '34600800000000', commit: 'abc', releaseName: 'r' },
  ], null, null);
  assert.equal(out[0].build, '34600800000000');
  assert.equal(out[0].commit, 'abc');
  assert.equal(out[0].releaseName, 'r');
  assert.equal(out[0].source, 'discord_ota_manifest');
});

test('classifyAndroidChannels : OTA sert de stable si le store échoue', () => {
  const out = mobile.classifyAndroidChannels(null, [
    { version: '346.0', build: '34600800000000' },
  ], null, null);
  assert.equal(out[0].version, '346.0');
  assert.equal(out[0].source, 'discord_ota_manifest');
});

test('classifyAndroidChannels : aucune source → stable indisponible', () => {
  const out = mobile.classifyAndroidChannels(null, [], null, null);
  assert.equal(out[0].version, null);
  assert.equal(out[0].available, false);
  assert.match(out[0].note, /Aucune source publique de version Android/i);
});

test('classifyAndroidChannels : bêta décodée du track 1', () => {
  const out = mobile.classifyAndroidChannels('346.0', [
    { version: '347.0', build: '34710800000000' },
  ], null, null);
  assert.equal(out[1].version, '347.0');
  assert.equal(out[1].build, '34710800000000');
  assert.match(out[1].note, /Track bêta décodé/);
});

test('classifyAndroidChannels : alpha décodée du track 2', () => {
  const out = mobile.classifyAndroidChannels('346.0', [
    { version: '347.0', build: '34720700000000' },
  ], null, null);
  assert.equal(out[2].version, '347.0');
  assert.match(out[2].note, /Track alpha décodé/);
});

test('classifyAndroidChannels : bêta et alpha distinctes sur le même run', () => {
  const out = mobile.classifyAndroidChannels('346.0', [
    { version: '347.0', build: '34710800000000' },
    { version: '347.1', build: '34720700000000' },
  ], null, null);
  assert.equal(out[1].version, '347.0');
  assert.equal(out[2].version, '347.1');
});

test('classifyAndroidChannels : label Aptoide utilisé sans track décodé', () => {
  const out = mobile.classifyAndroidChannels('346.0', [], { version: '347.0', source: 'aptoide', date: '2026-09-22' }, null);
  assert.equal(out[1].version, '347.0');
  assert.equal(out[1].source, 'aptoide');
  assert.match(out[1].note, /Canal indiqué par/);
});

test('classifyAndroidChannels : label Aptoide sans date → note simple', () => {
  const out = mobile.classifyAndroidChannels('346.0', [], { version: '347.0', source: 'aptoide' }, null);
  assert.equal(out[1].note, 'Canal indiqué par la source');
});

test('classifyAndroidChannels : label Aptoide enrichi par le build OTA', () => {
  const out = mobile.classifyAndroidChannels('346.0', [
    { version: '347.0', build: '34710800000000', commit: 'c0ffee' },
  ], { version: '347.0', source: 'aptoide' }, null);
  assert.equal(out[1].build, '34710800000000');
  assert.equal(out[1].commit, 'c0ffee');
});

test('classifyAndroidChannels : label alpha APKMirror utilisé', () => {
  const out = mobile.classifyAndroidChannels('346.0', [], null, { version: '347.2', source: 'apkmirror' });
  assert.equal(out[2].version, '347.2');
  assert.equal(out[2].source, 'apkmirror');
});

test('classifyAndroidChannels : deux OTA en avance → bêta inférée sur la 2e', () => {
  const out = mobile.classifyAndroidChannels('346.0', [
    { version: '348.0', build: '34830800000000' },
    { version: '347.0', build: '34730800000000' },
  ], null, null);
  assert.equal(out[1].version, '347.0');
  assert.match(out[1].note, /bêta inférée/);
});

test('classifyAndroidChannels : une seule OTA en avance → bêta indéterminée', () => {
  const out = mobile.classifyAndroidChannels('346.0', [
    { version: '347.0', build: '34730800000000' },
  ], null, null);
  assert.equal(out[1].version, null);
  assert.match(out[1].note, /canal indéterminé/);
});

test('classifyAndroidChannels : pas d’OTA en avance → note explicite', () => {
  const out = mobile.classifyAndroidChannels('346.0', [], null, null);
  assert.equal(out[1].version, null);
  assert.match(out[1].note, /Aucune version OTA en avance/);
});

test('classifyAndroidChannels : alpha inférée quand bêta prend une OTA', () => {
  const out = mobile.classifyAndroidChannels('346.0', [
    { version: '348.0', build: '34830800000000' },
    { version: '347.0', build: '34730800000000' },
  ], null, null);
  assert.equal(out[2].version, '348.0');
  assert.match(out[2].note, /alpha inférée/);
});

test('classifyAndroidChannels : aucune alpha trouvée', () => {
  const out = mobile.classifyAndroidChannels('346.0', [], null, null);
  assert.equal(out[2].version, null);
  assert.match(out[2].note, /Aucune version alpha/);
});

test('classifyAndroidChannels : OTA non tableau toléré', () => {
  const out = mobile.classifyAndroidChannels('346.0', undefined, null, null);
  assert.equal(out[0].version, '346.0');
  assert.equal(out[1].version, null);
});

test('classifyAndroidChannels : toutes les entrées pointent Play Store', () => {
  const out = mobile.classifyAndroidChannels('346.0', [], null, null);
  for (const c of out) assert.match(c.storeUrl, /play\.google\.com/);
});

// ── preferNewerTrackVersion ───────────────────────────

test('preferNewerTrackVersion : candidat sans version → courant', () => {
  const cur = { version: '346.0' };
  assert.equal(mobile.preferNewerTrackVersion(cur, { build: '1' }), cur);
});

test('preferNewerTrackVersion : aucun courant → candidat', () => {
  const cand = { version: '346.0' };
  assert.equal(mobile.preferNewerTrackVersion(null, cand), cand);
});

test('preferNewerTrackVersion : candidat plus récent → candidat', () => {
  const cand = { version: '347.0' };
  assert.equal(mobile.preferNewerTrackVersion({ version: '346.0' }, cand), cand);
});

test('preferNewerTrackVersion : candidat plus ancien → courant', () => {
  const cur = { version: '347.0' };
  assert.equal(mobile.preferNewerTrackVersion(cur, { version: '346.0' }), cur);
});

test('preferNewerTrackVersion : égalité conserve le courant', () => {
  const cur = { version: '347.0', note: 'old' };
  assert.equal(mobile.preferNewerTrackVersion(cur, { version: '347.0', note: 'new' }), cur);
});

test('preferNewerTrackVersion : ni l’un ni l’autre → null', () => {
  assert.equal(mobile.preferNewerTrackVersion(null, null), null);
});

// ── mergeExternalVersionData ──────────────────────────

test('mergeExternalVersionData : conserve beta/alpha précédents si absents', () => {
  const prev = { android: { beta: { version: '347.0' }, alpha: { version: '348.0' } } };
  const out = mobile.mergeExternalVersionData(prev, { android: {} });
  assert.equal(out.android.beta.version, '347.0');
  assert.equal(out.android.alpha.version, '348.0');
});

test('mergeExternalVersionData : candidat plus récent remplace', () => {
  const prev = { android: { beta: { version: '347.0' } } };
  const out = mobile.mergeExternalVersionData(prev, { android: { beta: { version: '348.0' } } });
  assert.equal(out.android.beta.version, '348.0');
});

test('mergeExternalVersionData : candidat plus ancien ignoré', () => {
  const prev = { android: { beta: { version: '348.0' } } };
  const out = mobile.mergeExternalVersionData(prev, { android: { beta: { version: '347.0' } } });
  assert.equal(out.android.beta.version, '348.0');
});

test('mergeExternalVersionData : ios beta suit preferNewerTrackVersion', () => {
  const prev = { ios: { beta: { version: '348.0' } } };
  const out = mobile.mergeExternalVersionData(prev, { ios: { beta: { version: '347.0' } } });
  assert.equal(out.ios.beta.version, '348.0');
});

test('mergeExternalVersionData : sources fusionnées', () => {
  const out = mobile.mergeExternalVersionData(
    { sources: { aptoide: '2026-09-01' } },
    { sources: { apkmirror: '2026-09-02' } },
  );
  assert.deepEqual(out.sources, { aptoide: '2026-09-01', apkmirror: '2026-09-02' });
});

test('mergeExternalVersionData : autres clés racine préservées', () => {
  const out = mobile.mergeExternalVersionData({ keep: 1 }, { next: 2 });
  assert.equal(out.keep, 1);
  assert.equal(out.next, 2);
});

test('mergeExternalVersionData : entrées non objet tolérées', () => {
  const out = mobile.mergeExternalVersionData(null, undefined);
  assert.equal(out.android.beta, null);
  assert.equal(out.android.alpha, null);
});

test('mergeExternalVersionData : n’altère pas l’objet précédent', () => {
  const prev = { android: { beta: { version: '347.0' } } };
  mobile.mergeExternalVersionData(prev, { android: { beta: { version: '349.0' } } });
  assert.equal(prev.android.beta.version, '347.0');
});

// ── parseAndroidDataminingCommits ─────────────────────

const commit = (message, date = '2026-09-01T00:00:00Z') => ({
  commit: { message, author: { date } },
});

test('parseAndroidDataminingCommits : non tableau → null', () => {
  assert.equal(mobile.parseAndroidDataminingCommits(null), null);
  assert.equal(mobile.parseAndroidDataminingCommits({}), null);
});

test('parseAndroidDataminingCommits : titre bêta valide', () => {
  const out = mobile.parseAndroidDataminingCommits([commit('347.1 (347101) beta build')]);
  assert.equal(out.beta.version, '347.1');
  assert.equal(out.beta.track, 1);
});

test('parseAndroidDataminingCommits : titre alpha valide', () => {
  const out = mobile.parseAndroidDataminingCommits([commit('347.2 (347202) runtime')]);
  assert.equal(out.alpha.version, '347.2');
  assert.equal(out.alpha.track, 2);
});

test('parseAndroidDataminingCommits : titre vide ignoré', () => {
  assert.equal(mobile.parseAndroidDataminingCommits([commit(''), commit('merge branch')]), null);
});

test('parseAndroidDataminingCommits : incohérence version/build ignorée', () => {
  assert.equal(mobile.parseAndroidDataminingCommits([commit('347.1 (348202) runtime')]), null);
});

test('parseAndroidDataminingCommits : incohérence de mineure ignorée', () => {
  assert.equal(mobile.parseAndroidDataminingCommits([commit('347.1 (347208) runtime')]), null);
});

test('parseAndroidDataminingCommits : track 0 ignoré', () => {
  assert.equal(mobile.parseAndroidDataminingCommits([commit('347.1 (347008) runtime')]), null);
});

test('parseAndroidDataminingCommits : track 3 ignoré', () => {
  assert.equal(mobile.parseAndroidDataminingCommits([commit('347.1 (347308) runtime')]), null);
});

test('parseAndroidDataminingCommits : versions listées par track, triées', () => {
  const out = mobile.parseAndroidDataminingCommits([
    commit('347.1 (347101) beta build'),
    commit('348.2 (348102) beta build'),
  ]);
  assert.deepEqual(out.versions.beta, ['348.2', '347.1']);
});

test('parseAndroidDataminingCommits : dernière version retenue', () => {
  const out = mobile.parseAndroidDataminingCommits([
    commit('347.1 (347101) beta build'),
    commit('348.2 (348102) beta build'),
  ]);
  assert.equal(out.beta.version, '348.2');
});

test('parseAndroidDataminingCommits : date invalide → null', () => {
  const out = mobile.parseAndroidDataminingCommits([commit('347.1 (347101) beta build', 'nope')]);
  assert.equal(out.beta.date, null);
});

test('parseAndroidDataminingCommits : source étiquetée', () => {
  const out = mobile.parseAndroidDataminingCommits([commit('347.1 (347101) beta build')]);
  assert.equal(out.source, 'datamining_commits');
});

test('parseAndroidDataminingCommits : versions dédupliquées', () => {
  const out = mobile.parseAndroidDataminingCommits([
    commit('347.1 (347101) beta build'),
    commit('347.1 (347101) beta build'),
  ]);
  assert.deepEqual(out.versions.beta, ['347.1']);
});

test('parseAndroidDataminingCommits : entrées sans commit tolérées', () => {
  assert.equal(mobile.parseAndroidDataminingCommits([null, {}, { commit: {} }]), null);
});

// ── decodeAndroidBuild et cie ─────────────────────────

test('decodeAndroidBuild : build stable décodé', () => {
  assert.deepEqual(mobile.decodeAndroidBuild('35910800000000'), {
    version: '359.8', track: 1, trackName: 'beta',
  });
});

test('decodeAndroidBuild : track alpha', () => {
  assert.equal(mobile.decodeAndroidBuild('35920700000000').trackName, 'alpha');
});

test('decodeAndroidBuild : track dev', () => {
  assert.equal(mobile.decodeAndroidBuild('35930000000000').trackName, 'dev');
});

test('decodeAndroidBuild : track inconnu étiqueté unknown', () => {
  assert.equal(mobile.decodeAndroidBuild('35990000000000').trackName, 'unknown');
});

test('decodeAndroidBuild : format invalide → null', () => {
  assert.equal(mobile.decodeAndroidBuild('123'), null);
  assert.equal(mobile.decodeAndroidBuild(null), null);
  assert.equal(mobile.decodeAndroidBuild('abcdefghijklmn'), null);
});

test('bumpKind : changement de majeure', () => {
  assert.equal(mobile.bumpKind('346.1', '347.0'), 'major');
});

test('bumpKind : mineure incrémentée', () => {
  assert.equal(mobile.bumpKind('347.1', '347.2'), 'minor');
});

test('bumpKind : version identique → null', () => {
  assert.equal(mobile.bumpKind('347.1', '347.1'), null);
});

test('bumpKind : régression → null', () => {
  assert.equal(mobile.bumpKind('347.2', '347.1'), null);
});

test('bumpKind : entrée manquante → null', () => {
  assert.equal(mobile.bumpKind(null, '347.1'), null);
  assert.equal(mobile.bumpKind('347.1', undefined), null);
});

test('colorFor : couleurs stables/beta/alpha', () => {
  assert.equal(mobile.colorFor('stable'), 0x57f287);
  assert.equal(mobile.colorFor('beta'), 0xe67e22);
  assert.equal(mobile.colorFor('alpha'), 0xfee75c);
});

test('colorFor : canal inconnu → couleur stable', () => {
  assert.equal(mobile.colorFor('dev'), 0x57f287);
});

test('discordTime : timestamp absolu et relatif', () => {
  const out = mobile.discordTime('2026-09-01T00:00:00Z');
  assert.match(out, /^<t:\d+:f> · <t:\d+:R>$/);
});

test('discordTime : sans relatif', () => {
  assert.match(mobile.discordTime('2026-09-01T00:00:00Z', false), /^<t:\d+:f>$/);
});

test('discordTime : date invalide → null', () => {
  assert.equal(mobile.discordTime('pas une date'), null);
  assert.equal(mobile.discordTime(null), null);
});

test('trimText : texte court inchangé', () => {
  assert.equal(mobile.trimText('court', 20), 'court');
});

test('trimText : coupe sur un mot et ajoute une ellipse', () => {
  const out = mobile.trimText('mot '.repeat(20), 30);
  assert.ok(out.endsWith('…'));
  assert.ok(out.length <= 31);
});

test('trimText : sans espace coupe net', () => {
  const out = mobile.trimText('a'.repeat(50), 20);
  assert.equal(out, 'a'.repeat(20) + '…');
});

test('trimText : sauts de ligne normalisés', () => {
  assert.equal(mobile.trimText('a\r\nb', 20), 'a\nb');
});

test('trimText : entrée nulle → chaîne vide', () => {
  assert.equal(mobile.trimText(null, 10), '');
});

// ── detectChanges ─────────────────────────────────────

test('detectChanges : aucun état précédent → tout est nouveau', () => {
  const { changes } = mobile.detectChanges(null, snap(ch('ios', 'stable', '346.0')));
  assert.equal(changes.length, 1);
  assert.equal(changes[0].type, 'new');
  assert.equal(changes[0].previous, null);
});

test('detectChanges : version identique → aucun changement', () => {
  const prev = snap(ch('ios', 'stable', '346.0'));
  const { changes } = mobile.detectChanges({ channels: prev.channels }, snap(ch('ios', 'stable', '346.0')));
  assert.equal(changes.length, 0);
});

test('detectChanges : version supérieure → updated', () => {
  const { changes } = mobile.detectChanges(
    { channels: [ch('ios', 'stable', '346.0')] },
    snap(ch('ios', 'stable', '347.0')),
  );
  assert.equal(changes[0].type, 'updated');
  assert.equal(changes[0].fp, 'ios|stable|347.0');
});

test('detectChanges : régression ignorée', () => {
  const { changes } = mobile.detectChanges(
    { channels: [ch('ios', 'stable', '347.0')] },
    snap(ch('ios', 'stable', '346.0')),
  );
  assert.equal(changes.length, 0);
});

test('detectChanges : canal sans version ignoré', () => {
  const { changes } = mobile.detectChanges(null, snap(ch('ios', 'beta', null)));
  assert.equal(changes.length, 0);
});

test('detectChanges : canal marqué stale ignoré', () => {
  const { changes } = mobile.detectChanges(null, snap(ch('ios', 'beta', '347.0', { stale: true })));
  assert.equal(changes.length, 0);
});

test('detectChanges : empreinte déjà notifiée ignorée', () => {
  const { changes } = mobile.detectChanges(
    { channels: [], notifiedFingerprints: ['ios|stable|346.0'] },
    snap(ch('ios', 'stable', '346.0')),
  );
  assert.equal(changes.length, 0);
});

test('detectChanges : rebuild détecté quand le build change', () => {
  const { changes } = mobile.detectChanges(
    { channels: [ch('android', 'beta', '347.0', { build: '34710800000000' })] },
    snap(ch('android', 'beta', '347.0', { build: '34710100000000' })),
  );
  assert.equal(changes[0].type, 'rebuild');
  assert.equal(changes[0].fp, 'android|beta|347.0|34710100000000');
});

test('detectChanges : rebuild déjà notifié ignoré', () => {
  const { changes } = mobile.detectChanges(
    {
      channels: [ch('android', 'beta', '347.0', { build: '34710800000000' })],
      notifiedFingerprints: ['android|beta|347.0|34710100000000'],
    },
    snap(ch('android', 'beta', '347.0', { build: '34710100000000' })),
  );
  assert.equal(changes.length, 0);
});

test('detectChanges : build précédent absent → pas de rebuild', () => {
  const { changes } = mobile.detectChanges(
    { channels: [ch('android', 'beta', '347.0')] },
    snap(ch('android', 'beta', '347.0', { build: '34710100000000' })),
  );
  assert.equal(changes.length, 0);
});

test('detectChanges : versions intermédiaires OTA signalées', () => {
  const { changes } = mobile.detectChanges(
    { channels: [ch('android', 'stable', '346.0')] },
    {
      channels: [ch('android', 'stable', '348.0')],
      otaIndex: {
        android: [
          { version: '348.0', build: '34800800000000' },
          { version: '347.0', build: '34700800000000' },
        ],
      },
    },
  );
  assert.deepEqual(changes[0].skipped, ['347.0']);
});

test('detectChanges : pas de skipped quand rien entre les deux', () => {
  const { changes } = mobile.detectChanges(
    { channels: [ch('android', 'stable', '347.0')] },
    { channels: [ch('android', 'stable', '348.0')], otaIndex: { android: [] } },
  );
  assert.equal(changes[0].skipped, undefined);
});

test('detectChanges : empreintes retournées incluent les précédentes', () => {
  const { notified } = mobile.detectChanges(
    { channels: [], notifiedFingerprints: ['ios|stable|346.0'] },
    snap(ch('ios', 'stable', '347.0')),
  );
  assert.ok(notified.has('ios|stable|346.0'));
});

test('detectChanges : canaux suivis indépendamment', () => {
  const { changes } = mobile.detectChanges(
    { channels: [ch('ios', 'stable', '346.0'), ch('android', 'stable', '346.0')] },
    snap(ch('ios', 'stable', '347.0'), ch('android', 'stable', '346.0')),
  );
  assert.equal(changes.length, 1);
  assert.equal(changes[0].channel.platform, 'ios');
});

test('detectChanges : snapshot sans channels toléré', () => {
  assert.deepEqual(mobile.detectChanges(null, {}).changes, []);
});

// ── intermediateVersions ──────────────────────────────

test('intermediateVersions : exclut les bornes', () => {
  const snapshot = {
    otaIndex: { android: [{ version: '347.0', build: '34700800000000' }] },
  };
  const out = mobile.intermediateVersions(snapshot, ch('android', 'stable', '348.0'), '346.0', '348.0');
  assert.deepEqual(out, ['347.0']);
});

test('intermediateVersions : filtre par track stable', () => {
  const snapshot = {
    otaIndex: {
      android: [
        { version: '347.0', build: '34710800000000' },
        { version: '347.1', build: '34700800000000' },
      ],
    },
  };
  const out = mobile.intermediateVersions(snapshot, ch('android', 'stable', '348.0'), '346.0', '348.0');
  assert.deepEqual(out, ['347.1']);
});

test('intermediateVersions : inclut les versions de miroirs', () => {
  const snapshot = { sources: { androidTrackVersions: { beta: ['347.5'] } } };
  const out = mobile.intermediateVersions(snapshot, ch('android', 'beta', '348.0'), '347.0', '348.0');
  assert.deepEqual(out, ['347.5']);
});

test('intermediateVersions : triées par version', () => {
  const snapshot = {
    otaIndex: {
      android: [
        { version: '347.10', build: '34701000000000' },
        { version: '347.9', build: '34700900000000' },
      ],
    },
  };
  const out = mobile.intermediateVersions(snapshot, ch('android', 'stable', '348.0'), '346.0', '348.0');
  assert.deepEqual(out, ['347.9', '347.10']);
});

test('intermediateVersions : bornes invalides → tableau vide', () => {
  assert.deepEqual(mobile.intermediateVersions({}, ch('android', 'stable', '348.0'), null, '348.0'), []);
  assert.deepEqual(mobile.intermediateVersions({}, ch('android', 'stable', '348.0'), '348.0', '348.0'), []);
});

test('intermediateVersions : snapshot vide toléré', () => {
  assert.deepEqual(mobile.intermediateVersions(null, ch('android', 'stable', '348.0'), '346.0', '348.0'), []);
});

// ── preserveUnavailableChannels ───────────────────────

test('preserveUnavailableChannels : version manquante restaurée en stale', () => {
  const snapshot = snap(ch('ios', 'beta', null, { available: false }));
  mobile.preserveUnavailableChannels({ channels: [ch('ios', 'beta', '347.0')] }, snapshot);
  assert.equal(snapshot.channels[0].version, '347.0');
  assert.equal(snapshot.channels[0].stale, true);
  assert.match(snapshot.channels[0].staleReason, /No current version/);
});

test('preserveUnavailableChannels : canal absent réinjecté en stale', () => {
  const snapshot = snap(ch('ios', 'stable', '346.0'));
  mobile.preserveUnavailableChannels(
    { channels: [ch('ios', 'stable', '346.0'), ch('android', 'alpha', '348.0')] },
    snapshot,
  );
  const alpha = snapshot.channels.find((c) => c.channel === 'alpha');
  assert.equal(alpha.version, '348.0');
  assert.equal(alpha.stale, true);
  assert.match(alpha.staleReason, /missing from current source/);
});

test('preserveUnavailableChannels : version présente non modifiée', () => {
  const snapshot = snap(ch('ios', 'stable', '347.0'));
  mobile.preserveUnavailableChannels({ channels: [ch('ios', 'stable', '346.0')] }, snapshot);
  assert.equal(snapshot.channels[0].version, '347.0');
  assert.equal(snapshot.channels[0].stale, undefined);
});

test('preserveUnavailableChannels : aucun état précédent → inchangé', () => {
  const snapshot = snap(ch('ios', 'beta', null));
  mobile.preserveUnavailableChannels(null, snapshot);
  assert.equal(snapshot.channels[0].version, null);
  assert.equal(snapshot.channels.length, 1);
});

test('preserveUnavailableChannels : état précédent sans version ignoré', () => {
  const snapshot = snap(ch('ios', 'beta', null));
  mobile.preserveUnavailableChannels({ channels: [ch('ios', 'beta', null)] }, snapshot);
  assert.equal(snapshot.channels[0].version, null);
  assert.equal(snapshot.channels[0].stale, undefined);
});

test('preserveUnavailableChannels : snapshot sans channels toléré', () => {
  const snapshot = {};
  mobile.preserveUnavailableChannels({ channels: [ch('ios', 'stable', '346.0')] }, snapshot);
  assert.equal(snapshot.channels.length, 1);
  assert.equal(snapshot.channels[0].stale, true);
});

// ── preserveRegressedChannels ─────────────────────────

test('preserveRegressedChannels : régression remplacée par l’ancienne version', () => {
  const snapshot = snap(ch('ios', 'stable', '346.0'));
  mobile.preserveRegressedChannels({ channels: [ch('ios', 'stable', '347.0')] }, snapshot);
  assert.equal(snapshot.channels[0].version, '347.0');
  assert.equal(snapshot.channels[0].stale, true);
  assert.match(snapshot.channels[0].staleReason, /^Version régressée ignorée/);
});

test('preserveRegressedChannels : progression conservée telle quelle', () => {
  const snapshot = snap(ch('ios', 'stable', '348.0'));
  mobile.preserveRegressedChannels({ channels: [ch('ios', 'stable', '347.0')] }, snapshot);
  assert.equal(snapshot.channels[0].version, '348.0');
  assert.equal(snapshot.channels[0].stale, undefined);
});

test('preserveRegressedChannels : égalité conservée', () => {
  const snapshot = snap(ch('ios', 'stable', '347.0'));
  mobile.preserveRegressedChannels({ channels: [ch('ios', 'stable', '347.0')] }, snapshot);
  assert.equal(snapshot.channels[0].stale, undefined);
});

test('preserveRegressedChannels : canal inconnu du précédent ignoré', () => {
  const snapshot = snap(ch('ios', 'beta', '347.0'));
  mobile.preserveRegressedChannels({ channels: [] }, snapshot);
  assert.equal(snapshot.channels[0].version, '347.0');
});

test('preserveRegressedChannels : canal sans version conservé', () => {
  const snapshot = snap(ch('ios', 'beta', null));
  mobile.preserveRegressedChannels({ channels: [ch('ios', 'beta', '347.0')] }, snapshot);
  assert.equal(snapshot.channels[0].version, null);
});

test('preserveRegressedChannels : snapshot vide toléré', () => {
  const snapshot = {};
  assert.doesNotThrow(() => mobile.preserveRegressedChannels(null, snapshot));
  assert.deepEqual(snapshot.channels, []);
});

// ── Components V2 ─────────────────────────────────────

const textOf = (comps) => JSON.stringify(comps);

test('buildReleaseComponents : titre App Store pour iOS stable', () => {
  const comps = mobile.buildReleaseComponents({
    type: 'new', channel: ch('ios', 'stable', '346.0'), previous: null,
  });
  assert.match(textOf(comps), /Nouvelle version App Store/);
});

test('buildReleaseComponents : titre TestFlight pour iOS bêta', () => {
  const comps = mobile.buildReleaseComponents({
    type: 'new', channel: ch('ios', 'beta', '347.0'), previous: null,
  });
  assert.match(textOf(comps), /Nouvelle version TestFlight/);
});

test('buildReleaseComponents : titre Android par track', () => {
  const comps = mobile.buildReleaseComponents({
    type: 'new', channel: ch('android', 'alpha', '348.0'), previous: null,
  });
  assert.match(textOf(comps), /Nouvelle version Android Alpha/);
});

test('buildReleaseComponents : nouveauté affichée sans flèche', () => {
  const comps = mobile.buildReleaseComponents({
    type: 'new', channel: ch('ios', 'stable', '346.0'), previous: null,
  });
  const body = textOf(comps);
  assert.match(body, /Première détection/);
  assert.match(body, /### 346\.0/);
  assert.doesNotMatch(body, /### .* → /);
});

test('buildReleaseComponents : mise à jour affiche la flèche', () => {
  const comps = mobile.buildReleaseComponents({
    type: 'updated',
    channel: ch('ios', 'stable', '347.0'),
    previous: { version: '346.0' },
  });
  assert.match(textOf(comps), /### 346\.0 → 347\.0/);
  assert.match(textOf(comps), /Mise à jour majeure/);
});

test('buildReleaseComponents : bump mineur étiqueté', () => {
  const comps = mobile.buildReleaseComponents({
    type: 'updated',
    channel: ch('android', 'stable', '347.2'),
    previous: { version: '347.1' },
  });
  assert.match(textOf(comps), /Mise à jour mineure/);
});

test('buildReleaseComponents : rebuild affiche l’ancien build', () => {
  const comps = mobile.buildReleaseComponents({
    type: 'rebuild',
    channel: ch('android', 'beta', '347.0', { build: '34710100000000' }),
    previous: { version: '347.0', build: '34710800000000' },
  });
  const body = textOf(comps);
  assert.match(body, /Nouveau build/);
  assert.match(body, /Build précédent/);
  assert.match(body, /34710800000000/);
});

test('buildReleaseComponents : build Android décodé avec son track', () => {
  const comps = mobile.buildReleaseComponents({
    type: 'new',
    channel: ch('android', 'beta', '347.0', { build: '34710100000000' }),
    previous: null,
  });
  assert.match(textOf(comps), /canal 1 \(beta\)/);
});

test('buildReleaseComponents : versions intermédiaires listées', () => {
  const comps = mobile.buildReleaseComponents({
    type: 'updated',
    channel: ch('android', 'stable', '348.0'),
    previous: { version: '346.0' },
    skipped: ['347.0', '347.1'],
  });
  const body = textOf(comps);
  assert.match(body, /Aussi publiées depuis le dernier contrôle/);
  assert.match(body, /347\.0/);
});

test('buildReleaseComponents : plus de 15 intermédiaires résumées', () => {
  const skipped = Array.from({ length: 20 }, (_, i) => `347.${i + 1}`);
  const comps = mobile.buildReleaseComponents({
    type: 'updated',
    channel: ch('android', 'stable', '348.0'),
    previous: { version: '346.0' },
    skipped,
  });
  assert.match(textOf(comps), /\+5/);
});

test('buildReleaseComponents : métadonnées build/commit/taille affichées', () => {
  const comps = mobile.buildReleaseComponents({
    type: 'new',
    channel: ch('android', 'stable', '347.0', {
      build: '34700800000000', commit: 'abcdef1234567890', size: '150 MB', requires: 'Android 9+',
    }),
    previous: null,
  });
  const body = textOf(comps);
  assert.match(body, /abcdef123456/);
  assert.match(body, /150 MB/);
  assert.match(body, /Android 9\+/);
});

test('buildReleaseComponents : notes de version en citation', () => {
  const comps = mobile.buildReleaseComponents({
    type: 'new',
    channel: ch('ios', 'stable', '346.0', { releaseNotes: 'Ligne 1\nLigne 2' }),
    previous: null,
  });
  const body = textOf(comps);
  assert.match(body, /Nouveautés/);
  assert.match(body, /> Ligne 1/);
});

test('buildReleaseComponents : artwork intégré en section média', () => {
  const comps = mobile.buildReleaseComponents({
    type: 'new',
    channel: ch('ios', 'stable', '346.0', { artwork: 'https://example.test/a.png' }),
    previous: null,
  });
  assert.equal(comps[0].type, 9);
  assert.equal(comps[0].accessory.media.url, 'https://example.test/a.png');
});

test('buildReleaseComponents : artwork non http ignoré', () => {
  const comps = mobile.buildReleaseComponents({
    type: 'new',
    channel: ch('ios', 'stable', '346.0', { artwork: 'javascript:alert(1)' }),
    previous: null,
  });
  assert.notEqual(comps[0].type, 9);
});

test('buildReleaseComponents : boutons iOS stable', () => {
  const comps = mobile.buildReleaseComponents({
    type: 'new', channel: ch('ios', 'stable', '346.0'), previous: null,
  });
  const row = comps.find((c) => c.type === 1);
  assert.equal(row.components.length, 1);
});

test('buildReleaseComponents : boutons iOS bêta incluent TestFlight', () => {
  const comps = mobile.buildReleaseComponents({
    type: 'new', channel: ch('ios', 'beta', '347.0'), previous: null,
  });
  assert.match(textOf(comps.find((c) => c.type === 1)), /Rejoindre TestFlight/);
});

test('buildReleaseComponents : boutons Android alpha incluent APKMirror et Aptoide', () => {
  const comps = mobile.buildReleaseComponents({
    type: 'new', channel: ch('android', 'alpha', '348.0'), previous: null,
  });
  const row = textOf(comps.find((c) => c.type === 1));
  assert.match(row, /APKMirror/);
  assert.match(row, /Aptoide/);
});

test('buildReleaseComponents : pied de page avec source lisible', () => {
  const comps = mobile.buildReleaseComponents({
    type: 'new', channel: ch('android', 'stable', '347.0', { source: 'play_html' }), previous: null,
  });
  assert.match(textOf(comps), /source : Google Play/);
});

test('buildReleaseComponents : note tronquée dans le pied de page', () => {
  const comps = mobile.buildReleaseComponents({
    type: 'new',
    channel: ch('android', 'stable', '347.0', { note: 'n'.repeat(200) }),
    previous: null,
  });
  assert.match(textOf(comps), /n{80}/);
  assert.doesNotMatch(textOf(comps), /n{81}/);
});

test('buildReleaseComponents : canal sans build ne produit pas de ligne Build', () => {
  const comps = mobile.buildReleaseComponents({
    type: 'new', channel: ch('ios', 'stable', '346.0'), previous: null,
  });
  assert.doesNotMatch(textOf(comps), /\*\*Build\*\*/);
});

test('buildSummaryComponents : compte les versions et regroupe par plateforme', () => {
  const comps = mobile.buildSummaryComponents([
    { type: 'new', channel: ch('ios', 'stable', '347.0'), previous: null },
    { type: 'updated', channel: ch('android', 'beta', '348.0'), previous: { version: '347.0' } },
  ]);
  const body = textOf(comps);
  assert.match(body, /2 nouvelles versions/);
  assert.match(body, /iOS/);
  assert.match(body, /Android/);
});

test('buildSummaryComponents : singulier pour une seule version', () => {
  const comps = mobile.buildSummaryComponents([
    { type: 'new', channel: ch('ios', 'stable', '347.0'), previous: null },
  ]);
  assert.match(textOf(comps), /1 nouvelle version\b/);
});

test('buildSummaryComponents : flèche quand version précédente connue', () => {
  const comps = mobile.buildSummaryComponents([
    { type: 'updated', channel: ch('ios', 'stable', '347.0'), previous: { version: '346.0' } },
  ]);
  assert.match(textOf(comps), /346\.0 → \*\*347\.0\*\*/);
});

test('buildSummaryComponents : mention (new) sans précédent', () => {
  const comps = mobile.buildSummaryComponents([
    { type: 'new', channel: ch('ios', 'stable', '347.0'), previous: null },
  ]);
  assert.match(textOf(comps), /\(nouvelle\)/);
});

test('sortChanges : iOS avant Android puis stable → alpha', () => {
  const ordered = mobile.sortChanges([
    { channel: ch('android', 'alpha', '1.0') },
    { channel: ch('ios', 'beta', '1.0') },
    { channel: ch('android', 'stable', '1.0') },
    { channel: ch('ios', 'stable', '1.0') },
  ]);
  assert.deepEqual(ordered.map((c) => `${c.channel.platform}/${c.channel.channel}`), [
    'ios/stable', 'ios/beta', 'android/stable', 'android/alpha',
  ]);
});

test('sortChanges : ne mute pas le tableau d’origine', () => {
  const input = [
    { channel: ch('android', 'stable', '1.0') },
    { channel: ch('ios', 'stable', '1.0') },
  ];
  mobile.sortChanges(input);
  assert.equal(input[0].channel.platform, 'android');
});

test('sortChanges : plateforme inconnue reléguée en fin', () => {
  const ordered = mobile.sortChanges([
    { channel: ch('windows', 'stable', '1.0') },
    { channel: ch('ios', 'stable', '1.0') },
  ]);
  assert.equal(ordered[0].channel.platform, 'ios');
});

// ── deliverChanges / holdBackFailedChannels ───────────

test('deliverChanges : aucun changement → rien envoyé', async () => {
  let calls = 0;
  const out = await mobile.deliverChanges([], async () => { calls += 1; });
  assert.deepEqual(out, { sent: [], failed: [], error: null });
  assert.equal(calls, 0);
});

test('deliverChanges : une release → un seul message, sans résumé', async () => {
  const payloads = [];
  const out = await mobile.deliverChanges(
    [{ type: 'new', channel: ch('ios', 'stable', '346.0'), previous: null }],
    async (comps) => { payloads.push(comps); },
  );
  assert.equal(payloads.length, 1);
  assert.equal(out.sent.length, 1);
  assert.equal(out.error, null);
});

test('deliverChanges : plusieurs releases → résumé puis chaque release', async () => {
  const payloads = [];
  const changes = [
    { type: 'new', channel: ch('ios', 'stable', '346.0'), previous: null },
    { type: 'new', channel: ch('android', 'stable', '347.0'), previous: null },
  ];
  const out = await mobile.deliverChanges(changes, async (comps) => { payloads.push(comps); });
  assert.equal(payloads.length, 3);
  assert.match(JSON.stringify(payloads[0]), /2 nouvelles versions/);
  assert.equal(out.sent.length, 2);
});

test('deliverChanges : ordre d’envoi stable puis beta', async () => {
  const order = [];
  const changes = [
    { type: 'new', channel: ch('ios', 'beta', '347.0'), previous: null },
    { type: 'new', channel: ch('ios', 'stable', '346.0'), previous: null },
  ];
  await mobile.deliverChanges(changes, async (comps) => {
    const body = JSON.stringify(comps);
    order.push(body.includes('version App Store') ? 'stable' : body.includes('TestFlight') ? 'beta' : 'summary');
  });
  assert.deepEqual(order, ['summary', 'stable', 'beta']);
});

test('deliverChanges : échec en cours rapporte les releases restantes', async () => {
  let calls = 0;
  const changes = [
    { type: 'new', channel: ch('ios', 'stable', '346.0'), previous: null },
    { type: 'new', channel: ch('ios', 'beta', '347.0'), previous: null },
  ];
  const out = await mobile.deliverChanges(changes, async () => {
    calls += 1;
    if (calls === 3) throw new Error('boom');
  });
  assert.equal(out.sent.length, 1);
  assert.equal(out.failed.length, 1);
  assert.equal(out.failed[0].channel.channel, 'beta');
  assert.match(out.error.message, /boom/);
});

test('deliverChanges : échec sur le résumé → rien de marqué envoyé', async () => {
  const changes = [
    { type: 'new', channel: ch('ios', 'stable', '346.0'), previous: null },
    { type: 'new', channel: ch('android', 'stable', '347.0'), previous: null },
  ];
  const out = await mobile.deliverChanges(changes, async () => { throw new Error('down'); });
  assert.equal(out.sent.length, 0);
  assert.equal(out.failed.length, 2);
});

test('deliverChanges : tableau absent toléré', async () => {
  const out = await mobile.deliverChanges(null, async () => {});
  assert.deepEqual(out.sent, []);
});

test('holdBackFailedChannels : restaure la version précédente du canal en échec', () => {
  const snapshot = snap(ch('ios', 'beta', '347.0'));
  const failed = [{
    type: 'updated',
    channel: ch('ios', 'beta', '347.0'),
    previous: ch('ios', 'beta', '346.0'),
  }];
  mobile.holdBackFailedChannels(snapshot, failed);
  assert.equal(snapshot.channels[0].version, '346.0');
});

test('holdBackFailedChannels : canal inédit retiré du snapshot', () => {
  const snapshot = snap(ch('android', 'alpha', '348.0'), ch('ios', 'stable', '346.0'));
  const failed = [{ type: 'new', channel: ch('android', 'alpha', '348.0'), previous: null }];
  mobile.holdBackFailedChannels(snapshot, failed);
  assert.equal(snapshot.channels.length, 1);
  assert.equal(snapshot.channels[0].channel, 'stable');
});

test('holdBackFailedChannels : canaux non concernés conservés', () => {
  const snapshot = snap(ch('ios', 'stable', '346.0'), ch('ios', 'beta', '347.0'));
  mobile.holdBackFailedChannels(snapshot, [{ channel: ch('ios', 'beta', '347.0'), previous: ch('ios', 'beta', '346.0') }]);
  assert.equal(snapshot.channels[0].version, '346.0');
  assert.equal(snapshot.channels[1].version, '346.0');
});

test('holdBackFailedChannels : liste vide → snapshot inchangé', () => {
  const snapshot = snap(ch('ios', 'stable', '346.0'));
  mobile.holdBackFailedChannels(snapshot, []);
  assert.equal(snapshot.channels.length, 1);
  assert.equal(snapshot.channels[0].version, '346.0');
});
