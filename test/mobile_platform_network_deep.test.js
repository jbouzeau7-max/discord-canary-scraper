'use strict';
// Collecte mobile : retries HTTP, sonde OTA bornée, sources de secours.
const fs = require('fs-extra');
const os = require('os');
const path = require('path');

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mobile-platform-'));
process.env.MOBILE_VERSIONS_DATA_DIR = DATA_DIR;
delete process.env.MOBILE_WEBHOOK_URL;
delete process.env.DISCORD_WEBHOOK_URL;
delete process.env.MOBILE_OTA_CENTER_MAJOR;

const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const mobile = require('../src/mobile_versions');

function headersOf(headers = {}) {
  const low = {};
  for (const [key, value] of Object.entries(headers)) low[key.toLowerCase()] = String(value);
  return { get: (name) => (low[String(name).toLowerCase()] ?? null) };
}

function response(status, body, headers = {}) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: headersOf(headers),
    text: async () => text,
    json: async () => JSON.parse(text),
  };
}

/**
 * fakeFetch([{ match: /regex/, respond: (url, init) => response(...) }], fallback)
 * Chaque appel est enregistré pour les assertions.
 */
function fakeFetch(routes, fallback = () => response(404, 'not found')) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url: String(url), init });
    for (const route of routes) {
      if (route.match instanceof RegExp && route.match.test(String(url))) {
        return route.respond(String(url), init, calls.length);
      }
      if (typeof route.match === 'function' && route.match(String(url))) {
        return route.respond(String(url), init, calls.length);
      }
    }
    return fallback(String(url), init, calls.length);
  };
  fn.calls = calls;
  return fn;
}

beforeEach(() => {
  mobile.resetFetchImpl();
  delete process.env.MOBILE_OTA_CENTER_MAJOR;
});

afterEach(async () => {
  mobile.resetFetchImpl();
  await fs.emptyDir(DATA_DIR);
});

// ── Couche HTTP ────────────────────────────────────────────────────────────

test('fetchText : réussite directe et User-Agent par défaut', async () => {
  const fake = fakeFetch([{ match: /example/, respond: () => response(200, 'hello') }]);
  mobile.setFetchImpl(fake);
  assert.equal(await mobile.fetchText('https://example.test/x'), 'hello');
  assert.match(fake.calls[0].init.headers['User-Agent'], /Mozilla/);
});

test('fetchText : deux erreurs réseau puis succès (retry)', async () => {
  let calls = 0;
  mobile.setFetchImpl(async () => {
    calls++;
    if (calls < 3) throw new Error('ECONNRESET');
    return response(200, 'ok');
  });
  const text = await mobile.fetchText('https://example.test/x', {
    baseDelayMs: 1, maxDelayMs: 1, maxAttempts: 3,
  });
  assert.equal(text, 'ok');
  assert.equal(calls, 3);
});

test('fetchText : 500 transitoire puis succès', async () => {
  let calls = 0;
  mobile.setFetchImpl(async () => {
    calls++;
    return calls === 1 ? response(500, 'boom') : response(200, 'ok');
  });
  assert.equal(
    await mobile.fetchText('https://example.test/x', { baseDelayMs: 1, maxDelayMs: 1, maxAttempts: 2 }),
    'ok',
  );
  assert.equal(calls, 2);
});

test('fetchText : 404 n’est pas rejoué et rejette', async () => {
  const fake = fakeFetch([{ match: /missing/, respond: () => response(404, 'nope') }]);
  mobile.setFetchImpl(fake);
  await assert.rejects(() => mobile.fetchText('https://example.test/missing'));
  assert.equal(fake.calls.length, 1);
});

test('fetchText : 5xx persistant finit par rejeter', async () => {
  const fake = fakeFetch([{ match: /down/, respond: () => response(503, 'down') }]);
  mobile.setFetchImpl(fake);
  await assert.rejects(() => mobile.fetchText('https://example.test/down', {
    baseDelayMs: 1, maxDelayMs: 1, maxAttempts: 2,
  }));
  assert.equal(fake.calls.length, 2);
});

test('fetchJson : JSON valide', async () => {
  mobile.setFetchImpl(fakeFetch([{ match: /api/, respond: () => response(200, { a: 1 }) }]));
  assert.deepEqual(await mobile.fetchJson('https://api.test/x'), { a: 1 });
});

