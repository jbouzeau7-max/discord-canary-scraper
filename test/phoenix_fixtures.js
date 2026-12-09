'use strict';
/**
 * Fabriques de données pour les tests Phoenix : archive tar, paquet Brotli et
 * exécutable PE minimal. Aucun fichier réel n'est nécessaire.
 */

const zlib = require('zlib');
const crypto = require('crypto');

function tarHeader({ name, size = 0, type = '0', prefix = '' }) {
  const header = Buffer.alloc(512);
  header.write(String(name).slice(0, 100), 0, 'utf8');
  header.write('0000644\0', 100, 'latin1');
  header.write('0000000\0', 108, 'latin1');
  header.write('0000000\0', 116, 'latin1');
  header.write(size.toString(8).padStart(11, '0') + '\0', 124, 'latin1');
  header.write('00000000000\0', 136, 'latin1');
  header.write('        ', 148, 'latin1'); // somme provisoire (espaces)
  header.write(type, 156, 'latin1');
  header.write('ustar\0', 257, 'latin1');
  header.write('00', 263, 'latin1');
  if (prefix) header.write(String(prefix).slice(0, 155), 345, 'utf8');
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += header[i];
  header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 'latin1');
  return header;
}

function padding(size) {
  const rem = size % 512;
  return rem ? Buffer.alloc(512 - rem) : Buffer.alloc(0);
}

/**
 * Construit une archive tar ustar.
 * @param {Array<{name:string,data?:Buffer|string,size?:number,type?:string,prefix?:string}>} files
 */
function buildTar(files) {
  const parts = [];
  for (const file of files) {
    const data = file.data == null ? Buffer.alloc(0) : Buffer.isBuffer(file.data) ? file.data : Buffer.from(file.data);
    const size = file.size == null ? data.length : file.size;
    parts.push(tarHeader({ name: file.name, size, type: file.type || '0', prefix: file.prefix || '' }));
    if (size) parts.push(data.subarray(0, size), padding(size));
  }
  parts.push(Buffer.alloc(1024));
  return Buffer.concat(parts);
}

function brotli(buf) {
  return zlib.brotliCompressSync(buf);
}

/**
 * PE32+ minimal avec une table d'imports.
 * @param {{strings?:string[], dlls?:Array<{name:string,functions:number}>}} options
 */
function buildPe({ strings = [], dlls = [{ name: 'KERNEL32.dll', functions: 3 }] } = {}) {
  const buf = Buffer.alloc(0x2000);
  buf.write('MZ', 0, 'latin1');
  buf.writeUInt32LE(0x80, 0x3c);

  const pe = 0x80;
  buf.write('PE\0\0', pe, 'latin1');
  buf.writeUInt16LE(0x8664, pe + 4); // machine x64
  buf.writeUInt16LE(1, pe + 6); // une section
  buf.writeUInt16LE(240, pe + 20); // taille de l'en-tête optionnel (PE32+)
  buf.writeUInt16LE(0x22, pe + 22);

  const optional = pe + 24;
  buf.writeUInt16LE(0x20b, optional); // PE32+
  const dataDir = optional + 112;
  buf.writeUInt32LE(0x1000, dataDir + 8); // RVA de la table d'imports
  buf.writeUInt32LE(40 * (dlls.length + 1), dataDir + 12);

  const section = optional + 240;
  buf.write('.rdata\0\0', section, 'latin1');
  buf.writeUInt32LE(0x1000, section + 8); // VirtualSize
  buf.writeUInt32LE(0x1000, section + 12); // VirtualAddress
  buf.writeUInt32LE(0x1000, section + 16); // SizeOfRawData
  buf.writeUInt32LE(0x400, section + 20); // PointerToRawData

  const rva = (addr) => 0x400 + (addr - 0x1000);
  let nameAddr = 0x1100;
  let thunkAddr = 0x1200;
  dlls.forEach((dll, i) => {
    const descriptor = rva(0x1000 + i * 20);
    buf.writeUInt32LE(nameAddr, descriptor + 12);
    buf.writeUInt32LE(thunkAddr, descriptor + 16);
    buf.write(dll.name, rva(nameAddr), 'latin1');
    nameAddr += dll.name.length + 1;
    for (let f = 0; f < dll.functions; f++) buf.writeBigUInt64LE(0x1000n + BigInt(f), rva(thunkAddr + f * 8));
    buf.writeBigUInt64LE(0n, rva(thunkAddr + dll.functions * 8));
    thunkAddr += (dll.functions + 1) * 8;
  });

  let cursor = 0x1600;
  for (const text of strings) {
    buf.write(text, rva(cursor), 'latin1');
    cursor += text.length + 1;
  }
  return buf;
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/** Manifeste Phoenix valide, avec deltas. */
function manifest(overrides = {}) {
  const full = {
    host_version: [2, 0, 101223],
    package_sha256: 'a'.repeat(64),
    package_size: 222187669,
    url: 'https://canary.dl2.discordapp.net/distro/phoenix/canary/win/x64/2.0.101223/full.distro',
    ...(overrides.full || {}),
  };
  const deltas = overrides.deltas || [
    {
      host_version: [2, 0, 101209],
      package_sha256: 'b'.repeat(64),
      package_size: 40951968,
      url: 'https://canary.dl2.discordapp.net/distro/phoenix/canary/win/x64/2.0.101223/from/2.0.101209',
    },
  ];
  const { full: _ignored, deltas: _ignoredDeltas, ...rest } = overrides;
  return {
    modules: {},
    required_modules: [],
    metadata_version: null,
    required_update: true,
    ...rest,
    full,
    deltas,
  };
}

module.exports = { buildTar, tarHeader, brotli, buildPe, sha256, manifest };
