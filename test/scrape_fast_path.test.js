'use strict';
// Chemin rapide détection → Discord : chaque raccourci doit donner EXACTEMENT
// le même résultat que le chemin classique, et y revenir en cas de problème.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const fs = require('fs-extra');

const dl = require('../src/lib/download');
const ex = require('../src/lib/extract');
const { raceForHash, fetchBuildExpecting, awaitExpectedVersionHash } = require('../src/lib/expected_build');
const { extractAssetUrls } = require('../src/lib/canary');
const { preconnectWebhook } = require('../src/lib/webhook');
const { warmCaches } = require('../src/lib/cache_warm');
const watch = require('../src/scrape_watch');
const index = require('../src/index');

const tmp = (p = 'fast-') => fs.mkdtemp(path.join(os.tmpdir(), p));
const wait = (ms, v) => new Promise((r) => setTimeout(r, ms, v));
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const hex = (i) => sha('chunk' + i).slice(0, 16);
const H = 'a'.repeat(40);

// ── Analyse du code ────────────────────────────────────────────────────────

/** Référence : l'ancienne version, caractère par caractère. */
function slowMask(content) {
  const mask = new Uint8Array(content.length);
  const kw = new Set(['return', 'throw', 'case', 'delete', 'void', 'typeof', 'instanceof', 'in', 'of', 'yield', 'await', 'else', 'do', 'new', 'extends']);
  let quote = null, escaped = false, line = false, block = false, regex = false, cls = false, rEsc = false, can = true;
  for (let i = 0; i < content.length; i++) {
    const ch = content[i], next = content[i + 1];
    if (regex) {
      if (rEsc) { rEsc = false; continue; }
      if (ch === '\\') { rEsc = true; continue; }
      if (ch === '[') { cls = true; continue; }
      if (ch === ']') { cls = false; continue; }
      if (ch === '/' && !cls) { regex = false; can = false; }
      continue;
    }
    if (line) { if (ch === '\n' || ch === '\r') line = false; else continue; }
    if (block) { if (ch === '*' && next === '/') { block = false; i++; } continue; }
    if (quote) {
      if (escaped) { escaped = false; continue; }
      if (ch === '\\') { escaped = true; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    mask[i] = 1;
    if (ch === '/' && next === '/') { line = true; mask[i] = 0; i++; continue; }
    if (ch === '/' && next === '*') { block = true; mask[i] = 0; i++; continue; }
    if (ch === '/' && can) { regex = true; cls = false; rEsc = false; mask[i] = 0; continue; }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; can = false; continue; }
    if (/[A-Za-z_$]/.test(ch)) {
      let end = i + 1;
      while (end < content.length && /[A-Za-z0-9_$]/.test(content[end])) end++;
      can = kw.has(content.slice(i, end));
      i = end - 1;
      continue;
    }
    if (/\d/.test(ch)) { while (i + 1 < content.length && /[\w.]/.test(content[i + 1])) i++; can = false; continue; }
    if (ch === ')' || ch === ']' || ch === '}' || ch === '.') can = false;
    else if (!/\s/.test(ch)) can = true;
  }
  return mask;
}

test('masque de code : identique à la version de référence (20 000 extraits aléatoires)', () => {
  const parts = ['/', '//', '/*', '*/', '\\', '"', "'", '`', '[', ']', '(', ')', '{', '}', '.', '\n', '\r', ' ', 'return', 'in', 'x', 'of', 'a1', '9', '1.5e3', '=', ',', ';', 'é', '\u00a0', '\u2028', '$', '_', 'typeof', '+', '😀', 'extends', 'instanceofx'];
  let seed = 42;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
  for (let k = 0; k < 20000; k++) {
    let s = '';
    for (let j = rnd(24); j >= 0; j--) s += parts[rnd(parts.length)];
    assert.deepEqual(ex.createCodePositionMask(s), slowMask(s), JSON.stringify(s));
  }
});

const CORE = [
  'var a={USER_GUILDS:"/users/@me/guilds",CHANNEL:e=>`/channels/${e}`};',
  'let x=(0,r.createExperiment)({kind:"user",id:"2026-12_demo_test",label:"Demo Test",defaultConfig:{enabled:!1},treatments:[{id:1,label:"On",config:{enabled:!0}}]});',
  '// commentaire "piège\nvar DismissibleContent;(function(e){e[e.DEMO_COACHMARK=12]="DEMO_COACHMARK"})(DismissibleContent||{});',
].join('\n');

test('worker CORE : même résultat que le calcul en ligne, null si bundle minuscule non préchauffé', async () => {
  assert.equal(await ex.extractCoreInWorker([Buffer.from(CORE)]), null);
  const alive = setInterval(() => {}, 1000); // au repos, le worker ne retient pas le processus
  const w = ex.warmCoreWorker();
  assert.equal(await w.ready, true);
  try {
    const routes = {}, experiments = new Map(), dismissible = {};
    ex.extractRoutes(CORE, routes);
    ex.extractExperiments(CORE, experiments);
    ex.extractDismissibleContent(CORE, dismissible);
    assert.ok(Object.keys(routes).length && experiments.size);
    const bytes = Buffer.from(CORE);
    const got = await ex.extractCoreInWorker([bytes.subarray(0, 50), bytes.subarray(50)]);
    assert.deepEqual(got.routes, routes);
    assert.deepEqual([...got.experiments], [...experiments]);
    assert.deepEqual(got.dismissible, dismissible);
  } finally {
    const pending = ex.extractCoreInWorker([Buffer.from(CORE)]);
    await w.worker.terminate(); // worker perdu en plein calcul → null, l'appelant calcule lui-même
    const last = await pending;
    clearInterval(alive);
    assert.ok(last === null || last.routes);
  }
});

test('/app : lecture rapide et DOM complet trouvent les mêmes fichiers', () => {
  const quick = '<script src="/assets/web.aaaaaaaaaaaaaaaa.js" defer></script><link rel="stylesheet" href="/assets/b.bbbbbbbbbbbbbbbb.css">'
    + '<link rel="prefetch" href="https://canary.discord.com/assets/cccccccccccccccc.js?v=1">';
  const got = extractAssetUrls(quick);
  assert.deepEqual(got.js.map((u) => path.basename(new URL(u).pathname)), ['web.aaaaaaaaaaaaaaaa.js', 'cccccccccccccccc.js']);
  assert.equal(got.css.length, 1);
  // attribut sans guillemets : invisible pour le chemin rapide → repli DOM
  const odd = extractAssetUrls(quick + '<script src=/assets/dddddddddddddddd.js></script>');
  assert.equal(odd.js.length, 3);
});

// ── Hash attendu ───────────────────────────────────────────────────────────

test('hash attendu : la première bonne réponse suffit, sans attendre les plus lentes', async () => {
  const t = Date.now();
  let n = 0;
  const fetchBuild = () => (++n === 2 ? wait(5, { buildNumber: '11', versionHash: H }) : wait(1500, { buildNumber: '10', versionHash: 'b'.repeat(40) }));
  assert.equal((await fetchBuildExpecting(H, { fetchBuild })).buildNumber, '11');
  n = 0;
  assert.equal((await awaitExpectedVersionHash({ buildNumber: '10', versionHash: 'b'.repeat(40) }, H, { fetchBuild, delayMs: 1 })).buildNumber, '11');
  assert.ok(Date.now() - t < 1000);
});

test('hash attendu : pas encore servi → build le plus récent ; tout échoue → lecture classique', async () => {
  let n = 0;
  const old = await fetchBuildExpecting(H, { fetchBuild: async () => ({ buildNumber: String(9 + (n++ % 2)), versionHash: 'c'.repeat(40) }) });
  assert.equal(old.buildNumber, '10');
  let classic = 0;
  const fetchBuildClassic = async () => { classic++; return { buildNumber: '7' }; };
  assert.equal((await fetchBuildExpecting(H, { fetchBuild: async () => { throw new Error('x'); }, fetchBuildClassic })).buildNumber, '7');
  assert.equal((await fetchBuildExpecting('', { fetchBuild: async () => assert.fail('pas de hash'), fetchBuildClassic })).buildNumber, '7');
  assert.equal(classic, 2);
  const r = await raceForHash([Promise.reject(Object.assign(new Error('429'), { retryAfterTooLong: true }))], H);
  assert.deepEqual(r, { match: null, builds: [], retryAfterTooLong: true });
});

// ── Pool et téléchargements ────────────────────────────────────────────────

async function poolFixture(count, { sidecar = () => true } = {}) {
  const assets = path.join(await tmp('adopt-'), 'assets');
  const pool = dl.poolDirFor(assets);
  await Promise.all([fs.ensureDir(assets), fs.ensureDir(pool)]);
  const names = Array.from({ length: count }, (_, i) => hex(i) + '.js');
  await Promise.all(names.map(async (f, i) => {
    await fs.writeFile(path.join(pool, f), 'x' + i);
    if (sidecar(i)) await fs.writeFile(path.join(pool, f + '.sha256'), sha('x' + i) + '\n');
  }));
  await fs.writeFile(path.join(assets, 'web.aaaaaaaaaaaaaaaa.js'), 'web');
  return { assets, pool, names };
}

test('pool repris en bloc : seuls les chunks voulus ET vérifiés, web.* conservé', async () => {
  const { assets, pool, names } = await poolFixture(260, { sidecar: (i) => i !== 3 });
  const wanted = new Set([...names.slice(0, 250), hex(999) + '.js']); // 10 périmés, 1 nouveau
  const present = await dl.adoptPool(assets, wanted);
  assert.equal(present.size, 249); // sans empreinte = non prouvé complet → à retélécharger
  assert.equal(present.has(names[3]), false);
  const files = (await fs.readdir(assets)).filter((f) => !f.endsWith('.sha256')).sort();
  assert.deepEqual(files, [...present, 'web.aaaaaaaaaaaaaaaa.js'].sort());
  assert.equal(await fs.pathExists(pool), false);
});

test('pool : trop peu de chunks en commun ou renommage impossible → reprise classique, rien de perdu', async (t) => {
  const { assets, pool, names } = await poolFixture(220);
  assert.equal(await dl.adoptPool(assets, names.slice(0, 50)), null);
  assert.equal(await dl.adoptPool(assets, Array.from({ length: 300 }, (_, i) => hex(5000 + i) + '.js')), null);
  const real = fs.promises.rename;
  t.mock.method(fs.promises, 'rename', (a, b) => (path.resolve(b) === path.resolve(assets) ? Promise.reject(new Error('EXDEV')) : real.call(fs.promises, a, b)));
  assert.equal(await dl.adoptPool(assets, names), null);
  assert.deepEqual(await fs.readdir(assets), ['web.aaaaaaaaaaaaaaaa.js']);
  assert.equal((await fs.readdir(pool)).length, 440);
});

test('téléchargement : essais courts d’abord, reprise immédiate sur connexion neuve, web.js non compressé', async () => {
  assert.deepEqual([0, 1, 2, 3].map((a) => dl.attemptTimeoutMs(a, 4, 90000)), [10000, 20000, 40000, 90000]);
  const dir = await tmp('retry-');
  const body = 'console.log("' + 'y'.repeat(100) + '")';
  const seen = [];
  const fetch = async (url, o) => {
    seen.push(o);
    if (seen.length === 1) throw new Error('ECONNRESET');
    return { ok: true, status: 200, headers: { get: () => null }, body: null, buffer: async () => Buffer.from(body) };
  };
  const t = Date.now();
  const bodies = [];
  await dl.downloadList(['https://canary.discord.com/assets/web.aaaaaaaaaaaaaaaa.js'], dir, true, { fetch, onBody: (n, b) => bodies.push([n, b.length]) });
  assert.ok(Date.now() - t < 350);
  assert.ok(seen[0].agent && !seen[1].agent);
  assert.equal(seen[0].headers['Accept-Encoding'], 'identity');
  assert.equal(seen[1].headers['Accept-Encoding'], undefined);
  assert.deepEqual(bodies, [['web.aaaaaaaaaaaaaaaa.js', body.length]]);
});

// ── Caches ─────────────────────────────────────────────────────────────────

const key = (i, s) => 'K' + String(i).padStart(4, '0') + s;
const locale = (i) => `e.exports=JSON.parse('{"${key(i, 'x')}":["Hello ${i}"],"${key(i, 'y')}":["World ${i}"]}')`;

test('locales : cache = même résultat, invalidé si le fichier change, préchargement utilisé puis relu', async () => {
  const assets = path.join(await tmp('loc-'), 'assets');
  await fs.ensureDir(assets);
  const names = [0, 1, 2].map((i) => hex(i) + '.js');
  await Promise.all(names.map((f, i) => fs.writeFile(path.join(assets, f), locale(i))));
  const first = await ex.parseLocalesCached(assets, names, { deferSave: true });
  await ex.flushExtractCaches();
  assert.equal(first.hits, 0);
  await ex.preloadExtractCaches(assets);
  const second = await ex.parseLocalesCached(assets, names, {});
  assert.equal(second.hits, 3);
  assert.deepEqual(second.perFile.map((r) => r.strings), first.perFile.map((r) => r.strings));
  assert.ok(Object.keys(first.perFile[0].strings).length);
  await fs.writeFile(path.join(assets, names[1]), locale(1234));
  const third = await ex.parseLocalesCached(assets, names, {});
  assert.equal(third.hits, 2);
  assert.notDeepEqual(third.perFile[1].strings, first.perFile[1].strings);
  await fs.writeFile(path.join(assets, names[1]), 'illisible');
  assert.equal(await ex.parseLocalesCached(assets, names, {}), null);
});

test('runner neuf : les caches préparés sur le dossier pré-chauffé servent au premier build', async () => {
  const assets = path.join(await tmp('warm-'), 'assets');
  const pre = dl.prewarmDirFor(assets);
  await fs.ensureDir(pre);
  const names = Array.from({ length: 300 }, (_, i) => hex(i) + '.js');
  await Promise.all(names.map((f, i) => fs.writeFile(path.join(pre, f), locale(i))));
  const web = `x={"en-US":()=>n.e("1").then(n.bind(n,1))};` + 'z'.repeat(80);
  const r = await warmCaches(assets, {
    fetchBuild: async () => ({ assets: ['https://canary.discord.com/assets/web.aaaaaaaaaaaaaaaa.js'] }),
    downloadList: async (_urls, _dir, _force, { onBody }) => onBody('web.aaaaaaaaaaaaaaaa.js', Buffer.from(web)),
  });
  assert.equal(r.scanned, 300);
  await fs.move(pre, assets);
  const scan = await ex.scanChunksCached(assets, names, { cacheFile: ex.scanCacheFileFor(assets) });
  assert.equal(scan.cache.misses, 0);
});

// ── Watcher ────────────────────────────────────────────────────────────────

test('sonde lente : la sonde de secours répond à sa place', async () => {
  let n = 0;
  const t = Date.now();
  assert.equal(await watch.hedged(() => (++n === 1 ? wait(1500, 'lente') : wait(5, 'rapide')), 30), 'rapide');
  assert.ok(Date.now() - t < 1000);
  n = 0;
  assert.equal(await watch.hedged(async () => { n++; return 'ok'; }, 30), 'ok');
  await wait(60);
  assert.equal(n, 1); // réponse normale : aucune requête en plus
  n = 0; // première en échec après le départ de la seconde : on attend la seconde
  assert.equal(await watch.hedged(() => (++n === 1 ? wait(40, null) : wait(60, 'b')), 20), 'b');
  assert.equal(await watch.hedged(async () => { throw new Error('x'); }, 30), null);
  assert.equal(await watch.within(wait(1000, 1), 10), undefined);
  assert.equal(await watch.within(Promise.resolve(2), 10), 2);
});

test('sonde en erreur : corps vidé pour libérer la connexion', async () => {
  let drained = 0;
  const fetchImpl = async () => ({ ok: false, status: 503, body: { resume: () => { drained++; } } });
  assert.equal(await watch.probeVersionHash(fetchImpl), null);
  assert.equal(await watch.probeHtml(fetchImpl), null);
  assert.equal(drained, 2);
});

test('page /app figée : la détection par le hash continue', async () => {
  const seen = [];
  const r = await watch.main({
    watchMs: 150, tickMs: 5, hedgeMs: 20, commit: async () => 0,
    scrape: async (reason, _d, hint) => { seen.push(hint && hint.expectedHash); return 0; },
    fetchImpl: (url) => (url.includes('version.canary') ? Promise.resolve({ ok: true, json: async () => ({ hash: H }) }) : wait(400, { ok: false })),
  });
  assert.equal(r.ok, true);
  assert.ok(seen.includes(H));
});

/** Faux index.js : `code` exécuté dans un vrai processus avec canal IPC. */
const fake = (code) => (_cmd, _args, opts) => spawn(process.execPath, ['-e', code], opts);

test('processus prêt d’avance : reçoit le hash, rend le code de sortie, sert une seule fois', async () => {
  watch.startStandby(fake(`process.on('message',(m)=>{process.send({type:'started'},()=>process.exit(m.expectedHash==='${H}'?2:9))})`));
  assert.equal(await watch.runInStandby({ expectedHash: H, ackMs: 5000 }), 2);
  assert.equal(await watch.runInStandby({}), null); // plus de processus → démarrage classique
});

test('processus prêt d’avance mort, muet ou trop long : repli sans double scrape', async () => {
  const dead = watch.startStandby(fake('process.exit(0)'));
  await dead.exited;
  assert.equal(await watch.runInStandby({}), null);
  const mute = watch.startStandby(fake('setInterval(()=>{},1000)'));
  assert.equal(await watch.runInStandby({ ackMs: 100 }), null);
  assert.equal(mute.alive, false); // tué AVANT le repli
  const stuck = watch.startStandby(fake(`process.on('message',()=>process.send({type:'started'}));setInterval(()=>{},1000)`));
  assert.equal(await watch.runInStandby({ ackMs: 5000, timeoutMs: 100 }), 124); // démarré → jamais null
  await stuck.exited;
  const idle = watch.startStandby(fake('setInterval(()=>{},1000)'));
  watch.stopStandby();
  await idle.exited;
  assert.equal(idle.alive, false);
});

test('processus prêt d’avance : s’arrête seul si le watcher disparaît', async () => {
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'index.js')], {
    env: { ...process.env, SCRAPE_STANDBY: '1', DISCORD_WEBHOOK_URL: '' }, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  const closed = new Promise((r) => child.once('exit', r));
  await new Promise((r) => child.once('message', (m) => { assert.equal(m.type, 'ready'); r(); }));
  child.disconnect();
  assert.equal(await closed, 0);
});

// ── Référence et envoi ─────────────────────────────────────────────────────

test('référence préchargée : l’empreinte change dès qu’un fichier est réécrit', async () => {
  const f = path.join(await tmp(), 'a.json');
  const none = index.baselineStamp([f]);
  await fs.writeFile(f, '1');
  const one = index.baselineStamp([f]);
  await fs.writeFile(f + '.new', '2');
  await fs.rename(f + '.new', f);
  assert.equal(new Set([none, one, index.baselineStamp([f])]).size, 3);
});

test('connexion webhook ouverte d’avance : jamais bloquante, jamais sur une URL invalide', async () => {
  const urls = [];
  const url = 'https://discord.com/api/webhooks/123456789012345678/' + 'a'.repeat(68);
  assert.equal(await preconnectWebhook(url, async (u) => { urls.push(u); return { text: async () => '' }; }), true);
  assert.deepEqual(urls, ['https://discord.com/api/v10/gateway']);
  assert.equal(await preconnectWebhook(url, async () => { throw new Error('réseau'); }), false);
  assert.equal(preconnectWebhook('', async () => assert.fail()), null);
});
