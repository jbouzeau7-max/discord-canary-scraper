'use strict';
/**
 * Analyse statique d'un exécutable Phoenix — sans désassembleur.
 *
 * Trois familles de mesures, toutes vérifiables et reproductibles d'un build à
 * l'autre :
 *
 *  1. Métadonnées de compilation que Rust laisse dans le binaire :
 *     `0.1.0-dev.20261209143904.g620dd162` (horodatage + commit) et la branche
 *     `release/phoenix_desktop`. Ce sont exactement les champs affichés par le
 *     client lui-même.
 *  2. Chemins de sources (`crates/<crate>/src/…rs`, `src/…rs`) : un indicateur
 *     direct de la surface de code, et la liste des crates internes.
 *  3. Table d'imports PE (Windows) : DLL et fonctions réellement liées.
 *
 * Tout est borné (longueur max de chaîne, nombre de chemins) pour qu'un binaire
 * de 500 Mo se lise en quelques secondes et ne puisse pas faire exploser la
 * mémoire d'un runner.
 */

const CHUNK = 32 * 1024 * 1024;
const OVERLAP = 512;
const MAX_PATH_LEN = 200;
const MAX_PATHS = 60_000;

/** Découpe un gros buffer en tranches ASCII pour éviter une chaîne de 500 Mo. */
function eachAsciiChunk(buf, fn) {
  for (let start = 0; start < buf.length; start += CHUNK) {
    const end = Math.min(buf.length, start + CHUNK + OVERLAP);
    fn(buf.toString('latin1', start, end), start);
  }
}

function isPathChar(code) {
  return (
    (code >= 0x30 && code <= 0x39) || // 0-9
    (code >= 0x41 && code <= 0x5a) || // A-Z
    (code >= 0x61 && code <= 0x7a) || // a-z
    code === 0x5f || code === 0x2e || code === 0x2d || code === 0x2f || code === 0x5c
  );
}

/**
 * Extrait les chemins de sources Rust distincts (`…/src/…/fichier.rs`).
 *
 * Un même fichier peut apparaître plusieurs fois dans le binaire, et une forme
 * longue (`src/misc/…/crates/http/src/client.rs`) contient la forme courte
 * (`crates/http/src/client.rs`). On scanne donc les départs de gauche à droite
 * et on ignore tout départ situé à l'intérieur d'un chemin déjà accepté :
 * chaque fichier n'est compté qu'une fois, sous sa forme la plus complète.
 */
