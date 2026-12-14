'use strict';
// Régressions corrigées sur la collecte mobile : JSON servi en text/javascript,
// extraction Play « 357.17 - Stable », dédoublonnage de la sonde OTA, promotion
// d’une stable OTA plus fraîche que le store et rejet des tracks périmés.
const fs = require('fs-extra');
const os = require('os');
const path = require('path');

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mobile-improvements-'));
process.env.MOBILE_VERSIONS_DATA_DIR = DATA_DIR;
delete process.env.MOBILE_WEBHOOK_URL;
delete process.env.DISCORD_WEBHOOK_URL;
delete process.env.MOBILE_OTA_CENTER_MAJOR;

const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('../src/lib/http');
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

/** Même contrat que les autres tests mobiles : routes par regex + fallback. */
function fakeFetch(routes, fallback = () => response(404, 'not found')) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url: String(url), init });
    for (const route of routes) {
      if (route.match instanceof RegExp && route.match.test(String(url))) {
        return route.respond(String(url), init, calls.length);
      }
    }
    return fallback(String(url), init, calls.length);
  };
  fn.calls = calls;
  return fn;
}

const fastHttp = { baseDelayMs: 1, maxDelayMs: 1, maxRetryAfterMs: 100, timeout: 1000 };

beforeEach(() => {
  mobile.resetFetchImpl();
  delete process.env.MOBILE_OTA_CENTER_MAJOR;
});

// ── HTTP : le content-type n’est qu’un indice ─────────

test('fetchJsonWithRetry : JSON servi en text/javascript est accepté', async () => {
  // iTunes Lookup renvoie un JSON parfaitement valide en `text/javascript`.
  // Le rejeter sur le content-type faisait échouer la stable iOS à chaque run.
  const body = '{"resultCount":1,"results":[{"version":"357.1","trackId":985746746}]}';
  const value = await http.fetchJsonWithRetry('https://itunes.apple.com/lookup?id=985746746', {
    ...fastHttp,
    fetch: async () => response(200, body, { 'content-type': 'text/javascript; charset=utf-8' }),
  });
  assert.equal(value.resultCount, 1);
  assert.equal(value.results[0].version, '357.1');
});

test('fetchJsonWithRetry : text/javascript au corps invalide reste null sans jeter', async () => {
  const value = await http.fetchJsonWithRetry('https://x/1', {
    ...fastHttp,
    fetch: async () => response(200, '<html>captcha</html>', { 'content-type': 'text/javascript' }),
  });
  assert.equal(value, null);
});

test('fetchJsonWithRetry : HTML en content-type text/html reste rejeté', async () => {
  const value = await http.fetchJsonWithRetry('https://x/1', {
    ...fastHttp,
    fetch: async () => response(200, '<html>nope</html>', { 'content-type': 'text/html' }),
  });
  assert.equal(value, null);
});

// ── Android : extraction depuis Google Play ──────────

test('androidFromStores : lit « 357.17 - Stable » sur la page Play', async () => {
  const page = `<html><body><div>357.17 - Stable</div>${'x'.repeat(5000)}</body></html>`;
  mobile.setFetchImpl(fakeFetch([
    { match: /play\.google\.com/, respond: () => response(200, page, { 'content-type': 'text/html' }) },
  ]));
  const stable = await mobile.androidFromStores();
  assert.ok(stable, 'une version doit être extraite');
  assert.equal(stable.version, '357.17');
  assert.equal(stable.source, 'play_html');
  assert.equal(stable.platform, 'android');
  assert.equal(stable.available, true);
});

