'use strict';
/**
 * Pourcentages MAISON : calcul pur, à partir de nos propres observations.
 *
 * Chaque visiteur anonyme a une position connue (0 à 9 999) dans chaque
 * expérience nommée, et Discord répond s'il est dedans ou non. En cumulant ces
 * points, chaque plage est encadrée entre un « dedans » et un « dehors »
 * voisins : on obtient un pourcentage avec ses bornes, sans aucune source tierce.
 *
 * Sur la carte de position_bounds (I dedans, O dehors, . inconnu), on ajoute la
 * variante reçue : `bucket` s'il n'y en a qu'une, sinon `vmap` (un caractère
 * par position).
 */
const P = require('./position_bounds');
const { snapBoundary } = require('./exact_ranges');

const SPACE = P.SPACE;
const round2 = (x) => Math.round(x * 100) / 100;

/** Variante → caractère : -1 « aucune », 0 témoin, 1 à 35 traitements. */
function bucketChar(b) {
  if (!Number.isInteger(b) || b < -1 || b > 35) return 'I';
  return b === -1 ? '-' : b.toString(36);
}
function charBucket(c) {
  if (c === '-') return -1;
  return c === 'I' ? null : parseInt(c, 36);
}
const isTreatment = (c) => c !== 'O' && c !== '-' && c !== '0';
const validVmap = (m) => typeof m === 'string' && m.length === SPACE && !/[^.IO\-0-9a-z]/.test(m);

/** Champs de variante à conserver quand un état est recopié. */
function carry(state) {
  const out = {};
  if (state && Number.isInteger(state.bucket)) out.bucket = state.bucket;
  if (state && validVmap(state.vmap)) out.vmap = state.vmap;
  return out;
}

/** Note la variante reçue par une position « dedans ». */
function markBucket(state, pos, bucket) {
  if (!Number.isInteger(bucket) || !Number.isInteger(pos) || pos < 0 || pos >= SPACE) return state;
  if (state.map[pos] !== 'I') return state; // position contestée : on ne tranche pas
  if (!state.vmap) {
    if (state.bucket == null) state.bucket = bucket;
    if (state.bucket === bucket) return state;
    state.vmap = '.'.repeat(SPACE); // deuxième variante : une carte devient nécessaire
  }
  state.vmap = state.vmap.slice(0, pos) + bucketChar(bucket) + state.vmap.slice(pos + 1);
  return state;
}

/** Carte complète : la variante là où elle est connue, sinon la variante unique. */
function labels(state) {
  const single = bucketChar(Number.isInteger(state.bucket) ? state.bucket : undefined);
  const vmap = validVmap(state.vmap) ? state.vmap : null;
  const out = new Array(SPACE);
  for (let i = 0; i < SPACE; i++) {
    const m = state.map[i];
    if (m !== 'I') out[i] = m;
    else out[i] = vmap && vmap[i] !== '.' ? vmap[i] : single;
  }
  return out;
}

/** Plages estimées d'une suite de points étiquetés, avec bornes min et max. */
function rangesOf(chars, wanted) {
  const runs = [];
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i];
    if (c === '.') continue;
    const last = runs[runs.length - 1];
    if (last && last.c === c) last.hi = i;
    else runs.push({ c, lo: i, hi: i });
  }
  let min = 0;
  let max = 0;
  let est = 0;
  const ranges = [];
  runs.forEach((r, i) => {
    if (r.c !== wanted) return;
    const before = i ? runs[i - 1].hi : -1;
    const after = i + 1 < runs.length ? runs[i + 1].lo : SPACE;
    const start = i ? snapBoundary(before, r.lo) : 0;
    const end = i + 1 < runs.length ? snapBoundary(r.hi, after) : SPACE;
    min += r.hi - r.lo + 1;
    max += after - before - 1;
    est += end - start;
    ranges.push([start, end]);
  });
  return { min: round2(min / 100), max: round2(max / 100), pct: round2(est / 100), ranges };
}

/**
 * @returns {null|{pct:number,min:number,max:number,width:number,positions:number,
 *   revision:*, variants:Array<{bucket:number|null,pct:number,min:number,max:number,ranges:number[][]}>}}
 *   pct = part des positions qui reçoivent un traitement (témoin exclu).
 */
function measure(raw) {
  const state = { ...P.normalize(raw), ...carry(raw) };
  const chars = labels(state);
  const present = [...new Set(chars)].filter((c) => c !== '.' && c !== 'O').sort();
  if (!present.length) return null;
  const total = rangesOf(chars.map((c) => (c === '.' ? '.' : isTreatment(c) ? 'T' : 'O')), 'T');
  return {
    pct: total.pct,
    min: total.min,
    max: total.max,
    width: round2(total.max - total.min),
    positions: chars.reduce((n, c) => n + (c !== '.'), 0),
    revision: state.revision,
    variants: present.map((c) => ({ bucket: charBucket(c), ...rangesOf(chars, c) })),
  };
}

// Tolérance d'arrondi : deux mesures au centième près sont identiques.
const EPS = 0.011;
const disjoint = (a, b) => a.min > b.max + EPS || a.max < b.min - EPS;

/**
 * Compare une mesure au dernier état ANNONCÉ. On n'annonce un changement que si
 * les deux intervalles ne se recoupent pas : c'est alors une certitude, pas du
 * bruit d'échantillonnage.
 * @returns {null|'new'|'changed'|'split'}
 */
function compare(ack, m) {
  if (!ack || ack.retired) return 'new';
  if (disjoint(m, ack)) return 'changed';
  const before = new Map((ack.variants || []).map((v) => [v.bucket, v]));
  if (before.has(null) || m.variants.some((v) => v.bucket === null)) return null;
  for (const v of m.variants) if (!before.has(v.bucket) || disjoint(v, before.get(v.bucket))) return 'split';
  return null;
}

module.exports = { bucketChar, charBucket, carry, markBucket, measure, compare };
