#!/usr/bin/env node
/**
 * Scrape watcher — détection quasi temps réel des nouveaux builds Canary.
 *
 * Pourquoi : la chaîne historique (cron toutes les 5 min ou trigger externe toutes les
 * 20-50 s → démarrage runner → npm ci → scrape) ajoutait 30 s à plusieurs
 * minutes avant la première notification. Ici le runner est déjà chaud :
 *  - sonde légère `version.canary.json` (≈70 octets) toutes les SCRAPE_WATCH_TICK_MS
 *    (2 s) + l'HTML /app toutes les SCRAPE_WATCH_HTML_EVERY ticks (filet de sécurité) ;
 *  - dès que le hash/BUILD_NUMBER diffère de l'état local → le scrape part dans
 *    un processus index.js DÉJÀ démarré, référence en mémoire (process enfant :
 *    index.js garde ses process.exit) ; repli sur un démarrage classique ;
 *  - commit de l'état APRÈS la notification (le webhook part pendant le scrape).
 *
 * Env :
 *   SCRAPE_WATCH_MS          durée du watch (défaut 28 min)
 *   SCRAPE_WATCH_TICK_MS     intervalle de sonde (défaut 2000)
 *   SCRAPE_WATCH_HTML_EVERY  sonde HTML tous les N ticks (défaut 5)
 *   SCRAPE_WATCH_COMMIT=0    désactive le commit (tests/local)
 *   SCRAPE_WATCH_STANDBY=0   pas de processus prêt d'avance
 *   SCRAPE_WATCH_HEDGE_MS    sonde sans réponse après ce délai → une 2e part en
 *                            parallèle (400 ms) : une requête lente ne retarde plus
 *                            la détection
 *   SCRAPE_WATCH_COMMIT_BUDGET_S        budget réseau d'un commit en boucle (20 s)
 *   SCRAPE_WATCH_COMMIT_FINAL_BUDGET_S  budget du push final en fin de fenêtre (150 s)
 *   SCRAPE_WATCH_COMMIT_RETRY_MS        délai avant de retenter un push en attente (30 s)
 *
 * GitHub injoignable (commit-state.sh → 75) : l'état reste commité localement,
 * les scrapes continuent (aucune notification retardée), le push est retenté
 * dès que `git ls-remote` répond, et un push final borne la fin de fenêtre.
 * Avant : le premier échec réseau arrêtait le runner et l'état non poussé était
 * perdu → le runner suivant renvoyait les mêmes notifications.
 */
'use strict';
const path = require('path');
const fs = require('fs-extra');
const https = require('https');
const fetch = require('node-fetch');
const { spawn } = require('child_process');
const { DEFAULT_UA, sleep, envNumber } = require('./lib/utils');
const { parseGlobalEnv, CANARY_APP } = require('./lib/canary');
const { startPrewarm } = require('./lib/pool_prewarm');

const ROOT = path.join(__dirname, '..');
const BUILD_FILE = path.join(ROOT, 'data', 'build.json');
const VERSION_URL = 'https://canary.discord.com/assets/version.canary.json';

const WATCH_MS = envNumber('SCRAPE_WATCH_MS', 28 * 60 * 1000, { min: 0 });
const TICK_MS = envNumber('SCRAPE_WATCH_TICK_MS', 2000, { min: 250 });
const HTML_EVERY = envNumber('SCRAPE_WATCH_HTML_EVERY', 5, { min: 1, int: true });
const SCRAPE_TIMEOUT_MS = envNumber('SCRAPE_WATCH_RUN_TIMEOUT_MS', 10 * 60 * 1000, { min: 10000 });
const PROBE_TIMEOUT_MS = envNumber('SCRAPE_WATCH_PROBE_TIMEOUT_MS', 4000, { min: 500 });
const HEDGE_MS = envNumber('SCRAPE_WATCH_HEDGE_MS', 400, { min: 0 });
const STANDBY_ACK_MS = envNumber('SCRAPE_WATCH_STANDBY_ACK_MS', 2000, { min: 100 });
const RETRYABLE_SCRAPE_CODES = new Set([2]);
// commit-state.sh : 75 = GitHub injoignable, état commité localement (réessai sûr).
const COMMIT_RETRYABLE_CODE = 75;
const COMMIT_LOOP_BUDGET_S = envNumber('SCRAPE_WATCH_COMMIT_BUDGET_S', 20, { min: 0, int: true });
const COMMIT_FINAL_BUDGET_S = envNumber('SCRAPE_WATCH_COMMIT_FINAL_BUDGET_S', 150, { min: 0, int: true });
const COMMIT_RETRY_MS = envNumber('SCRAPE_WATCH_COMMIT_RETRY_MS', 30000, { min: 10 });
const COMMIT_RETRY_MAX_MS = 5 * 60 * 1000;
const ASSETS_DIR = path.join(ROOT, 'assets');
const CHUNK_MANIFEST = path.join(ROOT, 'data', 'chunk_manifest.json');