test('androidFromStores : l’historique Play ne fait pas passer une vieille version devant', async () => {
  // La page Play liste l'historique complet des publications « X.Y - Stable »
  // dans un ordre arbitraire : un run réel a déjà lu « 274.15 - Stable » alors
  // que la version courante était 357.17. On doit garder la plus haute.
  const page = `<html>[[["357.17 - Stable"]],[[[36]]] 274.15 - Stable 292.16 - Stable 261.9 - Stable ${'x'.repeat(4000)}</html>`;
  mobile.setFetchImpl(fakeFetch([
    { match: /play\.google\.com/, respond: () => response(200, page, { 'content-type': 'text/html' }) },
  ]));
  const stable = await mobile.androidFromStores();
  assert.equal(stable.version, '357.17');

  const reordered = `<html>274.15 - Stable 292.16 - Stable 357.17 - Stable ${'y'.repeat(4000)}</html>`;
  mobile.setFetchImpl(fakeFetch([
    { match: /play\.google\.com/, respond: () => response(200, reordered, { 'content-type': 'text/html' }) },
  ]));
  assert.equal((await mobile.androidFromStores()).version, '357.17');
});

test('androidFromStores : Play interrogé en premier, miroirs en secours', async () => {
  const fake = fakeFetch([
    { match: /play\.google\.com/, respond: () => response(403, 'Cloudflare') },
    { match: /apkcombo/, respond: () => response(200, '<div>softwareVersion: "357.18"</div>') },
  ]);
  mobile.setFetchImpl(fake);
  const stable = await mobile.androidFromStores();
  assert.equal(stable.version, '357.18');
  assert.equal(stable.source, 'apkcombo');
  assert.match(fake.calls[0].url, /play\.google\.com/);
});

test('androidFromStores : miroirs bloqués et Play muet → null', async () => {
  mobile.setFetchImpl(fakeFetch([], () => response(403, 'Forbidden')));
  assert.equal(await mobile.androidFromStores(), null);
});

// ── Sonde OTA : une majeure n’est sondée qu’une fois ─

test('probeOta : les majeures partagées entre centres ne sont pas re-sondées', async () => {
  const fake = fakeFetch([], () => response(404, 'nope'));
  mobile.setFetchImpl(fake);
  const found = await mobile.probeOta('ios', [357, 355], {
    maxRequests: 5000,
    maxDurationMs: 120000,
    batchSize: 8,
    maxAttempts: 1,
    timeoutMs: 500,
  });
  assert.deepEqual(found, []);
  const urls = fake.calls.map((call) => call.url);
  assert.equal(new Set(urls).size, urls.length, 'aucune URL sondée deux fois');
  // 360..343 = 18 majeures × 21 mineures (iOS). Sans dédoublonnage, la
  // deuxième plage re-sondait 16 majeures et le budget explosait.
  assert.equal(urls.length, 18 * 21);
});

test('probeOta : le dédoublonnage conserve la couverture de chaque centre', async () => {
  const fake = fakeFetch([
    {
      match: /\/(351|201)\.0\/manifest/,
      respond: () => response(200, { metadata: { build: '35100000000000' } }),
    },
  ], () => response(404, 'nope'));
  mobile.setFetchImpl(fake);
  const found = await mobile.probeOta('ios', [351, 201], {
    maxRequests: 5000,
    maxDurationMs: 120000,
    batchSize: 8,
    maxAttempts: 1,
    timeoutMs: 500,
  });
  const versions = found.map((entry) => entry.version).sort();
  assert.deepEqual(versions, ['201.0', '351.0']);
});

// ── Classement Android : stable OTA et tracks périmés ─

function channelMap(channels) {
  return new Map(channels.map((c) => [c.channel, c]));
}

test('classifyAndroidChannels : une OTA track 0 plus récente devient la stable', async () => {
  const channels = mobile.classifyAndroidChannels('357.12', [
    { version: '357.13', build: '35701300000000', commit: 'abc123', releaseName: '357.13' },
  ], null, null, { storeSource: 'play_html' });
  const stable = channelMap(channels).get('stable');
  assert.equal(stable.version, '357.13');
  assert.equal(stable.source, 'discord_ota_manifest');
  assert.equal(stable.build, '35701300000000');
  assert.equal(stable.commit, 'abc123');
});

test('classifyAndroidChannels : sans build décodable, le store reste la stable', async () => {
  const channels = mobile.classifyAndroidChannels('357.12', [
    { version: '357.13', build: null },
    { version: '357.14', build: null },
  ], null, null);
  const stable = channelMap(channels).get('stable');
  assert.equal(stable.version, '357.12');
});

