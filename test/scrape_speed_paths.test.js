'use strict';
/**
 * Chemins de vitesse du scrape Canary :
 *  - attente en place du hash annoncé par version.canary.json (au lieu d'un
 *    FAST SKIP puis d'un nouveau process 4 s plus tard) ;
 *  - pré-chauffage du pool de chunks pendant l'attente du watcher ;
 *  - transmission du hash au process enfant par le watcher.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const fs = require('fs-extra');

const { awaitExpectedVersionHash, versionHashMatches } = require('../src/lib/expected_build');
const { prewarmPool, startPrewarm, manifestTargets, ASSET_BASE } = require('../src/lib/pool_prewarm');
const download = require('../src/lib/download');
const watch = require('../src/scrape_watch');

const quiet = async (fn) => {
  const [log, warn] = [console.log, console.warn];
  console.log = () => {};
  console.warn = () => {};
  try { return await fn(); } finally { console.log = log; console.warn = warn; }
};

function fakeClock() {
  let t = 1_000_000;
  return { now: () => t, sleep: async (ms) => { t += ms; } };
}

// ---------------------------------------------------------------- hash attendu

test('versionHashMatches : préfixes ≥ 7, insensible à la casse', () => {
  assert.equal(versionHashMatches('b205f700c2d6', 'b205f70'), true);
  assert.equal(versionHashMatches('B205F700', 'b205f700c2d6aa'), true);
  assert.equal(versionHashMatches('b205f7', 'b205f7'), false);
  assert.equal(versionHashMatches('b205f700', 'c205f700'), false);
  assert.equal(versionHashMatches('', 'b205f700'), false);
  assert.equal(versionHashMatches(null, undefined), false);
});

test('awaitExpectedVersionHash : déjà servi → aucune sonde', async () => {
  let probes = 0;
  const build = { buildNumber: '100', versionHash: 'abcdef1234' };
  const out = await awaitExpectedVersionHash(build, 'abcdef1', { fetchBuild: async () => { probes++; } });
  assert.equal(out, build);
  assert.equal(probes, 0);
});

test('awaitExpectedVersionHash : sans hash attendu → inchangé', async () => {
  const build = { buildNumber: '100', versionHash: 'abcdef1234' };
  assert.equal(await awaitExpectedVersionHash(build, '', {}), build);
  assert.equal(await awaitExpectedVersionHash(null, 'abcdef1', {}), null);
});

test('awaitExpectedVersionHash : edge en retard puis servi', async () => {
  const clk = fakeClock();
  const seq = [
    { buildNumber: '100', versionHash: 'old0000aaaa' },
    null,
    { buildNumber: '101', versionHash: 'new1111bbbb' },
  ];
  let probes = 0;
  const out = await quiet(() => awaitExpectedVersionHash(
    { buildNumber: '100', versionHash: 'old0000aaaa' },
    'new1111',
    { ...clk, fetchBuild: async () => seq[probes++], delayMs: 400, maxWaitMs: 8000 },
  ));
  assert.equal(out.buildNumber, '101');
  assert.equal(probes, 3);
});

test('awaitExpectedVersionHash : un build plus récent (autre hash) suffit', async () => {
  const clk = fakeClock();
  const out = await quiet(() => awaitExpectedVersionHash(
    { buildNumber: '100', versionHash: 'old0000aaaa' },
    'new1111',
    { ...clk, fetchBuild: async () => ({ buildNumber: '102', versionHash: 'zzz9999cccc' }) },
  ));
  assert.equal(out.buildNumber, '102');
});

test('awaitExpectedVersionHash : erreurs réseau tolérées, échéance respectée', async () => {
  const clk = fakeClock();
  const start = clk.now();
  let probes = 0;
  const build = { buildNumber: '100', versionHash: 'old0000aaaa' };
  const out = await quiet(() => awaitExpectedVersionHash(build, 'new1111', {
    ...clk,
    delayMs: 400,
    maxWaitMs: 2000,
    hedge: 1,
    fetchBuild: async () => { probes++; throw new Error('ECONNRESET'); },
  }));
  assert.equal(out, build);
  // tour immédiat + un tour toutes les 400 ms dans une fenêtre de 2 s
  assert.ok(probes >= 4 && probes <= 6, String(probes));
  assert.ok(clk.now() - start <= 2000, String(clk.now() - start));
});

test('awaitExpectedVersionHash : Retry-After trop long → abandon immédiat', async () => {
  const clk = fakeClock();
  let probes = 0;
  const build = { buildNumber: '100', versionHash: 'old0000aaaa' };
  const out = await quiet(() => awaitExpectedVersionHash(build, 'new1111', {
    ...clk,
    hedge: 1,
    fetchBuild: async () => { probes++; throw Object.assign(new Error('429'), { retryAfterTooLong: true }); },
  }));
  assert.equal(out, build);
  assert.equal(probes, 1);
});

test('awaitExpectedVersionHash : un build plus ANCIEN servi par un edge n’est jamais retenu', async () => {
  const clk = fakeClock();
  const build = { buildNumber: '100', versionHash: 'old0000aaaa' };
  const out = await quiet(() => awaitExpectedVersionHash(build, 'new1111', {
    ...clk,
    maxWaitMs: 1500,
    fetchBuild: async () => ({ buildNumber: '99', versionHash: 'older00dddd' }),
  }));
  assert.equal(out, build);
});

test('awaitExpectedVersionHash : requêtes parallèles, un seul serveur à jour suffit', async () => {
  const clk = fakeClock();
  let calls = 0;
  // Déploiement progressif : 1 réponse sur 3 vient d'un serveur déjà à jour.
  const fetchBuild = async () => {
    calls++;
    return calls % 3 === 0
      ? { buildNumber: '101', versionHash: 'new1111bbbb', assets: ['a'], cssAssets: [] }
      : { buildNumber: '100', versionHash: 'old0000aaaa' };
  };
  const out = await quiet(() => awaitExpectedVersionHash(
    { buildNumber: '100', versionHash: 'old0000aaaa' },
    'new1111',
    { ...clk, fetchBuild, hedge: 3 },
  ));
  assert.equal(out.buildNumber, '101');
  assert.equal(calls, 3, 'trouvé dès le premier tour, sans attendre');
});

test('awaitExpectedVersionHash : premier tour immédiat, puis cadence courte', async () => {
  const clk = fakeClock();
  const start = clk.now();
  const seen = [];
  const out = await quiet(() => awaitExpectedVersionHash(
    { buildNumber: '100', versionHash: 'old0000aaaa' },
    'new1111',
    {
      ...clk,
      hedge: 2,
      fetchBuild: async () => {
        seen.push(clk.now() - start);
        return seen.length >= 5 ? { buildNumber: '101', versionHash: 'new1111' } : { buildNumber: '100', versionHash: 'old0000aaaa' };
      },
    },
  ));
  assert.equal(out.buildNumber, '101');
  assert.deepEqual(seen, [0, 0, 200, 200, 400, 400]);
});

test('awaitExpectedVersionHash : une réponse en erreur n’empêche pas les autres de gagner', async () => {
  const clk = fakeClock();
  let n = 0;
  const out = await quiet(() => awaitExpectedVersionHash(
    { buildNumber: '100', versionHash: 'old0000aaaa' },
    'new1111',
    {
      ...clk,
      hedge: 3,
      fetchBuild: async () => {
        n++;
        if (n === 1) throw new Error('ECONNRESET');
        if (n === 2) return null;
        return { buildNumber: '101', versionHash: 'new1111cccc' };
      },
    },
  ));
  assert.equal(out.buildNumber, '101');
});

// ---------------------------------------------------------------- pré-chauffage

const H = (n) => crypto.createHash('sha256').update(String(n)).digest('hex').slice(0, 20);
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

function makeCorpus(n) {
  const files = {};
  const chunks = {};
  for (let i = 0; i < n; i++) {
    const name = `${i}.${H(i)}.js`;
    const body = Buffer.from(`(self.webpackChunk=self.webpackChunk||[]).push([[${i}],{${i}:function(){return "chunk-${i}-${'x'.repeat(80)}"}}]);`);
    files[name] = body;
    chunks[name] = { name: `c${i}.js`, original: name, size: body.length, sha256: sha(body).slice(0, 16), kind: 'chunk', chunkId: String(i) };
  }
  return { files, manifest: { version: 1, chunks } };
}

function fakeFetch(files, opts = {}) {
  const calls = [];
  const impl = async (url, init = {}) => {
    calls.push(url);
    if (opts.onCall) await opts.onCall(url, init);
    if (init.signal && init.signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    const name = url.slice(ASSET_BASE.length);
    let body = files[name];
    if (opts.override && opts.override[name] !== undefined) body = opts.override[name];
    if (!body) return { ok: false, status: 404, body: { destroy() {} } };
    return {
      ok: true,
      status: 200,
      headers: { get: () => String(body.length) },
      arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength),
      buffer: async () => body,
    };
  };
  return { impl, calls };
}

test('manifestTargets : uniquement les .js immuables, sans doublon ni chemin', () => {
  const t = manifestTargets({
    chunks: {
      a: { original: '1.0123456789abcdef01.js', sha256: 'ABCDEF0123456789' },
      b: { original: '1.0123456789abcdef01.js' },
      c: { original: 'web.0123456789abcdef01.js' },
      d: { original: 'style.0123456789abcdef01.css' },
      e: { original: '../evil.0123456789abcdef01.js' },
      f: { original: 'mutable.js' },
      g: null,
      h: { original: '2.fedcba9876543210ff.js', sha256: 'not-hex!' },
    },
  });
  assert.deepEqual(t, [
    { name: '1.0123456789abcdef01.js', sha256Prefix: 'abcdef0123456789' },
    { name: '2.fedcba9876543210ff.js', sha256Prefix: null },
  ]);
  assert.deepEqual(manifestTargets(null), []);
  assert.deepEqual(manifestTargets({ chunks: 'x' }), []);
});

test('prewarmPool : télécharge, vérifie et rend les chunks réutilisables par takeFromPool', async () => {
  const assetsDir = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'prewarm-')), 'assets');
  const { files, manifest } = makeCorpus(30);
  const names = Object.keys(files);
  // déjà présents : un dans assets/, un dans le pool → pas re-téléchargés
  await fs.ensureDir(assetsDir);
  await fs.writeFile(path.join(assetsDir, names[0]), files[names[0]]);
  await fs.ensureDir(download.poolDirFor(assetsDir));
  await fs.writeFile(path.join(download.poolDirFor(assetsDir), names[1]), files[names[1]]);
  // empreinte fausse côté serveur → rejeté ; page HTML → rejetée ; 404 → échec
  const override = {
    [names[2]]: Buffer.from('tampered'.repeat(20)),
    [names[3]]: Buffer.from('<!DOCTYPE html><html>' + 'x'.repeat(100)),
    [names[4]]: null,
  };
  const { impl, calls } = fakeFetch(files, { override });
  const stats = await prewarmPool({ assetsDir, manifest, fetch: impl, concurrency: 5 });
  assert.equal(stats.targets, 30);
  assert.equal(stats.present, 2);
  assert.equal(stats.rejected, 2);
  assert.equal(stats.failed, 1);
  assert.equal(stats.downloaded, 25);
  assert.equal(stats.aborted, false);
  assert.equal(calls.length, 28);

  const pre = download.prewarmDirFor(assetsDir);
  assert.equal(await fs.pathExists(path.join(pre, names[2])), false);
  assert.equal(await fs.pathExists(path.join(pre, names[3])), false);
  const left = (await fs.readdir(pre)).filter((f) => f.includes('.part.'));
  assert.deepEqual(left, [], 'aucun fichier temporaire laissé');

  // Le scrape suivant reprend les chunks pré-chauffés (intégrité vérifiée).
  const fp = path.join(assetsDir, names[10]);
  assert.equal(await download.takeFromPool(assetsDir, names[10], fp), true);
  assert.deepEqual(await fs.readFile(fp), files[names[10]]);
  assert.equal(await fs.pathExists(path.join(pre, names[10])), false, 'déplacé, pas copié');

  // Fichier pré-chauffé sans empreinte (écriture interrompue) → refusé et supprimé.
  await fs.remove(path.join(pre, names[11] + '.sha256'));
  assert.equal(await download.takeFromPool(assetsDir, names[11], path.join(assetsDir, names[11])), false);
  assert.equal(await fs.pathExists(path.join(pre, names[11])), false);

  // Deuxième passe : tout ce qui est valide est déjà là.
  const again = fakeFetch(files, { override });
  const s2 = await prewarmPool({ assetsDir, manifest, fetch: again.impl });
  assert.equal(s2.downloaded, 1, 'seul le fichier sans empreinte supprimé est retéléchargé');
  assert.equal(again.calls.length, 4);
});

test('prewarmPool : sidecar .sha256 toujours présent quand le fichier est visible', async () => {
  const assetsDir = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'prewarm-')), 'assets');
  const { files, manifest } = makeCorpus(12);
  const pre = download.prewarmDirFor(assetsDir);
  const violations = [];
  const { impl } = fakeFetch(files, {
    onCall: async () => {
      if (!(await fs.pathExists(pre))) return;
      for (const f of await fs.readdir(pre)) {
        if (!f.endsWith('.js')) continue;
        if (!(await fs.pathExists(path.join(pre, f + '.sha256')))) violations.push(f);
      }
    },
  });
  await prewarmPool({ assetsDir, manifest, fetch: impl, concurrency: 3 });
  assert.deepEqual(violations, []);
  for (const f of (await fs.readdir(pre)).filter((x) => x.endsWith('.js'))) {
    // Format « <sha256> <taille> » : la taille permet la reprise sans relecture.
    const [digest, size] = (await fs.readFile(path.join(pre, f + '.sha256'), 'utf8')).trim().split(/\s+/);
    const body = await fs.readFile(path.join(pre, f));
    assert.equal(digest, sha(body));
    assert.equal(Number(size), body.length);
  }
});

test('takeFromPool : reprise sans relecture ; sans empreinte → refusé et retiré ; absent → false', async () => {
  const assetsDir = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'pool-take-')), 'assets');
  const { files } = makeCorpus(3);
  const names = Object.keys(files);
  const pool = download.poolDirFor(assetsDir);
  await fs.ensureDir(assetsDir);
  await fs.ensureDir(pool);
  const take = (name) => download.takeFromPool(assetsDir, name, path.join(assetsDir, name));

  await fs.writeFile(path.join(pool, names[0]), files[names[0]]);
  await fs.writeFile(path.join(pool, names[0] + '.sha256'), download.integrityRecord(sha(files[names[0]]), files[names[0]].length));
  assert.equal(await take(names[0]), true, 'fichier avec empreinte repris');
  assert.deepEqual(await fs.readFile(path.join(assetsDir, names[0])), files[names[0]]);
  assert.equal(await fs.pathExists(path.join(assetsDir, names[0] + '.sha256')), true, 'empreinte déplacée avec le fichier');
  assert.equal(await fs.pathExists(path.join(pool, names[0])), false, 'déplacé, pas copié');

  await fs.writeFile(path.join(pool, names[1]), files[names[1]]);
  assert.equal(await take(names[1]), false, 'sans empreinte → refusé');
  assert.equal(await fs.pathExists(path.join(pool, names[1])), false, 'et retiré du pool');

  assert.equal(await take(names[2]), false, 'absent du pool et du pré-chauffage');
});

test('clearAssetsDir : échange de dossiers, le pool ne garde que les chunks immuables et leurs empreintes', async () => {
  const assetsDir = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'pool-swap-')), 'assets');
  const pool = download.poolDirFor(assetsDir);
  await fs.ensureDir(assetsDir);
  await fs.ensureDir(pool);
  await fs.writeFile(path.join(pool, 'dddddddddddddddd.js'), 'stale chunk of the build before'); // non repris
  const keep = 'aaaaaaaaaaaaaaaa.js';
  await fs.writeFile(path.join(assetsDir, keep), 'x'.repeat(100));
  await fs.writeFile(path.join(assetsDir, keep + '.sha256'), download.integrityRecord(sha(Buffer.from('x'.repeat(100))), 100));
  await fs.writeFile(path.join(assetsDir, 'web.bbbbbbbbbbbbbbbb.js'), 'web bundle');
  await fs.writeFile(path.join(assetsDir, keep + '.part.1.abc'), 'partial');
  await fs.ensureDir(path.join(assetsDir, 'nested'));
  await download.clearAssetsDir(assetsDir);
  assert.deepEqual(await fs.readdir(assetsDir), []);
  assert.deepEqual((await fs.readdir(pool)).sort(), [keep, keep + '.sha256']);
});

test('prewarmPool : manifeste illisible → aucune requête, pas d’erreur', async () => {
  const assetsDir = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'prewarm-')), 'assets');
  const { impl, calls } = fakeFetch({});
  const stats = await prewarmPool({ assetsDir, manifestFile: path.join(assetsDir, 'missing.json'), fetch: impl });
  assert.equal(stats.targets, 0);
  assert.equal(calls.length, 0);
});

test('startPrewarm : stop() interrompt vite et ne rejette jamais', async () => {
  const assetsDir = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'prewarm-')), 'assets');
  const { files, manifest } = makeCorpus(200);
  let started = 0;
  const { impl } = fakeFetch(files, {
    onCall: async (url, init) => {
      started++;
      await new Promise((r) => {
        const t = setTimeout(r, 20);
        if (init.signal) init.signal.addEventListener('abort', () => { clearTimeout(t); r(); }, { once: true });
      });
    },
  });
  const pw = startPrewarm({ assetsDir, manifest, fetch: impl, concurrency: 4 });
  await new Promise((r) => setTimeout(r, 70));
  const t = Date.now();
  const stats = await pw.stop();
  assert.ok(Date.now() - t < 500, 'arrêt rapide');
  assert.equal(stats.aborted, true);
  assert.ok(stats.downloaded < 200);
  const after = started;
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(started, after, 'plus aucune requête après stop()');
  const parts = (await fs.readdir(download.prewarmDirFor(assetsDir))).filter((f) => f.includes('.part.'));
  assert.deepEqual(parts, []);
});

// ---------------------------------------------------------------- watcher

test('watcher : scrapeOnce transmet le hash attendu et arrête le pré-chauffage avant', async () => {
  const order = [];
  const pw = watch.beginPrewarm(() => ({
    done: Promise.resolve({ ok: true }),
    stop: async () => { order.push('stop'); return { aborted: true }; },
  }));
  assert.ok(pw);
  assert.equal(watch.beginPrewarm(() => { throw new Error('jamais deux pré-chauffages'); }), pw);
  let hint = null;
  const code = await quiet(() => watch.scrapeOnce('remote hash', {
    waitForCommit: async () => {},
    runScrape: async (_r, h) => { order.push('scrape'); hint = h; return 0; },
    commitState: () => {},
  }, { expectedHash: 'abcdef12345' }));
  assert.equal(code, 0);
  assert.deepEqual(order, ['stop', 'scrape']);
  assert.deepEqual(hint, { expectedHash: 'abcdef12345' });
});

test('watcher : main passe le hash de version.canary.json au scrape', async () => {
  process.env.SCRAPE_WATCH_COMMIT = '0';
  const hints = [];
  let n = 0;
  const res = (body) => ({ ok: true, json: async () => JSON.parse(body), text: async () => body });
  await quiet(() => watch.main({
    fetchImpl: async () => res(JSON.stringify({ hash: n++ < 2 ? '0000000aa' : 'fffffff1bb' })),
    scrape: async (r, _deps, hint) => { hints.push([r, hint && hint.expectedHash]); return 0; },
    watchMs: 1200,
    tickMs: 250,
  }));
  const remote = hints.filter(([r]) => /remote/.test(r));
  assert.ok(remote.length, JSON.stringify(hints));
  for (const [, h] of remote) assert.ok(['0000000aa', 'fffffff1bb'].includes(h), JSON.stringify(hints));
  assert.equal(remote[remote.length - 1][1], 'fffffff1bb');
});

test('watcher : un échec de notification (code 2) garde le build en attente, cadence de sonde respectée', async () => {
  process.env.SCRAPE_WATCH_COMMIT = '0';
  let probes = 0;
  let scrapes = 0;
  const res = (body) => ({ ok: true, json: async () => JSON.parse(body), text: async () => body });
  await quiet(() => watch.main({
    fetchImpl: async () => { probes++; return res(JSON.stringify({ hash: 'ffffffff1234abcd' })); },
    scrape: async (r) => { scrapes++; return r === 'startup' ? 0 : 2; },
    watchMs: 1000,
    tickMs: 100,
  }));
  // ~10 ticks de 100 ms (+ sondes HTML tous les 5 ticks).
  assert.ok(probes <= 30, 'sondes: ' + probes);
  assert.ok(scrapes >= 2, 'le build reste en attente et est rejoué');
});
