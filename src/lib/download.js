/**
 * Robust asset downloads for Canary scraper.
 * - atomic .part → final
 * - retries + Retry-After on 429
 * - timeouts, integrity summary
 * - hard max body size (memory safety)
 */
const fs = require('fs-extra');
const path = require('path');
const crypto = require('crypto');
const fetch = require('node-fetch');
const https = require('https');
const http = require('http');
const { sleep, envNumber, DEFAULT_UA } = require('./utils');
const { normalizeAssetUrl } = require('./asset_url');

const DOWNLOAD_CONCURRENCY = envNumber('DOWNLOAD_CONCURRENCY', 32, { min: 1, max: 256, int: true });
const DOWNLOAD_RETRIES = envNumber('DOWNLOAD_RETRIES', 4, { min: 1, max: 20, int: true });
const DOWNLOAD_TIMEOUT_MS = envNumber('DOWNLOAD_TIMEOUT_MS', 90000, { min: 1000 });
const MIN_WEB_BYTES = envNumber('MIN_WEB_BYTES', 500_000, { min: 0 });
const MIN_DOWNLOAD_SUCCESS_RATIO = envNumber('MIN_DOWNLOAD_SUCCESS_RATIO', 0.85, { min: 0, max: 1 });
const MAX_WEB_BYTES = envNumber('MAX_WEB_BYTES', 30 * 1024 * 1024, { min: 1024 });
const MAX_ASSET_BYTES = envNumber('MAX_ASSET_BYTES', 12 * 1024 * 1024, { min: 1024 });

// Keep-alive : réutilise les connexions TLS vers le CDN au lieu d'ouvrir
// une connexion neuve (DNS + TCP + TLS) pour chacun des ~6500 chunks.
const KEEP_ALIVE = process.env.DOWNLOAD_KEEP_ALIVE !== '0';
const httpsAgent = new https.Agent({ keepAlive: KEEP_ALIVE, maxSockets: Math.max(DOWNLOAD_CONCURRENCY, 8) });
const httpAgent = new http.Agent({ keepAlive: KEEP_ALIVE, maxSockets: Math.max(DOWNLOAD_CONCURRENCY, 8) });
const pickAgent = (u) => (String(u).startsWith('http:') ? httpAgent : httpsAgent);

/**
 * Délai d'une tentative. 90 s d'emblée laissaient une seule connexion figée
 * retenir toute la notification ; un chunk arrive normalement en ~50 ms (web.js
 * en ~1 s). Les premières tentatives sont donc courtes, la dernière garde le
 * délai complet pour un réseau réellement lent.
 */
function attemptTimeoutMs(attempt, retries = DOWNLOAD_RETRIES, full = DOWNLOAD_TIMEOUT_MS) {
  if (attempt >= retries - 1) return full;
  return Math.min(full, 10000 * 2 ** attempt);
}

let stats = emptyStats();

function emptyStats() {
  return {
    jobs: 0,
    downloaded: 0,
    skipped: 0,
    failed: 0,
    retried: 0,
    http429: 0,
    http5xx: 0,
  };
}

function getDownloadStats() {
  return { ...stats };
}

function retryAfterMs(value, now = Date.now()) {
  const raw = String(value == null ? '' : value).trim();
  if (!raw) return 0;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds * 1000);
  const date = Date.parse(raw);
  return Number.isFinite(date) ? Math.max(0, date - now) : 0;
}

function resetDownloadStats() {
  stats = emptyStats();
}

async function readBodyWithLimit(res, maxBytes) {
  const rawLength = res.headers.get('content-length');
  const cl = rawLength == null || rawLength === '' ? 0 : Number(rawLength);
  if (cl > 0 && cl > maxBytes) {
    destroyBody(res);
    throw new Error('content-length too large: ' + cl);
  }
  if (res.body && typeof res.body[Symbol.asyncIterator] === 'function') {
    const chunks = [];
    let total = 0;
    for await (const chunk of res.body) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) {
        destroyBody(res);
        throw new Error('response too large: ' + total + ' > ' + maxBytes);
      }
      chunks.push(buf);
    }
    const body = Buffer.concat(chunks);
    const encoding = String(res.headers.get('content-encoding') || '').toLowerCase();
    if (cl > 0 && (!encoding || encoding === 'identity') && body.length !== cl) {
      throw new Error(`content-length mismatch: expected ${cl}, received ${body.length}`);
    }
    return body;
  }
  const buf = await res.buffer();
  if (buf && buf.length > maxBytes) {
    throw new Error('response too large: ' + buf.length + ' > ' + maxBytes);
  }
  return buf;
}

