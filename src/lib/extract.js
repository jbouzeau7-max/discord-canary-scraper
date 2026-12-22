/**
 * Extract from Discord Canary assets.
 *
 * Pipeline:
 *  1) Clear assetsDir (no stale web.* from previous build)
 *  2) Download web.* (robust: atomic, retry, 429)
 *  3) Parallel core extract → onCore (URGENT experiments)
 *  4) Parse webpack chunk map → download ALL chunks
 *  5) en-US locales → strings
 *  6) Scan every JS for routes + experiments enrichment
 */
const fs = require('fs-extra');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { Worker } = require('worker_threads');
const {
  downloadList,
  assertWebBundle,
  clearAssetsDir,
  getDownloadStats,
  resetDownloadStats,
  isImmutableName,
  adoptPool,
  DOWNLOAD_CONCURRENCY,
} = require('./download');
const { inferType } = require('./infer_type');
const { envNumber } = require('./utils');
const { extractDismissibleContent } = require('./dismissible_content');

// Priority path still starts with web.*; full chunks after unless disabled
const FULL_CHUNKS = process.env.SCRAPE_FULL_CHUNKS !== '0';
const DOWNLOAD_CSS = process.env.SCRAPE_CSS === '1';
// 16 Mo : un chunk de 6,15 Mo était ignoré avec l'ancienne limite (6 Mo)
const MAX_CHUNK_SCAN_BYTES = envNumber('MAX_CHUNK_SCAN_BYTES', 16_000_000, { min: 1024 });
// Scan des chunks en parallèle (0 = auto). Le scan séquentiel de ~150 Mo coûtait
// ~6,6 s juste avant la notification ; réparti sur 4 workers il tombe à ~2 s.
const CHUNK_SCAN_WORKERS = envNumber('CHUNK_SCAN_WORKERS', 0, { min: 0, int: true });
const CHUNK_SCAN_MIN_FILES = envNumber('CHUNK_SCAN_MIN_FILES', 200, { min: 1, int: true });
// Condition nécessaire (et suffisamment large) pour qu'une route soit trouvée :
// une quote, un slash, puis au moins deux caractères de chemin.
const ROUTE_HINT_RE = /["'`]\/[a-zA-Z0-9_\-./{}@:$]{2,}/;
const ASSET_BASE = 'https://canary.discord.com/assets/';

function matchEnd(m) {
  return m.index + m[0].length;
}

/** Nombre de workers pour le scan des chunks (1 = séquentiel). */
function chunkScanWorkerCount(fileCount) {
  if (CHUNK_SCAN_WORKERS > 0) return Math.max(1, Math.min(CHUNK_SCAN_WORKERS, fileCount));
  if (fileCount < CHUNK_SCAN_MIN_FILES) return 1;
  const cpus = typeof os.availableParallelism === 'function'
    ? os.availableParallelism()
    : (os.cpus() || []).length;
  // 2 cœurs : le surcoût des workers dépasse le gain (mesuré 4,9 s vs 4,1 s) —
  // le runner GitHub en a 4, c'est là que le parallélisme paie.
  if ((cpus || 1) < 4) return 1;
  return Math.max(1, Math.min(4, cpus, fileCount));
}

/** Scanne une tranche de fichiers dans un worker ; renvoie la moisson + couverture. */
function scanSliceInWorker(dir, files, maxScanBytes) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(path.join(__dirname, 'chunk_scan_worker.js'), {
      workerData: { dir, files, maxScanBytes },
    });
    let settled = false;
    const done = (fn, value) => {
      if (settled) return;
      settled = true;
      fn(value);
    };
    worker.once('message', (msg) => done(resolve, msg));
    worker.once('error', (err) => done(reject, err));
    worker.once('exit', (code) => {
      if (code !== 0) done(reject, new Error('chunk scan worker exit ' + code));
    });
  });
}

/**
 * Scan parallèle des chunks téléchargés. Chaque worker traite une tranche
 * (fichiers entrelacés pour équilibrer les tailles) ; la fusion se fait ici,
 * dans l'ordre des tranches, puis les compteurs de couverture sont additionnés
 * pour garder exactement les mêmes gardes de dégradation qu'en séquentiel.
 * @returns {Promise<{routes:object, dismissible:object, experiments:Map, coverage:object}|null>}
 *   null si un worker échoue : l'appelant retombe sur le scan séquentiel.
 */
async function scanChunksParallel(dir, files) {
  const count = chunkScanWorkerCount(files.length);
  if (count <= 1) return null;
  const slices = Array.from({ length: count }, () => []);
  files.forEach((f, i) => slices[i % count].push(f));
  let parts;
  try {
    parts = await Promise.all(
      slices.map((slice) => scanSliceInWorker(dir, slice, MAX_CHUNK_SCAN_BYTES)),
    );
  } catch (e) {
    console.warn('chunk scan worker failed, fallback séquentiel:', e.message);
    return null;
  }
  const routes = {};
  const dismissible = {};
  const experiments = new Map();
  const coverage = {
    scanned: 0,
    skippedEmpty: 0,
    skippedOversize: 0,
    readErrors: 0,
    bytesScanned: 0,
    bytesSkippedOversize: 0,
  };
  for (const part of parts) {
    if (!part) continue;
    Object.assign(routes, part.routes || {});
    Object.assign(dismissible, part.dismissible || {});
    for (const e of part.experiments || []) {
      if (e && e.id != null && !experiments.has(String(e.id))) experiments.set(String(e.id), e);
    }
    const c = part.coverage || {};
    for (const k of Object.keys(coverage)) coverage[k] += Number(c[k]) || 0;
  }
  return { routes, dismissible, experiments, coverage, workers: count };
}

// ── Cache de scan par chunk immuable ─────────────────────────────────────────
// Les noms de chunks Discord contiennent un hash de contenu : entre deux builds,
// ~99 % des ~7 000 fichiers (≈154 Mo) sont identiques. Mesuré en production :
// le scan complet coûtait ~1,5 s à CHAQUE build, juste avant la notification.
// Le résultat de chaque fichier est mis en cache (clé : nom immuable + taille +
// empreinte du code d'extraction) ; seuls les fichiers nouveaux sont lus.
// La fusion reproduit EXACTEMENT celle du scan parallèle (mêmes tranches,
// mêmes règles) : la sortie est identique, avec ou sans cache.
const SCAN_CACHE = process.env.CHUNK_SCAN_CACHE !== '0';
const LOCALE_EARLY_PARSE = process.env.LOCALE_EARLY_PARSE !== '0';

/** Parse les locales dans un worker ; null en cas d'échec (repli séquentiel). */
function parseLocalesInWorker(dir, names) {
  return new Promise((resolve) => {
    let worker;
    try {
      worker = new Worker(path.join(__dirname, 'locale_parse_worker.js'), { workerData: { dir, names } });
    } catch {
      resolve(null);
      return;
    }
    let settled = false;
    const done = (v) => {
      if (!settled) {
        settled = true;
        resolve(v);
      }
    };
    worker.once('message', (msg) => done(msg && msg.ok ? msg : null));
    worker.once('error', () => done(null));
    worker.once('exit', () => done(null));
  });
}
const SCAN_CACHE_VERSION = 1;
// Au-delà, les locales nouvelles sont parsées dans un worker.
const LOCALE_INLINE_MAX = envNumber('LOCALE_INLINE_MAX', 12, { min: 0, int: true });
const SCAN_INLINE_MAX = envNumber('CHUNK_SCAN_INLINE_MAX', 48, { min: 0, int: true });

let extractorFingerprintMemo = null;
/** Empreinte du code d'extraction : toute modification invalide le cache. */
function extractorFingerprint() {
  if (extractorFingerprintMemo) return extractorFingerprintMemo;
  const h = crypto.createHash('sha256');
  h.update(String(SCAN_CACHE_VERSION) + ':' + MAX_CHUNK_SCAN_BYTES + ':');
  for (const f of ['extract.js', 'dismissible_content.js', 'infer_type.js', 'chunk_scan_worker.js']) {
    try {
      h.update(fs.readFileSync(path.join(__dirname, f)));
    } catch {
      h.update('missing:' + f);
    }
  }
  extractorFingerprintMemo = h.digest('hex').slice(0, 32);
  return extractorFingerprintMemo;
}

const scanCacheFileFor = (dir) => path.resolve(dir) + '.scancache.json';
const localeCacheFileFor = (dir) => path.resolve(dir) + '.localecache.json';

// Caches relus à l'avance par le processus en attente (preloadExtractCaches) :
// valables une seule fois, et seulement si le fichier n'a pas changé depuis.
const preloadedCaches = new Map();
const fileStamp = (file) => {
  try {
    const st = fs.statSync(file);
    return `${st.ino}:${st.size}:${st.mtimeMs}`;
  } catch {
    return '';
  }
};

async function loadScanCache(file) {
  const pre = preloadedCaches.get(file);
  if (pre) {
    preloadedCaches.delete(file);
    if (pre.stamp && pre.stamp === fileStamp(file)) return pre.map;
  }
  try {
    const raw = await fs.readJson(file);
    if (!raw || raw.v !== SCAN_CACHE_VERSION || raw.fp !== extractorFingerprint()) return new Map();
    if (!raw.entries || typeof raw.entries !== 'object') return new Map();
    return new Map(Object.entries(raw.entries));
  } catch {
    return new Map();
  }
}

