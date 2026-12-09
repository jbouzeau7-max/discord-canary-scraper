#!/usr/bin/env node
/**
 * Builds du client Phoenix (Discord natif, Rust + GPUI) → webhook.
 *
 * Source : le manifeste officiel que le client interroge lui-même.
 *   https://updates.discord.com/distributions/phoenix/manifests/latest
 *           ?channel=<canal>&platform=<os>&arch=<arch>
 *
 * Un manifeste ne coûte que quelques centaines d'octets et donne, par cible :
 * numéro de build, empreinte SHA-256, taille de l'installeur, URL signée et
 * liste des deltas disponibles (de quelle version, pour quelle taille).
 *
 * Le paquet complet (`full.distro`) est une archive Brotli→tar. Quand un
 * nouveau build apparaît, on la télécharge une fois pour en tirer de vraies
 * mesures, pas des estimations :
 *   - version de compilation (`0.1.0-dev.<horodatage>.g<commit>`) et branche,
 *   - chemins de sources Rust et liste des crates internes,
 *   - table d'imports PE (DLL + fonctions) sur Windows,
 *   - liste des fichiers du paquet et de leurs empreintes (diff fichier/fichier
 *     avec le build précédent).
 *
 * Tout est comparé au build précédent : les chiffres du message sont des
 * écarts mesurés, jamais des totaux bruts sans repère.
 *
 * Secret : PHOENIX_WEBHOOK_URL (repli BUILD_WEBHOOK_URL, puis
 * DISCORD_WEBHOOK_URL).
 * État : data/phoenix_builds.json (commité par le workflow).
 */
'use strict';

const fs = require('fs-extra');
const path = require('path');
const crypto = require('crypto');
const { sendWebhook, withComponentsUrl } = require('./lib/webhook');
const { IS_COMPONENTS_V2_FLAG, textDisplay, container, linkButton } = require('./lib/components_v2');
const { writeJsonAtomic } = require('./lib/atomic');
const { fetchJsonWithRetry, fetchWithRetry } = require('./lib/http');
const { readDistro, readDeltaManifest, describeDistro } = require('./lib/phoenix_distro');
const { analyzeBinary, detectFormat } = require('./lib/phoenix_binary');
const { DEFAULT_UA, envNumber } = require('./lib/utils');

const WEBHOOK =
  process.env.PHOENIX_WEBHOOK_URL || process.env.BUILD_WEBHOOK_URL || process.env.DISCORD_WEBHOOK_URL || '';

const MANIFEST_URL =
  process.env.PHOENIX_MANIFEST_URL || 'https://updates.discord.com/distributions/phoenix/manifests/latest';
const DATA = path.join(__dirname, '..', 'data');
const STATE_FILE = process.env.PHOENIX_STATE_FILE || path.join(DATA, 'phoenix_builds.json');
const HISTORY_URL =
  process.env.PHOENIX_HISTORY_URL ||
  'https://github.com/jbouzeau7-max/discord-canary-scraper/blob/main/data/phoenix_builds.json';

const FETCH_TIMEOUT_MS = envNumber('PHOENIX_TIMEOUT_MS', 15000, { min: 1000 });
const PACKAGE_TIMEOUT_MS = envNumber('PHOENIX_PACKAGE_TIMEOUT_MS', 240000, { min: 10000 });
const MAX_EVENTS_PER_RUN = envNumber('PHOENIX_MAX_EVENTS', 4, { min: 1, int: true });
const MAX_METRICS = 12;
const MAX_BUILDS = 60;
const MAX_CHANGED_FILES = 6;
const MAX_CRATE_NAMES = 8;
const MAX_CARD_BYTES = 600 * 1024 * 1024;
const MAX_PACKAGE_BYTES = envNumber('PHOENIX_MAX_PACKAGE_BYTES', 640 * 1024 * 1024, { min: 1 });

const CHANNELS = parseList(process.env.PHOENIX_CHANNELS, ['canary']);
const PLATFORMS = parseList(process.env.PHOENIX_PLATFORMS, ['win', 'osx', 'linux']);
const ARCHS = parseList(process.env.PHOENIX_ARCHS, ['x64', 'arm64']);
const ANALYZE = process.env.PHOENIX_ANALYZE !== '0';
const ANALYZE_ON_SEED = process.env.PHOENIX_ANALYZE_ON_SEED !== '0';

const CHANNEL_STYLE = Object.freeze({
  canary: { label: 'Canary', color: 0xf5a623 },
  development: { label: 'Development', color: 0x8b5cf6 },
  ptb: { label: 'PTB', color: 0x3b82f6 },
  stable: { label: 'Stable', color: 0x22c55e },
});

const PLATFORM_LABEL = Object.freeze({ win: 'Windows', osx: 'macOS', linux: 'Linux' });
const ARCH_LABEL = Object.freeze({ x64: 'x64', arm64: 'ARM64' });

