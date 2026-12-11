'use strict';
// Envoi webhook : limites Discord, masquage des secrets, 429 et découpage.
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const wh = require('../src/lib/webhook');

const URL_OK = 'https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz';
const fast = { baseDelayMs: 1, maxDelayMs: 1, max429WaitMs: 50, timeoutMs: 1000 };

function res(status, body = '', headers = {}) {
  const low = {};
  for (const [k, v] of Object.entries(headers)) low[k.toLowerCase()] = String(v);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => (low[String(name).toLowerCase()] ?? null) },
    text: async () => body,
  };
}

beforeEach(() => {
  wh._resetBucket();
});

afterEach(() => {
  delete process.env.WEBHOOK_KEEP_EMOJI;
});

test('sendWebhook: URL absente → échec explicite', async () => {
  const r = await wh.sendWebhook('', { content: 'x' });
  assert.equal(r.ok, false);
  assert.equal(r.status, 0);
  assert.equal(r.text, 'no webhook url');
});

test('sendWebhook: succès 204', async () => {
  let calls = 0;
  const r = await wh.sendWebhook(URL_OK, { content: 'x' }, {
    ...fast,
    fetchImpl: async () => { calls++; return res(204); },
  });
  assert.equal(r.ok, true);
  assert.equal(r.status, 204);
  assert.equal(r.attempts, 1);
  assert.equal(calls, 1);
});

test('sendWebhook: ajoute allowed_mentions vide par défaut', async () => {
  let body;
  await wh.sendWebhook(URL_OK, { content: 'hi' }, {
    ...fast,
    fetchImpl: async (_u, init) => { body = JSON.parse(init.body); return res(204); },
  });
  assert.deepEqual(body.allowed_mentions, { parse: [] });
});

test('sendWebhook: n’écrase pas allowed_mentions fourni', async () => {
  let body;
  await wh.sendWebhook(URL_OK, { content: 'hi', allowed_mentions: { parse: [], roles: ['1'] } }, {
    ...fast,
    fetchImpl: async (_u, init) => { body = JSON.parse(init.body); return res(204); },
  });
  assert.deepEqual(body.allowed_mentions.roles, ['1']);
});

test('sendWebhook: retire les emojis du contenu', async () => {
  let body;
  await wh.sendWebhook(URL_OK, { content: 'salut 😀 le monde' }, {
    ...fast,
    fetchImpl: async (_u, init) => { body = JSON.parse(init.body); return res(204); },
  });
  assert.equal(body.content.includes('😀'), false);
  assert.match(body.content, /salut/);
});

test('sendWebhook: conserve les emojis si WEBHOOK_KEEP_EMOJI=1', async () => {
  process.env.WEBHOOK_KEEP_EMOJI = '1';
  let body;
  await wh.sendWebhook(URL_OK, { content: 'salut 😀' }, {
    ...fast,
    fetchImpl: async (_u, init) => { body = JSON.parse(init.body); return res(204); },
  });
  assert.ok(body.content.includes('😀'));
});

test('sendWebhook: username et avatar préservés après nettoyage', async () => {
  let body;
  await wh.sendWebhook(URL_OK, { content: 'x', username: 'Bot 😀', avatar_url: 'https://a/b.png' }, {
    ...fast,
    fetchImpl: async (_u, init) => { body = JSON.parse(init.body); return res(204); },
  });
  assert.equal(body.username, 'Bot 😀');
  assert.equal(body.avatar_url, 'https://a/b.png');
});

test('sendWebhook: 400 échoue sans nouvelle tentative', async () => {
  let calls = 0;
  const r = await wh.sendWebhook(URL_OK, { content: 'x' }, {
    ...fast,
    fetchImpl: async () => { calls++; return res(400, 'bad payload'); },
  });
  assert.equal(r.ok, false);
  assert.equal(r.status, 400);
  assert.equal(calls, 1);
});

test('sendWebhook: 500 puis succès', async () => {
  let calls = 0;
  const r = await wh.sendWebhook(URL_OK, { content: 'x' }, {
    ...fast,
    maxAttempts: 3,
    fetchImpl: async () => { calls++; return calls === 1 ? res(500) : res(204); },
  });
  assert.equal(r.ok, true);
  assert.equal(calls, 2);
});

