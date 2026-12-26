#!/usr/bin/env node
/**
 * Rollouts utilisateurs MAISON : nos mesures, nos messages.
 *
 * Aucune source tierce : les échantillons viennent des réponses anonymes de
 * Discord que rollouts_fast.js récupère déjà toutes les 5 s (plus une salve
 * quand un changement est suspecté). Ce script :
 *   1. ajoute les échantillons à la carte des positions
 *      (data/user_rollout_positions.json) ;
 *   2. calcule le pourcentage et ses bornes (lib/own_measure.js) ;
 *   3. annonce un changement quand il est CERTAIN (intervalles disjoints).
 *
 * Portée : les expériences que Discord sert aux visiteurs sans compte. Les
 * autres restent couvertes par gist_user_rollouts.js, qui laisse la main à
 * cette mesure dès qu'elle existe (ownedIds).
 *
 * L'état data/own_rollouts.json garde le dernier pourcentage ANNONCÉ : un
 * webhook en échec est retenté au passage suivant. Premier passage silencieux.
 *
 * Env : OWN_SAMPLES_FILE (échantillons JSON transmis par rollouts_fast.js),
 *       POSITIONS_SAMPLES (échantillons à prélever si aucun n'est transmis, 150).
 */
'use strict';
const path = require('path');
const fs = require('fs-extra');
const { writeJsonAtomic } = require('./lib/atomic');
const { murmur3 } = require('./lib/murmur3');
const { measure, compare } = require('./lib/own_measure');
const positions = require('./user_rollout_positions');

const DATA = path.join(__dirname, '..', 'data');
const STATE = path.join(DATA, 'own_rollouts.json');
const POSITIONS = path.join(DATA, 'user_rollout_positions.json');
// Largeur maximale de l'intervalle (en points) pour annoncer un pourcentage.
const MAX_WIDTH = 1.5;
// Expérience qui ne répond plus : preuves et durée avant de l'annoncer (l'API
// l'oublie parfois quelques minutes, sans que le rollout ait changé).
const GONE_MS = 45 * 60 * 1000;
const GONE_PROOFS = 20;

const isObject = (x) => Boolean(x) && typeof x === 'object' && !Array.isArray(x);

async function readState(file = STATE) {
  try {
    const j = await fs.readJson(file);
    return isObject(j) && isObject(j.experiments) ? j : null;
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e; // illisible : ne pas repartir de zéro (messages perdus ou répétés)
  }
}

/** Expériences dont NOTRE mesure fait foi (utilisé par gist_user_rollouts.js). */
function ownedIds(state) {
  const out = new Set();
  for (const [id, e] of Object.entries((state && state.experiments) || {})) if (isObject(e) && !e.retired) out.add(id);
  return out;
}

/**
 * Suit les expériences absentes de tout le lot. Une preuve = un visiteur dont
 * la position était dans le rollout et qui n'a rien reçu.
 */
function trackMissing(prevMissing, maps, samples, now) {
  const next = {};
  for (const [name, state] of Object.entries(maps)) {
    if (!state || typeof state.map !== 'string') continue;
    const hash = murmur3(name);
    const served = samples.some((s) => s.assignments.some((a) => Array.isArray(a) && a[0] === hash));
    if (served) continue;
    let proofs = 0;
    for (const s of samples) if (state.map[murmur3(`${name}:${s.id}`) % 10000] === 'I') proofs++;
    const before = prevMissing && prevMissing[name];
    if (!before && !proofs) continue;
    next[name] = { since: before ? before.since : now, proofs: (before ? before.proofs : 0) + proofs };
  }
  return next;
}