/** Charge les caches en mémoire avant qu'un build sorte (processus en attente). */
async function preloadExtractCaches(assetsDir) {
  for (const file of [scanCacheFileFor(assetsDir), localeCacheFileFor(assetsDir)]) {
    preloadedCaches.delete(file);
    const stamp = fileStamp(file);
    if (stamp) preloadedCaches.set(file, { stamp, map: await loadScanCache(file) });
  }
}

// Écritures de cache lancées pendant le scrape : inutile de les attendre avant
// de notifier. index.js les attend (flushExtractCaches) avant de se terminer.
const pendingCacheWrites = new Set();
function saveCacheLater(file, entries) {
  const p = new Promise((resolve) => setImmediate(resolve))
    .then(() => saveScanCache(file, entries))
    .finally(() => pendingCacheWrites.delete(p));
  pendingCacheWrites.add(p);
}
async function flushExtractCaches() {
  await Promise.allSettled([...pendingCacheWrites]);
}

async function saveScanCache(file, entries) {
  const body = JSON.stringify({ v: SCAN_CACHE_VERSION, fp: extractorFingerprint(), entries });
  const tmp = file + '.tmp-' + process.pid + '-' + Math.random().toString(36).slice(2, 8);
  try {
    await fs.writeFile(tmp, body);
    await fs.rename(tmp, file);
  } catch (e) {
    await fs.remove(tmp).catch(() => {});
    console.warn('scan cache write failed:', e.message);
  }
}

/** Résultat ISOLÉ d'un fichier (cartes vierges) — base du cache de scan. */
function scanFileIsolated(dir, f, maxScanBytes = MAX_CHUNK_SCAN_BYTES) {
  const fp = path.join(dir, f);
  let size = 0;
  let content;
  try {
    size = fs.statSync(fp).size;
    if (size === 0) return { f, s: 'empty', size };
    if (size > maxScanBytes) return { f, s: 'oversize', size };
    content = fs.readFileSync(fp, 'utf8');
  } catch {
    return { f, s: 'readError', size };
  }
  const routes = {};
  const experiments = new Map();
  const dismissible = {};
  extractRoutes(content, routes);
  extractExperiments(content, experiments);
  extractDismissibleContent(content, dismissible);
  const out = { f, s: 'scanned', size };
  if (Object.keys(routes).length) out.routes = routes;
  if (experiments.size) out.experiments = [...experiments.values()];
  if (Object.keys(dismissible).length) out.dismissible = dismissible;
  return out;
}

function scanFilesInWorker(dir, files, maxScanBytes) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(path.join(__dirname, 'chunk_scan_worker.js'), {
      workerData: { dir, files, maxScanBytes, perFile: true },
    });
    let settled = false;
    const done = (fn, value) => {
      if (settled) return;
      settled = true;
      fn(value);
    };
    worker.once('message', (msg) => done(resolve, msg && Array.isArray(msg.perFile) ? msg.perFile : []));
    worker.once('error', (err) => done(reject, err));
    worker.once('exit', (code) => {
      if (code !== 0) done(reject, new Error('chunk scan worker exit ' + code));
    });
  });
}

/**
 * Fusion d'une tranche à partir des résultats par fichier : identique au scan
 * séquentiel de la tranche par le worker (setRoute / mergeExpRecord sont
 * commutatifs ; Dismissible : le premier fichier non vide de la tranche gagne,
 * comme extractDismissibleContent qui s'arrête dès que la carte est remplie).
 */
function mergeSliceResults(results) {
  const routes = {};
  const dismissible = {};
  const experiments = new Map();
  const coverage = {
    scanned: 0,
    skippedEmpty: 0,
    skippedOversize: 0,
    readErrors: 0,
    bytesScanned: 0,
    bytesSkippedOversize: 0,
  };
  for (const r of results) {
    if (!r) {
      coverage.readErrors++;
      continue;
    }
    if (r.s === 'empty') { coverage.skippedEmpty++; continue; }
    if (r.s === 'oversize') {
      coverage.skippedOversize++;
      coverage.bytesSkippedOversize += Number(r.size) || 0;
      continue;
    }
    if (r.s !== 'scanned') { coverage.readErrors++; continue; }
    for (const [k, v] of Object.entries(r.routes || {})) setRoute(routes, k, v);
    for (const e of r.experiments || []) mergeExpRecord(experiments, e);
    if (r.dismissible && !Object.keys(dismissible).length) Object.assign(dismissible, r.dismissible);
    coverage.scanned++;
    coverage.bytesScanned += Number(r.size) || 0;
  }
  return { routes, dismissible, experiments: [...experiments.values()], coverage };
}

/** Fusion inter-tranches : STRICTEMENT celle de scanChunksParallel. */
function mergeScanParts(parts) {
  const routes = {};
  const dismissible = {};
  const experiments = new Map();
  const coverage = {
    scanned: 0,
    skippedEmpty: 0,
    skippedOversize: 0,
    readErrors: 0,
    bytesScanned: 0,
    bytesSkippedOversize: 0,
  };
  for (const part of parts) {
    if (!part) continue;
    Object.assign(routes, part.routes || {});
    Object.assign(dismissible, part.dismissible || {});
    for (const e of part.experiments || []) {
      if (e && e.id != null && !experiments.has(String(e.id))) experiments.set(String(e.id), e);
    }
    const c = part.coverage || {};
    for (const k of Object.keys(coverage)) coverage[k] += Number(c[k]) || 0;
  }
  return { routes, dismissible, experiments, coverage };
}

/**
 * Scan parallèle avec cache par fichier immuable. Même contrat que
 * scanChunksParallel (null → l'appelant retombe sur le chemin historique).
 */
async function scanChunksCached(dir, files, opts = {}) {
  const count = opts.workers || chunkScanWorkerCount(files.length);
  if (count <= 1) return null;
  const maxScanBytes = opts.maxScanBytes || MAX_CHUNK_SCAN_BYTES;
  const cacheFile = opts.cacheFile || scanCacheFileFor(dir);
  try {
    const cache = await loadScanCache(cacheFile);
    // statSync : ~30 ms pour 7 200 fichiers, contre ~100 ms en asynchrone.
    const sizes = new Map();
    for (const f of files) {
      try {
        sizes.set(f, fs.statSync(path.join(dir, f)).size);
      } catch {
        sizes.set(f, -1);
      }
    }

    const results = new Map();
    const misses = [];
    for (const f of files) {
      const hit = cache.get(f);
      if (hit && isImmutableName(f) && sizes.get(f) >= 0 && hit.size === sizes.get(f) && hit.s !== 'readError') {
        results.set(f, { ...hit, f });
      } else {
        misses.push(f);
      }
    }

    if (misses.length) {
      let scanned;
      if (misses.length <= SCAN_INLINE_MAX) {
        scanned = misses.map((f) => scanFileIsolated(dir, f, maxScanBytes));
      } else {
        const k = Math.max(1, Math.min(count, misses.length));
        const slices = Array.from({ length: k }, () => []);
        misses.forEach((f, i) => slices[i % k].push(f));
        scanned = (await Promise.all(slices.map((slice) => scanFilesInWorker(dir, slice, maxScanBytes)))).flat();
      }
      for (const r of scanned) if (r && r.f) results.set(r.f, r);
    }

    const sliceFiles = Array.from({ length: count }, () => []);
    files.forEach((f, i) => sliceFiles[i % count].push(f));
    const merged = mergeScanParts(sliceFiles.map((slice) => mergeSliceResults(slice.map((f) => results.get(f)))));

    const entries = {};
    let changed = misses.length > 0 || cache.size !== 0;
    for (const f of files) {
      const r = results.get(f);
      if (!r || r.s === 'readError' || !isImmutableName(f)) continue;
      const { f: _name, ...rest } = r;
      entries[f] = rest;
    }
    if (!misses.length && Object.keys(entries).length === cache.size) changed = false;
    if (changed) {
      if (opts.deferSave) saveCacheLater(cacheFile, entries);
      else await saveScanCache(cacheFile, entries);
    }

    return {
      ...merged,
      workers: count,
      cache: { hits: files.length - misses.length, misses: misses.length },
    };
  } catch (e) {
    console.warn('scan cache indisponible, scan complet:', e.message);
    return null;
  }
}

/**
 * Locales en-US avec cache par fichier immuable : d'un build à l'autre, 72 à
 * 74 fichiers sur 74 sont identiques, or ils étaient tous re-téléchargés puis
 * re-parsés (~1,1 s mesurée en production juste avant la notification).
 * @returns {{perFile: Array<{name:string, strings:object}>, missing: string[], cache: Map}}
 *   perFile dans l'ordre demandé (strings = null si le fichier reste à parser).
 */
async function cachedLocales(dir, names, cacheFile = localeCacheFileFor(dir)) {
  const cache = SCAN_CACHE ? await loadScanCache(cacheFile) : new Map();
  const missing = [];
  const perFile = names.map((name) => {
    const hit = cache.get(name);
    let size = -1;
    try {
      size = fs.statSync(path.join(dir, name)).size;
    } catch {}
    if (hit && isImmutableName(name) && size >= 0 && hit.size === size && hit.strings && typeof hit.strings === 'object') {
      return { name, size, strings: hit.strings };
    }
    missing.push(name);
    return { name, size, strings: null };
  });
  return { perFile, missing, cache };
}

