'use strict';

/**
 * Outil d'aperçu du design (scripts/preview_webhooks.js) et journal de
 * capture optionnel de src/lib/webhook.js (WEBHOOK_CAPTURE_FILE).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { render, inline, markdown, readJsonl, safeHref } = require('../scripts/preview_webhooks');
const { sendWebhook } = require('../src/lib/webhook');

const ctx = { now: Date.parse('2026-12-19T12:00:00Z') };

test('aperçu : carte V2 rendue (accent, titre, sous-texte, galerie, bouton)', () => {
  const html = render([
    { section: 'Statut' },
    {
      body: {
        username: 'Datamining · Statut Discord',
        components: [
          { type: 17, accent_color: 0xf59e0b, components: [
            { type: 10, content: '-# STATUT DISCORD · ALERTE\n## Discord : perturbation majeure' },
            { type: 14, divider: true, spacing: 1 },
            { type: 12, items: [{ media: { url: 'https://cdn.example/i.png' } }] },
          ] },
          { type: 1, components: [{ type: 2, style: 5, label: 'Ouvrir', url: 'https://discordstatus.com' }] },
        ],
      },
    },
  ], ctx);
  assert.match(html, /<h1 class="page">Statut<\/h1>/);
  assert.match(html, /border-left-color:#f59e0b/);
  assert.match(html, /<div class="sub">STATUT DISCORD · ALERTE<\/div>/);
  assert.match(html, /<div class="h2">Discord : perturbation majeure<\/div>/);
  assert.match(html, /class="gallery n1"/);
  assert.match(html, /<a class="btn link" href="https:\/\/discordstatus\.com">Ouvrir/);
  assert.match(html, /Datamining · Statut Discord/);
});

test('aperçu : le contenu capturé est échappé, jamais exécuté', () => {
  const html = render([{ body: { username: '<img onerror=x>', components: [
    { type: 10, content: '<script>alert(1)</script>' },
    { type: 1, components: [{ type: 2, style: 5, label: 'x', url: 'javascript:alert(1)' }] },
  ] } }], ctx);
  assert.doesNotMatch(html, /<script>alert/);
  assert.doesNotMatch(html, /<img onerror/);
  assert.doesNotMatch(html, /href="javascript:/);
  assert.equal(safeHref('javascript:alert(1)'), '#');
  assert.equal(safeHref('https://a.b/?x=1&y=2'), 'https://a.b/?x=1&amp;y=2');
});

test('aperçu : un « _ » ou un « * » dans une URL ne devient pas de l’italique', () => {
  const out = inline('[Lien](https://x.example/_a_/b*c*) et _vrai italique_', ctx);
  assert.match(out, /<a href="https:\/\/x\.example\/_a_\/b\*c\*">Lien<\/a>/);
  assert.match(out, /<i>vrai italique<\/i>/);
  assert.match(inline('voir https://discordstatus.com', ctx), /<a href="https:\/\/discordstatus\.com">/);
});

test('aperçu : horodatages Discord en français, mentions, code', () => {
  const t = Math.floor(ctx.now / 1000) - 120;
  const out = inline(`<t:${t}:R> · <@&123> · \`code_avec_tirets\``, ctx);
  assert.match(out, /il y a 2 minutes/);
  assert.match(out, /@rôle/);
  assert.match(out, /<code>code_avec_tirets<\/code>/);
});

test('aperçu : bloc diff coloré ligne par ligne', () => {
  const html = markdown('```diff\n+ ajout\n- retrait\n  contexte\n```', ctx);
  assert.match(html, /<span class="add">\+ ajout<\/span>/);
  assert.match(html, /<span class="del">- retrait<\/span>/);
});

test('aperçu : ligne JSONL tronquée ignorée sans perdre les autres', (t) => {
  t.mock.method(console, 'warn', () => {});
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'preview-')), 'cap.jsonl');
  fs.writeFileSync(file, '{"label":"a","body":{}}\n{"label":"b","bo\n{"label":"c","body":{}}\n');
  assert.deepEqual(readJsonl(file).map((e) => e.label), ['a', 'c']);
});

test('capture : WEBHOOK_CAPTURE_FILE journalise le payload final, URL masquée', async (t) => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'capture-')), 'cap.jsonl');
  const previous = process.env.WEBHOOK_CAPTURE_FILE;
  process.env.WEBHOOK_CAPTURE_FILE = file;
  t.after(() => {
    if (previous === undefined) delete process.env.WEBHOOK_CAPTURE_FILE;
    else process.env.WEBHOOK_CAPTURE_FILE = previous;
  });
  const url = 'https://discord.com/api/webhooks/123456/SECRET_TOKEN_abcdefghijklmnopqrstuvwxyz';
  const res = await sendWebhook(url, { content: 'Salut 🎉 tout le monde' }, {
    label: 'test capture',
    fetchImpl: async () => ({ ok: true, status: 204, headers: { get: () => null }, text: async () => '' }),
  });
  assert.equal(res.ok, true);
  const [entry] = readJsonl(file);
  assert.equal(entry.label, 'test capture');
  assert.doesNotMatch(JSON.stringify(entry), /SECRET_TOKEN/);
  assert.match(entry.url, /webhooks\/123456\/\*\*\*/);
  assert.equal(entry.body.content.includes('🎉'), false, 'capturé après le retrait des emojis');
  assert.deepEqual(entry.body.allowed_mentions, { parse: [] });
});

test('capture : désactivée par défaut, aucune écriture disque', async (t) => {
  assert.equal(process.env.WEBHOOK_CAPTURE_FILE, undefined);
  const append = t.mock.method(fs, 'appendFileSync', () => {});
  await sendWebhook('https://discord.com/api/webhooks/1/abc', { content: 'x' }, {
    fetchImpl: async () => ({ ok: true, status: 204, headers: { get: () => null }, text: async () => '' }),
  });
  assert.equal(append.mock.callCount(), 0);
});
