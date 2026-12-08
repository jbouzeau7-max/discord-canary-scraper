'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
process.env.NOTIFY_DEDUPE_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'phoenix-notify-')), 'dedupe.json');
const {
  buildStats,
  commitUrlFor,
  metadataLine,
  statLines,
  buildPhoenixBuildUpdate,
  textLength,
  MAX_TEXT,
} = require('../src/lib/phoenix_build_update');
const { notifyPhoenixBuildUpdate } = require('../src/lib/notify');

function textOf(value, out = []) {
  if (!value || typeof value !== 'object') return out;
  if (value.type === 10 && typeof value.content === 'string') out.push(value.content);
  for (const child of value.components || []) textOf(child, out);
  return out;
}

test('buildStats compte les maps, tableaux et changements de catégorie', () => {
  const stats = buildStats({
    stats: { strings: 20806, routes: 859, experiments: 460 },
    strDiff: { added: { a: 1, b: 2 }, removed: { c: 3 } },
    rtDiff: { added: { a: 1 }, modified: { b: 2 }, removed: {} },
    expDiff: { added: ['a', 'b'], modified: ['c'], categoryChanged: ['d'], removed: [] },
  });
  assert.deepEqual(stats.strings, { total: 20806, delta: { added: 2, removed: 1, modified: 0 } });
  assert.deepEqual(stats.routes.delta, { added: 1, removed: 0, modified: 1 });
  assert.deepEqual(stats.experiments.delta, { added: 3, removed: 0, modified: 1 });
});

test('metadataLine affiche les données disponibles sans inventer native ou branche', () => {
  const line = metadataLine({ buildNumber: '689748', versionHash: '52c9930d33bb5b0a6a1ce813a8fd936e0a295f64', releaseChannel: 'canary' });
  assert.equal(line, '`Build 689748` | `hash 52c9930d33bb` | `canary`');
  assert.doesNotMatch(line, /native|undefined|branch/);
});

test('metadataLine accepte les métadonnées Phoenix optionnelles', () => {
  const line = metadataLine({ buildNumber: 2813, versionHash: 'abc' }, { nativeVersion: 2813, branch: 'release/phoenix_desktop' });
  assert.match(line, /native 2813/);
  assert.match(line, /release\/phoenix_desktop/);
});

test('commitUrlFor privilégie l’URL explicite puis construit GitHub', () => {
  assert.equal(commitUrlFor({ commitUrl: 'https://example.test/commit/1', env: {} }), 'https://example.test/commit/1');
  assert.equal(commitUrlFor({ build: { commit: 'abc' }, env: { GITHUB_REPOSITORY: 'org/repo', GITHUB_SERVER_URL: 'https://github.com' } }), 'https://github.com/org/repo/commit/abc');
  assert.equal(commitUrlFor({ commitUrl: 'javascript:alert(1)', env: {} }), null);
});

test('statLines garde les zéros et les métriques optionnelles', () => {
  const lines = statLines(buildStats({ stats: { strings: 0, routes: 1, experiments: 2, sourcePaths: 5612, models: 1865, peImports: 776, codeDiff: { files: 141, logicOnly: 58 } } }));
  assert.match(lines.join('\n'), /Strings.*0/);
  assert.match(lines.join('\n'), /Source paths.*5612/);
  assert.match(lines.join('\n'), /Code diff.*141 files changed \(58 logic-only\)/);
});

test('le payload contient le titre, le résumé, un bouton et aucun ping implicite', () => {
  const payload = buildPhoenixBuildUpdate({
    build: { buildNumber: '689748', versionHash: 'abcdef1234567890', releaseChannel: 'canary' },
    stats: { strings: 20806, routes: 859, experiments: 460 },
    strDiff: { added: { A: 'a' }, removed: { B: 'b' } },
    commitUrl: 'https://github.com/org/repo/commit/abc',
    timestamp: '2026-12-08T18:34:20.000Z',
  });
  const text = textOf(payload).join('\n');
  assert.match(text, /Phoenix Desktop Build Update/);
  assert.match(text, /Build 689748/);
  assert.match(text, /Strings/);
  assert.match(text, /<t:\d+:R>/);
  assert.equal(payload.allowed_mentions.parse.length, 0);
  assert.equal(payload.components[0].components.at(-1).type, 1);
  assert.equal(payload.components[0].components.at(-1).components[0].url, 'https://github.com/org/repo/commit/abc');
});

test('le payload sans commit reste valide et omet le bouton', () => {
  const payload = buildPhoenixBuildUpdate({ build: { buildNumber: '1' }, timestamp: 'invalid' });
  const text = textOf(payload).join('\n');
  assert.match(text, /maintenant/);
  assert.doesNotMatch(text, /Voir le commit/);
  assert.ok(!payload.components[0].components.some((c) => c.type === 1));
});

test('les entrées hostiles sont neutralisées dans les métadonnées', () => {
  const payload = buildPhoenixBuildUpdate({
    build: { buildNumber: '`\n@everyone', versionHash: 'hash`\nboom' },
    branch: 'release/`\n@here',
    timestamp: '2026-01-01T00:00:00Z',
  });
  const text = textOf(payload).join('\n');
  assert.doesNotMatch(text, /```|@everyone|@here/);
});

test('le message reste sous la limite Components V2', () => {
  const payload = buildPhoenixBuildUpdate({
    build: { buildNumber: '9'.repeat(32), versionHash: 'a'.repeat(100) },
    stats: { strings: 999999, routes: 999999, experiments: 999999, sourcePaths: 999999, models: 999999, peImports: 999999, codeDiff: { files: 999999, logicOnly: 999999 } },
    commitUrl: 'https://example.test/' + 'a'.repeat(500),
  });
  assert.ok(textLength(payload) <= MAX_TEXT);
});

test('les statistiques absentes restent lisibles et déterministes', () => {
  const a = buildPhoenixBuildUpdate({ build: {}, timestamp: 'invalid' });
  const b = buildPhoenixBuildUpdate({ build: {}, timestamp: 'invalid' });
  assert.deepEqual(a, b);
  assert.match(textOf(a).join('\n'), /Strings.*0/);
});

test('notifyPhoenixBuildUpdate reprend après échec et déduplique après succès', async (t) => {
  let requests = 0;
  const server = http.createServer((req, res) => {
    requests += 1;
    req.resume();
    res.statusCode = requests === 1 ? 400 : 204;
    res.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const webhookUrl = `http://127.0.0.1:${server.address().port}/webhook`;
  const input = { build: { buildNumber: 'phoenix-test-1' }, webhookUrl };

  assert.equal(await notifyPhoenixBuildUpdate(input), false);
  assert.equal(await notifyPhoenixBuildUpdate(input), true);
  assert.equal(await notifyPhoenixBuildUpdate(input), true);
  assert.equal(requests, 2);
});
