'use strict';
// Publication des chunks plats, archivage des builds et extraction mobile pure.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs-extra');
const os = require('os');
const path = require('path');
const flat = require('../src/lib/flat_chunks');
const archive = require('../src/lib/archive_chunks');
const me = require('../src/lib/mobile_extract');

const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), 'dcs-flat-'));

// ── flat_chunks ────────────────────────────────────────────────────────────

test('chunkIdFromName: {chunkId}.{hash}.js → chunkId', () => {
  assert.equal(flat.chunkIdFromName('12345.abcdef.js'), '12345');
});

test('chunkIdFromName: fichier CSS accepté', () => {
  assert.equal(flat.chunkIdFromName('999.aaa.css'), '999');
});

test('chunkIdFromName: web.* → -1', () => {
  assert.equal(flat.chunkIdFromName('web.abc.js'), '-1');
  assert.equal(flat.chunkIdFromName('Web.abc.js'), '-1');
});

test('chunkIdFromName: nom déjà nu', () => {
  assert.equal(flat.chunkIdFromName('4242'), '4242');
});

test('chunkIdFromName: fallback premier segment', () => {
  assert.equal(flat.chunkIdFromName('sentry.abc.js'), 'sentry');
});

test('chunkIdFromName: entrée vide', () => {
  assert.equal(flat.chunkIdFromName(''), null);
  assert.equal(flat.chunkIdFromName(null), null);
});

test('swapDirs: remplace le contenu du dossier cible', async () => {
  const root = await tmp();
  const target = path.join(root, 'chunks');
  const src = path.join(root, 'tmp-chunks');
  await fs.ensureDir(target);
  await fs.writeFile(path.join(target, 'old.js'), 'old');
  await fs.ensureDir(src);
  await fs.writeFile(path.join(src, 'new.js'), 'new');
  await flat.swapDirs(target, src);
  assert.deepEqual((await fs.readdir(target)).sort(), ['new.js']);
  assert.equal(await fs.pathExists(src), false);
  await fs.remove(root);
});

test('swapDirs: crée le dossier cible absent', async () => {
  const root = await tmp();
  const src = path.join(root, 'tmp');
  await fs.ensureDir(src);
  await fs.writeFile(path.join(src, 'a.js'), 'a');
  await flat.swapDirs(path.join(root, 'nested', 'chunks'), src);
  assert.deepEqual(await fs.readdir(path.join(root, 'nested', 'chunks')), ['a.js']);
  await fs.remove(root);
});

test('swapDirs: échoue proprement si la source manque, cible restaurée', async () => {
  const root = await tmp();
  const target = path.join(root, 'chunks');
  await fs.ensureDir(target);
  await fs.writeFile(path.join(target, 'keep.js'), 'keep');
  await assert.rejects(() => flat.swapDirs(target, path.join(root, 'absent')));
  assert.deepEqual(await fs.readdir(target), ['keep.js']);
  await fs.remove(root);
});

test('publishFlatChunks: build absent → null', async () => {
  const root = await tmp();
  assert.equal(await flat.publishFlatChunks({ assetsDir: root, build: null }), null);
  await fs.remove(root);
});

test('publishFlatChunks: buildNumber unknown → null', async () => {
  const root = await tmp();
  assert.equal(await flat.publishFlatChunks({ assetsDir: root, build: { buildNumber: 'unknown' } }), null);
  await fs.remove(root);
});

test('publishFlatChunks: dossier d’assets manquant → null sans jeter', async () => {
  const root = await tmp();
  const r = await flat.publishFlatChunks({
    repoRoot: root,
    assetsDir: path.join(root, 'nope'),
    build: { buildNumber: '1234' },
  });
  assert.equal(r, null);
  await fs.remove(root);
});

// ── archive_chunks ─────────────────────────────────────────────────────────

test('archiveBuildChunks: build absent → null', async () => {
  assert.equal(await archive.archiveBuildChunks({ build: null, buildsDir: os.tmpdir() }), null);
});

test('archiveBuildChunks: dossier d’assets manquant → null', async () => {
  const root = await tmp();
  const r = await archive.archiveBuildChunks({
    build: { buildNumber: '1234' },
    assetsDir: path.join(root, 'nope'),
    buildsDir: path.join(root, 'builds'),
  });
  assert.equal(r, null);
  await fs.remove(root);
});

test('archiveBuildChunks: archive JS et CSS, ignore le reste', async () => {
  const root = await tmp();
  const assets = path.join(root, 'assets');
  await fs.ensureDir(assets);
  await fs.writeFile(path.join(assets, 'a.js'), 'a');
  await fs.writeFile(path.join(assets, 'b.css'), 'b');
  await fs.writeFile(path.join(assets, 'c.map'), 'c');
  const buildsDir = path.join(root, 'builds');
  const manifest = await archive.archiveBuildChunks({
    build: { buildNumber: '1234' },
    assetsDir: assets,
    buildsDir,
  });
  assert.ok(manifest);
  assert.equal(manifest.fileCount, 2);
  assert.ok(await fs.pathExists(path.join(buildsDir, '1234', 'manifest.json')));
  await fs.remove(root);
});

