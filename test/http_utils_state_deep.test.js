'use strict';
// HTTP robuste, utilitaires partagés, écritures atomiques et état.
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs-extra');
const os = require('os');
const path = require('path');
const http = require('../src/lib/http');
const utils = require('../src/lib/utils');
const atomic = require('../src/lib/atomic');
const state = require('../src/lib/state');

const fast = { baseDelayMs: 1, maxDelayMs: 1, maxRetryAfterMs: 5000, timeout: 1000 };

function res(status, body = '', headers = {}) {
  const low = {};
  for (const [k, v] of Object.entries(headers)) low[k.toLowerCase()] = String(v);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (n) => (low[String(n).toLowerCase()] ?? null) },
    text: async () => body,
    json: async () => JSON.parse(body),
  };
}

async function* chunks(list) {
  for (const c of list) yield Buffer.isBuffer(c) ? c : Buffer.from(c);
}

function bodyRes(list, headers = {}) {
  const low = {};
  for (const [k, v] of Object.entries(headers)) low[k.toLowerCase()] = String(v);
  return { headers: { get: (n) => (low[String(n).toLowerCase()] ?? null) }, body: chunks(list) };
}

// ── readResponseBody ───────────────────────────────────────────────────────

test('readResponseBody: concatène le flux en UTF-8', async () => {
  assert.equal(await http.readResponseBody(bodyRes(['héllo ', 'monde'])), 'héllo monde');
});

test('readResponseBody: refuse un corps trop volumineux', async () => {
  await assert.rejects(
    () => http.readResponseBody(bodyRes(['x'.repeat(50)]), { maxBytes: 10 }),
    /exceeds 10 byte limit/,
  );
});

test('readResponseBody: content-length trop grand rejeté avant lecture', async () => {
  await assert.rejects(
    () => http.readResponseBody(bodyRes(['x'], { 'content-length': '9999' }), { maxBytes: 10 }),
    /exceeds 10 byte limit/,
  );
});

test('readResponseBody: repli sur res.text()', async () => {
  assert.equal(await http.readResponseBody({ text: async () => 'abc' }), 'abc');
});

test('readResponseBody: repli texte trop long rejeté', async () => {
  await assert.rejects(
    () => http.readResponseBody({ text: async () => 'x'.repeat(20) }, { maxBytes: 5 }),
    /exceeds 5 byte limit/,
  );
});

test('readResponseBody: repli sur res.json()', async () => {
  const r = { json: async () => ({ a: 1 }) };
  assert.equal(await http.readResponseBody(r), '{"a":1}');
});

test('readResponseBody: réponse sans corps → chaîne vide', async () => {
  assert.equal(await http.readResponseBody({}), '');
});

test('readResponseBody: BOM conservé (retiré par stripBom)', async () => {
  assert.equal(http.stripBom(await http.readResponseBody(bodyRes(['\uFEFF{}']))), '{}');
});

// ── divers helpers ─────────────────────────────────────────────────────────

test('stripBom: retire le BOM de tête', () => {
  assert.equal(http.stripBom('\uFEFFabc'), 'abc');
});

test('stripBom: entrée nulle', () => {
  assert.equal(http.stripBom(null), '');
});

test('isRetryableStatus: statuts transitoires', () => {
  for (const s of [408, 425, 429, 500, 502, 503, 504, 599]) {
    assert.equal(http.isRetryableStatus(s), true, String(s));
  }
});

test('isRetryableStatus: statuts permanents', () => {
  for (const s of [200, 301, 400, 401, 404, 418]) {
    assert.equal(http.isRetryableStatus(s), false, String(s));
  }
});

test('backoffMs: reste sous le plafond', () => {
  const opts = { baseDelayMs: 100, maxDelayMs: 1000 };
  for (let a = 0; a < 8; a++) {
    const d = http.backoffMs(a, opts);
    assert.ok(d <= 1000, `tentative ${a}: ${d}`);
  }
});

test('backoffMs: au moins la moitié de la valeur exponentielle', () => {
  const opts = { baseDelayMs: 100, maxDelayMs: 10000 };
  assert.ok(http.backoffMs(1, opts) >= 100);
});

test('extractRetryAfterMs: header en secondes', () => {
  assert.equal(http.extractRetryAfterMs(res(429, '', { 'retry-after': '2' })), 2000);
});