function parseList(value, fallback) {
  const raw = String(value == null ? '' : value).trim();
  if (!raw) return fallback.slice();
  const items = raw
    .split(/[\s,;]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return items.length ? [...new Set(items)] : fallback.slice();
}

function channelStyle(channel) {
  return CHANNEL_STYLE[channel] || { label: channel ? channel[0].toUpperCase() + channel.slice(1) : 'Phoenix', color: 0x88a0ff };
}

// — Formatage —

const NBSP = '\u202f';

function frInt(n) {
  if (!Number.isFinite(Number(n))) return '—';
  const [int, dec] = Math.abs(Number(n)).toFixed(0).split('.');
  return (Number(n) < 0 ? '-' : '') + int.replace(/\B(?=(\d{3})+(?!\d))/g, NBSP) + (dec || '');
}

function frSize(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return '—';
  const units = ['o', 'Ko', 'Mo', 'Go'];
  let value = n;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit++;
  }
  const digits = unit === 0 ? 0 : 1;
  return value.toFixed(digits).replace('.', ',') + ' ' + units[unit];
}

/** Écart signé, toujours lisible : `+1`, `-27`, `=` quand rien ne bouge. */
function frDelta(from, to) {
  if (from == null || to == null) return null;
  if (!Number.isFinite(Number(from)) || !Number.isFinite(Number(to))) return null;
  const d = Number(to) - Number(from);
  if (!d) return { text: '=', sign: 0, value: 0 };
  return { text: (d > 0 ? '+' : '') + frInt(d), sign: Math.sign(d), value: d };
}

function spanText(from, to) {
  if (!Number.isFinite(Number(from)) || !Number.isFinite(Number(to))) return null;
  const d = Number(to) - Number(from);
  if (!d) return '=';
  const sign = d > 0 ? '+' : '−';
  return sign + frSize(Math.abs(d));
}

function versionString(hostVersion) {
  return Array.isArray(hostVersion) ? hostVersion.join('.') : String(hostVersion || '');
}

function compareVersion(a, b) {
  const pa = String(a || '').split('.').map((x) => Number(x) || 0);
  const pb = String(b || '').split('.').map((x) => Number(x) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return Math.sign(d);
  }
  return 0;
}

function targetKey(channel, platform, arch) {
  return channel + '/' + platform + '/' + arch;
}

function metricsKey(channel, version, platform, arch) {
  return [channel, version, platform + '/' + arch].join('|');
}