/**
 * Parse les locales (cache, puis fichiers nouveaux). Même résultat que la
 * lecture séquentielle : une carte par fichier, appliquées dans l'ordre reçu.
 * @returns {Promise<{ok:boolean, perFile:Array, hits:number}|null>} null → l'appelant
 *   reprend le chemin séquentiel strict (erreurs comprises).
 */
async function parseLocalesCached(dir, names, opts = {}) {
  const cacheFile = opts.cacheFile || localeCacheFileFor(dir);
  const { perFile, missing } = await cachedLocales(dir, names, cacheFile);
  if (missing.length) {
    let parsed;
    if (missing.length <= LOCALE_INLINE_MAX) {
      parsed = [];
      for (const name of missing) {
        try {
          const strings = {};
          if (!extractLocaleStrings(fs.readFileSync(path.join(dir, name), 'utf8'), strings)) return null;
          parsed.push({ name, strings });
        } catch {
          return null;
        }
      }
    } else {
      const early = await parseLocalesInWorker(dir, missing);
      if (!early || early.perFile.length !== missing.length) return null;
      parsed = early.perFile;
    }
    const byName = new Map(parsed.map((r) => [r.name, r.strings]));
    for (const r of perFile) if (!r.strings) r.strings = byName.get(r.name);
    if (perFile.some((r) => !r.strings)) return null;
    if (SCAN_CACHE) {
      const entries = {};
      for (const r of perFile) if (isImmutableName(r.name) && r.size >= 0) entries[r.name] = { size: r.size, strings: r.strings };
      if (opts.deferSave) saveCacheLater(cacheFile, entries);
      else await saveScanCache(cacheFile, entries);
    }
  }
  return { ok: true, perFile, hits: names.length - missing.length };
}

// ── Worker CORE (web.*) ──────────────────────────────────────────────────────
const CORE_WORKER = process.env.CORE_WORKER !== '0';
const CORE_WORKER_TIMEOUT_MS = envNumber('CORE_WORKER_TIMEOUT_MS', 15000, { min: 100 });
const CORE_WORKER_MIN_BYTES = 1_000_000;
let coreWorker = null;

/** Démarre le worker CORE (idempotent) ; null si les workers sont indisponibles. */
function warmCoreWorker() {
  if (!CORE_WORKER) return null;
  if (coreWorker) return coreWorker;
  let worker;
  try {
    worker = new Worker(path.join(__dirname, 'core_worker.js'));
  } catch {
    return null;
  }
  const pending = new Map();
  const self = { worker, pending, seq: 0, ready: null };
  let markReady;
  self.ready = new Promise((r) => { markReady = r; });
  const fail = () => {
    if (coreWorker === self) coreWorker = null;
    markReady(false);
    for (const done of pending.values()) done(null);
    pending.clear();
  };
  worker.on('message', (msg) => {
    if (msg && msg.ready) return markReady(true);
    const done = msg && pending.get(msg.id);
    if (!done) return undefined;
    pending.delete(msg.id);
    if (!pending.size) worker.unref();
    return done(msg.ok ? msg : null);
  });
  worker.on('error', fail);
  worker.on('exit', fail);
  worker.unref(); // au repos, il ne retient jamais le processus
  coreWorker = self;
  return self;
}

/** Analyse web.* dans le worker ; null (échec, délai) → calcul sur place. */
function extractCoreInWorker(buffers) {
  // Petit bundle (tests) : démarrer un worker coûterait plus que le calcul.
  const bytes = buffers.reduce((n, b) => n + b.length, 0);
  if (!coreWorker && bytes < CORE_WORKER_MIN_BYTES) return Promise.resolve(null);
  const w = warmCoreWorker();
  if (!w) return Promise.resolve(null);
  return new Promise((resolve) => {
    const id = ++w.seq;
    const timer = setTimeout(() => {
      if (w.pending.delete(id)) resolve(null);
    }, CORE_WORKER_TIMEOUT_MS);
    w.pending.set(id, (v) => {
      clearTimeout(timer);
      resolve(v);
    });
    w.worker.ref();
    try {
      // Une seule copie, puis transfert (pas de clonage de 14 Mo).
      const all = new Uint8Array(bytes);
      let offset = 0;
      for (const b of buffers) {
        all.set(b, offset);
        offset += b.length;
      }
      w.worker.postMessage({ id, bytes: all }, [all.buffer]);
    } catch {
      w.pending.delete(id);
      clearTimeout(timer);
      resolve(null);
    }
  });
}

/**
 * Une coupure réseau isolée (« Premature close ») sur un chunk de locale
 * laissait le fichier absent : le batch parallèle tolérait l'échec (ratio
 * global bon) puis la lecture stricte tuait tout le scrape sur ENOENT.
 * Seconde passe séquentielle, avec le budget de retry complet par fichier.
 * Retourne les noms encore manquants après réparation.
 */
async function repairMissingLocales(localeUrls, assetsDir) {
  const missing = [];
  for (const url of localeUrls) {
    const name = path.basename(String(url).split('?')[0]);
    if (!(await fs.pathExists(path.join(assetsDir, name)))) missing.push(url);
  }
  if (!missing.length) return Object.assign([], { repaired: 0 });
  console.warn('LOCALE repair pass pour', missing.length, 'chunk(s) manquant(s)');
  for (const url of missing) {
    const name = path.basename(String(url).split('?')[0]);
    try {
      await downloadList([url], assetsDir, false);
    } catch (e) {
      console.warn('LOCALE repair fail', name, e.message);
    }
  }
  const stillMissing = [];
  for (const url of missing) {
    const name = path.basename(String(url).split('?')[0]);
    if (!(await fs.pathExists(path.join(assetsDir, name)))) stillMissing.push(name);
  }
  // `repaired` > 0 : des fichiers ont été (ré)écrits après la fin du lot ; un
  // parsing précoce a pu lire un état antérieur, il ne doit pas être réutilisé.
  return Object.assign(stillMissing, { repaired: missing.length });
}

