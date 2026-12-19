/**
 * Discord Mobile Version Tracker
 *
 * Tracks iOS (stable + beta) and Android (stable + beta + alpha) versions.
 *
 * Sources:
 *  - iOS stable: iTunes App Store lookup API
 *  - iOS beta: Discord OTA manifest (TestFlight track, if ahead of App Store)
 *  - Android stable: APKCombo / Google Play (or OTA if it matches)
 *  - Android beta: Aptoide versions page (lists track labels) / APKMirror
 *  - Android alpha: APKMirror (lists alpha track) / Aptoide
 *
 * The OTA manifest at https://discord.com/{platform}/{version}/manifest.json
 * also serves beta/alpha builds — the build number encodes the track
 * (MMM T NN PPPPPPPPP → T: 0=stable, 1=bêta, 2=alpha, 3=dev), so beta/alpha
 * are decoded directly from Discord's OTA. Aptoide/APKMirror are fallback labels.
 *
 * Build number format (from Discord Userdoccers):
 *   MMM T NN PPPPPPP
 *   346 0 13 00444005
 *   ^   ^   ^  ^
 *   |   |   |  patch/build
 *   |   |   minor version
 *   |   track (0=stable, 1=beta, 2=alpha, 3=dev)
 *   major version
 */

const fetch = require('node-fetch');
const fs = require('fs-extra');
const path = require('path');
const http = require('./lib/http');
const { sendWebhook, withComponentsUrl } = require('./lib/webhook');
const {
  IS_COMPONENTS_V2_FLAG,
  textDisplay,
  separator,
  linkButton,
  chunkIntoMessages,
} = require('./lib/components_v2');
const { writeJsonAtomic } = require('./lib/atomic');
const {
  isCloudflareBlocked,
  parseVersionTrackPairs,
  latestByTrack,
  parseTestFlightJoinPage,
} = require('./lib/mirror_parse');
const { DEFAULT_BOT_NAME: BOT_NAME, DEFAULT_MOBILE_AVATAR: BOT_AVATAR, DEFAULT_UA, trimRecent } = require('./lib/utils');

const DATA_DIR = process.env.MOBILE_VERSIONS_DATA_DIR
  ? path.resolve(process.env.MOBILE_VERSIONS_DATA_DIR)
  : path.join(__dirname, '..', 'data');
const STATE_FILE = path.join(DATA_DIR, 'mobile_versions.json');
const EXTERNAL_FILE = path.join(DATA_DIR, 'external_versions.json');
// Webhook UNIQUE pour les versions mobiles : la première var définie gagne.
// MOBILE_WEBHOOK_URL (salon dédié) → DISCORD_WEBHOOK_URL.
const WEBHOOK_CANDIDATES = [
  ['MOBILE_WEBHOOK_URL', process.env.MOBILE_WEBHOOK_URL],
  ['DISCORD_WEBHOOK_URL', process.env.DISCORD_WEBHOOK_URL],
];
const firstWebhook = WEBHOOK_CANDIDATES.find(([, v]) => v && String(v).trim());
const WEBHOOK_URL = firstWebhook ? String(firstWebhook[1]).trim() : null;
const WEBHOOK_SOURCE = firstWebhook ? firstWebhook[0] : null;

// ── PAUSE ─────────────────────────────────────────────
const PAUSED =
  process.env.MOBILE_VERSIONS_PAUSED === '1' ||
  process.env.MOBILE_VERSIONS_PAUSED === 'true';
// ──────────────────────────────────────────────────────

const IOS_APP_ID = '985746746';
const TESTFLIGHT_URL = 'https://testflight.apple.com/join/gdE4pRzI';
const PLAY_STORE_URL = 'https://play.google.com/store/apps/details?id=com.discord';
const APTOIDE_VERSIONS_URL = 'https://discord.bd.aptoide.com/versions';
const APKMIRROR_UPLOADS_URL = 'https://www.apkmirror.com/uploads/?appcategory=discord-chat-for-gamers';
// Sources HTTP sans navigateur pour les canaux bêta/alpha (voir plus bas).
const APTOIDE_API_URL =
  'https://ws75.aptoide.com/api/7/listAppVersions?package_name=com.discord&limit=50';
const APKMIRROR_FEED_URL = 'https://www.apkmirror.com/apk/discord-inc/discord-chat-for-gamers/feed/';
// Commits publics du datamining Android : leur titre inclut le build MMMTNN,
// qui permet de distinguer les tracks stable, beta et alpha.
const DATAMINE_COMMITS_URL =
  process.env.MOBILE_DATAMINE_COMMITS_URL ||
  'https://api.github.com/repos/Wumpus-Central/discord-mobile-datamining/commits?per_page=100';

// ── Version helpers ───────────────────────────────────

function parseVersion(v) {
  const parts = String(v)
    .split(/[^0-9]+/)
    .filter(Boolean)
    .map((x) => parseInt(x, 10) || 0);
  while (parts.length < 3) parts.push(0);
  return parts;
}

function cmpVersion(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x !== y) return x - y;
  }
  return 0;
}

function channelKey(c) {
  return `${c.platform}/${c.channel}`;
}

function versionFingerprint(c) {
  if (!c || !c.version) return null;
  return `${c.platform}|${c.channel}|${c.version}`;
}

// ── HTTP helpers ──────────────────────────────────────

// Implémentation de fetch remplaçable : les tests injectent une source
// déterministe sans toucher au réseau.
let fetchImpl = fetch;
function setFetchImpl(fn) {
  fetchImpl = typeof fn === 'function' ? fn : fetch;
}
function resetFetchImpl() {
  fetchImpl = fetch;
}

const HTTP_DEFAULTS = {
  timeoutMs: 15000,
  maxAttempts: 3,
  baseDelayMs: 400,
  maxDelayMs: 8000,
  maxRetryAfterMs: 30000,
  label: 'mobile',
};

/** GET texte avec retry (429/5xx/erreurs réseau) et plafond de body. */
async function fetchText(url, opts = {}) {
  const text = await http.fetchTextWithRetry(url, {
    ...HTTP_DEFAULTS,
    headers: { 'User-Agent': DEFAULT_UA, Accept: '*/*', ...(opts.headers || {}) },
    ...opts,
    fetch: fetchImpl,
  });
  if (text == null) throw new Error(`${url} → réponse non exploitable`);
  return text;
}

/** GET JSON avec retry ; rejette explicitement si le body n'est pas du JSON. */
async function fetchJson(url, opts = {}) {
  const value = await http.fetchJsonWithRetry(url, {
    ...HTTP_DEFAULTS,
    headers: { 'User-Agent': DEFAULT_UA, Accept: '*/*', ...(opts.headers || {}) },
    ...opts,
    fetch: fetchImpl,
  });
  if (value == null) throw new Error(`${url} → JSON invalide ou statut HTTP en erreur`);
  return value;
}

// ── iOS stable (App Store) ────────────────────────────

async function iosStable() {
  const data = await fetchJson(
    `https://itunes.apple.com/lookup?id=${IOS_APP_ID}&country=us`,
  );
  const r = data.results?.[0];
  if (!r) throw new Error('iTunes: no result');
  if (!/^\d{1,4}(\.\d{1,4}){0,3}$/.test(String(r.version || ''))) {
    throw new Error(`iTunes: version invalide (${String(r.version).slice(0, 40)})`);
  }
  return {
    platform: 'ios',
    channel: 'stable',
    version: r.version,
    build: null,
    size: r.fileSizeBytes ? (Math.round((Number(r.fileSizeBytes) / 1048576) * 10) / 10) + ' MB' : null,
    requires: r.minimumOsVersion ? 'iOS ' + r.minimumOsVersion + '+' : null,
    artwork: r.artworkUrl512 || r.artworkUrl100 || null,
    releaseDate: r.currentVersionReleaseDate || null,
    releaseNotes: (r.releaseNotes || '').slice(0, 400) || null,
    storeUrl: r.trackViewUrl || `https://apps.apple.com/app/id${IOS_APP_ID}`,
    source: 'itunes_lookup',
    available: true,
  };
}

// ── OTA manifest probing ──────────────────────────────

const OTA_FALLBACK_MAJOR = 346;

/** Ne garde que des majeures plausibles (trois chiffres, 100–999). */
function normalizeOtaCenters(input) {
  const list = Array.isArray(input) ? input : [input];
  const out = [];
  for (const raw of list) {
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 100 && n <= 999) out.push(Math.floor(n));
  }
  return [...new Set(out)];
}

/**
 * Majeures autour desquelles sonder les manifestes OTA.
 *
 * Avant, la sonde était centrée sur la version du store iOS, ou sur 346 si
 * iTunes échouait : une panne iTunes faisait alors sonder une plage périmée et
 * les versions OTA (donc bêta/alpha Android) disparaissaient du run. On prend
 * maintenant aussi les majeures de l'état précédent et une surcharge d'env.
 */
function otaCenterMajors({ storeVersion = null, previous = null, env = process.env } = {}) {
  const centers = [];
  const push = (value) => {
    if (!value) return;
    const major = parseVersion(value)[0];
    if (Number.isFinite(major) && major >= 100 && major <= 999) centers.push(major);
  };
  push(storeVersion);
  for (const channel of previous?.channels || []) push(channel?.version);
  for (const platform of ['ios', 'android']) {
    for (const entry of previous?.otaIndex?.[platform] || []) push(entry?.version);
  }
  const override = Number(env?.MOBILE_OTA_CENTER_MAJOR);
  if (Number.isFinite(override) && override >= 100 && override <= 999) {
    centers.push(Math.floor(override));
  }
  if (!centers.length) centers.push(OTA_FALLBACK_MAJOR);
  return [...new Set(centers)].sort((a, b) => b - a).slice(0, 4);
}

/**
 * Sonde les manifestes OTA de Discord.
 *
 * @param {'ios'|'android'} platform
 * @param {number|number[]} centerMajors majeure(s) autour desquelles chercher
 * @param {object} [opts]
 * @param {number} [opts.maxDurationMs=180000] budget temps de la sonde
 * @param {number} [opts.maxRequests=2000] budget de requêtes
 * @param {number} [opts.batchSize=8] requêtes simultanées
 * @param {string} [opts.urlTemplate] modèle d'URL (tests)
 */