test('writeZipHint: écrit un indice JSON lisible', async () => {
  const root = await tmp();
  await archive.writeZipHint(root, '1234', { totalMB: 5, fileCount: 7 });
  const raw = await fs.readJSON(path.join(root, 'zip-hint.json'));
  assert.equal(raw.buildNumber, '1234');
  assert.equal(raw.folder, 'builds/1234');
  assert.equal(raw.totalMB, 5);
  const text = await fs.readFile(path.join(root, 'zip-hint.json'), 'utf8');
  assert.match(text, /\n  "buildNumber"/);
  await fs.remove(root);
});

test('writeZipHint: manifest absent toléré', async () => {
  const root = await tmp();
  await archive.writeZipHint(root, 99, null);
  const raw = await fs.readJSON(path.join(root, 'zip-hint.json'));
  assert.equal(raw.fileCount, null);
  await fs.remove(root);
});

test('pruneOldBuilds: conserve les N plus récents', async () => {
  const root = await tmp();
  for (const n of ['100', '200', '300']) await fs.ensureDir(path.join(root, n));
  await archive.pruneOldBuilds(root, 2);
  assert.deepEqual((await fs.readdir(root)).sort(), ['200', '300']);
  await fs.remove(root);
});

test('pruneOldBuilds: ignore les noms non numériques', async () => {
  const root = await tmp();
  await fs.ensureDir(path.join(root, '100'));
  await fs.ensureDir(path.join(root, 'zip-hint.json')).catch(() => {});
  await fs.writeFile(path.join(root, 'readme.md'), 'x');
  await archive.pruneOldBuilds(root, 1);
  assert.ok(await fs.pathExists(path.join(root, 'readme.md')));
  await fs.remove(root);
});

test('pruneOldBuilds: dossier absent toléré', async () => {
  await assert.doesNotReject(() => archive.pruneOldBuilds(path.join(os.tmpdir(), 'nope-' + Date.now()), 3));
});

test('pruneOldBuilds: keep 0 supprime tout', async () => {
  const root = await tmp();
  await fs.ensureDir(path.join(root, '100'));
  await archive.pruneOldBuilds(root, 0);
  assert.deepEqual(await fs.readdir(root), []);
  await fs.remove(root);
});

// ── mobile_extract ─────────────────────────────────────────────────────────

test('mobile_extract: isExpId accepte un identifiant valide', () => {
  assert.equal(me.isExpId('2025-01-my-exp'), true);
});

test('mobile_extract: isExpId refuse année-mois seul', () => {
  assert.equal(me.isExpId('2025-01'), false);
});

test('matchBrace: trouve l’accolade fermante', () => {
  assert.equal(me.matchBrace('{a{b}c}', 0), 6);
});

test('matchBrace: ignore les accolades dans les chaînes', () => {
  assert.equal(me.matchBrace('{"}"}', 0), 4);
});

test('matchBrace: gère les échappements', () => {
  assert.equal(me.matchBrace('{"a\\"}"}', 0), 7);
});

test('matchBrace: non fermé → -1', () => {
  assert.equal(me.matchBrace('{a{b}', 0), -1);
});

test('matchBrace: tableau accepté', () => {
  assert.equal(me.matchBrace('[1,2]', 0), 4);
});

test('parseJsLiteral: clés non quotées', () => {
  assert.deepEqual(me.parseJsLiteral('{a:1,b:"x"}'), { a: 1, b: 'x' });
});

test('parseJsLiteral: guillemets simples', () => {
  assert.deepEqual(me.parseJsLiteral("{a:'x'}"), { a: 'x' });
});

test('parseJsLiteral: virgule finale tolérée', () => {
  assert.deepEqual(me.parseJsLiteral('{a:1,}'), { a: 1 });
});

test('parseJsLiteral: undefined devient null', () => {
  assert.deepEqual(me.parseJsLiteral('{a:undefined}'), { a: null });
});

test('parseJsLiteral: texte non littéral → null', () => {
  assert.equal(me.parseJsLiteral('const x = 1'), null);
});

test('parseJsLiteral: littéral invalide → null', () => {
  assert.equal(me.parseJsLiteral('{a:'), null);
});

test('parseJsLiteral: trop long → null', () => {
  assert.equal(me.parseJsLiteral('{a:"' + 'x'.repeat(5000) + '"}'), null);
});

test('parseJsLiteral: non-chaîne → null', () => {
  assert.equal(me.parseJsLiteral(null), null);
});

test('exprToPath: concaténation littérale', () => {
  assert.equal(me.exprToPath('"/x/" + a + "/y"'), '/x/:param/y');
});

test('exprToPath: concatène plusieurs paramètres consécutifs', () => {
  assert.equal(me.exprToPath('"/x/" + a + b'), '/x/:param');
});

test('exprToPath: littéral seul', () => {
  assert.equal(me.exprToPath('"/abc"'), '/abc');
});

test('exprToPath: chemin sans slash initial rejeté', () => {
  assert.equal(me.exprToPath('"abc"'), null);
});