async function analyzeAssets(build, { forceRefresh, assetsDir, cacheDir, onCore }) {
  await fs.ensureDir(assetsDir);
  if (cacheDir) await fs.ensureDir(cacheDir);
  await clearAssetsDir(assetsDir);
  resetDownloadStats();

  const htmlAssets = [...(build.assets || [])];
  const cssAssets = [...(build.cssAssets || [])];

  const cssInventory = {};
  for (const url of cssAssets) {
    const name = path.basename(String(url).split('?')[0]);
    const m = name.match(/^(.+)\.([a-f0-9]{8,})\.css$/i);
    if (m) cssInventory[m[1]] = m[2];
    else cssInventory[name] = name;
  }
  console.log('CSS listed from HTML:', Object.keys(cssInventory).length);

  let webAssets = htmlAssets.filter((u) => /\/web\./i.test(u));
  if (!webAssets.length) {
    // Guessing random HTML assets produces partial extracts and false "removed".
    throw new Error(
      'WEB_BUNDLE_NOT_FOUND: no web.* in HTML assets — refuse extract (was: silent first-5 fallback)',
    );
  }
  console.log('PRIORITY: download web.* (' + webAssets.length + ')');
  await downloadList(webAssets, assetsDir, !!forceRefresh);
  await assertWebBundle(assetsDir);

  const webFiles = (await fs.readdir(assetsDir)).filter((f) => /^web\.(?!.*\.sha256$)/i.test(f));
  const webBuffers = await Promise.all(webFiles.map((f) => fs.readFile(path.join(assetsDir, f))));
  // L'analyse part dans le worker tout de suite ; le fil principal continue
  // (carte des chunks, téléchargements) sans être bloqué.
  const corePromise = extractCoreInWorker(webBuffers);
  const webContent = webBuffers.map((b) => b.toString('utf8')).join('');

  const strings = {};
  const routes = {};
  const expSet = new Map();
  const dismissibleContent = {};

  const chunkUrls = resolveAllChunkUrls(webContent);
  const htmlRest = htmlAssets.filter((u) => !/\/web\./i.test(u));
  const localeUrls = resolveEnUsLocaleUrls(webContent);
  // Les chunks de locale figurent aussi dans le map webpack : on les retire du
  // lot massif pour ne jamais écrire le même .part depuis deux téléchargements
  // concurrents (ils sont récupérés en force, plus frais).
  const localeNames = new Set(localeUrls.map((u) => path.basename(String(u).split('?')[0])));
  const allUrls = dedupeUrls([...chunkUrls, ...htmlRest]).filter(
    (u) => !localeNames.has(path.basename(String(u).split('?')[0])),
  );
  console.log('Webpack chunks mapped:', chunkUrls.length, '| HTML extras:', htmlRest.length, '| total unique:', allUrls.length);

  // Téléchargements lancés AVANT l'extraction CORE : les notifications
  // urgentes (web.*) partent pendant que les chunks arrivent, au lieu
  // d'attendre la grosse étape réseau. Locale et chunks en PARALLÈLE.
  // Les erreurs sont capturées immédiatement (pas de rejet non géré pendant
  // l'attente de onCore) puis re-levées après.
  let chunksError = null;
  let localeError = null;
  const nameOf = (u) => path.basename(String(u).split('?')[0]);
  const present = FULL_CHUNKS
    ? await adoptPool(assetsDir, new Set([...allUrls.map(nameOf), ...localeNames]))
    : null;
  if (present) console.log('Pool repris en bloc:', present.size, 'chunks');
  const chunksPromise =
    FULL_CHUNKS && allUrls.length
      ? downloadList(allUrls, assetsDir, false, { present }).catch((e) => {
          chunksError = e;
        })
      : Promise.resolve();
  if (FULL_CHUNKS && allUrls.length) {
    console.log('FULL DOWNLOAD: all chunks (concurrency', DOWNLOAD_CONCURRENCY + ')');
  } else if (!FULL_CHUNKS) {
    console.log('SCRAPE_FULL_CHUNKS=0 — skip mass chunk download');
  }
  const localePromise = localeUrls.length
    // Noms = hash du contenu : un fichier déjà vérifié n'est pas re-téléchargé
    // (avant : 74 requêtes à chaque build, 72 à 74 pour des fichiers identiques).
    ? downloadList(localeUrls, assetsDir, false, { present }).catch((e) => {
        localeError = e;
      })
    : Promise.resolve();
  console.log('en-US locale chunks:', localeUrls.length);
  // Parsing des locales en worker dès leur arrivée (en parallèle des chunks).
  // Échec ou téléchargement incomplet → null : le chemin séquentiel historique
  // (réparation + lecture stricte) reprend la main, erreurs comprises.
  const localeNamesOrdered = localeUrls.map((u) => path.basename(String(u).split('?')[0]));
  const earlyLocale = localeUrls.length && LOCALE_EARLY_PARSE
    ? localePromise.then(() => (localeError ? null : parseLocalesCached(assetsDir, localeNamesOrdered, { deferSave: true }))).catch(() => null)
    : Promise.resolve(null);

  // CORE (web.*) + notifications urgentes PENDANT les téléchargements.
  if (webContent) {
    try {
      const core = await corePromise;
      if (core) {
        Object.assign(routes, core.routes);
        for (const [id, e] of core.experiments) expSet.set(id, e);
        Object.assign(dismissibleContent, core.dismissible);
      } else {
        await extractCoreParallel(webContent, { routes, expSet, strings });
        extractDismissibleContent(webContent, dismissibleContent);
      }
    } catch (e) {
      console.error('web extract error', e.message);
      throw e;
    }
  }

  if (typeof onCore === 'function') {
    const experiments = [...expSet.values()].sort((a, b) =>
      a.id.localeCompare(b.id),
    );
    console.log('CORE ready', {
      experiments: experiments.length,
      routes: Object.keys(routes).length,
      stringsWeb: Object.keys(strings).length,
    });
    await onCore({
      experiments,
      routes: { ...routes },
      stringsWeb: { ...strings },
    });
  }

  await Promise.all([chunksPromise, localePromise]);
  if (chunksError) throw chunksError;

  // Réparation ciblée avant le contrôle strict : un chunk de locale perdu sur
  // une coupure réseau ne doit pas faire échouer tout le scrape.
  const stillMissingLocales = localeUrls.length
    ? await repairMissingLocales(localeUrls, assetsDir)
    : [];
  // Un échec de batch (ratio/small batch) reste fatal tant qu'il manque
  // réellement un fichier ; s'il ne manque plus rien, la donnée est complète.
  if (localeError && stillMissingLocales.length) throw localeError;
  if (localeError) {
    console.warn('locale download error ignorée : tous les chunks sont présents après réparation');
  }

  const early = localeUrls.length ? await earlyLocale : null;
  const earlyUsable = !(stillMissingLocales.repaired > 0);
  if (localeUrls.length && earlyUsable && early && early.ok && early.perFile.length === localeUrls.length) {
    // (compter les clés à chaque fichier coûtait 2 × 74 parcours de ~35 000 clés)
    const before = Object.keys(strings).length;
    for (const { strings: parsed } of early.perFile) Object.assign(strings, parsed);
    const total = Object.keys(strings).length;
    console.log('Strings from en-US locales +', total - before, 'total', total, '(parsed early)', `cache ${early.hits}/${localeUrls.length}`);
  } else if (localeUrls.length) {
    let fromLocale = 0;
    for (const url of localeUrls) {
      const name = path.basename(url.split('?')[0]);
      const fp = path.join(assetsDir, name);
      try {
        const content = await fs.readFile(fp, 'utf8');
        const before = Object.keys(strings).length;
        if (!extractLocaleStrings(content, strings)) throw new Error('invalid or unsupported locale payload');
        fromLocale += Object.keys(strings).length - before;
      } catch (e) {
        throw new Error(`Incomplete en-US locale ${name}: ${e.message}`);
      }
    }
    console.log('Strings from en-US locales +', fromLocale, 'total', Object.keys(strings).length);
  }

  const jsFiles = (await fs.readdir(assetsDir)).filter((f) => f.endsWith('.js'));
  console.log('Scanning', jsFiles.length, 'JS files for routes/experiments');

  // Coverage: distinguish downloaded vs actually parsed (false "removed" risk).
  const coverage = {
    jsOnDisk: jsFiles.length,
    webFiles: 0,
    scanned: 0,
    skippedEmpty: 0,
    skippedOversize: 0,
    skippedWeb: 0,
    readErrors: 0,
    bytesScanned: 0,
    bytesSkippedOversize: 0,
    maxScanBytes: MAX_CHUNK_SCAN_BYTES,
    chunkUrlsMapped: chunkUrls.length,
    localeUrlsMapped: localeUrls.length,
    fullChunks: !!FULL_CHUNKS,
  };

  // Phase 1: stat tous les fichiers en parallèle (I/O bound)
  const toScan = [];
  for (const f of jsFiles) {
    if (/^web\./i.test(f)) {
      coverage.webFiles++;
      coverage.skippedWeb++;
      continue; // already extracted in core path
    }
    toScan.push({ f, fp: path.join(assetsDir, f) });
  }

  // Scan des chunks : plusieurs workers (le scan séquentiel de ~150 Mo coûtait
  // ~6,6 s juste avant la notification) avec repli séquentiel si un worker casse.
  const scanFiles = toScan.map((s) => s.f);
  const parallelScan = (SCAN_CACHE ? await scanChunksCached(assetsDir, scanFiles, { deferSave: true }) : null)
    || await scanChunksParallel(assetsDir, scanFiles);
  if (parallelScan) {
    Object.assign(routes, parallelScan.routes);
    Object.assign(dismissibleContent, parallelScan.dismissible);
    for (const [id, e] of parallelScan.experiments) {
      if (!expSet.has(id)) expSet.set(id, e);
    }
    for (const k of Object.keys(parallelScan.coverage)) coverage[k] += parallelScan.coverage[k];
    coverage.scanWorkers = parallelScan.workers;
    console.log(
      `Chunk scan parallel: ${parallelScan.workers} workers, ${parallelScan.coverage.scanned} fichiers, ${(parallelScan.coverage.bytesScanned / 1048576).toFixed(0)} MB`
        + (parallelScan.cache ? ` (cache ${parallelScan.cache.hits} hits, ${parallelScan.cache.misses} lus)` : ''),
    );
  } else {
    // Stat + read en parallèle (batch de 16 pour limiter la mémoire)
    const READ_BATCH = 16;
    for (let i = 0; i < toScan.length; i += READ_BATCH) {
      const batch = toScan.slice(i, i + READ_BATCH);
      const stats = await Promise.all(
        batch.map(async ({ f, fp }) => {
          try {
            const st = await fs.stat(fp);
            if (st.size === 0) { coverage.skippedEmpty++; return null; }
            if (st.size > MAX_CHUNK_SCAN_BYTES) {
              coverage.skippedOversize++;
              coverage.bytesSkippedOversize += st.size;
              return null;
            }
            const content = await fs.readFile(fp, 'utf8');
            return { f, fp, content, size: st.size };
          } catch (e) {
            coverage.readErrors++;
            if (coverage.readErrors <= 8) {
              console.warn('chunk read error', f, e && e.message ? e.message : e);
            }
            return null;
          }
        }),
      );
      // Phase 2: extraction séquentielle (CPU bound, évite les race conditions sur routes/expSet/strings)
      for (const item of stats) {
        if (!item) continue;
        extractRoutes(item.content, routes);
        extractExperiments(item.content, expSet);
        extractDismissibleContent(item.content, dismissibleContent);
        coverage.scanned++;
        coverage.bytesScanned += item.size;
      }
    }
  }

  const secondaryCandidates =
    coverage.jsOnDisk - coverage.webFiles - coverage.skippedEmpty;
  const scannedDenom = Math.max(secondaryCandidates, 1);
  coverage.scanRatio =
    Math.round((coverage.scanned / scannedDenom) * 1000) / 1000;
  coverage.oversizeRatio =
    Math.round(
      (coverage.skippedOversize / Math.max(coverage.jsOnDisk - coverage.webFiles, 1)) *
        1000,
    ) / 1000;

  coverage.degraded = false;
  coverage.degradedReasons = [];
  if (FULL_CHUNKS && coverage.chunkUrlsMapped >= 40) {
    if (coverage.jsOnDisk < coverage.chunkUrlsMapped * 0.5) {
      coverage.degraded = true;
      coverage.degradedReasons.push('JS_ON_DISK_LT_HALF_MAPPED_CHUNKS');
    }
  }
  if (coverage.oversizeRatio > 0.15 && coverage.skippedOversize >= 3) {
    coverage.degraded = true;
    coverage.degradedReasons.push('TOO_MANY_OVERSIZE_SKIPPED');
  }
  if (coverage.readErrors >= 10) {
    coverage.degraded = true;
    coverage.degradedReasons.push('TOO_MANY_READ_ERRORS');
  }
  if (
    secondaryCandidates >= 20 &&
    coverage.scanRatio < 0.7 &&
    coverage.skippedOversize + coverage.readErrors > 0
  ) {
    coverage.degraded = true;
    coverage.degradedReasons.push('LOW_SCAN_RATIO');
  }

  console.log('Scanned extra chunks:', coverage.scanned, '| coverage', coverage);

  console.log('Extract totals', {
    strings: Object.keys(strings).length,
    routes: Object.keys(routes).length,
    experiments: expSet.size,
    dismissible: Object.keys(dismissibleContent).length,
    css: Object.keys(cssInventory).length,
    jsOnDisk: jsFiles.length,
    coverage,
  });

  if (DOWNLOAD_CSS && cssAssets.length) {
    console.log('Downloading CSS:', cssAssets.length);
    await downloadList(cssAssets, assetsDir, !!forceRefresh);
  }

  console.log('Download integrity summary', getDownloadStats());
  return {
    experiments: [...expSet.values()].sort((a, b) => a.id.localeCompare(b.id)),
    strings,
    routes,
    dismissibleContent,
    css: cssInventory,
    downloadStats: getDownloadStats(),
    coverage,
  };
}

