'use strict';

/**
 * Cartes « Statut Discord » : surtitres sans répétition, maintenance accordée
 * au féminin, source affichée de la même façon sur toutes les cartes.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildCard, MAINTENANCE_STATUS } = require('../src/discord_status');

const texts = (cards) => cards[0].components.filter((c) => c.type === 10).map((c) => c.content);
const eyebrow = (cards) => texts(cards)[0];

const incident = (status) => ({
  id: 'i', name: 'Latence API', status, impact: 'major', shortlink: null,
  startedAt: Date.parse('2026-12-18T10:00:00Z'), updates: [], components: ['API'],
});

test('incident résolu : « INCIDENT RÉSOLU » une seule fois', () => {
  const cards = buildCard({ kind: 'incident-resolved', incident: incident('resolved') });
  assert.equal(eyebrow(cards), '-# STATUT DISCORD · INCIDENT RÉSOLU');
  assert.equal((JSON.stringify(cards).match(/RÉSOLU/g) || []).length, 1);
});

test('incident en cours : le statut n’est plus précédé de « EN COURS »', () => {
  const cards = buildCard({ kind: 'incident-new', incident: incident('investigating') });
  assert.equal(eyebrow(cards), '-# STATUT DISCORD · INCIDENT · EN COURS D’INVESTIGATION');
  const update = buildCard({ kind: 'incident-update', incident: incident('monitoring') });
  assert.equal(eyebrow(update), '-# STATUT DISCORD · INCIDENT · SOUS SURVEILLANCE');
});

test('maintenance : libellés accordés au féminin et phrase complète', () => {
  assert.deepEqual(MAINTENANCE_STATUS, { scheduled: 'Planifiée', in_progress: 'En cours', verifying: 'En vérification', completed: 'Terminée' });
  const m = (status) => ({ id: 'm', name: 'Migration', status, shortlink: null, scheduledFor: Date.parse('2026-12-18T10:00:00Z'), scheduledUntil: null });
  const done = buildCard({ kind: 'maintenance', maintenance: m('completed'), from: 'in_progress', to: 'completed' });
  assert.equal(eyebrow(done), '-# STATUT DISCORD · MAINTENANCE · TERMINÉE');
  assert.ok(texts(done).includes('> La maintenance est terminée.'));
  const running = buildCard({ kind: 'maintenance', maintenance: m('in_progress'), from: 'scheduled', to: 'in_progress' });
  assert.ok(texts(running).includes('> La maintenance est en cours.'));
  const unknown = buildCard({ kind: 'maintenance', maintenance: m('paused'), from: 'in_progress', to: 'paused' });
  assert.ok(texts(unknown).includes('> Statut de la maintenance : paused.'));
});

test('source « via discordstatus.com » identique sur les cartes statut, composant et maintenance', () => {
  const component = buildCard({ kind: 'component', component: { id: 'api', name: 'API' }, from: 'operational', to: 'major_outage' });
  const maintenance = buildCard({ kind: 'maintenance', maintenance: { id: 'm', name: 'M', status: 'scheduled', shortlink: null, scheduledFor: null, scheduledUntil: null }, from: null, to: 'scheduled' });
  for (const cards of [component, maintenance]) {
    assert.match(texts(cards).at(-1), /^-# Mis à jour <t:\d+:R> · via discordstatus\.com$/);
  }
});
