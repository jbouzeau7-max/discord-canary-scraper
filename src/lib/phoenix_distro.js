'use strict';
/**
 * Lecture des paquets de mise à jour Phoenix (Discord, client natif Rust).
 *
 * Un `full.distro` est UN SEUL flux Brotli qui, décompressé, donne une archive
 * tar (format ustar) : `delta_manifest.json`, un `discord-packaging.json`, puis
 * les fichiers installés (`files/DiscordCanary.exe`, DLL, modules…).
 *
 * Rien ici ne touche au disque : on décompresse en mémoire, on indexe les
 * en-têtes tar et on renvoie des vues (`Buffer.subarray`) sur les fichiers
 * demandés. Les gros paquets (~220 Mo compressés, ~670 Mo décompressés) sont
 * donc lus sans copie supplémentaire.
 *
 * Le parseur est volontairement tolérant : une entrée inconnue ou tronquée est
 * ignorée, jamais fatale — un build qui change de format ne doit pas casser
 * tout le suivi.
 */

const zlib = require('zlib');
const crypto = require('crypto');

const BLOCK = 512;
const MAX_TAR_BYTES = Number(process.env.PHOENIX_MAX_TAR_BYTES || 2_147_483_648); // 2 Gio

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/** Lit un nombre octal (ou base-256 GNU) dans un champ d'en-tête tar. */
function readNumber(buf, offset, length) {
  const first = buf[offset];
  if (first === 0) return 0;
  if (first & 0x80) {
    // base-256 (GNU) : gros fichiers > 8 Gio, en complément à deux.
    let value = 0;
    for (let i = offset + 1; i < offset + length; i++) value = value * 256 + buf[i];
    return value;
  }
  let end = offset;
  const limit = offset + length;
  while (end < limit && buf[end] !== 0 && buf[end] !== 0x20) end++;
  const text = buf.toString('latin1', offset, end).trim();
  return text ? parseInt(text, 8) || 0 : 0;
}

/** Nom d'une entrée : préfixe ustar (155 octets) + nom (100 octets). */
function readName(buf, headerOffset) {
  const name = buf.toString('utf8', headerOffset, headerOffset + 100).replace(/\0.*$/s, '');
  const prefix = buf.toString('utf8', headerOffset + 345, headerOffset + 345 + 155).replace(/\0.*$/s, '');
  if (!prefix) return name;
  return prefix.replace(/\/+$/, '') + '/' + name;
}

function isZeroBlock(buf, offset) {
  for (let i = 0; i < BLOCK; i++) if (buf[offset + i] !== 0) return false;
  return true;
}

function checksumOk(buf, offset) {
  const stored = readNumber(buf, offset + 148, 8);
  if (!stored) return true; // champ absent : on ne bloque pas
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) {
    const b = i >= 148 && i < 156 ? 0x20 : buf[offset + i];
    sum += b;
  }
  return sum === stored;
}

/** Analyse des enregistrements pax (« path=… ») d'une entrée type 'x'. */
function parsePax(data) {
  const out = {};
  let pos = 0;
  while (pos < data.length) {
    let space = data.indexOf(0x20, pos);
    if (space < 0) break;
    const len = Number(data.toString('latin1', pos, space));
    if (!Number.isFinite(len) || len <= 0) break;
    const record = data.toString('utf8', space + 1, pos + len - 1);
    const eq = record.indexOf('=');
    if (eq > 0) out[record.slice(0, eq)] = record.slice(eq + 1);
    pos += len;
  }
  return out;
}

/**
 * Indexe une archive tar déjà décompressée.
 * @param {Buffer} buf
 * @returns {{entries: Array<{name:string,size:number,type:string,offset:number}>, get:(name:string)=>Buffer|null, has:(name:string)=>boolean, names:()=>string[]}}
 */