test('extractRetryAfterMs: corps JSON prioritaire si plus grand', () => {
  assert.equal(http.extractRetryAfterMs(res(429, '', { 'retry-after': '1' }), { retry_after: 3 }), 3000);
});

test('extractRetryAfterMs: x-ratelimit-reset-after', () => {
  assert.equal(http.extractRetryAfterMs(res(429, '', { 'x-ratelimit-reset-after': '0.25' })), 250);
});

test('extractRetryAfterMs: date HTTP', () => {
  const v = http.extractRetryAfterMs(res(429, '', { 'retry-after': new Date(Date.now() + 2000).toUTCString() }));
  assert.ok(v > 0 && v <= 3000, `valeur ${v}`);
});

test('extractRetryAfterMs: valeurs absentes ou négatives ignorées', () => {
  assert.equal(http.extractRetryAfterMs(res(429), null), 0);
  assert.equal(http.extractRetryAfterMs(res(429, '', { 'retry-after': '-5' })), 0);
});

// ── fetchWithRetry ─────────────────────────────────────────────────────────

test('fetchWithRetry: succès direct', async () => {
  let calls = 0;
  const r = await http.fetchWithRetry('https://x/1', {
    ...fast, fetch: async () => { calls++; return res(200, 'ok'); },
  });
  assert.equal(r.status, 200);
  assert.equal(calls, 1);
});

test('fetchWithRetry: 404 renvoyé sans nouvelle tentative', async () => {
  let calls = 0;
  const r = await http.fetchWithRetry('https://x/1', {
    ...fast, maxAttempts: 3, fetch: async () => { calls++; return res(404); },
  });
  assert.equal(r.status, 404);
  assert.equal(calls, 1);
});

test('fetchWithRetry: 503 puis succès', async () => {
  let calls = 0;
  const r = await http.fetchWithRetry('https://x/1', {
    ...fast,
    maxAttempts: 3,
    fetch: async () => { calls++; return calls === 1 ? res(503) : res(200, 'ok'); },
  });
  assert.equal(r.status, 200);
  assert.equal(calls, 2);
});

test('fetchWithRetry: POST 500 non rejoué par défaut', async () => {
  let calls = 0;
  const r = await http.fetchWithRetry('https://x/1', {
    ...fast, maxAttempts: 3, method: 'POST', fetch: async () => { calls++; return res(500); },
  });
  assert.equal(r.status, 500);
  assert.equal(calls, 1);
});

test('fetchWithRetry: POST rejoué avec clé d’idempotence', async () => {
  let calls = 0;
  const r = await http.fetchWithRetry('https://x/1', {
    ...fast,
    maxAttempts: 3,
    method: 'POST',
    headers: { 'Idempotency-Key': 'abc' },
    fetch: async () => { calls++; return calls === 1 ? res(500) : res(201); },
  });
  assert.equal(r.status, 201);
  assert.equal(calls, 2);
});

test('fetchWithRetry: POST rejoué avec retryUnsafeMethods', async () => {
  let calls = 0;
  const r = await http.fetchWithRetry('https://x/1', {
    ...fast,
    maxAttempts: 2,
    method: 'PATCH',
    retryUnsafeMethods: true,
    fetch: async () => { calls++; return calls === 1 ? res(502) : res(200); },
  });
  assert.equal(r.status, 200);
  assert.equal(calls, 2);
});

test('fetchWithRetry: erreur réseau puis succès', async () => {
  let calls = 0;
  const r = await http.fetchWithRetry('https://x/1', {
    ...fast,
    maxAttempts: 3,
    fetch: async () => {
      calls++;
      if (calls === 1) throw new Error('ECONNRESET');
      return res(200, 'ok');
    },
  });
  assert.equal(r.status, 200);
  assert.equal(calls, 2);
});

test('fetchWithRetry: AbortError propagée immédiatement', async () => {
  let calls = 0;
  const abort = new Error('aborted');
  abort.name = 'AbortError';
  await assert.rejects(
    () => http.fetchWithRetry('https://x/1', {
      ...fast, maxAttempts: 3, fetch: async () => { calls++; throw abort; },
    }),
    /aborted/,
  );
  assert.equal(calls, 1);
});

test('fetchWithRetry: Retry-After hors budget échoue tout de suite', async () => {
  let calls = 0;
  await assert.rejects(
    () => http.fetchWithRetry('https://x/1', {
      ...fast,
      maxAttempts: 3,
      maxRetryAfterMs: 100,
      fetch: async () => { calls++; return res(429, '', { 'retry-after': '60' }); },
    }),
    /Retry-After/,
  );
  assert.equal(calls, 1);
});

