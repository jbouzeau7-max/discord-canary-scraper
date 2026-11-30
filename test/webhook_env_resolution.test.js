'use strict';

/**
 * Résolution du webhook Discord du run.
 *
 * `DISCORD_WEBHOOK_URL` et `WEBHOOK_URL` sont documentés comme équivalents
 * (README, déclencheurs Python). Le scrape ne lisait que `DISCORD_WEBHOOK_URL` :
 * un déploiement configuré avec le seul `WEBHOOK_URL` ne notifiait rien et
 * bloquait l'avancement d'état à chaque run (NOTIFY_CONFIG_ERROR en boucle).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { spawnSync } = require('node:child_process');

const UTILS = path.join(__dirname, '..', 'src', 'lib', 'utils.js');

function freshModule() {
  delete require.cache[require.resolve(UTILS)];
  return require(UTILS);
}

test('resolveWebhookUrl : DISCORD_WEBHOOK_URL prioritaire', () => {
  const { resolveWebhookUrl } = freshModule();
  assert.equal(
    resolveWebhookUrl({ DISCORD_WEBHOOK_URL: 'https://discord.com/api/webhooks/1/a', WEBHOOK_URL: 'https://discord.com/api/webhooks/2/b' }),
    'https://discord.com/api/webhooks/1/a',
  );
});

test('resolveWebhookUrl : repli sur WEBHOOK_URL, valeurs vides ignorées, espaces retirés', () => {
  const { resolveWebhookUrl } = freshModule();
  assert.equal(resolveWebhookUrl({ WEBHOOK_URL: 'https://discord.com/api/webhooks/3/c' }), 'https://discord.com/api/webhooks/3/c');
  assert.equal(resolveWebhookUrl({ DISCORD_WEBHOOK_URL: '   ', WEBHOOK_URL: 'https://discord.com/api/webhooks/4/d' }), 'https://discord.com/api/webhooks/4/d');
  assert.equal(resolveWebhookUrl({ DISCORD_WEBHOOK_URL: '', WEBHOOK_URL: undefined }), '');
  assert.equal(resolveWebhookUrl({}), '');
  assert.equal(resolveWebhookUrl({ WEBHOOK_URL: '  https://discord.com/api/webhooks/5/e \n' }), 'https://discord.com/api/webhooks/5/e');
});

test('chargement du module : WEBHOOK_URL seul alimente DISCORD_WEBHOOK_URL', () => {
  const script = `
    process.env.WEBHOOK_URL = ' https://discord.com/api/webhooks/9/z ';
    delete process.env.DISCORD_WEBHOOK_URL;
    require(${JSON.stringify(UTILS)});
    console.log(process.env.DISCORD_WEBHOOK_URL);
  `;
  const r = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'https://discord.com/api/webhooks/9/z');
});

test('chargement du module : DISCORD_WEBHOOK_URL déjà défini n\'est jamais écrasé', () => {
  const script = `
    process.env.DISCORD_WEBHOOK_URL = 'https://discord.com/api/webhooks/10/canon';
    process.env.WEBHOOK_URL = 'https://discord.com/api/webhooks/11/legacy';
    require(${JSON.stringify(UTILS)});
    console.log(process.env.DISCORD_WEBHOOK_URL);
  `;
  const r = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'https://discord.com/api/webhooks/10/canon');
});

test('aucun webhook configuré : rien n\'est inventé (l\'erreur de config reste visible)', () => {
  const script = `
    delete process.env.DISCORD_WEBHOOK_URL;
    delete process.env.WEBHOOK_URL;
    require(${JSON.stringify(UTILS)});
    console.log(JSON.stringify(process.env.DISCORD_WEBHOOK_URL || null));
  `;
  const r = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'null');
});