test('classifyAndroidChannels : une OTA plus ancienne ne détrône pas la stable', async () => {
  const channels = mobile.classifyAndroidChannels('357.17', [
    { version: '356.11', build: '35601100000000' },
  ], null, null);
  assert.equal(channelMap(channels).get('stable').version, '357.17');
});

test('classifyAndroidChannels : bêta et alpha périmés sous la stable sont ignorés', async () => {
  const channels = mobile.classifyAndroidChannels(
    '357.17',
    [],
    { version: '355.6', source: 'apkmirror', date: '2026-11-16' },
    { version: '355.5', source: 'apkmirror' },
  );
  const byChannel = channelMap(channels);
  assert.equal(byChannel.get('beta').version, null);
  assert.equal(byChannel.get('beta').available, false);
  assert.match(byChannel.get('beta').note, /antérieure à la stable/);
  assert.equal(byChannel.get('alpha').version, null);
  assert.equal(byChannel.get('alpha').available, false);
});

test('classifyAndroidChannels : une bêta en avance reste publiée', async () => {
  const channels = mobile.classifyAndroidChannels(
    '357.17',
    [],
    { version: '357.20', source: 'aptoide' },
    { version: '357.21', source: 'apkmirror' },
  );
  const byChannel = channelMap(channels);
  assert.equal(byChannel.get('beta').version, '357.20');
  assert.equal(byChannel.get('beta').available, true);
  assert.equal(byChannel.get('alpha').version, '357.21');
  assert.equal(byChannel.get('alpha').available, true);
});

test('classifyAndroidChannels : une bêta égale à la stable reste publiée', async () => {
  const channels = mobile.classifyAndroidChannels(
    '357.17',
    [],
    { version: '357.17', source: 'aptoide' },
    null,
  );
  assert.equal(channelMap(channels).get('beta').version, '357.17');
});

// ── Invariant : jamais de bêta/alpha publiée sous la stable ─

test('classifyAndroidChannels : invariant bêta/alpha ≥ stable (200 combinaisons)', () => {
  const versions = ['354.6', '355.0', '355.6', '356.0', '356.11', '357.0', '357.13', '357.17', '358.0', '359.12'];
  const builds = [null, '35500600000000', '35601100000000', '35701300000000', '35901200000000'];
  let seed = 7;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  for (let i = 0; i < 200; i += 1) {
    const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
    const store = rnd() < 0.15 ? null : pick(versions);
    const ota = Array.from({ length: Math.floor(rnd() * 4) }, () => ({
      version: pick(versions),
      build: pick(builds),
    }));
    const external = (version) => (rnd() < 0.5 ? null : { version, source: 'apkmirror' });
    const channels = mobile.classifyAndroidChannels(
      store, ota, external(pick(versions)), external(pick(versions)),
    );
    const stable = channels.find((c) => c.channel === 'stable');
    const stableVersion = stable?.version;
    for (const channel of channels) {
      if (!channel.version || !stableVersion) continue;
      if (channel.channel === 'stable') continue;
      assert.ok(
        mobile.cmpVersion(channel.version, stableVersion) >= 0,
        `${channel.channel} ${channel.version} < stable ${stableVersion}`,
      );
    }
  }
});

test('probeOta : un même centre répété n’est sondé qu’une fois', async () => {
  const fake = fakeFetch([], () => response(404, 'nope'));
  mobile.setFetchImpl(fake);
  await mobile.probeOta('ios', [357, 357], {
    maxRequests: 5000,
    maxDurationMs: 120000,
    batchSize: 8,
    maxAttempts: 1,
    timeoutMs: 500,
  });
  const urls = fake.calls.map((call) => call.url);
  assert.equal(new Set(urls).size, urls.length);
  assert.equal(urls.length, 16 * 21);
});

test('fetchJsonWithRetry : BOM et text/javascript combinés', async () => {
  const body = `\uFEFF{"results":[{"version":"357.1"}]}`;
  const value = await http.fetchJsonWithRetry('https://x/1', {
    ...fastHttp,
    fetch: async () => response(200, body, { 'content-type': 'text/javascript' }),
  });
  assert.equal(value.results[0].version, '357.1');
});
