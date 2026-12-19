#!/usr/bin/env node
/**
 * Statut Discord → webhook (discordstatus.com, API Statuspage v2).
 *
 * Pourquoi : être prévenu au plus vite des incidents Discord (API, Gateway,
 * clients, voix, paiements…) sans dépendre d'un tiers.
 *
 * Une seule requête par run (`summary.json`, quelques dizaines de Ko) :
 *  - statut global (`status.indicator`)
 *  - 35 composants et leurs groupes
 *  - incidents non résolus avec leurs dernières mises à jour
 *  - maintenances planifiées
 *
 * Notifications (une carte Components V2 par événement) :
 *  - nouvel incident · nouvelle mise à jour · incident résolu
 *  - changement de statut global (dégradation ou retour à la normale)
 *  - changement d'état d'un composant mis en avant
 *  - maintenance planifiée · démarrée · terminée
 *
 * Rapidité : cron toutes les 5 min (minimum GitHub Actions), timeout court,
 * keep-alive HTTP, aucun retry long — un run doit rendre la main vite.
 *
 * Secret : DISCORD_STATUS_WEBHOOK_URL (repli DISCORD_WEBHOOK_URL).
 * État : data/discord_status.json (commité par le workflow).
 */
'use strict';

const fs = require('fs-extra');
const path = require('path');
const { sendWebhook, withComponentsUrl } = require('./lib/webhook');
const { IS_COMPONENTS_V2_FLAG, textDisplay, separator, container, linkButton } = require('./lib/components_v2');
const { writeJsonAtomic } = require('./lib/atomic');
const { fetchJsonWithRetry } = require('./lib/http');
const { DEFAULT_UA, envNumber, trimRecent, sleep } = require('./lib/utils');

const WEBHOOK =
  process.env.DISCORD_STATUS_WEBHOOK_URL || process.env.STATUS_WEBHOOK_URL || process.env.DISCORD_WEBHOOK_URL || '';

const SUMMARY_URL = process.env.DISCORD_STATUS_URL || 'https://discordstatus.com/api/v2/summary.json';
const DATA = path.join(__dirname, '..', 'data');
const STATE_FILE = process.env.DISCORD_STATUS_STATE_FILE || path.join(DATA, 'discord_status.json');

const FETCH_TIMEOUT_MS = envNumber('DISCORD_STATUS_TIMEOUT_MS', 8000, { min: 1000 });
const MAX_EVENTS_PER_RUN = envNumber('DISCORD_STATUS_MAX_EVENTS', 8, { min: 1, int: true });
const MAX_SEEN_INCIDENTS = envNumber('DISCORD_STATUS_MAX_SEEN', 400, { min: 10, int: true });
const MAX_TRACKED_UPDATES = 12;

const INDICATORS = Object.freeze({
  none: { label: 'Tous les systèmes opérationnels', short: 'OPÉRATIONNEL', color: 0x57f287, rank: 0 },
  maintenance: { label: 'Maintenance en cours', short: 'MAINTENANCE', color: 0x3498db, rank: 1 },
  minor: { label: 'Perturbation mineure', short: 'PERTURBATION MINEURE', color: 0xfee75c, rank: 2 },
  major: { label: 'Perturbation majeure', short: 'PERTURBATION MAJEURE', color: 0xf59e0b, rank: 3 },
  critical: { label: 'Panne critique', short: 'PANNE CRITIQUE', color: 0xed4245, rank: 4 },
});

const COMPONENT_STATUS = Object.freeze({
  operational: { label: 'Opérationnel', short: 'OK', rank: 0 },
  under_maintenance: { label: 'Maintenance', short: 'MAINTENANCE', rank: 1 },
  degraded_performance: { label: 'Performances dégradées', short: 'DÉGRADÉ', rank: 2 },
  partial_outage: { label: 'Panne partielle', short: 'PARTIEL', rank: 3 },
  major_outage: { label: 'Panne majeure', short: 'PANNE', rank: 4 },
});

