'use strict';
/**
 * world-updates : qualité des actus retenues (médias, rubriques, sport
 * amateur, faits divers), mémoire inter-runs, classement par couverture,
 * langue et bouton « Lire en français », et run complet de bout en bout.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const news = require('../src/news');

const gn = (cat, title, publisher) => ({ cat, title, sourceName: 'Google News', publisher });
const direct = (cat, title, sourceName = 'France 24') => ({ cat, title, sourceName, publisher: '' });

test('Google News : seuls les médias nationaux ou spécialisés reconnus passent', () => {
  for (const pub of ['Le Monde.fr', 'L’Équipe', "L'Équipe", 'franceinfo', 'Numerama', 'JeuxVideo.com', 'www.01net.com', 'Les Echos', 'BFMTV']) {
    assert.equal(news.qualityReject(gn('monde', 'Séisme de magnitude 7 au large du Japon', pub)), null, pub);
  }
  for (const pub of ['Ouest-France', 'Le Dauphiné Libéré', 'maville.com', 'Actu.fr', 'La Provence', 'Facebook', 'KarloBag.eu', '']) {
    assert.equal(news.qualityReject(gn('monde', 'Séisme de magnitude 7 au large du Japon', pub)), 'média non retenu', pub);
  }
  assert.equal(news.publisherKey('www.Le-Figaro.fr'), 'lefigaro');
});

test('Google News : le titre doit parler du sujet de la catégorie', () => {
  assert.equal(news.qualityReject(gn('ia', 'Noël : l’enseigne JouéClub alerte les parents', 'Les Echos')), 'hors sujet');
  assert.equal(news.qualityReject(gn('ia', 'OpenAI dévoile un nouveau modèle de ChatGPT', 'Les Echos')), null);
  assert.equal(news.qualityReject(gn('spotify', 'Deezer augmente ses prix', 'Numerama')), 'hors sujet');
  assert.equal(news.qualityReject(gn('auto', 'Renault dévoile la nouvelle Twingo électrique', 'Caradisiac')), null);
  // Les flux directs (rubrique dédiée) ne sont pas soumis à ce filtre.
  assert.equal(news.qualityReject(direct('ia', 'Fujifilm et la photo de demain', 'TechCrunch')), null);
});

test('rubriques sans valeur d’info : vidéo, photo, podcast, guides, listes, promos', () => {
  const cases = [
    ['social', 'Photo : réseaux sociaux', 'rubrique'],
    ['foot', 'VIDÉO. "Je crois que je n’ai jamais vu ça"', 'rubrique'],
    ['social', '[Podcasts] L’œil des réseaux sociaux - 19/12', 'rubrique'],
    ['gaming', 'GTA 6 – comment débloquer (et réussir) l’événement SAW', 'guide'],
    ['spotify', 'How to Set a Sleep Timer on Spotify', 'guide'],
    ['tech', 'Idées cadeaux de Noël : les 8 meilleurs accessoires iPhone', 'liste/cadeaux'],
    ['cinema', 'Noté 4,3/5 par les spectateurs : ce chef-d’œuvre est sur Netflix', 'liste/cadeaux'],
    ['cinema', 'Numéro 3 sur Netflix, cette série policière cartonne', 'accroche streaming'],
    ['tech', 'Ce forfait mobile 350 Go est à seulement 16 € par mois', 'promo/guide'],
    ['tech', 'Christmas Apple deals: AirPods, MacBook Air', 'promo/guide'],
    ['spotify', 'Comparer Spotify à Deezer, Apple Music et Qobuz', 'promo/guide'],
    ['foot', 'À quelle heure et sur quelle chaîne voir Milizac - PSG', 'promo/guide'],
    ['foot', 'Premier League Classement : Football Scores, Résultats & Calendrier', 'classement/résultats'],
    ['foot', 'Haaland denied penalty but Man City still lead Hull LIVE!', 'match en direct'],
    ['foot', 'Suivez Manchester City - Hull City En direct', 'match en direct'],
    ['science', 'APOD: 2026 December 19 – Pinhole Panorama', 'photo du jour'],
  ];
  for (const [cat, title, why] of cases) assert.equal(news.qualityReject(direct(cat, title)), why, title);
});

test('sport amateur et faits divers routiers écartés, vraies actus gardées', () => {
  assert.equal(news.qualityReject(direct('foot', 'Football. Régional 1 : l’AS Cherbourg cale encore')), 'sport amateur');
  assert.equal(news.qualityReject(direct('foot', 'L’US Plouigneau compte sur la Coupe de Bretagne')), 'sport amateur');
  assert.equal(news.qualityReject(direct('auto', 'Le Gosier : deux blessés graves dans un accident entre une voiture et un deux-roues')), 'fait divers');
  assert.equal(news.qualityReject(gn('tennis', 'Montluel. RCM Tennis : Michel Damiron à la tête du club', 'L\'Équipe')), 'presse locale');
  for (const [cat, title] of [
    ['foot', 'Le PSG s’impose à Monaco et reprend la tête de la Ligue 1'],
    ['monde', 'Mobilisation : comment les réseaux sociaux ont nourri l’appel'],
    ['monde', 'Comparer les systèmes de santé européens'],
    ['tech', 'Apple dévoile l’iPhone 18 Pro'],
    ['auto', 'Tesla dévoile un nouveau Model Y'],
  ]) assert.equal(news.qualityReject(direct(cat, title)), null, title);
});

test('politique : les marqueurs électoraux et diplomatiques sont écartés du monde', () => {
  assert.equal(news.isPolitical('La coalition au pouvoir perd un sondage clé', '', 'monde'), true);
  assert.equal(news.isPolitical('Sanctions : l’ambassadeur convoqué', '', 'europe'), true);
  assert.equal(news.isPolitical('Séisme au Japon : alerte au tsunami levée', '', 'monde'), false);
  // hors monde, « sanctions » reste du sport
  assert.equal(news.isPolitical('L’UEFA annonce des sanctions contre le club', '', 'foot'), false);
});

test('mémoire inter-runs : la même info reprise plus tard par un autre média est reconnue', () => {
  const now = Date.now();
  const sent = news.storyRecord({ title: 'Powerful earthquake strikes off the coast of Japan, tsunami warning issued', cat: 'monde' }, now - 3600e3);
  const recent = news.recentStories([sent, { w: ['old'], at: now - 40 * 3600e3 }], now);
  assert.equal(recent.length, 1, 'les envois de plus de 36 h sont oubliés');
  assert.ok(news.findRecentStory({ title: 'Tsunami warning issued after powerful earthquake strikes off Japan coast' }, recent));
  assert.equal(news.findRecentStory({ title: 'Champions League draw: Real Madrid face Bayern Munich' }, recent), null);
});

test('couverture : nombre de médias, ordre urgences > reprises > récence', () => {
  const t0 = Date.now();
  const a = { title: 'Earthquake of magnitude 7.4 strikes Japan coast, tsunami warning', sourceName: 'BBC News', date: t0 - 600e3 };
  const b = { title: 'Local festival opens in Lyon with record crowds', sourceName: 'France 24', date: t0 };
  const pool = [
    a, b,
    { title: 'Magnitude 7.4 earthquake strikes Japan coast, tsunami warning issued', sourceName: 'The Guardian' },
    { title: 'Japan coast hit by magnitude 7.4 earthquake, tsunami warning', sourceName: 'Al Jazeera' },
    { title: 'Earthquake magnitude 7.4 Japan coast tsunami warning', sourceName: 'Google News', publisher: 'Reuters' },
  ];
  news.annotateCoverage([a, b], pool);
  assert.equal(a.coverage, 4);
  assert.deepEqual(a.alsoBy.sort(), ['Al Jazeera', 'Reuters', 'The Guardian']);
  assert.equal(b.coverage, 1);
  assert.deepEqual(news.rankItems([b, a]).map((x) => x.sourceName), ['BBC News', 'France 24']);
  const urgent = { ...b, breaking: true };
  assert.equal(news.rankItems([a, urgent])[0], urgent);
});

test('langue : article anglais → mention et bouton « Lire en français »', () => {
  const now = Date.now();
  const src = { id: 'bbc-world', cat: 'monde', name: 'BBC News' };
  const it = news.buildItem({ title: 'Families shelter in metro as drones hit Kyiv', link: 'https://www.bbc.com/news/a1', dateRaw: new Date(now).toISOString(), desc: 'Officials said power was cut.' }, src, now);
  assert.equal(it.lang, 'en');
  const cards = news.buildComponents({ ...it, alsoBy: ['The Guardian', 'France 24'], coverage: 3 });
  const text = cards[0].components.filter((c) => c.type === 10).map((c) => c.content).join('\n');
  assert.match(text, /repris par 3 médias : The Guardian, France 24/);
  assert.match(text, /article en anglais/);
  const buttons = cards[1].components;
  assert.equal(buttons.length, 3);
  assert.match(buttons[2].label, /Lire en français/);
  assert.equal(buttons[2].url, 'https://translate.google.com/translate?sl=auto&tl=fr&u=' + encodeURIComponent('https://www.bbc.com/news/a1'));
  // article français : ni mention ni bouton de traduction
  const fr = news.buildItem({ title: 'Le PSG s’impose à Monaco et reprend la tête', link: 'https://www.lequipe.fr/a', dateRaw: new Date(now).toISOString() }, { id: 'lequipe-foot', cat: 'foot', name: "L'Équipe" }, now);
  assert.equal(fr.lang, 'fr');
  assert.equal(news.buildComponents(fr)[1].components.length, 2);
});

test('carte : titre, résumé, image puis pied ; pas d’emoji après envoi', () => {
  const it = { cat: 'science', sourceName: 'NASA', title: 'Artemis III crew completes dress rehearsal', url: 'https://www.nasa.gov/a', desc: 'The crew spent 12 hours inside Orion.', image: 'https://www.nasa.gov/i.jpg', date: Date.now() - 60e3, lang: 'en' };
  const inner = news.buildComponents(it)[0].components;
  assert.deepEqual(inner.map((c) => c.type), [10, 10, 10, 12, 14, 10]);
  assert.match(inner[2].content, /^> The crew/);
  assert.match(inner[5].content, /^-# 🕒 publié <t:\d+:R>/);
  const { stripEmojiDeep } = require('../src/lib/webhook');
  const sent = JSON.stringify(stripEmojiDeep({ components: news.buildComponents(it) }));
  assert.doesNotMatch(sent, /\p{Extended_Pictographic}/u);
});

test('run complet : filtres, mémoire inter-runs et état sauvegardé', async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'news-'));
  const seenFile = path.join(dir, 'seen.json');
  const now = Date.now();
  const mk = (id, cat, title, extra = {}) => news.buildItem(
    { title, link: 'https://example.org/' + id, dateRaw: new Date(now - 60e3).toISOString(), desc: '', sourceTag: extra.publisher || '' },
    { id: extra.src || 'france24', cat, name: extra.name || 'France 24' },
    now,
  );
  let feed = [mk('seed', 'monde', 'Article déjà présent au premier run')];
  const sent = [];
  const opts = { seenFile, now, fetchAll: async () => feed, post: async (it) => { sent.push(it.title); return true; } };
  await news.main(opts);
  assert.deepEqual(sent, [], 'premier run : seed silencieux');

  feed = [
    mk('seed', 'monde', 'Article déjà présent au premier run'),
    mk('quake', 'monde', 'Un séisme de magnitude 7,4 frappe les côtes du Japon, alerte au tsunami'),
    mk('promo', 'tech', 'Ce forfait mobile 350 Go est à seulement 16 € par mois', { src: 'iphonfr', name: 'iPhon.fr' }),
    mk('local', 'foot', 'Football - Le Racing remporte le derby Montluel - Le Dauphiné Libéré', { src: 'gn-foot-fr', name: 'Google News', publisher: 'Le Dauphiné Libéré' }),
  ];
  await news.main(opts);
  assert.deepEqual(sent, ['Un séisme de magnitude 7,4 frappe les côtes du Japon, alerte au tsunami']);

  // Run suivant : la même info, reprise par un autre média avec une autre URL.
  feed = [mk('quake2', 'monde', 'Alerte au tsunami : un séisme de magnitude 7,4 frappe les côtes du Japon', { src: 'lemonde-intl', name: 'Le Monde' })];
  await news.main(opts);
  assert.equal(sent.length, 1, 'pas de second message pour la même info');

  const saved = JSON.parse(fs.readFileSync(seenFile, 'utf8'));
  assert.equal(saved.recent.length, 1);
  assert.ok(saved.ids.length >= 4);
  fs.rmSync(dir, { recursive: true, force: true });
});
