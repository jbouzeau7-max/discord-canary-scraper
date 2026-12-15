'use strict';
/**
 * Cache de scan par chunk immuable : la sortie DOIT être identique au scan
 * parallèle historique (sinon : fausses notifications « modifiée » au
 * déploiement, ou changements réels masqués).
 *
 * Corpus aléatoire (graine fixe) avec conflits volontaires entre fichiers :
 * même expérience avec variations / labels / kind différents, même route avec
 * valeurs différentes, plusieurs enums Dismissible, fichiers vides, trop gros,
 * non immuables. On compare scanChunksParallel à scanChunksCached à froid, à
 * chaud, après ajout / retrait de chunks (les tranches se décalent) et avec un
 * cache corrompu.
 */
process.env.CHUNK_SCAN_WORKERS = '4';
process.env.MAX_CHUNK_SCAN_BYTES = '60000';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs-extra');
const os = require('os');
const path = require('path');

const {
  scanChunksParallel,
  scanChunksCached,
  scanCacheFileFor,
  scanFileIsolated,
  extractExperiments,
  mergeExpRecord,
} = require('../src/lib/extract');

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function hex16(r) {
  let out = '';
  for (let i = 0; i < 16; i++) out += '0123456789abcdef'[Math.floor(r() * 16)];
  return out;
}

function expSnippet(r, k) {
  const id = `2026-0${1 + (k % 9)}_shared_exp_${k}`;
  const kind = r() < 0.3 ? 'guild' : 'user';
  const nVar = 1 + Math.floor(r() * 4);
  const vars = Array.from({ length: nVar }, (_, i) => `${i}:{id:${i},label:"V${i}${Math.floor(r() * 3)}"}`).join(',');
  const label = r() < 0.5 ? `label:"Label ${Math.floor(r() * 5)}",` : '';
  const legacy = r() < 0.2;
  const body = legacy
    ? `treatments:[${Array.from({ length: nVar }, (_, i) => `{id:${i},label:"T${i}"}`).join(',')}]`
    : `variations:{${vars}}`;
  const dc = r() < 0.4 ? `,defaultConfig:{enabled:${r() < 0.5}}` : '';
  return `const e${k}={name:"${id}",kind:"${kind}",${label}${body}${dc}};getExperiment(e${k});`;
}

function routeSnippet(r, k) {
  const variants = ['/a/:param', '/a/:param/b', '/alpha', '/a/:param/:param'];
  return `var R${k}={ROUTE_${k}:"${variants[Math.floor(r() * variants.length)]}${k}"};`;
}

function dismissibleSnippet(r) {
  const n = 2 + Math.floor(r() * 5);
  const members = [['DISMISSIBLE_CONTENT_UNSPECIFIED', 0]];
  for (let i = 1; i <= n; i++) members.push([`DC_ITEM_${Math.floor(r() * 30)}_${i}`, 100 + i]);
  const parts = members.map(([key, num], idx) => (idx === 0 ? `(i={})[i.${key}=${num}]="${key}"` : `i[i.${key}=${num}]="${key}"`));
  return 'var x=1,a=(' + parts.join(',') + ',i);';
}

function writeCorpus(dir, seed, count) {
  const r = rng(seed);
  fs.ensureDirSync(dir);
  const names = [];
  for (let n = 0; n < count; n++) {
    let name = hex16(r) + '.js';
    if (n % 37 === 0) name = 'nothash' + n + '.js'; // non immuable : jamais mis en cache
    let content = '';
    const roll = r();
    if (roll < 0.03) content = '';
    else if (roll < 0.05) content = '/*' + 'x'.repeat(70000) + '*/' + expSnippet(r, 1);
    else {
      const parts = ['(()=>{'];
      const nExp = Math.floor(r() * 3);
      for (let i = 0; i < nExp; i++) parts.push(expSnippet(r, Math.floor(r() * 25)));
      if (r() < 0.5) parts.push(routeSnippet(r, Math.floor(r() * 20)));
      if (r() < 0.05) parts.push(dismissibleSnippet(r));
      parts.push('})();');
      content = parts.join('\n');
    }
    fs.writeFileSync(path.join(dir, name), content);
    names.push(name);
  }
  return names.sort();
}

function normalize(res) {
  assert.ok(res, 'scan result attendu');
  const exps = [...res.experiments.values()].sort((a, b) => a.id.localeCompare(b.id));
  return { routes: res.routes, dismissible: res.dismissible, experiments: exps, coverage: res.coverage };
}

const quiet = async (fn) => {
  const warn = console.warn;
  console.warn = () => {};
  try { return await fn(); } finally { console.warn = warn; }
};