function scanSourcePaths(buf, { maxPaths = MAX_PATHS } = {}) {
  const paths = new Set();
  if (!Buffer.isBuffer(buf) || !buf.length) return { count: 0, paths: [], crates: [] };

  const roots = ['crates/', 'crates\\', 'src/', 'src\\'];

  eachAsciiChunk(buf, (text) => {
    const starts = [];
    for (const prefix of roots) {
      let at = -1;
      while ((at = text.indexOf(prefix, at + 1)) >= 0) starts.push(at);
    }
    starts.sort((a, b) => a - b);

    let covered = -1;
    for (const at of starts) {
      if (at < covered) continue; // déjà contenu dans un chemin accepté
      let end = at + 5;
      const limit = Math.min(text.length, at + MAX_PATH_LEN);
      while (end < limit && isPathChar(text.charCodeAt(end))) end++;
      const raw = text.slice(at, end);
      if (raw.length <= 8 || !raw.endsWith('.rs')) continue;
      covered = end;
      paths.add(raw.replace(/\\/g, '/'));
      if (paths.size >= maxPaths) return;
    }
  });

  const crates = new Set();
  for (const p of paths) {
    const m = p.match(/(?:^|\/)crates\/([^/]+)\//);
    if (m) crates.add(m[1]);
  }
  return { count: paths.size, paths: [...paths], crates: [...crates].sort() };
}

/** Chaîne de version de développement + commit + branche. */
function findBuildInfo(buf) {
  const info = { devVersion: null, commit: null, branch: null, builtAt: null };
  if (!Buffer.isBuffer(buf) || !buf.length) return info;

  let devFound = false;
  let branchFound = false;
  eachAsciiChunk(buf, (text) => {
    if (!devFound) {
      const m = text.match(/0\.\d+\.\d+-dev\.(\d{14})\.g([0-9a-f]{6,40})/);
      if (m) {
        devFound = true;
        info.devVersion = m[0];
        info.commit = m[2];
        info.builtAt = isoFromStamp(m[1]);
      }
    }
    if (!branchFound) {
      const b = text.match(/release\/phoenix_[a-z][a-z_]*/);
      if (b) {
        branchFound = true;
        info.branch = b[0];
      }
    }
  });
  return info;
}

/** `20261209143904` → `2026-12-09T14:39:04Z` (UTC, comme le compilateur). */
function isoFromStamp(stamp) {
  const s = String(stamp || '');
  if (!/^\d{14}$/.test(s)) return null;
  const iso = `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T${s.slice(8, 10)}:${s.slice(10, 12)}:${s.slice(12, 14)}Z`;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : iso;
}

// — Imports PE —

function peHeaders(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 0x40) return null;
  if (buf.readUInt16LE(0) !== 0x5a4d) return null; // "MZ"
  const peOffset = buf.readUInt32LE(0x3c);
  if (peOffset + 24 > buf.length) return null;
  if (buf.toString('latin1', peOffset, peOffset + 4) !== 'PE\0\0') return null;

  const sectionCount = buf.readUInt16LE(peOffset + 6);
  const optionalSize = buf.readUInt16LE(peOffset + 20);
  const optional = peOffset + 24;
  const magic = buf.readUInt16LE(optional);
  const is64 = magic === 0x20b;
  if (!is64 && magic !== 0x10b) return null;

  const dataDir = optional + (is64 ? 112 : 96);
  if (dataDir + 16 > buf.length) return null;
  const importRva = buf.readUInt32LE(dataDir + 8);
  const importSize = buf.readUInt32LE(dataDir + 12);

  const sections = [];
  const table = optional + optionalSize;
  for (let i = 0; i < sectionCount; i++) {
    const at = table + i * 40;
    if (at + 40 > buf.length) break;
    sections.push({
      name: buf.toString('latin1', at, at + 8).replace(/\0+$/, ''),
      virtualAddress: buf.readUInt32LE(at + 12),
      virtualSize: buf.readUInt32LE(at + 8),
      rawSize: buf.readUInt32LE(at + 16),
      rawPointer: buf.readUInt32LE(at + 20),
    });
  }
  return { is64, importRva, importSize, sections };
}

function rvaToOffset(headers, rva) {
  for (const s of headers.sections) {
    const span = Math.max(s.virtualSize, s.rawSize);
    if (rva >= s.virtualAddress && rva < s.virtualAddress + span) {
      return s.rawPointer + (rva - s.virtualAddress);
    }
  }
  return -1;
}

/**
 * Table d'imports : DLL liées et nombre de fonctions importées.
 * @returns {{dllCount:number,functionCount:number,dlls:Array<{name:string,functions:number}>}|null}
 */
function peImports(buf) {
  const headers = peHeaders(buf);
  if (!headers || !headers.importRva) return null;
  const dlls = [];
  let functions = 0;
  const thunkSize = headers.is64 ? 8 : 4;
  const ordFlag = headers.is64 ? 1n << 63n : 1n << 31n;

  let descriptor = rvaToOffset(headers, headers.importRva);
  if (descriptor < 0) return null;

  for (let n = 0; n < 4096; n++, descriptor += 20) {
    if (descriptor + 20 > buf.length) break;
    const nameRva = buf.readUInt32LE(descriptor + 12);
    // OriginalFirstThunk, avec repli sur FirstThunk (certains linkers
    // laissent le premier à zéro).
    const thunkRva = buf.readUInt32LE(descriptor) || buf.readUInt32LE(descriptor + 16);
    if (!nameRva) break;

    const nameOffset = rvaToOffset(headers, nameRva);
    if (nameOffset < 0) break;
    let end = nameOffset;
    while (end < buf.length && buf[end] !== 0 && end - nameOffset < 256) end++;
    const name = buf.toString('latin1', nameOffset, end);

    let count = 0;
    const thunkOffset = thunkRva ? rvaToOffset(headers, thunkRva) : -1;
    if (thunkOffset >= 0) {
      for (let p = thunkOffset; p + thunkSize <= buf.length && count < 20_000; p += thunkSize) {
        const value = headers.is64 ? buf.readBigUInt64LE(p) : BigInt(buf.readUInt32LE(p));
        if (value === 0n) break;
        // Bits de poids fort = import par ordinal, pas une adresse de nom.
        void (value & ordFlag);
        count++;
      }
    }
    dlls.push({ name, functions: count });
    functions += count;
    if (dlls.length >= 512) break;
  }

  if (!dlls.length) return null;
  return { dllCount: dlls.length, functionCount: functions, dlls };
}