/** Libère la socket keep-alive quand on abandonne une réponse non lue. */
function destroyBody(res) {
  try {
    if (res && res.body && typeof res.body.destroy === 'function') res.body.destroy();
  } catch {}
}

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function integrityPath(filePath) {
  return filePath + '.sha256';
}

/** Contenu du sidecar : « <sha256> <taille> » (la taille permet une reprise sans relecture). */
function integrityRecord(digest, size) {
  return `${digest} ${size}\n`;
}

/** { digest, size } ; size = null pour un ancien sidecar (empreinte seule). */
function parseIntegrity(text) {
  const [digest = '', size] = String(text || '').trim().split(/\s+/);
  if (!/^[a-f0-9]{64}$/i.test(digest)) return null;
  const n = size !== undefined && /^\d+$/.test(size) ? Number(size) : null;
  return { digest: digest.toLowerCase(), size: n };
}

async function hasValidIntegrity(filePath) {
  try {
    const [body, expected] = await Promise.all([
      fs.readFile(filePath),
      fs.readFile(integrityPath(filePath), 'utf8'),
    ]);
    const rec = parseIntegrity(expected);
    return Boolean(rec) && (rec.size === null || rec.size === body.length) && rec.digest === sha256(body);
  } catch {
    return false;
  }
}

async function writeIntegrity(filePath, body) {
  const sidecar = integrityPath(filePath);
  const tmp = sidecar + '.part.' + process.pid + '.' + Math.random().toString(36).slice(2, 8);
  await fs.writeFile(tmp, integrityRecord(sha256(body), body.length));
  await fs.move(tmp, sidecar, { overwrite: true });
}

async function fetchAssetResponse(fetchImpl, url, init) {
  let current = url;
  for (let redirects = 0; redirects <= 3; redirects++) {
    const res = await fetchImpl(current, { ...init, redirect: 'manual' });
    if (![301, 302, 303, 307, 308].includes(Number(res.status))) return res;
    const location = res.headers && typeof res.headers.get === 'function'
      ? res.headers.get('location')
      : null;
    destroyBody(res);
    if (!location || redirects === 3) {
      const error = new Error('invalid or excessive asset redirect');
      error.code = 'UNSAFE_ASSET_REDIRECT';
      throw error;
    }
    let next;
    try {
      next = normalizeAssetUrl(new URL(location, current).href);
    } catch {}
    if (!next || next === current) {
      const error = new Error('asset redirect target is not an approved Discord URL');
      error.code = 'UNSAFE_ASSET_REDIRECT';
      throw error;
    }
    current = next;
  }
  throw new Error('asset redirect limit exceeded');
}

/** Vrai si le corps ressemble à une page d'erreur HTML (jamais du JS/CSS). */
function looksLikeHtml(buf) {
  const head = Buffer.isBuffer(buf) ? buf.slice(0, 80).toString('utf8') : String(buf || '').slice(0, 80);
  return /^\s*<(!DOCTYPE|html|HTML)/.test(head);
}

// Pool de chunks immuables : les noms Discord contiennent un hash de contenu
// (ex. 121502cfb199a1f6.js, 996907.7aa24c2a1735af5c.js). Au lieu de les
// supprimer entre deux scrapes, on les déplace dans un pool et on les reprend
// au build suivant → seuls les chunks réellement nouveaux sont téléchargés.
// assetsDir reste vidé (pas de chunk périmé scanné) ; le pool ne contient que
// les fichiers du build précédent (pas de croissance illimitée).
const ASSET_POOL = process.env.ASSET_POOL !== '0';
const IMMUTABLE_RE = /(?:^|[.-])[a-f0-9]{16,}\.(?:js|css)$/i;
const poolDirFor = (assetsDir) => path.resolve(assetsDir) + '.pool';
const isImmutableName = (name) => IMMUTABLE_RE.test(name) && !/^web\./i.test(name) && !name.includes('.part');

const isPoolEntry = (f) =>
  isImmutableName(f) || (f.endsWith('.sha256') && isImmutableName(f.slice(0, -'.sha256'.length)));

