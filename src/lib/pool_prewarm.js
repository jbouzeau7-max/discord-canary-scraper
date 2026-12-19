'use strict';
/**
 * Pré-chauffage du pool de chunks immuables pendant que le watcher attend.
 *
 * Mesuré en production (38 watchers, 78 builds) : le PREMIER nouveau build de
 * chaque runner re-téléchargeait ~6 970 chunks (pool vide sur un runner neuf)
 * → 12–14,6 s jusqu'à la notification au lieu de ~6 s. Le watcher, lui, passe
 * l'essentiel de son temps à attendre : on y télécharge les chunks du dernier
 * build connu (data/chunk_manifest.json, versionné) vers `assets.prewarm/`.
 * Au build suivant, download.js#takeFromPool les reprend (intégrité sha256
 * vérifiée) : seuls les chunks réellement nouveaux partent sur le réseau.
 *
 * Sûreté :
 *  - dossier SÉPARÉ de assets/ et assets.pool/ : aucune course avec
 *    clearAssetsDir() du scrape (un chunk ne peut jamais apparaître dans
 *    assets/ après le nettoyage → jamais de chunk périmé scanné) ;
 *  - sidecar .sha256 écrit AVANT le renommage du fichier : un fichier visible
 *    a toujours son empreinte (sinon takeFromPool le rejette simplement) ;
 *  - empreinte comparée au préfixe sha256 du manifeste quand il existe ;
 *  - interruption immédiate (AbortSignal) dès qu'un scrape démarre, pour ne
 *    jamais lui voler de bande passante.
 */
const fs = require('fs-extra');
const path = require('path');
const nodeFetch = require('node-fetch');
const { DEFAULT_UA } = require('./utils');
const {
  isImmutableName,
  poolDirFor,
  prewarmDirFor,
  readBodyWithLimit,
  looksLikeHtml,
  sha256,
  integrityPath,
  integrityRecord,
  MAX_ASSET_BYTES,
} = require('./download');

const ASSET_BASE = 'https://canary.discord.com/assets/';

/** Noms d'assets immuables listés par le manifeste (ordre conservé, sans doublon). */
function manifestTargets(manifest) {
  const chunks = manifest && manifest.chunks && typeof manifest.chunks === 'object' ? manifest.chunks : {};
  const out = [];
  const seen = new Set();
  for (const entry of Object.values(chunks)) {
    const name = entry && typeof entry.original === 'string' ? path.basename(entry.original) : '';
    if (!name || name !== entry.original || seen.has(name) || !isImmutableName(name)) continue;
    if (!/\.js$/i.test(name)) continue;
    const size = Number(entry.size);
    if (Number.isFinite(size) && size > MAX_ASSET_BYTES) continue;
    seen.add(name);
    const prefix = typeof entry.sha256 === 'string' && /^[a-f0-9]{8,64}$/i.test(entry.sha256)
      ? entry.sha256.toLowerCase()
      : null;
    out.push({ name, sha256Prefix: prefix });
  }
  return out;
}

/**
 * @param {object} opts
 * @param {string} opts.assetsDir
 * @param {string} [opts.manifestFile]
 * @param {object} [opts.manifest]   manifeste déjà chargé (tests)
 * @param {Function} [opts.fetch]
 * @param {AbortSignal} [opts.signal]
 * @param {number} [opts.concurrency]  défaut 32 (env PREWARM_CONCURRENCY)
 * @param {number} [opts.timeoutMs]
 * @returns {Promise<{targets:number, downloaded:number, present:number, failed:number, rejected:number, aborted:boolean, bytes:number, ms:number}>}
 */