test('fetchJson : HTML à la place du JSON → rejet explicite', async () => {
  mobile.setFetchImpl(fakeFetch([{
    match: /html/,
    respond: () => response(200, '<html>', { 'content-type': 'text/html' }),
  }]));
  await assert.rejects(() => mobile.fetchJson('https://api.test/html'), /JSON invalide/);
});

test('fetchJson : 403 Cloudflare → rejet', async () => {
  mobile.setFetchImpl(fakeFetch([{ match: /cf/, respond: () => response(403, 'forbidden') }]));
  await assert.rejects(() => mobile.fetchJson('https://api.test/cf'));
});

test('fetchJson : BOM toléré', async () => {
  mobile.setFetchImpl(fakeFetch([{ match: /bom/, respond: () => response(200, '\uFEFF{"a":2}') }]));
  assert.deepEqual(await mobile.fetchJson('https://api.test/bom'), { a: 2 });
});

// ── iTunes / App Store ─────────────────────────────────────────────────────

const LOOKUP_URL = /itunes\.apple\.com\/lookup/;

test('iosStable : mapping complet de la réponse iTunes', async () => {
  mobile.setFetchImpl(fakeFetch([{
    match: LOOKUP_URL,
    respond: () => response(200, {
      results: [{
        version: '356.0',
        fileSizeBytes: '249561088',
        minimumOsVersion: '16.0',
        artworkUrl512: 'https://cdn.test/512.png',
        artworkUrl100: 'https://cdn.test/100.png',
        currentVersionReleaseDate: '2026-11-30T18:26:51Z',
        releaseNotes: 'Fixes',
        trackViewUrl: 'https://apps.apple.com/app/id985746746',
      }],
    }),
  }]));
  const c = await mobile.iosStable();
  assert.equal(c.version, '356.0');
  assert.equal(c.size, '238 MB');
  assert.equal(c.requires, 'iOS 16.0+');
  assert.equal(c.artwork, 'https://cdn.test/512.png');
  assert.equal(c.storeUrl, 'https://apps.apple.com/app/id985746746');
  assert.equal(c.source, 'itunes_lookup');
  assert.equal(c.available, true);
});

test('iosStable : taille absente → null', async () => {
  mobile.setFetchImpl(fakeFetch([{
    match: LOOKUP_URL,
    respond: () => response(200, { results: [{ version: '1.2', artworkUrl100: 'https://cdn.test/100.png' }] }),
  }]));
  const c = await mobile.iosStable();
  assert.equal(c.size, null);
  assert.equal(c.requires, null);
  assert.equal(c.artwork, 'https://cdn.test/100.png');
});

test('iosStable : notes tronquées à 400 caractères', async () => {
  mobile.setFetchImpl(fakeFetch([{
    match: LOOKUP_URL,
    respond: () => response(200, { results: [{ version: '1.2', releaseNotes: 'x'.repeat(900) }] }),
  }]));
  assert.equal((await mobile.iosStable()).releaseNotes.length, 400);
});

test('iosStable : aucun résultat → rejet', async () => {
  mobile.setFetchImpl(fakeFetch([{ match: LOOKUP_URL, respond: () => response(200, { results: [] }) }]));
  await assert.rejects(() => mobile.iosStable(), /no result/);
});

test('iosStable : version non numérique refusée', async () => {
  mobile.setFetchImpl(fakeFetch([{
    match: LOOKUP_URL,
    respond: () => response(200, { results: [{ version: 'beta' }] }),
  }]));
  await assert.rejects(() => mobile.iosStable(), /version invalide/);
});

test('iosStable : version absente refusée', async () => {
  mobile.setFetchImpl(fakeFetch([{ match: LOOKUP_URL, respond: () => response(200, { results: [{}] }) }]));
  await assert.rejects(() => mobile.iosStable(), /version invalide/);
});

// ── Android stores ─────────────────────────────────────────────────────────

test('androidFromStores : version APKCombo', async () => {
  mobile.setFetchImpl(fakeFetch([{
    match: /apkcombo/,
    respond: () => response(200, '<div>softwareVersion: 356.2</div>'),
  }]));
  const c = await mobile.androidFromStores();
  assert.equal(c.version, '356.2');
  assert.equal(c.source, 'apkcombo');
  assert.equal(c.platform, 'android');
  assert.equal(c.channel, 'stable');
});

