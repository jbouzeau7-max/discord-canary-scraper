'use strict';

/**
 * Suite « runs successifs » : rejoue le pipeline réel de `main()` sur des
 * snapshots synthétiques pour vérifier l'idempotence, l'absence de doublons de
 * notification et la reprise après échec partiel — les causes les plus
 * fréquentes de « parfois ça ne marche pas ».
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mobile-runs-'));
process.env.MOBILE_VERSIONS_DATA_DIR = DATA_DIR;
delete process.env.MOBILE_WEBHOOK_URL;
delete process.env.DISCORD_WEBHOOK_URL;

const mobile = require('../src/mobile_versions.js');

const ch = (platform, channel, version, extra = {}) => ({ platform, channel, version, ...extra });
const collected = (...channels) => ({ channels, otaIndex: { ios: [], android: [] }, sources: {} });

/** Reproduit la séquence de main() : garde-fous → détection → livraison → état. */
async function run(previous, snapshot, { post, failKeys = [] } = {}) {
  const safe = mobile.preserveRegressedChannels(
    previous,
    mobile.preserveUnavailableChannels(previous, snapshot),
  );
  const { changes, notified } = mobile.detectChanges(previous, safe);
  const failed = new Set(failKeys);
  const deliverable = changes.filter((c) => !failed.has(`${c.channel.platform}/${c.channel.channel}`));

  let delivery = { sent: [], failed: [], error: null };
  if (post) delivery = await mobile.deliverChanges(deliverable, post);

  mobile.holdBackFailedChannels(safe, [...delivery.failed, ...changes.filter((c) => failed.has(`${c.channel.platform}/${c.channel.channel}`))]);

  // Comme main() : sans webhook tout est acquitté d'office (seed run), sinon
  // seules les releases réellement livrées sont acquittées.
  const acked = post ? delivery.sent : deliverable;
  const nextState = {
    channels: safe.channels,
    notifiedFingerprints: [...new Set([
      ...(previous?.notifiedFingerprints || []),
      ...acked.map((c) => c.fp),
    ])],
  };
  return { snapshot: safe, changes, notified, delivery, nextState };
}

const collectFps = () => [];

test('run 1 : tous les canaux sont nouveaux', async () => {
  const { changes } = await run(null, collected(
    ch('ios', 'stable', '346.0'),
    ch('ios', 'beta', null),
    ch('android', 'stable', '347.0'),
    ch('android', 'beta', null),
    ch('android', 'alpha', null),
  ));
  assert.equal(changes.length, 2);
  assert.ok(changes.every((c) => c.type === 'new'));
});

test('run 2 identique : aucune notification', async () => {
  const first = await run(null, collected(ch('ios', 'stable', '346.0')));
  const second = await run(first.nextState, collected(ch('ios', 'stable', '346.0')));
  assert.equal(second.changes.length, 0);
});

test('run 3 : une nouvelle version = un seul changement', async () => {
  const first = await run(null, collected(ch('ios', 'stable', '346.0')));
  const second = await run(first.nextState, collected(ch('ios', 'stable', '347.0')));
  assert.equal(second.changes.length, 1);
  assert.equal(second.changes[0].type, 'updated');
});

test('run 3 bis : la même version n’est jamais annoncée deux fois', async () => {
  const first = await run(null, collected(ch('ios', 'stable', '346.0')));
  const second = await run(first.nextState, collected(ch('ios', 'stable', '347.0')));
  const third = await run(second.nextState, collected(ch('ios', 'stable', '347.0')));
  assert.equal(third.changes.length, 0);
});

test('état persisté contient les empreintes annoncées', async () => {
  const { nextState } = await run(null, collected(ch('ios', 'stable', '346.0')));
  assert.ok(nextState.notifiedFingerprints.includes('ios|stable|346.0'));
});

test('empreintes dédupliquées dans l’état', async () => {
  const first = await run(null, collected(ch('ios', 'stable', '346.0')));
  const second = await run(first.nextState, collected(ch('ios', 'stable', '346.0')));
  const fps = second.nextState.notifiedFingerprints;
  assert.equal(new Set(fps).size, fps.length);
});

test('source momentanément vide : version précédente conservée', async () => {
  const first = await run(null, collected(ch('ios', 'stable', '346.0')));
  const second = await run(first.nextState, collected(ch('ios', 'stable', null, { available: false })));
  assert.equal(second.snapshot.channels[0].version, '346.0');
  assert.equal(second.snapshot.channels[0].stale, true);
  assert.equal(second.changes.length, 0);
});