/** Changements à annoncer + état silencieusement à jour (pur, testable). */
function plan({ announced, maps, missing, now, firstRun }) {
  const changes = [];
  const quiet = {};
  const pending = [];
  for (const [id, state] of Object.entries(maps)) {
    const before = announced[id];
    const gone = missing[id];
    if (gone) {
      if (firstRun) {
        // Déjà arrêtée avant la mise en service : mémorisée, jamais annoncée.
        const last = measure(state);
        if (last) quiet[id] = { ...last, at: now, retired: true };
      } else if (before && !before.retired && now - gone.since >= GONE_MS && gone.proofs >= GONE_PROOFS) {
        changes.push({ kind: 'gone', id, before, after: { ...before, retired: true, at: now } });
      }
      continue; // absente : aucune mesure fraîche à comparer
    }
    const m = measure(state);
    if (!m) continue;
    const after = { ...m, at: now };
    const kind = compare(before, m);
    if (m.width > MAX_WIDTH) {
      pending.push(id); // pas assez précis : on échantillonne encore
      continue;
    }
    if (kind && !firstRun) changes.push({ kind, id, before, after });
    else if (!before || firstRun || m.width <= before.width + 0.011) quiet[id] = after;
  }
  return { changes, quiet, pending };
}

// ─── Messages ───────────────────────────────────────────────────────────────

const fmt = (x) => Number(x).toFixed(2).replace('.', ',') + ' %';
const fmtDelta = (d) => (d > 0 ? '+' : '') + d.toFixed(2).replace('.', ',') + ' pts';
function bar(pct, width = 12) {
  const n = Math.round((Math.max(0, Math.min(100, pct)) / 100) * width);
  return '▰'.repeat(n) + '▱'.repeat(width - n);
}
function variantName(b) {
  if (b === null) return 'Traitement';
  if (b === -1) return 'Hors expérience';
  return b === 0 ? 'Témoin' : `Variante ${b}`;
}
const COLORS = { new: 0x3498db, up: 0x2ecc71, down: 0xe67e22, split: 0x9b59b6, gone: 0xe74c3c };

function buildEmbed({ kind, id, before, after }, titles = {}) {
  const title = titles[id] && titles[id] !== id ? titles[id] : id;
  const known = before && !before.retired ? before : null;
  const delta = kind === 'changed' && known ? Math.round((after.pct - known.pct) * 100) / 100 : 0;
  const heading = {
    new: before ? 'Rollout de retour' : 'Nouveau rollout',
    changed: delta < 0 ? 'Baisse de rollout' : 'Montée de rollout',
    split: 'Répartition des variantes modifiée',
    gone: 'Rollout arrêté',
  }[kind];
  const lines = [];
  if (kind === 'gone') {
    lines.push(`Discord ne distribue plus cette expérience. Dernière mesure : **${fmt(before.pct)}**.`);
  } else {
    lines.push(`\`${bar(after.pct)}\` **${fmt(after.pct)}**${delta ? ` · avant ${fmt(known.pct)} (${fmtDelta(delta)})` : ''}`);
    if (after.width > 0.1) lines.push(`Mesure en cours d’affinage : entre ${fmt(after.min)} et ${fmt(after.max)}.`);
  }
  if (title !== id) lines.push(`-# \`${id}\``);
  lines.push(`-# Détecté <t:${Math.floor(after.at / 1000)}:R>`);
  const old = new Map(((known && known.variants) || []).map((v) => [v.bucket, v]));
  const fields = kind === 'gone' ? [] : after.variants.slice(0, 12).map((v) => {
    const prev = old.get(v.bucket);
    const was = prev && Math.abs(prev.pct - v.pct) > 0.011 ? ` (avant ${fmt(prev.pct)})` : '';
    const ranges = v.ranges.slice(0, 8).map(([a, b]) => `${a}–${b}`).join(', ') + (v.ranges.length > 8 ? '…' : '');
    return { name: variantName(v.bucket), value: `**${fmt(v.pct)}**${was}\n-# plages ${ranges}`, inline: true };
  });
  return {
    title: `${heading} — ${title}`.slice(0, 256),
    description: lines.join('\n'),
    color: kind === 'changed' ? (delta < 0 ? COLORS.down : COLORS.up) : COLORS[kind],
    fields,
    footer: { text: `Mesure maison · visiteurs sans compte · ${after.positions.toLocaleString('fr-FR')} positions vérifiées` },
    timestamp: new Date(after.at).toISOString(),
  };
}