function readTar(buf) {
  const entries = [];
  const index = new Map();
  let offset = 0;
  let pendingPath = null;
  let guard = 0;

  while (offset + BLOCK <= buf.length && guard++ < 200_000) {
    if (isZeroBlock(buf, offset)) {
      // Fin logique de l'archive. Les archives Discord laissent parfois des
      // blocs de bourrage : on s'arrête au premier bloc nul.
      break;
    }
    if (!checksumOk(buf, offset)) break;

    const rawName = readName(buf, offset);
    const size = readNumber(buf, offset + 124, 12);
    const type = String.fromCharCode(buf[offset + 156] || 0x30);
    const dataOffset = offset + BLOCK;
    if (!Number.isFinite(size) || size < 0 || dataOffset + size > buf.length) break;

    const name = pendingPath || rawName;
    pendingPath = null;

    if (type === 'L') {
      pendingPath = buf.toString('utf8', dataOffset, dataOffset + size).replace(/\0.*$/s, '');
    } else if (type === 'x') {
      const pax = parsePax(buf.subarray(dataOffset, dataOffset + size));
      if (pax.path) pendingPath = pax.path;
    } else if (type === '0' || type === '\0' || type === '7') {
      const entry = { name, size, type: 'file', offset: dataOffset };
      entries.push(entry);
      index.set(name, entry);
    }

    offset = dataOffset + Math.ceil(size / BLOCK) * BLOCK;
  }
  return { entries, index };
}

/**
 * Décompresse un `.distro` (Brotli) puis indexe le tar qu'il contient.
 * @param {Buffer} compressed
 */
function readDistro(compressed) {
  if (!Buffer.isBuffer(compressed) || !compressed.length) throw new Error('paquet vide');
  let tar;
  try {
    tar = zlib.brotliDecompressSync(compressed, { maxOutputLength: MAX_TAR_BYTES });
  } catch (e) {
    throw new Error('paquet illisible (brotli): ' + String((e && e.message) || e).slice(0, 80));
  }
  if (!Buffer.isBuffer(tar) || tar.length < BLOCK) throw new Error('paquet vide après décompression');
  const { entries, index } = readTar(tar);
  if (!entries.length) throw new Error('archive tar sans fichier');

  const api = {
    entries,
    names: () => entries.map((e) => e.name),
    has: (name) => index.has(name),
    get(name) {
      const entry = index.get(name);
      if (!entry) return null;
      return tar.subarray(entry.offset, entry.offset + entry.size);
    },
    /** Fichier le plus gros correspondant à un prédicat (l'exécutable). */
    largest(predicate) {
      let best = null;
      for (const e of entries) {
        if (!predicate(e.name)) continue;
        if (!best || e.size > best.size) best = e;
      }
      return best ? { name: best.name, size: best.size, data: api.get(best.name) } : null;
    },
    /** Le tar complet, pour les lecteurs qui veulent itérer eux-mêmes. */
    buffer: tar,
  };
  return api;
}

/** Lit le petit JSON `delta_manifest.json` d'un paquet indexé. */
function readDeltaManifest(distro) {
  const raw = distro.get('delta_manifest.json') || distro.get('files/delta_manifest.json');
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw.toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || !parsed.files) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** Lit `discord-packaging.json` (canal, exécutable principal, plateforme). */
function readPackaging(distro) {
  const raw = distro.get('files/discord-packaging.json') || distro.get('discord-packaging.json');
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw.toString('utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Résumé neutre d'un paquet : ce qu'on peut afficher sans analyser le binaire.
 * @param {ReturnType<typeof readDistro>} distro
 */
function describeDistro(distro) {
  const entries = distro.entries;
  let total = 0;
  for (const e of entries) total += e.size;
  const packaging = readPackaging(distro);
  const delta = readDeltaManifest(distro);
  return {
    fileCount: entries.length,
    installSize: total,
    files: entries.map((e) => ({ name: e.name, size: e.size })),
    runtimeExecutable: packaging && packaging.runtime_executable ? String(packaging.runtime_executable) : null,
    channel: packaging && packaging.channel ? String(packaging.channel) : null,
    deltaFiles: delta ? delta.files : null,
  };
}

module.exports = {
  readDistro,
  readTar,
  readDeltaManifest,
  readPackaging,
  describeDistro,
  sha256Hex,
  MAX_TAR_BYTES,
};
