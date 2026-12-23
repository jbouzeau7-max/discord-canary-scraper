'use strict';

// Des edges CDN peuvent renvoyer des builds dans le désordre. Garder le plus
// récent observé et ne jamais lancer une nouvelle sonde après l'échéance.
async function awaitExpectedBuild(build, expected, opts = {}) {
  const number = (v) => /^\d+$/.test(String(v)) && Number.isSafeInteger(Number(v)) ? Number(v) : 0;
  const want = number(expected);
  if (!want) return build;
  const fetcher = opts.fetchBuild || require('./canary').fetchBuild;
  const deadline = Date.now() + (opts.maxWaitMs ?? 25000);
  const delay = Math.max(1, opts.delayMs ?? 1500);
  let cur = build;
  let pause = Boolean(cur);
  let nextDelay = delay;
  while (number(cur?.buildNumber) < want && Date.now() < deadline) {
    if (pause) {
      await new Promise((r) => setTimeout(r, Math.min(nextDelay, deadline - Date.now())));
      if (Date.now() >= deadline) break;
    }
    pause = true;
    nextDelay = delay;
    try {
      const next = await fetcher();
      if (number(next?.buildNumber) > number(cur?.buildNumber)) cur = next;
    } catch (e) {
      console.warn('EXPECTED_BUILD refetch', e.message);
      if (e.retryAfterTooLong) break;
      if (e.retryAfterMs > 0) {
        nextDelay = Math.max(delay, e.retryAfterMs);
        if (nextDelay >= deadline - Date.now()) break;
      }
    }
  }
  return cur;
}

/** Deux empreintes de build désignent-elles le même déploiement ? (préfixes ≥ 7) */
function versionHashMatches(a, b) {
  const x = String(a || '').trim().toLowerCase();
  const y = String(b || '').trim().toLowerCase();
  if (x.length < 7 || y.length < 7) return false;
  return x.startsWith(y) || y.startsWith(x);
}

/**
 * Attend des requêtes parallèles, mais rend la main DÈS que l'une sert le hash
 * attendu (avant : la plus lente des trois retardait tout le tour).
 * @returns {Promise<{match:object|null, builds:object[], retryAfterTooLong:boolean}>}
 */
function raceForHash(promises, expectedHash) {
  return new Promise((resolve) => {
    const out = { match: null, builds: [], retryAfterTooLong: false };
    let left = promises.length;
    if (!left) resolve(out);
    const settle = () => { if (--left === 0) resolve(out); };
    for (const p of promises) {
      Promise.resolve(p).then((b) => {
        if (b && b.buildNumber) {
          out.builds.push(b);
          if (!out.match && versionHashMatches(b.versionHash, expectedHash)) {
            out.match = b;
            resolve(out);
          }
        }
        settle();
      }, (e) => {
        if (e && e.retryAfterTooLong) out.retryAfterTooLong = true;
        settle();
      });
    }
  });
}

/**
 * Première lecture de /app quand le hash du nouveau build est déjà connu :
 * plusieurs requêtes d'emblée (Discord déploie serveur par serveur). Si aucune
 * ne le sert encore, rend le build le plus récent vu ; awaitExpectedVersionHash
 * prend la suite. Tout échoue → fetchBuild classique, avec ses reprises.
 */
async function fetchBuildExpecting(expectedHash, opts = {}) {
  const canary = () => require('./canary');
  const classic = opts.fetchBuildClassic || (() => canary().fetchBuild());
  if (!expectedHash) return classic();
  const fetcher = opts.fetchBuild || (() => canary().fetchBuild({ quiet: true, attempts: 1 }));
  const hedge = Math.max(1, Math.min(8, Math.floor(opts.hedge ?? 3)));
  const { match, builds } = await raceForHash(Array.from({ length: hedge }, () => fetcher()), expectedHash);
  const num = (v) => (/^\d+$/.test(String(v)) ? Number(v) : 0);
  const best = match || builds.sort((a, b) => num(b.buildNumber) - num(a.buildNumber))[0];
  if (!best) return classic();
  console.log('BUILD_NUMBER:', best.buildNumber, '| js:', (best.assets || []).length, '| css:', (best.cssAssets || []).length, match ? '| hash attendu servi' : '| hash attendu pas encore servi');
  return best;
}

/**
 * Le watcher a vu un NOUVEAU hash dans version.canary.json, mais /app renvoie
 * encore l'ancien build (mesuré en production : médiane 1 s, p90 4,9 s,
 * jusqu'à 6,6 s). Pendant ce temps Discord déploie progressivement : des
 * réponses de tailles différentes alternent, certains serveurs ont déjà le
 * nouveau build. On envoie donc `hedge` requêtes EN PARALLÈLE à chaque tour
 * (cache-busters distincts) : la première qui sert ce hash, ou un build plus
 * récent, gagne. Avant : une seule requête toutes les ~430 ms.
 */
async function awaitExpectedVersionHash(build, expectedHash, opts = {}) {
  if (!build || !expectedHash || versionHashMatches(build.versionHash, expectedHash)) return build;
  const fetcher = opts.fetchBuild
    || (() => require('./canary').fetchBuild({ quiet: true, attempts: 1 }));
  const sleepImpl = opts.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const now = opts.now || Date.now;
  const deadline = now() + (opts.maxWaitMs ?? 8000);
  const delay = Math.max(1, opts.delayMs ?? 200);
  const hedge = Math.max(1, Math.min(8, Math.floor(opts.hedge ?? 3)));
  const num = (v) => (/^\d+$/.test(String(v)) ? Number(v) : 0);
  let cur = build;
  let rounds = 0;
  let first = true;
  while (now() < deadline) {
    // Premier tour immédiat : le déploiement est en cours, un autre serveur
    // a peut-être déjà le nouveau build.
    if (!first) {
      await sleepImpl(Math.min(delay, Math.max(0, deadline - now())));
      if (now() >= deadline) break;
    }
    first = false;
    rounds++;
    const { match, builds, retryAfterTooLong } = await raceForHash(
      Array.from({ length: hedge }, () => fetcher()),
      expectedHash,
    );
    if (!match && retryAfterTooLong) break;
    const found = match
      || builds.filter((b) => num(b.buildNumber) > num(cur.buildNumber))
        .sort((a, b) => num(b.buildNumber) - num(a.buildNumber))[0];
    if (found) {
      console.log('EXPECTED_HASH served after', rounds, 'round(s) ×', hedge, found.buildNumber);
      console.log(
        'BUILD_NUMBER:', found.buildNumber,
        '| js:', (found.assets || []).length,
        '| css:', (found.cssAssets || []).length,
      );
      return found;
    }
  }
  console.log('EXPECTED_HASH not served yet after', rounds, 'round(s) ×', hedge, '— continue with', cur.buildNumber);
  return cur;
}

module.exports = { awaitExpectedBuild, awaitExpectedVersionHash, fetchBuildExpecting, raceForHash, versionHashMatches };

if (require.main === module) {
  awaitExpectedBuild(null, process.env.EXPECTED_BUILD)
    .catch((e) => console.warn('EXPECTED_BUILD', e.message))
    .finally(() => process.exit(0));
}
