'use strict';

/**
 * Système mobile — runs complets simulés.
 *
 * Chaque test exécute le vrai `main()` de src/mobile_versions.js avec :
 *  - des sources factices (iTunes + manifestes OTA) ;
 *  - un webhook factice qui compte et peut refuser les envois ;
 *  - un répertoire d'état temporaire.
 *
 * Objectif : prouver qu'une release est envoyée une seule fois, qu'elle n'est
 * jamais perdue (ni en cas d'échec d'envoi, ni sans webhook configuré), et que
 * l'état reste cohérent run après run.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'mobile-e2e-'));
}

function jsonResponse(value) {
  const body = JSON.stringify(value);
  return {
    ok: true,
    status: 200,
    headers: { get: (name) => (String(name).toLowerCase() === 'content-type' ? 'application/json' : null) },
    text: async () => body,
  };
}

function notFound() {
  return { ok: false, status: 404, headers: { get: () => null }, text: async () => '' };
}

/** Sources factices : version App Store et version OTA (bêta iOS). */
function makeSources({ stable = null, beta = null } = {}) {
  const state = {
    stable,
    beta,
    calls: 0,
    set(next) {
      if ('stable' in next) state.stable = next.stable;
      if ('beta' in next) state.beta = next.beta;
    },
    fetch: async (url) => {
      state.calls += 1;
      const s = String(url);
      if (s.includes('itunes.apple.com')) {
        if (!state.stable) return notFound();
        return jsonResponse({
          results: [{ version: state.stable, trackViewUrl: 'https://apps.apple.com/app/id985746746' }],
        });
      }
      if (state.beta && s.includes('discord.com/ios/' + state.beta + '/manifest.json')) {
        return jsonResponse({ metadata: { build: '12345' } });
      }
      return notFound();
    },
  };
  return state;
}

/**
 * Exécute un run complet. `respond` peut refuser un envoi selon son rang.
 * @returns {Promise<{sent:object[], attempts:number, exitCode:number|null, error:Error|null, logs:string[]}>}
 */
async function runCycle(dir, sources, options = {}) {
  const webhook = Object.prototype.hasOwnProperty.call(options, 'webhook')
    ? options.webhook
    : 'https://discord.com/api/webhooks/1/token';
  const sent = [];
  const delivered = [];
  let attempts = 0;
  const send = async (url, body, opts) => {
    attempts += 1;
    sent.push({ url, body, opts, attempt: attempts });
    const verdict = options.respond ? options.respond({ attempt: attempts, body }) : null;
    if (verdict && verdict.status) return { ok: false, status: verdict.status };
    delivered.push({ url, body, opts, attempt: attempts });
    return { ok: true, status: 204 };
  };

  const key = require.resolve('../src/mobile_versions');
  delete require.cache[key];
  if (webhook) process.env.MOBILE_WEBHOOK_URL = webhook;
  else delete process.env.MOBILE_WEBHOOK_URL;
  delete process.env.DISCORD_WEBHOOK_URL;
  if (options.paused) process.env.MOBILE_VERSIONS_PAUSED = '1';
  else delete process.env.MOBILE_VERSIONS_PAUSED;
  process.env.MOBILE_VERSIONS_DATA_DIR = dir;

  const webhookLib = require('../src/lib/webhook');
  webhookLib.sendWebhook = send;

  const mod = require('../src/mobile_versions');
  mod.setFetchImpl(sources.fetch);

  const logs = [];
  const origWarn = console.warn;
  const origLog = console.log;
  console.warn = (...a) => logs.push(a.join(' '));
  console.log = (...a) => logs.push(a.join(' '));
  const origExit = process.exit;
  let exitCode = null;
  process.exit = (code) => {
    exitCode = code;
    throw new Error('__exit__' + code);
  };
  let error = null;
  try {
    await mod.main();
  } catch (e) {
    if (!String((e && e.message) || '').startsWith('__exit__')) error = e;
  } finally {
    console.warn = origWarn;
    console.log = origLog;
    process.exit = origExit;
  }
  return { sent, delivered, attempts, exitCode, error, logs };
}