async function clearAssetsDir(assetsDir) {
  await fs.ensureDir(assetsDir);
  let pooled = 0;
  if (ASSET_POOL) {
    const pool = poolDirFor(assetsDir);
    try {
      // Échange de dossiers : l'ancien assets/ DEVIENT le pool (un renommage)
      // au lieu de ~7 000 renommages fichier par fichier (~0,4 s mesurés en
      // production, juste avant le téléchargement du bundle web). L'ancien pool
      // ne contient plus que les chunks non repris au build précédent.
      await fs.remove(pool);
      await fs.promises.rename(path.resolve(assetsDir), pool);
      await fs.ensureDir(assetsDir);
      // Le pool ne garde que les chunks immuables et leurs empreintes
      // (web.*.js, .part… supprimés) — une seule lecture de dossier.
      const names = await fs.promises.readdir(pool);
      await Promise.all(
        names.map((f) => {
          if (isPoolEntry(f)) {
            if (!f.endsWith('.sha256')) pooled++;
            return null;
          }
          return fs.remove(path.join(pool, f)).catch(() => {});
        }),
      );
    } catch (e) {
      console.warn('asset pool disabled this run:', e.message);
    }
  }
  await fs.emptyDir(assetsDir);
  console.log('assetsDir cleared' + (pooled ? ' (pooled ' + pooled + ' immutable chunks)' : ''));
}

/** Dossier rempli en arrière-plan par le watcher (pool_prewarm.js). */
const prewarmDirFor = (assetsDir) => path.resolve(assetsDir) + '.prewarm';

/**
 * Déplace `name` (et son empreinte) depuis `dir` vers `fp`.
 *
 * Pas de relecture ni de re-hachage : chaque fichier du pool / du
 * pré-chauffage a été validé à l'écriture (taille, pas de page HTML, sha256 du
 * manifeste) puis rendu visible par un renommage atomique, et le nom Discord
 * est lui-même un hash du contenu. L'empreinte (.sha256) doit exister : c'est
 * elle qui prouve que l'écriture est allée au bout (un fichier sans empreinte,
 * écriture interrompue, est retiré). Relire et re-hacher ~150 Mo à chaque
 * build coûtait ~1,2 s sur le chemin critique de la notification (mesuré :
 * 7 040 chunks repris en 1 495 ms → 258 ms).
 */
async function takeFromDir(dir, name, fp) {
  const src = path.join(dir, name);
  const sidecar = integrityPath(src);
  try {
    await fs.promises.rename(sidecar, integrityPath(fp));
  } catch (e) {
    // Absent de ce dossier (cas fréquent) : un seul appel système. Un fichier
    // orphelin sans empreinte est inutilisable : retiré.
    if (e && e.code === 'ENOENT') await fs.promises.unlink(src).catch(() => {});
    return false;
  }
  try {
    await fs.promises.rename(src, fp);
    return true;
  } catch {
    await fs.promises.unlink(integrityPath(fp)).catch(() => {});
    return false;
  }
}

/**
 * Reprend un chunk immuable depuis le pool du build précédent, puis depuis le
 * dossier pré-chauffé par le watcher (true si réutilisé). Le pré-chauffage
 * évite au PREMIER build de chaque runner de re-télécharger ~7 000 chunks
 * (mesuré : 12–14,6 s au lieu de ~6 s).
 */
async function takeFromPool(assetsDir, name, fp) {
  if (!ASSET_POOL || !isImmutableName(name)) return false;
  for (const dir of [poolDirFor(assetsDir), prewarmDirFor(assetsDir)]) {
    if (await takeFromDir(dir, name, fp)) return true;
  }
  return false;
}

/** Chunks immuables d'un dossier dont l'empreinte (.sha256) est présente. */
async function listVerifiedChunks(dir) {
  let names;
  try {
    names = await fs.promises.readdir(dir);
  } catch {
    return { names: [], ok: new Set() };
  }
  const all = new Set(names);
  const ok = new Set();
  for (const f of names) if (isImmutableName(f) && !f.endsWith('.sha256') && all.has(f + '.sha256')) ok.add(f);
  return { names, ok };
}