// — Chaînes du client —

const DATA_SECTIONS = new Set(['.rdata', '.data', '.rodata', '__DATA', '__cstring', '__const']);

/**
 * Compte les textes lisibles du client : chaînes brutes, routes littérales
 * (`/api/…`, `/channels/…`) et mentions d'expérimentation.
 *
 * Seules les sections de données sont lues (pas le code), sinon le bruit
 * d'instructions rendrait le comptage instable d'un build à l'autre.
 * @returns {{strings:number,routes:number,experiments:number}|null}
 */
function scanStrings(buf) {
  if (!Buffer.isBuffer(buf) || !buf.length) return null;
  const headers = peHeaders(buf);
  const ranges = [];
  if (headers && headers.sections.length) {
    for (const section of headers.sections) {
      if (!DATA_SECTIONS.has(section.name) || !section.rawSize) continue;
      ranges.push([section.rawPointer, Math.min(buf.length, section.rawPointer + section.rawSize)]);
    }
  }
  // ELF / Mach-O : pas de table de sections ici, on lit le fichier entier.
  if (!ranges.length) ranges.push([0, buf.length]);

  const seen = new Set();
  let routes = 0;
  let experiments = 0;
  // 6 caractères minimum : plus court, ce n'est que du bruit binaire.
  const run = /[\x20-\x7e]{6,}/g;
  for (const [start, end] of ranges) {
    for (let at = start; at < end; at += CHUNK) {
      const stop = Math.min(end, at + CHUNK + OVERLAP);
      const text = buf.toString('latin1', at, stop);
      run.lastIndex = 0;
      let match;
      while ((match = run.exec(text))) {
        const value = match[0];
        if (seen.has(value)) continue;
        seen.add(value);
        if (value[0] === '/' && value.indexOf('/', 1) > 0) routes++;
        if (value.toLowerCase().includes('experiment')) experiments++;
      }
    }
  }
  return seen.size ? { strings: seen.size, routes, experiments } : null;
}

/**
 * Analyse complète d'un exécutable.
 * @param {Buffer} buf
 */
function analyzeBinary(buf) {
  const build = findBuildInfo(buf);
  const sources = scanSourcePaths(buf);
  const pe = peImports(buf);
  const texts = scanStrings(buf);
  return {
    ...build,
    format: pe ? 'pe' : detectFormat(buf),
    sourcePaths: sources.count,
    crates: sources.crates.length,
    crateNames: sources.crates,
    strings: texts ? texts.strings : null,
    routes: texts ? texts.routes : null,
    experiments: texts ? texts.experiments : null,
    peImports: pe ? pe.functionCount : null,
    peDlls: pe ? pe.dllCount : null,
    // Les DLL les plus sollicitées : parlant pour un lecteur non technique.
    topDlls: pe
      ? pe.dlls
          .filter((d) => d.functions > 0)
          .sort((a, b) => b.functions - a.functions)
          .slice(0, 4)
          .map((d) => ({ name: d.name, functions: d.functions }))
      : null,
  };
}

function detectFormat(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) return 'unknown';
  if (buf.readUInt32BE(0) === 0x7f454c46) return 'elf';
  // PE : signature « MZ » puis « PE\0\0 » à l'offset pointé par e_lfanew.
  if (buf.length >= 0x40 && buf.readUInt16LE(0) === 0x5a4d) {
    const peOffset = buf.readUInt32LE(0x3c);
    if (peOffset + 4 <= buf.length && buf.toString('latin1', peOffset, peOffset + 4) === 'PE\0\0') return 'pe';
  }
  const magic = buf.readUInt32BE(0);
  if (magic === 0xfeedfacf || magic === 0xfeedface || magic === 0xcafebabe) return 'macho';
  return 'unknown';
}

module.exports = {
  analyzeBinary,
  findBuildInfo,
  scanSourcePaths,
  scanStrings,
  peImports,
  isoFromStamp,
  detectFormat,
};