test('exprToPath: caractères exotiques rejetés', () => {
  assert.equal(me.exprToPath('"/a<st>"'), null);
});

test('exprToPath: chemin trop long rejeté', () => {
  assert.equal(me.exprToPath('"/' + 'a'.repeat(400) + '"'), null);
});

test('extractStringKeys: notation pointée', () => {
  const keys = me.extractStringKeys('t.AbC12z');
  assert.ok(keys.has('AbC12z'));
});

test('extractStringKeys: notation indexée', () => {
  const keys = me.extractStringKeys('t["AbC12z"]');
  assert.ok(keys.has('AbC12z'));
});

test('extractStringKeys: mots simples ignorés', () => {
  const keys = me.extractStringKeys('t.message');
  assert.equal(keys.size, 0);
});

test('extractStringKeys: constantes majuscules ignorées', () => {
  const keys = me.extractStringKeys('t.ABCDEF');
  assert.equal(keys.size, 0);
});

test('extractStringKeys: entrée non chaîne', () => {
  assert.equal(me.extractStringKeys(null).size, 0);
});

test('extractMobileRoutes: fonction retournant un chemin paramétré', () => {
  const routes = me.extractMobileRoutes('GET(a) { return "/x/" + a; }');
  assert.equal(routes.GET, '/x/:param');
});

test('extractMobileRoutes: littéraux conservés', () => {
  const routes = me.extractMobileRoutes('const ROUTES = { CHANNEL: "/channels/:id" };');
  assert.equal(routes.CHANNEL, '/channels/:id');
});

test('extractMobileRoutes: non-chaîne → objet vide', () => {
  assert.deepEqual(me.extractMobileRoutes(null), {});
});

test('extractLooseExperimentIds: identifiants cités', () => {
  const ids = me.extractLooseExperimentIds('x("2025-01-alpha")');
  assert.ok(ids.has('2025-01-alpha'));
});

test('extractLooseExperimentIds: invalides ignorés', () => {
  assert.equal(me.extractLooseExperimentIds('x("1999-01-nope")').size, 0);
});

test('extractExperimentsFromSource: objet name+kind', () => {
  const src = 'createExperiment({ name: "2025-01-alpha", kind: "user" });';
  const exps = me.extractExperimentsFromSource(src, 'f.js');
  assert.equal(exps.length, 1);
  assert.equal(exps[0].id, '2025-01-alpha');
  assert.equal(exps[0].file, 'f.js');
});

test('extractExperimentsFromSource: contenu vide → []', () => {
  assert.deepEqual(me.extractExperimentsFromSource('', 'f.js'), []);
});

test('scanContents: fusionne et trie les résultats', () => {
  const r = me.scanContents([
    { file: 'a.js', content: 'x("2025-01-bbb"); t.AbC12z;' },
    { file: 'b.js', content: 'x("2025-01-aaa");' },
  ]);
  assert.deepEqual(r.experiments.map((e) => e.id), ['2025-01-aaa', '2025-01-bbb']);
  assert.ok(r.stringKeys.has('AbC12z'));
});

test('scanContents: identifiants cités marqués comme références', () => {
  const r = me.scanContents([{ file: 'a.js', content: 'x("2025-01-ccc")' }]);
  assert.equal(r.experiments[0].source, 'mobile_files_ref');
});

test('scanContents: identifiant cité deux fois dédupliqué', () => {
  const r = me.scanContents([
    { file: 'a.js', content: 'x("2025-01-ddd")' },
    { file: 'b.js', content: 'y("2025-01-ddd")' },
  ]);
  assert.equal(r.experiments.length, 1);
});

test('scanContents: contenu vide ignoré', () => {
  const r = me.scanContents([{ file: 'a.js', content: '' }]);
  assert.deepEqual(r.experiments, []);
});

test('scanContents: routes triées', () => {
  const r = me.scanContents([
    { file: 'a.js', content: 'ZED(a) { return "/b/" + a; } FAR(a) { return "/a/" + a; }' },
  ]);
  assert.deepEqual(Object.keys(r.routes), ['FAR', 'ZED']);
});

test('resolveStrings: utilise le dictionnaire quand connu', () => {
  assert.deepEqual(me.resolveStrings(new Set(['AbC12z']), { AbC12z: 'Salut' }), { AbC12z: 'Salut' });
});

test('resolveStrings: clé inconnue entre crochets', () => {
  assert.deepEqual(me.resolveStrings(new Set(['ZzZzZz']), {}), { ZzZzZz: '[ZzZzZz]' });
});

test('resolveStrings: valeur non chaîne ignorée', () => {
  assert.deepEqual(me.resolveStrings(['AbC12z'], { AbC12z: 42 }), { AbC12z: '[AbC12z]' });
});

test('resolveStrings: trie les clés', () => {
  assert.deepEqual(Object.keys(me.resolveStrings(['BBB111', 'AAA111'], {})), ['AAA111', 'BBB111']);
});

test('resolveStrings: dictionnaire nul toléré', () => {
  assert.deepEqual(me.resolveStrings([], null), {});
});