test('androidFromStores : repli APKPure quand APKCombo ne matche pas', async () => {
  mobile.setFetchImpl(fakeFetch([
    { match: /apkcombo/, respond: () => response(200, '<html>nothing</html>') },
    { match: /apkpure/, respond: () => response(200, '<span>356.3.0</span></span>') },
  ]));
  const c = await mobile.androidFromStores();
  assert.equal(c.version, '356.3.0');
  assert.equal(c.source, 'apkpure');
});

test('androidFromStores : repli page Google Play', async () => {
  mobile.setFetchImpl(fakeFetch([
    { match: /apkcombo|apkpure/, respond: () => response(503, 'down') },
    { match: /play\.google/, respond: () => response(200, '[[["356.4.0",40]]]') },
  ]));
  const c = await mobile.androidFromStores();
  assert.equal(c.version, '356.4.0');
  assert.equal(c.source, 'play_html');
});

test('androidFromStores : aucune source → null', async () => {
  mobile.setFetchImpl(fakeFetch([], () => response(404, 'nope')));
  assert.equal(await mobile.androidFromStores(), null);
});

test('androidFromStores : version à un chiffre ignorée', async () => {
  mobile.setFetchImpl(fakeFetch([
    { match: /apkcombo/, respond: () => response(200, 'softwareVersion: 3.9') },
    { match: /apkpure/, respond: () => response(200, 'softwareVersion: 356.9') },
  ]));
  const c = await mobile.androidFromStores();
  assert.equal(c.version, '356.9');
});

test('androidFromStores : HTML vide partout → null', async () => {
  mobile.setFetchImpl(fakeFetch([], () => response(200, '')));
  assert.equal(await mobile.androidFromStores(), null);
});

// ── Centres de sonde OTA ───────────────────────────────────────────────────

test('otaCenterMajors : version du store', () => {
  assert.deepEqual(mobile.otaCenterMajors({ storeVersion: '356.0' }), [356]);
});

test('otaCenterMajors : sans store ni état → 346', () => {
  assert.deepEqual(mobile.otaCenterMajors({}), [346]);
});

test('otaCenterMajors : reprend les majeures de l’état précédent', () => {
  const centers = mobile.otaCenterMajors({
    previous: { channels: [{ version: '357.1' }, { version: '356.0' }] },
  });
  assert.deepEqual(centers, [357, 356]);
});

test('otaCenterMajors : reprend aussi l’index OTA', () => {
  const centers = mobile.otaCenterMajors({
    previous: { otaIndex: { android: [{ version: '359.2' }], ios: [{ version: '358.1' }] } },
  });
  assert.deepEqual(centers, [359, 358]);
});

test('otaCenterMajors : surcharge par variable d’environnement', () => {
  process.env.MOBILE_OTA_CENTER_MAJOR = '361';
  assert.equal(mobile.otaCenterMajors({})[0], 361);
});

test('otaCenterMajors : valeurs invalides ignorées', () => {
  const centers = mobile.otaCenterMajors({
    storeVersion: 'abc',
    previous: { channels: [{ version: null }, { version: '12.0' }, { version: '1000.1' }] },
  });
  assert.deepEqual(centers, [346]);
});

test('otaCenterMajors : déduplique et trie décroissant', () => {
  const centers = mobile.otaCenterMajors({
    storeVersion: '356.0',
    previous: { channels: [{ version: '356.4' }, { version: '358.0' }] },
  });
  assert.deepEqual(centers, [358, 356]);
});

test('otaCenterMajors : plafonne à quatre majeures', () => {
  const channels = [370, 368, 366, 364, 362, 360].map((major) => ({ version: `${major}.0` }));
  assert.equal(mobile.otaCenterMajors({ previous: { channels } }).length, 4);
});

// ── Sonde OTA ──────────────────────────────────────────────────────────────

function otaFetch(versions) {
  return fakeFetch([{
    match: /manifest\.json/,
    respond: (url) => {
      const match = url.match(/\/(\d+\.\d+)\/manifest\.json/);
      const version = match ? match[1] : null;
      const entry = version && versions[version];
      if (!entry) return response(404, 'nope');
      return response(200, { metadata: entry });
    },
  }], () => response(404, 'nope'));
}