const HEADERS = { 'User-Agent': DEFAULT_UA, 'Cache-Control': 'no-cache', Pragma: 'no-cache' };
// Connexion gardée ouverte : avant, chaque sonde (4 par seconde) refaisait
// DNS + TCP + TLS, donc une réponse plus tardive et du travail inutile.
// Pas de plafond de connexions : une réponse figée ne doit jamais faire attendre
// les sondes suivantes derrière elle.
const probeAgent = new https.Agent({ keepAlive: true, maxFreeSockets: 4 });

/** Réponse en erreur : corps vidé, sinon la connexion resterait occupée. */
function discardBody(res) {
  if (res && res.body && typeof res.body.resume === 'function') res.body.resume();
  return null;
}

/** Hash distant léger (cache-buster pour éviter un HIT Cloudflare périmé). */
async function probeVersionHash(fetchImpl = fetch) {
  try {
    const res = await fetchImpl(VERSION_URL + '?_=' + Date.now(), { headers: HEADERS, timeout: PROBE_TIMEOUT_MS, agent: probeAgent });
    if (!res.ok) return discardBody(res);
    const j = await res.json();
    return j && typeof j.hash === 'string' && /^[a-f0-9]{7,64}$/i.test(j.hash) ? j.hash : null;
  } catch {
    return null;
  }
}

/** BUILD_NUMBER + VERSION_HASH depuis l'HTML /app (plus lourd, ~75 Ko). */
async function probeHtml(fetchImpl = fetch) {
  try {
    const res = await fetchImpl(CANARY_APP + '?_=' + Date.now(), {
      headers: { ...HEADERS, Accept: 'text/html' },
      timeout: PROBE_TIMEOUT_MS * 2,
      agent: probeAgent,
    });
    if (!res.ok) return discardBody(res);
    const env = parseGlobalEnv(await res.text());
    if (!env.BUILD_NUMBER || !/^\d{4,12}$/.test(String(env.BUILD_NUMBER))) return null;
    return { buildNumber: String(env.BUILD_NUMBER), versionHash: env.VERSION_HASH || null };
  } catch {
    return null;
  }
}

/**
 * Sonde de secours : si la première n'a pas répondu après `hedgeMs`, une
 * seconde part en parallèle et la première réponse valable gagne. Avant, une
 * seule requête lente suspendait toute la détection jusqu'à 4 s.
 */
function hedged(probe, hedgeMs) {
  if (!(hedgeMs > 0)) return probe();
  return new Promise((resolve) => {
    let done = false;
    let running = 0;
    let backupStarted = false;
    let timer = null;
    const start = () => {
      running++;
      Promise.resolve().then(probe).catch(() => null).then((v) => {
        running--;
        if (done) return;
        // Réponse vide : on attend l'autre sonde si elle est déjà en route.
        if (v == null && running > 0) return;
        done = true;
        clearTimeout(timer);
        resolve(v == null ? null : v);
      });
    };
    timer = setTimeout(() => {
      if (!done && !backupStarted) {
        backupStarted = true;
        start();
      }
    }, hedgeMs);
    start();
  });
}