async function prewarmPool(opts = {}) {
  const t0 = Date.now();
  const assetsDir = opts.assetsDir;
  const fetchImpl = typeof opts.fetch === 'function' ? opts.fetch : nodeFetch;
  const signal = opts.signal || null;
  // 32 comme le scrape : il est interrompu dès qu'un scrape démarre, donc ne
  // lui vole jamais de bande passante. Mesuré à 12 : 3 130 chunks sur 7 084
  // avant le premier build d'un run → 3 900 re-téléchargés pendant le scrape.
  const concurrency = Math.max(1, Math.min(64, Number(opts.concurrency) || Number(process.env.PREWARM_CONCURRENCY) || 32));
  const timeoutMs = Math.max(1000, Number(opts.timeoutMs) || 30000);
  const stats = { targets: 0, downloaded: 0, present: 0, failed: 0, rejected: 0, aborted: false, bytes: 0, ms: 0 };
  if (!assetsDir) throw new Error('prewarmPool: assetsDir requis');

  let manifest = opts.manifest;
  if (!manifest) {
    try {
      manifest = await fs.readJson(opts.manifestFile);
    } catch {
      stats.ms = Date.now() - t0;
      return stats;
    }
  }
  const targets = manifestTargets(manifest);
  stats.targets = targets.length;
  const outDir = prewarmDirFor(assetsDir);
  await fs.ensureDir(outDir);
  const poolDir = poolDirFor(assetsDir);
  const isAborted = () => Boolean(signal && signal.aborted);

  async function one({ name, sha256Prefix }) {
    if (isAborted()) return;
    // Déjà disponible pour le prochain scrape : rien à faire.
    for (const dir of [path.resolve(assetsDir), poolDir, outDir]) {
      if (await fs.pathExists(path.join(dir, name))) {
        stats.present++;
        return;
      }
    }
    let res;
    try {
      res = await fetchImpl(ASSET_BASE + name, {
        headers: { 'User-Agent': DEFAULT_UA, Accept: '*/*' },
        timeout: timeoutMs,
        ...(signal ? { signal } : {}),
      });
    } catch {
      if (!isAborted()) stats.failed++;
      return;
    }
    if (!res || !res.ok) {
      try { if (res && res.body && typeof res.body.destroy === 'function') res.body.destroy(); } catch {}
      if (!isAborted()) stats.failed++;
      return;
    }
    let body;
    try {
      body = await readBodyWithLimit(res, MAX_ASSET_BYTES);
    } catch {
      if (!isAborted()) stats.failed++;
      return;
    }
    if (isAborted()) return;
    const digest = sha256(body);
    if (body.length <= 64 || looksLikeHtml(body) || (sha256Prefix && !digest.startsWith(sha256Prefix))) {
      stats.rejected++;
      return;
    }
    const fp = path.join(outDir, name);
    const tag = '.part.' + process.pid + '.' + Math.random().toString(36).slice(2, 8);
    try {
      await fs.writeFile(integrityPath(fp) + tag, integrityRecord(digest, body.length));
      await fs.move(integrityPath(fp) + tag, integrityPath(fp), { overwrite: true });
      await fs.writeFile(fp + tag, body);
      await fs.move(fp + tag, fp, { overwrite: true });
      stats.downloaded++;
      stats.bytes += body.length;
    } catch {
      stats.failed++;
      await fs.remove(fp + tag).catch(() => {});
      await fs.remove(integrityPath(fp) + tag).catch(() => {});
    }
  }

  let next = 0;
  async function worker() {
    while (next < targets.length && !isAborted()) {
      const job = targets[next++];
      await one(job);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, targets.length || 1) }, worker));
  stats.aborted = isAborted();
  stats.ms = Date.now() - t0;
  return stats;
}

/**
 * Lance le pré-chauffage en arrière-plan.
 * @returns {{done: Promise<object>, stop: () => Promise<object>}}
 *   stop() interrompt les requêtes en cours et attend la fin (jamais de rejet).
 */
function startPrewarm(opts = {}) {
  const controller = new AbortController();
  const done = prewarmPool({ ...opts, signal: controller.signal }).catch((e) => ({
    error: String((e && e.message) || e),
  }));
  return {
    done,
    stop: async () => {
      controller.abort();
      return done;
    },
  };
}

module.exports = { prewarmPool, startPrewarm, manifestTargets, ASSET_BASE };