test('sendWebhook: erreur réseau puis succès', async () => {
  let calls = 0;
  const r = await wh.sendWebhook(URL_OK, { content: 'x' }, {
    ...fast,
    maxAttempts: 3,
    fetchImpl: async () => {
      calls++;
      if (calls === 1) throw new Error('ECONNRESET');
      return res(204);
    },
  });
  assert.equal(r.ok, true);
  assert.equal(calls, 2);
});

test('sendWebhook: erreurs répétées → échec après maxAttempts', async () => {
  let calls = 0;
  const r = await wh.sendWebhook(URL_OK, { content: 'x' }, {
    ...fast,
    maxAttempts: 2,
    fetchImpl: async () => { calls++; throw new Error('down'); },
  });
  assert.equal(r.ok, false);
  assert.equal(r.attempts, 2);
  assert.equal(calls, 2);
});

test('sendWebhook: 429 respecte retry_after puis réussit', async () => {
  let calls = 0;
  const r = await wh.sendWebhook(URL_OK, { content: 'x' }, {
    ...fast,
    maxAttempts: 3,
    fetchImpl: async () => {
      calls++;
      return calls === 1 ? res(429, '{"retry_after":0.001}') : res(204);
    },
  });
  assert.equal(r.ok, true);
  assert.equal(calls, 2);
});

test('le budget 429 par défaut couvre la fenêtre de rate-limit Discord (~120 s)', () => {
  // Un plafond à 120 s faisait échouer tout le lot sur un retry_after de
  // 120,09 s : la valeur par défaut doit garder de la marge.
  assert.ok(wh.DEFAULTS.max429WaitMs >= 300000, 'budget 429 par défaut trop bas');
});

test('sendWebhook: 429 au-delà du budget abandonne immédiatement', async () => {
  let calls = 0;
  const r = await wh.sendWebhook(URL_OK, { content: 'x' }, {
    ...fast,
    max429WaitMs: 10,
    fetchImpl: async () => { calls++; return res(429, '{"retry_after":60}'); },
  });
  assert.equal(r.ok, false);
  assert.equal(r.status, 429);
  assert.equal(calls, 1);
});

test('sendWebhook: texte de réponse tronqué à 500 caractères', async () => {
  const r = await wh.sendWebhook(URL_OK, { content: 'x' }, {
    ...fast,
    fetchImpl: async () => res(400, 'e'.repeat(2000)),
  });
  assert.equal(r.text.length, 500);
});

test('sendWebhook: réponse non JSON ne jette pas', async () => {
  const r = await wh.sendWebhook(URL_OK, { content: 'x' }, {
    ...fast,
    fetchImpl: async () => res(204, 'not json'),
  });
  assert.equal(r.ok, true);
  assert.equal(r.json, null);
});

test('sendWebhook: identité ajoute le nom du bot', async () => {
  let body;
  await wh.sendWebhook(URL_OK, { content: 'x' }, {
    ...fast,
    identity: 'quests',
    fetchImpl: async (_u, init) => { body = JSON.parse(init.body); return res(204); },
  });
  assert.ok(body.username);
});

test('withComponentsUrl: ajoute with_components', () => {
  assert.match(wh.withComponentsUrl(URL_OK), /with_components=true/);
});

test('withComponentsUrl: conserve les paramètres existants', () => {
  const out = wh.withComponentsUrl(URL_OK + '?a=1');
  assert.match(out, /a=1/);
  assert.match(out, /with_components=true/);
});

test('withComponentsUrl: URL invalide complétée à la main', () => {
  assert.equal(wh.withComponentsUrl('nope'), 'nope?with_components=true');
});

test('isWebhookUrl: URL Discord valide', () => {
  assert.equal(wh.isWebhookUrl(URL_OK), true);
});