async function extractCoreParallel(webContent, { routes, expSet, strings }) {
  await Promise.all([
    Promise.resolve().then(() => extractRoutes(webContent, routes)),
    Promise.resolve().then(() => extractExperiments(webContent, expSet)),
  ]);
  // Strings : PAS depuis web.* (faux positifs type "bottom":"top").
  // Ils viennent uniquement des chunks de locale en-US (extractLocaleStrings).
  void strings;
}

function resolveAllChunkUrls(webContent) {
  if (!webContent) return [];
  const hashById = new Map();
  const re1 = /(\d{1,7}):["']([a-f0-9]{16,22})["']/g;
  let m;
  while ((m = re1.exec(webContent)) !== null) {
    if (/^\d+$/.test(m[2])) continue;
    hashById.set(m[1], m[2]);
  }
  const reSci = /(\d+e\d+):["']([a-f0-9]{16,22})["']/gi;
  while ((m = reSci.exec(webContent)) !== null) {
    const id = String(Number(m[1]));
    if (Number.isFinite(Number(id))) hashById.set(id, m[2]);
  }
  const reFile = /["']([a-f0-9]{16,22})\.js["']/g;
  const looseHashes = new Set();
  while ((m = reFile.exec(webContent)) !== null) {
    // 100 % chiffres = ID Discord (snowflake), pas un hash de chunk → 404 garanti
    if (/^\d+$/.test(m[1])) continue;
    looseHashes.add(m[1]);
  }
  const urls = [];
  const seen = new Set();
  for (const hash of hashById.values()) {
    if (seen.has(hash)) continue;
    seen.add(hash);
    urls.push(ASSET_BASE + hash + '.js');
  }
  for (const hash of looseHashes) {
    if (seen.has(hash)) continue;
    seen.add(hash);
    urls.push(ASSET_BASE + hash + '.js');
  }
  return urls;
}

function resolveEnUsLocaleUrls(webContent) {
  if (!webContent) return [];
  const chunkMap = {};
  const reMap = /\b(\d+(?:e\d+)?):["']([a-f0-9]{16,22})["']/gi;
  let m;
  while ((m = reMap.exec(webContent)) !== null) chunkMap[Number(m[1])] = m[2];
  const chunkIds = new Set();
  const reEn = /["']en-US["']\s*:\s*\(\)\s*=>\s*[\w$]+\.e\(["']?(\d+(?:e\d+)?)["']?\)/gi;
  while ((m = reEn.exec(webContent)) !== null) chunkIds.add(m[1]);
  const reJson = /\.\/en-US\.json["']\s*:\s*["']?(\d+)["']?/g;
  while ((m = reJson.exec(webContent)) !== null) chunkIds.add(m[1]);
  const urls = [];
  const seen = new Set();
  for (const id of chunkIds) {
    const hash = chunkMap[Number(id)];
    if (!hash || seen.has(hash)) continue;
    seen.add(hash);
    urls.push(ASSET_BASE + hash + '.js');
  }
  return urls;
}

function dedupeUrls(urls) {
  const seen = new Set();
  const out = [];
  for (const u of urls) {
    if (!u || seen.has(u)) continue;
    seen.add(u);
    out.push(u);
  }
  return out;
}

/**
 * Décode le contenu d'un littéral JS entre quotes simples ('...').
 * Gère \\ \' \" \n \t \r \b \f \v \0 \xHH \uHHHH \u{H..} et les continuations de ligne.
 */
function decodeJsStringLiteral(s) {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c !== '\\') {
      out += c;
      continue;
    }
    const n = s[++i];
    if (n === undefined) {
      out += '\\';
      break;
    }
    switch (n) {
      case 'n': out += '\n'; break;
      case 't': out += '\t'; break;
      case 'r': out += '\r'; break;
      case 'b': out += '\b'; break;
      case 'f': out += '\f'; break;
      case 'v': out += '\v'; break;
      case '0': out += '\0'; break;
      case 'x': {
        const hex = s.slice(i + 1, i + 3);
        if (/^[0-9a-f]{2}$/i.test(hex)) {
          out += String.fromCharCode(parseInt(hex, 16));
          i += 2;
        } else {
          out += '\\x';
        }
        break;
      }
      case 'u': {
        if (s[i + 1] === '{') {
          const close = s.indexOf('}', i);
          const hex = close < 0 ? '' : s.slice(i + 2, close);
          const point = /^[0-9a-f]{1,6}$/i.test(hex) ? parseInt(hex, 16) : NaN;
          if (Number.isInteger(point) && point <= 0x10ffff) {
            out += String.fromCodePoint(point);
            i = close;
          } else if (close >= 0) {
            out += s.slice(i - 1, close + 1);
            i = close;
          } else {
            out += '\\u';
          }
        } else {
          const hex = s.slice(i + 1, i + 5);
          if (/^[0-9a-f]{4}$/i.test(hex)) {
            out += String.fromCharCode(parseInt(hex, 16));
            i += 4;
          } else {
            out += '\\u';
          }
        }
        break;
      }
      case '\r':
        if (s[i + 1] === '\n') i++;
        break;
      case '\n':
        break;
      default:
        out += n;
    }
  }
  return out;
}

function extractLocaleStrings(content, out) {
  // Never infer keys from arbitrary JS or a truncated JSON literal.
  const start = /\bJSON\.parse\(\s*(?=['"])/g;
  const literal = /(?:'((?:[^'\\]|\\[\s\S])*)'|"((?:[^"\\]|\\[\s\S])*)")\s*\)/y;
  const parsed = {};
  while (start.exec(content)) {
    literal.lastIndex = start.lastIndex;
    const match = literal.exec(content);
    if (!match) return false;
    start.lastIndex = literal.lastIndex;
    try {
      const obj = JSON.parse(decodeJsStringLiteral(match[1] ?? match[2]));
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) continue;
      for (const [k, v] of Object.entries(obj)) {
        if (!isGoodStringKey(k)) continue;
        const text = flattenIcu(v);
        if (isGoodStringVal(text)) parsed[k] = text;
      }
    } catch { return false; }
  }
  if (!Object.keys(parsed).length) return false;
  Object.assign(out, parsed);
  return true;
}

/**
 * Aplatis le format de message compilé de Discord (AST FormatJS compact).
 *  "texte"                                  → texte
 *  [1,"name"]                               → {name}
 *  [2,"n","style"] / [3,..] / [4,..]        → {n, number|date|time, style}
 *  [5,"v",{a:[...],other:[...]}]            → {v, select, a {…} other {…}}
 *  [6,"count",{one:[...],...},offset,"cardinal"|"ordinal"] → {count, plural|selectordinal, …}
 *  [7]                                      → #
 *  [8,"$b",[...]]                           → **…**   ($i → *…*, $del → ~~…~~, $p → …)
 *  [8,"$link",[...],[[1,"url"]]]            → [… ](url)
 *  [8,"usernameHook",[...]]                 → $[…](usernameHook)
 * Avant : les balises (type 8) perdaient leur texte → "{$link} about age groups"
 * au lieu de "[Learn more](…) about age groups".
 */
function flattenIcu(v) {
  if (typeof v === 'string') return v;
  if (!Array.isArray(v)) return null;
  const node = (part) => {
    if (typeof part === 'string') return part;
    if (typeof part === 'number') return String(part);
    if (!Array.isArray(part) || !part.length) return '';
    const t = part[0];
    if (typeof t !== 'number') return seq(part);
    if (t === 7) return '#';
    if (t === 0) return typeof part[1] === 'string' ? part[1] : '';
    const name = typeof part[1] === 'string' ? part[1] : '';
    if (t === 1) return '{' + name + '}';
    if (t === 2 || t === 3 || t === 4) {
      const kind = t === 2 ? 'number' : t === 3 ? 'date' : 'time';
      const style = typeof part[2] === 'string' && part[2] ? ', ' + part[2] : '';
      return '{' + name + ', ' + kind + style + '}';
    }
    if (t === 5 || t === 6) {
      const opts = part[2] && typeof part[2] === 'object' && !Array.isArray(part[2]) ? part[2] : {};
      const kind = t === 5 ? 'select' : part[4] === 'ordinal' ? 'selectordinal' : 'plural';
      const offset = t === 6 && Number(part[3]) ? ` offset:${Number(part[3])}` : '';
      const branches = Object.entries(opts)
        .map(([k, b]) => `${k} {${seq(b)}}`)
        .join(' ');
      return `{${name}, ${kind},${offset} ${branches}}`;
    }
    if (t === 8) {
      const inner = seq(part[2]);
      const arg = Array.isArray(part[3]) && part[3].length ? seq(part[3]) : '';
      switch (name) {
        case '$b': return `**${inner}**`;
        case '$i': return `*${inner}*`;
        case '$del': return `~~${inner}~~`;
        case '$code': return '`' + inner + '`';
        case '$p': return inner;
        case '$link': return arg ? `[${inner}](${arg})` : `[${inner}]`;
        default: return `$[${inner}](${name.replace(/^\$/, '')})`;
      }
    }
    // type inconnu : on garde au moins le nom de variable
    return name ? '{' + name + '}' : '';
  };
  const seq = (arr) => (Array.isArray(arr) && (arr.length === 0 || typeof arr[0] !== 'number') ? arr.map(node).join('') : node(arr));
  const s = seq(v);
  return typeof s === 'string' ? s : null;
}

function isGoodStringKey(k) {
  if (typeof k !== 'string' || k.length !== 6) return false;
  if (!/^[A-Za-z0-9+/_-]{6}$/.test(k)) return false;
  if (/^[0-9a-f]{6}$/i.test(k)) return false;
  return true;
}

function isGoodStringVal(s) {
  if (typeof s !== 'string') return false;
  if (s.length < 1 || s.length > 800) return false;
  if (/^discord_web-/i.test(s) || /^release:/i.test(s)) return false;
  if (s === '[object Object]' || s.includes('[object Object]')) return false;
  if (!/[\p{L}\p{N}]/u.test(s)) return false;
  return true;
}

function isValidRouteKey(key) {
  if (typeof key !== 'string') return false;
  if (!/^[A-Z][A-Z0-9_]{2,120}$/.test(key)) return false;
  if (/^(GET|PUT|POST|PATCH|DELETE|HEAD|OPTIONS|TRUE|FALSE|NULL)$/.test(key))
    return false;
  return true;
}

function normalizePath(raw) {
  if (typeof raw !== 'string') return null;
  let p = raw.trim();
  if (!p.startsWith('/')) return null;
  if (p.length < 2 || p.length > 300) return null;
  p = p.replace(/\$\{[^{}]+\}/g, ':param');
  // template conditionnel non fermé : `/settings/${e}${null!=t?`/${t}`:""}` → coupe
  const open = p.indexOf('${');
  if (open >= 0) p = p.slice(0, open);
  p = p.replace(/[?&]+$/, '');
  if (/[\s\\]/.test(p)) return null;
  if (p.length < 2) return null;
  if (/\.(js|css|map|png|jpg|webp|svg|woff2?)$/i.test(p)) return null;
  if (p.startsWith('//')) return null; // URL protocol-relative, pas une route
  if (p.startsWith('/assets/')) return null;
  return p;
}

/**
 * Même clé vue dans plusieurs chunks avec des chemins différents : le résultat
 * ne doit PAS dépendre de l'ordre de scan (sinon « modified » fantômes d'un run à l'autre).
 */
function setRoute(out, key, p) {
  if (!isValidRouteKey(key) || !p) return;
  const cur = out[key];
  if (cur === undefined || cur === p) {
    out[key] = p;
    return;
  }
  const score = (x) => (x.match(/:param/g) || []).length * 1000 + x.length;
  const a = score(p);
  const b = score(cur);
  if (a > b || (a === b && p > cur)) out[key] = p;
}

// Classes de caractères ASCII pour createCodePositionMask (une lecture de table
// au lieu d'une regex par caractère : 456 ms → ~50 ms sur web.js, 13,7 Mo).
const CC_WORD_START = 1; // [A-Za-z_$]
const CC_DIGIT = 2; // \d
const CC_WORD = 4; // [A-Za-z0-9_$]
const CC_NUMBER = 8; // [\w.]
const CC_SPACE = 16; // \s
const CHAR_CLASS = new Uint8Array(128);
for (let c = 0; c < 128; c++) {
  const ch = String.fromCharCode(c);
  CHAR_CLASS[c] = (/[A-Za-z_$]/.test(ch) ? CC_WORD_START : 0)
    | (/\d/.test(ch) ? CC_DIGIT : 0)
    | (/[A-Za-z0-9_$]/.test(ch) ? CC_WORD : 0)
    | (/[\w.]/.test(ch) ? CC_NUMBER : 0)
    | (/\s/.test(ch) ? CC_SPACE : 0);
}
const REGEX_PREFIX_KEYWORDS = new Set(['return', 'throw', 'case', 'delete', 'void', 'typeof', 'instanceof', 'in', 'of', 'yield', 'await', 'else', 'do', 'new', 'extends']);
const MAX_PREFIX_KEYWORD = 10;

/**
 * mask[i] = 1 si la position i est du CODE (hors chaînes, commentaires et
 * regex). Une seule passe, sans allocation par caractère.
 */
function createCodePositionMask(content) {
  const n = content.length;
  const mask = new Uint8Array(n);
  let canStartRegex = true;
  let i = 0;
  while (i < n) {
    const ch = content.charCodeAt(i);
    mask[i] = 1;
    const cls = ch < 128 ? CHAR_CLASS[ch] : 0;
    if (cls & CC_WORD_START) {
      let end = i + 1;
      while (end < n) {
        const c = content.charCodeAt(end);
        if (c > 127 || !(CHAR_CLASS[c] & CC_WORD)) break;
        end++;
      }
      const len = end - i;
      canStartRegex = len > 1 && len <= MAX_PREFIX_KEYWORD && REGEX_PREFIX_KEYWORDS.has(content.slice(i, end));
      i = end;
      continue;
    }
    if (cls & CC_DIGIT) {
      i++;
      while (i < n) {
        const c = content.charCodeAt(i);
        if (c > 127 || !(CHAR_CLASS[c] & CC_NUMBER)) break;
        i++;
      }
      canStartRegex = false;
      continue;
    }
    if (ch === 34 || ch === 39 || ch === 96) { // " ' `
      canStartRegex = false;
      i++;
      while (i < n) {
        const c = content.charCodeAt(i);
        if (c === 92) { i += 2; continue; } // \
        i++;
        if (c === ch) break;
      }
      continue;
    }
    if (ch === 47) { // /
      const next = i + 1 < n ? content.charCodeAt(i + 1) : -1;
      if (next === 47) { // commentaire de ligne
        mask[i] = 0;
        i += 2;
        while (i < n) {
          const c = content.charCodeAt(i);
          if (c === 10 || c === 13) break; // le saut de ligne redevient du code
          i++;
        }
        continue;
      }
      if (next === 42) { // commentaire de bloc
        mask[i] = 0;
        const end = content.indexOf('*/', i + 2);
        i = end < 0 ? n : end + 2;
        continue;
      }
      if (canStartRegex) {
        mask[i] = 0;
        i++;
        let inClass = false;
        while (i < n) {
          const c = content.charCodeAt(i);
          if (c === 92) { i += 2; continue; }
          i++;
          if (c === 91) inClass = true; // [
          else if (c === 93) inClass = false; // ]
          else if (c === 47 && !inClass) { canStartRegex = false; break; }
        }
        continue;
      }
      canStartRegex = true; // division
      i++;
      continue;
    }
    if (ch === 41 || ch === 93 || ch === 125 || ch === 46) canStartRegex = false; // ) ] } .
    else if (!(ch < 128 ? cls & CC_SPACE : /\s/.test(content[i]))) canStartRegex = true;
    i++;
  }
  return mask;
}

function extractRoutes(content, out) {
  // Pré-filtre : les six motifs ci-dessous exigent tous une quote suivie d'un
  // slash puis d'au moins deux caractères de chemin. Tester ça d'abord évite de
  // construire le masque de code — coûteux — sur les chunks qui ne peuvent
  // contenir aucune route. Vérifié sur le corpus réel (6703 chunks du build
  // 675544) : 229 routes avant comme après, aucune perte, ~2 s de gagnées.
  if (!ROUTE_HINT_RE.test(content)) return;
  const codePositions = createCodePositionMask(content);
  const re =
    /\b([A-Z][A-Z0-9_]{2,100})\s*:\s*["'`](\/[a-zA-Z0-9_\-./{}@:$]+)["'`]/g;
  let m;
  while ((m = re.exec(content)) !== null) {
    if (!codePositions[m.index]) continue;
    const p = normalizePath(m[2]);
    setRoute(out, m[1], p);
  }
  const re2 =
    /["']([A-Z][A-Z0-9_]{2,100})["']\s*:\s*["'](\/[^"']{1,250})["']/g;
  while ((m = re2.exec(content)) !== null) {
    if (!codePositions[m.index]) continue;
    const p = normalizePath(m[2]);
    setRoute(out, m[1], p);
  }
  const re3 =
    /\.([A-Z][A-Z0-9_]{2,100})\s*=\s*["'](\/[a-zA-Z0-9_\-./{}@:$]+)["']/g;
  while ((m = re3.exec(content)) !== null) {
    if (!codePositions[m.index]) continue;
    const p = normalizePath(m[2]);
    setRoute(out, m[1], p);
  }
  const re4 =
    /(?:Endpoints|Routes|API_ENDPOINTS|APIRoutes)\s*(?:\.|\[)\s*["']?([A-Z][A-Z0-9_]{2,100})["']?\s*(?:\])?\s*=\s*["'`](\/[^"'`]{1,250})["'`]/g;
  while ((m = re4.exec(content)) !== null) {
    if (!codePositions[m.index]) continue;
    const p = normalizePath(m[2]);
    setRoute(out, m[1], p);
  }
  // Routes dynamiques (forme minifiée actuelle de Discord) :
  //   USER:e=>`/users/${e}`  ·  USER_BADGE:(e,t)=>`/users/${e}/badges/${t}`
  //   VOICE_PUBLIC_KEYS:()=>"/voice/public-keys"  ·  X:function(e){return`/x/${e}`}
  const re5 =
    /\b([A-Z][A-Z0-9_]{2,100})\s*:\s*(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>\s*(?:\(\s*)?(?:[\w$.!=<>\s]{1,60}\?\s*)?(["'`])(\/[^"'`\n]{0,250}?)\2/g;
  while ((m = re5.exec(content)) !== null) {
    if (!codePositions[m.index]) continue;
    const p = normalizePath(m[3]);
    setRoute(out, m[1], p);
  }
  const re6 =
    /\b([A-Z][A-Z0-9_]{2,100})\s*(?::\s*function\s*\([^)]*\)|\([^)]*\))\s*\{(?:[^{}`]{0,300}?;)?\s*return\s*(["'`])(\/[^"'`\n]{0,250}?)\2/g;
  while ((m = re6.exec(content)) !== null) {
    if (!codePositions[m.index]) continue;
    const p = normalizePath(m[3]);
    setRoute(out, m[1], p);
  }
}

function extractExperiments(content, map) {
  const reNK =
    /\{\s*name\s*:\s*["'](20[2-3]\d-(?:0[1-9]|1[0-2])[_-][a-z0-9][a-z0-9_\-]{2,90})["']\s*,\s*kind\s*:\s*["'](user|guild)["']/gi;
  let m;
  while ((m = reNK.exec(content)) !== null) {
    upsertExp(map, m[1], m[2].toLowerCase(), content, matchEnd(m));
  }
  const reKN =
    /\{\s*kind\s*:\s*["'](user|guild)["']\s*,\s*name\s*:\s*["'](20[2-3]\d-(?:0[1-9]|1[0-2])[_-][a-z0-9][a-z0-9_\-]{2,90})["']/gi;
  while ((m = reKN.exec(content)) !== null) {
    upsertExp(map, m[2], m[1].toLowerCase(), content, matchEnd(m));
  }

  const reId = /["'](20[2-3]\d-(?:0[1-9]|1[0-2])[_-][a-z0-9][a-z0-9_\-]{2,90})["']/gi;
  while ((m = reId.exec(content)) !== null) {
    const id = m[1];
    if (/^20\d{2}-\d{2}$/.test(id)) continue;
    const start = Math.max(0, m.index - 180);
    const end = Math.min(content.length, m.index + id.length + 280);
    const ctx = content.slice(start, end);
    const looksExp =
      /kind\s*:\s*["'](user|guild)["']/i.test(ctx) ||
      /\b(experiment|experiments|getExperiment|useExperiment|Exposure)\b/i.test(ctx) ||
      /variations\s*:/i.test(ctx) ||
      /treatments\s*:/i.test(ctx);
    if (!looksExp) continue;
    // kind : uniquement dans l'objet de CETTE expérience (pas celui de la
    // voisine, y compris quand son `kind` précède son `name`).
    let type = kindOfOwnObject(content, m.index);
    if (!type) {
      let back = content.slice(start, m.index);
      const lastClose = back.lastIndexOf('}');
      if (lastClose >= 0) back = back.slice(lastClose + 1);
      const own = back + expWindow(content, m.index, 280);
      if (/kind\s*:\s*["']guild["']/i.test(own)) type = 'guild';
      else if (/kind\s*:\s*["']user["']/i.test(own)) type = 'user';
      else type = inferType(id);
    }
    upsertExp(map, id, type, content, m.index);
  }
}

/**
 * Type d'une expérience lu dans SON objet littéral, pas chez la voisine.
 *
 * La détection par fenêtre prenait le `kind` du texte qui suit l'identifiant :
 * avec la forme minifiée `{kind:"guild",name:"2026-05-…"}`, l'expérience
 * précédente héritait du `kind` de la suivante et passait de `user` à `guild`.
 * On se limite donc à l'objet englobant, et on retient le `kind` le plus proche
 * de l'identifiant quand plusieurs cohabitent (map d'expériences).
 *
 * @param {string} content
 * @param {number} pos position de l'identifiant
 * @returns {'user'|'guild'|null} null si l'objet n'est pas identifiable
 */
function kindOfOwnObject(content, pos) {
  const open = content.lastIndexOf('{', pos);
  if (open < 0) return null;
  const close = findMatchingDelimiter(content, open, '{', '}');
  if (close < 0 || close - open > 2000) return null;
  const body = content.slice(open, close + 1);
  const offset = pos - open;
  const re = /kind\s*:\s*["'](user|guild)["']/gi;
  let best = null;
  let bestDistance = Infinity;
  let m;
  while ((m = re.exec(body)) !== null) {
    const distance = Math.abs(m.index - offset);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = m[1].toLowerCase();
    }
  }
  return best;
}

function extractDefaultConfigNear(content, from) {
  const window = expWindow(content, from, 2800);
  const m = window.match(/defaultConfig\s*:\s*\{/);
  if (!m) return null;
  const open = m.index + m[0].length - 1;
  const close = findMatchingDelimiter(window, open, '{', '}');
  if (close < 0) return null;
  const body = window.slice(open + 1, close);
  const out = {};
  // accepte aussi la forme minifiée !0 (true) / !1 (false)
  const re = /([A-Za-z_][\w]*)\s*:\s*(true|false|!0|!1|null|\d+|["'][^"']*["'])/g;
  let x;
  while ((x = re.exec(body)) !== null) {
    let v = x[2];
    if (v === 'true' || v === '!0') v = true;
    else if (v === 'false' || v === '!1') v = false;
    else if (v === 'null') v = null;
    else if (/^\d+$/.test(v)) v = Number(v);
    else v = v.replace(/^["']|["']$/g, '');
    out[x[1]] = v;
  }
  return Object.keys(out).length ? out : null;
}

// Id d'expérience (ex. "2026-09_feature") — sert à borner la fenêtre de recherche
const EXP_ID_RE_G = /["']20[2-3]\d-(?:0[1-9]|1[0-2])[_-][a-z0-9][a-z0-9_\-]{2,90}["']/gi;

/**
 * Fenêtre de `len` caractères à partir de `from`, coupée à l'expérience suivante
 * (l'id courant peut être en tête). Évite d'attribuer à une expérience les
 * variations / defaultConfig / label de sa voisine.
 */
function expWindow(content, from, len) {
  let w = content.slice(from, from + len);
  EXP_ID_RE_G.lastIndex = 0;
  let m;
  while ((m = EXP_ID_RE_G.exec(w)) !== null) {
    if (m.index > 1) {
      w = w.slice(0, m.index);
      break;
    }
  }
  return w;
}

function extractLabelNear(content, from) {
  // Arrière : seulement l'objet courant (après le dernier « } »), pour ne pas
  // voler le label de l'expérience précédente.
  let back = content.slice(Math.max(0, from - 200), from);
  const lastClose = back.lastIndexOf('}');
  if (lastClose >= 0) back = back.slice(lastClose + 1);
  // Avant : s'arrêter à l'expérience suivante.
  const fwd = expWindow(content, from, 1200);
  const window = back + fwd;
  const found =
    window.match(/label\s*:\s*["']([^"']{3,120})["']/) ||
    window.match(/title\s*:\s*["']([^"']{3,120})["']/);
  return found ? found[1] : null;
}

function stableJson(value) {
  if (Array.isArray(value)) return '[' + value.map(stableJson).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map((key) => JSON.stringify(key) + ':' + stableJson(value[key])).join(',') + '}';
  }
  return JSON.stringify(value);
}

function upsertExp(map, id, kind, content, posAfter) {
  if (!id || /^20\d{2}-\d{2}$/.test(id)) return;
  const variations = countVariationsNear(content, posAfter);
  const defaultConfig = extractDefaultConfigNear(content, posAfter);
  const label = extractLabelNear(content, posAfter);
  const hasTreatmentsArray = /treatments\s*:\s*\[/.test(
    expWindow(content, posAfter, 2800),
  );
  const system = hasTreatmentsArray ? 'legacy' : 'apex';
  mergeExpRecord(map, {
    id,
    type: kind,
    kind,
    label: label || null,
    system,
    defaultConfig: defaultConfig || null,
    variations,
    variationCount: variations ? Object.keys(variations).length : 0,
    source: 'discord',
  });
}

/**
 * Fusionne une fiche d'expérience dans `map` — SOURCE UNIQUE des règles de
 * fusion (upsertExp, scan parallèle, cache de scan). Les règles sont
 * commutatives et associatives (guild > user, legacy > apex, plus de
 * variations puis JSON le plus petit, plus petit defaultConfig / label) :
 * fusionner des fiches par fichier donne exactement le même résultat qu'un
 * scan séquentiel de tous les fichiers, dans n'importe quel ordre.
 * La fiche entrante n'est jamais mutée ni partagée (clone à l'insertion).
 */
function mergeExpRecord(map, rec) {
  if (!rec || !rec.id) return;
  const existing = map.get(rec.id);
  if (!existing) {
    map.set(rec.id, {
      id: rec.id,
      type: rec.type || rec.kind,
      kind: rec.kind || rec.type,
      label: rec.label || null,
      system: rec.system,
      defaultConfig: rec.defaultConfig ? cloneJson(rec.defaultConfig) : null,
      variations: rec.variations ? cloneJson(rec.variations) : rec.variations,
      variationCount: rec.variations ? Object.keys(rec.variations).length : 0,
      source: rec.source || 'discord',
    });
    return;
  }
  if (rec.kind === 'guild' || rec.type === 'guild') {
    existing.type = 'guild';
    existing.kind = 'guild';
  }
  const variations = rec.variations;
  const newVariationCount = variations ? Object.keys(variations).length : -1;
  const oldVariationCount = existing.variations ? Object.keys(existing.variations).length : -1;
  if (variations && (newVariationCount > oldVariationCount ||
    (newVariationCount === oldVariationCount && stableJson(variations) < stableJson(existing.variations)))) {
    existing.variations = cloneJson(variations);
    existing.variationCount = Object.keys(variations).length;
  }
  const defaultConfig = rec.defaultConfig;
  if (defaultConfig && (!existing.defaultConfig || stableJson(defaultConfig) < stableJson(existing.defaultConfig))) {
    existing.defaultConfig = cloneJson(defaultConfig);
  }
  const label = rec.label;
  if (label && (!existing.label || label < existing.label)) existing.label = label;
  if (rec.system === 'legacy' || !existing.system) existing.system = rec.system;
}

function cloneJson(v) {
  return v == null || typeof v !== 'object' ? v : JSON.parse(JSON.stringify(v));
}

function countVariationsNear(content, from) {
  const window = expWindow(content, from, 2800);
  // la PREMIÈRE occurrence gagne (avant : « variations » prioritaire même s'il
  // appartenait à une expérience plus loin)
  const m = [
    window.match(/variations\s*:\s*\{/),
    window.match(/treatments\s*:\s*\[/),
    window.match(/treatments\s*:\s*\{/),
  ]
    .filter(Boolean)
    .sort((a, b) => a.index - b.index)[0];
  if (!m) return null;

  const isArray = /treatments\s*:\s*\[/.test(m[0]);
  const start = m.index + m[0].length;
  const open = isArray ? '[' : '{';
  const close = isArray ? ']' : '}';
  const end = findMatchingDelimiter(window, start - 1, open, close);
  if (end < 0) return null;
  const body = window.slice(start, end);
  const out = {};
  if (isArray) {
    // Tableau treatments: [{...}, {...}] — chaque objet est une variation
    // On parse chaque bloc { ... } individuellement pour extraire toutes les paires clé:valeur
    const blocks = parseTopLevelBlocks(body, '{', '}');
    if (blocks.length) {
      blocks.forEach((block, idx) => {
        // Extraire l'id du bloc, sinon utiliser l'index
        const idMatch = block.match(/\bid\s*:\s*(\d+)/);
        const k = idMatch ? idMatch[1] : String(idx);
        const pairs = extractObjectLiteralPairs(block);
        out[k] = Object.keys(pairs).length ? pairs : { id: Number(k) };
      });
    } else {
      // Fallback : compter les objets
      let n = 0;
      let d = 0;
      for (const ch of body) {
        if (ch === '{') {
          if (d === 0) n++;
          d++;
        } else if (ch === '}') d = Math.max(0, d - 1);
      }
      if (n <= 0) return null;
      for (let k = 0; k < n && k < 40; k++) out[String(k)] = { id: k };
    }
  } else {
    // Objet variations: { "0": {...}, "1": {...} } — extraire toutes les paires de chaque variation
    const keys = [...body.matchAll(/(?:^|[,{}])\s*(\d+)\s*:/g)].map((x) => x[1]);
    if (!keys.length) return null;
    for (const k of keys) {
      // Extraire le bloc { ... } de cette variation avec un scanner d'accolades
      const block = extractVariationBlock(body, k);
      if (block) {
        const pairs = extractObjectLiteralPairs(block);
        out[k] = Object.keys(pairs).length ? pairs : { id: Number(k) };
      } else {
        out[k] = { id: Number(k) };
      }
    }
  }
  return Object.keys(out).length ? out : null;
}

/**
 * Extrait toutes les paires clé:valeur simples d'un bloc d'objet JavaScript.
 * Gère true/false/!0/!1/null/nombres/strings.
 * Similaire à extractDefaultConfigNear mais réutilisable.
 */
function extractObjectLiteralPairs(body) {
  const out = {};
  const re = /([A-Za-z_][\w]*)\s*:\s*(true|false|!0|!1|null|\d+(?:\.\d+)?|["'][^"']*["'])/g;
  let x;
  while ((x = re.exec(body)) !== null) {
    let v = x[2];
    if (v === 'true' || v === '!0') v = true;
    else if (v === 'false' || v === '!1') v = false;
    else if (v === 'null') v = null;
    else if (/^\d+(?:\.\d+)?$/.test(v)) v = Number(v);
    else v = v.replace(/^["']|["']$/g, '');
    out[x[1]] = v;
  }
  return out;
}

/**
 * Extrait le contenu { ... } d'une variation avec une clé numérique donnée.
 * Utilise un scanner d'accolades pour gérer les objets imbriqués.
 * @param {string} body - le corps de l'objet variations
 * @param {string} key - la clé numérique (ex: "0", "1")
 * @returns {string|null} le contenu entre accolades, ou null
 */
function extractVariationBlock(body, key) {
  // Trouver la position de la clé
  const re = new RegExp('(?:^|[,{}])\\s*' + key + '\\s*:\\s*\\{');
  const m = body.match(re);
  if (!m) return null;
  const open = m.index + m[0].length - 1;
  const close = findMatchingDelimiter(body, open, '{', '}');
  if (close < 0) return null;
  return body.slice(open + 1, close);
}

/**
 * Parse les blocs de premier niveau dans un corps (array ou objet).
 * @param {string} body
 * @param {string} open - caractère d'ouverture ('{' ou '[')
 * @param {string} close - caractère de fermeture ('}' ou ']')
 * @returns {string[]} contenu de chaque bloc (sans les délimiteurs)
 */
function parseTopLevelBlocks(body, open, close) {
  const blocks = [];
  let i = 0;
  while (i < body.length) {
    // Trouver le prochain caractère d'ouverture
    while (i < body.length && body[i] !== open) i++;
    if (i >= body.length) break;
    const start = i;
    const end = findMatchingDelimiter(body, start, open, close);
    if (end < 0) break;
    blocks.push(body.slice(start + 1, end));
    i = end + 1;
  }
  return blocks;
}

function findMatchingDelimiter(source, openIndex, open, close) {
  if (source[openIndex] !== open) return -1;
  let depth = 0;
  let quote = null;
  let escaped = false;
  let lineComment = false;
  let blockComment = false;
  for (let i = openIndex; i < source.length; i++) {
    const ch = source[i];
    const next = source[i + 1];
    if (lineComment) {
      if (ch === '\n' || ch === '\r') lineComment = false;
      continue;
    }
    if (blockComment) {
      if (ch === '*' && next === '/') { blockComment = false; i++; }
      continue;
    }
    if (quote) {
      if (escaped) { escaped = false; continue; }
      if (ch === '\\') { escaped = true; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '/' && next === '/') { lineComment = true; i++; continue; }
    if (ch === '/' && next === '*') { blockComment = true; i++; continue; }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
    if (ch === open) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

module.exports = {
  analyzeAssets,
  scanChunksParallel,
  scanChunksCached,
  scanFileIsolated,
  mergeExpRecord,
  mergeSliceResults,
  mergeScanParts,
  scanCacheFileFor,
  localeCacheFileFor,
  loadScanCache,
  parseLocalesCached,
  preloadExtractCaches,
  flushExtractCaches,
  warmCoreWorker,
  extractCoreInWorker,
  extractorFingerprint,
  chunkScanWorkerCount,
  MAX_CHUNK_SCAN_BYTES,
  getDownloadStats,
  isGoodStringKey,
  isGoodStringVal,
  extractRoutes,
  createCodePositionMask,
  isValidRouteKey,
  normalizePath,
  inferType,
  resolveEnUsLocaleUrls,
  resolveAllChunkUrls,
  extractLocaleStrings,
  decodeJsStringLiteral,
  flattenIcu,
  extractExperiments,
  extractCoreParallel,
  extractObjectLiteralPairs,
  extractVariationBlock,
  parseTopLevelBlocks,
  extractDismissibleContent,
};