/** Résultat d'une promesse, ou undefined si elle dépasse `ms`. */
function within(promise, ms) {
  if (!(ms > 0)) return promise;
  let timer;
  return Promise.race([
    promise,
    new Promise((resolve) => { timer = setTimeout(resolve, ms); }),
  ]).finally(() => clearTimeout(timer));
}

async function readLocal() {
  try {
    const b = await fs.readJson(BUILD_FILE);
    return { buildNumber: b.buildNumber ? String(b.buildNumber) : null, versionHash: b.versionHash || null };
  } catch {
    return { buildNumber: null, versionHash: null };
  }
}

/** Décision pure : faut-il lancer un scrape ? */
function shouldScrape(local, remote) {
  if (!remote) return false;
  if (remote.buildNumber && !local.buildNumber) return true;
  if (remote.buildNumber && local.buildNumber) {
    const delta = Number(remote.buildNumber) - Number(local.buildNumber);
    if (delta < 0) return false; // Un ancien edge a généralement aussi un autre hash.
    if (delta > 0) return true;
  }
  if (remote.versionHash && local.versionHash && remote.versionHash !== local.versionHash) return true;
  if (!local.versionHash && !local.buildNumber) return true;
  return false;
}

function isRetryableScrapeCode(code) {
  return RETRYABLE_SCRAPE_CODES.has(Number(code));
}

function runChild(cmd, args, timeoutMs, extraEnv = null, { killGroup = false, quiet = false } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (c) => {
      if (!done) {
        done = true;
        resolve(c);
      }
    };
    let child;
    try {
      const env = extraEnv ? { ...process.env, ...extraEnv } : process.env;
      // killGroup : groupe de processus dédié → le SIGKILL du délai emporte
      // aussi les git/git-remote-https enfants (vu en production : orphelins
      // encore connectés à GitHub après le kill du bash).
      child = spawn(cmd, args, { cwd: ROOT, env, stdio: quiet ? 'ignore' : 'inherit', detached: killGroup });
    } catch {
      return finish(1);
    }
    const t = setTimeout(() => {
      try {
        if (killGroup && child.pid) process.kill(-child.pid, 'SIGKILL');
        else child.kill('SIGKILL');
      } catch {
        try {
          child.kill('SIGKILL');
        } catch {}
      }
      finish(124);
    }, timeoutMs);
    child.on('error', () => {
      clearTimeout(t);
      finish(1);
    });
    child.on('close', (c) => {
      clearTimeout(t);
      finish(typeof c === 'number' ? c : 1);
    });
  });
}

// ── Processus « prêt d'avance » ──────────────────────────────────────────────
// index.js est démarré entre deux builds (SCRAPE_STANDBY=1) : modules chargés,
// référence et caches en mémoire. À la détection, il ne reste qu'à lui donner
// le départ. Il sert UNE fois ; le suivant est relancé après le commit.
let standby = null;

function startStandby(spawnImpl = spawn) {
  if (standby || process.env.SCRAPE_WATCH_STANDBY === '0') return standby;
  let child;
  try {
    child = spawnImpl(process.execPath, [path.join(__dirname, 'index.js')], {
      cwd: ROOT,
      env: { ...process.env, SCRAPE_STANDBY: '1' },
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    });
  } catch {
    return null;
  }
  const self = { child, alive: true };
  self.exited = new Promise((resolve) => {
    const end = (code) => {
      self.alive = false;
      if (standby === self) standby = null;
      resolve(typeof code === 'number' ? code : 1);
    };
    child.once('error', () => end(1));
    child.once('exit', end); // 'close' n'est pas garanti avec un canal IPC
  });
  child.on('error', () => {}); // une erreur IPC tardive ne doit pas tuer le watcher
  standby = self;
  return self;
}

function stopStandby() {
  const s = standby;
  standby = null;
  if (!s || !s.alive) return;
  try { s.child.kill('SIGKILL'); } catch {}
}

