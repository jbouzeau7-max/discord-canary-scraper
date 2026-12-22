'use strict';
/**
 * Worker CORE persistant : analyse web.*.js (~14 Mo, 0,2 à 0,6 s de calcul)
 * hors du fil principal. Avant, ce calcul bloquait la boucle réseau : aucun
 * chunk n'avançait pendant ce temps, juste avant la notification Discord.
 *
 * Démarré à l'avance par le processus en attente (warmCoreWorker), il a déjà
 * chargé et compilé les extracteurs quand un build sort. Il ne décide de rien :
 * extract.js fusionne, et refait le calcul lui-même si le worker échoue.
 */
const { parentPort } = require('worker_threads');
const { extractRoutes, extractExperiments, extractDismissibleContent } = require('./extract');

parentPort.on('message', ({ id, bytes }) => {
  try {
    const content = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8');
    const routes = {};
    const experiments = new Map();
    const dismissible = {};
    extractRoutes(content, routes);
    extractExperiments(content, experiments);
    extractDismissibleContent(content, dismissible);
    parentPort.postMessage({ id, ok: true, routes, experiments, dismissible });
  } catch (e) {
    parentPort.postMessage({ id, ok: false, error: String((e && e.message) || e) });
  }
});
parentPort.postMessage({ ready: true });