test('cache de scan : sortie identique au scan parallèle (froid, chaud, tranches décalées, cache corrompu)', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-cache-'));
  const dir = path.join(root, 'assets');
  let files = writeCorpus(dir, 12345, 320);
  const cacheFile = scanCacheFileFor(dir);

  const reference = normalize(await scanChunksParallel(dir, files));
  assert.ok(reference.experiments.length > 10, 'corpus significatif');
  assert.ok(Object.keys(reference.routes).length > 5);
  assert.ok(reference.coverage.skippedOversize > 0 && reference.coverage.skippedEmpty > 0);

  const cold = await scanChunksCached(dir, files);
  assert.equal(cold.cache.hits, 0);
  assert.deepStrictEqual(normalize(cold), reference, 'cache froid');
  assert.ok(fs.existsSync(cacheFile));

  const warm = await scanChunksCached(dir, files);
  const nonImmutable = files.filter((f) => f.startsWith('nothash')).length;
  assert.equal(warm.cache.misses, nonImmutable, 'seuls les noms non immuables sont relus');
  assert.deepStrictEqual(normalize(warm), reference, 'cache chaud');

  // Build suivant : chunks ajoutés et retirés → toutes les tranches i % 4 se décalent.
  const extra = writeCorpus(dir, 999, 40);
  for (const f of files.slice(0, 25)) fs.removeSync(path.join(dir, f));
  files = [...files.slice(25), ...extra].sort();
  const reference2 = normalize(await scanChunksParallel(dir, files));
  const next = await scanChunksCached(dir, files);
  assert.ok(next.cache.hits > 200 && next.cache.misses >= 40);
  assert.deepStrictEqual(normalize(next), reference2, 'après ajout / retrait');
  const pruned = fs.readJsonSync(cacheFile);
  assert.ok(Object.keys(pruned.entries).every((f) => files.includes(f)), 'cache élagué aux fichiers courants');

  // Cache corrompu / version étrangère → ignoré, résultat toujours exact.
  fs.writeFileSync(cacheFile, '{not json');
  assert.deepStrictEqual(normalize(await quiet(() => scanChunksCached(dir, files))), reference2);
  fs.writeJsonSync(cacheFile, { v: 1, fp: 'other-extractor', entries: { [files[3]]: { s: 'scanned', size: 1, routes: { EVIL: '/x' } } } });
  assert.deepStrictEqual(normalize(await scanChunksCached(dir, files)), reference2);
});

test('cache de scan : un fichier modifié (taille différente) est relu, jamais servi depuis le cache', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-cache-mod-'));
  const dir = path.join(root, 'assets');
  const files = writeCorpus(dir, 777, 260);
  await scanChunksCached(dir, files);
  const target = files.find((f) => !f.startsWith('nothash') && fs.statSync(path.join(dir, f)).size > 0);
  fs.appendFileSync(path.join(dir, target), '\nvar Z={ROUTE_NEWLY_ADDED:"/brand/new"};');
  const res = await scanChunksCached(dir, files);
  assert.equal(res.routes.ROUTE_NEWLY_ADDED, '/brand/new');
  assert.deepStrictEqual(normalize(res), normalize(await scanChunksParallel(dir, files)));
});

test('cache de scan : petit nombre de fichiers nouveaux → scan en ligne (pas de worker), même résultat', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-cache-inline-'));
  const dir = path.join(root, 'assets');
  let files = writeCorpus(dir, 4242, 240);
  await scanChunksCached(dir, files);
  files = [...files, ...writeCorpus(dir, 5151, 5)].sort();
  const res = await scanChunksCached(dir, files);
  assert.ok(res.cache.misses <= 48);
  assert.deepStrictEqual(normalize(res), normalize(await scanChunksParallel(dir, files)));
});

test('mergeExpRecord : fusionner des fiches par fichier = scan séquentiel, dans tout ordre', () => {
  const r = rng(2026);
  const snippets = Array.from({ length: 60 }, () => expSnippet(r, Math.floor(r() * 6)));
  const sequential = new Map();
  for (const s of snippets) extractExperiments(s, sequential);
  for (let trial = 0; trial < 20; trial++) {
    const order = snippets.map((s, i) => [r(), i]).sort((a, b) => a[0] - b[0]).map(([, i]) => snippets[i]);
    const merged = new Map();
    for (const s of order) {
      const own = new Map();
      extractExperiments(s, own);
      for (const rec of own.values()) mergeExpRecord(merged, rec);
    }
    const norm = (m) => [...m.values()].sort((a, b) => a.id.localeCompare(b.id));
    assert.deepStrictEqual(norm(merged), norm(sequential), 'ordre ' + trial);
  }
});

test('mergeExpRecord : la fiche entrante (venant du cache) n\'est jamais mutée', () => {
  const rec = { id: '2026-01_x', type: 'user', kind: 'user', label: 'B', system: 'apex', defaultConfig: { a: 2 }, variations: { 0: {} }, variationCount: 1, source: 'discord' };
  const frozen = JSON.parse(JSON.stringify(rec));
  const map = new Map();
  mergeExpRecord(map, rec);
  mergeExpRecord(map, { ...rec, kind: 'guild', type: 'guild', label: 'A', variations: { 0: {}, 1: {} }, defaultConfig: { a: 1 } });
  map.get(rec.id).variations[9] = { mutated: true };
  assert.deepStrictEqual(rec, frozen);
  assert.equal(map.get(rec.id).kind, 'guild');
  assert.equal(map.get(rec.id).label, 'A');
});

test('scanFileIsolated : statuts vide / trop gros / illisible', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-iso-'));
  fs.writeFileSync(path.join(dir, 'a.js'), '');
  fs.writeFileSync(path.join(dir, 'b.js'), 'x'.repeat(70000));
  assert.equal(scanFileIsolated(dir, 'a.js').s, 'empty');
  assert.equal(scanFileIsolated(dir, 'b.js').s, 'oversize');
  assert.equal(scanFileIsolated(dir, 'missing.js').s, 'readError');
});
