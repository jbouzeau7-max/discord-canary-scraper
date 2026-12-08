'use strict';

const { container, separator, textDisplay, linkButton } = require('./components_v2');

const PHOENIX_TITLE = 'Phoenix Desktop Build Update';
const PHOENIX_COLOR = 0xf04f5f;
const MAX_TEXT = 3900;

function finiteCount(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}

function collectionCount(value) {
  if (Array.isArray(value)) return value.length;
  if (value && typeof value === 'object') return Object.keys(value).length;
  return finiteCount(value);
}

function deltaText(value) {
  if (value == null || value === '') return '—';
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  return n > 0 ? `+${n}` : String(n);
}

function countLine(label, total, delta) {
  const suffix = delta && typeof delta === 'object'
    ? ` (${deltaText(delta.added)} / ${deltaText(delta.removed)})`
    : delta == null ? '' : ` (${deltaText(delta)})`;
  return `**${label}:** ${finiteCount(total)}${suffix}`;
}

function normalizeDelta(diff) {
  if (!diff || typeof diff !== 'object') return { added: 0, modified: 0, removed: 0 };
  return {
    added: collectionCount(diff.added),
    modified: collectionCount(diff.modified),
    removed: collectionCount(diff.removed),
  };
}

function mapDiff(diff) {
  const d = normalizeDelta(diff);
  return { added: d.added, removed: d.removed, modified: d.modified };
}

function buildStats({ stats = {}, strDiff, rtDiff, expDiff } = {}) {
  const str = mapDiff(strDiff);
  const rt = mapDiff(rtDiff);
  const exp = normalizeDelta(expDiff);
  exp.added += collectionCount(expDiff && expDiff.categoryChanged);
  return {
    strings: { total: finiteCount(stats.strings ?? stats.stringCount), delta: str },
    routes: { total: finiteCount(stats.routes ?? stats.routeCount), delta: rt },
    experiments: { total: finiteCount(stats.experiments ?? stats.experimentCount), delta: exp },
    sourcePaths: stats.sourcePaths ?? stats.sourcePathCount,
    models: stats.models ?? stats.modelCount,
    peImports: stats.peImports ?? stats.peImportCount,
    codeDiff: stats.codeDiff || null,
  };
}

function shortHash(value) {
  const s = String(value || '').trim();
  return s ? s.slice(0, 12) : '—';
}

function safeMetadata(value, max = 100) {
  return String(value == null || value === '' ? '—' : value)
    .replace(/[\r\n`]/g, '')
    .replace(/@(everyone|here)\b/gi, '@\u200b$1')
    .slice(0, max);
}

function commitUrlFor({ build = {}, commitUrl, env = process.env } = {}) {
  const explicit = commitUrl || build.commitUrl || env.PHOENIX_COMMIT_URL;
  if (explicit && /^https:\/\//i.test(String(explicit))) return String(explicit).slice(0, 512);
  const sha = build.commit || build.sha || env.GITHUB_SHA;
  const repo = env.GITHUB_REPOSITORY;
  const server = env.GITHUB_SERVER_URL || 'https://github.com';
  if (sha && repo && /^https:\/\//i.test(server)) return `${server}/${repo}/commit/${encodeURIComponent(String(sha))}`.slice(0, 512);
  return null;
}

function metadataLine(build, { branch, nativeVersion } = {}) {
  const number = safeMetadata(build.buildNumber || build.number, 32);
  const hash = shortHash(build.versionHash || build.hash);
  const native = nativeVersion ?? build.nativeVersion ?? build.nativeBuild;
  const channel = safeMetadata(build.releaseChannel || build.channel || 'canary', 32);
  const ref = safeMetadata(branch || build.branch || build.ref || process.env.PHOENIX_BRANCH || '', 120);
  const parts = [`Build ${number}`, `hash ${hash}`, channel];
  if (native != null && native !== '') parts.push(`native ${safeMetadata(native, 32)}`);
  if (ref !== '—') parts.push(ref);
  return '`' + parts.join('` | `') + '`';
}

function statLines(normalized) {
  const lines = [
    countLine('Strings', normalized.strings.total, normalized.strings.delta),
    countLine('Routes', normalized.routes.total, normalized.routes.delta),
    countLine('Experiments', normalized.experiments.total, normalized.experiments.delta),
  ];
  if (normalized.sourcePaths != null) lines.push(`**Source paths:** ${finiteCount(normalized.sourcePaths)}`);
  if (normalized.models != null) lines.push(`**Models:** ${finiteCount(normalized.models)}`);
  if (normalized.peImports != null) lines.push(`**PE imports:** ${finiteCount(normalized.peImports)}`);
  if (normalized.codeDiff && typeof normalized.codeDiff === 'object') {
    const files = finiteCount(normalized.codeDiff.files ?? normalized.codeDiff.changed);
    const logic = finiteCount(normalized.codeDiff.logicOnly);
    lines.push(`**Code diff:** ${files} files changed${logic ? ` (${logic} logic-only)` : ''}`);
  }
  return lines;
}

function buildPhoenixBuildUpdate({ build = {}, stats, strDiff, rtDiff, expDiff, commitUrl, branch, nativeVersion, timestamp } = {}) {
  const normalized = buildStats({ stats, strDiff, rtDiff, expDiff });
  const url = commitUrlFor({ build, commitUrl });
  const parsedTimestamp = Date.parse(timestamp || '');
  const generated = Number.isFinite(parsedTimestamp) ? `<t:${Math.floor(parsedTimestamp / 1000)}:R>` : 'maintenant';
  const header = `## ${PHOENIX_TITLE}\n${metadataLine(build, { branch, nativeVersion })}`;
  const body = `Mise à jour détectée ${generated}\n\n${statLines(normalized).join('\n')}`;
  const action = url ? [{ type: 1, components: [linkButton('Voir le commit', url)] }] : null;
  const components = [textDisplay(header), separator(), textDisplay(body)];
  if (action) {
    components.push(separator(false));
    components.push(...action);
  }
  const total = components.reduce((sum, component) => sum + textLength(component), 0);
  if (total > MAX_TEXT) throw new RangeError(`Phoenix update exceeds ${MAX_TEXT} characters`);
  return { flags: 1 << 15, components: [container(components, PHOENIX_COLOR)], allowed_mentions: { parse: [] } };
}

function textLength(component) {
  if (!component || typeof component !== 'object') return 0;
  let n = component.type === 10 ? String(component.content || '').length : 0;
  for (const child of component.components || []) n += textLength(child);
  if (component.accessory) n += textLength(component.accessory);
  return n;
}

module.exports = {
  PHOENIX_TITLE,
  PHOENIX_COLOR,
  MAX_TEXT,
  finiteCount,
  collectionCount,
  normalizeDelta,
  buildStats,
  commitUrlFor,
  metadataLine,
  statLines,
  buildPhoenixBuildUpdate,
  textLength,
};
