'use strict';
/**
 * Worker : parse les chunks de locale en-US dès leur téléchargement, pendant
 * que les ~7 000 chunks continuent d'arriver (mesuré en production : ~0,8 s de
 * parsing qui s'exécutait en série APRÈS la fin de tous les téléchargements).
 * Un résultat par fichier, dans l'ordre reçu : extract.js applique
 * Object.assign dans le même ordre que le chemin séquentiel.
 */
const { parentPort, workerData } = require('worker_threads');
const fs = require('fs');
const path = require('path');
const { extractLocaleStrings } = require('./extract');

const dir = String(workerData?.dir || '');
const names = Array.isArray(workerData?.names) ? workerData.names : [];
const perFile = [];
let failed = null;
for (const name of names) {
  try {
    const content = fs.readFileSync(path.join(dir, name), 'utf8');
    const strings = {};
    if (!extractLocaleStrings(content, strings)) throw new Error('invalid or unsupported locale payload');
    perFile.push({ name, strings });
  } catch (e) {
    failed = { name, error: String((e && e.message) || e) };
    break;
  }
}
parentPort.postMessage(failed ? { ok: false, ...failed } : { ok: true, perFile });