function statePath(dir) {
  return path.join(dir, 'mobile_versions.json');
}

function readState(dir) {
  return JSON.parse(fs.readFileSync(statePath(dir), 'utf8'));
}

function hasState(dir) {
  return fs.existsSync(statePath(dir));
}

function channelOf(state, platform, channel) {
  return (state.channels || []).find((c) => c && c.platform === platform && c.channel === channel) || null;
}

function versionOf(state, platform, channel) {
  const c = channelOf(state, platform, channel);
  return c ? c.version : null;
}

/** Texte complet d'un message (tous les TextDisplay). */
function messageText(body) {
  const out = [];
  const walk = (comps) => {
    for (const c of comps || []) {
      if (!c || typeof c !== 'object') continue;
      if (c.type === 10 && typeof c.content === 'string') out.push(c.content);
      if (Array.isArray(c.components)) walk(c.components);
    }
  };
  walk((body && body.components) || []);
  return out.join('\n');
}

const isSummary = (body) => /Nouvelles versions|New versions/i.test(messageText(body));
const isRelease = (body) => !isSummary(body) && /Discord (iOS|Android)/.test(messageText(body));

test('E2E mobile : premier run = seed silencieux, état initialisé', async () => {
  const dir = tmpDir();
  const sources = makeSources({ stable: '350.0' });
  const r = await runCycle(dir, sources);
  assert.equal(r.error, null);
  assert.equal(r.sent.length, 0, 'aucun message au premier run');
  assert.equal(hasState(dir), true);
  const st = readState(dir);
  assert.equal(versionOf(st, 'ios', 'stable'), '350.0');
  assert.equal(st.notifyOk, true);
  assert.deepEqual(st.changes, []);
  assert.ok(Array.isArray(st.notifiedFingerprints) && st.notifiedFingerprints.includes('ios|stable|350.0'));
});

test('E2E mobile : une nouvelle version est envoyée une seule fois', async () => {
  const dir = tmpDir();
  const sources = makeSources({ stable: '350.0' });
  await runCycle(dir, sources);
  sources.set({ stable: '350.1' });
  const r = await runCycle(dir, sources);
  assert.equal(r.error, null);
  assert.equal(r.exitCode, null);
  assert.equal(r.sent.length, 1, 'une release = un message');
  assert.ok(isRelease(r.sent[0].body), 'le message est bien une carte de release');
  assert.match(messageText(r.sent[0].body), /350\.0 → 350\.1/);
  assert.equal(r.sent[0].body.flags, 1 << 15);
  const st = readState(dir);
  assert.equal(versionOf(st, 'ios', 'stable'), '350.1');
  assert.equal(st.changes.length, 1);
  assert.equal(st.changes[0].type, 'updated');
  assert.equal(st.history.length, 1);
  assert.equal(st.history[0].to, '350.1');

  const again = await runCycle(dir, sources);
  assert.equal(again.sent.length, 0, 'aucun doublon au run suivant');
  assert.equal(readState(dir).history.length, 1, 'historique inchangé');
});

test('E2E mobile : deux canaux qui bougent = résumé puis deux releases, dans l’ordre', async () => {
  const dir = tmpDir();
  const sources = makeSources({ stable: '350.0', beta: '350.5' });
  await runCycle(dir, sources);
  let st = readState(dir);
  assert.equal(versionOf(st, 'ios', 'stable'), '350.0');
  assert.equal(versionOf(st, 'ios', 'beta'), '350.5');

  sources.set({ stable: '350.1', beta: '350.6' });
  const r = await runCycle(dir, sources);
  assert.equal(r.error, null);
  assert.equal(r.sent.length, 3, 'résumé + 2 releases');
  assert.ok(isSummary(r.sent[0].body), 'le résumé part en premier');
  assert.match(messageText(r.sent[0].body), /350\.1/);
  assert.match(messageText(r.sent[0].body), /350\.6/);
  assert.ok(isRelease(r.sent[1].body));
  assert.ok(isRelease(r.sent[2].body));
  assert.match(messageText(r.sent[1].body), /350\.1/, 'stable avant bêta');
  assert.match(messageText(r.sent[2].body), /350\.6/);
  st = readState(dir);
  assert.equal(st.history.length, 2, 'deux transitions enregistrées');
  assert.deepEqual(
    st.history.map((h) => h.key).sort(),
    ['ios/beta', 'ios/stable'],
  );
});