/**
 * Lance le scrape dans le processus en attente.
 * @returns {Promise<number|null>} code de sortie, ou null si le processus n'a
 *   PAS démarré le scrape (l'appelant utilise alors un processus neuf). Une fois
 *   l'accusé reçu, jamais null : le scrape ne peut pas tourner deux fois.
 */
async function runInStandby({ expectedHash = '', timeoutMs = SCRAPE_TIMEOUT_MS, ackMs = STANDBY_ACK_MS } = {}) {
  const s = standby;
  standby = null;
  if (!s || !s.alive) return null;
  const kill = () => { try { s.child.kill('SIGKILL'); } catch {} };
  const started = new Promise((resolve) => {
    s.child.on('message', (msg) => { if (msg && msg.type === 'started') resolve(true); });
    s.exited.then(() => resolve(false));
  });
  try {
    s.child.send({ type: 'go', expectedHash }, () => {});
  } catch {
    kill();
    return null;
  }
  if (!(await within(started, ackMs))) {
    kill();
    await s.exited;
    return null;
  }
  const code = await within(s.exited, timeoutMs);
  if (code !== undefined) return code;
  kill();
  return 124;
}

// ── Préparation des caches (src/lib/cache_warm.js), après le pré-chauffage ───
let warmer = null;
function startCacheWarm() {
  if (warmer || process.env.SCRAPE_WATCH_PREWARM === '0') return;
  try {
    const child = spawn(process.execPath, [path.join(__dirname, 'lib', 'cache_warm.js'), ASSETS_DIR], { cwd: ROOT, stdio: 'inherit' });
    warmer = { child, done: new Promise((resolve) => { child.once('error', resolve); child.once('close', resolve); }) };
    warmer.done.then((code) => {
      warmer = null;
      // Le processus en attente a lu les caches AVANT leur préparation : on le
      // remplace (relancé au tick suivant) pour qu'il les ait en mémoire.
      if (code === 0) stopStandby();
    });
  } catch {
    warmer = null;
  }
}
async function haltCacheWarm() {
  const w = warmer;
  if (!w) return;
  try { w.child.kill('SIGKILL'); } catch {}
  await w.done;
}

// Pré-chauffage du pool (voir src/lib/pool_prewarm.js) : un seul par run,
// interrompu dès qu'un scrape démarre.
let prewarm = null;
function beginPrewarm(start = startPrewarm) {
  if (prewarm || process.env.SCRAPE_WATCH_PREWARM === '0') return prewarm;
  const t = Date.now();
  prewarm = start({ assetsDir: ASSETS_DIR, manifestFile: CHUNK_MANIFEST });
  prewarm.done.then((r) => {
    console.log('[watch] prewarm', r && r.error ? 'error ' + r.error : JSON.stringify(r), `(${Date.now() - t}ms)`);
    // Runner neuf seulement : ensuite, chaque scrape tient ses caches à jour.
    if (start === startPrewarm && r && !r.error && !r.aborted && r.downloaded > 0) startCacheWarm();
  });
  return prewarm;
}
async function haltPrewarm() {
  if (!prewarm) return null;
  const stats = await prewarm.stop();
  await haltCacheWarm();
  return stats;
}

let commitChain = Promise.resolve();
let commitFailureCode = 0; // échec NON réseau (conflit, kill…) : arrêt du runner
let commitPending = false; // push en attente (GitHub injoignable), état commité localement
let commitInFlight = 0;
let commitRetryAt = 0;
let commitRetryBaseMs = COMMIT_RETRY_MS;
let commitRetryDelay = COMMIT_RETRY_MS;
let remoteProbe = null;

function defaultCommitRunner({ budgetS, pushOnly }) {
  const env = { COMMIT_NETWORK_BUDGET_S: String(budgetS) };
  if (pushOnly) env.COMMIT_STATE_PUSH_ONLY = '1';
  // Le délai du kill laisse commit-state.sh finir seul (budget + rebase/push) :
  // il n'est plus qu'un filet de sécurité.
  return runChild('bash', ['scripts/commit-state.sh', 'scrape: state', 'data/'], (budgetS + 90) * 1000, env, {
    killGroup: true,
  });
}
let commitRunner = null; // injection (tests) ; null → commit-state.sh

