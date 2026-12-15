'use strict';

/**
 * Canaux bêta mobiles (#mobile-platform-updates).
 *
 * Constat en production (déc. 2026) : iOS bêta et Android bêta n'étaient plus
 * jamais annoncées. Le dépôt de datamining ne publie que l'alpha (track 2),
 * les manifestes OTA ne contiennent que des stables, Aptoide HTML/APKMirror
 * renvoient 403 et l'étape navigateur était désactivée. Ces tests couvrent les
 * nouvelles sources HTTP (API Aptoide, RSS APKMirror, page TestFlight) et
 * vérifient, run complet à l'appui, que les bêtas sont de nouveau envoyées.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const mobile = require('../src/mobile_versions');

function response(body, { status = 200, type = 'application/json' } = {}) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (n) => (String(n).toLowerCase() === 'content-type' ? type : null) },
    text: async () => text,
  };
}
const notFound = () => response('', { status: 404, type: 'text/plain' });

const APTOIDE_FIXTURE = {
  info: { status: 'OK' },
  datalist: {
    list: [
      { file: { vername: '357.17 - Stable', vercode: 357017 }, updated: '2026-12-10 08:00:00' },
      { file: { vername: '359.8 - Beta', vercode: 359108 }, updated: '2026-12-14 21:03:11' },
      { file: { vername: '359.6 - Beta', vercode: 359106 }, updated: '2026-12-11 10:00:00' },
      { file: { vername: '360.1 - Alpha', vercode: 360201 }, updated: '2026-12-15 17:20:00' },
      { file: { vername: 'garbage' } },
      null,
    ],
  },
};

const FEED_FIXTURE = `<?xml version="1.0"?><rss><channel><title>Discord</title>
<item><title>Discord 359.9 - Beta by Discord Inc.</title><pubDate>Mon, 15 Dec 2026 10:00:00 +0000</pubDate></item>
<item><title><![CDATA[Discord 360.1 - Alpha by Discord Inc.]]></title><pubDate>Mon, 15 Dec 2026 17:30:00 +0000</pubDate></item>
<item><title>Discord 357.17 - Stable by Discord Inc.</title><pubDate>Wed, 10 Dec 2026 09:00:00 +0000</pubDate></item>
</channel></rss>`;

test('parseAptoideApiVersions : track lu dans le versionName, dates ISO', () => {
  const r = mobile.parseAptoideApiVersions(APTOIDE_FIXTURE);
  assert.equal(r.beta.version, '359.8');
  assert.equal(r.beta.date, '2026-12-14T21:03:11.000Z');
  assert.equal(r.alpha.version, '360.1');
  assert.equal(r.stable.version, '357.17');
  assert.deepEqual(r.versions.beta, ['359.8', '359.6']);
  assert.equal(r.source, 'aptoide_api');
  assert.equal(mobile.parseAptoideApiVersions({ datalist: { list: [] } }), null);
  assert.equal(mobile.parseAptoideApiVersions(null), null);
  assert.equal(mobile.parseAptoideApiVersions({ datalist: { list: 'x' } }), null);
});

test('parseApkMirrorFeed : titres RSS (CDATA compris), Cloudflare → null', () => {
  const r = mobile.parseApkMirrorFeed(FEED_FIXTURE);
  assert.equal(r.beta.version, '359.9');
  assert.equal(r.beta.date, '2026-12-15T10:00:00.000Z');
  assert.equal(r.alpha.version, '360.1');
  assert.equal(r.stable.version, '357.17');
  assert.equal(mobile.parseApkMirrorFeed('<html><title>Just a moment...</title></html>'), null);
  assert.equal(mobile.parseApkMirrorFeed(''), null);
  assert.equal(mobile.parseApkMirrorFeed('<rss><channel></channel></rss>'), null);
});

test('iosBetaFromTestFlight : version ouverte, bêta pleine, garde « iOS 16.0 »', async (t) => {
  t.after(() => mobile.resetFetchImpl());
  const quiet = console.log;
  console.log = () => {};
  try {
    mobile.setFetchImpl(async () => response('<div>Discord</div><p>Version 359.0 (124900)</p>', { type: 'text/html' }));
    assert.deepEqual(await mobile.iosBetaFromTestFlight(), { version: '359.0', source: 'testflight_page', build: null });
    mobile.setFetchImpl(async () => response('<p>This beta is full.</p>', { type: 'text/html' }));
    assert.equal(await mobile.iosBetaFromTestFlight(), null);
    mobile.setFetchImpl(async () => response('<p>Requires iOS Version 16.0 or later</p>', { type: 'text/html' }));
    assert.equal(await mobile.iosBetaFromTestFlight(), null);
  } finally {
    console.log = quiet;
  }
});

// ---------------------------------------------------------------- runs complets

function makeWorld(over = {}) {
  const w = {
    iosStore: '358.0',
    aptoide: APTOIDE_FIXTURE,
    feed: FEED_FIXTURE,
    testflight: '<p>Version 359.0</p>',
    datamine: [
      { commit: { message: '360.1 (360201)', author: { date: '2026-12-15T17:13:21Z' } } },
      { commit: { message: '360.0 (360200)', author: { date: '2026-12-14T23:34:54Z' } } },
    ],
    ...over,
  };
  w.fetch = async (url) => {
    const s = String(url);
    if (s.includes('itunes.apple.com')) {
      return response({ results: [{ version: w.iosStore, trackViewUrl: 'https://apps.apple.com/app/id985746746' }] });
    }
    if (s.includes('play.google.com')) return response('<div>357.17 - Stable</div>', { type: 'text/html' });
    if (s.includes('ws75.aptoide.com')) return w.aptoide ? response(w.aptoide) : response('', { status: 403 });
    if (s.includes('apkmirror.com/apk/')) return w.feed ? response(w.feed, { type: 'application/rss+xml' }) : response('', { status: 403 });
    if (s.includes('testflight.apple.com')) return w.testflight ? response(w.testflight, { type: 'text/html' }) : notFound();
    if (s.includes('api.github.com/repos/Wumpus-Central')) return response(w.datamine);
    return notFound();
  };
  return w;
}

async function runMain(dir, world) {
  const sent = [];
  const key = require.resolve('../src/mobile_versions');
  delete require.cache[key];
  process.env.MOBILE_WEBHOOK_URL = 'https://discord.com/api/webhooks/1/token';
  delete process.env.DISCORD_WEBHOOK_URL;
  delete process.env.MOBILE_VERSIONS_PAUSED;
  process.env.MOBILE_VERSIONS_DATA_DIR = dir;
  const webhookLib = require('../src/lib/webhook');
  const realSend = webhookLib.sendWebhook;
  webhookLib.sendWebhook = async (url, body) => {
    sent.push(JSON.stringify(body));
    return { ok: true, status: 204 };
  };
  const mod = require('../src/mobile_versions');
  mod.setFetchImpl(world.fetch);
  const logs = [];
  const [log, warn, exit] = [console.log, console.warn, process.exit];
  console.log = (...a) => logs.push(a.join(' '));
  console.warn = (...a) => logs.push(a.join(' '));
  process.exit = (code) => { throw new Error('__exit__' + code); };
  try {
    await mod.main({ ota: { maxDurationMs: 2000 } });
  } catch (e) {
    if (!String(e && e.message).startsWith('__exit__')) throw e;
  } finally {
    console.log = log;
    console.warn = warn;
    process.exit = exit;
    webhookLib.sendWebhook = realSend;
    mod.resetFetchImpl();
    delete require.cache[key];
  }
  const state = JSON.parse(fs.readFileSync(path.join(dir, 'mobile_versions.json'), 'utf8'));
  const ch = (p, c) => state.channels.find((x) => x.platform === p && x.channel === c) || {};
  return { sent, logs, state, ch };
}

test('run complet : bêtas iOS et Android de nouveau détectées et envoyées', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mobile-beta-'));
  // 1er run : sources bêta muettes (situation de production actuelle).
  const silent = makeWorld({ aptoide: null, feed: null, testflight: '<p>This beta is full</p>' });
  const r1 = await runMain(dir, silent);
  assert.equal(r1.ch('ios', 'beta').version || null, null);
  assert.equal(r1.ch('android', 'beta').version || null, null);
  assert.equal(r1.ch('android', 'alpha').version, '360.1');

  // 2e run : les nouvelles sources répondent.
  const r2 = await runMain(dir, makeWorld());
  assert.equal(r2.ch('android', 'beta').version, '359.9', 'plus récente entre Aptoide API (359.8) et RSS (359.9)');
  assert.equal(r2.ch('ios', 'beta').version, '359.0');
  assert.equal(r2.ch('ios', 'beta').source, 'testflight_page');
  const all = r2.sent.join('\n');
  assert.match(all, /359\.9/, 'bêta Android envoyée');
  assert.match(all, /359\.0/, 'bêta iOS envoyée');

  // 3e run identique : rien n'est renvoyé (pas de doublon).
  const r3 = await runMain(dir, makeWorld());
  assert.equal(r3.sent.length, 0, r3.sent.join('\n'));

  // 4e run : sources de nouveau muettes → versions conservées, aucun envoi.
  const r4 = await runMain(dir, silent);
  assert.equal(r4.ch('android', 'beta').version, '359.9');
  assert.equal(r4.ch('ios', 'beta').version, '359.0');
  assert.equal(r4.sent.length, 0);
});

test('run complet : une bêta miroir plus ancienne que la stable n’est jamais annoncée', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mobile-beta-'));
  const old = {
    datalist: { list: [{ file: { vername: '355.6 - Beta' } }, { file: { vername: '357.17 - Stable' } }] },
  };
  const r = await runMain(dir, makeWorld({ aptoide: old, feed: null, testflight: null }));
  assert.equal(r.ch('android', 'beta').version || null, null);
  assert.doesNotMatch(r.sent.join('\n'), /355\.6/);
});
