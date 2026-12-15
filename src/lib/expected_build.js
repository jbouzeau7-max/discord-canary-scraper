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
 * Le watcher a vu un NOUVEAU hash dans version.canary.json, mais l'edge qui
 * sert /app renvoie encore l'ancien build (mesuré en production : 0,3 à
 * 4,5 s de retard, 45 fois en 18 h). Avant : index.js faisait un FAST SKIP et
 * le watcher ne relançait un process complet que 4 s plus tard. Ici on
 * re-sonde l'HTML en place, toutes les `delayMs`, jusqu'à ce que /app serve
 * ce hash (ou un build plus récent), sans dépasser `maxWaitMs`.
 */
async function awaitExpectedVersionHash(build, expectedHash, opts = {}) {
  if (!build || !expectedHash || versionHashMatches(build.versionHash, expectedHash)) return build;
  const fetcher = opts.fetchBuild || require('./canary').fetchBuild;
  const sleepImpl = opts.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const now = opts.now || Date.now;
  const deadline = now() + (opts.maxWaitMs ?? 8000);
  const delay = Math.max(1, opts.delayMs ?? 400);
  const num = (v) => (/^\d+$/.test(String(v)) ? Number(v) : 0);
  let cur = build;
  let attempts = 0;
  while (now() < deadline) {
    await sleepImpl(Math.min(delay, Math.max(0, deadline - now())));
    if (now() >= deadline) break;
    attempts++;
    let next;
    try {
      next = await fetcher();
    } catch (e) {
      if (e && e.retryAfterTooLong) break;
      continue;
    }
    if (!next || !next.buildNumber) continue;
    if (versionHashMatches(next.versionHash, expectedHash) || num(next.buildNumber) > num(cur.buildNumber)) {
      console.log('EXPECTED_HASH served after', attempts, 'probe(s)', next.buildNumber);
      return next;
    }
  }
  console.log('EXPECTED_HASH not served yet after', attempts, 'probe(s) — continue with', cur.buildNumber);
  return cur;
}

module.exports = { awaitExpectedBuild, awaitExpectedVersionHash, versionHashMatches };

if (require.main === module) {
  awaitExpectedBuild(null, process.env.EXPECTED_BUILD)
    .catch((e) => console.warn('EXPECTED_BUILD', e.message))
    .finally(() => process.exit(0));
}
