/**
 * Campagne de stabilité générée (~3100 cas déterministes).
 *
 * Objectif : verrouiller les invariants sur lesquels reposent les manifestes
 * publiés, plutôt que de tester quelques exemples à la main. Chaque famille
 * balaie un espace d'entrées reproductible (PRNG à graine fixe) :
 *  - A. chunkIdFromName        : dérivation des noms publiés
 *  - B. mapPool                : ordre, concurrence bornée, isolation d'erreur
 *  - C. linkOrCopy             : intégrité du contenu et sémantique EEXIST
 *  - D. archiveBuildChunks     : cohérence et déterminisme du manifeste
 *  - E. publishFlatChunks      : déterminisme, collisions, garde anti-HTML
 *  - F. pruneOldBuilds         : rétention des archives
 *  - G. archive + flat         : cohérence croisée des deux publications
 *
 * Toute régression sur ces invariants casse la publication d'un build (noms
 * qui changent d'un run à l'autre, manifeste qui ment sur le disque, fichiers
 * perdus lors d'une purge).
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs-extra');
const os = require('os');
const path = require('path');

const { chunkIdFromName, publishFlatChunks } = require('../src/lib/flat_chunks');
const { archiveBuildChunks, pruneOldBuilds } = require('../src/lib/archive_chunks');
const { mapPool, linkOrCopy } = require('../src/lib/fs_pool');

/** PRNG mulberry32 : cas reproductibles, mêmes numéros de cas en cas d'échec. */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const int = (rand, min, max) => min + Math.floor(rand() * (max - min + 1));
const pick = (rand, arr) => arr[int(rand, 0, arr.length - 1)];
const hex = (rand, n) => Array.from({ length: n }, () => '0123456789abcdef'[int(rand, 0, 15)]).join('');

/** Corpus temporaire : chaque cas travaille dans son propre dossier. */
const roots = [];
async function workspace(prefix) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  roots.push(dir);
  return dir;
}
test.after(async () => {
  await Promise.all(roots.map((d) => fs.remove(d).catch(() => {})));
});

/** Écrit un jeu d'assets {name, body} et le renvoie. */
async function writeAssets(dir, files) {
  await fs.ensureDir(dir);
  for (const f of files) await fs.writeFile(path.join(dir, f.name), f.body);
  return files;
}

/** Génère un nom d'asset plausible avec son contenu. */
function assetFor(rand, i) {
  const kind = int(rand, 0, 9);
  const body = `/* cas ${i} ${hex(rand, 24)} */\n${hex(rand, int(rand, 0, 400))}\n`;
  if (kind === 0) return { name: `web.${hex(rand, 12)}.js`, body, type: 'web' };
  if (kind === 1) return { name: `${int(rand, 0, 60)}.${hex(rand, 10)}.css`, body, type: 'css' };
  if (kind === 2) return { name: `${int(rand, 60, 120)}.${hex(rand, 10)}.js`, body, type: 'chunk' };
  return { name: `${int(rand, 0, 200)}.${hex(rand, 12)}.js`, body, type: 'chunk' };
}

// ---------------------------------------------------------------------------
// A. chunkIdFromName
// ---------------------------------------------------------------------------
test('A. chunkIdFromName — 800 cas', async (t) => {
  const rand = rng(0xa11ce);
  for (let i = 0; i < 800; i++) {
    let name;
    let expected;
    const shape = i % 8;
    if (shape === 0) {
      const id = String(int(rand, 0, 99999));
      name = `${id}.${hex(rand, 16)}.js`;
      expected = id;
    } else if (shape === 1) {
      name = `web.${hex(rand, 16)}.js`;
      expected = '-1';
    } else if (shape === 2) {
      const id = String(int(rand, 0, 9999));
      name = `${id}.${hex(rand, 8)}.css`;
      expected = id;
    } else if (shape === 3) {
      const id = String(int(rand, 0, 9999));
      name = `${id}.js`;
      expected = id;
    } else if (shape === 4) {
      name = `${hex(rand, 6)}.js`;
      expected = name.slice(0, -3).split('.')[0];
    } else if (shape === 5) {
      name = `WEB.${hex(rand, 8)}.js`;
      expected = '-1';
    } else if (shape === 6) {
      const id = String(int(rand, 0, 500));
      name = `${id}.${hex(rand, 4)}.js`;
      expected = id;
    } else {
      name = `${hex(rand, 5)}-${hex(rand, 5)}.js`;
      expected = name.slice(0, -3).split('.')[0];
    }
    await t.test(`cas ${i}: ${name}`, () => {
      assert.strictEqual(chunkIdFromName(name), expected);
    });
  }
  await t.test('entrées vides', () => {
    assert.strictEqual(chunkIdFromName(''), null);
    assert.strictEqual(chunkIdFromName(undefined), null);
    assert.strictEqual(chunkIdFromName(null), null);
  });
});

