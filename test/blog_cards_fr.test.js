'use strict';

/**
 * Cartes Blog / centre d'aide : en français comme les autres modules, dates
 * Discord (langue et fuseau du lecteur) et aucun libellé anglais résiduel.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildBlogComps, buildHelpComps, buildHealthComps, discordDate } = require('../src/blog_tracker');

const text = (comps) => comps.filter((c) => c && c.type === 10).map((c) => c.content).join('\n');
const buttons = (comps) => comps.filter((c) => c && c.type === 1).flatMap((r) => r.components);
const ENGLISH = /New Blog Post|Blog Post (Updated|Removed)|Help Center Article|Read article|Open article|Published|Updated|Blog Tracker|FAILED|unknown error| at \d\d:\d\d UTC/;

const entry = {
  title: 'Nouveautés de décembre',
  link: 'https://discord.com/blog/decembre',
  description: 'Toutes les nouveautés du mois.',
  pubDate: '2026-12-18T15:30:00Z',
  updatedAt: '2026-12-18T16:00:00Z',
  sectionName: 'Annonces',
};

test('discordDate : horodatage Discord absolu + relatif, null si invalide', () => {
  const unix = Math.floor(Date.parse('2026-12-18T15:30:00Z') / 1000);
  assert.equal(discordDate('2026-12-18T15:30:00Z'), `<t:${unix}:f> · <t:${unix}:R>`);
  assert.equal(discordDate('pas une date'), null);
  assert.equal(discordDate(null), null);
});

test('carte blog : titre, date Discord et bouton en français', () => {
  const comps = buildBlogComps(entry, 'added');
  const body = text(comps);
  assert.match(body, /^## Nouvel article de blog/);
  assert.match(body, /\[Nouveautés de décembre\]\(https:\/\/discord\.com\/blog\/decembre\)/);
  assert.match(body, /-# Publié <t:\d+:f> · <t:\d+:R>/);
  assert.deepEqual(buttons(comps).map((b) => b.label), ['Lire l’article']);
  assert.doesNotMatch(JSON.stringify(comps), ENGLISH);
});

test('carte blog modifiée / supprimée : libellés dédiés, pas de bouton si supprimé', () => {
  const updated = buildBlogComps({ ...entry, _changes: [{ kind: 'title', before: 'Ancien', after: 'Nouveau' }] }, 'updated');
  assert.match(text(updated), /## Article de blog modifié/);
  assert.match(text(updated), /\*\*Titre\*\* · ~~Ancien~~ → \*\*Nouveau\*\*/);
  assert.match(text(updated), /Blog Discord · mis à jour/);
  const removed = buildBlogComps(entry, 'removed');
  assert.match(text(removed), /## Article de blog supprimé/);
  assert.equal(buttons(removed).length, 0);
});

test('carte centre d’aide : section, date de mise à jour et pied en français', () => {
  const comps = buildHelpComps(entry, 'added', { label: 'Help Center' });
  const body = text(comps);
  assert.match(body, /^## Nouvel article du centre d’aide/);
  assert.match(body, /\*\*Section\*\* · Annonces/);
  assert.match(body, /\*\*Mis à jour\*\* · <t:\d+:f> · <t:\d+:R>/);
  assert.match(body, /-# Datamining · Centre d’aide · Help Center$/);
  assert.deepEqual(buttons(comps).map((b) => b.label), ['Ouvrir l’article']);
  assert.doesNotMatch(body.replace('Help Center', ''), ENGLISH);
});

test('alerte santé : échecs explicites en français', () => {
  const body = text(buildHealthComps([
    { label: 'Blog', ok: true },
    { label: 'Help Center', ok: false, rateLimited: true, error: 'HTTP 429' },
    { label: 'Dev', ok: false },
  ]));
  assert.match(body, /## Erreur du suivi Blog/);
  assert.match(body, /\*\*Blog\*\* · OK/);
  assert.match(body, /ÉCHEC \(limite de requêtes\) — HTTP 429/);
  assert.match(body, /\*\*Dev\*\* · ÉCHEC — erreur inconnue/);
});