/**
 * Reprise EN BLOC du pool : entre deux builds, ~99,8 % des ~7 200 chunks sont
 * identiques. Au lieu de les déplacer un par un (~21 000 appels système sur le
 * chemin de la notification), on retire du pool ce que ce build n'utilise plus
 * puis le dossier entier devient assets/ (un seul renommage).
 *
 * Mêmes garanties que takeFromDir : seuls des chunks au nom immuable et dont
 * l'empreinte existe sont repris, et assets/ ne contient à la fin QUE des
 * fichiers voulus par ce build (jamais de chunk périmé scanné).
 *
 * À appeler avant tout téléchargement concurrent dans assetsDir : les fichiers
 * déjà présents (web.*) y sont conservés.
 * @returns {Promise<Set<string>|null>} noms repris, null si rien n'a été fait
 *   (downloadList reprend alors les chunks un par un, comme avant).
 */
async function adoptPool(assetsDir, wantedNames) {
  if (!ASSET_POOL) return null;
  const wanted = wantedNames instanceof Set ? wantedNames : new Set(wantedNames || []);
  if (wanted.size < 200) return null;
  const target = path.resolve(assetsDir);
  let best = null;
  for (const dir of [poolDirFor(assetsDir), prewarmDirFor(assetsDir)]) {
    const { names, ok } = await listVerifiedChunks(dir);
    let hits = 0;
    for (const f of ok) if (wanted.has(f)) hits++;
    if (!best || hits > best.hits) best = { dir, names, ok, hits };
  }
  // Peu de chunks en commun : la reprise une par une suffit.
  if (!best || best.hits < wanted.size * 0.5) return null;

  const moved = [];
  try {
    const keep = (f) => {
      const base = f.endsWith('.sha256') ? f.slice(0, -'.sha256'.length) : f;
      return best.ok.has(base) && wanted.has(base);
    };
    const current = await fs.promises.readdir(target);
    await Promise.all(best.names.filter((f) => !keep(f)).map((f) => fs.remove(path.join(best.dir, f))));
    for (const f of current) {
      await fs.promises.rename(path.join(target, f), path.join(best.dir, f));
      moved.push(f);
    }
    // rename() remplace atomiquement un dossier VIDE (POSIX).
    await fs.promises.rename(best.dir, target);
  } catch (e) {
    console.warn('pool adopt impossible, reprise fichier par fichier:', e.message);
    await fs.ensureDir(target).catch(() => {});
    for (const f of moved) {
      await fs.promises.rename(path.join(best.dir, f), path.join(target, f)).catch(() => {});
    }
    return null;
  }
  const present = new Set();
  for (const f of best.ok) if (wanted.has(f)) present.add(f);
  return present;
}

async function assertWebBundle(assetsDir) {
  const files = (await fs.readdir(assetsDir)).filter((f) => /^web\..*\.js$/i.test(f));
  if (!files.length) {
    throw new Error('INVALID_ASSET: No web.*.js after download — abort scrape');
  }
  let best = 0;
  for (const f of files) {
    const st = await fs.stat(path.join(assetsDir, f));
    best = Math.max(best, st.size);
    console.log(
      'web bundle:',
      f,
      Math.round(st.size / 1024) + 'KB',
      st.size < MIN_WEB_BYTES ? 'TOO_SMALL' : 'OK',
    );
  }
  if (best < MIN_WEB_BYTES) {
    throw new Error(
      'INVALID_ASSET: web.*.js too small (' +
        best +
        ' < ' +
        MIN_WEB_BYTES +
        ') — abort scrape',
    );
  }
}