const INCIDENT_STATUS = Object.freeze({
  investigating: 'En cours d’investigation',
  identified: 'Cause identifiée',
  monitoring: 'Sous surveillance',
  resolved: 'Résolu',
  postmortem: 'Post-mortem publié',
  scheduled: 'Planifié',
  in_progress: 'En cours',
  completed: 'Terminé',
  verifying: 'Vérification',
});

// « Maintenance » est féminin : libellés accordés (INCIDENT_STATUS est au
// masculin, « incident »). Avant : « MAINTENANCE · TERMINÉ ».
const MAINTENANCE_STATUS = Object.freeze({
  scheduled: 'Planifiée',
  in_progress: 'En cours',
  verifying: 'En vérification',
  completed: 'Terminée',
});

const MAINTENANCE_BODY = Object.freeze({
  scheduled: 'Maintenance planifiée par Discord.',
  in_progress: 'La maintenance est en cours.',
  verifying: 'Discord vérifie la fin de la maintenance.',
  completed: 'La maintenance est terminée.',
});

const IMPACT = Object.freeze({
  none: { label: 'Aucun impact', color: 0x57f287, rank: 0 },
  minor: { label: 'Impact mineur', color: 0xfee75c, rank: 1 },
  major: { label: 'Impact majeur', color: 0xf59e0b, rank: 2 },
  critical: { label: 'Impact critique', color: 0xed4245, rank: 3 },
  maintenance: { label: 'Maintenance', color: 0x3498db, rank: 1 },
});

const MAX_TITLE = 160;
const MAX_BODY = 600;
const MAX_COMPONENT_LINES = 12;

function indicatorOf(indicator) {
  return INDICATORS[indicator] || { label: 'Statut inconnu', short: 'STATUT INCONNU', color: 0x94a3b8, rank: 0 };
}
function impactOf(impact) {
  return IMPACT[impact] || { label: 'Impact inconnu', color: 0x94a3b8, rank: 0 };
}
function componentStatusOf(status) {
  return COMPONENT_STATUS[status] || { label: 'État inconnu', short: 'INCONNU', rank: 0 };
}

function collapse(t) {
  return String(t == null ? '' : t)
    .replace(/[\s\u00a0\u202f]+/gu, ' ')
    .trim();
}

function clampText(text, max, ellipsis = '…') {
  let s = String(text == null ? '' : text);
  s = typeof s.toWellFormed === 'function' ? s.toWellFormed() : s;
  if (s.length <= max) return s;
  let cut = s.slice(0, Math.max(1, max - ellipsis.length));
  if (/[\uD800-\uDBFF]$/u.test(cut)) cut = cut.slice(0, -1);
  cut = cut.replace(/[\s,;:.!?–—]+$/u, '');
  return cut + ellipsis;
}

