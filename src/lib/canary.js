/**
 * Discord Canary build scraper.
 * Fetches the canary.discord.com/app HTML, parses GLOBAL_ENV metadata
 * (BUILD_NUMBER, VERSION_HASH, etc.), and extracts all JS/CSS asset URLs.
 * Assets are prioritized so web.* bundles are fetched first.
 */
const fetch = require('node-fetch');
const { DEFAULT_UA, sleep, envNumber } = require('./utils');
const { normalizeAssetUrl } = require('./asset_url');
const { readResponseBody, MAX_RESPONSE_BODY_BYTES, extractRetryAfterMs } = require('./http');
const { pickAgent } = require('./download');

const CANARY_APP = 'https://canary.discord.com/app';
const HTML_ATTEMPTS = envNumber('CANARY_HTML_ATTEMPTS', 3, { min: 1, max: 10, int: true });
const HTML_TIMEOUT_MS = envNumber('CANARY_HTML_TIMEOUT_MS', 20000, { min: 1000 });
const CANARY_MAX_RETRY_AFTER_MS = envNumber('CANARY_MAX_RETRY_AFTER_MS', 120000, { min: 0 });

/**
 * Fetch the Discord Canary web app HTML and extract build metadata + asset URLs.
 *
 * @returns {Promise<{buildNumber:string,versionHash:string|null,releaseChannel:string,apiEndpoint:string|null,webappEndpoint:string|null,assets:string[],cssAssets:string[],globalEnv:object,scrapedAt:string}>}
 * @throws {Error} if BUILD_NUMBER is missing or invalid, or if no JS assets found
 */
async function fetchBuild(opts = {}) {
  const attempts = Number.isInteger(opts.attempts) && opts.attempts > 0 ? opts.attempts : HTML_ATTEMPTS;
  const html = await fetchAppHtml(attempts, opts.fetch || fetch);
  const log = opts.quiet ? () => {} : console.log;
  log('HTML length:', html.length);

  const env = parseGlobalEnv(html);
  const { js, css } = extractAssetUrls(html);
  const assets = prioritizeAssets(js);

  log(
    'BUILD_NUMBER:',
    env.BUILD_NUMBER,
    '| js:',
    assets.length,
    '| css:',
    css.length,
    '| web:',
    assets.filter((u) => /\/web\./i.test(u)).length,
  );

  // BUILD_NUMBER is mandatory — never continue as "unknown".
  if (!env.BUILD_NUMBER || !/^\d{4,12}$/.test(String(env.BUILD_NUMBER))) {
    throw new Error(
      'BUILD_NUMBER_MISSING: could not parse a valid Discord Canary BUILD_NUMBER from HTML — abort scrape',
    );
  }
  if (!assets.length) {
    throw new Error('NO_JS_ASSETS: HTML listed zero /assets/ JS files — abort scrape');
  }

  return {
    buildNumber: String(env.BUILD_NUMBER),
    versionHash: env.VERSION_HASH || null,
    releaseChannel: env.RELEASE_CHANNEL || 'canary',
    apiEndpoint: env.API_ENDPOINT || null,
    webappEndpoint: env.WEBAPP_ENDPOINT || null,
    assets,
    cssAssets: css,
    globalEnv: env,
    scrapedAt: new Date().toISOString(),
  };
}

/**
 * HTML de l'app avec retries : une erreur réseau / 5xx / page incomplète
 * passagère faisait échouer tout le run (build annoncé 5 min plus tard).
 */