// ---------------------------------------------------------------------------
// B. mapPool
// ---------------------------------------------------------------------------
test('B. mapPool — 600 cas', async (t) => {
  for (let i = 0; i < 600; i++) {
    await t.test(`cas ${i}`, async () => {
      const rand = rng(0xb0000 + i);
      const n = int(rand, 0, 40);
      const limit = int(rand, 1, 8);
      const items = Array.from({ length: n }, (_, k) => k);
      const failing = new Set();
      for (let k = 0; k < n; k++) if (rand() < 0.15) failing.add(k);

      let running = 0;
      let peak = 0;
      const seen = new Set();
      const out = await mapPool(items, limit, async (item) => {
        running++;
        peak = Math.max(peak, running);
        seen.add(item);
        await new Promise((r) => setImmediate(r));
        running--;
        if (failing.has(item)) throw new Error(`fail-${item}`);
        return item * 2;
      });

      assert.strictEqual(out.length, n, 'un slot par entrée');
      assert.strictEqual(seen.size, n, 'chaque entrée traitée exactement une fois');
      assert.ok(peak <= limit, `concurrence ${peak} > limite ${limit}`);
      for (let k = 0; k < n; k++) {
        if (failing.has(k)) {
          assert.strictEqual(out[k].ok, false);
          assert.match(out[k].error.message, new RegExp(`^fail-${k}$`));
        } else {
          assert.strictEqual(out[k].ok, true);
          assert.strictEqual(out[k].value, k * 2, 'ordre des résultats = ordre d\'entrée');
        }
      }
    });
  }
});

// ---------------------------------------------------------------------------
// C. linkOrCopy
// ---------------------------------------------------------------------------
test('C. linkOrCopy — 500 cas', async (t) => {
  for (let i = 0; i < 500; i++) {
    await t.test(`cas ${i}`, async () => {
      const rand = rng(0xc0000 + i);
      const dir = await workspace('link-');
      const src = path.join(dir, 'src.js');
      const dest = path.join(dir, 'dest.js');
      const srcBody = `src-${hex(rand, int(rand, 0, 300))}`;
      await fs.writeFile(src, srcBody);

      const destState = pick(rand, ['absent', 'same', 'different']);
      const overwrite = rand() < 0.5;
      let destBody = null;
      if (destState === 'same') {
        destBody = srcBody;
        await fs.writeFile(dest, destBody);
      } else if (destState === 'different') {
        destBody = `old-${hex(rand, 40)}`;
        await fs.writeFile(dest, destBody);
      }

      if (destState === 'absent') {
        const mode = await linkOrCopy(src, dest);
        assert.ok(mode === 'link' || mode === 'copy');
        assert.strictEqual(await fs.readFile(dest, 'utf8'), srcBody);
      } else if (!overwrite) {
        await assert.rejects(() => linkOrCopy(src, dest), (e) => e.code === 'EEXIST');
        assert.strictEqual(await fs.readFile(dest, 'utf8'), destBody, 'contenu existant intact');
      } else {
        await linkOrCopy(src, dest, { overwrite: true });
        assert.strictEqual(await fs.readFile(dest, 'utf8'), srcBody);
      }
      await fs.remove(dir);
    });
  }
});