async function probeOta(platform, centerMajors, opts = {}) {
  const centers = normalizeOtaCenters(centerMajors);
  if (!centers.length) centers.push(OTA_FALLBACK_MAJOR);
  const maxDurationMs = Number.isFinite(opts.maxDurationMs) ? Math.max(0, opts.maxDurationMs) : 180000;
  // Budget volontairement large : un manifeste absent coûte un 404 de quelques
  // octets (~5 ms), et 600 requêtes ne couvraient pas quatre centres Android
  // (31 mineures × ~20 majeures), d'où des « résultats partiels ». Le vrai
  // garde-fou reste le budget temps (180 s par défaut).
  const maxRequests = Number.isFinite(opts.maxRequests) ? Math.max(1, Math.floor(opts.maxRequests)) : 2000;
  const batchSize = Number.isFinite(opts.batchSize) ? Math.max(1, Math.floor(opts.batchSize)) : 8;
  const urlTemplate = opts.urlTemplate || `https://discord.com/${platform}/{version}/manifest.json`;
  const deadline = Date.now() + maxDurationMs;

  const groups = centers.map((center) => {
    const majors = [];
    for (let major = center + 3; major >= Math.max(180, center - 12); major--) majors.push(major);
    return { center, majors };
  });

  const minors =
    platform === 'android'
      ? Array.from({ length: 31 }, (_, i) => i)
      : Array.from({ length: 21 }, (_, i) => i);

  const found = [];
  const seen = new Set();
  // Une même majeure apparaît dans plusieurs plages (store, état précédent,
  // index OTA). Sans ce filtre, chaque centre re-sondait les mêmes
  // (majeure, mineure) : avec quatre centres, le budget de 600 requêtes
  // s'épuisait après ~30 % de la couverture et la sonde rendait des
  // « résultats partiels ». On ne sonde chaque majeure qu'une fois.
  const scannedMajors = new Set();
  let requests = 0;
  let budgetWarned = false;

  const budgetReached = () => {
    if (requests >= maxRequests || Date.now() >= deadline) {
      if (!budgetWarned) {
        console.warn(
          `OTA ${platform}: budget atteint (${requests} requêtes, ${Math.round(maxDurationMs / 1000)}s) — résultats partiels: ${found.length}`,
        );
        budgetWarned = true;
      }
      return true;
    }
    return false;
  };

  for (const group of groups) {
    let groupHits = 0;
    let emptyMajors = 0;

    for (const major of group.majors) {
      if (scannedMajors.has(major)) continue;
      scannedMajors.add(major);
      let hits = 0;

      for (let i = 0; i < minors.length; i += batchSize) {
        if (budgetReached()) {
          found.sort((a, b) => cmpVersion(b.version, a.version));
          return found;
        }
        const remaining = maxRequests - requests;
        const slice = minors.slice(i, i + Math.min(batchSize, remaining));
        requests += slice.length;
        const results = await Promise.all(
          slice.map(async (minor) => {
            const version = `${major}.${minor}`;
            try {
              const data = await fetchJson(urlTemplate.replace('{version}', version), {
                timeoutMs: opts.timeoutMs ?? 8000,
                maxAttempts: opts.maxAttempts ?? 2,
                label: `ota ${platform}`,
              });
              const meta = (data && (data.metadata || data)) || {};
              return {
                version,
                build:
                  meta.build != null
                    ? String(meta.build)
                    : meta.native_build != null
                      ? String(meta.native_build)
                      : null,
                commit: meta.commit || null,
                releaseName: meta.release_name || null,
              };
            } catch {
              return null;
            }
          }),
        );
        for (const result of results) {
          if (!result || seen.has(result.version)) continue;
          seen.add(result.version);
          found.push(result);
          hits++;
        }
      }

      if (hits === 0) {
        emptyMajors++;
        // Ne coupe que la plage du centre courant : avec plusieurs centres
        // (état précédent + store), les autres plages restent à sonder.
        if (groupHits && emptyMajors >= 4) break;
      } else {
        emptyMajors = 0;
        groupHits += hits;
      }
    }
  }

  found.sort((a, b) => cmpVersion(b.version, a.version));
  return found;
}

// ── Android stable (stores) ───────────────────────────

/**
 * Plus haute version capturée par une regex (groupe 1), toutes occurrences
 * confondues. Utile quand la page liste un historique dans un ordre arbitraire.
 */
function highestMatch(text, regex) {
  const flags = regex.flags.includes('g') ? regex.flags : `${regex.flags}g`;
  const re = new RegExp(regex.source, flags);
  const found = [];
  let match;
  while ((match = re.exec(text)) !== null) {
    if (match[1] && /^\d{2,3}\./.test(match[1])) found.push(match[1]);
    if (match.index === re.lastIndex) re.lastIndex += 1;
  }
  return found.sort((a, b) => cmpVersion(b, a))[0] || null;
}