/** Sonde légère de GitHub (lecture seule, ne touche ni index ni working tree). */
function defaultProbeRemote() {
  return runChild('git', ['ls-remote', '--exit-code', '-q', 'origin', 'refs/heads/main'], 10000, null, {
    killGroup: true,
    quiet: true,
  }).then((c) => c === 0);
}
let remoteProber = defaultProbeRemote;

function resetCommitState({ commit = null, probeRemote = null, retryMs = COMMIT_RETRY_MS } = {}) {
  commitFailureCode = 0;
  commitPending = false;
  commitInFlight = 0;
  commitRetryAt = 0;
  commitRetryBaseMs = retryMs;
  commitRetryDelay = retryMs;
  remoteProbe = null;
  commitRunner = commit;
  remoteProber = probeRemote || defaultProbeRemote;
}

function noteCommitResult(code) {
  if (code === 0) {
    if (commitPending) console.log('[watch] commit-state: état en attente poussé');
    commitPending = false;
    commitRetryDelay = commitRetryBaseMs;
    return code;
  }
  if (code === COMMIT_RETRYABLE_CODE) {
    commitPending = true;
    commitRetryAt = Date.now() + commitRetryDelay;
    console.warn(
      `[watch] commit-state: GitHub injoignable — état gardé localement, nouvel essai dans ${Math.round(commitRetryDelay / 1000)}s`,
    );
    commitRetryDelay = Math.min(commitRetryDelay * 2, COMMIT_RETRY_MAX_MS);
    return code;
  }
  commitFailureCode = code;
  console.warn('[watch] commit-state code', code, '(arrêt du runner : état à reprendre via le patch)');
  return code;
}

function commitState({ budgetS = COMMIT_LOOP_BUDGET_S, pushOnly = false } = {}) {
  if (!commitRunner && process.env.SCRAPE_WATCH_COMMIT === '0') return commitChain;
  const runner = commitRunner || defaultCommitRunner;
  commitInFlight++;
  commitChain = commitChain
    .then(() => runner({ budgetS, pushOnly }))
    .catch(() => 1)
    .then((c) => {
      commitInFlight--;
      return noteCommitResult(typeof c === 'number' ? c : 1);
    });
  return commitChain;
}

/**
 * Push en attente : sonde GitHub HORS de la chaîne de commit (un scrape n'attend
 * jamais un essai voué à l'échec), puis relance commit-state si GitHub répond.
 */
function maybeRetryCommit() {
  if (!commitPending || commitFailureCode || commitInFlight || remoteProbe) return null;
  if (Date.now() < commitRetryAt) return null;
  remoteProbe = Promise.resolve()
    .then(() => remoteProber())
    .catch(() => false)
    .then((ok) => {
      remoteProbe = null;
      if (ok && commitPending && !commitInFlight) return commitState();
      if (!ok) {
        commitRetryAt = Date.now() + commitRetryDelay;
        commitRetryDelay = Math.min(commitRetryDelay * 2, COMMIT_RETRY_MAX_MS);
      }
      return null;
    });
  return remoteProbe;
}

/** Fin de fenêtre ou arrêt : dernier essai, avec un budget réseau plus long. */
async function flushPendingCommit({ pushOnly = false } = {}) {
  if (remoteProbe) await remoteProbe;
  await commitChain;
  if (!commitPending || commitFailureCode) return;
  console.log(`[watch] push final de l'état en attente (budget ${COMMIT_FINAL_BUDGET_S}s${pushOnly ? ', commits existants seulement' : ''})`);
  await commitState({ budgetS: COMMIT_FINAL_BUDGET_S, pushOnly });
}

/** Processus prêt d'avance s'il existe, sinon démarrage classique. */
async function runScrapeProcess(expectedHash) {
  const code = await runInStandby({ expectedHash });
  if (code !== null) return code;
  return runChild(
    process.execPath,
    [path.join(__dirname, 'index.js')],
    SCRAPE_TIMEOUT_MS,
    expectedHash ? { EXPECTED_VERSION_HASH: expectedHash } : null,
  );
}