function webhookUrl(env = process.env) {
  for (const k of ['UR_WEBHOOK', 'USER_ROLLOUT_WEBHOOK_URL', 'APEX_WEBHOOK_URL', 'ROLLOUT_WEBHOOK_URL', 'DISCORD_WEBHOOK_URL']) {
    if (String(env[k] || '').trim()) return env[k].trim();
  }
  return null;
}

async function post(embeds) {
  const url = webhookUrl();
  if (!url) {
    console.warn('Webhook manquant : le changement sera retenté.');
    return false;
  }
  const { sendEmbeds } = require('./lib/webhook');
  const { DEFAULT_BOT_NAME, DEFAULT_AVATAR_URL } = require('./lib/utils');
  const res = await sendEmbeds(url, { username: DEFAULT_BOT_NAME, avatar_url: DEFAULT_AVATAR_URL }, embeds, { identity: 'userRollouts' });
  return Boolean(res && res.ok && res.sent > 0);
}

async function loadTitles() {
  const out = {};
  try {
    const reg = await fs.readJson(path.join(DATA, 'experiment_types.json'));
    for (const [id, t] of Object.entries(reg.types || {})) if (t && t.title) out[id] = t.title;
  } catch { /* titres facultatifs : l'identifiant suffit */ }
  return out;
}

async function readSamples(file) {
  if (!file) return [];
  const list = await fs.readJson(file);
  return (Array.isArray(list) ? list : []).filter((s) => s && typeof s.id === 'string' && Array.isArray(s.assignments));
}

/** @returns {Promise<{ok:boolean, changes:number, delivered:number, pending:string[]}>} */
async function main(deps = {}) {
  const now = deps.now ?? Date.now();
  const stateFile = deps.stateFile || STATE;
  const positionsFile = deps.positionsFile || POSITIONS;
  let samples = deps.samples || await readSamples(process.env.OWN_SAMPLES_FILE);
  if (!samples.length) { // lancé seul : on prélève nous-mêmes
    samples = (await positions.sample(Number(process.env.POSITIONS_SAMPLES) || 150, deps.sampling || {})).samples;
  }
  const prev = await readState(stateFile);
  const announced = (prev && prev.experiments) || {};

  const out = await positions.main({
    ...(deps.positions || {}),
    out: positionsFile,
    now,
    extraSamples: samples,
    samples: 0,
  });
  if (out.lastRun.skipped) return { ok: true, changes: 0, delivered: 0, pending: [] };
  const maps = out.experiments || {};
  const missing = trackMissing(prev && prev.missing, maps, samples, now);
  const { changes, quiet, pending } = plan({ announced, maps, missing, now, firstRun: !prev });

  const experiments = { ...announced, ...quiet };
  const titles = deps.titles || await loadTitles();
  let delivered = 0;
  for (let i = 0; i < changes.length; i += 10) {
    const lot = changes.slice(i, i + 10);
    let ok = false;
    try {
      ok = await (deps.post || post)(lot.map((c) => buildEmbed(c, titles)));
    } catch (e) {
      console.warn('Rollouts maison: envoi impossible:', String((e && e.message) || e).slice(0, 120));
    }
    if (!ok) break; // non livré = non acquitté : retenté au prochain passage
    for (const c of lot) experiments[c.id] = c.after;
    delivered += lot.length;
  }
  await writeJsonAtomic(stateFile, {
    schemaVersion: 1,
    updatedAt: new Date(now).toISOString(),
    semantics: 'Part des positions (0-9999) qui reçoivent un traitement, mesurée par nos requêtes anonymes. Dernier état annoncé.',
    pending,
    missing,
    experiments,
  }, 1);
  console.log('Rollouts maison:', JSON.stringify({ suivies: Object.keys(maps).length, changements: changes.length, livres: delivered, aAffiner: pending }));
  return { ok: delivered === changes.length, changes: changes.length, delivered, pending };
}

if (require.main === module) {
  main().then((r) => { if (!r.ok) process.exitCode = 2; }).catch((e) => {
    console.error(e);
    process.exitCode = 1;
  });
}

module.exports = { main, plan, trackMissing, buildEmbed, readState, ownedIds, STATE, POSITIONS };