test('après une panne, la vraie version suivante est bien détectée', async () => {
  const first = await run(null, collected(ch('ios', 'stable', '346.0')));
  const outage = await run(first.nextState, collected(ch('ios', 'stable', null)));
  const back = await run(outage.nextState, collected(ch('ios', 'stable', '347.0')));
  assert.equal(back.changes.length, 1);
  assert.equal(back.changes[0].previous.version, '346.0');
});

test('panne totale : les cinq canaux restent dans l’état', async () => {
  const first = await run(null, collected(
    ch('ios', 'stable', '346.0'), ch('ios', 'beta', '347.0'),
    ch('android', 'stable', '347.0'), ch('android', 'beta', '348.0'), ch('android', 'alpha', '349.0'),
  ));
  const outage = await run(first.nextState, collected(
    ch('ios', 'stable', null), ch('ios', 'beta', null),
    ch('android', 'stable', null), ch('android', 'beta', null), ch('android', 'alpha', null),
  ));
  assert.equal(outage.snapshot.channels.length, 5);
  assert.ok(outage.snapshot.channels.every((c) => c.version && c.stale));
  assert.equal(outage.changes.length, 0);
});

test('régression de miroir : pas de notification ni d’écrasement', async () => {
  const first = await run(null, collected(ch('android', 'beta', '349.0')));
  const regressed = await run(first.nextState, collected(ch('android', 'beta', '348.0')));
  assert.equal(regressed.changes.length, 0);
  assert.equal(regressed.snapshot.channels[0].version, '349.0');
  assert.equal(regressed.snapshot.channels[0].stale, true);
});

test('rebuild OTA annoncé une seule fois', async () => {
  const first = await run(null, collected(ch('android', 'beta', '349.0', { build: '34910900000000' })));
  const rebuild = await run(first.nextState, collected(ch('android', 'beta', '349.0', { build: '34910100000000' })));
  assert.equal(rebuild.changes.length, 1);
  assert.equal(rebuild.changes[0].type, 'rebuild');
  const after = await run(rebuild.nextState, collected(ch('android', 'beta', '349.0', { build: '34910100000000' })));
  assert.equal(after.changes.length, 0);
});

test('échec de livraison : la version n’est pas enregistrée comme annoncée', async () => {
  const first = await run(null, collected(ch('ios', 'stable', '346.0')));
  const failing = await run(first.nextState, collected(ch('ios', 'stable', '347.0')), {
    post: async () => { throw new Error('webhook down'); },
  });
  assert.equal(failing.delivery.sent.length, 0);
  assert.equal(failing.snapshot.channels[0].version, '346.0');
});

test('échec de livraison : le run suivant réessaie et réussit', async () => {
  const first = await run(null, collected(ch('ios', 'stable', '346.0')));
  const failing = await run(first.nextState, collected(ch('ios', 'stable', '347.0')), {
    post: async () => { throw new Error('webhook down'); },
  });
  const retry = await run(failing.nextState, collected(ch('ios', 'stable', '347.0')), {
    post: async () => {},
  });
  assert.equal(retry.delivery.sent.length, 1);
  assert.equal(retry.delivery.sent[0].channel.version, '347.0');
});

test('échec partiel : les canaux livrés restent avancés', async () => {
  const first = await run(null, collected(
    ch('ios', 'stable', '346.0'), ch('android', 'stable', '347.0'),
  ));
  const partial = await run(first.nextState, collected(
    ch('ios', 'stable', '347.0'), ch('android', 'stable', '348.0'),
  ), { failKeys: ['android/stable'] });
  const stable = partial.snapshot.channels.find((c) => c.platform === 'ios');
  const android = partial.snapshot.channels.find((c) => c.platform === 'android');
  assert.equal(stable.version, '347.0');
  assert.equal(android.version, '347.0');
});

test('échec partiel : le canal retenu est renvoyé au run suivant', async () => {
  const first = await run(null, collected(
    ch('ios', 'stable', '346.0'), ch('android', 'stable', '347.0'),
  ));
  const partial = await run(first.nextState, collected(
    ch('ios', 'stable', '347.0'), ch('android', 'stable', '348.0'),
  ), { failKeys: ['android/stable'] });
  const retry = await run(partial.nextState, collected(
    ch('ios', 'stable', '347.0'), ch('android', 'stable', '348.0'),
  ), { post: async () => {} });
  assert.equal(retry.delivery.sent.length, 1);
  assert.equal(retry.delivery.sent[0].channel.platform, 'android');
});

