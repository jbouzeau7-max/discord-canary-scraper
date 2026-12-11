/**
 * Archive downloaded Discord assets per build number.
 * - builds/{build}/manifest.json  (always)
 * - builds/{build}/web.*.js       (main bundle, committed to git)
 * - builds/{build}/files/*        (all chunks on disk for zip/release)
 *
 * Env:
 *   ARCHIVE_CHUNKS=1          enable (default 1)
 *   ARCHIVE_KEEP_BUILDS=8     how many build folders to keep in repo
 *   ARCHIVE_COPY_ALL=1        copy every JS into builds/{bn}/files/
 */
const fs = require('fs-extra');
const { envNumber } = require('./utils');
const { writeJsonAtomic } = require('./atomic');
const {
  DEFAULT_IO_CONCURRENCY,
  mapPool,
  linkOrCopy,
  normalizeConcurrency,
} = require('./fs_pool');
const path = require('path');

const ENABLED = process.env.ARCHIVE_CHUNKS !== '0';
const KEEP = envNumber('ARCHIVE_KEEP_BUILDS', 8, { min: 2, int: true });
const COPY_ALL = process.env.ARCHIVE_COPY_ALL !== '0';
// Archivage de ~7000 fichiers : en série c'était ~6-7 s par run.
const IO_CONCURRENCY = () =>
  normalizeConcurrency(process.env.ARCHIVE_IO_CONCURRENCY, DEFAULT_IO_CONCURRENCY);

async function archiveBuildChunks({ build, assetsDir, buildsDir }) {
  if (!ENABLED) {
    console.log('ARCHIVE_CHUNKS=0 — skip');
    return null;
  }
  if (!build || !build.buildNumber || build.buildNumber === 'unknown') {
    console.warn('archive: no build number');
    return null;
  }

  const bn = String(build.buildNumber);
  const outDir = path.join(buildsDir, bn);
  const filesDir = path.join(outDir, 'files');
  await fs.ensureDir(outDir);
  if (COPY_ALL) await fs.ensureDir(filesDir);

  // assetsDir absent (run sans téléchargement) : ne pas faire échouer tout le
  // scrape sur un ENOENT, il n'y a simplement rien à archiver.
  let entries;
  try {
    entries = await fs.readdir(assetsDir);
  } catch (e) {
    if (e && e.code === 'ENOENT') {
      console.warn('archive: assets dir missing', assetsDir);
      return null;
    }
    throw e;
  }
  const names = entries.filter(
    (f) => f.endsWith('.js') || f.endsWith('.css'),
  );

  // Les copies sont indépendantes : un pool borné recouvre les latences disque
  // au lieu de les additionner. Un fichier en échec n'interrompt pas les
  // autres (on garde un manifeste complet, avec `archived` absent si besoin).
  let copyFailures = 0;
  const noteCopyFailure = (label, name, e) => {
    if (copyFailures >= 5) return;
    copyFailures++;
    console.warn(label, name, e.message);
  };

  const results = await mapPool(names, IO_CONCURRENCY(), async (name) => {
    const src = path.join(assetsDir, name);
    let st;
    try {
      st = await fs.stat(src);
    } catch {
      return null;
    }
    if (!st.size) return null;

    const entry = {
      name,
      size: st.size,
      url: `https://canary.discord.com/assets/${name}`,
      kind: /^web\./i.test(name)
        ? 'web'
        : name.endsWith('.css')
          ? 'css'
          : 'chunk',
    };

    // Always keep web.* next to manifest (for git)
    if (entry.kind === 'web') {
      try {
        await linkOrCopy(src, path.join(outDir, name), { overwrite: true });
        entry.archived = true;
      } catch (e) {
        noteCopyFailure('copy web fail', name, e);
      }
    } else if (COPY_ALL) {
      const dest = path.join(filesDir, name);
      try {
        // skip if already same size
        let sameSize = false;
        try {
          sameSize = (await fs.stat(dest)).size === st.size;
        } catch {
          sameSize = false;
        }
        if (!sameSize) await linkOrCopy(src, dest, { overwrite: true });
        entry.archived = true;
      } catch (e) {
        noteCopyFailure('copy fail', name, e);
      }
    }

    return entry;
  });

  const files = [];
  let totalBytes = 0;
  let copied = 0;
  for (const r of results) {
    if (!r.ok) continue; // stat impossible : fichier disparu, on l'ignore
    if (!r.value) continue; // taille nulle
    files.push(r.value);
    totalBytes += r.value.size;
    if (r.value.archived) copied++;
  }

  files.sort((a, b) => a.name.localeCompare(b.name));

  const manifest = {
    buildNumber: bn,
    versionHash: build.versionHash || null,
    releaseChannel: build.releaseChannel || 'canary',
    scrapedAt: build.scrapedAt || new Date().toISOString(),
    archivedAt: new Date().toISOString(),
    fileCount: files.length,
    totalBytes,
    totalMB: Math.round((totalBytes / 1024 / 1024) * 100) / 100,
    web: files.filter((f) => f.kind === 'web').map((f) => f.name),
    files,
  };

  await writeJsonAtomic(path.join(outDir, 'manifest.json'), manifest, 2);

  // Latest pointer
  await writeJsonAtomic(
    path.join(buildsDir, 'latest.json'),
    {
      buildNumber: bn,
      versionHash: build.versionHash || null,
      path: `builds/${bn}`,
      fileCount: files.length,
      totalMB: manifest.totalMB,
      updatedAt: manifest.archivedAt,
    },
    2,
  );

  console.log('Archived build', bn, {
    files: files.length,
    copied,
    totalMB: manifest.totalMB,
    out: outDir,
  });

  await pruneOldBuilds(buildsDir, KEEP);
  return manifest;
}

async function pruneOldBuilds(buildsDir, keep) {
  let entries;
  try {
    entries = await fs.readdir(buildsDir);
  } catch (e) {
    if (e && e.code === 'ENOENT') return;
    throw e;
  }
  const dirs = [];
  for (const name of entries) {
    if (!/^\d+$/.test(name)) continue;
    const p = path.join(buildsDir, name);
    // Un dossier supprimé entre readdir et stat ne doit pas casser la purge.
    let st;
    try {
      st = await fs.stat(p);
    } catch {
      continue;
    }
    if (st.isDirectory()) dirs.push({ name, n: Number(name) });
  }
  dirs.sort((a, b) => b.n - a.n);
  const drop = dirs.slice(keep);
  for (const d of drop) {
    try {
      await fs.remove(path.join(buildsDir, d.name));
      console.log('Pruned old build archive', d.name);
    } catch (e) {
      console.warn('prune fail', d.name, e.message);
    }
  }
}

/** Write a marker file listing zip path for the workflow */
async function writeZipHint(buildsDir, buildNumber, manifest) {
  await writeJsonAtomic(
    path.join(buildsDir, 'zip-hint.json'),
    {
      buildNumber: String(buildNumber),
      folder: `builds/${buildNumber}`,
      filesDir: `builds/${buildNumber}/files`,
      manifest: `builds/${buildNumber}/manifest.json`,
      totalMB: manifest && manifest.totalMB,
      fileCount: manifest && manifest.fileCount,
    },
    2,
  );
}

module.exports = {
  archiveBuildChunks,
  writeZipHint,
  pruneOldBuilds,
};
