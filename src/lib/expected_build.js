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
    const settled = await Promise.allSettled(Array.from({ length: hedge }, () => fetcher()));
    if (settled.some((r) => r.status === 'rejected' && r.reason && r.reason.retryAfterTooLong)) break;
    const ok = settled
      .filter((r) => r.status === 'fulfilled' && r.value && r.value.buildNumber)
      .map((r) => r.value);
    const match = ok.find((b) => versionHashMatches(b.versionHash, expectedHash))
      || ok.filter((b) => num(b.buildNumber) > num(cur.buildNumber))
        .sort((a, b) => num(b.buildNumber) - num(a.buildNumber))[0];
    if (match) {
      console.log('EXPECTED_HASH served after', rounds, 'round(s) ×', hedge, match.buildNumber);
      console.log(
        'BUILD_NUMBER:', match.buildNumber,
        '| js:', (match.assets || []).length,
        '| css:', (match.cssAssets || []).length,
      );
      return match;
    }
  }
  console.log('EXPECTED_HASH not served yet after', rounds, 'round(s) ×', hedge, '— continue with', cur.buildNumber);
  return cur;
}

module.exports = { awaitExpectedBuild, awaitExpectedVersionHash, versionHashMatches };

if (require.main === module) {
  awaitExpectedBuild(null, process.env.EXPECTED_BUILD)
    .catch((e) => console.warn('EXPECTED_BUILD', e.message))
    .finally(() => process.exit(0));
}
