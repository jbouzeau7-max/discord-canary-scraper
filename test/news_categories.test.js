'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { CATEGORY, SOURCES, activeSources } = require('../src/news');

test('catégories actus : chaque catégorie a des sources, ids uniques, URLs https', () => {
  const ids = new Set();
  for (const src of SOURCES) {
    assert.ok(CATEGORY[src.cat], 'catégorie inconnue ' + src.cat);
    assert.ok(!ids.has(src.id), 'id dupliqué ' + src.id);
    ids.add(src.id);
    assert.match(src.url, /^https:\/\//);
  }
  for (const cat of Object.keys(CATEGORY)) {
    assert.ok(SOURCES.some((s) => s.cat === cat), 'aucune source pour ' + cat);
  }
  assert.ok(Object.keys(CATEGORY).length >= 17);
});

test('activeSources : vide = toutes, sinon filtre par catégorie', () => {
  assert.equal(activeSources(SOURCES, new Set()).length, SOURCES.length);
  const only = activeSources(SOURCES, new Set(['foot', 'gaming']));
  assert.ok(only.length > 0 && only.every((s) => s.cat === 'foot' || s.cat === 'gaming'));
});

test('régions du monde : sources et couleurs dédiées', () => {
  const regions = {
    europe: 0x3b82f6,
    ameriques: 0xf59e0b,
    asie: 0x14b8a6,
    afrique: 0xf97316,
    moyenorient: 0xeab308,
  };
  for (const [cat, color] of Object.entries(regions)) {
    assert.ok(CATEGORY[cat], 'catégorie manquante ' + cat);
    assert.equal(CATEGORY[cat].color, color);
    const sources = SOURCES.filter((s) => s.cat === cat);
    assert.ok(sources.length >= 3, cat + ' doit avoir au moins 3 sources');
    assert.ok(sources.some((s) => /bbci\.co\.uk/.test(s.url)), cat + ' : BBC régional');
    assert.ok(sources.some((s) => /theguardian\.com/.test(s.url)), cat + ' : Guardian régional');
    assert.ok(sources.some((s) => /news\.google\.com/.test(s.url)), cat + ' : Google News FR');
  }
});

test('monde : nouveaux domaines médias couverts', () => {
  const hosts = new Set(
    SOURCES.filter((s) => s.cat === 'monde').map((s) => {
      try { return new URL(s.url).hostname.replace(/^www\./, ''); } catch { return ''; }
    }),
  );
  for (const host of [
    'feeds.bbci.co.uk',
    'aljazeera.com',
    'france24.com',
    'lemonde.fr',
    'theguardian.com',
    'rss.dw.com',
    'euronews.com',
    'feeds.skynews.com',
    'cbsnews.com',
    'feeds.npr.org',
    'rss.nytimes.com',
    'courrierinternational.com',
    'lefigaro.fr',
    '20minutes.fr',
    'news.google.com',
  ]) {
    assert.ok(hosts.has(host), 'domaine manquant : ' + host);
  }
});

test('aucune source en double (même couple catégorie + URL)', () => {
  const seen = new Set();
  for (const s of SOURCES) {
    const key = s.cat + '|' + s.url;
    assert.ok(!seen.has(key), 'source dupliquée ' + key);
    seen.add(key);
  }
});

test('isPolitical : la blocklist stricte couvre aussi les régions', () => {
  const { isPolitical } = require('../src/news');
  for (const cat of ['europe', 'ameriques', 'asie', 'afrique', 'moyenorient']) {
    assert.equal(isPolitical('Le président annonce un accord', '', cat), true, cat);
    assert.equal(isPolitical('Des scientifiques découvrent une espèce', '', cat), false, cat);
  }
});