test('fetchWithRetry: épuisement des tentatives → erreur explicite', async () => {
  let calls = 0;
  await assert.rejects(
    () => http.fetchWithRetry('https://x/1', {
      ...fast, maxAttempts: 2, label: 'API', fetch: async () => { calls++; return res(500); },
    }),
    /\[API\] échec après 2 tentatives/,
  );
  assert.equal(calls, 2);
});

test('fetchWithRetry: maxAttempts invalide ramené à 1', async () => {
  let calls = 0;
  await assert.rejects(() => http.fetchWithRetry('https://x/1', {
    ...fast, maxAttempts: 0, fetch: async () => { calls++; return res(500); },
  }), /échec après 1 tentative/);
  assert.equal(calls, 1);
});

test('fetchWithRetry: options de retry retirées de l’init fetch', async () => {
  let init;
  await http.fetchWithRetry('https://x/1', {
    ...fast,
    maxAttempts: 2,
    maxBodyBytes: 10,
    retryUnsafeMethods: true,
    fetch: async (_u, o) => { init = o; return res(200); },
  });
  assert.equal('maxAttempts' in init, false);
  assert.equal('retryUnsafeMethods' in init, false);
  assert.equal('maxBodyBytes' in init, false);
});

test('fetchJsonWithRetry: JSON valide', async () => {
  const v = await http.fetchJsonWithRetry('https://x/1', {
    ...fast, fetch: async () => res(200, '{"a":1}', { 'content-type': 'application/json' }),
  });
  assert.deepEqual(v, { a: 1 });
});

test('fetchJsonWithRetry: content-type HTML → null', async () => {
  const v = await http.fetchJsonWithRetry('https://x/1', {
    ...fast, fetch: async () => res(200, '<html>', { 'content-type': 'text/html' }),
  });
  assert.equal(v, null);
});

test('fetchJsonWithRetry: JSON invalide → null', async () => {
  const v = await http.fetchJsonWithRetry('https://x/1', {
    ...fast, fetch: async () => res(200, '{oops', { 'content-type': 'application/json' }),
  });
  assert.equal(v, null);
});

test('fetchJsonWithRetry: statut non-OK → null', async () => {
  const v = await http.fetchJsonWithRetry('https://x/1', {
    ...fast, fetch: async () => res(404, '{}', { 'content-type': 'application/json' }),
  });
  assert.equal(v, null);
});

test('fetchJsonWithRetry: BOM retiré avant parse', async () => {
  const v = await http.fetchJsonWithRetry('https://x/1', {
    ...fast, fetch: async () => res(200, '\uFEFF{"a":2}', { 'content-type': 'application/json' }),
  });
  assert.deepEqual(v, { a: 2 });
});

test('fetchJsonWithRetry: text/plain accepté', async () => {
  const v = await http.fetchJsonWithRetry('https://x/1', {
    ...fast, fetch: async () => res(200, '[1]', { 'content-type': 'text/plain' }),
  });
  assert.deepEqual(v, [1]);
});

test('fetchTextWithRetry: succès', async () => {
  const v = await http.fetchTextWithRetry('https://x/1', {
    ...fast, fetch: async () => res(200, 'hello'),
  });
  assert.equal(v, 'hello');
});

test('fetchTextWithRetry: statut non-OK → null', async () => {
  const v = await http.fetchTextWithRetry('https://x/1', {
    ...fast, fetch: async () => res(404, 'x'),
  });
  assert.equal(v, null);
});

test('fetchTextWithRetry: erreur transitoire persistante propagée', async () => {
  await assert.rejects(() => http.fetchTextWithRetry('https://x/1', {
    ...fast, maxAttempts: 2, fetch: async () => res(503, 'x'),
  }), /503/);
});

test('safeJson: parse valide', async () => {
  assert.deepEqual(await http.safeJson({ body: chunks(['{"a":1}']), headers: { get: () => 'application/json' } }), { a: 1 });
});

test('safeJson: contenu invalide → null', async () => {
  assert.equal(await http.safeJson({ body: chunks(['not json']), headers: { get: () => 'text/html' } }), null);
});

