'use strict';
/**
 * Vérifie qu'une URL d'image sera réellement affichable par Discord
 * (2xx + content-type png/jpeg/gif/webp). Évite l'icône « image cassée »
 * dans les media galleries (SVG, 404, XML d'erreur CDN…).
 */
const fetch = require('node-fetch');

const RENDERABLE = /^image\/(png|jpe?g|gif|webp)\b/i;
const BAD_EXT = /\.(svg|svgz|ico|avif|tiff?|bmp)(\?|#|$)/i;

function looksRenderable(url) {
  if (typeof url !== 'string') return false;
  const u = url.trim();
  if (!/^https?:\/\//i.test(u)) return false;
  if (BAD_EXT.test(u)) return false;
  if (/^data:/i.test(u)) return false;
  return true;
}

// Cache borné : en run long, des milliers d'URLs distinctes (blogs, quêtes)
// faisaient grossir la Map sans limite. FIFO simple, l'ordre d'insertion
// suffit (les URL revues sont re-mises en fin de file).
const CACHE_MAX = 500;
const cache = new Map();

function cacheSet(url, value) {
  if (cache.has(url)) cache.delete(url);
  cache.set(url, value);
  while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
}

async function probe(url, method, timeout) {
  const headers = { 'user-agent': 'Mozilla/5.0 (discord-canary-scraper)' };
  if (method === 'GET') headers.range = 'bytes=0-0';
  const res = await fetch(url, { method, headers, timeout, redirect: 'follow' });
  try {
    // Ferme aussi le corps d'un HEAD inattendu : sans cela la socket reste
    // ouverte jusqu'au timeout de l'agent.
    if (res.body && typeof res.body.destroy === 'function') res.body.destroy();
  } catch (_) {}
  return { ok: res.ok || res.status === 206, type: res.headers.get('content-type') || '' };
}

async function isRenderableImage(url, { timeout = 8000 } = {}) {
  if (!looksRenderable(url)) return false;
  if (cache.has(url)) return cache.get(url);
  let ok;
  try {
    let r = await probe(url, 'HEAD', timeout);
    if (!r.ok || !r.type) r = await probe(url, 'GET', timeout);
    ok = r.ok && RENDERABLE.test(r.type);
  } catch (_) {
    // Erreur réseau / timeout : transitoire → pas de mise en cache (sinon une
    // image valide resterait refusée pour toute la durée du processus).
    return false;
  }
  cacheSet(url, ok);
  return ok;
}

/** Première URL affichable parmi les candidates (ordre conservé), sinon null. */
async function firstRenderableImage(urls, opts) {
  const seen = new Set();
  for (const u of urls || []) {
    if (!u || seen.has(u)) continue;
    seen.add(u);
    if (await isRenderableImage(u, opts)) return u;
  }
  return null;
}

module.exports = { isRenderableImage, firstRenderableImage, looksRenderable, _cache: cache };
