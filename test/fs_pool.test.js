/**
 * Tests du helper d'I/O borné partagé par l'archivage et la publication.
 * Ces garanties sont celles sur lesquelles reposent les manifestes publiés :
 * ordre déterministe, isolation des erreurs, concurrence bornée, et intégrité
 * du contenu quel que soit le mode (lien physique ou copie de repli).
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs-extra');
const os = require('os');
const path = require('path');

const {
  DEFAULT_IO_CONCURRENCY,
  mapPool,
  linkOrCopy,
  normalizeConcurrency,
} = require('../src/lib/fs_pool');

async function tmpDir(prefix = 'fs-pool-') {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

test('normalizeConcurrency: valeurs invalides → défaut, valeurs valides → entier >= 1', () => {
  assert.strictEqual(normalizeConcurrency(undefined), DEFAULT_IO_CONCURRENCY);
  assert.strictEqual(normalizeConcurrency(null), DEFAULT_IO_CONCURRENCY);
  assert.strictEqual(normalizeConcurrency('abc'), DEFAULT_IO_CONCURRENCY);
  assert.strictEqual(normalizeConcurrency(NaN), DEFAULT_IO_CONCURRENCY);
  assert.strictEqual(normalizeConcurrency(0), DEFAULT_IO_CONCURRENCY);
  assert.strictEqual(normalizeConcurrency(-5), DEFAULT_IO_CONCURRENCY);
  assert.strictEqual(normalizeConcurrency(1), 1);
  assert.strictEqual(normalizeConcurrency('16'), 16);
  assert.strictEqual(normalizeConcurrency(7.9), 7);
  assert.strictEqual(normalizeConcurrency(0.5), DEFAULT_IO_CONCURRENCY);
  assert.strictEqual(normalizeConcurrency(undefined, 8), 8);
});

test('mapPool: conserve l\'ordre d\'entrée malgré un ordre d\'achèvement inversé', async () => {
  const items = [50, 40, 30, 20, 10, 0];
  const out = await mapPool(items, 6, async (ms, i) => {
    await new Promise((r) => setTimeout(r, ms / 10));
    return `v${i}`;
  });
  assert.deepStrictEqual(out.map((r) => r.value), items.map((_, i) => `v${i}`));
  assert.ok(out.every((r) => r.ok));
});

test('mapPool: borne la concurrence au maximum demandé', async () => {
  let current = 0;
  let peak = 0;
  await mapPool(Array.from({ length: 50 }, (_, i) => i), 4, async () => {
    current++;
    peak = Math.max(peak, current);
    await new Promise((r) => setTimeout(r, 2));
    current--;
  });
  assert.ok(peak <= 4, `pic de concurrence ${peak} > 4`);
  assert.ok(peak > 1, 'le pool doit réellement paralléliser');
});

test('mapPool: une erreur reste confinée à son slot', async () => {
  const out = await mapPool([1, 2, 3, 4, 5], 2, async (n) => {
    if (n === 2 || n === 4) throw new Error(`boom ${n}`);
    return n * 10;
  });
  assert.strictEqual(out.length, 5);
  assert.deepStrictEqual(out.map((r) => r.ok), [true, false, true, false, true]);
  assert.strictEqual(out[0].value, 10);
  assert.strictEqual(out[1].error.message, 'boom 2');
  assert.strictEqual(out[4].value, 50);
});

test('mapPool: liste vide et limite supérieure à la taille', async () => {
  assert.deepStrictEqual(await mapPool([], 8, async () => 1), []);
  const out = await mapPool([1, 2, 3], 99, async (n) => n);
  assert.deepStrictEqual(out.map((r) => r.value), [1, 2, 3]);
});

test('mapPool: entrée non-tableau traitée comme vide', async () => {
  assert.deepStrictEqual(await mapPool(null, 4, async () => 1), []);
  assert.deepStrictEqual(await mapPool(undefined, 4, async () => 1), []);
});

test('linkOrCopy: crée un lien physique et préserve le contenu', async () => {
  const dir = await tmpDir();
  try {
    const src = path.join(dir, 'a.js');
    const dest = path.join(dir, 'b.js');
    await fs.writeFile(src, 'contenu identique');
    const mode = await linkOrCopy(src, dest);
    assert.strictEqual(mode, 'link');
    assert.strictEqual(await fs.readFile(dest, 'utf8'), 'contenu identique');
    const [s, d] = await Promise.all([fs.stat(src), fs.stat(dest)]);
    assert.strictEqual(s.ino, d.ino, 'les deux chemins doivent partager l\'inode');
  } finally {
    await fs.remove(dir);
  }
});

test('linkOrCopy: destination existante lève EEXIST sans overwrite', async () => {
  const dir = await tmpDir();
  try {
    const src = path.join(dir, 'a.js');
    const dest = path.join(dir, 'b.js');
    await fs.writeFile(src, 'nouveau');
    await fs.writeFile(dest, 'ancien');
    await assert.rejects(() => linkOrCopy(src, dest), (e) => e.code === 'EEXIST');
    assert.strictEqual(await fs.readFile(dest, 'utf8'), 'ancien');
  } finally {
    await fs.remove(dir);
  }
});

test('linkOrCopy: overwrite remplace une destination existante', async () => {
  const dir = await tmpDir();
  try {
    const src = path.join(dir, 'a.js');
    const dest = path.join(dir, 'b.js');
    await fs.writeFile(src, 'nouveau contenu');
    await fs.writeFile(dest, 'ancien');
    await linkOrCopy(src, dest, { overwrite: true });
    assert.strictEqual(await fs.readFile(dest, 'utf8'), 'nouveau contenu');
  } finally {
    await fs.remove(dir);
  }
});

test('linkOrCopy: repli en copie si le lien est refusé (EXDEV)', async () => {
  const dir = await tmpDir();
  const original = fs.link;
  try {
    const src = path.join(dir, 'a.js');
    const dest = path.join(dir, 'b.js');
    await fs.writeFile(src, 'données');
    fs.link = async () => {
      const e = new Error('cross-device link not permitted');
      e.code = 'EXDEV';
      throw e;
    };
    const mode = await linkOrCopy(src, dest);
    assert.strictEqual(mode, 'copy');
    assert.strictEqual(await fs.readFile(dest, 'utf8'), 'données');
  } finally {
    fs.link = original;
    await fs.remove(dir);
  }
});

test('linkOrCopy: repli en copie sans écraser une destination existante', async () => {
  const dir = await tmpDir();
  const original = fs.link;
  try {
    const src = path.join(dir, 'a.js');
    const dest = path.join(dir, 'b.js');
    await fs.writeFile(src, 'nouveau');
    await fs.writeFile(dest, 'ancien');
    fs.link = async () => {
      const e = new Error('cross-device link not permitted');
      e.code = 'EXDEV';
      throw e;
    };
    await assert.rejects(() => linkOrCopy(src, dest), (e) => e.code === 'EEXIST');
    assert.strictEqual(await fs.readFile(dest, 'utf8'), 'ancien');
  } finally {
    fs.link = original;
    await fs.remove(dir);
  }
});

test('linkOrCopy: une source absente remonte l\'erreur', async () => {
  const dir = await tmpDir();
  try {
    const src = path.join(dir, 'absent.js');
    const dest = path.join(dir, 'b.js');
    await assert.rejects(() => linkOrCopy(src, dest), (e) => e.code === 'ENOENT');
    assert.strictEqual(await fs.pathExists(dest), false);
  } finally {
    await fs.remove(dir);
  }
});