function escapeMd(t) {
  return String(t == null ? '' : t)
    .replace(/([\\*_`~|\[\]<>])/g, '\\$1')
    .replace(/^([ \t]*)([>#])/gm, '$1\\$2')
    .replace(/^([ \t]*)(\d+)([.)])(\s)/gm, '$1$2\\$3$4');
}

function safeUrl(url) {
  if (typeof url !== 'string') return null;
  const s = url.trim();
  if (!s || s.length > 512) return null;
  if (/[\s<>"']/.test(s) || !/^https?:\/\//i.test(s)) return null;
  return s;
}

function timeOf(value) {
  const t = Date.parse(value || '');
  return Number.isFinite(t) ? t : null;
}

/** Normalise le JSON Statuspage en un état stable et testable. */
function parseSummary(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const status = src.status && typeof src.status === 'object' ? src.status : {};
  const indicator = typeof status.indicator === 'string' && INDICATORS[status.indicator] ? status.indicator : 'none';
  const components = [];
  for (const c of Array.isArray(src.components) ? src.components : []) {
    if (!c || typeof c !== 'object') continue;
    const id = String(c.id || '').trim();
    const name = collapse(c.name);
    if (!id || !name || c.group === true) continue; // les groupes ne sont pas des composants
    components.push({
      id,
      name: clampText(name, 80),
      status: COMPONENT_STATUS[c.status] ? c.status : 'operational',
      showcase: c.showcase === true,
      group: c.group_id ? String(c.group_id) : null,
      position: Number.isFinite(c.position) ? c.position : 0,
    });
  }
  components.sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));

  const incidents = [];
  for (const i of Array.isArray(src.incidents) ? src.incidents : []) {
    if (!i || typeof i !== 'object') continue;
    const id = String(i.id || '').trim();
    const name = collapse(i.name);
    if (!id || !name) continue;
    const updates = (Array.isArray(i.incident_updates) ? i.incident_updates : [])
      .filter((u) => u && typeof u === 'object' && u.id)
      .map((u) => ({
        id: String(u.id),
        status: String(u.status || 'investigating'),
        body: clampText(collapse(u.body), MAX_BODY),
        createdAt: timeOf(u.created_at) || timeOf(u.display_at) || 0,
      }))
      .sort((a, b) => b.createdAt - a.createdAt);
    incidents.push({
      id,
      name: clampText(name, MAX_TITLE),
      status: String(i.status || 'investigating'),
      impact: IMPACT[i.impact] ? i.impact : 'none',
      shortlink: safeUrl(i.shortlink) || null,
      startedAt: timeOf(i.started_at) || timeOf(i.created_at) || 0,
      updatedAt: timeOf(i.updated_at) || 0,
      updates,
      components: (Array.isArray(i.components) ? i.components : [])
        .map((c) => collapse(c && c.name))
        .filter(Boolean)
        .slice(0, MAX_COMPONENT_LINES),
    });
  }
  incidents.sort((a, b) => b.startedAt - a.startedAt);

  const maintenances = [];
  for (const m of Array.isArray(src.scheduled_maintenances) ? src.scheduled_maintenances : []) {
    if (!m || typeof m !== 'object') continue;
    const id = String(m.id || '').trim();
    const name = collapse(m.name);
    if (!id || !name) continue;
    maintenances.push({
      id,
      name: clampText(name, MAX_TITLE),
      status: String(m.status || 'scheduled'),
      impact: IMPACT[m.impact] ? m.impact : 'maintenance',
      shortlink: safeUrl(m.shortlink) || null,
      scheduledFor: timeOf(m.scheduled_for) || timeOf(m.created_at) || 0,
      scheduledUntil: timeOf(m.scheduled_until) || 0,
      updatedAt: timeOf(m.updated_at) || 0,
    });
  }
  maintenances.sort((a, b) => a.scheduledFor - b.scheduledFor);

  return { indicator, description: collapse(status.description) || indicatorOf(indicator).label, components, incidents, maintenances };
}

/** État persistant compact (ids d'incidents vus pour ne jamais renotifier). */
function emptyState() {
  return { version: 1, seeded: false, indicator: null, components: {}, incidents: {}, maintenances: {}, seen: [] };
}

function normalizeState(raw) {
  const s = raw && typeof raw === 'object' ? raw : {};
  return {
    version: 1,
    seeded: s.seeded === true,
    indicator: typeof s.indicator === 'string' ? s.indicator : null,
    components: s.components && typeof s.components === 'object' && !Array.isArray(s.components) ? s.components : {},
    incidents: s.incidents && typeof s.incidents === 'object' && !Array.isArray(s.incidents) ? s.incidents : {},
    maintenances: s.maintenances && typeof s.maintenances === 'object' && !Array.isArray(s.maintenances) ? s.maintenances : {},
    seen: Array.isArray(s.seen) ? s.seen.filter((x) => typeof x === 'string') : [],
  };
}

function stateFromSummary(sum, prev) {
  const next = normalizeState(prev);
  next.indicator = sum.indicator;
  next.components = {};
  for (const c of sum.components) next.components[c.id] = { name: c.name, status: c.status, showcase: c.showcase };
  next.incidents = {};
  for (const i of sum.incidents) {
    next.incidents[i.id] = {
      name: i.name,
      status: i.status,
      impact: i.impact,
      shortlink: i.shortlink,
      startedAt: i.startedAt,
      updatedAt: i.updatedAt,
      updateIds: i.updates.slice(0, MAX_TRACKED_UPDATES).map((u) => u.id),
    };
  }
  next.maintenances = {};
  for (const m of sum.maintenances) {
    next.maintenances[m.id] = {
      name: m.name,
      status: m.status,
      scheduledFor: m.scheduledFor,
      scheduledUntil: m.scheduledUntil,
    };
  }
  return next;
}

/**
 * Compare l'état précédent et le résumé courant → événements à publier.
 * L'ordre est volontairement « du plus grave au plus anodin ».
 */
function diffState(prev, sum) {
  const before = normalizeState(prev);
  const events = [];
  if (!before.seeded) return { events, state: stateFromSummary(sum, before), seeded: false };

  const openBefore = before.incidents || {};
  const currentIds = new Set(sum.incidents.map((i) => i.id));

  // 1. Incidents nouveaux ou mis à jour.
  for (const inc of sum.incidents) {
    const old = openBefore[inc.id];
    const latest = inc.updates[0] || null;
    if (!old) {
      events.push({ kind: 'incident-new', incident: inc });
      continue;
    }
    const known = new Set(Array.isArray(old.updateIds) ? old.updateIds : []);
    const fresh = inc.updates.filter((u) => !known.has(u.id));
    const statusChanged = old.status !== inc.status;
    if (fresh.length) {
      events.push({ kind: inc.status === 'resolved' ? 'incident-resolved' : 'incident-update', incident: inc, update: fresh[0], updates: fresh.slice(0, 3) });
    } else if (statusChanged) {
      events.push({ kind: inc.status === 'resolved' ? 'incident-resolved' : 'incident-update', incident: inc, update: latest, updates: [] });
    }
  }

  // 2. Incidents disparus du résumé → considérés résolus.
  for (const [id, old] of Object.entries(openBefore)) {
    if (currentIds.has(id)) continue;
    if (old && old.status === 'resolved') continue;
    events.push({
      kind: 'incident-resolved',
      incident: {
        id,
        name: old.name || 'Incident',
        status: 'resolved',
        impact: old.impact || 'none',
        shortlink: old.shortlink || null,
        startedAt: old.startedAt || 0,
        updatedAt: Date.now(),
        updates: [],
        components: [],
      },
      disappeared: true,
    });
  }

  // 3. Statut global — inutile si un incident explique déjà la dégradation.
  const statusChanged = Boolean(before.indicator && before.indicator !== sum.indicator);
  if (statusChanged && !events.length) {
    events.push({ kind: 'status', from: before.indicator, to: sum.indicator, summary: sum });
  }

  // 4. Composants mis en avant dont l'état change (sans statut global ni incident).
  if (!statusChanged && !sum.incidents.length) {
    for (const c of sum.components) {
      if (!c.showcase) continue;
      const old = before.components[c.id];
      if (old && old.status && old.status !== c.status) {
        events.push({ kind: 'component', component: c, from: old.status, to: c.status });
      }
    }
  }

  // 5. Maintenances planifiées.
  const maintBefore = before.maintenances || {};
  for (const m of sum.maintenances) {
    const old = maintBefore[m.id];
    if (!old) events.push({ kind: 'maintenance-new', maintenance: m });
    else if (old.status !== m.status) events.push({ kind: 'maintenance', maintenance: m, from: old.status, to: m.status });
  }
  for (const [id, old] of Object.entries(maintBefore)) {
    if (sum.maintenances.some((m) => m.id === id)) continue;
    if (old.status === 'completed') continue;
    events.push({
      kind: 'maintenance',
      maintenance: { id, name: old.name || 'Maintenance', status: 'completed', impact: 'maintenance', shortlink: null, scheduledFor: old.scheduledFor || 0, scheduledUntil: old.scheduledUntil || 0 },
      from: old.status,
      to: 'completed',
    });
  }

  const rank = { 'incident-resolved': 1, 'maintenance': 1, 'maintenance-new': 1, 'status': 2, 'component': 2, 'incident-update': 3, 'incident-new': 4 };
  events.sort((a, b) => rank[b.kind] - rank[a.kind]);
  return { events, state: stateFromSummary(sum, before), seeded: true };
}

// — Rendu des cartes (Components V2) —

function componentLines(components, limit = MAX_COMPONENT_LINES) {
  return components.slice(0, limit).map((c) => '**' + escapeMd(clampText(c.name, 60)) + '** · ' + componentStatusOf(c.status).label);
}

function metaLine(parts) {
  const clean = parts.filter(Boolean);
  return clean.length ? '-# ' + clean.join(' · ') : null;
}

function baseCard({ color, eyebrow, title, body, extra = [], meta = [], buttons = [] }) {
  const inner = [];
  inner.push(textDisplay('-# ' + eyebrow));
  inner.push(textDisplay('## ' + escapeMd(title)));
  if (body) {
    inner.push(separator(true, 1));
    inner.push(textDisplay(quoteBody(body)));
  }
  for (const block of extra) if (block) inner.push(block);
  const metaText = metaLine(meta);
  if (metaText) inner.push(textDisplay(metaText));
  const cards = [container(inner, color)];
  const row = buttons.filter(Boolean).slice(0, 5);
  if (row.length) cards.push({ type: 1, components: row });
  return cards;
}

function quoteBody(text) {
  return String(text)
    .split('\n')
    .map((line) => (line ? '> ' + line : '>'))
    .join('\n');
}

function statusCard(event) {
  const from = indicatorOf(event.from);
  const to = indicatorOf(event.to);
  const goingDown = to.rank >= from.rank;
  const title = goingDown ? 'Discord : ' + to.label.toLowerCase() : 'Retour à la normale';
  const body = goingDown
    ? event.summary.description || 'Discord signale une perturbation en cours.'
    : 'Tous les systèmes de Discord répondent de nouveau normalement.';
  const degraded = event.summary.components.filter((c) => c.status !== 'operational');
  const extra = [];
  if (degraded.length) {
    extra.push(textDisplay('### Composants touchés'));
    extra.push(textDisplay(componentLines(degraded).join('\n')));
  } else {
    extra.push(textDisplay('### Composants'));
    extra.push(textDisplay('**' + event.summary.components.length + '** composants suivis · tous opérationnels'));
  }
  return baseCard({
    color: to.color,
    eyebrow: 'STATUT DISCORD · ' + (goingDown ? 'ALERTE' : 'RÉTABLI'),
    title,
    body,
    extra,
    meta: ['Mis à jour <t:' + Math.floor(Date.now() / 1000) + ':R>', 'via discordstatus.com'],
    buttons: [linkButton('Ouvrir discordstatus.com', 'https://discordstatus.com')],
  });
}

function incidentCard(event) {
  const inc = event.incident;
  const impact = impactOf(inc.impact);
  const statusLabel = INCIDENT_STATUS[inc.status] || inc.status;
  const update = event.update || inc.updates[0] || null;
  const extra = [];
  if (inc.components.length) {
    extra.push(textDisplay('### Composants concernés'));
    extra.push(textDisplay(inc.components.map((n) => '**' + escapeMd(clampText(n, 60)) + '**').join(' · ')));
  }
  if (event.kind === 'incident-resolved' && !update) {
    extra.push(textDisplay('### Résolution'));
    extra.push(textDisplay('L’incident n’apparaît plus sur discordstatus.com : il est considéré comme résolu.'));
  }
  const buttons = [];
  if (inc.shortlink) buttons.push(linkButton('Voir l’incident', inc.shortlink));
  buttons.push(linkButton('discordstatus.com', 'https://discordstatus.com'));
  const meta = [];
  if (Number.isFinite(inc.startedAt) && inc.startedAt) meta.push('Début <t:' + Math.floor(inc.startedAt / 1000) + ':R>');
  if (event.kind === 'incident-resolved') meta.push('Résolu <t:' + Math.floor(Date.now() / 1000) + ':R>');
  else meta.push('Mis à jour <t:' + Math.floor(Date.now() / 1000) + ':R>');
  meta.push(impact.label);
  return baseCard({
    color: event.kind === 'incident-resolved' ? INDICATORS.none.color : impact.color,
    // « INCIDENT RÉSOLU » seul : avant, « INCIDENT RÉSOLU · RÉSOLU » et
    // « INCIDENT EN COURS · EN COURS D’INVESTIGATION » se répétaient.
    eyebrow: event.kind === 'incident-resolved'
      ? 'STATUT DISCORD · INCIDENT RÉSOLU'
      : 'STATUT DISCORD · INCIDENT · ' + statusLabel.toUpperCase(),
    title: inc.name,
    body: update ? update.body : statusLabel,
    extra,
    meta,
    buttons,
  });
}

function componentCard(event) {
  const c = event.component;
  const to = componentStatusOf(event.to);
  const goingDown = to.rank >= componentStatusOf(event.from).rank;
  return baseCard({
    color: goingDown ? impactOf('major').color : INDICATORS.none.color,
    eyebrow: 'STATUT DISCORD · COMPOSANT',
    title: c.name + ' — ' + to.label,
    body: goingDown ? 'Le composant vient de changer d’état sur discordstatus.com.' : 'Le composant est revenu à la normale.',
    extra: [textDisplay('### État'), textDisplay('**' + componentStatusOf(event.from).label + '** → **' + to.label + '**')],
    meta: ['Mis à jour <t:' + Math.floor(Date.now() / 1000) + ':R>', 'via discordstatus.com'],
    buttons: [linkButton('Ouvrir discordstatus.com', 'https://discordstatus.com')],
  });
}

function maintenanceCard(event) {
  const m = event.maintenance;
  const status = MAINTENANCE_STATUS[m.status] || INCIDENT_STATUS[m.status] || m.status;
  const extra = [];
  if (Number.isFinite(m.scheduledFor) && m.scheduledFor) {
    extra.push(textDisplay('### Fenêtre'));
    extra.push(textDisplay('Début <t:' + Math.floor(m.scheduledFor / 1000) + ':F>' + (m.scheduledUntil ? '\nFin <t:' + Math.floor(m.scheduledUntil / 1000) + ':F>' : '')));
  }
  const buttons = [];
  if (m.shortlink) buttons.push(linkButton('Voir la maintenance', m.shortlink));
  buttons.push(linkButton('discordstatus.com', 'https://discordstatus.com'));
  return baseCard({
    color: INDICATORS.maintenance.color,
    eyebrow: 'STATUT DISCORD · MAINTENANCE · ' + status.toUpperCase(),
    title: m.name,
    body: event.kind === 'maintenance-new'
      ? MAINTENANCE_BODY.scheduled
      : MAINTENANCE_BODY[m.status] || 'Statut de la maintenance : ' + String(status).toLowerCase() + '.',
    extra,
    meta: ['Mis à jour <t:' + Math.floor(Date.now() / 1000) + ':R>', 'via discordstatus.com'],
    buttons,
  });
}

function buildCard(event) {
  switch (event && event.kind) {
    case 'status':
      return statusCard(event);
    case 'incident-new':
    case 'incident-update':
    case 'incident-resolved':
      return incidentCard(event);
    case 'component':
      return componentCard(event);
    case 'maintenance':
    case 'maintenance-new':
      return maintenanceCard(event);
    default:
      return baseCard({
        color: INDICATORS.none.color,
        eyebrow: 'STATUT DISCORD',
        title: 'Mise à jour',
        body: 'Le statut de Discord a changé.',
        meta: ['discordstatus.com'],
      });
  }
}

function makeSender() {
  return (components) =>
    sendWebhook(
      withComponentsUrl(WEBHOOK),
      { flags: IS_COMPONENTS_V2_FLAG, components },
      { identity: 'discordStatus', label: 'statut discord', timeoutMs: 12000, minGapMs: 100 },
    );
}

/** Envoi avec repli minimal : une carte refusée ne doit pas être perdue. */
async function postEvent(event, send) {
  const sendFn = typeof send === 'function' ? send : makeSender();
  const cards = buildCard(event);
  let r = await sendFn(cards, 'full');
  if (r && r.ok) return true;
  if (r && r.status === 400) {
    const minimal = baseCard({
      color: INDICATORS.none.color,
      eyebrow: 'STATUT DISCORD',
      title: (event && (event.incident || event.maintenance || event.component)?.name) || 'Statut Discord',
      body: '',
      buttons: [linkButton('discordstatus.com', 'https://discordstatus.com')],
    });
    r = await sendFn(minimal, 'minimal');
    if (r && r.ok) return true;
  }
  return false;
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
  const trimmed = normalizeState(state);
  trimmed.seen = trimRecent(trimmed.seen, MAX_SEEN_INCIDENTS);
  await fs.ensureDir(path.dirname(STATE_FILE));
  await writeJsonAtomic(STATE_FILE, trimmed);
}

async function fetchSummary(fetchJson = fetchJsonWithRetry) {
  const data = await fetchJson(SUMMARY_URL, {
    headers: { 'User-Agent': DEFAULT_UA, Accept: 'application/json' },
    timeout: FETCH_TIMEOUT_MS,
    maxAttempts: 2,
    label: 'discordstatus',
  });
  return parseSummary(data);
}

async function runOnce(state, deps = {}) {
  const summary = await (typeof deps.fetch === 'function' ? deps.fetch() : fetchSummary());
  console.log('indicateur', summary.indicator, '· composants', summary.components.length, '· incidents', summary.incidents.length);
  const { events, state: nextState } = diffState(state, summary);
  if (!state.seeded) {
    nextState.seeded = true;
    return { state: nextState, events: [], sent: 0, seeded: true };
  }
  const hasWebhook = deps.webhook == null ? Boolean(WEBHOOK) : Boolean(deps.webhook);
  if (!hasWebhook) {
    console.warn('webhook statut Discord manquant — soft skip');
    return { state: nextState, events: [], sent: 0 };
  }
  let sent = 0;
  for (const event of events.slice(0, MAX_EVENTS_PER_RUN)) {
    const ok = await postEvent(event, deps.send);
    if (ok) sent++;
    else console.warn('NOTIFY_FAIL statut', event.kind, (event.incident || event.maintenance || {}).name || '');
    console.log('event', event.kind, ok ? 'envoyé' : 'échec');
  }
  if (events.length > MAX_EVENTS_PER_RUN) console.warn('événements ignorés (plafond):', events.length - MAX_EVENTS_PER_RUN);
  nextState.seen = trimRecent([...nextState.seen, ...events.map((e) => eventKey(e))], MAX_SEEN_INCIDENTS);
  return { state: nextState, events, sent };
}

async function main(options = {}) {
  console.log('=== Statut Discord — discordstatus.com ===');
  const watchMs = options.watchMs == null ? envNumber('DISCORD_STATUS_WATCH_MS', 0, { min: 0 }) : options.watchMs;
  const tickMs = envNumber('DISCORD_STATUS_TICK_MS', 25000, { min: 5000 });
  const deadline = Date.now() + watchMs;
  let state = await loadState();
  let totalEvents = 0;
  let totalSent = 0;
  let lastError = null;

  for (;;) {
    try {
      const r = await runOnce(state);
      state = r.state;
      totalEvents += r.events.length;
      totalSent += r.sent;
      lastError = null;
      if (r.seeded) console.log('Seed du statut — aucun envoi au premier run');
    } catch (e) {
      // API injoignable : on ne touche pas à l'état (pas de fausse alerte).
      lastError = e;
      console.warn('summary indisponible:', String((e && e.message) || e).slice(0, 160));
    }
    await saveState(state);
    if (Date.now() + tickMs > deadline) break;
    await sleep(tickMs);
  }

  console.log('Done. Événements', totalEvents, '· envoyés', totalSent);
  return { ok: lastError == null, fetched: 1, events: totalEvents, sent: totalSent };
}

function eventKey(event) {
  const target = (event.incident || event.maintenance || event.component || {}).id || '';
  return event.kind + ':' + target;
}

if (require.main === module) {
  main().catch((e) => {
    console.error('Statut Discord error:', e.message || e);
    process.exit(1);
  });
}

module.exports = {
  main,
  INDICATORS,
  COMPONENT_STATUS,
  INCIDENT_STATUS,
  MAINTENANCE_STATUS,
  IMPACT,
  SUMMARY_URL,
  STATE_FILE,
  indicatorOf,
  impactOf,
  componentStatusOf,
  parseSummary,
  diffState,
  stateFromSummary,
  normalizeState,
  emptyState,
  buildCard,
  postEvent,
  fetchSummary,
  runOnce,
  loadState,
  saveState,
  eventKey,
};
