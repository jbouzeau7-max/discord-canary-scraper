'use strict';
/**
 * Récolte des échantillons pour les rollouts maison (own_rollouts.js).
 *
 * rollouts_fast.js lit /experiments toutes les 5 s pour les serveurs ; chaque
 * réponse porte aussi l'affectation d'un visiteur anonyme. On la compare tout
 * de suite à la carte connue :
 *   - rien d'anormal → mise de côté, traitée par lots ;
 *   - nouvelle révision, position qui change de camp, expérience inconnue →
 *     salve d'échantillons, puis mesure et message en 1 à 3 minutes.
 *
 * Tout se passe en arrière-plan : les sondes serveurs et gist n'attendent pas.
 */
const { murmur3 } = require('./murmur3');

const BATCH = 240; // ~20 min de sondes : un seul commit d'état par lot
const MIN_FLUSH = 20;
const RETRY_MS = 60 * 1000;
const QUIET_MS = 15 * 60 * 1000;
const MAX_BURSTS = 4;

/** Raison de soupçonner un changement, ou null. `states` : cartes par nom. */
function suspicion(sample, states, nameByHash) {
  const got = new Map();
  for (const a of sample.assignments) if (Array.isArray(a) && Number.isInteger(a[0])) got.set(a[0], a);
  for (const [hash, a] of got) {
    const name = nameByHash.get(hash);
    if (!name) continue;
    const st = states[name];
    if (!st) return { name, why: 'nouvelle' };
    if (st.revision != null && a[1] !== st.revision) return { name, why: 'révision' };
    if (typeof st.map === 'string' && st.map[murmur3(`${name}:${sample.id}`) % 10000] === 'O') return { name, why: 'montée' };
  }
  for (const [name, st] of Object.entries(states)) {
    if (!st || typeof st.map !== 'string' || got.has(murmur3(name))) continue;
    if (st.map[murmur3(`${name}:${sample.id}`) % 10000] === 'I') return { name, why: 'absence' };
  }
  return null;
}

/**
 * @param {object} deps
 * @param {() => Promise<object>} deps.loadStates cartes connues { nom: état }
 * @param {() => Promise<string[]>} deps.loadNames noms d'expériences connus
 * @param {() => Promise<Array>} deps.burst salve d'échantillons
 * @param {(samples: Array) => Promise<{pending?:string[], failed?:boolean}>} deps.run passe de mesure
 */
function createCollector({ loadStates, loadNames, burst, run, now = Date.now, log = console.log }) {
  let buffer = [];
  let states = null;
  let names = null;
  let busy = null;
  let stopped = false;
  let retryAt = 0;
  let bursts = 0;
  let wanted = null; // changement soupçonné, en attente de salve
  const quietUntil = new Map();

  async function reload() {
    states = (await loadStates()) || {};
    if (!names) {
      names = new Map();
      for (const n of await loadNames()) {
        const h = murmur3(n);
        names.set(h, names.has(h) && names.get(h) !== n ? null : n); // collision : nom ambigu
      }
    }
    for (const n of Object.keys(states)) names.set(murmur3(n), n);
  }

  async function measure(reason, withBurst) {
    let samples = buffer;
    buffer = [];
    if (withBurst) samples = samples.concat(await burst());
    if (samples.length < MIN_FLUSH) return;
    const result = (await run(samples)) || {};
    await reload();
    // Nouvelle salve si le résultat n'est pas définitif, en nombre limité :
    // message non livré, révision encore en cours de propagation chez Discord,
    // ou pourcentage pas assez précis.
    const spreading = reason && samples.slice(-10)
      .map((s) => suspicion(s, states, names))
      .some((s) => s && s.name === reason.name && s.why === 'révision');
    const again = result.failed ? 'message à renvoyer'
      : spreading ? 'révision en propagation'
        : (result.pending || []).length ? 'à affiner' : null;
    if (again && (withBurst || result.failed) && bursts < MAX_BURSTS) {
      retryAt = now() + RETRY_MS / 2;
      wanted = { name: (result.pending || [])[0] || (reason && reason.name) || 'mesure', why: again };
    } else {
      if (reason) quietUntil.set(reason.name, now() + QUIET_MS);
      bursts = 0;
    }
  }

  function start(reason, withBurst) {
    if (withBurst) {
      bursts++;
      retryAt = now() + RETRY_MS;
      log(`[maison] ${reason.name} : ${reason.why} → salve ${bursts}`);
    }
    wanted = null;
    busy = measure(reason, withBurst)
      .catch((e) => log('[maison] mesure interrompue:', String((e && e.message) || e).slice(0, 120)))
      .finally(() => { busy = null; });
    return busy;
  }

  return {
    /** Reçoit l'échantillon d'une sonde. Ne bloque jamais l'appelant. */
    async push(sample) {
      if (stopped || !sample) return;
      if (!states) await reload();
      const s = suspicion(sample, states, names);
      const fresh = s && !((quietUntil.get(s.name) || 0) > now());
      if (fresh && !busy && !wanted) {
        wanted = s;
        buffer = []; // les échantillons d'avant le changement fausseraient la mesure
      }
      buffer.push(sample);
      if (busy) return;
      if (wanted && now() >= retryAt) start(wanted, true);
      else if (!wanted && buffer.length >= BATCH) start(null, false);
    },
    /** Fin du job : termine la mesure en cours et traite le reste, sans salve. */
    async stop() {
      stopped = true;
      if (busy) await busy;
      if (buffer.length >= MIN_FLUSH) await start(null, false);
    },
    idle: () => busy || Promise.resolve(),
  };
}

module.exports = { createCollector, suspicion, BATCH, MIN_FLUSH };