test('limite: MAX_RESPONSE_BODY_BYTES est un entier positif', () => {
  assert.ok(Number.isInteger(http.MAX_RESPONSE_BODY_BYTES) && http.MAX_RESPONSE_BODY_BYTES > 0);
});

// ── utils ──────────────────────────────────────────────────────────────────

const ENV = ['T_ENV_NUM', 'T_ENV_INT'];
beforeEach(() => {
  for (const k of ENV) delete process.env[k];
});
afterEach(() => {
  for (const k of ENV) delete process.env[k];
});

test('envNumber: valeur absente → fallback', () => {
  assert.equal(utils.envNumber('T_ENV_NUM', 42), 42);
});

test('envNumber: valeur vide → fallback', () => {
  process.env.T_ENV_NUM = '   ';
  assert.equal(utils.envNumber('T_ENV_NUM', 42), 42);
});

test('envNumber: texte non numérique → fallback', () => {
  process.env.T_ENV_NUM = 'abc';
  assert.equal(utils.envNumber('T_ENV_NUM', 7), 7);
});

test('envNumber: Infinity → fallback', () => {
  process.env.T_ENV_NUM = 'Infinity';
  assert.equal(utils.envNumber('T_ENV_NUM', 7), 7);
});

test('envNumber: valeur valide conservée', () => {
  process.env.T_ENV_NUM = '12.5';
  assert.equal(utils.envNumber('T_ENV_NUM', 1), 12.5);
});

test('envNumber: minimum appliqué', () => {
  process.env.T_ENV_NUM = '-4';
  assert.equal(utils.envNumber('T_ENV_NUM', 1, { min: 0 }), 0);
});

test('envNumber: maximum appliqué', () => {
  process.env.T_ENV_NUM = '999';
  assert.equal(utils.envNumber('T_ENV_NUM', 1, { max: 10 }), 10);
});

test('envNumber: troncature demandée', () => {
  process.env.T_ENV_INT = '3.9';
  assert.equal(utils.envNumber('T_ENV_INT', 1, { int: true }), 3);
});

test('envNumber: options nulles tolérées', () => {
  process.env.T_ENV_NUM = '5';
  assert.equal(utils.envNumber('T_ENV_NUM', 1, null), 5);
});

test('envNumber: options non objet tolérées', () => {
  process.env.T_ENV_NUM = '5';
  assert.equal(utils.envNumber('T_ENV_NUM', 1, 'x'), 5);
});

test('trimRecent: conserve les derniers identifiants', () => {
  assert.deepEqual(utils.trimRecent(['a', 'b', 'c'], 2), ['b', 'c']);
});

test('trimRecent: déduplique', () => {
  assert.deepEqual(utils.trimRecent(['a', 'a', 'b'], 5), ['a', 'b']);
});

test('trimRecent: max <= 0 signifie illimité', () => {
  assert.deepEqual(utils.trimRecent(['a', 'b'], 0), ['a', 'b']);
  assert.deepEqual(utils.trimRecent(['a', 'b'], -1), ['a', 'b']);
});

test('trimRecent: entrée nulle', () => {
  assert.deepEqual(utils.trimRecent(null, 3), []);
});

test('trimRecent: convertit en chaînes', () => {
  assert.deepEqual(utils.trimRecent([1, 2], 5), ['1', '2']);
});

test('safeIso: date valide convertie', () => {
  assert.equal(utils.safeIso('2026-01-02T03:04:05Z'), '2026-01-02T03:04:05.000Z');
});

test('safeIso: date invalide → fallback', () => {
  assert.equal(utils.safeIso('nope'), null);
  assert.equal(utils.safeIso('nope', 'X'), 'X');
});

test('safeIso: valeur vide → fallback', () => {
  assert.equal(utils.safeIso('', 'F'), 'F');
  assert.equal(utils.safeIso(null, 'F'), 'F');
});

test('safeIso: objet Date accepté', () => {
  assert.equal(utils.safeIso(new Date('2026-01-01T00:00:00Z')), '2026-01-01T00:00:00.000Z');
});

test('redactSecrets: JWT masqué', () => {
  const jwt = 'aaaabbbbccccddddeeeeffff.ggggghhhhh.iiiiijjjjjkkkkk';
  assert.match(utils.redactSecrets('token ' + jwt), /REDACTED_JWT/);
});

test('redactSecrets: jeton mfa masqué', () => {
  assert.match(utils.redactSecrets('mfa.abcdefghijklmnopqrstuvwx'), /REDACTED_TOKEN/);
});