async function androidFromStores() {
  const sources = [
    {
      // Google Play est la source officielle : sa page publie la version
      // courante sous la forme « 357.17 - Stable ». Les miroirs APKCombo /
      // APKPure répondent 403 (Cloudflare) depuis les runners GitHub, donc
      // ils passaient leur tour à chaque run ; Play reste interrogé en premier.
      name: 'play_html',
      url: 'https://play.google.com/store/apps/details?id=com.discord&hl=en&gl=US',
      patterns: [
        /\[\[\["(\d+\.\d+\.\d+)"/,
        /Current Version[^\d]{0,80}(\d+\.\d+(?:\.\d+)?)/i,
        // La page Play liste tout l'historique des publications sous la forme
        // « 274.15 - Stable », « 357.17 - Stable »… dans un ordre non garanti :
        // le premier match n'est pas forcément la version courante. On prend
        // donc la plus haute trouvée.
        { regex: /(\d{2,3}\.\d{1,2})\s*[-–]\s*Stable\b/gi, pickMax: true },
      ],
    },
    {
      name: 'apkcombo',
      url: 'https://apkcombo.com/discord/com.discord/',
      patterns: [
        /softwareVersion["'\s:>]+(\d+\.\d+(?:\.\d+)?)/i,
        /itemprop=["']version["'][^>]*content=["'](\d+\.\d+(?:\.\d+)?)["']/i,
        /(?:Version|version)[^\d]{0,40}(\d{2,3}\.\d+(?:\.\d+)?)/,
      ],
    },
    {
      name: 'apkpure',
      url: 'https://apkpure.com/discord-talk-chat-hang-out/com.discord',
      patterns: [
        /(\d{2,3}\.\d+\.\d+)\s*<\/span>/,
        /version["'\s:>]+(\d{2,3}\.\d+(?:\.\d+)?)/i,
      ],
    },
  ];

  for (const src of sources) {
    try {
      const html = await fetchText(src.url);
      for (const entry of src.patterns) {
        const pickMax = typeof entry === 'object' && entry !== null && entry.pickMax;
        const re = pickMax ? entry.regex : entry;
        const version = pickMax
          ? highestMatch(html, re)
          : (() => {
            const m = html.match(re);
            return m && /^\d{2,3}\./.test(m[1] || '') ? m[1] : null;
          })();
        if (version) {
          return {
            platform: 'android',
            channel: 'stable',
            version,
            build: null,
            source: src.name,
            storeUrl: PLAY_STORE_URL,
            available: true,
          };
        }
      }
    } catch (e) {
      console.warn(src.name, e.message);
    }
  }
  return null;
}

// ── Android beta/alpha from external data file ───────

/**
 * Load the last known beta/alpha versions from data/external_versions.json.
 * This file is a fallback for when Aptoide/APKMirror are behind Cloudflare.
 * It can be updated manually or automatically when the scraping succeeds.
 */
async function loadExternalVersions() {
  try {
    if (await fs.pathExists(EXTERNAL_FILE)) {
      const data = await fs.readJson(EXTERNAL_FILE);
      return data;
    }
  } catch (e) {
    console.warn('loadExternalVersions:', e.message);
  }
  return null;
}

/**
 * Save the external versions data to data/external_versions.json.
 * Called when Aptoide/APKMirror scraping succeeds.
 */
async function saveExternalVersions(data) {
  try {
    await writeJsonAtomic(EXTERNAL_FILE, data, 2);
    console.log('Saved external versions to', EXTERNAL_FILE);
  } catch (e) {
    console.warn('saveExternalVersions:', e.message);
  }
}

/** Fusionne une réponse partielle sans effacer beta/alpha absentes. */
function mergeExternalVersionData(previous, update) {
  const oldData = previous && typeof previous === 'object' ? previous : {};
  const nextData = update && typeof update === 'object' ? update : {};
  const oldAndroid = oldData.android && typeof oldData.android === 'object' ? oldData.android : {};
  const nextAndroid = nextData.android && typeof nextData.android === 'object' ? nextData.android : {};
  const oldIos = oldData.ios && typeof oldData.ios === 'object' ? oldData.ios : {};
  const nextIos = nextData.ios && typeof nextData.ios === 'object' ? nextData.ios : {};
  // Même règle que pour iOS : une réponse de miroir périmée ne doit pas
  // faire reculer une version déjà connue (sinon re-notification au run suivant).
  const keepTrack = (key) => preferNewerTrackVersion(oldAndroid[key], nextAndroid[key]);
  return {
    ...oldData,
    ...nextData,
    sources: { ...(oldData.sources || {}), ...(nextData.sources || {}) },
    android: {
      ...oldAndroid,
      ...nextAndroid,
      beta: keepTrack('beta'),
      alpha: keepTrack('alpha'),
    },
    ios: {
      ...oldIos,
      ...nextIos,
      beta: preferNewerTrackVersion(oldIos.beta, nextIos.beta),
    },
  };
}

// ── Android beta/alpha from Aptoide ───────────────────

/**
 * Scrape Aptoide versions page for Discord Android versions with track labels.
 * Aptoide lists versions like "347.8 - Beta — 22/9/2026" and "346.13 - Stable — 22/9/2026".
 * This is the most reliable source for Android beta versions.
 *
 * Returns: { beta: {version, date}, alpha: {version, date} } or null
 */
async function androidFromAptoide() {
  // Try multiple Aptoide locales — the data is the same but some might not be behind Cloudflare
  const locales = ['bd', 'ru', 'fr', 'en', 'vn', 'cn', 'pl'];
  for (const locale of locales) {
    const url = `https://discord.${locale}.aptoide.com/versions`;
    try {
      const html = await fetchText(url, {
        headers: {
          'Accept-Language': 'en-US,en;q=0.9',
          'Accept': 'text/html,application/xhtml+xml',
        },
      });

      // Skip Cloudflare challenge pages
      if (html.includes('Just a moment') || html.includes('cf-challenge') || html.length < 7000) {
        console.warn(`Aptoide ${locale}: Cloudflare challenge, skipping`);
        continue;
      }

      // Parse version-track pairs from the page
      // Format in HTML: "347.8 - Beta" or "346.13 - Stable"
      const versionTrackRe = /(\d{2,3}\.\d+)\s*[-–]\s*(Stable|Beta|Alpha)/gi;
      const matches = [...html.matchAll(versionTrackRe)];

      if (!matches.length) {
        console.warn(`Aptoide ${locale}: no version-track pairs found (${html.length} bytes)`);
        continue;
      }

      const versions = matches.map((m) => ({
        version: m[1],
        track: m[2].toLowerCase(),
      }));

      // Find the latest beta and alpha
      const betas = versions.filter((v) => v.track === 'beta')
        .sort((a, b) => cmpVersion(b.version, a.version));
      const alphas = versions.filter((v) => v.track === 'alpha')
        .sort((a, b) => cmpVersion(b.version, a.version));
      const stables = versions.filter((v) => v.track === 'stable')
        .sort((a, b) => cmpVersion(b.version, a.version));

      console.log(`Aptoide ${locale}: found ${versions.length} versions (${betas.length} beta, ${alphas.length} alpha, ${stables.length} stable)`);

      return {
        beta: betas[0] || null,
        alpha: alphas[0] || null,
        stable: stables[0] || null,
        all: versions,
        source: 'aptoide',
      };
    } catch (e) {
      console.warn(`Aptoide ${locale}:`, e.message);
    }
  }
  return null;
}

// ── Android beta/alpha from APKMirror ─────────────────

/**
 * Scrape APKMirror for Discord Android versions with track labels.
 * APKMirror lists versions like "Version:290.16 - Beta" and "Version:291.4 - Alpha".
 * Returns: { beta: {version}, alpha: {version} } or null
 */
async function androidFromApkMirror() {
  try {
    const html = await fetchText(APKMIRROR_UPLOADS_URL, {
      headers: {
        'Accept-Language': 'en-US,en;q=0.9',
        'Accept': 'text/html',
      },
    });

    if (html.includes('Just a moment') || html.includes('cf-challenge') || html.length < 5000) {
      console.warn('APKMirror: Cloudflare challenge, skipping');
      return null;
    }

    // Parse version-track pairs
    const versionTrackRe = /(\d{2,3}\.\d+)\s*[-–]\s*(Stable|Beta|Alpha)/gi;
    const matches = [...html.matchAll(versionTrackRe)];

    if (!matches.length) {
      console.warn('APKMirror: no version-track pairs found');
      return null;
    }

    const versions = matches.map((m) => ({
      version: m[1],
      track: m[2].toLowerCase(),
    }));

    const betas = versions.filter((v) => v.track === 'beta')
      .sort((a, b) => cmpVersion(b.version, a.version));
    const alphas = versions.filter((v) => v.track === 'alpha')
      .sort((a, b) => cmpVersion(b.version, a.version));

    console.log(`APKMirror: found ${versions.length} versions (${betas.length} beta, ${alphas.length} alpha)`);

    return {
      beta: betas[0] || null,
      alpha: alphas[0] || null,
      source: 'apkmirror',
    };
  } catch (e) {
    console.warn('APKMirror:', e.message);
    return null;
  }
}

// ── Sources bêta/alpha sans navigateur ────────────────
//
// Mesuré en production (déc. 2026) : le dépôt de datamining ne publie QUE des
// builds alpha (track 2), les manifestes OTA de Discord ne contiennent que des
// stables, les pages HTML Aptoide/APKMirror renvoient 403 (Cloudflare) et
// l'étape navigateur était désactivée. Résultat : Android bêta figée à 355.6
// et iOS bêta à 355.0 depuis novembre, donc jamais annoncées. On interroge ici
// trois sources supplémentaires, en parallèle, chacune facultative.

const SIDE_SOURCE_HTTP = { timeoutMs: 12000, maxAttempts: 2 };

/** Regroupe des paires version/track en {beta, alpha, stable, versions}. */
function tracksFromPairs(pairs, source, dateOf = () => null) {
  if (!pairs.length) return null;
  const latest = latestByTrack(pairs);
  const entry = (track) => latest[track]
    ? { version: latest[track].version, source, date: dateOf(latest[track]) }
    : null;
  const versions = {};
  for (const track of ['stable', 'beta', 'alpha']) {
    versions[track] = [...new Set(pairs.filter((p) => p.track === track).map((p) => p.version))]
      .sort((a, b) => cmpVersion(b, a));
  }
  return { stable: entry('stable'), beta: entry('beta'), alpha: entry('alpha'), versions, source };
}

/** « 2026-12-14 21:03:11 » (UTC chez Aptoide) → ISO, sinon null. */
function aptoideDate(raw) {
  if (!raw) return null;
  const text = String(raw).trim().replace(' ', 'T');
  const t = Date.parse(/[zZ]$|[+-]\d\d:?\d\d$/.test(text) ? text : text + 'Z');
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

/**
 * API JSON publique d'Aptoide (pas la page HTML protégée par Cloudflare).
 * Le versionName des APK Discord porte le track : « 359.8 - Beta ».
 */
function parseAptoideApiVersions(data) {
  const list = data?.datalist?.list || data?.list || [];
  if (!Array.isArray(list)) return null;
  const pairs = [];
  const dates = new Map();
  for (const item of list) {
    const vername = String(item?.file?.vername || item?.vername || '');
    for (const pair of parseVersionTrackPairs(vername)) {
      pairs.push(pair);
      const iso = aptoideDate(item?.updated || item?.modified || item?.added);
      if (iso && !dates.has(pair.version + pair.track)) dates.set(pair.version + pair.track, iso);
    }
  }
  return tracksFromPairs(pairs, 'aptoide_api', (p) => dates.get(p.version + p.track) || null);
}

async function androidFromAptoideApi() {
  try {
    const data = await fetchJson(APTOIDE_API_URL, { ...SIDE_SOURCE_HTTP, label: 'aptoide api' });
    const result = parseAptoideApiVersions(data);
    if (!result) console.warn('Aptoide API: aucune version étiquetée');
    return result;
  } catch (e) {
    console.warn('Aptoide API:', e.message);
    return null;
  }
}

/** Flux RSS APKMirror : titres « Discord 359.8 - Beta by Discord Inc. ». */
function parseApkMirrorFeed(xml) {
  const text = String(xml || '');
  if (!text || isCloudflareBlocked(text)) return null;
  const pairs = [];
  const dates = new Map();
  const items = text.split(/<item\b/i).slice(1);
  for (const item of items) {
    const title = (item.match(/<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/i) || [])[1] || '';
    const pub = (item.match(/<pubDate>([\s\S]*?)<\/pubDate>/i) || [])[1] || '';
    for (const pair of parseVersionTrackPairs(title)) {
      pairs.push(pair);
      const t = Date.parse(pub.trim());
      if (Number.isFinite(t) && !dates.has(pair.version + pair.track)) {
        dates.set(pair.version + pair.track, new Date(t).toISOString());
      }
    }
  }
  return tracksFromPairs(pairs, 'apkmirror_feed', (p) => dates.get(p.version + p.track) || null);
}

async function androidFromApkMirrorFeed() {
  try {
    const xml = await fetchText(APKMIRROR_FEED_URL, {
      ...SIDE_SOURCE_HTTP,
      label: 'apkmirror feed',
      headers: { Accept: 'application/rss+xml, application/xml, text/xml' },
    });
    const result = parseApkMirrorFeed(xml);
    if (!result) console.warn('APKMirror feed: aucune version étiquetée (ou Cloudflare)');
    return result;
  } catch (e) {
    console.warn('APKMirror feed:', e.message);
    return null;
  }
}

/** Page publique TestFlight : version visible tant que la bêta n'est pas pleine. */
async function iosBetaFromTestFlight() {
  try {
    const html = await fetchText(TESTFLIGHT_URL, {
      ...SIDE_SOURCE_HTTP,
      label: 'testflight',
      headers: { Accept: 'text/html', 'Accept-Language': 'en-US,en;q=0.9' },
    });
    const tf = parseTestFlightJoinPage(html);
    console.log('TestFlight', tf.status, tf.version || '(pas de version publiée)');
    // Garde : « Requires iOS 16.0 » ne doit jamais passer pour une version Discord.
    return tf.available && tf.version && parseVersion(tf.version)[0] >= 100
      ? { version: tf.version, source: 'testflight_page', build: null }
      : null;
  } catch (e) {
    console.warn('TestFlight:', e.message);
    return null;
  }
}

// ── Android beta/alpha from Discord min version API ──

/**
 * Discord's minimum version API at https://dl.discordapp.net/apps/android/versions.json
 * Returns the minimum supported version, which can hint at the current stable track.
 */
async function discordMinVersion() {
  try {
    const data = await fetchJson('https://dl.discordapp.net/apps/android/versions.json');
    return data?.discord_android_min_version || null;
  } catch (e) {
    console.warn('Discord min version:', e.message);
    return null;
  }
}

/** Parse les commits Android sans faire confiance aux titres malformés. */
function parseAndroidDataminingCommits(commits) {
  if (!Array.isArray(commits)) return null;
  const found = [];
  const re = /^(\d{3})\.(\d{1,2})\s+\((\d{3})(\d)(\d{2})\b/;
  for (const item of commits) {
    const message = String(item?.commit?.message || '').trim();
    const match = message.match(re);
    if (!match) continue;
    const [, major, minor, buildMajor, trackText, buildMinor] = match;
    if (major !== buildMajor || Number(minor) !== Number(buildMinor)) continue;
    const track = Number(trackText);
    if (track !== 1 && track !== 2) continue;
    const version = `${Number(major)}.${Number(minor)}`;
    const rawDate = item?.commit?.author?.date;
    const date = rawDate && Number.isFinite(Date.parse(rawDate)) ? rawDate : null;
    found.push({ version, track, date, source: 'datamining_commits' });
  }

  const latest = (track) =>
    found
      .filter((entry) => entry.track === track)
      .sort((a, b) => cmpVersion(b.version, a.version) || (Date.parse(b.date || '') || 0) - (Date.parse(a.date || '') || 0))[0] || null;
  const beta = latest(1);
  const alpha = latest(2);
  // Toutes les versions vues par track : permet de signaler les versions
  // intermédiaires sorties entre deux runs (sinon seule la dernière apparaît).
  const all = (track) => [...new Set(found.filter((e) => e.track === track).map((e) => e.version))]
    .sort((a, b) => cmpVersion(b, a));
  return beta || alpha
    ? { beta, alpha, versions: { beta: all(1), alpha: all(2) }, source: 'datamining_commits' }
    : null;
}

/** Source Android sans Cloudflare ; un échec ne bloque pas les autres sources. */
async function androidFromDataminingRepo(fetchJsonImpl = fetchJson, url = DATAMINE_COMMITS_URL) {
  try {
    const headers = { Accept: 'application/vnd.github+json' };
    const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
    if (token) headers.Authorization = `Bearer ${token}`;
    const result = parseAndroidDataminingCommits(await fetchJsonImpl(url, { headers }));
    if (!result) console.warn('Android datamining commits: no valid beta/alpha versions');
    return result;
  } catch (error) {
    console.warn('Android datamining commits:', error.message);
    return null;
  }
}

/** Choisit la version la plus récente sans faire régresser une autre source. */
function preferNewerTrackVersion(current, candidate) {
  if (!candidate?.version) return current || null;
  if (!current?.version || cmpVersion(candidate.version, current.version) > 0) return candidate;
  return current;
}

// ── Channel classification ────────────────────────────

/**
 * Classify channels for a platform using all available sources.
 *
 * For iOS:
 *  - stable = App Store version
 *  - beta = OTA version ahead of stable (TestFlight)
 *
 * For Android:
 *  - stable = store version (or OTA if it matches)
 *  - beta = from Aptoide/APKMirror (track-labeled versions)
 *  - alpha = from APKMirror/Aptoide (track-labeled versions)
 *  - Fallback: OTA versions ahead of stable
 */
function selectIosBetaFallback(storeVersion, otaVersions, fallbackBeta) {
  if (!storeVersion || !fallbackBeta?.version) return null;
  const hasOtaAhead = (Array.isArray(otaVersions) ? otaVersions : []).some(
    (version) => version?.version && cmpVersion(version.version, storeVersion) > 0,
  );
  if (hasOtaAhead || cmpVersion(fallbackBeta.version, storeVersion) <= 0) return null;
  return fallbackBeta;
}

function classifyIosChannels(storeVersion, iosStoreData, otaVersions, fallbackBeta = null) {
  const channels = [];
  const ota = Array.isArray(otaVersions) ? otaVersions : [];

  // iOS stable
  channels.push({
    platform: 'ios',
    channel: 'stable',
    version: storeVersion,
    build: null,
    size: iosStoreData?.size || null,
    requires: iosStoreData?.requires || null,
    artwork: iosStoreData?.artwork || null,
    releaseDate: iosStoreData?.releaseDate || null,
    releaseNotes: iosStoreData?.releaseNotes || null,
    source: 'itunes_lookup',
    storeUrl: `https://apps.apple.com/app/id${IOS_APP_ID}`,
    available: !!storeVersion,
  });

  // iOS beta (TestFlight) — OTA version ahead of App Store
  if (storeVersion) {
    const ahead = ota.filter((v) => v?.version && cmpVersion(v.version, storeVersion) > 0);
    if (ahead.length > 0) {
      const beta = ahead[0]; // highest OTA version ahead of stable
      channels.push({
        platform: 'ios',
        channel: 'beta',
        version: beta.version,
        build: beta.build,
        commit: beta.commit,
        releaseName: beta.releaseName,
        artwork: iosStoreData?.artwork || null,
        source: 'discord_ota_manifest',
        storeUrl: TESTFLIGHT_URL,
        available: true,
        note: 'OTA en avance sur l’App Store (TestFlight)',
      });
    } else if (selectIosBetaFallback(storeVersion, ota, fallbackBeta)) {
      const beta = fallbackBeta;
      channels.push({
        platform: 'ios',
        channel: 'beta',
        version: beta.version,
        build: beta.build || null,
        commit: beta.commit || null,
        releaseName: beta.releaseName || null,
        artwork: iosStoreData?.artwork || null,
        source: beta.source || 'testflight_fallback',
        storeUrl: TESTFLIGHT_URL,
        available: true,
        note: 'Version TestFlight enregistrée, en avance sur l’App Store (secours)',
      });
    } else {
      channels.push({
        platform: 'ios',
        channel: 'beta',
        version: null,
        available: false,
        note: 'OTA pas en avance sur l’App Store',
        storeUrl: TESTFLIGHT_URL,
      });
    }
  } else {
    channels.push({
      platform: 'ios',
      channel: 'beta',
      version: null,
      available: false,
      note: 'Aucune version App Store disponible',
      storeUrl: TESTFLIGHT_URL,
    });
  }

  return channels;
}

function classifyAndroidChannels(storeVersion, otaVersions, externalBeta, externalAlpha, opts = {}) {
  const channels = [];
  const ota = Array.isArray(otaVersions) ? otaVersions.filter(Boolean) : [];
  const otaLatest = ota[0] || null;
  const storeSource = opts && opts.storeSource ? String(opts.storeSource) : 'store';

  // Android stable — prefer store version, fall back to OTA
  let stableVersion = storeVersion;
  let stableBuild = null;
  let stableCommit = null;
  let stableReleaseName = null;
  let stableSource = storeSource;

  if (otaLatest && storeVersion && cmpVersion(otaLatest.version, storeVersion) === 0) {
    // OTA latest matches store → use OTA metadata (has build/commit)
    stableBuild = otaLatest.build;
    stableCommit = otaLatest.commit;
    stableReleaseName = otaLatest.releaseName;
    stableSource = 'discord_ota_manifest';
  }

  if (!stableVersion && otaLatest) {
    stableVersion = otaLatest.version;
    stableBuild = otaLatest.build;
    stableCommit = otaLatest.commit;
    stableReleaseName = otaLatest.releaseName;
    stableSource = 'discord_ota_manifest';
  }

  // Une OTA plus récente que le store et de track 0 EST une stable plus
  // fraîche : Google Play déploie par vagues et peut afficher 357.12 quand
  // Discord publie déjà 357.13. Sans cette règle, cette OTA stable passait
  // pour une version « en avance » et était annoncée comme bêta/alpha.
  if (stableVersion) {
    const newerStableOta = ota
      .filter((v) => v.version
        && (decodeAndroidBuild(v.build) || {}).track === 0
        && cmpVersion(v.version, stableVersion) > 0)
      .sort((a, b) => cmpVersion(b.version, a.version))[0];
    if (newerStableOta) {
      stableVersion = newerStableOta.version;
      stableBuild = newerStableOta.build || null;
      stableCommit = newerStableOta.commit || null;
      stableReleaseName = newerStableOta.releaseName || null;
      stableSource = 'discord_ota_manifest';
    }
  }

  if (stableVersion) {
    channels.push({
      platform: 'android',
      channel: 'stable',
      version: stableVersion,
      build: stableBuild,
      commit: stableCommit,
      releaseName: stableReleaseName,
      source: stableSource,
      storeUrl: PLAY_STORE_URL,
      available: true,
    });
  } else {
    channels.push({
      platform: 'android',
      channel: 'stable',
      version: null,
      available: false,
      note: 'Aucune source publique de version Android',
      storeUrl: PLAY_STORE_URL,
    });
  }

  // Versions OTA en avance sur la stable
  const ahead = stableVersion
    ? ota.filter((v) => v.version && cmpVersion(v.version, stableVersion) > 0)
    : [];

  // Track EXACT décodé du build number : MMM T NN PPPPPPP → T
  // (0 = stable, 1 = bêta, 2 = alpha, 3 = dev). On lit le manifeste OTA de
  // Discord directement — plus fiable que les miroirs (Aptoide/APKMirror).
  const otaByTrack = (track) =>
    ahead.find((v) => (decodeAndroidBuild(v.build) || {}).track === track) || null;
  const otaBeta = otaByTrack(1);
  const otaAlpha = otaByTrack(2);

  const otaEntry = (v, note, channel) => ({
    platform: 'android',
    channel,
    version: v.version,
    build: v.build,
    commit: v.commit,
    releaseName: v.releaseName,
    source: 'discord_ota_manifest',
    storeUrl: PLAY_STORE_URL,
    available: true,
    note,
  });

  // Un miroir peut renvoyer une version plus ancienne que la stable (données
  // figées depuis des semaines). Ce n'est pas une bêta : la bêta et l'alpha
  // Discord sont toujours au moins au niveau de la stable. On l'ignore plutôt
  // que d'afficher « bêta 355.6 » quand la stable est déjà 357.17.
  const behindStable = (entry) =>
    !!entry?.version && !!stableVersion && cmpVersion(entry.version, stableVersion) < 0;
  const betaBehindStable = behindStable(externalBeta);
  const alphaBehindStable = behindStable(externalAlpha);

  // Android bêta — track décodé (OTA) > label miroir (Aptoide/APKMirror) > inférence
  if (otaBeta) {
    channels.push(otaEntry(otaBeta, 'Track bêta décodé du build number', 'beta'));
  } else if (externalBeta && externalBeta.version && !betaBehindStable) {
    const otaMatch = ota.find((v) => v.version === externalBeta.version);
    channels.push({
      platform: 'android',
      channel: 'beta',
      version: externalBeta.version,
      build: otaMatch?.build || null,
      commit: otaMatch?.commit || null,
      releaseName: otaMatch?.releaseName || null,
      source: externalBeta.source || 'aptoide',
      storeUrl: PLAY_STORE_URL,
      available: true,
      note: externalBeta.date ? `Canal indiqué par ${externalBeta.source}` : 'Canal indiqué par la source',
    });
  } else if (ahead.length >= 2) {
    // 2+ versions en avance sans track décodé → la 2e est probablement la bêta
    channels.push(otaEntry(ahead[1], 'OTA en avance sur la stable (bêta inférée)', 'beta'));
  } else {
    channels.push({
      platform: 'android',
      channel: 'beta',
      version: null,
      available: false,
      note: betaBehindStable
        ? `Version bêta enregistrée (${externalBeta.version}) antérieure à la stable — ignorée`
        : ahead.length
          ? 'Une seule version OTA en avance — canal indéterminé'
          : 'Aucune version OTA en avance sur la stable',
      storeUrl: PLAY_STORE_URL,
    });
  }

  // Android alpha — track décodé (OTA) > label miroir > plus haute OTA en avance
  if (otaAlpha) {
    channels.push(otaEntry(otaAlpha, 'Track alpha décodé du build number', 'alpha'));
  } else if (externalAlpha && externalAlpha.version && !alphaBehindStable) {
    const otaMatch = ota.find((v) => v.version === externalAlpha.version);
    channels.push({
      platform: 'android',
      channel: 'alpha',
      version: externalAlpha.version,
      build: otaMatch?.build || null,
      commit: otaMatch?.commit || null,
      releaseName: otaMatch?.releaseName || null,
      source: externalAlpha.source || 'apkmirror',
      storeUrl: PLAY_STORE_URL,
      available: true,
      note: externalAlpha.date ? `Canal indiqué par ${externalAlpha.source}` : 'Canal indiqué par la source',
    });
  } else {
    const selectedBetaVersion =
      channels.find((channel) => channel.channel === 'beta' && channel.version)?.version || null;
    const alphaCand = ahead.find((v) => v.version !== selectedBetaVersion);
    if (alphaCand) {
      channels.push(otaEntry(alphaCand, 'OTA en avance sur la stable (alpha inférée)', 'alpha'));
    } else {
      channels.push({
        platform: 'android',
        channel: 'alpha',
        version: null,
        available: false,
        note: alphaBehindStable
          ? `Version alpha enregistrée (${externalAlpha.version}) antérieure à la stable — ignorée`
          : 'Aucune version alpha trouvée (OTA + miroirs)',
        storeUrl: PLAY_STORE_URL,
      });
    }
  }

  return channels;
}

// ── Main collection ───────────────────────────────────

async function collectAll(previous = null, opts = {}) {
  const checkedAt = new Date().toISOString();
  const channels = [];
  const otaIndex = { ios: [], android: [] };
  const sources = {};

  // 1. iOS stable from App Store
  let iosStoreVersion = null;
  let iosStoreData = null;
  try {
    iosStoreData = await iosStable();
    iosStoreVersion = iosStoreData.version;
    console.log('iOS stable', iosStoreVersion);
  } catch (e) {
    console.warn('iOS stable fail', e.message);
  }

  // Centre la recherche OTA sur les majeures connues (store + état précédent),
  // pas seulement sur le store : une panne iTunes ne doit pas figer la sonde.
  const otaCenters = otaCenterMajors({ storeVersion: iosStoreVersion, previous });

  // Les sources restantes sont indépendantes les unes des autres : elles sont
  // lancées ENSEMBLE puis consommées dans l'ordre d'origine (mêmes logs, même
  // logique de repli). Avant : 7 étapes réseau en série, la plus lente
  // retardait toutes les suivantes et donc la notification.
  const settle = (p) => p.then((value) => ({ value }), (error) => ({ error }));
  const take = async (task) => {
    const r = await task;
    if (r.error) throw r.error;
    return r.value;
  };
  const iosOtaTask = settle(probeOta('ios', otaCenters, opts.ota));
  const androidOtaTask = settle(probeOta('android', otaCenters, opts.ota));
  const androidStoreTask = settle(androidFromStores());
  const aptoideTask = settle(androidFromAptoide());
  const datamineTask = settle(androidFromDataminingRepo());
  const minVersionTask = settle(discordMinVersion());
  const aptoideApiTask = settle(androidFromAptoideApi());
  const apkMirrorFeedTask = settle(androidFromApkMirrorFeed());
  const testFlightTask = settle(iosBetaFromTestFlight());

  // 2. iOS OTA probe
  let iosOta = [];
  try {
    iosOta = await take(iosOtaTask);
    otaIndex.ios = iosOta.slice(0, 30);
    console.log('iOS OTA versions found:', iosOta.length);
    if (iosOta[0]) console.log('iOS OTA latest', iosOta[0].version, iosOta[0].build);
  } catch (e) {
    console.warn('iOS OTA fail', e.message);
  }

  // 3. Android OTA probe
  let androidOta = [];
  try {
    androidOta = await take(androidOtaTask);
    otaIndex.android = androidOta.slice(0, 40);
    console.log('Android OTA versions found:', androidOta.length);
    if (androidOta[0]) console.log('Android OTA latest', androidOta[0].version, androidOta[0].build);
  } catch (e) {
    console.warn('Android OTA fail', e.message);
  }

  // 4. Android store version
  let androidStoreVersion = null;
  let androidStoreSource = 'store';
  try {
    const androidStore = await take(androidStoreTask);
    if (androidStore) {
      androidStoreVersion = androidStore.version;
      // Conserve la vraie origine (play_html, apkcombo…) au lieu d'un label
      // « store » générique : le tracker affiche ainsi la source réelle.
      if (androidStore.source) androidStoreSource = androidStore.source;
      console.log('Android store', androidStoreVersion, androidStore.source);
    }
  } catch (e) {
    console.warn('Android store fail', e.message);
  }

  // 5. Android beta/alpha from Aptoide
  let externalBeta = null;
  let externalAlpha = null;
  let savedExternalData = await loadExternalVersions();
  const aptoideData = await take(aptoideTask).catch(() => null);
  if (aptoideData) {
    sources.aptoide = true;
    if (aptoideData.beta) {
      externalBeta = { version: aptoideData.beta.version, source: 'aptoide', date: aptoideData.beta.date };
      console.log('Android beta (Aptoide)', aptoideData.beta.version);
    }
    if (aptoideData.alpha) {
      externalAlpha = { version: aptoideData.alpha.version, source: 'aptoide', date: aptoideData.alpha.date };
      console.log('Android alpha (Aptoide)', aptoideData.alpha.version);
    }
    // Si toutes les boutiques/OTA échouent, la page Aptoide donne encore la
    // version stable : sans cela le canal stable devenait « indisponible »
    // alors qu'une version publique était connue.
    if (!androidStoreVersion && aptoideData.stable?.version) {
      androidStoreVersion = aptoideData.stable.version;
      androidStoreSource = 'aptoide';
      console.log('Android stable (Aptoide fallback)', androidStoreVersion);
    }
    // Une page peut être accessible mais ne contenir qu'un seul track. Garder
    // la valeur sauvegardée pour tout track omis, sans régression de version.
    externalBeta = preferNewerTrackVersion(savedExternalData?.android?.beta, externalBeta);
    externalAlpha = preferNewerTrackVersion(savedExternalData?.android?.alpha, externalAlpha);
    // Save to external versions file for future fallback, sans effacer un track.
    savedExternalData = mergeExternalVersionData(savedExternalData, {
      updatedAt: checkedAt,
      sources: { aptoide: { url: APTOIDE_VERSIONS_URL, lastAccessible: true } },
      android: {
        beta: externalBeta ? { ...externalBeta, track: 'beta' } : null,
        alpha: externalAlpha ? { ...externalAlpha, track: 'alpha' } : null,
      },
    });
    await saveExternalVersions(savedExternalData);
  } else {
    // Aptoide blocked by Cloudflare — load from fallback file
    const externalData = savedExternalData;
    if (externalData) {
      sources.externalFallback = true;
      sources.externalFallbackDate = externalData.updatedAt;
      if (externalData.android?.beta) {
        externalBeta = { version: externalData.android.beta.version, source: externalData.android.beta.source || 'aptoide', date: externalData.android.beta.date };
        console.log('Android beta (fallback)', externalBeta.version, 'from', externalData.updatedAt);
      }
      if (externalData.android?.alpha) {
        externalAlpha = { version: externalData.android.alpha.version, source: externalData.android.alpha.source || 'apkmirror', date: externalData.android.alpha.date };
        console.log('Android alpha (fallback)', externalAlpha.version, 'from', externalData.updatedAt);
      }
    }
  }

  // 5bis. Source Android beta/alpha indépendante des stores qui bloquent souvent
  // les scrapers. La sélection par version évite de régresser si un miroir
  // annonce une version plus récente.
  const datamineData = await take(datamineTask).catch(() => null);
  if (datamineData) {
    sources.dataminingCommits = true;
    if (datamineData.versions) sources.androidTrackVersions = datamineData.versions;
    externalBeta = preferNewerTrackVersion(externalBeta, datamineData.beta);
    externalAlpha = preferNewerTrackVersion(externalAlpha, datamineData.alpha);
    console.log(
      'Android beta/alpha (datamining commits)',
      externalBeta?.version || 'n/a',
      externalAlpha?.version || 'n/a',
    );

    // Préserver les autres champs/sources du fichier de repli, tout en gardant
    // les dernières versions confirmées si l'API GitHub devient inaccessible.
    const oldExternal = savedExternalData || {};
    savedExternalData = mergeExternalVersionData(oldExternal, {
      updatedAt: checkedAt,
      sources: {
        ...(oldExternal.sources || {}),
        dataminingCommits: { url: DATAMINE_COMMITS_URL, lastAccessible: true },
      },
      android: {
        ...(oldExternal.android || {}),
        beta: externalBeta
          ? { ...externalBeta, track: 'beta' }
          : oldExternal.android?.beta || null,
        alpha: externalAlpha
          ? { ...externalAlpha, track: 'alpha' }
          : oldExternal.android?.alpha || null,
      },
    });
    await saveExternalVersions(savedExternalData);
  }

  // 5ter. API Aptoide + flux RSS APKMirror : seules sources HTTP qui
  // étiquettent encore la BÊTA Android (le datamining ne publie que l'alpha).
  const sideTracks = [
    await take(aptoideApiTask).catch(() => null),
    await take(apkMirrorFeedTask).catch(() => null),
  ].filter(Boolean);
  if (sideTracks.length) {
    const before = { beta: externalBeta?.version, alpha: externalAlpha?.version };
    for (const data of sideTracks) {
      sources[data.source] = true;
      externalBeta = preferNewerTrackVersion(externalBeta, data.beta);
      externalAlpha = preferNewerTrackVersion(externalAlpha, data.alpha);
      // Versions intermédiaires (jamais oublier une bêta sortie entre deux runs).
      const tv = sources.androidTrackVersions || { beta: [], alpha: [] };
      for (const track of ['beta', 'alpha']) {
        tv[track] = [...new Set([...(tv[track] || []), ...(data.versions?.[track] || [])])]
          .sort((a, b) => cmpVersion(b, a));
      }
      sources.androidTrackVersions = tv;
      console.log(
        `Android ${data.source}: beta ${data.beta?.version || 'n/a'}, alpha ${data.alpha?.version || 'n/a'}, stable ${data.stable?.version || 'n/a'}`,
      );
      if (!androidStoreVersion && data.stable?.version) {
        androidStoreVersion = data.stable.version;
        androidStoreSource = data.source;
      }
    }
    if (before.beta !== externalBeta?.version || before.alpha !== externalAlpha?.version) {
      savedExternalData = mergeExternalVersionData(savedExternalData, {
        updatedAt: checkedAt,
        sources: Object.fromEntries(sideTracks.map((d) => [d.source, { lastAccessible: true, checkedAt }])),
        android: {
          beta: externalBeta ? { ...externalBeta, track: 'beta' } : null,
          alpha: externalAlpha ? { ...externalAlpha, track: 'alpha' } : null,
        },
      });
      await saveExternalVersions(savedExternalData);
    }
  }

  // 6. Android beta/alpha from APKMirror (fallback)
  if (!externalBeta || !externalAlpha) {
    const apkMirrorData = await androidFromApkMirror();
    if (apkMirrorData) {
      sources.apkmirror = true;
      if (!externalBeta && apkMirrorData.beta) {
        externalBeta = { version: apkMirrorData.beta.version, source: 'apkmirror' };
        console.log('Android beta (APKMirror)', apkMirrorData.beta.version);
      }
      if (!externalAlpha && apkMirrorData.alpha) {
        externalAlpha = { version: apkMirrorData.alpha.version, source: 'apkmirror' };
        console.log('Android alpha (APKMirror)', apkMirrorData.alpha.version);
      }
    }
  }

  // 7. Discord min version (informational)
  const minVersion = await take(minVersionTask).catch(() => null);
  if (minVersion) {
    console.log('Discord Android min version:', minVersion);
    sources.discordMinVersion = minVersion;
  }

  // Repli TestFlight : le fichier était lu auparavant mais sa valeur n'était
  // jamais passée au classificateur. Ne le montrer que s'il reste en avance
  // sur l'App Store et qu'aucune OTA actuelle n'est plus récente.
  const testFlightBeta = await take(testFlightTask).catch(() => null);
  if (testFlightBeta) sources.testflight = testFlightBeta.version;
  const iosBetaFallback = selectIosBetaFallback(
    iosStoreVersion,
    iosOta,
    preferNewerTrackVersion(savedExternalData?.ios?.beta, testFlightBeta),
  );
  if (iosBetaFallback) {
    sources.iosBetaFallback = iosBetaFallback;
    console.log('iOS beta (fallback)', iosBetaFallback.version, 'from', savedExternalData?.updatedAt || 'saved state');
  }

  // 8. Classify iOS channels (stable + beta)
  const iosClassified = classifyIosChannels(iosStoreVersion, iosStoreData, iosOta, iosBetaFallback);
  const currentIosBeta = iosClassified.find((channel) => channel.channel === 'beta' && channel.version);
  if (currentIosBeta) {
    savedExternalData = mergeExternalVersionData(savedExternalData, {
      updatedAt: checkedAt,
      sources: { iosOta: { lastAccessible: true } },
      ios: {
        beta: {
          version: currentIosBeta.version,
          build: currentIosBeta.build || null,
          commit: currentIosBeta.commit || null,
          releaseName: currentIosBeta.releaseName || null,
          source: currentIosBeta.source || 'discord_ota_manifest',
          checkedAt,
        },
      },
    });
    await saveExternalVersions(savedExternalData);
  }
  for (const c of iosClassified) {
    channels.push({ ...c, checkedAt });
  }

  // 9. Classify Android channels (stable + beta + alpha)
  const androidClassified = classifyAndroidChannels(
    androidStoreVersion, androidOta, externalBeta, externalAlpha,
    { storeSource: androidStoreSource },
  );
  for (const c of androidClassified) {
    channels.push({ ...c, checkedAt });
  }

  // Vignette (icône Discord) pour tous les canaux qui n'en ont pas
  for (const c of channels) {
    if (!c.artwork) c.artwork = iosStoreData?.artwork || null;
  }

  // Print summary
  for (const c of channels) {
    console.log(
      `  ${c.platform}/${c.channel}: ${c.version || 'n/a'}${c.build ? ` [${c.build}]` : ''}`,
    );
  }

  return { scrapedAt: checkedAt, channels, otaIndex, sources };
}

// ── Change detection ──────────────────────────────────

/**
 * Versions publiées strictement entre `from` et `to` pour un canal, d'après
 * les index connus (OTA Discord, commits de datamining). Sert à ne jamais
 * « oublier » une version sortie entre deux runs.
 */
function intermediateVersions(snapshot, channel, from, to) {
  if (!from || !to || cmpVersion(to, from) <= 0) return [];
  const pool = new Set();
  const plat = channel.platform;
  const track = channel.channel;
  const ota = (snapshot && snapshot.otaIndex && snapshot.otaIndex[plat]) || [];
  for (const v of ota) {
    if (!v || !v.version) continue;
    if (plat === 'android') {
      const d = decodeAndroidBuild(v.build);
      const t = d ? d.track : 0;
      const want = track === 'stable' ? 0 : track === 'beta' ? 1 : 2;
      if (t !== want) continue;
    } else if (track !== 'stable' && track !== 'beta') continue;
    pool.add(v.version);
  }
  const tv = snapshot && snapshot.sources && snapshot.sources.androidTrackVersions;
  if (plat === 'android' && tv && Array.isArray(tv[track])) for (const v of tv[track]) pool.add(v);
  return [...pool]
    .filter((v) => cmpVersion(v, from) > 0 && cmpVersion(v, to) < 0)
    .sort((a, b) => cmpVersion(a, b));
}

function detectChanges(previous, snapshot) {
  const changes = [];
  const notified = new Set((previous?.notifiedFingerprints || []).map(String));
  const prevMap = new Map();
  for (const c of previous?.channels || []) {
    if (c && c.version) prevMap.set(channelKey(c), c);
  }

  for (const c of snapshot?.channels || []) {
    if (!c?.version || c.stale) continue;
    const key = channelKey(c);
    const fp = versionFingerprint(c);
    if (!fp) continue;
    const prev = prevMap.get(key);
    if (
      prev && prev.version && cmpVersion(c.version, prev.version) === 0 &&
      c.build && prev.build && String(c.build) !== String(prev.build)
    ) {
      // Même version, nouveau build (re-publication / hotfix OTA) : annoncé une fois.
      const rfp = `${fp}|${c.build}`;
      if (!notified.has(rfp)) changes.push({ type: 'rebuild', channel: c, previous: prev, fp: rfp });
      continue;
    }
    if (notified.has(fp)) continue;

    if (!prev || !prev.version) {
      changes.push({ type: 'new', channel: c, previous: null, fp });
      continue;
    }
    if (cmpVersion(c.version, prev.version) > 0) {
      const skipped = intermediateVersions(snapshot, c, prev.version, c.version);
      changes.push({ type: 'updated', channel: c, previous: prev, fp, ...(skipped.length ? { skipped } : {}) });
    }
  }

  return { changes, notified };
}

/** Ne jamais remplacer une version connue par une réponse momentanément vide. */
function preserveUnavailableChannels(previous, snapshot) {
  const current = Array.isArray(snapshot?.channels) ? snapshot.channels : [];
  const currentKeys = new Set(current.map((c) => channelKey(c)));
  const previousByKey = new Map(
    (Array.isArray(previous?.channels) ? previous.channels : [])
      .filter((c) => c && c.version)
      .map((c) => [channelKey(c), c]),
  );
  const result = current.map((channel) => {
    if (channel?.version) return channel;
    const old = previousByKey.get(channelKey(channel || {}));
    if (!old) return channel;
    return {
      ...old,
      stale: true,
      staleReason: 'No current version from available sources',
    };
  });
  for (const [key, old] of previousByKey) {
    if (currentKeys.has(key)) continue;
    result.push({
      ...old,
      stale: true,
      staleReason: 'Channel missing from current source response',
    });
  }
  snapshot.channels = result;
  return snapshot;
}

/**
 * Une version qui recule est un artefact de source (miroir périmé, réponse
 * partielle), pas une release. La conserver évite de réécrire un état plus bas
 * puis de re-notifier la même version au run suivant.
 */
function preserveRegressedChannels(previous, snapshot) {
  const current = Array.isArray(snapshot?.channels) ? snapshot.channels : [];
  const previousByKey = new Map(
    (Array.isArray(previous?.channels) ? previous.channels : [])
      .filter((channel) => channel && channel.version)
      .map((channel) => [channelKey(channel), channel]),
  );
  snapshot.channels = current.map((channel) => {
    if (!channel || !channel.version) return channel;
    const old = previousByKey.get(channelKey(channel));
    if (!old || !old.version) return channel;
    if (cmpVersion(channel.version, old.version) >= 0) return channel;
    console.warn(
      `Mobile ${channelKey(channel)}: version régressée ignorée (${channel.version} < ${old.version})`,
    );
    return {
      ...old,
      stale: true,
      staleReason: `Version régressée ignorée (${channel.version})`,
    };
  });
  return snapshot;
}

// ── Notifications ─────────────────────────────────────

/**
 * Décode un build number Android au format Discord :
 *   MMM T NN PPPPPPPPP  (ex. 35000800463173 → 350 / 0 / 08 / 00463173)
 *   → version 350.8 · track 0 = stable (0=stable, 1=beta, 2=alpha, 3=dev)
 */
function decodeAndroidBuild(build) {
  const m = String(build || '').match(/^(\d{3})(\d)(\d{2})(\d{8})$/);
  if (!m) return null;
  const trackNames = { 0: 'stable', 1: 'beta', 2: 'alpha', 3: 'dev' };
  return {
    version: `${Number(m[1])}.${Number(m[3])}`,
    track: Number(m[2]),
    trackName: trackNames[Number(m[2])] || 'unknown',
  };
}

/** Couleur d'accent par canal (style release tracker). */
function colorFor(channel) {
  if (channel === 'alpha') return 0xfee75c;
  if (channel === 'beta') return 0xe67e22;
  return 0x57f287;
}

const CHANNEL_EMOJI = { stable: '🟢', beta: '🟠', alpha: '🟡' };
const PLATFORM_EMOJI = { ios: '🍎', android: '🤖' };

function platformLabel(c) {
  return c.platform === 'ios' ? 'iOS' : 'Android';
}

// Messages en français, comme le reste des cartes (statut, actus, quêtes…).
// Les noms propres (App Store, TestFlight, Stable/Beta/Alpha) restent tels quels.
function releaseTitle(c) {
  if (c.platform === 'ios') return c.channel === 'beta' ? 'Nouvelle version TestFlight' : 'Nouvelle version App Store';
  return `Nouvelle version Android ${trackName(c)}`;
}

function trackName(c) {
  if (c.channel === 'beta') return 'Beta';
  if (c.channel === 'alpha') return 'Alpha';
  return 'Stable';
}

/** Nature du bump : « major » (346 → 347), « minor » (346.1 → 346.2) ou null. */
function bumpKind(from, to) {
  if (!from || !to) return null;
  const a = parseVersion(from);
  const b = parseVersion(to);
  if (b[0] !== a[0]) return 'major';
  return cmpVersion(to, from) > 0 ? 'minor' : null;
}

/** Timestamp Discord (<t:…:f> · <t:…:R>) — s'affiche dans le fuseau du lecteur. */
function discordTime(iso, withRelative = true) {
  const t = Date.parse(iso || '');
  if (!Number.isFinite(t)) return null;
  const s = Math.floor(t / 1000);
  return withRelative ? `<t:${s}:f> · <t:${s}:R>` : `<t:${s}:f>`;
}

/** Coupe un texte à `max` caractères sur une fin de ligne / de mot. */
function trimText(text, max) {
  const s = String(text || '').replace(/\r/g, '').trim();
  if (s.length <= max) return s;
  let cut = s.slice(0, max);
  const nl = cut.lastIndexOf('\n');
  const sp = cut.lastIndexOf(' ');
  if (nl > max * 0.6) cut = cut.slice(0, nl);
  else if (sp > max * 0.6) cut = cut.slice(0, sp);
  return cut.trimEnd() + '…';
}

/**
 * URL d'image réellement affichable : http(s), hôte public, sans espace.
 * Une illustration invalide faisait rejeter toute la carte par Discord (400),
 * donc la release n'était jamais annoncée. Mieux vaut une carte sans vignette.
 */
function safeArtworkUrl(url) {
  const s = String(url == null ? '' : url).trim();
  if (!s || s.length > 2048) return null;
  if (/[\s<>"']/.test(s) || !/^https?:\/\//i.test(s)) return null;
  try {
    const parsed = new URL(s);
    const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
    if (!host || host === 'localhost' || host.endsWith('.localhost')) return null;
    if (!host.startsWith('[') && !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) && !host.includes('.')) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

const SOURCE_LABELS = {
  itunes_lookup: 'App Store',
  discord_ota_manifest: 'Discord OTA',
  aptoide: 'Aptoide',
  apkmirror: 'APKMirror',
  apkcombo: 'APKCombo',
  apkpure: 'APKPure',
  play_html: 'Google Play',
  store: 'Store',
  datamining_commits: 'commits de datamining Android',
  testflight_fallback: 'TestFlight (secours)',
};

/** Boutons de liens d'une release (max 5 par ActionRow). */
function releaseButtons(c) {
  const buttons = [];
  if (c.platform === 'ios') {
    buttons.push(linkButton('App Store', c.channel === 'stable' && c.storeUrl ? c.storeUrl : `https://apps.apple.com/app/id${IOS_APP_ID}`));
    if (c.channel === 'beta') buttons.push(linkButton('Rejoindre TestFlight', TESTFLIGHT_URL));
  } else {
    buttons.push(linkButton('Google Play', PLAY_STORE_URL));
    if (c.channel === 'beta' || c.channel === 'alpha') {
      buttons.push(linkButton('APKMirror', APKMIRROR_UPLOADS_URL));
      buttons.push(linkButton('Aptoide', APTOIDE_VERSIONS_URL));
    }
  }
  return buttons.slice(0, 5);
}

/**
 * Construit les composants Components V2 d'un message de release :
 *
 *   ┌ ## Nouvelle version App Store                   [icône]
 *   │ **Discord iOS** · Stable · Mise à jour mineure
 *   │ ### 346.0 → 347.0
 *   ├──────────
 *   │ **Build** · **Commit** · **Taille** · **Requiert** · **Publiée** · **Détectée**
 *   ├──────────
 *   │ **Nouveautés** (citation)
 *   │ [App Store] [Rejoindre TestFlight]
 *   └ -# Datamining · Mobile · source
 *
 * (Les emojis du code sont retirés à l'envoi : règle « aucun emoji ».)
 */
function buildReleaseComponents(ch) {
  const c = ch.channel;
  const prevVersion = ch.previous && ch.previous.version ? ch.previous.version : null;
  const isNew = ch.type === 'new' || !prevVersion;
  const kind = isNew ? 'Première détection' : ch.type === 'rebuild' ? 'Nouveau build' : bumpKind(prevVersion, c.version) === 'major' ? 'Mise à jour majeure' : 'Mise à jour mineure';

  const header = [
    `## ${PLATFORM_EMOJI[c.platform] || '📱'} ${releaseTitle(c)}`,
    `${CHANNEL_EMOJI[c.channel] || '⚪'} **Discord ${platformLabel(c)}** · ${trackName(c)} · ${kind}`,
    isNew || ch.type === 'rebuild' ? `### ${c.version}` : `### ${prevVersion} → ${c.version}`,
  ].join('\n');

  const comps = [];
  const artwork = safeArtworkUrl(c.artwork);
  if (artwork) {
    comps.push({
      type: 9, // Section
      components: [textDisplay(header)],
      accessory: { type: 11, media: { url: artwork } }, // Thumbnail
    });
  } else {
    comps.push(textDisplay(header));
  }

  const lines = [];
  if (c.build) {
    const decoded = c.platform === 'android' ? decodeAndroidBuild(c.build) : null;
    lines.push(`**Build** · \`${c.build}\`${decoded ? ` · canal ${decoded.track} (${decoded.trackName})` : ''}`);
  }
  if (ch.type === 'rebuild' && ch.previous && ch.previous.build) {
    lines.push(`**Build précédent** · \`${ch.previous.build}\``);
  }
  if (Array.isArray(ch.skipped) && ch.skipped.length) {
    lines.push(`**Aussi publiées depuis le dernier contrôle** · ${ch.skipped.slice(0, 15).map((v) => `\`${v}\``).join(', ')}${ch.skipped.length > 15 ? ` +${ch.skipped.length - 15}` : ''}`);
  }
  if (c.releaseName) lines.push(`**Nom de version** · \`${String(c.releaseName).slice(0, 60)}\``);
  if (c.commit) lines.push(`**Commit** · \`${String(c.commit).slice(0, 12)}\``);
  if (c.size) lines.push(`**Taille** · ${c.size}`);
  if (c.requires) lines.push(`**Requiert** · ${c.requires}`);
  const released = c.releaseDate ? discordTime(c.releaseDate) : null;
  if (released) lines.push(`**Publiée** · ${released}`);
  const detected = discordTime(c.checkedAt || new Date().toISOString());
  if (detected) lines.push(`**Détectée** · ${detected}`);
  if (lines.length) {
    comps.push(separator(true, 1));
    comps.push(textDisplay(lines.join('\n')));
  }

  if (c.releaseNotes) {
    const notes = trimText(c.releaseNotes, 700)
      .split('\n')
      .map((l) => `> ${l}`)
      .join('\n');
    comps.push(separator(true, 1));
    comps.push(textDisplay(`**Nouveautés**\n${notes}`));
  }

  const buttons = releaseButtons(c);
  if (buttons.length) comps.push({ type: 1, components: buttons });

  const src = SOURCE_LABELS[c.source] || c.source || null;
  const footer = ['Datamining', 'Mobile', `${platformLabel(c)} ${trackName(c)}`];
  if (src) footer.push(`source : ${src}`);
  if (c.note) footer.push(String(c.note).slice(0, 80));
  comps.push(textDisplay(`-# ${footer.join(' · ')}`));
  return comps;
}

/**
 * Résumé Components V2 quand plusieurs canaux bougent dans le même run :
 * une ligne par canal, groupées par plateforme.
 */
function buildSummaryComponents(changes) {
  const byPlatform = { ios: [], android: [] };
  for (const ch of changes) {
    const c = ch.channel;
    const prev = ch.previous && ch.previous.version ? ch.previous.version : null;
    const arrow = prev ? `${prev} → **${c.version}**` : `**${c.version}** (nouvelle)`;
    const line = `${CHANNEL_EMOJI[c.channel] || '⚪'} **${trackName(c)}** · ${arrow}${c.build ? ` · \`${c.build}\`` : ''}`;
    (byPlatform[c.platform] || (byPlatform[c.platform] = [])).push(line);
  }
  const n = changes.length;
  const comps = [textDisplay(`## 📱 Discord Mobile · ${n} nouvelle${n > 1 ? 's' : ''} version${n > 1 ? 's' : ''}`)];
  for (const plat of Object.keys(byPlatform)) {
    const lines = byPlatform[plat];
    if (!lines.length) continue;
    comps.push(separator(true, 1));
    comps.push(textDisplay(`**${PLATFORM_EMOJI[plat] || '📱'} ${plat === 'ios' ? 'iOS' : 'Android'}**\n${lines.join('\n')}`));
  }
  comps.push(textDisplay('-# Datamining · Mobile · versions'));
  return comps;
}

/** Envoie un payload Components V2 (boutons inclus) sur la webhook. */
async function postComponents(components, accentColor) {
  if (!WEBHOOK_URL) return false;
  const messages = chunkIntoMessages(components, accentColor, true);
  const url = withComponentsUrl(WEBHOOK_URL);
  for (const componentsMsg of messages) {
    const r = await sendWebhook(url, {
      username: BOT_NAME,
      avatar_url: BOT_AVATAR,
      flags: IS_COMPONENTS_V2_FLAG,
      components: componentsMsg,
    }, { identity: 'mobile', label: 'mobile', timeoutMs: 30000, minGapMs: 200 });
    if (!r.ok) {
      if (r.status >= 400 && r.status < 500 && r.status !== 429) {
        throw new Error('Webhook HTTP ' + r.status);
      }
      throw new Error('Webhook failed after retries');
    }
  }
  return true;
}

/** Ordre d'affichage : iOS puis Android, stable → beta → alpha. */
function sortChanges(changes) {
  const pOrder = { ios: 0, android: 1 };
  const cOrder = { stable: 0, beta: 1, alpha: 2 };
  return [...changes].sort((a, b) =>
    (pOrder[a.channel.platform] ?? 9) - (pOrder[b.channel.platform] ?? 9) ||
    (cOrder[a.channel.channel] ?? 9) - (cOrder[b.channel.channel] ?? 9));
}

/**
 * Envoie les notifs : un résumé uniquement s'il y a plusieurs releases,
 * puis 1 message Components V2 par release (icône, détails, boutons).
 */
async function notify(changes) {
  if (!WEBHOOK_URL || !changes.length) return;
  const r = await deliverChanges(changes);
  if (r.error) throw r.error;
}

/**
 * Envoie les releases une par une et rapporte précisément ce qui est parti.
 * Avant : un échec sur la 3e release faisait rejouer les 2 premières au run
 * suivant (doublons), car rien n'indiquait lesquelles étaient déjà livrées.
 * @returns {Promise<{sent:object[],failed:object[],error:Error|null}>}
 */
async function deliverChanges(changes, post = postComponents) {
  const ordered = sortChanges(changes || []);
  const sent = [];
  if (!ordered.length) return { sent, failed: [], error: null };
  try {
    if (ordered.length > 1) await post(buildSummaryComponents(ordered), 0x5865f2);
    for (const ch of ordered) {
      await post(buildReleaseComponents(ch), colorFor(ch.channel.channel));
      sent.push(ch);
    }
  } catch (error) {
    const done = new Set(sent);
    return { sent, failed: ordered.filter((ch) => !done.has(ch)), error };
  }
  return { sent, failed: [], error: null };
}

/**
 * Remet l'ancienne version des canaux dont la notification a échoué, pour que
 * le run suivant les redétecte même si cet état est enregistré. Sans cela la
 * nouvelle version était écrite sans avoir été annoncée : jamais renvoyée.
 */
function holdBackFailedChannels(snapshot, failed) {
  const byKey = new Map((failed || []).map((ch) => [channelKey(ch.channel), ch]));
  if (!byKey.size) return snapshot;
  snapshot.channels = (snapshot.channels || [])
    .map((c) => {
      const ch = byKey.get(channelKey(c));
      if (!ch) return c;
      return ch.previous || null; // canal inédit : retiré, il sera « new » au prochain run
    })
    .filter(Boolean);
  return snapshot;
}

const changeSummary = (c) => ({
  type: c.type,
  key: channelKey(c.channel),
  from: c.previous?.version || null,
  to: c.channel.version,
  build: c.channel.build || null,
});

// ── Main ──────────────────────────────────────────────

async function main() {
  if (PAUSED) {
    console.log('=== Mobile Versions ===');
    console.log('PAUSED — no scrape / no webhooks');
    console.log('Set MOBILE_VERSIONS_PAUSED=0 to re-enable');
    console.log('=== Mobile versions done (paused) ===');
    return;
  }

  await fs.ensureDir(DATA_DIR);
  let previous = null;
  if (await fs.pathExists(STATE_FILE)) {
    try {
      previous = await fs.readJson(STATE_FILE);
    } catch (e) {
      console.warn('loadPrevious: failed to read', STATE_FILE, '-', e.message);
    }
  }

  console.log('=== Mobile Versions ===');
  console.log('Webhook:', WEBHOOK_URL ? 'set (' + WEBHOOK_SOURCE + ')' : 'MISSING');
  const snapshot = preserveRegressedChannels(
    previous,
    preserveUnavailableChannels(previous, await collectAll(previous)),
  );

  const hadPriorState =
    previous &&
    ((previous.notifiedFingerprints && previous.notifiedFingerprints.length) ||
      (previous.channels || []).some((c) => c && c.version));

  const { changes, notified } = detectChanges(previous, snapshot);

  for (const fp of previous?.notifiedFingerprints || []) {
    notified.add(String(fp));
  }

  const history = previous?.history || [];
  const willNotify = hadPriorState && changes.length > 0 && !!WEBHOOK_URL;
  // Versions détectées mais non envoyables faute de webhook : elles ne doivent
  // pas être acquittées, sinon elles seraient perdues définitivement.
  const skippedNoWebhook = hadPriorState && changes.length > 0 && !WEBHOOK_URL;

  console.log(
    'Candidates:', changes.length,
    '| hadPriorState:', !!hadPriorState,
    '| prior fingerprints:', notified.size,
  );

  if (!hadPriorState) {
    console.log('Seed run - no webhook; recording fingerprints');
    for (const c of snapshot.channels) {
      const fp = versionFingerprint(c);
      if (fp) { notified.delete(fp); notified.add(fp); }
    }
  } else if (skippedNoWebhook) {
    // Aucun webhook configuré : on restaure l'ancienne version des canaux
    // concernés pour les redétecter au run suivant, quand l'envoi sera possible.
    holdBackFailedChannels(snapshot, changes);
    console.warn(
      'NOTIFY_SKIP: webhook manquant -',
      changes.length,
      'release(s) non acquittée(s), renvoyée(s) dès qu\'un webhook est configuré',
    );
  } else if (willNotify) {
    const record = (list) => {
      for (const ch of list) {
        if (ch.fp) notified.add(ch.fp);
        history.unshift({
          at: snapshot.scrapedAt,
          key: channelKey(ch.channel),
          from: ch.previous?.version || null,
          to: ch.channel.version,
          build: ch.channel.build || null,
        });
      }
    };
    const outcome = await deliverChanges(changes);
    if (outcome.error) {
      // Livrées : acquittées (pas de doublon). Échouées : ancienne version
      // conservée (pas de perte), elles repartent au prochain run.
      const delivered = new Set(outcome.sent);
      record(changes.filter((ch) => delivered.has(ch)));
      holdBackFailedChannels(snapshot, outcome.failed);
      snapshot.history = history.slice(0, 100);
      snapshot.previousScrapedAt = previous?.scrapedAt || null;
      snapshot.notifiedFingerprints = trimRecent(notified, 2000);
      snapshot.changes = outcome.sent.map(changeSummary);
      snapshot.paused = false;
      snapshot.notifyOk = false;
      await writeJsonAtomic(STATE_FILE, snapshot, 2);
      console.warn(
        'NOTIFY_FAIL:', outcome.error.message,
        `- ${outcome.sent.length} livrée(s) et acquittée(s), ${outcome.failed.length} à renvoyer au prochain run`,
      );
      process.exit(2);
    }
    record(changes);
    for (const c of snapshot.channels) {
      const fp = versionFingerprint(c);
      if (fp) { notified.delete(fp); notified.add(fp); }
    }
  } else {
    console.log('No version bumps - no webhook');
    for (const c of snapshot.channels) {
      const fp = versionFingerprint(c);
      if (fp) { notified.delete(fp); notified.add(fp); }
    }
  }

  snapshot.history = history.slice(0, 100);
  snapshot.previousScrapedAt = previous?.scrapedAt || null;
  snapshot.notifiedFingerprints = trimRecent(notified, 2000);
  snapshot.changes = willNotify ? changes.map(changeSummary) : [];
  snapshot.paused = false;
  snapshot.notifyOk = !skippedNoWebhook;

  await writeJsonAtomic(STATE_FILE, snapshot, 2);
  console.log('=== Mobile versions done ===');
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}

module.exports = {
  main,
  parseVersion,
  fetchText,
  fetchJson,
  setFetchImpl,
  resetFetchImpl,
  probeOta,
  otaCenterMajors,
  iosStable,
  androidFromStores,
  collectAll,
  preserveRegressedChannels,
  cmpVersion,
  bumpKind,
  decodeAndroidBuild,
  parseAndroidDataminingCommits,
  androidFromDataminingRepo,
  parseAptoideApiVersions,
  androidFromAptoideApi,
  parseApkMirrorFeed,
  androidFromApkMirrorFeed,
  iosBetaFromTestFlight,
  preferNewerTrackVersion,
  mergeExternalVersionData,
  classifyAndroidChannels,
  selectIosBetaFallback,
  classifyIosChannels,
  detectChanges,
  intermediateVersions,
  notify,
  deliverChanges,
  holdBackFailedChannels,
  preserveUnavailableChannels,
  buildReleaseComponents,
  buildSummaryComponents,
  sortChanges,
  trimText,
  discordTime,
  colorFor,
};