test('isWebhookUrl: variantes canary/ptb', () => {
  assert.equal(wh.isWebhookUrl('https://canary.discord.com/api/webhooks/1/x'), true);
  assert.equal(wh.isWebhookUrl('https://ptb.discordapp.com/api/v9/webhooks/1/x'), true);
});

test('isWebhookUrl: domaine étranger refusé', () => {
  assert.equal(wh.isWebhookUrl('https://evil.com/api/webhooks/1/x'), false);
  assert.equal(wh.isWebhookUrl('http://discord.com/api/webhooks/1/x'), false);
});

test('isWebhookUrl: entrée vide', () => {
  assert.equal(wh.isWebhookUrl(''), false);
  assert.equal(wh.isWebhookUrl(null), false);
});

test('maskWebhook: masque le jeton', () => {
  assert.equal(
    wh.maskWebhook(URL_OK),
    'https://discord.com/api/webhooks/123456789012345678/***',
  );
});

test('maskWebhook: masque aussi le format v10', () => {
  const masked = wh.maskWebhook('https://discord.com/api/v10/webhooks/1/secret-token');
  assert.equal(masked.includes('secret-token'), false);
});

test('maskWebhook: entrée vide', () => {
  assert.equal(wh.maskWebhook(''), '');
  assert.equal(wh.maskWebhook(null), '');
});

test('sanitizeLogText: tronque à 400 caractères', () => {
  assert.equal(wh.sanitizeLogText('x'.repeat(900)).length, 400);
});

test('sanitizeLogText: masque le jeton de l’URL fournie', () => {
  const token = 'abcdefghijklmnopqrstuvwxyz';
  const out = wh.sanitizeLogText('échec ' + token, URL_OK);
  assert.equal(out.includes(token), false);
});

test('retryAfterMs: header en secondes', () => {
  assert.equal(wh.retryAfterMs(res(429, '', { 'retry-after': '2' }), null), 2000);
});

test('retryAfterMs: corps JSON retry_after', () => {
  assert.equal(wh.retryAfterMs(res(429), { retry_after: 1.5 }), 1500);
});

test('retryAfterMs: x-ratelimit-reset-after', () => {
  assert.equal(wh.retryAfterMs(res(429, '', { 'x-ratelimit-reset-after': '0.5' }), null), 500);
});

test('retryAfterMs: prend le maximum des sources', () => {
  const r = res(429, '', { 'retry-after': '1', 'x-ratelimit-reset-after': '3' });
  assert.equal(wh.retryAfterMs(r, { retry_after: 2 }), 3000);
});

test('retryAfterMs: aucune information → 0', () => {
  assert.equal(wh.retryAfterMs(res(429), null), 0);
  assert.equal(wh.retryAfterMs(null, null), 0);
});

test('retryAfterMs: header date HTTP accepté', () => {
  const future = new Date(Date.now() + 2000).toUTCString();
  const v = wh.retryAfterMs(res(429, '', { 'retry-after': future }), null);
  assert.ok(v > 0 && v <= 3000, `valeur ${v}`);
});

test('embedChars: additionne titre, description, pied et champs', () => {
  assert.equal(
    wh.embedChars({ title: 'ab', description: 'cde', footer: { text: 'fg' }, fields: [{ name: 'h', value: 'ij' }] }),
    10,
  );
});

test('embedChars: entrée invalide → 0', () => {
  assert.equal(wh.embedChars(null), 0);
  assert.equal(wh.embedChars('x'), 0);
});

test('chunkEmbeds: groupe sous la limite de 10', () => {
  const embeds = Array.from({ length: 12 }, () => ({ title: 't' }));
  const groups = wh.chunkEmbeds(embeds);
  assert.deepEqual(groups.map((g) => g.length), [10, 2]);
});

test('chunkEmbeds: groupe sous la limite de caractères', () => {
  const embeds = Array.from({ length: 4 }, () => ({ description: 'x'.repeat(2000) }));
  const groups = wh.chunkEmbeds(embeds, 10, 6000);
  assert.deepEqual(groups.map((g) => g.length), [3, 1]);
});

test('chunkEmbeds: ignore les entrées nulles', () => {
  assert.deepEqual(wh.chunkEmbeds([null, { title: 'a' }, null]), [[{ title: 'a' }]]);
});