test('redactSecrets: en-tête Bot masqué', () => {
  assert.match(utils.redactSecrets('Bot abcdefghijklmnopqrstuvwxyz'), /Bot \[REDACTED\]/);
});

test('redactSecrets: texte anodin inchangé', () => {
  assert.equal(utils.redactSecrets('rien à signaler'), 'rien à signaler');
});

test('redactSecrets: entrée nulle', () => {
  assert.equal(utils.redactSecrets(null), '');
});

test('capKnownIds: tronque en gardant les identifiants vivants', () => {
  const ids = ['a', 'b', 'c', 'd'];
  utils.capKnownIds(ids, 2, { a: 1 });
  assert.equal(ids.length, 2);
  assert.equal(ids[0], 'a');
});

test('capKnownIds: aucune troncature si sous la limite', () => {
  const ids = ['a', 'b'];
  assert.equal(utils.capKnownIds(ids, 5, {}), ids);
  assert.deepEqual(ids, ['a', 'b']);
});

test('capKnownIds: garde les plus récents quand aucun vivant', () => {
  const ids = ['a', 'b', 'c'];
  utils.capKnownIds(ids, 2, {});
  assert.deepEqual(ids, ['b', 'c']);
});

test('resolveWebhookUrl: DISCORD_WEBHOOK_URL prioritaire', () => {
  assert.equal(
    utils.resolveWebhookUrl({ DISCORD_WEBHOOK_URL: ' https://a ', WEBHOOK_URL: 'https://b' }),
    'https://a',
  );
});

test('resolveWebhookUrl: repli sur WEBHOOK_URL', () => {
  assert.equal(utils.resolveWebhookUrl({ WEBHOOK_URL: 'https://b' }), 'https://b');
});

test('resolveWebhookUrl: aucune configuration → chaîne vide', () => {
  assert.equal(utils.resolveWebhookUrl({}), '');
  assert.equal(utils.resolveWebhookUrl(null), '');
});

test('sleep: durée négative résolue immédiatement', async () => {
  const t0 = Date.now();
  await utils.sleep(-100);
  assert.ok(Date.now() - t0 < 200);
});

test('constantes par défaut exposées', () => {
  assert.match(utils.DEFAULT_UA, /Mozilla/);
  assert.ok(utils.DEFAULT_BOT_NAME.length > 0);
  assert.match(utils.DEFAULT_AVATAR_URL, /^https:\/\//);
});

// ── atomic ─────────────────────────────────────────────────────────────────

test('writeJsonAtomic: indentation par défaut de 2 espaces', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'atomic-'));
  const f = path.join(dir, 'a.json');
  await atomic.writeJsonAtomic(f, { a: 1 });
  const txt = await fs.readFile(f, 'utf8');
  assert.match(txt, /\n  "a": 1\n/);
  assert.ok(txt.endsWith('\n'));
  await fs.remove(dir);
});

test('writeJsonAtomic: spaces null → compact', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'atomic-'));
  const f = path.join(dir, 'a.json');
  await atomic.writeJsonAtomic(f, { a: 1 }, null);
  assert.equal(await fs.readFile(f, 'utf8'), '{"a":1}\n');
  await fs.remove(dir);
});

test('writeJsonAtomic: spaces 0 → compact', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'atomic-'));
  const f = path.join(dir, 'a.json');
  await atomic.writeJsonAtomic(f, { a: 1 }, 0);
  assert.equal(await fs.readFile(f, 'utf8'), '{"a":1}\n');
  await fs.remove(dir);
});

test('writeJsonAtomic: objet d’options → indentation par défaut', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'atomic-'));
  const f = path.join(dir, 'a.json');
  await atomic.writeJsonAtomic(f, { a: 1 }, { spaces: 4 });
  assert.match(await fs.readFile(f, 'utf8'), /\n  "a": 1/);
  await fs.remove(dir);
});

test('writeJsonAtomic: remplace un fichier existant', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'atomic-'));
  const f = path.join(dir, 'a.json');
  await fs.writeFile(f, 'old');
  await atomic.writeJsonAtomic(f, { b: 2 });
  assert.deepEqual(await fs.readJson(f), { b: 2 });
  await fs.remove(dir);
});