async function fetchAppHtml(attempts = HTML_ATTEMPTS, fetchImpl = fetch, deps = {}) {
  const sleepImpl = typeof deps.sleep === 'function' ? deps.sleep : sleep;
  const maxRetryAfterMs = Number.isFinite(Number(deps.maxRetryAfterMs))
    ? Math.max(0, Number(deps.maxRetryAfterMs))
    : CANARY_MAX_RETRY_AFTER_MS;
  let lastErr = null;
  for (let i = 0; i < attempts; i++) {
    try {
      // cache-buster : évite un HIT Cloudflare périmé juste après un déploiement
      const res = await fetchImpl(CANARY_APP + '?_=' + Date.now(), {
        headers: {
          'User-Agent': DEFAULT_UA,
          Accept: 'text/html,application/xhtml+xml',
          'Cache-Control': 'no-cache',
        },
        timeout: HTML_TIMEOUT_MS,
        // Connexion gardée ouverte : web.js et les chunks la réutilisent juste
        // après. Une nouvelle tentative part d'une connexion neuve.
        ...(i === 0 ? { agent: pickAgent } : {}),
      });
      if (res.ok) {
        // Plafond partagé de 5 MiB; le lecteur détruit le flux si la limite
        // est dépassée, plutôt que d'accumuler une page d'app arbitrairement grande.
        const html = await readResponseBody(res, { maxBytes: MAX_RESPONSE_BODY_BYTES });
        if (isCompleteAppHtml(html) || i + 1 >= attempts) return html;
        lastErr = new Error('canary app HTML sans BUILD_NUMBER (' + html.length + ' octets)');
      } else {
        lastErr = new Error('canary app HTTP ' + res.status);
        const retryAfterMs = extractRetryAfterMs(res);
        // Libère le flux sans accumuler un corps d'erreur illimité.
        try { await readResponseBody(res, { maxBytes: 64 * 1024 }); } catch {}
        // 4xx (hors 429) : inutile de marteler, l'erreur est permanente.
        if (res.status >= 400 && res.status < 500 && res.status !== 429) break;
        if (retryAfterMs > maxRetryAfterMs) {
          lastErr = new Error(`canary app Retry-After ${Math.ceil(retryAfterMs / 1000)}s exceeds budget ${Math.ceil(maxRetryAfterMs / 1000)}s`);
          lastErr.retryAfterTooLong = true;
          break;
        }
        if (retryAfterMs > 0) {
          lastErr.retryAfterMs = retryAfterMs;
        }
      }
    } catch (e) {
      lastErr = e;
    }
    if (i + 1 < attempts) {
      console.warn(`fetchBuild retry ${i + 1}/${attempts - 1}:`, String(lastErr && lastErr.message).slice(0, 160));
      const base = 800 * (i + 1) * (i + 1);
      const jitter = Math.floor(Math.random() * 250);
      await sleepImpl((lastErr && lastErr.retryAfterMs) || base + jitter);
    }
  }
  throw lastErr || new Error('canary app fetch failed');
}

/**
 * La page est-elle la vraie app (et non un interstitiel Cloudflare) ?
 *
 * Cloudflare injecte son script de télémétrie `/cdn-cgi/challenge-platform/
 * scripts/jsd/main.js` dans TOUTES les pages servies normalement : le chercher
 * classait chaque réponse valide comme « challenge » → 2 retries inutiles
 * (~4,5 s perdues à CHAQUE run, avant toute détection). On se fie donc au
 * contenu : un BUILD_NUMBER numérique réellement parsable, et aucun marqueur
 * propre à un interstitiel (titre « Just a moment... », _cf_chl_opt, cf-challenge).
 */
function isCompleteAppHtml(html) {
  const s = String(html || '');
  if (!/BUILD_NUMBER/.test(s)) return false;
  if (/cf-challenge|Just a moment\.\.\.|_cf_chl_opt|challenge-error-text/i.test(s)) return false;
  const bn = parseGlobalEnv(s).BUILD_NUMBER;
  return !!bn && /^\d{4,12}$/.test(String(bn));
}

/**
 * Parse Discord's GLOBAL_ENV object from the HTML to extract build metadata.
 * Tries quoted, unquoted, and window.GLOBAL_ENV block patterns.
 * @param {string} html - raw HTML from canary.discord.com/app
 * @returns {object} parsed environment keys
 */
