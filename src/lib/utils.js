/**
 * Shared utility functions used across all scraper scripts.
 *
 * Centralises: sleep, redactSecrets, common constants.
 * Prevents drift between scripts that previously each defined their own copy.
 */

/**
 * Compatibilité des noms de webhook : le `WEBHOOK_URL` historique (README,
 * déclencheurs Python) alimente `DISCORD_WEBHOOK_URL`, la variable lue par le
 * scrape et par la porte d'avancement d'état. Sans cela, un déploiement qui ne
 * définit que `WEBHOOK_URL` ne notifiait rien et ne faisait jamais avancer
 * l'état (`NOTIFY_CONFIG_ERROR` à chaque run).
 * Appliqué au chargement de ce module, lui-même importé avant toute lecture de
 * l'environnement par les entrypoints.
 */
function resolveWebhookUrl(env = process.env) {
  for (const name of ['DISCORD_WEBHOOK_URL', 'WEBHOOK_URL']) {
    const v = env && env[name];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return '';
}

const RUNTIME_WEBHOOK_URL = resolveWebhookUrl();
if (RUNTIME_WEBHOOK_URL && !String(process.env.DISCORD_WEBHOOK_URL || '').trim()) {
  process.env.DISCORD_WEBHOOK_URL = RUNTIME_WEBHOOK_URL;
}

/** Default User-Agent for all HTTP requests to Discord. */
const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/** Default bot name shown on Discord webhook messages. */
const DEFAULT_BOT_NAME = process.env.ORBIT_BOT_NAME || 'Datamining';
// Avatars hébergés dans le dépôt (assets/webhook-avatars/, servis par
// raw.githubusercontent) : plus de dépendance à files.manuscdn.com dont les
// fichiers de session peuvent expirer → avatars de webhook cassés.
const AVATAR_BASE =
  'https://raw.githubusercontent.com/jbouzeau7-max/discord-canary-scraper/main/assets/webhook-avatars';
/** Default webhook icon URL (icône « experiments »). */
const DEFAULT_WEBHOOK_ICON_URL = `${AVATAR_BASE}/experiments.png?v=2`;
/** Default avatar URL for webhook messages. */
const DEFAULT_AVATAR_URL =
  process.env.ORBIT_AVATAR_URL ||
  DEFAULT_WEBHOOK_ICON_URL;
/** Default avatar for mobile/blog/quest scripts. */
const DEFAULT_MOBILE_AVATAR =
  process.env.ORBIT_BOT_AVATAR ||
  `${AVATAR_BASE}/mobile.png?v=2`;

/**
 * Promise-based sleep.
 * @param {number} ms - milliseconds to wait
 * @returns {Promise<void>}
 */
function sleep(ms) {
  const n = Number(ms);
  return new Promise((r) => setTimeout(r, Number.isFinite(n) && n > 0 ? n : 0));
}

/**
 * Lit une variable d'environnement numérique de façon sûre.
 * Une valeur vide, non numérique ou infinie retombe sur `fallback`
 * (avant : `Number('abc' || 32)` → NaN → 0 worker / boucles cassées).
 * @param {string} name
 * @param {number} fallback
 * @param {{min?: number, max?: number, int?: boolean}} [opts]
 * @returns {number}
 */
function envNumber(name, fallback, opts) {
  // opts = null (appelant explicite) ne doit pas planter sur opts.int.
  const o = opts && typeof opts === 'object' ? opts : {};
  const raw = process.env[name];
  let v = raw == null || String(raw).trim() === '' ? NaN : Number(raw);
  if (!Number.isFinite(v)) v = fallback;
  if (o.int && Number.isFinite(v)) v = Math.trunc(v);
  if (o.min != null) v = Math.max(o.min, v);
  if (o.max != null) v = Math.min(o.max, v);
  return v;
}

/**
 * Redact Discord tokens and JWTs from error messages before logging.
 * @param {string|Error} msg - message or error to redact
 * @returns {string} redacted message
 */
function redactSecrets(msg) {
  return String(msg || '')
    .replace(/[\w-]{20,}\.[\w-]{5,}\.[\w-]{10,}/g, '[REDACTED_JWT]')
    .replace(/mfa\.[\w-]{20,}/gi, '[REDACTED_TOKEN]')
    .replace(/Bot\s+[\w.-]{20,}/gi, 'Bot [REDACTED]');
}

/**
 * Keep the `max` most recently inserted ids of a Set / array (insertion order).
 * Replaces the former `[...set].sort().slice(-max)` pattern, which evicted ids
 * by lexicographic order (hashes → random eviction) and caused re-notifications.
 * @param {Iterable<string>} ids
 * @param {number} max
 * @returns {string[]}
 */
function trimRecent(ids, max) {
  const arr = [...new Set(Array.from(ids || [], String))];
  return max > 0 && arr.length > max ? arr.slice(arr.length - max) : arr;
}

/**
 * ISO string for a date-ish value, or `fallback` when missing/unparseable.
 * `new Date(bad).toISOString()` throws RangeError and used to abort whole runs
 * on a single malformed feed date.
 */
function safeIso(v, fallback = null) {
  if (v == null || v === '') return fallback;
  const d = new Date(v);
  return Number.isFinite(d.getTime()) ? d.toISOString() : fallback;
}

/** Trim sorted ids in place to `max`, keeping keys present in `current` first. */
function capKnownIds(ids, max, current) {
  if (ids.length <= max) return ids;
  const cur = current || {};
  const live = ids.filter((k) => Object.prototype.hasOwnProperty.call(cur, k));
  const liveSet = new Set(live);
  const rest = ids.filter((k) => !liveSet.has(k));
  const keep = new Set([...live, ...rest.slice(rest.length - Math.max(0, max - live.length))]);
  const out = ids.filter((k) => keep.has(k));
  ids.length = 0;
  ids.push(...out);
  return ids;
}

module.exports = {
  capKnownIds,
  safeIso,
  trimRecent,
  sleep,
  envNumber,
  resolveWebhookUrl,
  redactSecrets,
  DEFAULT_UA,
  DEFAULT_BOT_NAME,
  DEFAULT_AVATAR_URL,
  DEFAULT_MOBILE_AVATAR,
};