test('probeOta : découvre et trie les manifestes', async () => {
  const fake = otaFetch({
    '356.0': { build: '35600800000000' },
    '356.2': { build: '35610800000000', commit: 'abc123', release_name: 'Rel' },
  });
  mobile.setFetchImpl(fake);
  const found = await mobile.probeOta('android', 356, { maxAttempts: 1, batchSize: 8 });
  assert.deepEqual(found.map((v) => v.version), ['356.2', '356.0']);
  assert.equal(found[0].build, '35610800000000');
  assert.equal(found[0].commit, 'abc123');
  assert.equal(found[0].releaseName, 'Rel');
});

test('probeOta : build natif accepté', async () => {
  mobile.setFetchImpl(otaFetch({ '356.1': { native_build: 987654 } }));
  const found = await mobile.probeOta('android', 356, { maxAttempts: 1 });
  assert.equal(found[0].build, '987654');
});

test('probeOta : métadonnées à la racine acceptées', async () => {
  const fake = fakeFetch([{
    match: /manifest/,
    respond: (url) => (url.includes('/356.4/')
      ? response(200, { build: 123, commit: 'c0ffee' })
      : response(404, 'nope')),
  }]);
  mobile.setFetchImpl(fake);
  const found = await mobile.probeOta('ios', 356, { maxAttempts: 1 });
  assert.equal(found.length, 1);
  assert.equal(found[0].build, '123');
  assert.equal(found[0].commit, 'c0ffee');
});

test('probeOta : aucun manifeste → tableau vide', async () => {
  mobile.setFetchImpl(fakeFetch([], () => response(404, 'nope')));
  const found = await mobile.probeOta('ios', 356, { maxRequests: 20, maxAttempts: 1 });
  assert.deepEqual(found, []);
});

test('probeOta : budget de requêtes respecté', async () => {
  const fake = fakeFetch([], () => response(404, 'nope'));
  mobile.setFetchImpl(fake);
  await mobile.probeOta('android', 356, { maxRequests: 10, maxAttempts: 1 });
  assert.equal(fake.calls.length, 10);
});

test('probeOta : budget temps nul → aucune requête', async () => {
  const fake = fakeFetch([], () => response(404, 'nope'));
  mobile.setFetchImpl(fake);
  assert.deepEqual(await mobile.probeOta('ios', 356, { maxDurationMs: 0 }), []);
  assert.equal(fake.calls.length, 0);
});

test('probeOta : arrêt après quatre majeures vides', async () => {
  const fake = otaFetch({ '356.0': { build: '1' } });
  mobile.setFetchImpl(fake);
  const found = await mobile.probeOta('ios', 356, { maxAttempts: 1, batchSize: 8 });
  assert.equal(found.length, 1);
  // Trois majeures vides avant 356, puis quatre après : 8 majeures × 21 mineures.
  assert.ok(fake.calls.length <= 21 * 8, `requêtes: ${fake.calls.length}`);
});

test('probeOta : plusieurs centres élargissent la recherche', async () => {
  const fake = otaFetch({ '201.0': { build: '1' }, '351.0': { build: '2' } });
  mobile.setFetchImpl(fake);
  const found = await mobile.probeOta('ios', [201, 351], { maxAttempts: 1, batchSize: 12 });
  assert.deepEqual(found.map((v) => v.version), ['351.0', '201.0']);
});

test('probeOta : modèle d’URL personnalisé (tests)', async () => {
  const fake = fakeFetch([{ match: /mirror/, respond: () => response(200, { build: 1 }) }]);
  mobile.setFetchImpl(fake);
  const found = await mobile.probeOta('android', 356, {
    maxAttempts: 1, urlTemplate: 'https://mirror.test/{version}.json', maxRequests: 4,
  });
  assert.equal(found.length, 4);
  assert.match(fake.calls[0].url, /^https:\/\/mirror\.test\/\d+\.0\.json$/);
});

test('probeOta : concurrence bornée par batchSize', async () => {
  let active = 0;
  let peak = 0;
  mobile.setFetchImpl(async () => {
    active++;
    peak = Math.max(peak, active);
    await new Promise((resolve) => setImmediate(resolve));
    active--;
    return response(404, 'nope');
  });
  await mobile.probeOta('android', 356, { maxRequests: 12, batchSize: 3, maxAttempts: 1 });
  assert.ok(peak <= 3, `pic de concurrence: ${peak}`);
});