test('chunkEmbeds: liste vide', () => {
  assert.deepEqual(wh.chunkEmbeds([]), []);
  assert.deepEqual(wh.chunkEmbeds(null), []);
});

test('plainChunks: texte court en un morceau', () => {
  assert.deepEqual(wh.plainChunks('hello'), ['hello']);
});

test('plainChunks: texte vide → aucun morceau', () => {
  assert.deepEqual(wh.plainChunks(''), []);
});

test('plainChunks: blocs de code équilibrés dans chaque morceau', () => {
  const src = '```js\n' + 'code line\n'.repeat(400) + '```';
  const chunks = wh.plainChunks(src, 500);
  assert.ok(chunks.length > 1);
  for (const c of chunks) {
    assert.equal((c.match(/```/g) || []).length % 2, 0, 'clôture de bloc manquante');
  }
});

test('plainChunks: aucun morceau vide', () => {
  const chunks = wh.plainChunks('a '.repeat(2000), 300);
  assert.ok(chunks.every((c) => c.trim().length > 0));
});

test('stripEmojiText: retire un emoji simple', () => {
  assert.equal(wh.stripEmojiText('a 😀 b'), 'a b');
});

test('stripEmojiText: drapeau converti en code pays', () => {
  assert.equal(wh.stripEmojiText('🇫🇷'), 'FR');
});

test('stripEmojiText: globe remplacé par « Monde »', () => {
  assert.equal(wh.stripEmojiText('🌍'), 'Monde');
});

test('stripEmojiText: panneau interdit remplacé par « sauf »', () => {
  assert.equal(wh.stripEmojiText('🚫 spam'), 'sauf spam');
});

test('stripEmojiText: contenu entre backticks préservé', () => {
  assert.equal(wh.stripEmojiText('`😀`'), '`😀`');
});

test('stripEmojiText: bloc de code préservé', () => {
  assert.equal(wh.stripEmojiText('```\n😀\n```'), '```\n😀\n```');
});

test('stripEmojiText: mention personnalisée préservée', () => {
  assert.equal(wh.stripEmojiText('<:x:123>'), '<:x:123>');
});

test('stripEmojiText: horodatage Discord préservé', () => {
  assert.equal(wh.stripEmojiText('<t:1700000000:R>'), '<t:1700000000:R>');
});

test('stripEmojiText: entrée non chaîne renvoyée telle quelle', () => {
  assert.equal(wh.stripEmojiText(null), null);
  assert.equal(wh.stripEmojiText(42), 42);
});

test('stripEmojiDeep: nettoie les champs texte', () => {
  const out = wh.stripEmojiDeep({ title: 'a 😀', description: 'b 😀' });
  assert.equal(out.title.trim(), 'a');
  assert.equal(out.description.trim(), 'b');
});

test('stripEmojiDeep: ne touche pas les URL', () => {
  const url = 'https://a/b😀.png';
  assert.equal(wh.stripEmojiDeep({ url }).url, url);
});

test('stripEmojiDeep: clé emoji d’un bouton ignorée (jamais envoyée)', () => {
  const out = wh.stripEmojiDeep({ components: [{ type: 2, emoji: { name: '😀' } }] });
  assert.equal('emoji' in out.components[0], false);
  assert.equal(out.components[0].type, 2);
});

test('stripEmojiDeep: descend dans les tableaux', () => {
  const out = wh.stripEmojiDeep({ embeds: [{ fields: [{ name: 'n 😀', value: 'v' }] }] });
  assert.equal(out.embeds[0].fields[0].name, 'n ');
  assert.equal(out.embeds[0].fields[0].value, 'v');
});

test('stripEmojiDeep: entrée primitive inchangée', () => {
  assert.equal(wh.stripEmojiDeep(7), 7);
});

test('limites: constantes Discord', () => {
  assert.equal(wh.MAX_EMBEDS_PER_MESSAGE, 10);
  assert.equal(wh.MAX_EMBED_CHARS_PER_MESSAGE, 6000);
});
