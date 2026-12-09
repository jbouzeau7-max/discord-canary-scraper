'use strict';

/**
 * Lecture des paquets Phoenix : archive tar, conteneur Brotli, manifeste de
 * delta et description du contenu.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  readTar,
  readDistro,
  readDeltaManifest,
  readPackaging,
  describeDistro,
  sha256Hex,
} = require('../src/lib/phoenix_distro');
const { buildTar, brotli, sha256 } = require('./phoenix_fixtures');

test('readTar indexe les fichiers et leurs contenus', () => {
  const tar = buildTar([
    { name: 'delta_manifest.json', data: '{"files":{}}' },
    { name: 'files/a.exe', data: Buffer.from('A'.repeat(1000)) },
  ]);
  const { entries, index } = readTar(tar);
  assert.equal(entries.length, 2);
  assert.equal(index.get('files/a.exe').size, 1000);
  assert.equal(tar.toString('latin1', index.get('files/a.exe').offset, index.get('files/a.exe').offset + 3), 'AAA');
});

test('readTar gère le préfixe ustar des chemins longs', () => {
  const tar = buildTar([{ name: 'DiscordCanary.exe', prefix: 'files', data: 'x' }]);
  const { entries } = readTar(tar);
  assert.equal(entries[0].name, 'files/DiscordCanary.exe');
});

test('readTar suit un nom long GNU (type L)', () => {
  const long = 'files/' + 'a'.repeat(120) + '.dll';
  const tar = buildTar([
    { name: '././@LongLink', data: long + '\0', type: 'L' },
    { name: 'files/short.dll', data: 'x' },
  ]);
  const { entries } = readTar(tar);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].name, long);
});

test('readTar applique un chemin pax (type x)', () => {
  const record = 'path=files/pax.exe';
  let len = record.length + 3;
  while (String(len).length + record.length + 2 !== len) len = String(len).length + record.length + 2;
  const body = `${len} ${record}\n`;
  const tar = buildTar([
    { name: 'PaxHeader', data: body, type: 'x' },
    { name: 'files/original.exe', data: 'x' },
  ]);
  const { entries } = readTar(tar);
  assert.equal(entries[0].name, 'files/pax.exe');
});

test('readTar s’arrête proprement sur une taille aberrante', () => {
  const tar = buildTar([{ name: 'files/ok.bin', data: 'ok' }]);
  const bad = Buffer.from(tar);
  bad.write('77777777777\0'.slice(0, 12), 124, 'latin1');
  const { entries } = readTar(bad);
  assert.equal(entries.length, 0);
});

test('readTar ignore les blocs vides et les types inconnus', () => {
  const tar = buildTar([
    { name: 'dossier/', type: '5', data: '' },
    { name: 'files/a.bin', data: 'abc' },
  ]);
  const { entries } = readTar(tar);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].name, 'files/a.bin');
});

test('readDistro décompresse un paquet Brotli et expose has/get/largest', () => {
  const tar = buildTar([
    { name: 'files/small.dll', data: Buffer.alloc(10) },
    { name: 'files/big.exe', data: Buffer.alloc(500) },
  ]);
  const distro = readDistro(brotli(tar));
  assert.equal(distro.entries.length, 2);
  assert.ok(distro.has('files/big.exe'));
  assert.equal(distro.get('files/big.exe').length, 500);
  assert.equal(distro.get('absent'), null);
  assert.equal(distro.largest((n) => n.endsWith('.exe')).name, 'files/big.exe');
  assert.equal(distro.largest((n) => n.endsWith('.zip')), null);
});

test('readDistro rejette un paquet vide ou illisible', () => {
  assert.throws(() => readDistro(Buffer.alloc(0)), /vide/);
  assert.throws(() => readDistro(Buffer.from('pas du brotli')), /illisible/);
});

test('readDeltaManifest normalise le JSON et tolère le bruit', () => {
  const tar = buildTar([
    { name: 'delta_manifest.json', data: JSON.stringify({ manifest_version: 1, files: { 'a.exe': { New: { Sha256: 'ABC' } } } }) },
  ]);
  const distro = readDistro(brotli(tar));
  const delta = readDeltaManifest(distro);
  assert.equal(delta.files['a.exe'].New.Sha256, 'ABC');

  const garbage = readDistro(brotli(buildTar([{ name: 'delta_manifest.json', data: 'not json' }])));
  assert.equal(readDeltaManifest(garbage), null);
  assert.equal(readDeltaManifest(readDistro(brotli(buildTar([{ name: 'autre.txt', data: 'x' }])))), null);
});

test('readPackaging lit le manifeste de packaging', () => {
  const tar = buildTar([
    {
      name: 'files/discord-packaging.json',
      data: JSON.stringify({ channel: 'canary', runtime_executable: 'DiscordCanary.exe', platform: 'win' }),
    },
  ]);
  const packaging = readPackaging(readDistro(brotli(tar)));
  assert.equal(packaging.channel, 'canary');
  assert.equal(packaging.runtime_executable, 'DiscordCanary.exe');
});

test('describeDistro resume fichiers, taille et canal', () => {
  const packaging = JSON.stringify({ channel: 'canary', runtime_executable: 'DiscordCanary.exe' });
  const tar = buildTar([
    { name: 'files/discord-packaging.json', data: packaging },
    { name: 'files/DiscordCanary.exe', data: Buffer.alloc(1000) },
    { name: 'files/lib.dll', data: Buffer.alloc(24) },
  ]);
  const summary = describeDistro(readDistro(brotli(tar)));
  assert.equal(summary.fileCount, 3);
  assert.equal(summary.installSize, 1000 + 24 + packaging.length);
  assert.equal(summary.channel, 'canary');
  assert.equal(summary.runtimeExecutable, 'DiscordCanary.exe');
  assert.equal(summary.files.length, 3);
});

test('sha256Hex correspond au digest attendu', () => {
  assert.equal(sha256Hex(Buffer.from('abc')), sha256(Buffer.from('abc')));
});
