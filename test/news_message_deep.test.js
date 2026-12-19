'use strict';

/**
 * Carte d'actualité (Components V2) — rendu, troncatures, images et replis.
 * Objectif : un message toujours lisible et jamais perdu, même quand Discord
 * refuse le payload.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { CATEGORY, buildComponents, postWebhook } = require('../src/news');

const NOW = Date.parse('2026-12-06T12:00:00Z');
const UNIX = Math.floor(NOW / 1000);

function item(overrides = {}) {
  return {
    cat: 'monde',
    sourceId: 'bbc-world',
    sourceName: 'BBC News',
    publisher: '',
    title: 'Une découverte scientifique majeure',
    url: 'https://example.org/article',
    desc: 'Les chercheurs publient leurs résultats.',
    image: 'https://example.org/photo.jpg',
    date: NOW,
    breaking: false,
    ...overrides,
  };
}

const inner = (it, opts) => buildComponents(it, opts)[0].components;
const texts = (it, opts) => inner(it, opts).filter((c) => c.type === 10).map((c) => c.content);
const joined = (it, opts) => texts(it, opts).join('\n');
const gallery = (it, opts) => inner(it, opts).find((c) => c.type === 12);
const quote = (it, opts) => texts(it, opts).find((t) => t.startsWith('> '));
const buttonRow = (it, opts) => buildComponents(it, opts).find((c) => c.type === 1);

test('structure : une carte + deux boutons, accent et couleur de catégorie', () => {
  const cards = buildComponents(item());
  assert.equal(cards.length, 2);
  assert.equal(cards[0].type, 17);
  assert.equal(cards[0].accent_color, CATEGORY.monde.color);
  assert.equal(cards[1].type, 1);
  assert.equal(cards[1].components.length, 2);
  assert.equal(cards[1].components[0].style, 5);
  assert.equal(cards[1].components[0].url, 'https://example.org/article');
  assert.match(cards[1].components[0].label, /📰/);
  assert.match(cards[1].components[1].url, /^https:\/\/news\.google\.com\/search\?q=/);
  assert.match(cards[1].components[1].label, /🌐/);
});

test('chaque catégorie garde sa couleur et son libellé', () => {
  for (const [cat, meta] of Object.entries(CATEGORY)) {
    const cards = buildComponents(item({ cat }));
    assert.equal(cards[0].accent_color, meta.color, cat);
    assert.match(joined(item({ cat })), new RegExp(meta.label.toUpperCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), cat);
  }
});

test('catégorie inconnue : repli neutre sans exception', () => {
  const cards = buildComponents(item({ cat: 'inconnue' }));
  assert.equal(cards[0].accent_color, 0x5865f2);
  assert.match(joined(item({ cat: 'inconnue' })), /ACTU/);
  assert.equal(buildComponents(item({ cat: undefined }))[0].accent_color, 0x5865f2);
});

test('breaking : 🚨 URGENT en tête et accent rouge prioritaire', () => {
  const it = item({ cat: 'foot', breaking: true });
  assert.equal(buildComponents(it)[0].accent_color, 0xed4245);
  const first = texts(it)[0];
  assert.match(first, /^-# 🚨 URGENT · ⚽ FOOTBALL/);
  assert.doesNotMatch(joined(item({ breaking: false })), /URGENT/);
});

test('bandeau : chaque catégorie a son emoji dans l’œil de titre', () => {
  for (const [cat, meta] of Object.entries(CATEGORY)) {
    const first = texts(item({ cat }))[0];
    assert.ok(first.startsWith('-# ' + meta.emoji + ' '), cat);
  }
  assert.match(texts(item({ cat: 'inconnue' }))[0], /-# 📰 ACTU/);
});

test('bandeau : catégorie + éditeur, sans doublon quand éditeur = source', () => {
  const head = texts(item({ publisher: 'Le Monde', sourceName: 'Google News' }))[0];
  assert.match(head, /MONDE/);
  assert.match(head, /Le Monde/);
  assert.match(head, /Google News/ === head ? /Google News/ : /Le Monde/);
  const noPublisher = texts(item({ publisher: '', sourceName: 'BBC News' }))[0];
  assert.match(noPublisher, /BBC News/);
});

test('titre : lien cliquable, markdown échappé, parenthèses encodées', () => {
  const it = item({ title: 'iOS 27 *beta* [2] _test_ `code`', url: 'https://x.example/a_(b)' });
  const heading = texts(it)[1];
  assert.match(heading, /^## \[/);
  assert.ok(heading.includes('\\*beta\\*'));
  assert.ok(heading.includes('\\[2\\]'));
  assert.ok(heading.includes('\\_test\\_'));
  assert.ok(heading.includes('\\`code\\`'));
  assert.ok(heading.includes('https://x.example/a_%28b%29'));
  assert.ok(!heading.includes('a_('));
});

test('titre : espaces et retours ligne aplatis', () => {
  const heading = texts(item({ title: '  Un\ntitre   avec\tdes espaces  ' }))[1];
  assert.equal(heading, '## [Un titre avec des espaces](https://example.org/article)');
});

test('titre vide ou non textuel : jamais de carte cassée', () => {
  assert.match(texts(item({ title: '   ' }))[1], /## \[Actualité\]/);
  assert.match(texts(item({ title: 42 }))[1], /## \[42\]/);
  assert.equal(buildComponents(item({ title: undefined }))[0].type, 17);
});

test('titre long : troncature au mot avec points de suspension', () => {
  const long = 'mot '.repeat(80).trim();
  const heading = texts(item({ title: long }))[1];
  const label = heading.slice(4, heading.indexOf(']('));
  assert.ok(label.endsWith('…'));
  assert.ok(label.length <= 161);
  assert.doesNotMatch(label, / …$/, 'pas d’espace avant l’ellipse');
  assert.ok(!label.includes('  '));
});

test('titre long : pas de paire de substituts cassée', () => {
  const heading = texts(item({ title: '😀'.repeat(300) }))[1];
  const label = heading.slice(4, heading.indexOf(']('));
  assert.ok(label.endsWith('…'));
  assert.doesNotMatch(label.slice(0, -1), /[\uD800-\uDBFF]$/);
});

test('URL inutilisable : titre affiché sans lien ni bouton', () => {
  for (const url of ['ftp://example.org/a', 'https://exa mple.org/a', '', null, 42, 'javascript:alert(1)']) {
    const cards = buildComponents(item({ url }));
    assert.equal(cards.length, 1, String(url));
    const heading = texts(item({ url }))[1];
    assert.match(heading, /^## /);
    assert.ok(!heading.includes(']('), String(url));
  }
});

test('URL trop longue (> 2048) : pas de lien', () => {
  const url = 'https://example.org/' + 'a'.repeat(2100);
  assert.equal(buildComponents(item({ url })).length, 1);
  assert.ok(!texts(item({ url }))[1].includes(']('));
});

test('bouton : présent à 512 caractères, absent au-delà', () => {
  const url512 = 'https://example.org/'.padEnd(512, 'a');
  const url513 = 'https://example.org/'.padEnd(513, 'a');
  assert.equal(buildComponents(item({ url: url512 })).length, 2);
  assert.equal(buildComponents(item({ url: url513 })).length, 1);
  assert.equal(buildComponents(item({ url: url512 }))[1].components[0].url.length, 512);
  assert.ok(texts(item({ url: url513 }))[1].includes(url513));
});

test('image : galerie plein cadre avec texte alternatif', () => {
  const g = gallery(item());
  assert.ok(g);
  assert.equal(g.items.length, 1);
  assert.equal(g.items[0].media.url, 'https://example.org/photo.jpg');
  assert.equal(g.items[0].description, 'Une découverte scientifique majeure');
});

test('image : texte alternatif tronqué à 1000 caractères', () => {
  const g = gallery(item({ title: 'T'.repeat(500), desc: 'x' }));
  assert.ok(g.items[0].description.length <= 1000);
});

test('image invalide : pas de galerie, message quand même complet', () => {
  const invalid = [
    '',
    null,
    42,
    'pas-une-url',
    'ftp://example.org/a.jpg',
    'https://exa mple.org/a.jpg',
    'javascript:alert(1)',
    'https://example.org/' + 'a'.repeat(2100),
  ];
  for (const image of invalid) {
    const cards = buildComponents(item({ image }));
    assert.equal(gallery(item({ image })), undefined, String(image));
    assert.match(joined(item({ image })), /Les chercheurs publient/, String(image));
    assert.equal(cards.length, 2);
  }
});

test('image : URL normalisée par le parseur', () => {
  const g = gallery(item({ image: 'https://Example.org/a.jpg?x=1#frag' }));
  assert.equal(g.items[0].media.url, 'https://example.org/a.jpg?x=1#frag');
});

test('résumé : citation, markdown échappé, une seule ligne', () => {
  const desc = quote(item({ desc: 'Ligne 1\n\nLigne 2 *gras* > citation' }));
  assert.equal(desc, '> Ligne 1 Ligne 2 \\*gras\\* \\> citation');
});

test('résumé long : coupé proprement, jamais au milieu d’un mot', () => {
  const long = Array.from({ length: 40 }, (_, i) => 'phrase' + i).join(' ');
  const desc = quote(item({ desc: long }));
  assert.ok(desc.startsWith('> '));
  assert.ok(desc.endsWith('…'));
  assert.ok(desc.length <= 303);
  assert.doesNotMatch(desc, / …$/);
});

test('résumé long : priorité à la fin de phrase', () => {
  const sentence = 'Une phrase complète et utile. ';
  const desc = quote(item({ desc: sentence.repeat(20) }));
  assert.ok(desc.endsWith('.'));
  assert.ok(desc.length <= 303);
});

test('résumé : jamais de phrase inachevée — phrases complètes uniquement', () => {
  // Les deux premières phrases tiennent dans la limite, la troisième non :
  // le résumé s'arrête à la 2ᵉ, ponctuation finale comprise, sans « … ».
  const desc = item({
    desc:
      'Première info importante ici. ' +
      'Deuxième phrase complète qui suit. ' +
      'Troisième phrase interminable '.repeat(40),
  });
  const q = quote(desc);
  assert.ok(q.endsWith('.'), q);
  assert.ok(!q.includes('…'), q);
  assert.ok(q.includes('Deuxième phrase'));
  assert.ok(!q.includes('Troisième'), q);
});

test('résumé : abréviations et initiales ne cassent pas la phrase', () => {
  const { summarize } = require('../src/news');
  const s = summarize('Bonjour M. Dupont. Le Dr Martin a parlé. Voici 3.5 points retenus. Fin de la première phrase.', 120);
  assert.ok(s.endsWith('.'));
  assert.ok(s.includes('M. Dupont'));
  assert.ok(s.includes('Dr Martin'));
  assert.ok(s.includes('3.5'));
});

test('résumé : acronymes et sites web ne bloquent pas la coupure', () => {
  const { summarize } = require('../src/news');
  const s = summarize('L\'UEFA annonce le calendrier. Visitez example.org pour plus d\'infos. Une autre phrase utile suit ici.', 60);
  assert.ok(s.endsWith('.'));
  assert.ok(s.includes('UEFA'));
});

test('résumé absent : pas de citation ni de séparateur', () => {
  for (const desc of ['', '   ', null, undefined]) {
    const comps = inner(item({ desc }));
    assert.equal(comps.some((c) => c.type === 14), false, String(desc));
    assert.equal(texts(item({ desc })).length, 3, String(desc));
  }
});

test('résumé : début de ligne markdown neutralisé', () => {
  assert.ok(quote(item({ desc: '# titre' })).startsWith('> \\# '));
  assert.ok(quote(item({ desc: '> quote' })).startsWith('> \\> '));
  assert.ok(quote(item({ desc: '1. liste' })).startsWith('> 1\\. '));
  assert.ok(quote(item({ desc: '- puce' })).startsWith('> - '));
});

test('pied de carte : heure relative, provenance et autres médias', () => {
  const foot = texts(item({ alsoBy: ['Frandroid', 'Le Monde'] })).slice(-1)[0];
  assert.ok(foot.includes('<t:' + UNIX + ':R>'));
  assert.ok(foot.includes('Frandroid'));
  assert.ok(foot.includes('Le Monde'));
  assert.match(foot, /^-# /);
});

test('pied de carte : « via » seulement si la source diffère de l’éditeur', () => {
  const same = texts(item({ sourceName: 'BBC News', publisher: 'BBC News' })).slice(-1)[0];
  assert.doesNotMatch(same, /via/);
  const other = texts(item({ sourceName: 'Google News', publisher: 'Le Monde' })).slice(-1)[0];
  assert.match(other, /via Google News/);
});

test('pied de carte : trois médias maximum, doublons retirés', () => {
  const foot = texts(item({ alsoBy: ['A', 'A', 'B', 'C', 'D', '  ', null, 'E'] })).slice(-1)[0];
  assert.ok(foot.includes('A, B, C'));
  assert.ok(!foot.includes('D'));
  assert.ok(!/A, A/.test(foot));
});

test('pied de carte : date invalide → pas de timestamp', () => {
  for (const date of [NaN, 'hier', null, undefined]) {
    const foot = texts(item({ date, publisher: '', sourceName: '' })).slice(-1)[0];
    assert.doesNotMatch(foot, /<t:/, String(date));
  }
});

test('pied de carte : aucune métadonnée → pas de ligne vide', () => {
  const comps = inner(item({ date: NaN, sourceName: '', publisher: '', alsoBy: [], image: null }));
  // bandeau, titre, résumé — ni séparateur ni pied vides
  assert.equal(comps.length, 3);
  assert.equal(comps.some((c) => c.type === 14), false);
});

test('repli no-image : résumé conservé, galerie retirée', () => {
  const comps = inner(item(), { stage: 'no-image' });
  assert.equal(comps.some((c) => c.type === 12), false);
  assert.ok(comps.some((c) => c.content?.includes('Les chercheurs publient')));
  assert.equal(buildComponents(item(), { stage: 'no-image' }).length, 2);
});

test('repli minimal : titre, lien, heure, bouton — sans galerie ni résumé', () => {
  const comps = inner(item(), { stage: 'minimal' });
  assert.equal(comps.some((c) => c.type === 12), false);
  assert.equal(comps.some((c) => c.type === 14), false);
  assert.ok(comps.some((c) => c.content?.startsWith('## [')));
  assert.ok(comps.some((c) => c.content?.includes('<t:' + UNIX + ':R>')));
  assert.equal(buildComponents(item(), { stage: 'minimal' }).length, 2);
});

test('stage inconnu : traité comme complet', () => {
  const comps = inner(item(), { stage: 'n-importe-quoi' });
  assert.ok(comps.some((c) => c.type === 12));
});

test('limites Discord : ≤ 10 composants, texte sous 3900 caractères', () => {
  const heavy = item({
    title: 'Titre '.repeat(200),
    desc: 'Résumé '.repeat(200),
    alsoBy: ['A', 'B', 'C'],
    publisher: 'P'.repeat(120),
    sourceName: 'S'.repeat(120),
  });
  const comps = inner(heavy);
  assert.ok(comps.length <= 10);
  const chars = comps.reduce((n, c) => n + (c.content?.length || 0) + (c.items?.length || 0), 0);
  assert.ok(chars < 3900);
});

test('robustesse : item vide, null ou aberrant ne lève pas', () => {
  for (const it of [null, undefined, {}, { title: 'x' }, { url: 'https://a.b/c' }]) {
    const cards = buildComponents(it);
    assert.equal(cards[0].type, 17);
    assert.ok(cards[0].components.length >= 1);
  }
});

test('échappement : caractères inline et marqueurs de début de ligne', () => {
  const desc = quote(item({ desc: '\\ * _ ` ~ | [ ] < > # > 1.' }));
  for (const ch of ['\\\\', '\\*', '\\_', '\\`', '\\~', '\\|', '\\[', '\\]', '\\<', '\\>']) {
    assert.ok(desc.includes(ch), ch);
  }
});

test('échappement : # au milieu du texte reste intact', () => {
  const desc = quote(item({ desc: 'Le #hashtag reste' }));
  assert.ok(desc.includes('#hashtag'));
  assert.ok(!desc.includes('\\#'));
});

// — Envoi et replis —

test('postWebhook : succès direct, un seul appel', async () => {
  const stages = [];
  const sent = await postWebhook(item(), async (components, stage) => {
    stages.push(stage);
    assert.equal(components[0].type, 17);
    return { ok: true, status: 204 };
  });
  assert.equal(sent, true);
  assert.deepEqual(stages, ['full']);
});

test('postWebhook : 400 avec image → renvoi sans image', async () => {
  const payloads = [];
  const sent = await postWebhook(item(), async (components, stage) => {
    payloads.push({ stage, components });
    return stage === 'full' ? { ok: false, status: 400 } : { ok: true, status: 204 };
  });
  assert.equal(sent, true);
  assert.deepEqual(payloads.map((p) => p.stage), ['full', 'no-image']);
  assert.ok(payloads[0].components[0].components.some((c) => c.type === 12));
  assert.ok(!payloads[1].components[0].components.some((c) => c.type === 12));
});

test('postWebhook : 400 deux fois → repli minimal', async () => {
  const payloads = [];
  const sent = await postWebhook(item(), async (components, stage) => {
    payloads.push({ stage, components });
    return stage === 'minimal' ? { ok: true, status: 204 } : { ok: false, status: 400 };
  });
  assert.equal(sent, true);
  assert.deepEqual(payloads.map((p) => p.stage), ['full', 'no-image', 'minimal']);
  const minimal = payloads[2].components[0].components;
  assert.ok(!minimal.some((c) => c.type === 12));
  assert.ok(!minimal.some((c) => c.content?.startsWith('>')));
  assert.ok(minimal.some((c) => c.content?.startsWith('## [')));
});

test('postWebhook : sans image, un 400 saute directement au minimal', async () => {
  const stages = [];
  const sent = await postWebhook(item({ image: null }), async (components, stage) => {
    stages.push(stage);
    return stage === 'full' ? { ok: false, status: 400 } : { ok: true, status: 204 };
  });
  assert.equal(sent, true);
  assert.deepEqual(stages, ['full', 'minimal']);
});

test('postWebhook : image invalide = pas d’étape no-image redondante', async () => {
  const stages = [];
  await postWebhook(item({ image: 'ftp://nope' }), async (components, stage) => {
    stages.push(stage);
    return stage === 'full' ? { ok: false, status: 400 } : { ok: true, status: 204 };
  });
  assert.deepEqual(stages, ['full', 'minimal']);
});

test('postWebhook : 500 → abandon immédiat (pas de repli inutile)', async () => {
  const stages = [];
  const sent = await postWebhook(item(), async (components, stage) => {
    stages.push(stage);
    return { ok: false, status: 500 };
  });
  assert.equal(sent, false);
  assert.deepEqual(stages, ['full']);
});

test('postWebhook : 403 (webhook invalide) → abandon immédiat', async () => {
  const stages = [];
  const sent = await postWebhook(item(), async (components, stage) => {
    stages.push(stage);
    return { ok: false, status: 403 };
  });
  assert.equal(sent, false);
  assert.deepEqual(stages, ['full']);
});

test('postWebhook : exception réseau → échec propre, pas de relance', async () => {
  const stages = [];
  const sent = await postWebhook(item(), async (components, stage) => {
    stages.push(stage);
    throw new Error('ECONNRESET');
  });
  assert.equal(sent, false);
  assert.deepEqual(stages, ['full']);
});

test('postWebhook : quatre 400 → échec, l’actu sera retentée au run suivant', async () => {
  const stages = [];
  const sent = await postWebhook(item(), async (components, stage) => {
    stages.push(stage);
    return { ok: false, status: 400 };
  });
  assert.equal(sent, false);
  assert.deepEqual(stages, ['full', 'no-image', 'minimal', 'text-only']);
});

test('postWebhook : action row refusée → dernier repli sans bouton', async () => {
  // Cas réel : Discord répond 400 {"components": ["1"]} sur l'action row.
  // Les trois premiers paliers gardent le bouton et échouaient tous ; la carte
  // doit partir sans bouton plutôt que de perdre l'actualité.
  const payloads = [];
  const sent = await postWebhook(item(), async (components, stage) => {
    payloads.push({ stage, components });
    return stage === 'text-only' ? { ok: true, status: 204 } : { ok: false, status: 400 };
  });
  assert.equal(sent, true);
  assert.deepEqual(payloads.map((p) => p.stage), ['full', 'no-image', 'minimal', 'text-only']);
  const last = payloads[3].components;
  assert.equal(last.length, 1, 'plus aucune action row');
  assert.equal(last[0].type, 17);
  assert.ok(last[0].components.some((c) => c.content?.startsWith('## [')));
  assert.ok(!last[0].components.some((c) => c.type === 12 || c.type === 14));
});

test('postWebhook : réponse vide (undefined) → échec sans exception', async () => {
  assert.equal(await postWebhook(item(), async () => undefined), false);
  assert.equal(await postWebhook(item(), async () => null), false);
});

test('postWebhook : la carte minimale reste cliquable', async () => {
  let last = null;
  await postWebhook(item(), async (components, stage) => {
    last = components;
    return stage === 'minimal' ? { ok: true, status: 204 } : { ok: false, status: 400 };
  });
  const row = last.find((c) => c.type === 1);
  assert.equal(row.components[0].url, 'https://example.org/article');
});

test('bouton « Autres sources » : titre trop long → un seul bouton', () => {
  // Emojis encodés : la recherche dépasserait 512 caractères → pas de 2ᵉ bouton.
  const row = buttonRow(item({ title: '😀'.repeat(80) }));
  assert.equal(row.components.length, 1);
  assert.equal(row.components[0].url, 'https://example.org/article');
});

test('postWebhook : item aberrant ne bloque pas le repli', async () => {
  const sent = await postWebhook({}, async (components, stage) => ({ ok: stage === 'minimal', status: stage === 'minimal' ? 204 : 400 }));
  assert.equal(sent, true);
});

// — Couverture élargie : catégories, fuzz, chaîne complète —

test('les 17 catégories rendent une carte valide, avec et sans image', () => {
  const types = new Set([1, 2, 10, 12, 14, 17]);
  for (const cat of Object.keys(CATEGORY)) {
    for (const image of ['https://example.org/a.jpg', null]) {
      const cards = buildComponents(item({ cat, image }));
      assert.equal(cards.length, 2, cat);
      for (const comp of cards[0].components) assert.ok(types.has(comp.type), cat + ':' + comp.type);
      assert.equal(cards[1].components[0].style, 5, cat);
      assert.ok(cards[0].components.length <= 10, cat);
    }
  }
});

test('fuzz : 300 entrées aléatoires, aucune exception et limites respectées', () => {
  const chars = ['a', 'Z', 'é', '😀', ' ', '\n', '*', '_', '[', ']', '(', ')', '#', '>', '|', '\\', '`', '~'];
  const rand = (n) => {
    let out = '';
    for (let i = 0; i < n; i++) out += chars[Math.floor(Math.random() * chars.length)];
    return out;
  };
  for (let i = 0; i < 300; i++) {
    const it = {
      cat: Object.keys(CATEGORY)[i % 17],
      title: rand(1 + (i % 240)),
      desc: rand(i % 500),
      url: i % 7 === 0 ? 'https://example.org/' + 'a'.repeat(i * 3) : 'https://example.org/a?b=' + i,
      image: i % 3 === 0 ? 'https://example.org/i' + i + '.jpg' : rand(12),
      date: i % 5 === 0 ? NaN : NOW - i * 1000,
      breaking: i % 11 === 0,
      alsoBy: [rand(6), rand(6)],
      sourceName: rand(10),
    };
    const cards = buildComponents(it);
    assert.equal(cards[0].type, 17);
    assert.ok(cards[0].components.length <= 10);
    const size = cards[0].components.reduce((n, c) => n + (c.content?.length || 0), 0);
    assert.ok(size < 3900);
    const btn = cards.find((c) => c.type === 1);
    if (btn) assert.ok(btn.components[0].url.length <= 512);
  }
});

test('fuzz : aucune URL de bouton tronquée silencieusement', () => {
  for (const len of [10, 200, 511, 512]) {
    const url = 'https://example.org/'.padEnd(len, 'a');
    const row = buttonRow(item({ url }));
    assert.ok(row, String(len));
    assert.equal(row.components[0].url, url);
  }
});

test('fuzz : texte alternatif toujours sur une ligne', () => {
  const g = gallery(item({ title: 'Titre\nsur\nplusieurs lignes' }));
  assert.doesNotMatch(g.items[0].description, /\n/);
});

test('chaîne complète : RSS → buildItem → carte', () => {
  const { parseRssItems, buildItem } = require('../src/news');
  const xml =
    '<rss><channel><item><title>Découverte majeure en astrophysique</title>' +
    '<link>https://example.org/espace?utm_source=rss</link>' +
    '<pubDate>Sun, 06 Dec 2026 10:00:00 GMT</pubDate>' +
    '<description>Un telescope a observe une galaxie lointaine.</description>' +
    '<enclosure url="https://example.org/espace.jpg" type="image/jpeg"/>' +
    '</item></channel></rss>';
  const raw = parseRssItems(xml)[0];
  const built = buildItem(raw, { id: 'bbc-world', cat: 'monde', name: 'BBC News' }, NOW);
  assert.ok(built);
  const cards = buildComponents(built);
  assert.match(joined(built), /astrophysique/);
  assert.equal(gallery(built).items[0].media.url, 'https://example.org/espace.jpg');
  assert.match(joined(built), /<t:\d+:R>/);
  assert.equal(cards.length, 2);
});

test('mentions : la carte ne ping jamais (allowed_mentions posé par l’envoi)', () => {
  const { allowedMentions } = require('../src/lib/mentions');
  const cards = buildComponents(item({ title: '@everyone alerte', desc: '@here' }));
  assert.equal(cards[0].allowed_mentions, undefined);
  assert.deepEqual(allowedMentions(), { parse: [] });
});