test('E2E mobile : échec du dernier envoi — rien de perdu, rien de dupliqué', async () => {
  const dir = tmpDir();
  const sources = makeSources({ stable: '350.0', beta: '350.5' });
  await runCycle(dir, sources);

  sources.set({ stable: '350.1', beta: '350.6' });
  // 3 messages : résumé (1), stable (2), bêta (3). Le 3e échoue.
  const failed = await runCycle(dir, sources, {
    respond: ({ attempt }) => (attempt >= 3 ? { status: 400 } : null),
  });
  assert.equal(failed.exitCode, 2, 'le run signale l’échec partiel');
  assert.equal(failed.error, null);

  let st = readState(dir);
  assert.equal(versionOf(st, 'ios', 'stable'), '350.1', 'la release livrée est acquittée');
  assert.equal(versionOf(st, 'ios', 'beta'), '350.5', 'la release échouée est conservée');
  assert.equal(st.notifyOk, false);
  assert.equal(st.history.length, 1, 'seule la release livrée entre dans l’historique');
  assert.equal(st.history[0].key, 'ios/stable');

  // Run suivant : seule la bêta repart, sans résumé et sans redoubler la stable.
  const retry = await runCycle(dir, sources);
  assert.equal(retry.error, null);
  assert.equal(retry.sent.length, 1, 'une seule release renvoyée');
  assert.ok(isRelease(retry.sent[0].body));
  assert.match(messageText(retry.sent[0].body), /350\.6/);
  assert.doesNotMatch(messageText(retry.sent[0].body), /350\.1/);
  st = readState(dir);
  assert.equal(versionOf(st, 'ios', 'beta'), '350.6');
  assert.equal(st.notifyOk, true);
  assert.equal(st.history.length, 2);

  const after = await runCycle(dir, sources);
  assert.equal(after.sent.length, 0, 'plus rien à envoyer ensuite');
});

test('E2E mobile : échec total — état inchangé, tout repart au run suivant', async () => {
  const dir = tmpDir();
  const sources = makeSources({ stable: '350.0' });
  await runCycle(dir, sources);

  sources.set({ stable: '350.1' });
  const failed = await runCycle(dir, sources, { respond: () => ({ status: 400 }) });
  assert.equal(failed.exitCode, 2);
  let st = readState(dir);
  assert.equal(versionOf(st, 'ios', 'stable'), '350.0', 'version non acquittée');
  assert.equal(st.notifyOk, false);
  assert.equal(st.history.length, 0);

  const retry = await runCycle(dir, sources);
  assert.equal(retry.sent.length, 1);
  assert.match(messageText(retry.sent[0].body), /350\.1/);
  st = readState(dir);
  assert.equal(versionOf(st, 'ios', 'stable'), '350.1');
  assert.equal(st.notifyOk, true);
});