test('writeJsonAtomic: aucun fichier temporaire résiduel', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'atomic-'));
  await atomic.writeJsonAtomic(path.join(dir, 'a.json'), { a: 1 });
  assert.deepEqual(await fs.readdir(dir), ['a.json']);
  await fs.remove(dir);
});

test('writeFileAtomic: écrit un buffer', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'atomic-'));
  const f = path.join(dir, 'b.bin');
  await atomic.writeFileAtomic(f, Buffer.from('abc'));
  assert.equal(await fs.readFile(f, 'utf8'), 'abc');
  await fs.remove(dir);
});

test('writeFileAtomic: crée les dossiers parents', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'atomic-'));
  const f = path.join(dir, 'x', 'y', 'c.txt');
  await atomic.writeFileAtomic(f, 'ok');
  assert.equal(await fs.readFile(f, 'utf8'), 'ok');
  await fs.remove(dir);
});

test('fsyncFile: ne jette pas sur un fichier existant', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'atomic-'));
  const f = path.join(dir, 'd.txt');
  await fs.writeFile(f, 'x');
  await assert.doesNotReject(() => atomic.fsyncFile(f));
  await fs.remove(dir);
});

test('fsyncDir: ne jette pas sur un dossier existant', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'atomic-'));
  await assert.doesNotReject(() => atomic.fsyncDir(dir));
  await fs.remove(dir);
});

test('envInt: entier lu depuis l’environnement', () => {
  process.env.T_ENV_INT = '15';
  assert.equal(atomic.envInt('T_ENV_INT', 3), 15);
  delete process.env.T_ENV_INT;
});

test('envInt: valeur invalide → défaut', () => {
  process.env.T_ENV_INT = 'x';
  assert.equal(atomic.envInt('T_ENV_INT', 3), 3);
  delete process.env.T_ENV_INT;
});

// ── state ──────────────────────────────────────────────────────────────────

test('normalizeExperiments: tableau direct', () => {
  const out = state.normalizeExperiments([{ id: 'a', type: 'user' }]);
  assert.equal(out.length, 1);
  assert.equal(out[0].title, null);
});

test('normalizeExperiments: objet enveloppe { experiments }', () => {
  const out = state.normalizeExperiments({ experiments: [{ id: 'a' }] });
  assert.equal(out.length, 1);
});

test('normalizeExperiments: carte indexée', () => {
  const out = state.normalizeExperiments({ a: { id: 'a' }, b: { id: 'b' } });
  assert.equal(out.length, 2);
});

test('normalizeExperiments: identifiants dupliqués supprimés', () => {
  const out = state.normalizeExperiments([{ id: 'a' }, { id: 'a' }]);
  assert.equal(out.length, 1);
});

test('normalizeExperiments: identifiant numérique accepté', () => {
  assert.equal(state.normalizeExperiments([{ id: 42 }])[0].id, '42');
});

test('normalizeExperiments: identifiant invalide rejeté', () => {
  assert.equal(state.normalizeExperiments([{ id: null }, { id: -1 }, {}]).length, 0);
});

test('normalizeExperiments: type inconnu conservé', () => {
  assert.equal(state.normalizeExperiments([{ id: 'a', type: 'weird' }])[0].type, 'weird');
});

test('normalizeExperiments: titre issu du label', () => {
  assert.equal(state.normalizeExperiments([{ id: 'a', label: 'L' }])[0].title, 'L');
});

test('normalizeExperiments: variations depuis treatments', () => {
  const out = state.normalizeExperiments([{ id: 'a', treatments: [{ id: 1 }] }]);
  assert.deepEqual(out[0].variations, [{ id: 1 }]);
});

test('normalizeExperiments: entrée nulle', () => {
  assert.deepEqual(state.normalizeExperiments(null), []);
});

test('makeRunId: contient le build et un suffixe', () => {
  const id = state.makeRunId('1234');
  assert.match(id, /_1234_[a-z0-9]{2,8}$/);
});

test('makeRunId: build absent → na', () => {
  assert.match(state.makeRunId(null), /_na_/);
});

test('makeRunId: deux appels diffèrent', () => {
  assert.notEqual(state.makeRunId('1'), state.makeRunId('1'));
});

test('saveState: refuse un build number manquant', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'state-'));
  await assert.rejects(() => state.saveState(dir, { build: {} }), /saveState refused/);
  await fs.remove(dir);
});

