#!/usr/bin/env node
'use strict';
/**
 * Préparation des caches d'extraction pendant que le watcher attend.
 *
 * Sur un runner neuf, le pré-chauffage (pool_prewarm.js) apporte les ~7 200
 * chunks, mais le PREMIER build devait encore les analyser tous (~1,7 s) et
 * parser toutes les locales, juste avant sa notification. On le fait ici,
 * d'avance, dans un processus séparé que le watcher arrête dès qu'un scrape
 * démarre. Les caches sont écrits par renommage atomique : une interruption ne
 * laisse jamais de fichier à moitié écrit.
 *
 * Usage : node src/lib/cache_warm.js <assetsDir>
 */
const path = require('path');
const os = require('os');
const fs = require('fs-extra');
const { prewarmDirFor, downloadList } = require('./download');
const extract = require('./extract');

async function listJs(dir) {
  try {
    return (await fs.readdir(dir)).filter((f) => f.endsWith('.js') && !/^web\./i.test(f));
  } catch {
    return [];
  }
}

/** Noms des locales en-US du build en ligne (lus dans son bundle web). */
async function currentLocaleNames(deps = {}) {
  const fetchBuild = deps.fetchBuild || (() => require('./canary').fetchBuild({ quiet: true, attempts: 2 }));
  const build = await fetchBuild();
  const web = build.assets.filter((u) => /\/web\./i.test(u));
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'cache-warm-'));
  try {
    let content = '';
    await (deps.downloadList || downloadList)(web, tmp, true, { onBody: (_name, buf) => { content += buf.toString('utf8'); } });
    return extract.resolveEnUsLocaleUrls(content).map((u) => path.basename(u));
  } finally {
    await fs.remove(tmp).catch(() => {});
  }
}

/**
 * @returns {Promise<{scanned:number, locales:number, ms:number}>}
 */
async function warmCaches(assetsDir, deps = {}) {
  const t0 = Date.now();
  // Runner neuf : tout est dans le dossier pré-chauffé ; sinon dans assets/.
  const candidates = await Promise.all([prewarmDirFor(assetsDir), assetsDir].map(async (dir) => ({ dir, files: await listJs(dir) })));
  const { dir, files } = candidates.sort((a, b) => b.files.length - a.files.length)[0];
  const out = { scanned: 0, locales: 0, ms: 0 };
  if (files.length) {
    const scan = await extract.scanChunksCached(dir, files, { cacheFile: extract.scanCacheFileFor(assetsDir) });
    out.scanned = scan && scan.cache ? scan.cache.misses : 0;
    const have = new Set(files);
    const names = (await currentLocaleNames(deps)).filter((f) => have.has(f));
    if (names.length) {
      const parsed = await extract.parseLocalesCached(dir, names, { cacheFile: extract.localeCacheFileFor(assetsDir) });
      out.locales = parsed ? parsed.perFile.length : 0;
    }
  }
  out.ms = Date.now() - t0;
  return out;
}

module.exports = { warmCaches, currentLocaleNames };

if (require.main === module) {
  try { os.setPriority(10); } catch { /* priorité basse : confort seulement */ }
  warmCaches(path.resolve(process.argv[2] || path.join(__dirname, '..', '..', 'assets')))
    .then((r) => console.log('[watch] caches prêts', JSON.stringify(r)))
    .catch((e) => console.warn('[watch] préparation des caches incomplète:', e.message));
}