test('probeOta : déduplique une version renvoyée deux fois', async () => {
  mobile.setFetchImpl(fakeFetch([{ match: /manifest/, respond: () => response(200, { build: 1 }) }]));
  const found = await mobile.probeOta('ios', 356, { maxRequests: 5, maxAttempts: 1 });
  assert.equal(new Set(found.map((v) => v.version)).size, found.length);
});

test('probeOta : plateforme iOS limitée aux 21 mineures', async () => {
  const fake = fakeFetch([], () => response(404, 'nope'));
  mobile.setFetchImpl(fake);
  await mobile.probeOta('ios', 356, { maxRequests: 100, maxAttempts: 1 });
  const minors = new Set(fake.calls.map((c) => c.url.match(/\/(\d+)\.(\d+)\//)[2]));
  assert.ok([...minors].every((m) => Number(m) <= 20));
});

test('probeOta : plateforme Android va jusqu’à 30 mineures', async () => {
  const fake = fakeFetch([], () => response(404, 'nope'));
  mobile.setFetchImpl(fake);
  await mobile.probeOta('android', 356, { maxRequests: 120, maxAttempts: 1 });
  const minors = fake.calls.map((c) => Number(c.url.match(/\/(\d+)\.(\d+)\//)[2]));
  assert.ok(minors.includes(30));
});

test('probeOta : centres hors bornes retombent sur 346', async () => {
  const fake = otaFetch({});
  mobile.setFetchImpl(fake);
  await mobile.probeOta('ios', [null, 'x', 12], { maxRequests: 3, maxAttempts: 1 });
  assert.match(fake.calls[0].url, /\/349\.\d+\//);
});

// ── collectAll : intégration avec fetch injecté ────────────────────────────

const OTA = { maxRequests: 400, maxDurationMs: 10000, maxAttempts: 1, batchSize: 10 };

function happyFetch() {
  return fakeFetch([
    {
      match: LOOKUP_URL,
      respond: () => response(200, {
        results: [{ version: '356.0', artworkUrl512: 'https://cdn.test/app.png' }],
      }),
    },
    {
      match: /play\.google/,
      respond: () => response(200, '[[["356.1.0"]]]'),
    },
    {
      match: /apkcombo|apkpure/,
      respond: () => response(404, 'nope'),
    },
    {
      match: /discord\.com\/ios\/359\.0\/manifest/,
      respond: () => response(200, { metadata: { build: '35900800' } }),
    },
    {
      match: /discord\.com\/android\/359\.1\/manifest/,
      respond: () => response(200, { metadata: { build: '35910800000000' } }),
    },
    {
      match: /discord\.com\/android\/359\.2\/manifest/,
      respond: () => response(200, { metadata: { build: '35920700000000' } }),
    },
    {
      match: /aptoide/,
      respond: () => response(403, 'cloudflare'),
    },
    {
      match: /api\.github\.com/,
      respond: () => response(200, []),
    },
    {
      match: /dl\.discordapp\.net/,
      respond: () => response(200, { discord_android_min_version: '350.0' }),
    },
  ], () => response(404, 'nope'));
}

test('collectAll : parcours complet iOS + Android', async () => {
  mobile.setFetchImpl(happyFetch());
  const snap = await mobile.collectAll(null, { ota: OTA });
  const byKey = new Map(snap.channels.map((c) => [`${c.platform}/${c.channel}`, c]));
  assert.equal(byKey.get('ios/stable').version, '356.0');
  assert.equal(byKey.get('ios/beta').version, '359.0');
  assert.equal(byKey.get('android/stable').version, '356.1.0');
  assert.equal(byKey.get('android/beta').version, '359.1');
  assert.equal(byKey.get('android/alpha').version, '359.2');
  assert.equal(byKey.get('android/beta').build, '35910800000000');
  assert.equal(snap.sources.discordMinVersion, '350.0');
});

test('collectAll : index OTA exposé et borné', async () => {
  mobile.setFetchImpl(happyFetch());
  const snap = await mobile.collectAll(null, { ota: OTA });
  assert.ok(Array.isArray(snap.otaIndex.ios));
  assert.ok(snap.otaIndex.ios.length <= 30);
  assert.ok(snap.otaIndex.android.length <= 40);
  assert.ok(snap.scrapedAt);
});

test('collectAll : état précédent utilisé pour centrer la sonde', async () => {
  const fake = happyFetch();
  mobile.setFetchImpl(fake);
  await mobile.collectAll(
    { channels: [{ platform: 'ios', channel: 'stable', version: '361.0' }] },
    { ota: OTA },
  );
  assert.ok(fake.calls.some((c) => /\/364\.\d+\/manifest/.test(c.url)), 'majeure précédente sondée');
});

test('collectAll : toutes les sources en panne ne jette pas', async () => {
  mobile.setFetchImpl(fakeFetch([], () => {
    throw new Error('network down');
  }));
  const snap = await mobile.collectAll(null, { ota: { ...OTA, maxRequests: 20 } });
  assert.ok(Array.isArray(snap.channels));
  assert.equal(snap.channels.length, 5);
  assert.ok(snap.channels.every((c) => c.version === null));
});

test('collectAll : Aptoide fournit la stable si les boutiques échouent', async () => {
  const page = `356.7 - Stable ${'x'.repeat(8000)}`;
  mobile.setFetchImpl(fakeFetch([
    { match: /aptoide/, respond: () => response(200, page) },
    { match: /itunes/, respond: () => response(500, 'down') },
  ], () => response(404, 'nope')));
  const snap = await mobile.collectAll(null, { ota: { ...OTA, maxRequests: 20 } });
  const stable = snap.channels.find((c) => c.platform === 'android' && c.channel === 'stable');
  assert.equal(stable.version, '356.7');
  assert.equal(stable.source, 'aptoide');
});

test('collectAll : fichier externe réutilisé quand les miroirs bloquent', async () => {
  await fs.writeJson(path.join(DATA_DIR, 'external_versions.json'), {
    updatedAt: '2026-01-01T00:00:00.000Z',
    android: {
      beta: { version: '355.9', source: 'apkmirror', track: 'beta' },
      alpha: { version: '355.8', source: 'apkmirror', track: 'alpha' },
    },
  });
  mobile.setFetchImpl(fakeFetch([
    { match: /itunes/, respond: () => response(200, { results: [{ version: '355.0' }] }) },
  ], () => response(404, 'nope')));
  const snap = await mobile.collectAll(null, { ota: { ...OTA, maxRequests: 20 } });
  const byKey = new Map(snap.channels.map((c) => [`${c.platform}/${c.channel}`, c]));
  assert.equal(byKey.get('android/beta').version, '355.9');
  assert.equal(byKey.get('android/alpha').version, '355.8');
  assert.equal(snap.sources.externalFallback, true);
});

test('collectAll : un track sauvé n’est pas effacé par une réponse partielle', async () => {
  // Les tracks sauvés sont volontairement au-dessus de la stable (356.0) :
  // une bêta/alpha antérieure à la stable est désormais considérée comme une
  // donnée de miroir périmée et n’est plus publiée.
  await fs.writeJson(path.join(DATA_DIR, 'external_versions.json'), {
    updatedAt: '2026-01-01T00:00:00.000Z',
    android: {
      beta: { version: '356.9', source: 'aptoide', track: 'beta' },
      alpha: { version: '356.8', source: 'apkmirror', track: 'alpha' },
    },
  });
  const page = `356.0 - Stable ${'x'.repeat(8000)}`;
  mobile.setFetchImpl(fakeFetch([
    { match: /itunes/, respond: () => response(200, { results: [{ version: '355.0' }] }) },
    { match: /aptoide/, respond: () => response(200, page) },
  ], () => response(404, 'nope')));
  const snap = await mobile.collectAll(null, { ota: { ...OTA, maxRequests: 20 } });
  const byKey = new Map(snap.channels.map((c) => [`${c.platform}/${c.channel}`, c]));
  assert.equal(byKey.get('android/alpha').version, '356.8');
});

test('collectAll : écrit le fichier externe après une collecte réussie', async () => {
  mobile.setFetchImpl(happyFetch());
  await mobile.collectAll(null, { ota: OTA });
  const saved = await fs.readJson(path.join(DATA_DIR, 'external_versions.json'));
  assert.ok(saved.updatedAt);
  assert.equal(saved.ios.beta.version, '359.0');
});

test('collectAll : un fichier externe corrompu est toléré', async () => {
  await fs.writeFile(path.join(DATA_DIR, 'external_versions.json'), '{oops');
  mobile.setFetchImpl(happyFetch());
  const snap = await mobile.collectAll(null, { ota: OTA });
  assert.ok(snap.channels.length);
});