test('saveState: refuse un build number inconnu', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'state-'));
  await assert.rejects(
    () => state.saveState(dir, { build: { buildNumber: 'unknown' } }),
    /saveState refused/,
  );
  await fs.remove(dir);
});

test('saveState puis loadState: aller-retour cohérent', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'state-'));
  const res = await state.saveState(dir, {
    build: { buildNumber: '1234', versionHash: 'h', assets: ['a'], cssAssets: ['c'] },
    experiments: [{ id: '2025-01-a', type: 'user' }],
    strings: { AbC12z: 'x' },
    routes: { A: '/a' },
  });
  const loaded = await state.loadState(dir);
  assert.equal(res.buildNumber, '1234');
  assert.equal(loaded.build.buildNumber, '1234');
  assert.equal(loaded.build.assetCount, 1);
  assert.equal(loaded.build.cssCount, 1);
  assert.equal(loaded.experiments.length, 1);
  assert.equal(loaded.strings.AbC12z, 'x');
  assert.equal(loaded.routes.A, '/a');
  assert.equal(loaded.initialized, true);
  await fs.remove(dir);
});

test('saveState: runId fourni réutilisé', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'state-'));
  const res = await state.saveState(dir, { runId: 'run-42', build: { buildNumber: '1' } });
  assert.equal(res.runId, 'run-42');
  await fs.remove(dir);
});

test('saveState: aucun dossier de staging résiduel', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'state-'));
  await state.saveState(dir, { build: { buildNumber: '1' } });
  const staging = path.join(dir, '.state_staging');
  assert.equal(await fs.pathExists(staging) ? (await fs.readdir(staging)).length : 0, 0);
  await fs.remove(dir);
});

test('loadState: dossier vide → non initialisé', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'state-'));
  const loaded = await state.loadState(dir);
  assert.equal(loaded.initialized, false);
  assert.equal(loaded.build, null);
  assert.deepEqual(loaded.experiments, []);
  await fs.remove(dir);
});

test('loadState: meta initialized respecté', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'state-'));
  await fs.writeJson(path.join(dir, 'meta.json'), { initialized: true, schemaVersion: 2 });
  assert.equal((await state.loadState(dir)).initialized, true);
  await fs.remove(dir);
});

test('pruneStaleStaging: dossier absent → []', async () => {
  assert.deepEqual(await state.pruneStaleStaging(path.join(os.tmpdir(), 'nope-' + Date.now())), []);
});

test('pruneStaleStaging: options nulles tolérées', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'staging-'));
  assert.deepEqual(await state.pruneStaleStaging(dir, null), []);
  await fs.remove(dir);
});

test('pruneStaleStaging: suppression des générations anciennes', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'staging-'));
  const old = path.join(dir, 'old');
  await fs.ensureDir(old);
  const past = new Date(Date.now() - 10 * 3600 * 1000);
  await fs.utimes(old, past, past);
  const removed = await state.pruneStaleStaging(dir, { maxAgeMs: 1000 });
  assert.deepEqual(removed, ['old']);
  await fs.remove(dir);
});

test('pruneStaleStaging: génération récente conservée', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'staging-'));
  await fs.ensureDir(path.join(dir, 'fresh'));
  const removed = await state.pruneStaleStaging(dir, { maxAgeMs: 3600 * 1000 });
  assert.deepEqual(removed, []);
  await fs.remove(dir);
});

test('pruneStaleStaging: génération courante épargnée', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'staging-'));
  const keep = path.join(dir, 'current');
  await fs.ensureDir(keep);
  const past = new Date(Date.now() - 10 * 3600 * 1000);
  await fs.utimes(keep, past, past);
  const removed = await state.pruneStaleStaging(dir, { keep: 'current', maxAgeMs: 1000 });
  assert.deepEqual(removed, []);
  assert.ok(await fs.pathExists(keep));
  await fs.remove(dir);
});

test('pruneStaleStaging: fichiers simples ignorés', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'staging-'));
  const f = path.join(dir, 'file.txt');
  await fs.writeFile(f, 'x');
  const past = new Date(Date.now() - 10 * 3600 * 1000);
  await fs.utimes(f, past, past);
  assert.deepEqual(await state.pruneStaleStaging(dir, { maxAgeMs: 1000 }), []);
  await fs.remove(dir);
});

test('SCHEMA_VERSION est un entier positif', () => {
  assert.ok(Number.isInteger(state.SCHEMA_VERSION) && state.SCHEMA_VERSION >= 1);
});