test('E2E mobile : webhook absent — release conservée et envoyée plus tard', async () => {
  const dir = tmpDir();
  const sources = makeSources({ stable: '350.0' });
  await runCycle(dir, sources);

  sources.set({ stable: '350.1' });
  const skipped = await runCycle(dir, sources, { webhook: null });
  assert.equal(skipped.error, null);
  assert.equal(skipped.sent.length, 0, 'rien ne peut partir sans webhook');
  assert.equal(skipped.exitCode, null, 'absence de webhook n’est pas une panne de collecte');
  let st = readState(dir);
  assert.equal(versionOf(st, 'ios', 'stable'), '350.0', 'la version n’est pas acquittée');
  assert.equal(st.notifyOk, false);
  assert.ok(
    skipped.logs.some((l) => /NOTIFY_SKIP/.test(l)),
    'le run explique pourquoi rien n’est parti',
  );

  const back = await runCycle(dir, sources);
  assert.equal(back.sent.length, 1, 'la release part dès que le webhook revient');
  assert.match(messageText(back.sent[0].body), /350\.0 → 350\.1/);
  st = readState(dir);
  assert.equal(versionOf(st, 'ios', 'stable'), '350.1');
  assert.equal(st.notifyOk, true);
});

test('E2E mobile : état corrompu — seed propre, aucune notification surprise', async () => {
  const dir = tmpDir();
  fs.writeFileSync(statePath(dir), '{ pas du json');
  const sources = makeSources({ stable: '350.0' });
  const r = await runCycle(dir, sources);
  assert.equal(r.error, null);
  assert.equal(r.sent.length, 0, 'un état illisible ne doit pas déclencher d’envoi');
  const st = readState(dir);
  assert.equal(versionOf(st, 'ios', 'stable'), '350.0');
  assert.equal(st.notifyOk, true);
  assert.ok(r.logs.some((l) => /loadPrevious/.test(l)), 'l’incident est journalisé');
});

test('E2E mobile : pause — aucun scrape, aucun envoi, état intact', async () => {
  const dir = tmpDir();
  const sources = makeSources({ stable: '350.0' });
  await runCycle(dir, sources);
  const before = readState(dir);

  const sources2 = makeSources({ stable: '350.9' });
  const r = await runCycle(dir, sources2, { paused: true });
  delete process.env.MOBILE_VERSIONS_PAUSED;
  assert.equal(r.sent.length, 0);
  assert.equal(sources2.calls, 0, 'aucune requête réseau en pause');
  assert.deepEqual(readState(dir), before, 'état strictement inchangé');
});

test('E2E mobile : version régressée par une source — ignorée, pas de notification', async () => {
  const dir = tmpDir();
  const sources = makeSources({ stable: '350.5' });
  await runCycle(dir, sources);

  sources.set({ stable: '349.9' });
  const r = await runCycle(dir, sources);
  assert.equal(r.sent.length, 0, 'une régression de source n’est pas une release');
  const st = readState(dir);
  assert.equal(versionOf(st, 'ios', 'stable'), '350.5');
  const c = channelOf(st, 'ios', 'stable');
  assert.equal(c.stale, true);
  assert.match(String(c.staleReason), /régressée/i);
});

test('E2E mobile : source indisponible — version connue conservée, pas de notification', async () => {
  const dir = tmpDir();
  const sources = makeSources({ stable: '350.5' });
  await runCycle(dir, sources);

  sources.set({ stable: null });
  const r = await runCycle(dir, sources);
  assert.equal(r.error, null);
  assert.equal(r.sent.length, 0);
  const st = readState(dir);
  assert.equal(versionOf(st, 'ios', 'stable'), '350.5', 'la version connue survit à une panne');
  assert.equal(channelOf(st, 'ios', 'stable').stale, true);
});

test('E2E mobile : même version, nouveau build — annoncé une fois', async () => {
  const dir = tmpDir();
  const sources = makeSources({ stable: '350.0', beta: '350.5' });
  await runCycle(dir, sources);

  sources.set({ beta: '350.5' });
  // Nouveau build sur la même version : le manifeste OTA change de build.
  const originalFetch = sources.fetch;
  const dirState = sources;
  const fetchWithBuild = async (url) => {
    const s = String(url);
    if (dirState.beta && s.includes('discord.com/ios/' + dirState.beta + '/manifest.json')) {
      dirState.calls += 1;
      return jsonResponse({ metadata: { build: '99999' } });
    }
    return originalFetch(url);
  };
  dirState.fetch = fetchWithBuild;

  const r = await runCycle(dir, sources);
  assert.equal(r.sent.length, 1, 'un rebuild est annoncé');
  assert.match(messageText(r.sent[0].body), /99999/);
  const again = await runCycle(dir, sources);
  assert.equal(again.sent.length, 0, 'pas de second envoi du même build');
});