/**
 * @param {string} reason
 * @param {object} [deps] injections (tests)
 * @param {{expectedHash?:string}} [hint] hash annoncé par version.canary.json :
 *   index.js attend en place que /app le serve au lieu d'un FAST SKIP.
 */
async function scrapeOnce(reason, deps = {}, hint = {}) {
  const t = Date.now();
  // Le pré-chauffage ne doit jamais concurrencer le scrape (bande passante).
  await haltPrewarm();
  // jamais de scrape pendant un commit (rebase --autostash sur data/)
  await (deps.waitForCommit ? deps.waitForCommit() : commitChain);
  if (commitFailureCode !== 0) return commitFailureCode;
  console.log(`[watch] SCRAPE (${reason}) @ ${new Date().toISOString()}`);
  const expectedHash = hint && typeof hint.expectedHash === 'string' ? hint.expectedHash : '';
  const code = deps.runScrape
    ? await deps.runScrape(reason, { expectedHash })
    : await runScrapeProcess(expectedHash);
  console.log(`[watch] scrape exit=${code} en ${Date.now() - t}ms`);
  if (code === 0) {
    // commit en arrière-plan : la sonde reprend tout de suite
    (deps.commitState || commitState)();
  } else {
    // La publication peut avoir échoué en milieu de promotion; ne pas réutiliser
    // cet état local. Le prochain job repartira d'un checkout propre.
    console.warn('[watch] scrape failed; skip state commit and stop this runner');
  }
  return code;
}

async function main(opts = {}) {
  try {
    return await watch(opts);
  } finally {
    stopStandby(); // jamais de processus orphelin en fin de fenêtre
    await haltCacheWarm();
  }
}