test('nouveau canal en échec : retiré de l’état puis re-détecté new', async () => {
  const first = await run(null, collected(ch('ios', 'stable', '346.0')));
  const failing = await run(first.nextState, collected(
    ch('ios', 'stable', '346.0'), ch('android', 'alpha', '350.0'),
  ), { post: async () => { throw new Error('down'); } });
  assert.equal(failing.snapshot.channels.some((c) => c.channel === 'alpha'), false);
  const retry = await run(failing.nextState, collected(
    ch('ios', 'stable', '346.0'), ch('android', 'alpha', '350.0'),
  ), { post: async () => {} });
  assert.equal(retry.delivery.sent.length, 1);
  assert.equal(retry.delivery.sent[0].type, 'new');
});

test('deux runs sans changement n’émettent aucun message', async () => {
  let calls = 0;
  const first = await run(null, collected(ch('ios', 'stable', '346.0')), { post: async () => { calls += 1; } });
  await run(first.nextState, collected(ch('ios', 'stable', '346.0')), { post: async () => { calls += 1; } });
  await run(first.nextState, collected(ch('ios', 'stable', '346.0')), { post: async () => { calls += 1; } });
  assert.equal(calls, 1);
});

test('plusieurs canaux dans le même run : un résumé + une release par canal', async () => {
  const payloads = [];
  const result = await run(null, collected(
    ch('ios', 'stable', '346.0'), ch('android', 'stable', '347.0'),
  ), { post: async (comps) => { payloads.push(comps); } });
  assert.equal(result.changes.length, 2);
  assert.equal(payloads.length, 3);
});

test('état sérialisable en JSON sans perte d’empreintes', async () => {
  const { nextState } = await run(null, collected(
    ch('ios', 'stable', '346.0'), ch('android', 'beta', '349.0', { build: '34910900000000' }),
  ));
  const roundTrip = JSON.parse(JSON.stringify(nextState));
  const again = await run(roundTrip, collected(
    ch('ios', 'stable', '346.0'), ch('android', 'beta', '349.0', { build: '34910900000000' }),
  ));
  assert.equal(again.changes.length, 0);
});

test('état JSON relu : une nouvelle version reste détectée', async () => {
  const first = await run(null, collected(ch('ios', 'stable', '346.0')));
  const roundTrip = JSON.parse(JSON.stringify(first.nextState));
  const next = await run(roundTrip, collected(ch('ios', 'stable', '347.0')));
  assert.equal(next.changes.length, 1);
});

test('canal désactivé (absent) réapparaît sans doublon s’il n’a pas bougé', async () => {
  const first = await run(null, collected(
    ch('ios', 'stable', '346.0'), ch('android', 'alpha', '350.0'),
  ));
  const missing = await run(first.nextState, collected(ch('ios', 'stable', '346.0')));
  const back = await run(missing.nextState, collected(
    ch('ios', 'stable', '346.0'), ch('android', 'alpha', '350.0'),
  ));
  assert.equal(back.changes.length, 0);
});

test('bump de majeure déclare les versions intermédiaires OTA', async () => {
  const first = await run(null, collected(ch('android', 'stable', '346.0')));
  const snapshot = {
    channels: [ch('android', 'stable', '348.0')],
    otaIndex: {
      android: [
        { version: '348.0', build: '34800800000000' },
        { version: '347.0', build: '34700800000000' },
      ],
    },
    sources: {},
  };
  const next = await run(first.nextState, snapshot);
  assert.deepEqual(next.changes[0].skipped, ['347.0']);
});

test('une version stale ne déclenche never de notification', async () => {
  const first = await run(null, collected(ch('ios', 'stable', '346.0')));
  const outage = await run(first.nextState, collected(ch('ios', 'stable', null)));
  assert.equal(outage.snapshot.channels[0].stale, true);
  assert.equal(outage.changes.length, 0);
  assert.equal(outage.delivery.sent.length, 0);
});

test('après un run en échec, les empreintes déjà notifiées sont conservées', async () => {
  const first = await run(null, collected(ch('ios', 'stable', '346.0')));
  const failing = await run(first.nextState, collected(ch('ios', 'stable', '347.0')), {
    post: async () => { throw new Error('down'); },
  });
  assert.ok(failing.nextState.notifiedFingerprints.includes('ios|stable|346.0'));
});

test('collectFps helper reste vide (sanity)', () => {
  assert.deepEqual(collectFps(), []);
});
