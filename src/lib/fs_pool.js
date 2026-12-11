/**
 * Helpers d'I/O bornés partagés par l'archivage et la publication des chunks.
 *
 * L'archivage et la publication manipulaient ~7000 fichiers en série : chaque
 * `await` ajoutait une latence disque non recouvrée, ce qui représentait
 * ~11 s des ~23 s du run. Les mêmes opérations en pool borné (et en lien
 * physique quand c'est possible) tombent sous la seconde.
 *
 * Contraintes tenues ici :
 * - l'ordre des résultats suit l'ordre d'entrée (manifestes déterministes) ;
 * - une erreur sur un fichier n'annule pas les autres : elle est renvoyée dans
 *   son slot, l'appelant décide (un build partiellement archivé reste
 *   exploitable, on ne veut pas perdre les 7000 autres fichiers) ;
 * - la concurrence est bornée pour ne pas saturer les descripteurs de fichiers.
 */
const fs = require('fs-extra');

/** Concurrence I/O par défaut (alignée sur DOWNLOAD_CONCURRENCY). */
const DEFAULT_IO_CONCURRENCY = 32;

/**
 * Normalise une concurrence demandée (env ou option).
 * @param {unknown} value
 * @param {number} [fallback]
 * @returns {number} entier >= 1
 */
function normalizeConcurrency(value, fallback = DEFAULT_IO_CONCURRENCY) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.max(1, Math.floor(n));
}

/**
 * Applique `fn` à chaque élément avec une concurrence bornée.
 *
 * Ne rejette jamais pour une erreur d'un élément : le slot correspondant
 * contient `{ ok: false, error }`. Les résultats conservent l'ordre d'entrée.
 *
 * @template T, R
 * @param {T[]} items
 * @param {number} limit
 * @param {(item: T, index: number) => Promise<R>} fn
 * @returns {Promise<Array<{ok: true, value: R} | {ok: false, error: Error}>>}
 */
async function mapPool(items, limit, fn) {
  const list = Array.isArray(items) ? items : [];
  const out = new Array(list.length);
  if (!list.length) return out;

  const workers = Math.min(normalizeConcurrency(limit), list.length);
  let next = 0;

  async function worker() {
    for (;;) {
      const i = next++;
      if (i >= list.length) return;
      try {
        out[i] = { ok: true, value: await fn(list[i], i) };
      } catch (error) {
        out[i] = { ok: false, error };
      }
    }
  }

  await Promise.all(Array.from({ length: workers }, () => worker()));
  return out;
}

/**
 * Crée `dest` comme lien physique vers `src`, avec repli sur une copie.
 *
 * Les assets sont écrits par renommage atomique (`fs.move(part, fp)`) et ne
 * sont jamais modifiés sur place : un lien physique est donc un instantané
 * stable, et coûte ~20x moins cher qu'une copie de 166 Mo.
 *
 * Repli en copie si le système de fichiers refuse le lien (EXDEV : autre
 * partition, EPERM/EACCES : FS sans liens physiques, EMLINK : quota).
 *
 * Sans `overwrite`, une destination déjà présente lève `EEXIST` : c'est à
 * l'appelant de décider (skip, nom alternatif). C'est la sémantique attendue
 * par la publication des chunks, qui doit rester déterministe et ne jamais
 * écraser un contenu existant par surprise.
 *
 * @param {string} src
 * @param {string} dest
 * @param {{overwrite?: boolean}} [opts]
 * @returns {Promise<'link'|'copy'>} méthode réellement utilisée
 */
async function linkOrCopy(src, dest, opts = {}) {
  const overwrite = opts.overwrite === true;
  try {
    await fs.link(src, dest);
    return 'link';
  } catch (error) {
    if (error && error.code === 'EEXIST') {
      if (!overwrite) throw error;
      // Remplacement demandé : on retire la cible puis on relie à nouveau.
      await fs.remove(dest);
      try {
        await fs.link(src, dest);
        return 'link';
      } catch {
        await fs.copy(src, dest, { overwrite: true });
        return 'copy';
      }
    }
    if (!overwrite && (await fs.pathExists(dest))) {
      const exists = new Error(`dest already exists: ${dest}`);
      exists.code = 'EEXIST';
      throw exists;
    }
    // Pas de lien possible : copie classique (mêmes garanties de contenu).
    await fs.copy(src, dest, { overwrite: true });
    return 'copy';
  }
}

module.exports = {
  DEFAULT_IO_CONCURRENCY,
  mapPool,
  linkOrCopy,
  normalizeConcurrency,
};
