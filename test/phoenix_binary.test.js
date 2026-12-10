'use strict';

/**
 * Analyse d'un exécutable Phoenix : chaînes de build, chemins de sources,
 * table d'imports PE et détection de format.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  analyzeBinary,
  findBuildInfo,
  scanSourcePaths,
  scanStrings,
  peImports,
  isoFromStamp,
  detectFormat,
} = require('../src/lib/phoenix_binary');
const { buildPe } = require('./phoenix_fixtures');

const DEV = '0.1.0-dev.20261209143904.g620dd162';

test('findBuildInfo lit la version de dev, le commit et la branche', () => {
  const buf = Buffer.from(`xx${DEV}\0yy release/phoenix_desktop\0`, 'latin1');
  const info = findBuildInfo(buf);
  assert.equal(info.devVersion, DEV);
  assert.equal(info.commit, '620dd162');
  assert.equal(info.branch, 'release/phoenix_desktop');
  assert.equal(info.builtAt, '2026-12-09T14:39:04Z');
});

test('findBuildInfo ne coupe pas la branche sur un chiffre voisin', () => {
  const buf = Buffer.from('release/phoenix_desktop0 et release/phoenix_chunk\0', 'latin1');
  assert.equal(findBuildInfo(buf).branch, 'release/phoenix_desktop');
});

test('findBuildInfo renvoie des champs nuls sans métadonnées', () => {
  assert.deepEqual(findBuildInfo(Buffer.from('rien ici')), {
    devVersion: null,
    commit: null,
    branch: null,
    builtAt: null,
  });
  assert.deepEqual(findBuildInfo(Buffer.alloc(0)).commit, null);
});

test('isoFromStamp valide le format et rejette le reste', () => {
  assert.equal(isoFromStamp('20261209143904'), '2026-12-09T14:39:04Z');
  assert.equal(isoFromStamp('2026120914390'), null);
  assert.equal(isoFromStamp('abcdefghijklmn'), null);
  assert.equal(isoFromStamp(null), null);
  assert.equal(isoFromStamp('20261399999999'), null);
});

test('scanSourcePaths déduplique et normalise les séparateurs', () => {
  const buf = Buffer.from('crates/http/src\\client.rs\0crates/http/src/client.rs\0src/app\\context.rs\0', 'latin1');
  const out = scanSourcePaths(buf);
  assert.equal(out.count, 2);
  assert.deepEqual(out.paths.sort(), ['crates/http/src/client.rs', 'src/app/context.rs']);
  assert.deepEqual(out.crates, ['http']);
});

test('scanSourcePaths ignore les chaînes qui ne finissent pas par .rs', () => {
  const buf = Buffer.from('crates/http/src/client.rss\0src/main.rs\0crates/\0src/', 'latin1');
  const out = scanSourcePaths(buf);
  assert.deepEqual(out.paths, ['src/main.rs']);
});

test('scanSourcePaths respecte la limite de chemins', () => {
  const parts = [];
  for (let i = 0; i < 50; i++) parts.push(`crates/c${i}/src/lib.rs\0`);
  const out = scanSourcePaths(Buffer.from(parts.join(''), 'latin1'), { maxPaths: 10 });
  assert.equal(out.count, 10);
});

test('scanSourcePaths accepte un buffer vide', () => {
  assert.deepEqual(scanSourcePaths(Buffer.alloc(0)), { count: 0, paths: [], crates: [] });
  assert.deepEqual(scanSourcePaths(null), { count: 0, paths: [], crates: [] });
});

test('peImports compte les DLL et leurs fonctions', () => {
  const pe = buildPe({
    dlls: [
      { name: 'KERNEL32.dll', functions: 3 },
      { name: 'USER32.dll', functions: 2 },
    ],
  });
  const imports = peImports(pe);
  assert.equal(imports.dllCount, 2);
  assert.equal(imports.functionCount, 5);
  assert.deepEqual(imports.dlls.map((d) => d.name), ['KERNEL32.dll', 'USER32.dll']);
});

test('peImports renvoie null sur un fichier qui n’est pas un PE', () => {
  assert.equal(peImports(Buffer.from('MZ trop court')), null);
  assert.equal(peImports(Buffer.alloc(1024)), null);
  assert.equal(peImports(null), null);
});

test('peImports résiste à un PE tronqué', () => {
  const pe = buildPe();
  assert.equal(peImports(pe.subarray(0, 0x90)), null);
  assert.doesNotThrow(() => peImports(pe.subarray(0, 0x500)));
});

test('detectFormat reconnaît PE, ELF et Mach-O', () => {
  const elf = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0, 0, 0, 0]);
  const macho = Buffer.from([0xfe, 0xed, 0xfa, 0xcf]);
  assert.equal(detectFormat(elf), 'elf');
  assert.equal(detectFormat(buildPe()), 'pe');
  assert.equal(detectFormat(macho), 'macho');
  assert.equal(detectFormat(Buffer.from('ABCD')), 'unknown');
  assert.equal(detectFormat(Buffer.alloc(0)), 'unknown');
});

test('scanStrings compte les textes, les routes et les expériences', () => {
  const buf = buildPe({
    strings: ['/api/v9/users/@me', '/channels/1/messages', 'hello world', '2025-08_experiment_x', 'court'],
  });
  const info = scanStrings(buf);
  assert.equal(info.routes, 2);
  assert.equal(info.experiments, 1);
  // Les cinq textes (sauf « court », trop bref) plus la DLL importée.
  assert.ok(info.strings >= 5, 'chaînes : ' + info.strings);
});

test('scanStrings ne compte chaque texte qu’une fois', () => {
  const once = scanStrings(buildPe({ strings: ['bonjour le monde'] }));
  const twice = scanStrings(buildPe({ strings: ['bonjour le monde', 'bonjour le monde'] }));
  assert.equal(once.strings, twice.strings);
});

test('scanStrings ignore le bruit trop court et les binaires vides', () => {
  assert.equal(scanStrings(Buffer.alloc(0)), null);
  const info = scanStrings(Buffer.from('ab\0cd\0abcdef\0', 'latin1'));
  assert.equal(info.strings, 1);
});

test('scanStrings lit aussi un binaire sans en-tête PE', () => {
  const buf = Buffer.from('\0/api/v9/users\0', 'latin1');
  const info = scanStrings(buf);
  assert.equal(info.routes, 1);
});

test('analyzeBinary expose les textes du client', () => {
  const info = analyzeBinary(buildPe({ strings: ['/api/v9/users', 'paramètres du compte'] }));
  assert.equal(info.routes, 1);
  assert.equal(info.experiments, 0);
  assert.ok(info.strings > 0);
});

test('analyzeBinary combine métadonnées, sources et imports', () => {
  const pe = buildPe({
    strings: [DEV, 'release/phoenix_desktop', 'crates/api/src/lib.rs', 'crates/task/src/rt.rs'],
    dlls: [{ name: 'KERNEL32.dll', functions: 7 }],
  });
  const result = analyzeBinary(pe);
  assert.equal(result.format, 'pe');
  assert.equal(result.commit, '620dd162');
  assert.equal(result.branch, 'release/phoenix_desktop');
  assert.equal(result.sourcePaths, 2);
  assert.equal(result.crates, 2);
  assert.deepEqual(result.crateNames, ['api', 'task']);
  assert.equal(result.peImports, 7);
  assert.equal(result.peDlls, 1);
});

test('analyzeBinary reste utilisable sur un binaire non-PE', () => {
  const elf = Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46]), Buffer.from(`\0${DEV}\0`, 'latin1')]);
  const result = analyzeBinary(elf);
  assert.equal(result.format, 'elf');
  assert.equal(result.peImports, null);
  assert.equal(result.commit, '620dd162');
});