async function downloadList(urls, assetsDir, force, opts = {}) {
  const fetchImpl = typeof opts.fetch === 'function' ? opts.fetch : fetch;
  // Chunks déjà repris en bloc (adoptPool) : aucune vérification disque.
  const present = opts.present instanceof Set ? opts.present : null;
  const onBody = typeof opts.onBody === 'function' ? opts.onBody : null;
  const jobs = [];
  const seenNames = new Set();
  for (const url of urls) {
    if (typeof url !== 'string' || !url.trim()) continue;
    let parsed;
    try {
      parsed = new URL(url, 'https://canary.discord.com/app');
    } catch {
      if (/\/assets\/[^?#]+\.(?:js|css)(?:[?#]|$)/i.test(url)) {
        throw new Error('INVALID_ASSET_URL: malformed asset URL');
      }
      continue;
    }
    if (!parsed.pathname.includes('/assets/') || !/\.(?:js|css)$/i.test(parsed.pathname)) continue;
    const approvedUrl = normalizeAssetUrl(url);
    if (!approvedUrl) {
      throw new Error('INVALID_ASSET_URL: unapproved asset host or scheme');
    }
    const name = path.basename(new URL(approvedUrl).pathname);
    // Deux URLs avec le même nom de fichier écrivaient le même .part en
    // parallèle (corruption possible) : on ne garde que la première.
    if (seenNames.has(name)) continue;
    seenNames.add(name);
    jobs.push({ url: approvedUrl, name });
  }

  let n = 0;
  let skip = 0;
  let fail = 0;
  let retried = 0;
  let http429 = 0;
  let http5xx = 0;
  let pooledHits = 0;
  let i = 0;

  async function downloadOne(job) {
    if (!force && present && present.has(job.name)) {
      skip++;
      pooledHits++;
      return true;
    }
    const fp = path.join(assetsDir, job.name);
    // Suffixe unique : deux téléchargements concurrents (locale + chunks,
    // deux appels de downloadList) ne peuvent plus écrire le même .part.
    const part =
      fp + '.part.' + process.pid + '.' + Math.random().toString(36).slice(2, 8);

    if (!force && (await fs.pathExists(fp))) {
      const st = await fs.stat(fp);
      const cacheLimit = /\bweb\./i.test(job.name) ? MAX_WEB_BYTES : MAX_ASSET_BYTES;
      if (st.size > 64 && st.size <= cacheLimit) {
        try {
          const fd = await fs.promises.open(fp, 'r');
          const headBuf = Buffer.alloc(80);
          try {
            await fd.read(headBuf, 0, 80, 0);
          } finally {
            await fd.close();
          }
          if (looksLikeHtml(headBuf)) {
            // cache HTML corrompu (JS ou CSS) — re-télécharger
          } else if (await hasValidIntegrity(fp)) {
            skip++;
            return true;
          }
        } catch {
          // Cache incomplet/non lisible : re-télécharger plutôt que l’acquitter.
        }
      }
    }

    if (!force && (await takeFromPool(assetsDir, job.name, fp))) {
      skip++;
      pooledHits++;
      return true;
    }

    let lastErr = null;
    // Pas d'attente après la dernière tentative (temps perdu pour rien).
    const pause = (attempt, ms) => (attempt < DOWNLOAD_RETRIES - 1 ? sleep(ms) : null);
    for (let attempt = 0; attempt < DOWNLOAD_RETRIES; attempt++) {
      try {
        if (attempt > 0) retried++;
        const res = await fetchAssetResponse(fetchImpl, job.url, {
          headers: {
            'User-Agent': DEFAULT_UA,
            Accept: '*/*',
            // web.js (~14 Mo) non compressé : le CDN compresse à la volée et
            // c'est lui le goulot (mesuré : 428 ms en gzip, 77 ms en direct ;
            // absent du cache : ~1 160 ms contre ~850 ms). Une nouvelle
            // tentative revient à la version compressée (réseau lent).
            ...(attempt === 0 && /^web\./i.test(job.name) ? { 'Accept-Encoding': 'identity' } : {}),
          },
          timeout: attemptTimeoutMs(attempt),
          // Nouvelle tentative = connexion NEUVE : une connexion réutilisée que
          // le CDN vient de fermer échouait plusieurs fois de suite.
          ...(attempt === 0 ? { agent: pickAgent } : {}),
        });
        if (res.status === 429) {
          http429++;
          destroyBody(res);
          const ra = retryAfterMs(res.headers.get('retry-after'));
          if (ra > 60_000) {
            lastErr = 'HTTP 429 Retry-After exceeds retry budget';
            break;
          }
          const wait = ra > 0 ? ra : Math.min(30_000, 500 * 2 ** attempt);
          console.warn('DL 429', job.name, 'wait', wait + 'ms');
          await pause(attempt, wait);
          lastErr = 'HTTP 429';
          continue;
        }
        if (res.status >= 500 || res.status === 408 || res.status === 425) {
          http5xx++;
          destroyBody(res);
          const wait = Math.min(20_000, 400 * 2 ** attempt);
          console.warn('DL 5xx', job.name, res.status, 'wait', wait + 'ms');
          await pause(attempt, wait);
          lastErr = 'HTTP ' + res.status;
          continue;
        }
        if (res.status === 206) {
          lastErr = 'unexpected HTTP 206 partial content';
          destroyBody(res);
          break;
        }
        if (!res.ok) {
          lastErr = 'HTTP ' + res.status;
          destroyBody(res);
          if (res.status === 404 || res.status === 403) break;
          await pause(attempt, 300 * 2 ** attempt);
          continue;
        }
        const maxBytes = /\bweb\./i.test(job.name)
          ? MAX_WEB_BYTES
          : MAX_ASSET_BYTES;
        const buf = await readBodyWithLimit(res, maxBytes);
        if (!buf || buf.length < 16) {
          lastErr = 'empty body';
          await pause(attempt, 200 * 2 ** attempt);
          continue;
        }
        if (job.name.endsWith('.js') && buf.length < 64) {
          lastErr = 'js too small (' + buf.length + 'B)';
          await pause(attempt, 200 * 2 ** attempt);
          continue;
        }
        // Un CSS remplacé par une page HTML cassait l'extraction en silence.
        if (looksLikeHtml(buf)) {
          lastErr = 'HTML instead of asset';
          break;
        }
        await fs.writeFile(part, buf);
        await fs.move(part, fp, { overwrite: true });
        try {
          await writeIntegrity(fp, buf);
        } catch (error) {
          await fs.remove(fp).catch(() => {});
          await fs.remove(integrityPath(fp)).catch(() => {});
          throw error;
        }
        if (onBody) onBody(job.name, buf);
        n++;
        if (n <= 8 || n % 500 === 0) {
          console.log(
            'DL',
            n + '/' + jobs.length,
            job.name,
            Math.round(buf.length / 1024) + 'KB',
          );
        }
        return true;
      } catch (e) {
        lastErr = e.message;
        if (e && e.code === 'UNSAFE_ASSET_REDIRECT') break;
        // Coupure réseau : la 1re reprise est immédiate (mesuré en production :
        // 22 coupures sur les locales d'un build → +4 s d'attentes cumulées).
        await pause(attempt, attempt === 0 ? 25 : Math.min(15_000, 400 * 2 ** (attempt - 1)));
      }
    }
    fail++;
    try {
      if (await fs.pathExists(part)) await fs.remove(part);
    } catch {}
    if (fail <= 12) console.warn('DL fail', job.name, lastErr);
    return false;
  }

  async function worker() {
    while (i < jobs.length) {
      const job = jobs[i++];
      await downloadOne(job);
    }
  }

  const workers = [];
  const conc = Math.max(1, Math.min(DOWNLOAD_CONCURRENCY, jobs.length || 1));
  for (let w = 0; w < conc; w++) workers.push(worker());
  await Promise.all(workers);

  stats.jobs += jobs.length;
  stats.downloaded += n;
  stats.skipped += skip;
  stats.failed += fail;
  stats.retried += retried;
  stats.http429 += http429;
  stats.http5xx += http5xx;

  console.log(
    'Downloaded',
    n,
    'skipped',
    skip,
    'failed',
    fail,
    'retried',
    retried,
    '429',
    http429,
    '5xx',
    http5xx,
    'jobs',
    jobs.length,
    ...(pooledHits ? ['pooled', pooledHits] : []),
  );

  if (jobs.length > 0) {
    const okRatio = (n + skip) / jobs.length;
    // Avec 1–4 fichiers, un seul échec peut enlever une locale ou un chunk
    // essentiel tout en passant un seuil de ratio configuré trop bas.
    const smallBatchFailed = jobs.length < 5 && fail > 0;
    if (smallBatchFailed || okRatio < MIN_DOWNLOAD_SUCCESS_RATIO) {
      throw new Error(
        'EXTRACTION_ERROR: download success ratio ' +
          okRatio.toFixed(2) +
          ' < ' +
          MIN_DOWNLOAD_SUCCESS_RATIO +
          ' (failed ' +
          fail +
          '/' +
          jobs.length +
          ')',
      );
    }
  }
}

module.exports = {
  downloadList,
  assertWebBundle,
  clearAssetsDir,
  isImmutableName,
  poolDirFor,
  prewarmDirFor,
  takeFromPool,
  adoptPool,
  attemptTimeoutMs,
  pickAgent,
  readBodyWithLimit,
  looksLikeHtml,
  sha256,
  integrityPath,
  integrityRecord,
  parseIntegrity,
  MAX_ASSET_BYTES,
  getDownloadStats,
  resetDownloadStats,
  retryAfterMs,
  DOWNLOAD_CONCURRENCY,
};
