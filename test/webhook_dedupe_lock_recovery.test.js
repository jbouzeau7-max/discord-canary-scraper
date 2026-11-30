'use strict';

/**
 * Récupération du verrou de déduplication laissé par un run mort.
 *
 * Avant : un verrou orphelin (process crashé) n'était repris qu'après
 * 2 × NOTIFY_DEDUPE_LOCK_WAIT_MS (16 s par défaut). Le run en cours épuisait
 * son attente (8 s), rendait TOUTES ses réservations « unavailable » et
 * différait ses notifications.
 * Après : propriétaire mort → verrou repris immédiatement ; propriétaire
 * vivant → verrou intact ; verrou illisible/sans pid → délai conservateur.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs-extra');
const os = require('os');
const path = require('path');
const { spawnSync } = require('node:child_process');

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'dedupe-lock-'));
const DEDUPE = path.join(DATA, 'dedupe.json');
const LOCK = DEDUPE + '.lock';
const LOCK_WAIT_MS = 600;
process.env.NOTIFY_DEDUPE_FILE = DEDUPE;
process.env.NOTIFY_DEDUPE_LOCK_WAIT_MS = String(LOCK_WAIT_MS);

const dedupe = require('../src/lib/webhook_dedupe');

/** PID d'un process réellement terminé : lisible, jamais réutilisé ici. */
function deadPid() {
  const r = spawnSync(process.execPath, ['-e', 'process.exit(0)'], { timeout: 20000 });
  assert.equal(r.status, 0, 'process témoin terminé');
  return r.pid;
}

test.after(() => fs.removeSync(DATA));

test('verrou orphelin (pid mort, récent) : repris immédiatement, clés réservées', async () => {
  fs.removeSync(LOCK);
  fs.writeJsonSync(LOCK, { pid: deadPid(), token: 'dead-token', createdAt: Date.now() });
  const t0 = Date.now();
  const claims = await dedupe.claimMany(['a', 'b']);
  const elapsed = Date.now() - t0;
  assert.equal(claims.get('a'), 'claimed');
  assert.equal(claims.get('b'), 'claimed');
  assert.ok(!fs.existsSync(LOCK), 'le verrou orphelin est supprimé');
  assert.ok(elapsed < LOCK_WAIT_MS, `reprise immédiate attendue, ${elapsed} ms`);
});

test('verrou détenu par un process vivant : jamais cassé, réservation différée', async () => {
  fs.removeSync(LOCK);
  fs.writeJsonSync(LOCK, { pid: process.pid, token: 'live-token', createdAt: Date.now() });
  const claims = await dedupe.claimMany(['c']);
  assert.equal(claims.get('c'), 'unavailable', 'fail-closed : rien n\'est envoyé sans verrou');
  const owner = fs.readJsonSync(LOCK);
  assert.equal(owner.token, 'live-token', 'le verrou du process vivant reste intact');
  fs.removeSync(LOCK);
});

test('verrou illisible et récent : délai conservateur (pas de reprise)', async () => {
  fs.removeSync(LOCK);
  fs.writeFileSync(LOCK, 'tronqué');
  const claims = await dedupe.claimMany(['d']);
  assert.equal(claims.get('d'), 'unavailable');
  assert.ok(fs.existsSync(LOCK), 'un verrou illisible récent n\'est pas supprimé à l\'aveugle');
  fs.removeSync(LOCK);
});

test('verrou illisible mais ancien : repris (récupération historique conservée)', async () => {
  fs.removeSync(LOCK);
  fs.writeFileSync(LOCK, 'tronqué');
  const old = (Date.now() - (LOCK_WAIT_MS * 2 + 5000)) / 1000;
  fs.utimesSync(LOCK, old, old);
  const claims = await dedupe.claimMany(['e']);
  assert.equal(claims.get('e'), 'claimed');
  assert.ok(!fs.existsSync(LOCK));
});

test('deux réservations concurrentes sur un verrou orphelin : aucune erreur, un seul gagnant par clé', async () => {
  fs.removeSync(LOCK);
  fs.writeJsonSync(LOCK, { pid: deadPid(), token: 'dead-2', createdAt: Date.now() });
  const [m1, m2] = await Promise.all([dedupe.claimMany(['f']), dedupe.claimMany(['f'])]);
  const states = [m1.get('f'), m2.get('f')].sort();
  assert.deepEqual(states, ['claimed', 'pending'], 'une réservation, un « en vol »');
  assert.equal(await dedupe.claimState('f'), 'pending');
});