// — Simulation aléatoire : aucune release livrée deux fois, convergence garantie —
function mulberry32(a) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Texte comparable : les horodatages relatifs changent à chaque run. */
const stableText = (body) => messageText(body).replace(/<t:\d+(?::[A-Za-z])?>/g, '<t>');

test('E2E mobile : 25 simulations aléatoires — aucun doublon, aucune perte', async () => {
  const rnd = mulberry32(0xbead5eed);
  const ri = (a, b) => a + Math.floor(rnd() * (b - a + 1));

  for (let s = 0; s < 25; s += 1) {
    const dir = tmpDir();
    const sources = makeSources({ stable: '350.0', beta: rnd() < 0.5 ? '350.5' : null });
    const deliveredTexts = new Set();
    const bumpStable = () => {
      const [major, minor] = sources.stable.split('.').map(Number);
      sources.stable = major + '.' + (minor + ri(1, 2));
    };
    const maybeBeta = () => {
      if (rnd() < 0.2) {
        sources.beta = null;
        return;
      }
      const [major, minor] = sources.stable.split('.').map(Number);
      sources.beta = major + '.' + (minor + ri(1, 8));
    };

    const runs = ri(3, 6);
    for (let k = 0; k < runs; k += 1) {
      if (rnd() < 0.7) bumpStable();
      if (rnd() < 0.5) maybeBeta();
      const missingWebhook = rnd() < 0.15;
      const mode = rnd();
      const respond =
        mode < 0.5
          ? null
          : mode < 0.75
            ? ({ attempt }) => (attempt >= ri(2, 4) ? { status: 400 } : null)
            : () => ({ status: 400 });
      const res = await runCycle(dir, sources, {
        ...(missingWebhook ? { webhook: null } : {}),
        ...(respond ? { respond } : {}),
      });
      assert.equal(res.error, null, 'simulation ' + s + ' run ' + k + ' : aucune exception');

      for (const msg of res.delivered) {
        if (!isRelease(msg.body)) continue;
        const txt = stableText(msg.body);
        assert.equal(deliveredTexts.has(txt), false, 'simulation ' + s + ' : release livrée deux fois');
        deliveredTexts.add(txt);
      }

      const st = readState(dir);
      const tuples = st.history.map((h) => h.key + '|' + h.to + '|' + (h.build || ''));
      assert.equal(new Set(tuples).size, tuples.length, 'simulation ' + s + ' : historique dupliqué');
    }

    // Convergence : deux runs sans changement, webhook disponible.
    await runCycle(dir, sources);
    const quiet = await runCycle(dir, sources);
    assert.equal(quiet.error, null);
    assert.equal(quiet.delivered.length, 0, 'simulation ' + s + ' : plus rien à envoyer');
    const st = readState(dir);
    assert.equal(versionOf(st, 'ios', 'stable'), sources.stable, 'simulation ' + s + ' : version stable à jour');
    if (sources.beta && cmpVersion(sources.beta, sources.stable) > 0) {
      assert.equal(versionOf(st, 'ios', 'beta'), sources.beta, 'simulation ' + s + ' : bêta à jour');
    }
    assert.equal(st.notifyOk, true, 'simulation ' + s + ' : notifications saines');
  }
});

function cmpVersion(a, b) {
  const pa = String(a).split(/[^0-9]+/).filter(Boolean).map(Number);
  const pb = String(b).split(/[^0-9]+/).filter(Boolean).map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x !== y) return x - y;
  }
  return 0;
}