async function watch({
  fetchImpl = fetch,
  scrape = scrapeOnce,
  watchMs = WATCH_MS,
  tickMs = TICK_MS,
  prewarm: prewarmStart = null,
  commit = null,
  probeRemote = null,
  commitRetryMs = COMMIT_RETRY_MS,
  standby: useStandby = false,
  hedgeMs = fetchImpl === fetch ? HEDGE_MS : 0,
} = {}) {
  const t0 = Date.now();
  resetCommitState({ commit, probeRemote, retryMs: commitRetryMs });
  console.log(`[watch] start tick=${tickMs}ms html/${HTML_EVERY} ticks watch=${Math.round(watchMs / 1000)}s`);
  // passe initiale : couvre le trou entre deux jobs (FAST SKIP si rien de neuf)
  const startupCode = await scrape('startup');
  if (startupCode !== 0 && !isRetryableScrapeCode(startupCode)) {
    await flushPendingCommit({ pushOnly: true });
    return { ok: false, reason: 'startup-scrape-failed', code: startupCode };
  }
  if (startupCode !== 0) {
    console.warn('[watch] startup notification failed; keeping the build pending for retry');
  }
  if (prewarmStart) beginPrewarm(prewarmStart === true ? startPrewarm : prewarmStart);
  let tick = 0;
  let local = null;
  let confirmed = null;
  let retiredHash = null;
  let refreshAt = 0;
  let lastAttemptKey = null;
  let lastAttemptAt = 0;
  let htmlProbe = null; // sonde /app en cours : { promise, done, value }
  while (Date.now() - t0 < watchMs) {
    const started = Date.now();
    tick++;
    maybeRetryCommit();
    // Relancé une fois le commit terminé : il lit alors l'état définitif.
    if (useStandby && !standby && !commitInFlight) startStandby();
    // La page /app (67 Ko) ne retarde jamais la sonde légère : si elle tarde,
    // son résultat est pris en compte au tick suivant.
    if (tick % HTML_EVERY === 0 && !htmlProbe) {
      const probe = { done: false, value: null };
      probe.promise = probeHtml(fetchImpl).then((v) => { probe.value = v; probe.done = true; });
      htmlProbe = probe;
    }
    const hash = await hedged(() => probeVersionHash(fetchImpl), hedgeMs);
    if (htmlProbe) await within(htmlProbe.promise, hedgeMs ? 1 : 0);
    let html = null;
    if (htmlProbe && htmlProbe.done) {
      html = htmlProbe.value;
      htmlProbe = null;
    }
    const remote = html || (hash ? { versionHash: hash, buildNumber: null } : null);
    if (remote && hash && !remote.versionHash) remote.versionHash = hash;
    if (remote && (!local || Date.now() >= refreshAt)) {
      await commitChain; // le rebase du commit peut modifier le snapshot local
      if (commitFailureCode) {
        await haltPrewarm();
        return { ok: false, reason: 'commit-failed', code: commitFailureCode };
      }
      local = await readLocal();
      if (local.versionHash && local.buildNumber) {
        if (confirmed && Number(local.buildNumber) > Number(confirmed.buildNumber) && local.versionHash !== confirmed.versionHash) {
          retiredHash = confirmed.versionHash;
        }
        confirmed = local;
      }
      refreshAt = Date.now() + 5000;
    }
    // Un edge peut resservir le hash précédent. Le HTML numéroté reste prioritaire.
    const staleHashOnly = remote && !remote.buildNumber && remote.versionHash === retiredHash;
    if (!staleHashOnly && shouldScrape(local, remote)) {
      const key = (remote.versionHash || '') + ':' + (remote.buildNumber || '');
      // Si le hash a changé mais que /app sert encore l'ancien build, index.js
      // fait un FAST SKIP : on réessaie, mais pas plus d'une fois toutes les 4 s.
      if (key !== lastAttemptKey || Date.now() - lastAttemptAt > Math.max(4000, tickMs)) {
        lastAttemptKey = key;
        lastAttemptAt = Date.now();
        const code = await scrape(
          `remote ${remote.buildNumber || '?'} ${String(remote.versionHash || '').slice(0, 8)} vs local ${local.buildNumber} ${String(local.versionHash || '').slice(0, 8)}`,
          undefined,
          { expectedHash: remote.versionHash || '' },
        );
        local = null; // relire après chaque scrape, même si le hash est identique
        htmlProbe = null; // une page demandée AVANT ce scrape ne vaut plus rien
        if (code !== 0) {
          if (!isRetryableScrapeCode(code)) {
            await haltPrewarm();
            // Les builds DÉJÀ notifiés (commits locaux en attente) partent quand
            // même ; l'état à moitié promu de ce scrape, lui, n'est jamais commité.
            await flushPendingCommit({ pushOnly: true });
            return { ok: false, reason: 'remote-scrape-failed', code };
          }
          // Pas de `continue` : la pause du tick s'applique aussi après un
          // échec (sinon une sonde repartait immédiatement, sans délai).
          console.warn('[watch] notification failed; keeping the build pending for retry');
        }

      }
    }
    const wait = tickMs - (Date.now() - started);
    if (wait > 0) await sleep(wait);
  }
  await haltPrewarm();
  await flushPendingCommit();
  console.log('[watch] fin du budget temps');
  if (commitFailureCode !== 0) {
    return { ok: false, reason: 'state-commit-failed', code: commitFailureCode };
  }
  if (commitPending) {
    // Job en échec → l'étape « Preserve unpushed state » uploade le patch.
    return { ok: false, reason: 'state-push-pending', code: COMMIT_RETRYABLE_CODE };
  }
  return { ok: true };
}

if (require.main === module) {
  main({ prewarm: true, standby: true })
    .then((result) => {
      if (result && result.ok === false) process.exitCode = 1;
    })
    .catch((e) => {
      console.error(e);
      process.exitCode = 1;
    });
}

module.exports = {
  main,
  scrapeOnce,
  commitState,
  beginPrewarm,
  haltPrewarm,
  shouldScrape,
  isRetryableScrapeCode,
  probeVersionHash,
  probeHtml,
  hedged,
  within,
  startStandby,
  stopStandby,
  runInStandby,
  VERSION_URL,
  COMMIT_RETRYABLE_CODE,
};