function escapeMd(text) {
  return String(text == null ? '' : text).replace(/([*_`~\\|<])/g, '\\$1');
}

// — Lecture du manifeste —

/**
 * Valide et normalise un manifeste Phoenix.
 * @returns {null|{version:string,hostVersion:number[],sha256:string,size:number,url:string,deltas:Array<{from:string,size:number,url:string}>,requiredUpdate:boolean}}
 */
function parseManifest(json) {
  if (!json || typeof json !== 'object') return null;
  const full = json.full;
  if (!full || typeof full !== 'object') return null;
  const hv = full.host_version;
  if (!Array.isArray(hv) || !hv.length || !hv.every((p) => Number.isSafeInteger(p) && p >= 0)) return null;
  const sha = String(full.package_sha256 || '');
  if (!/^[a-f0-9]{64}$/i.test(sha)) return null;
  const size = Number(full.package_size);
  if (!Number.isSafeInteger(size) || size <= 0) return null;
  const url = String(full.url || '');
  if (!/^https:\/\//i.test(url)) return null;

  const deltas = [];
  if (Array.isArray(json.deltas)) {
    for (const d of json.deltas) {
      if (!d || typeof d !== 'object') continue;
      const from = d.host_version;
      if (!Array.isArray(from) || !from.length) continue;
      const dSize = Number(d.package_size);
      const dUrl = String(d.url || '');
      if (!Number.isSafeInteger(dSize) || dSize <= 0 || !/^https:\/\//i.test(dUrl)) continue;
      deltas.push({ from: versionString(from), size: dSize, url: dUrl });
    }
  }
  deltas.sort((a, b) => compareVersion(b.from, a.from));

  return {
    version: versionString(hv),
    hostVersion: hv,
    sha256: sha.toLowerCase(),
    size,
    url,
    deltas,
    requiredUpdate: json.required_update === true,
  };
}

async function fetchManifestFor(channel, platform, arch, opts = {}) {
  const url = new URL(MANIFEST_URL);
  url.searchParams.set('channel', channel);
  url.searchParams.set('platform', platform);
  url.searchParams.set('arch', arch);
  const fetchJson = opts.fetchJson || fetchJsonWithRetry;
  const data = await fetchJson(url.toString(), {
    headers: { 'User-Agent': DEFAULT_UA, Accept: 'application/json' },
    timeout: FETCH_TIMEOUT_MS,
    maxAttempts: 2,
    label: 'phoenix ' + channel + '/' + platform + '/' + arch,
  });
  const parsed = parseManifest(data);
  if (!parsed) throw new Error('manifeste inattendu');
  return parsed;
}

/**
 * Interroge toutes les cibles configurées. Une cible en erreur (404, 500 — le
 * cas de linux-arm64 aujourd'hui) est simplement absente du snapshot.
 */
async function collectSnapshot(opts = {}) {
  const targets = {};
  const errors = [];
  const channels = opts.channels || CHANNELS;
  const platforms = opts.platforms || PLATFORMS;
  const archs = opts.archs || ARCHS;
  for (const channel of channels) {
    for (const platform of platforms) {
      for (const arch of archs) {
        const key = targetKey(channel, platform, arch);
        try {
          const manifest = await fetchManifestFor(channel, platform, arch, opts);
          targets[key] = { channel, platform, arch, ...manifest };
        } catch (e) {
          errors.push({ key, message: String((e && e.message) || e).slice(0, 120) });
        }
      }
    }
  }
  return { targets, errors, at: opts.now == null ? Date.now() : opts.now };
}

// — État —

function emptyState() {
  return { version: 1, seeded: false, targets: {}, metrics: {}, builds: [] };
}

function normalizeState(raw) {
  const state = emptyState();
  if (!raw || typeof raw !== 'object') return state;
  state.seeded = raw.seeded === true;
  if (raw.targets && typeof raw.targets === 'object') {
    for (const [key, value] of Object.entries(raw.targets)) {
      if (!value || typeof value !== 'object') continue;
      if (!value.version) continue;
      state.targets[key] = {
        version: String(value.version),
        sha256: String(value.sha256 || ''),
        size: Number(value.size) || 0,
        seenAt: value.seenAt || null,
        firstSeenAt: value.firstSeenAt || value.seenAt || null,
        deltaFrom: value.deltaFrom || null,
        deltaSize: Number(value.deltaSize) || 0,
      };
    }
  }
  if (raw.metrics && typeof raw.metrics === 'object') {
    for (const [key, value] of Object.entries(raw.metrics)) {
      if (!value || typeof value !== 'object') continue;
      state.metrics[key] = value;
    }
  }
  if (Array.isArray(raw.builds)) {
    for (const b of raw.builds) {
      if (!b || typeof b !== 'object' || !b.version) continue;
      state.builds.push({ channel: String(b.channel || ''), version: String(b.version), at: b.at || null });
    }
  }
  state.builds = trimBuilds(state.builds);
  return state;
}

async function loadState() {
  try {
    if (await fs.pathExists(STATE_FILE)) return normalizeState(await fs.readJson(STATE_FILE));
  } catch (e) {
    console.warn('state illisible:', String(e.message || e).slice(0, 120));
  }
  return emptyState();
}

async function saveState(state) {
  const out = normalizeState(state);
  out.metrics = trimMetrics(out.metrics);
  await fs.ensureDir(path.dirname(STATE_FILE));
  await writeJsonAtomic(STATE_FILE, out);
}

function trimBuilds(builds) {
  const list = (Array.isArray(builds) ? builds : []).filter((b) => b && typeof b === 'object' && b.version);
  return list.length > MAX_BUILDS ? list.slice(list.length - MAX_BUILDS) : list;
}

function trimMetrics(metrics) {
  const entries = Object.entries(metrics).sort((a, b) => {
    const ta = Date.parse(a[1] && a[1].at) || 0;
    const tb = Date.parse(b[1] && b[1].at) || 0;
    return tb - ta;
  });
  return Object.fromEntries(entries.slice(0, MAX_METRICS));
}

// — Détection —

/**
 * Compare un snapshot à l'état : un événement par (canal, version).
 * Un build peut apparaître sur plusieurs cibles à la fois (vague Windows +
 * macOS + Linux) : on regroupe pour n'envoyer qu'un seul message.
 */
function diffTargets(state, snapshot, now = Date.now()) {
  const next = normalizeState(state);
  const groups = new Map();
  const events = [];

  for (const [key, current] of Object.entries(snapshot.targets || {})) {
    const previous = next.targets[key] || null;
    if (previous && previous.version === current.version && previous.sha256 === current.sha256) {
      // Rien n'a bougé : on rafraîchit juste la date de dernière observation.
      next.targets[key] = { ...previous, seenAt: new Date(now).toISOString() };
      continue;
    }
    const isNewVersion = !previous || previous.version !== current.version;
    const kind = !isNewVersion ? 'republish' : previous && compareVersion(current.version, previous.version) < 0 ? 'rollback' : 'build';
    const groupKey = current.channel + '|' + current.version;
    if (!groups.has(groupKey)) {
      groups.set(groupKey, {
        kind,
        channel: current.channel,
        version: current.version,
        previousVersion: previous ? previous.version : null,
        targets: {},
        at: now,
      });
    }
    const group = groups.get(groupKey);
    if (group.kind !== kind) group.kind = 'build';
    group.targets[current.platform + '/' + current.arch] = current;
    next.targets[key] = {
      version: current.version,
      sha256: current.sha256,
      size: current.size,
      seenAt: new Date(now).toISOString(),
      firstSeenAt: previous && previous.version === current.version && previous.firstSeenAt ? previous.firstSeenAt : new Date(now).toISOString(),
      deltaFrom: current.deltas && current.deltas.length ? current.deltas[0].from : null,
      deltaSize: current.deltas && current.deltas.length ? current.deltas[0].size : 0,
    };
  }

  for (const group of groups.values()) {
    group.previousVersion = group.previousVersion || null;
    events.push(group);
    if (!next.builds.some((b) => b.channel === group.channel && b.version === group.version)) {
      next.builds.push({ channel: group.channel, version: group.version, at: new Date(now).toISOString() });
    }
  }
  next.builds = trimBuilds(next.builds);
  events.sort((a, b) => compareVersion(b.version, a.version));
  return { events, state: next };
}

/** Intervalle médian entre les builds d'un canal (millisecondes). */
function medianCadence(builds, channel) {
  const times = builds
    .filter((b) => b.channel === channel)
    .map((b) => Date.parse(b.at) || 0)
    .filter((t) => t > 0)
    .sort((a, b) => a - b);
  const gaps = [];
  for (let i = 1; i < times.length; i++) gaps.push(times[i] - times[i - 1]);
  if (!gaps.length) return null;
  gaps.sort((a, b) => a - b);
  const mid = Math.floor(gaps.length / 2);
  return gaps.length % 2 ? gaps[mid] : Math.round((gaps[mid - 1] + gaps[mid]) / 2);
}

function humanDuration(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const minutes = Math.round(ms / 60000);
  if (minutes < 60) return minutes + ' min';
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours < 24) return rest ? hours + ' h ' + String(rest).padStart(2, '0') : hours + ' h';
  const days = Math.floor(hours / 24);
  return days + ' j ' + (hours % 24) + ' h';
}

function gapSincePreviousBuild(builds, channel, version) {
  const list = (builds || [])
    .filter((b) => b.channel === channel)
    .map((b) => ({ version: String(b.version || ''), at: Date.parse(b.at) || 0 }))
    .filter((b) => b.at > 0)
    .sort((a, b) => a.at - b.at);
  const index = list.findIndex((b) => b.version === version);
  if (index <= 0) return null;
  const gap = list[index].at - list[index - 1].at;
  return gap > 0 ? gap : null;
}

function buildsToday(builds, channel, now) {
  const day = new Date(now).toISOString().slice(0, 10);
  return builds.filter((b) => b.channel === channel && String(b.at || '').startsWith(day)).length;
}

// — Analyse du paquet —

function pickAnalysisTarget(event, wanted) {
  const keys = Object.keys(event.targets);
  if (wanted && event.targets[wanted]) return wanted;
  const order = ['win/x64', 'win/arm64', 'osx/arm64', 'osx/x64', 'linux/x64', 'linux/arm64'];
  for (const key of order) if (event.targets[key]) return key;
  return keys[0] || null;
}

function deltaManifestHashes(deltaManifest) {
  const out = {};
  if (!deltaManifest || typeof deltaManifest !== 'object' || !deltaManifest.files) return out;
  for (const [name, entry] of Object.entries(deltaManifest.files)) {
    if (!entry || typeof entry !== 'object') continue;
    const source = entry.New || entry.Existing || (entry.Bsdiff && entry.Bsdiff.hash) || null;
    const sha = source && (source.Sha256 || source.sha256);
    if (sha) out[name] = String(sha).toLowerCase();
  }
  return out;
}

/**
 * Télécharge le paquet d'un build et en tire les mesures.
 * Ne jette jamais : renvoie `{ ok:false, reason }` pour que le message parte
 * quand même, sans les chiffres.
 */
async function analyzeBuild(event, targetKeyName, opts = {}) {
  const target = event.targets[targetKeyName];
  if (!target) return { ok: false, reason: 'cible absente' };
  const download = opts.download || defaultDownload;
  const analyze = opts.analyze || ((buf) => analyzeBinary(buf));

  if (target.size > MAX_PACKAGE_BYTES) return { ok: false, reason: 'paquet trop gros' };

  let compressed;
  try {
    compressed = await download(target.url, {
      timeoutMs: PACKAGE_TIMEOUT_MS,
      expectedSize: target.size,
      maxBytes: MAX_CARD_BYTES,
    });
  } catch (e) {
    return { ok: false, reason: 'téléchargement: ' + String((e && e.message) || e).slice(0, 90) };
  }

  if (opts.verify !== false) {
    const digest = crypto.createHash('sha256').update(compressed).digest('hex');
    if (digest !== target.sha256) return { ok: false, reason: 'SHA-256 différent du manifeste' };
  }

  let distro;
  try {
    distro = readDistro(compressed);
  } catch (e) {
    return { ok: false, reason: String((e && e.message) || e).slice(0, 90) };
  }
  compressed = null;

  const summary = describeDistro(distro);
  const deltaManifest = readDeltaManifest(distro);
  const hashes = deltaManifestHashes(deltaManifest);

  const exeName = pickBinary(distro, summary);
  const binary = exeName ? distro.get(exeName) : null;

  let binaryMetrics = null;
  if (binary) {
    try {
      binaryMetrics = analyze(binary);
    } catch (e) {
      binaryMetrics = null;
      console.warn('analyse binaire impossible:', String((e && e.message) || e).slice(0, 100));
    }
  }

  return {
    ok: true,
    platform: target.platform,
    arch: target.arch,
    files: summary.files
      .filter((f) => !f.name.startsWith('delta_manifest'))
      .map((f) => ({ name: f.name.replace(/^files\//, ''), size: f.size })),
    fileCount: summary.fileCount,
    installSize: summary.installSize,
    hashes,
    binary: binaryMetrics
      ? {
          devVersion: binaryMetrics.devVersion,
          commit: binaryMetrics.commit,
          branch: binaryMetrics.branch,
          builtAt: binaryMetrics.builtAt,
          sourcePaths: binaryMetrics.sourcePaths,
          crates: binaryMetrics.crates,
          crateNames: binaryMetrics.crateNames,
          peImports: binaryMetrics.peImports,
          peDlls: binaryMetrics.peDlls,
          exeSize: (summary.files.find((f) => f.name === exeName) || {}).size || null,
        }
      : null,
  };
}

/**
 * Choisit l'exécutable à analyser.
 *
 * Le manifeste de packaging nomme l'exécutable attendu, mais sur Linux c'est un
 * lanceur de quelques dizaines d'octets et le vrai binaire vit dans `files/bin/`.
 * On retient donc le fichier déclaré s'il est crédible, sinon le plus gros
 * fichier dont l'en-tête est bien un exécutable (PE, ELF ou Mach-O).
 */
function pickBinary(distro, summary) {
  const files = summary.files || [];
  const runtime = summary.runtimeExecutable ? 'files/' + summary.runtimeExecutable : null;
  const runtimeFile = runtime ? files.find((f) => f.name === runtime) : null;
  if (runtimeFile && runtimeFile.size >= 1024 * 1024) return runtime;

  const skip = /\.(so(\.\d+)*|dll|dylib|kef|json|pak|dat|pdb|map)$/i;
  const candidates = files
    .filter((f) => f.size >= 1024 * 1024 && !skip.test(f.name) && !f.name.includes('delta_manifest'))
    .sort((a, b) => b.size - a.size);

  for (const file of candidates) {
    const data = distro.get(file.name);
    if (data && detectFormat(data) !== 'unknown') return file.name;
  }
  const fallback = files
    .filter((f) => /\.(exe|dll)$/i.test(f.name))
    .sort((a, b) => b.size - a.size)[0];
  return fallback ? fallback.name : null;
}

async function defaultDownload(url, opts = {}) {
  const res = await fetchWithRetry(url, {
    headers: { 'User-Agent': DEFAULT_UA },
    timeout: opts.timeoutMs || PACKAGE_TIMEOUT_MS,
    maxAttempts: 2,
    redirect: 'follow',
    label: 'phoenix paquet',
  });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const buf = Buffer.from(await res.arrayBuffer());
  if (opts.maxBytes && buf.length > opts.maxBytes) throw new Error('paquet anormalement gros');
  if (opts.expectedSize && buf.length !== opts.expectedSize) {
    throw new Error('taille ' + buf.length + ' ≠ ' + opts.expectedSize);
  }
  return buf;
}

/** Métriques du build précédent pour la même cible (base des écarts). */
function previousMetrics(state, channel, version, platform, arch) {
  const candidates = Object.entries(state.metrics || {})
    .filter(([key]) => key.startsWith(channel + '|') && key.endsWith('|' + platform + '/' + arch))
    .filter(([key]) => key.split('|')[1] !== version)
    .map(([key, value]) => ({ version: key.split('|')[1], value }))
    .filter((c) => compareVersion(c.version, version) < 0)
    .sort((a, b) => compareVersion(b.version, a.version));
  return candidates.length ? candidates[0].value : null;
}

// — Rendu —

function frTime(unixSeconds) {
  return '<t:' + Math.floor(unixSeconds) + ':R>';
}

function metricLine(label, value, delta) {
  const parts = ['**' + label + '** ' + value];
  if (delta && delta.text) parts.push('`' + delta.text + '`');
  return parts.join(' ');
}

function fileDiffLines(files, hashes, previousHashes, previousFiles) {
  if (!hashes || !Object.keys(hashes).length) return null;
  const changed = [];
  const names = new Set([...Object.keys(hashes), ...Object.keys(previousHashes || {})]);
  for (const name of names) {
    const now = hashes[name];
    const before = (previousHashes || {})[name];
    if (now && before && now === before) continue;
    if (!now && before) {
      changed.push({ name, removed: true, delta: 0 });
      continue;
    }
    const sizeNow = (files.find((f) => f.name === name) || {}).size || 0;
    const sizeBefore = ((previousFiles || []).find((f) => f.name === name) || {}).size || 0;
    changed.push({ name, delta: sizeNow - sizeBefore });
  }
  if (!changed.length) return null;
  changed.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
  return { total: changed.length, items: changed.slice(0, MAX_CHANGED_FILES) };
}

function crateDiff(names, previousNames) {
  const before = new Set(previousNames || []);
  const after = new Set(names || []);
  const added = [...after].filter((n) => !before.has(n)).sort();
  const removed = [...before].filter((n) => !after.has(n)).sort();
  return { added, removed };
}

/** Un conteneur Components V2 accepte 10 composants : on fusionne au-delà. */
function fitContainer(components) {
  let list = components.filter(Boolean);
  while (list.length > 10) {
    let merged = false;
    for (let i = list.length - 1; i > 0; i--) {
      if (list[i].type === 10 && list[i - 1].type === 10) {
        list = [
          ...list.slice(0, i - 1),
          { type: 10, content: (list[i - 1].content + '\n' + list[i].content).slice(0, 4000) },
          ...list.slice(i + 1),
        ];
        merged = true;
        break;
      }
    }
    if (!merged) list = list.slice(0, 10);
  }
  return list;
}

function baseCard({ color, eyebrow, title, quote = [], sections = [], meta = [], buttons = [] }) {
  const inner = [textDisplay('-# ' + eyebrow), textDisplay('## ' + escapeMd(title))];
  if (quote.length) inner.push(textDisplay(quote.map((line) => '> ' + line).join('\n')));
  for (const section of sections) {
    if (!section || !section.body) continue;
    inner.push(textDisplay((section.title ? '### ' + section.title + '\n' : '') + section.body));
  }
  if (meta.length) inner.push(textDisplay('-# ' + meta.filter(Boolean).join(' · ')));
  const cards = [container(fitContainer(inner), color)];
  const row = buttons.filter(Boolean).slice(0, 5);
  if (row.length) cards.push({ type: 1, components: row });
  return cards;
}

/**
 * Construit la carte d'un build.
 * `event.metrics` = résultat d'analyzeBuild ; `event.previous` = métriques du
 * build précédent pour la même cible.
 */
function buildCard(event) {
  const style = channelStyle(event.channel);
  const metrics = event.metrics && (event.metrics.ok || event.metrics.files) ? event.metrics : null;
  const previous = event.previous || null;
  const binary = metrics && metrics.binary;
  const prevBinary = previous && previous.binary;
  const targetKeys = Object.keys(event.targets || {});
  const primary = targetKeys[0] ? event.targets[targetKeys[0]] : null;

  const rollback = event.kind === 'rollback';
  const republish = event.kind === 'republish';
  const color = rollback ? 0xed4245 : republish ? 0xfee75c : style.color;

  const eyebrowParts = ['DATAMINING PHOENIX', 'CANAL ' + style.label.toUpperCase()];
  if (rollback) eyebrowParts.push('RETOUR ARRIÈRE');
  else if (republish) eyebrowParts.push('BUILD REPUBLIÉ');
  else if (event.buildsToday > 1) eyebrowParts.push(event.buildsToday + 'e build du jour');

  const title = 'Phoenix ' + style.label + ' · ' + event.version;

  const quote = [];
  if (binary && binary.commit) {
    const bits = ['commit `g' + binary.commit.slice(0, 7) + '`'];
    if (binary.branch) bits.push('`' + binary.branch + '`');
    if (binary.builtAt) {
      const ts = Math.floor(Date.parse(binary.builtAt) / 1000);
      if (Number.isFinite(ts)) bits.push('compilé ' + frTime(ts));
    }
    quote.push(bits.join(' · '));
  }
  // Une ligne par plateforme, avec la taille réellement publiée.
  const perPlatform = new Map();
  for (const key of targetKeys) {
    const [platform, arch] = key.split('/');
    if (!perPlatform.has(platform) || arch === 'x64') perPlatform.set(platform, event.targets[key]);
  }
  const platformBits = [...perPlatform.entries()].map(([platform, t]) => {
    const label = PLATFORM_LABEL[platform] || platform;
    return t && t.size ? label + ' ' + frSize(t.size) : label;
  });
  const archs = [...new Set(targetKeys.map((k) => ARCH_LABEL[k.split('/')[1]] || k.split('/')[1]))];
  if (platformBits.length) quote.push(platformBits.join(' · ') + (archs.length > 1 ? ' · ' + archs.join(' / ') : ''));
  if (rollback && event.previousVersion) quote.push('retour depuis ' + event.previousVersion);
  else if (republish) quote.push('même numéro de build, empreinte différente');

  const sections = [];

  if (binary) {
    const lines = [];
    lines.push(metricLine('Chemins de sources', frInt(binary.sourcePaths), frDelta(prevBinary && prevBinary.sourcePaths, binary.sourcePaths)));
    lines.push(metricLine('Crates internes', frInt(binary.crates), frDelta(prevBinary && prevBinary.crates, binary.crates)));
    if (binary.peImports != null) {
      lines.push(
        metricLine(
          'Imports PE',
          frInt(binary.peImports) + ' fonctions · ' + frInt(binary.peDlls) + ' DLL',
          frDelta(prevBinary && prevBinary.peImports, binary.peImports),
        ),
      );
    }
    if (binary.exeSize) {
      lines.push(
        metricLine(
          'Exécutable',
          frSize(binary.exeSize),
          prevBinary && prevBinary.exeSize ? { text: spanText(prevBinary.exeSize, binary.exeSize) } : null,
        ),
      );
    }
    sections.push({ title: 'Mesures', body: lines.join('\n') });
  }

  const packBits = [];
  if (primary) packBits.push('**Installeur** ' + frSize(primary.size));
  if (event.previousSize) packBits.push('`' + spanText(event.previousSize, primary.size) + '`');
  if (metrics) {
    const count = metrics.fileCount || (metrics.files || []).length;
    const total = metrics.installSize || (metrics.files || []).reduce((a, f) => a + (f.size || 0), 0);
    if (count) packBits.push('**Contenu** ' + frInt(count) + ' fichiers · ' + frSize(total));
  }
  const packLines = [];
  if (packBits.length) packLines.push(packBits.join(' · '));
  const deltaInfo = primary && primary.deltas && primary.deltas.length ? primary.deltas[0] : null;
  if (deltaInfo && primary.size) {
    const saved = Math.round((1 - deltaInfo.size / primary.size) * 100);
    // Un delta plus gros que le paquet complet n'a aucun intérêt : on le tait.
    if (saved > 0) {
      packLines.push(
        '**Delta** depuis `' + deltaInfo.from + '` : ' + frSize(deltaInfo.size) + ' au lieu de ' + frSize(primary.size) + ' (`-' + saved + ' %`)',
      );
    }
  }
  if (packLines.length) sections.push({ title: binary ? null : 'Paquet', body: packLines.join('\n') });

  if (binary) {
    const diff = fileDiffLines(metrics.files, metrics.hashes, previous && previous.hashes, previous && previous.files);
    if (diff) {
      const items = diff.items.map((c) => {
        const label = '`' + c.name + '`';
        if (c.removed) return label + ' supprimé';
        if (!c.delta) return label + ' modifié';
        return label + ' ' + spanText(0, c.delta);
      });
      const more = diff.total > diff.items.length ? ' +' + (diff.total - diff.items.length) + ' autres' : '';
      sections.push({ title: 'Fichiers modifiés', body: items.join(' · ') + more });
    }
    const crates = crateDiff(binary.crateNames, prevBinary && prevBinary.crateNames);
    if (crates.added.length || crates.removed.length) {
      const bits = [];
      if (crates.added.length) bits.push('+' + crates.added.slice(0, MAX_CRATE_NAMES).map((n) => '`' + n + '`').join(' '));
      if (crates.removed.length) bits.push('−' + crates.removed.slice(0, MAX_CRATE_NAMES).map((n) => '`' + n + '`').join(' '));
      sections.push({ title: 'Crates', body: bits.join('  ') });
    }
  }

  const meta = ['détecté ' + frTime((event.at || Date.now()) / 1000)];
  if (event.gapSincePrevious) meta.push('+' + event.gapSincePrevious + ' depuis le précédent');
  if (event.cadence) meta.push('cadence ' + event.cadence);
  if (!binary) meta.push('mesures indisponibles');

  const buttons = [];
  if (primary) buttons.push(linkButton('Télécharger', primary.url));
  if (event.manifestUrl) buttons.push(linkButton('Manifeste', event.manifestUrl));
  buttons.push(linkButton('Historique', HISTORY_URL));

  return baseCard({ color, eyebrow: eyebrowParts.join(' · '), title, quote, sections, meta, buttons });
}

function manifestUrlFor(channel) {
  const url = new URL(MANIFEST_URL);
  url.searchParams.set('channel', channel);
  return url.toString();
}

// — Envoi —

function makeSender() {
  return (components) =>
    sendWebhook(
      withComponentsUrl(WEBHOOK),
      { flags: IS_COMPONENTS_V2_FLAG, components },
      { identity: 'phoenix', label: 'builds phoenix', timeoutMs: 15000, minGapMs: 150 },
    );
}

async function postEvent(event, send) {
  const sendFn = typeof send === 'function' ? send : makeSender();
  const cards = buildCard(event);
  let r = await sendFn(cards, 'full');
  if (r && r.ok) return true;
  if (r && r.status === 400) {
    const style = channelStyle(event.channel);
    const minimal = [container([textDisplay('## Phoenix ' + style.label + ' · ' + escapeMd(event.version))], style.color)];
    r = await sendFn(minimal, 'minimal');
    if (r && r.ok) return true;
  }
  return false;
}

// — Orchestration —

async function runOnce(state, deps = {}) {
  const now = deps.now ? deps.now() : Date.now();
  const snapshot = deps.snapshot ? await deps.snapshot() : await collectSnapshot({ now, fetchJson: deps.fetchJson });
  const { events, state: nextState } = diffTargets(state, snapshot, now);

  const analyzeTargetPref = process.env.PHOENIX_ANALYZE_TARGET || 'win/x64';
  const doAnalyze = deps.analyzeAll != null ? deps.analyzeAll : ANALYZE;

  const enrich = async (event, withMetrics) => {
    event.manifestUrl = manifestUrlFor(event.channel);
    event.cadence = humanDuration(medianCadence(nextState.builds, event.channel, event.version));
    event.gapSincePrevious = humanDuration(gapSincePreviousBuild(nextState.builds, event.channel, event.version));
    event.buildsToday = buildsToday(nextState.builds, event.channel, now);
    const prevTarget = event.previousVersion ? findTarget(nextState, event.channel, event.previousVersion, analyzeTargetPref) : null;
    event.previousSize = prevTarget ? prevTarget.size : null;
    if (!withMetrics || !doAnalyze) return event;
    const targetKeyName = pickAnalysisTarget(event, analyzeTargetPref);
    if (!targetKeyName) return event;
    const [platform, arch] = targetKeyName.split('/');
    const result = await (deps.analyze
      ? deps.analyze(event, targetKeyName)
      : analyzeBuild(event, targetKeyName, { download: deps.download }));
    if (!result || !result.ok) {
      event.analysisNote = 'mesures indisponibles';
      if (result && result.reason) console.warn('analyse ignorée:', result.reason);
      return event;
    }
    event.metrics = result;
    event.previous = previousMetrics(nextState, event.channel, event.version, platform, arch);
    nextState.metrics[metricsKey(event.channel, event.version, platform, arch)] = {
      at: new Date(now).toISOString(),
      files: result.files,
      fileCount: result.fileCount,
      installSize: result.installSize,
      hashes: result.hashes,
      binary: result.binary,
    };
    nextState.metrics = trimMetrics(nextState.metrics);
    return event;
  };

  if (!state.seeded) {
    // Premier passage : on mémorise l'état courant (et une base de mesures),
    // sans rien poster — sinon le premier run viderait un stock d'historique.
    nextState.seeded = true;
    if (ANALYZE_ON_SEED && doAnalyze && nextState.builds.length) {
      // Une base de mesures par build en cours (une seule cible par build : la
      // plus parlante), afin que le premier vrai build ait déjà des écarts.
      for (const candidate of events.slice(0, MAX_EVENTS_PER_RUN)) {
        const event = {
          kind: 'seed',
          channel: candidate.channel,
          version: candidate.version,
          targets: seedTargets(snapshot, candidate),
          at: now,
        };
        try {
          await enrich(event, true);
        } catch (e) {
          console.warn('seed analyse:', String((e && e.message) || e).slice(0, 120));
        }
      }
    }
    return { state: nextState, events: [], sent: 0, seeded: true };
  }

  const hasWebhook = deps.webhook == null ? Boolean(WEBHOOK) : Boolean(deps.webhook);
  let sent = 0;
  const prepared = [];
  for (const event of events.slice(0, MAX_EVENTS_PER_RUN)) {
    prepared.push(await enrich(event, true));
  }
  if (!hasWebhook) {
    // Sans webhook on ne consomme pas l'événement : l'état reste tel quel, et
    // le build sera annoncé dès qu'un webhook sera configuré.
    console.warn('webhook Phoenix manquant — soft skip, état inchangé');
    return { state, events: prepared, sent: 0 };
  }
  for (const event of prepared) {
    const ok = await postEvent(event, deps.send);
    if (ok) sent++;
    else console.warn('NOTIFY_FAIL build phoenix', event.channel, event.version);
    console.log('build', event.channel, event.version, ok ? 'envoyé' : 'échec');
  }
  if (events.length > MAX_EVENTS_PER_RUN) console.warn('builds ignorés (plafond):', events.length - MAX_EVENTS_PER_RUN);
  return { state: nextState, events: prepared, sent };
}

function seedTargets(snapshot, latest) {
  const targets = {};
  for (const value of Object.values(snapshot.targets || {})) {
    if (value.channel === latest.channel && value.version === latest.version) {
      targets[value.platform + '/' + value.arch] = value;
    }
  }
  return targets;
}

function findTarget(state, channel, version, wanted) {
  if (wanted && state.targets[channel + '/' + wanted]) {
    const t = state.targets[channel + '/' + wanted];
    if (t.version === version) return t;
  }
  for (const [key, value] of Object.entries(state.targets || {})) {
    if (!key.startsWith(channel + '/')) continue;
    if (!wanted || key.endsWith('/' + wanted)) {
      if (value.version === version) return value;
    }
  }
  for (const [key, value] of Object.entries(state.targets || {})) {
    if (!key.startsWith(channel + '/')) continue;
    if (value.version === version) return value;
  }
  return null;
}

async function main() {
  console.log('=== Builds Phoenix (Discord natif) ===');
  let state = await loadState();
  const r = await runOnce(state);
  state = r.state;
  await saveState(state);
  console.log('Done. Builds', r.events.length, '· envoyés', r.sent);
  return { ok: true, events: r.events.length, sent: r.sent };
}

if (require.main === module) {
  main().catch((e) => {
    console.error('Builds Phoenix error:', e.message || e);
    process.exit(1);
  });
}

module.exports = {
  main,
  CHANNELS,
  PLATFORMS,
  ARCHS,
  MANIFEST_URL,
  STATE_FILE,
  HISTORY_URL,
  CHANNEL_STYLE,
  parseManifest,
  parseList,
  versionString,
  compareVersion,
  targetKey,
  metricsKey,
  collectSnapshot,
  fetchManifestFor,
  diffTargets,
  emptyState,
  normalizeState,
  medianCadence,
  gapSincePreviousBuild,
  humanDuration,
  buildsToday,
  analyzeBuild,
  previousMetrics,
  buildCard,
  postEvent,
  runOnce,
  loadState,
  saveState,
  frInt,
  frSize,
  frDelta,
  spanText,
  manifestUrlFor,
  pickAnalysisTarget,
  crateDiff,
  fileDiffLines,
};
