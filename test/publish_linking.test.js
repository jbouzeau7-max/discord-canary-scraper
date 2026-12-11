/**
 * Vérifie que l'archivage et la publication utilisent bien des liens physiques
 * (le gain de vitesse et d'espace disque en dépend), tout en garantissant le
 * contenu publié et le repli en copie quand le lien est impossible.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs-extra');
const os = require('os');
const path = require('path');

const { archiveBuildChunks } = require('../src/lib/archive_chunks');
const { publishFlatChunks } = require('../src/lib/flat_chunks');

async function tmp(prefix) {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

async function seed(dir) {
  await fs.ensureDir(dir);
  await fs.writeFile(path.join(dir, 'web.abcdef123456.js'), 'console.log("web");\n');
  await fs.writeFile(path.join(dir, '42.deadbeef1234.js'), 'const a = 42;\n');
  await fs.writeFile(path.join(dir, '43.cafebabe5678.css'), '.a{color:red}\n');
  return dir;
}

test('archive: les fichiers archivés partagent l\'inode des assets', async () => {
  const root = await tmp('link-arch-');
  try {
    const assetsDir = await seed(path.join(root, 'assets'));
    const buildsDir = path.join(root, 'builds');
    const manifest = await archiveBuildChunks({
      build: { buildNumber: '42', versionHash: 'v1', scrapedAt: '2026-12-11T00:00:00.000Z' },
      assetsDir,
      buildsDir,
    });
    assert.strictEqual(manifest.fileCount, 3);
    for (const f of manifest.files) {
      const src = path.join(assetsDir, f.name);
      const dest = f.kind === 'web'
        ? path.join(buildsDir, '42', f.name)
        : path.join(buildsDir, '42', 'files', f.name);
      const [s, d] = await Promise.all([fs.stat(src), fs.stat(dest)]);
      assert.strictEqual(d.ino, s.ino, `lien physique attendu pour ${f.name}`);
      assert.strictEqual(await fs.readFile(dest, 'utf8'), await fs.readFile(src, 'utf8'));
    }
  } finally {
    await fs.remove(root);
  }
});

test('archive: repli en copie si les liens physiques sont indisponibles', async () => {
  const root = await tmp('link-arch-fallback-');
  const original = fs.link;
  try {
    const assetsDir = await seed(path.join(root, 'assets'));
    const buildsDir = path.join(root, 'builds');
    fs.link = async () => {
      const e = new Error('operation not permitted');
      e.code = 'EPERM';
      throw e;
    };
    const manifest = await archiveBuildChunks({
      build: { buildNumber: '43', versionHash: 'v2', scrapedAt: '2026-12-11T00:00:00.000Z' },
      assetsDir,
      buildsDir,
    });
    assert.strictEqual(manifest.fileCount, 3);
    for (const f of manifest.files) {
      assert.strictEqual(f.archived, true, `${f.name} doit être archivé malgré le repli`);
      const dest = f.kind === 'web'
        ? path.join(buildsDir, '43', f.name)
        : path.join(buildsDir, '43', 'files', f.name);
      assert.strictEqual(await fs.readFile(dest, 'utf8'), await fs.readFile(path.join(assetsDir, f.name), 'utf8'));
    }
  } finally {
    fs.link = original;
    await fs.remove(root);
  }
});

test('flat: les chunks publiés partagent l\'inode des assets', async () => {
  const root = await tmp('link-flat-');
  try {
    const assetsDir = await seed(path.join(root, 'assets'));
    const manifest = await publishFlatChunks({
      build: { buildNumber: '44', versionHash: 'v3' },
      assetsDir,
      repoRoot: root,
    });
    assert.ok(manifest);
    assert.strictEqual(manifest.chunks.length, 3);
    for (const c of manifest.chunks) {
      const dir = c.kind === 'css' ? path.join(root, 'css') : path.join(root, 'chunks');
      const [s, d] = await Promise.all([
        fs.stat(path.join(assetsDir, c.original)),
        fs.stat(path.join(dir, c.name)),
      ]);
      assert.strictEqual(d.ino, s.ino, `lien physique attendu pour ${c.name}`);
    }
  } finally {
    await fs.remove(root);
  }
});

test('flat: repli en copie si les liens physiques sont indisponibles', async () => {
  const root = await tmp('link-flat-fallback-');
  const original = fs.link;
  try {
    const assetsDir = await seed(path.join(root, 'assets'));
    fs.link = async () => {
      const e = new Error('cross-device link not permitted');
      e.code = 'EXDEV';
      throw e;
    };
    const manifest = await publishFlatChunks({
      build: { buildNumber: '45', versionHash: 'v4' },
      assetsDir,
      repoRoot: root,
    });
    assert.ok(manifest);
    assert.strictEqual(manifest.chunks.length, 3);
    for (const c of manifest.chunks) {
      const dir = c.kind === 'css' ? path.join(root, 'css') : path.join(root, 'chunks');
      assert.strictEqual(
        await fs.readFile(path.join(dir, c.name), 'utf8'),
        await fs.readFile(path.join(assetsDir, c.original), 'utf8'),
      );
    }
  } finally {
    fs.link = original;
    await fs.remove(root);
  }
});