// ---------------------------------------------------------------------------
// D. archiveBuildChunks
// ---------------------------------------------------------------------------
test('D. archiveBuildChunks — 300 cas', async (t) => {
  for (let i = 0; i < 300; i++) {
    await t.test(`cas ${i}`, async () => {
      const rand = rng(0xd0000 + i);
      const root = await workspace('arch-');
      const assetsDir = path.join(root, 'assets');
      const count = int(rand, 0, 9);
      const files = [];
      const used = new Set();
      for (let k = 0; k < count; k++) {
        let f = assetFor(rand, k);
        while (used.has(f.name)) f = { ...assetFor(rand, k + 100), name: `${int(rand, 0, 999)}.${hex(rand, 8)}.js` };
        used.add(f.name);
        files.push(f);
      }
      // Un fichier vide ne doit jamais entrer dans le manifeste.
      if (rand() < 0.3) files.push({ name: `vide.${hex(rand, 6)}.js`, body: '', type: 'chunk' });
      await writeAssets(assetsDir, files);

      const buildsDir = path.join(root, 'builds');
      const build = { buildNumber: String(100 + i), versionHash: hex(rand, 8), scrapedAt: '2026-12-11T00:00:00.000Z' };
      const manifest = await archiveBuildChunks({ build, assetsDir, buildsDir });
      assert.ok(manifest, 'manifeste attendu');

      const expected = files.filter((f) => f.body.length > 0);
      assert.strictEqual(manifest.fileCount, expected.length, 'fileCount = fichiers non vides');
      assert.strictEqual(manifest.files.length, expected.length);
      assert.strictEqual(manifest.totalBytes, expected.reduce((s, f) => s + Buffer.byteLength(f.body), 0));
      assert.deepStrictEqual(
        manifest.web,
        expected.filter((f) => f.type === 'web').map((f) => f.name).sort((a, b) => a.localeCompare(b)),
        'liste web triée comme le manifeste',
      );

      const names = manifest.files.map((f) => f.name);
      assert.deepStrictEqual(names, [...names].sort((a, b) => a.localeCompare(b)), 'manifeste trié');
      assert.strictEqual(new Set(names).size, names.length, 'aucun doublon');

      for (const f of manifest.files) {
        const src = files.find((x) => x.name === f.name);
        assert.ok(src, `entrée inconnue ${f.name}`);
        assert.strictEqual(f.size, Buffer.byteLength(src.body));
        assert.strictEqual(f.url, `https://canary.discord.com/assets/${f.name}`);
        assert.strictEqual(f.kind, src.type === 'web' ? 'web' : src.type === 'css' ? 'css' : 'chunk');
        if (f.archived) {
          const dest = f.kind === 'web'
            ? path.join(buildsDir, build.buildNumber, f.name)
            : path.join(buildsDir, build.buildNumber, 'files', f.name);
          assert.strictEqual(await fs.readFile(dest, 'utf8'), src.body, `contenu archivé ${f.name}`);
        }
      }

      // Déterminisme : deux archivages du même build donnent le même manifeste.
      const second = await archiveBuildChunks({ build, assetsDir, buildsDir });
      const strip = (m) => ({ ...m, archivedAt: null });
      assert.deepStrictEqual(strip(second), strip(manifest), 'manifeste déterministe');
    });
  }
});

// ---------------------------------------------------------------------------
// E. publishFlatChunks
// ---------------------------------------------------------------------------
test('E. publishFlatChunks — 300 cas', async (t) => {
  for (let i = 0; i < 300; i++) {
    await t.test(`cas ${i}`, async () => {
      const rand = rng(0xe0000 + i);
      const root = await workspace('flat-');
      const assetsDir = path.join(root, 'assets');
      const files = [];
      const count = int(rand, 0, 8);
      for (let k = 0; k < count; k++) files.push(assetFor(rand, k));

      // Collisions : deux assets distincts pour le même chunkId.
      if (rand() < 0.6) {
        const id = int(rand, 0, 50);
        const bodyA = `/* a ${hex(rand, 30)} */`;
        const bodyB = `/* b ${hex(rand, 30)} */`;
        files.push({ name: `${id}.${hex(rand, 8)}.js`, body: bodyA, type: 'chunk' });
        files.push({ name: `${id}.${hex(rand, 8)}.js`, body: bodyB, type: 'chunk' });
      }
      // Doublon strict : même contenu, même chunkId → doit être dédupliqué.
      if (rand() < 0.5) {
        const id = int(rand, 100, 150);
        const body = `/* dup ${hex(rand, 20)} */`;
        files.push({ name: `${id}.${hex(rand, 6)}.js`, body, type: 'chunk' });
        files.push({ name: `${id}.${hex(rand, 6)}.js`, body, type: 'chunk' });
      }
      // Corruption : du HTML servi à la place d'un chunk doit être ignoré.
      if (rand() < 0.4) files.push({ name: `${int(rand, 0, 60)}.${hex(rand, 8)}.js`, body: '<!DOCTYPE html><html></html>', type: 'html' });
      if (rand() < 0.3) files.push({ name: `${int(rand, 0, 60)}.${hex(rand, 8)}.js`, body: '', type: 'empty' });

      const seen = new Set();
      const unique = files.filter((f) => (seen.has(f.name) ? false : seen.add(f.name)));
      await writeAssets(assetsDir, unique);

      const build = { buildNumber: String(200 + i), versionHash: hex(rand, 8) };
      const m1 = await publishFlatChunks({ build, assetsDir, repoRoot: root });
      assert.ok(m1, 'manifeste attendu');

      assert.strictEqual(m1.chunkCount + m1.cssCount, m1.chunks.length, 'compteurs cohérents avec la liste');
      assert.strictEqual(m1.chunks.length, new Set(m1.chunks.map((c) => c.name)).size, 'noms publiés uniques');

      const byName = m1.chunks.map((c) => c.name);
      assert.deepStrictEqual(byName, [...byName].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })), 'liste triée');

      for (const c of m1.chunks) {
        assert.strictEqual(c.sha256.length, 16);
        assert.match(c.sha256, /^[0-9a-f]{16}$/);
        const dir = c.kind === 'css' ? path.join(root, 'css') : path.join(root, 'chunks');
        const st = await fs.stat(path.join(dir, c.name));
        assert.strictEqual(st.size, c.size, `taille publiée ${c.name}`);
        const original = unique.find((f) => f.name === c.original);
        assert.ok(original, `original inconnu ${c.original}`);
        assert.notStrictEqual(original.type, 'html', 'le HTML corrompu ne doit jamais être publié');
        assert.notStrictEqual(original.type, 'empty', 'un fichier vide ne doit jamais être publié');
      }

      // Déterminisme strict : un second passage produit exactement les mêmes noms.
      const m2 = await publishFlatChunks({ build, assetsDir, repoRoot: root });
      const strip = (m) => ({ ...m, publishedAt: null });
      assert.deepStrictEqual(strip(m2), strip(m1), 'publication déterministe');
    });
  }
});