function parseGlobalEnv(html) {
  const out = {};
  const keys = [
    'BUILD_NUMBER',
    'VERSION_HASH',
    'RELEASE_CHANNEL',
    'API_ENDPOINT',
    'WEBAPP_ENDPOINT',
    'CDN_HOST',
    'ASSET_ENDPOINT',
    'MEDIA_PROXY_ENDPOINT',
    'WIDGET_ENDPOINT',
    'INVITE_HOST',
    'GUILD_TEMPLATE_HOST',
    'GIFT_CODE_HOST',
    'MARKETING_ENDPOINT',
    'NETWORKING_ENDPOINT',
    'REMOTE_AUTH_ENDPOINT',
    'SENTRY_TAGS',
  ];
  for (const k of keys) {
    const re = new RegExp('"' + k + '"\\s*:\\s*"([^"]*)"');
    const m = html.match(re);
    if (m) out[k] = m[1];
  }
  // BUILD_NUMBER sometimes unquoted numeric (4–12 digits)
  if (!out.BUILD_NUMBER) {
    const m = html.match(/"BUILD_NUMBER"\s*:\s*"?(\d{4,12})"?/);
    if (m) out.BUILD_NUMBER = m[1];
  }
  if (!out.BUILD_NUMBER) {
    const m = html.match(/BUILD_NUMBER['"]?\s*[:=]\s*['"]?(\d{4,12})/);
    if (m) out.BUILD_NUMBER = m[1];
  }
  if (!out.BUILD_NUMBER) {
    const m = html.match(/window\.GLOBAL_ENV\s*=\s*\{([\s\S]{0,4000}?)\}/);
    if (m) {
      const block = m[1];
      const bm = block.match(/BUILD_NUMBER['"]?\s*:\s*['"]?(\d{4,12})/);
      if (bm) out.BUILD_NUMBER = bm[1];
    }
  }
  return out;
}

/**
 * Extract all JS and CSS asset URLs from the Discord Canary HTML.
 * Chemin rapide : tous les attributs src/href entre guillemets (~1 ms). Le DOM
 * complet (cheerio, ~50 ms par page, jusqu'à 4 pages par build) ne sert que si
 * la page mentionne un asset que ce chemin n'a pas vu.
 * @param {string} html - raw HTML
 * @returns {{js:string[],css:string[]}} arrays of absolute asset URLs
 */
function extractAssetUrls(html) {
  const js = new Set();
  const css = new Set();

  const add = (href) => {
    if (!href || typeof href !== 'string') return;
    const raw = href.trim();
    if (!raw.includes('/assets/')) return;
    const abs = normalizeAssetUrl(raw, CANARY_APP);
    if (!abs) return;
    const { pathname } = new URL(abs);
    if (/\.js$/i.test(pathname)) js.add(abs);
    else if (/\.css$/i.test(pathname)) css.add(abs);
  };

  // Query/fragment éventuels inclus dans la capture (nettoyés par add()).
  const reSrc = /(?:src|href)=["']([^"']*\/assets\/[^"']+\.(?:js|css)(?:[?#][^"']*)?)["']/gi;
  const quoted = new Set();
  let m;
  while ((m = reSrc.exec(html))) {
    quoted.add(assetBaseName(m[1]));
    add(m[1]);
  }

  // Un asset cité ailleurs (attribut sans guillemets, entités…) → DOM complet.
  const reAny = /\/assets\/[^"'\s<>)\\]+?\.(?:js|css)\b/gi;
  let unseen = !js.size;
  while (!unseen && (m = reAny.exec(html))) unseen = !quoted.has(assetBaseName(m[0]));
  if (unseen) {
    const $ = require('cheerio').load(html);
    $('script[src]').each((_, el) => add($(el).attr('src')));
    // rel peut contenir plusieurs jetons ("stylesheet preload") et Discord
    // précharge parfois les CSS via <link rel="preload" as="style">.
    $('link[href]').each((_, el) => {
      const rel = String($(el).attr('rel') || '').toLowerCase();
      const as = String($(el).attr('as') || '').toLowerCase();
      if (/(^|\s)stylesheet(\s|$)/.test(rel) || (/(^|\s)preload(\s|$)/.test(rel) && as === 'style')) {
        add($(el).attr('href'));
      }
    });
  }

  return { js: [...js], css: [...css] };
}

/** Nom de fichier d'une URL d'asset, sans query ni fragment. */
function assetBaseName(url) {
  const clean = String(url).split(/[?#]/)[0];
  return clean.slice(clean.lastIndexOf('/') + 1);
}

/**
 * Sort assets by priority: web.* bundles first, then other JS, then sentry.
 * @param {string[]} assets - asset URLs
 * @returns {string[]} sorted assets
 */
function prioritizeAssets(assets) {
  return [...assets].sort((a, b) => score(b) - score(a));
}

/** Priority score for an asset URL (higher = more important). */
function score(url) {
  const u = String(url).toLowerCase();
  if (/\/web\./.test(u)) return 100;
  if (/\/sentry\./.test(u)) return 10;
  return 50;
}

module.exports = {
  isCompleteAppHtml,
  fetchBuild,
  fetchAppHtml,
  extractAssetUrls,
  prioritizeAssets,
  parseGlobalEnv,
  CANARY_APP,
};