// ---------------------------------------------------------------------------
// F. pruneOldBuilds
// ---------------------------------------------------------------------------
test('F. pruneOldBuilds — 300 cas', async (t) => {
  for (let i = 0; i < 300; i++) {
    await t.test(`cas ${i}`, async () => {
      const rand = rng(0xf0000 + i);
      const root = await workspace('prune-');
      const buildsDir = path.join(root, 'builds');
      await fs.ensureDir(buildsDir);

      const keep = int(rand, 2, 8);
      const numeric = new Set();
      const others = [];
      const total = int(rand, 0, 12);
      for (let k = 0; k < total; k++) {
        if (rand() < 0.75) {
          const n = int(rand, 1, 500);
          numeric.add(n);
          await fs.ensureDir(path.join(buildsDir, String(n)));
        } else {
          const name = `tmp-${hex(rand, 4)}`;
          others.push(name);
          await fs.ensureDir(path.join(buildsDir, name));
        }
      }
      await fs.writeFile(path.join(buildsDir, 'latest.json'), '{}');

      await pruneOldBuilds(buildsDir, keep);

      const left = (await fs.readdir(buildsDir)).filter((n) => /^\d+$/.test(n)).map(Number).sort((a, b) => b - a);
      const expected = [...numeric].sort((a, b) => b - a).slice(0, keep);
      assert.deepStrictEqual(left, expected, 'seuls les `keep` builds les plus récents restent');
      for (const name of others) {
        assert.ok(await fs.pathExists(path.join(buildsDir, name)), `dossier non numérique conservé : ${name}`);
      }
      assert.ok(await fs.pathExists(path.join(buildsDir, 'latest.json')), 'latest.json conservé');
      await fs.remove(root);
    });
  }
  await t.test('dossier builds absent : pas d\'erreur', async () => {
    const root = await workspace('prune-none-');
    await pruneOldBuilds(path.join(root, 'absent'), 4);
    await fs.remove(root);
  });
});

// ---------------------------------------------------------------------------
// G. cohérence croisée archive + publication plate
// ---------------------------------------------------------------------------
test('G. archive + flat cohérents — 200 cas', async (t) => {
  for (let i = 0; i < 200; i++) {
    await t.test(`cas ${i}`, async () => {
      const rand = rng(0x90000 + i);
      const root = await workspace('cross-');
      const assetsDir = path.join(root, 'assets');
      const files = [];
      const count = int(rand, 1, 7);
      for (let k = 0; k < count; k++) files.push(assetFor(rand, k));
      await writeAssets(assetsDir, files);

      const build = { buildNumber: String(900 + i), versionHash: hex(rand, 8), scrapedAt: '2026-12-11T00:00:00.000Z' };
      const archive = await archiveBuildChunks({ build, assetsDir, buildsDir: path.join(root, 'builds') });
      const flat = await publishFlatChunks({ build, assetsDir, repoRoot: root });
      assert.ok(archive && flat);

      const archiveNames = new Set(archive.files.map((f) => f.name));
      for (const c of flat.chunks) {
        assert.ok(archiveNames.has(c.original), `chunk publié absent de l'archive : ${c.original}`);
        const archived = archive.files.find((f) => f.name === c.original);
        assert.strictEqual(c.size, archived.size, 'tailles cohérentes entre publications');
      }
      assert.ok(flat.chunks.length <= archive.files.length, 'la publication ne peut pas inventer de fichiers');
      await fs.remove(root);
    });
  }
});
