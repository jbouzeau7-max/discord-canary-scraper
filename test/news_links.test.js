'use strict';

/**
 * Liens des cartes d'actualité — un lien inutilisable ne doit jamais casser
 * l'envoi Discord.
 *
 * Incident de référence : le flux France 24 a publié
 * « http://france/20261213-en-direct-presidentielle-2027-... ». L'URL est
 * syntaxiquement valide (hôte « france », sans domaine), donc la carte partait
 * avec un bouton « Lire l'article » pointant dessus ; Discord répondait 400
 * {"components": ["1"]} (l'action row), à chaque palier de repli, à chaque run.
 *
 * Règle testée : un lien d'article ou d'image n'est rendu que si son hôte est
 * réellement résolvable (au moins un domaine, pas de localhost, pas
 * d'identifiants). Sinon la carte reste lisible, sans lien ni bouton.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { buildComponents, buildItem, parseRssItems } = require('../src/news');

const NOW = Date.parse('2026-12-13T21:02:00Z');
const SRC = { id: 'france24', cat: 'monde', name: 'France 24' };

// — Aléatoire déterministe —
function mulberry32(a) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rng = mulberry32(0xd00d1e);
const int = (a, b) => a + Math.floor(rng() * (b - a + 1));
const pick = (arr) => arr[int(0, arr.length - 1)];

function item(overrides = {}) {
  return {
    cat: 'monde',
    sourceId: 'france24',
    sourceName: 'France 24',
    publisher: 'France 24',
    title: 'Une découverte scientifique majeure',
    url: 'https://www.france24.com/fr/article',
    desc: 'Les chercheurs publient leurs résultats.',
    image: 'https://www.france24.com/photo.jpg',
    date: NOW,
    breaking: false,
    ...overrides,
  };
}

const heading = (it, opts) => {
  const texts = buildComponents(it, opts)[0].components.filter((c) => c.type === 10).map((c) => c.content);
  return texts.find((t) => t.startsWith('## ')) || '';
};
const row = (it, opts) => buildComponents(it, opts).find((c) => c.type === 1);
const hasLink = (it, opts) => /\]\(/.test(heading(it, opts));

// — Oracles indépendants du code de production —
/** Un hôte public plausible : deux labels au moins, pas de localhost. */
function hostOk(hostname) {
  let h = String(hostname == null ? '' : hostname).trim().toLowerCase();
  if (h.endsWith('.')) h = h.slice(0, -1);
  if (!h || h.length > 253) return false;
  if (h.startsWith('[')) return true;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(h)) return true;
  if (h === 'localhost' || h.endsWith('.localhost')) return false;
  return h.split('.').every((l) => /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(l)) && h.split('.').length >= 2;
}

/** Règles d'URL et de composants documentées par Discord. */
function checkHttpUrl(raw, where) {
  assert.equal(typeof raw, 'string', where + ' : URL non textuelle');
  assert.ok(raw.length > 0, where + ' : URL vide');
  assert.match(raw, /^https?:\/\//i, where + ' : schéma non http(s) → ' + raw);
  assert.ok(!/[\s<>"']/.test(raw), where + ' : caractère interdit dans l’URL → ' + raw);
  let parsed;
  assert.doesNotThrow(() => {
    parsed = new URL(raw);
  }, where + ' : URL non analysable → ' + raw);
  assert.ok(hostOk(parsed.hostname), where + ' : hôte non résolvable « ' + parsed.hostname + ' » → ' + raw);
  assert.ok(!parsed.username && !parsed.password, where + ' : identifiants dans l’URL → ' + raw);
}

function checkContent(content, where) {
  assert.equal(typeof content, 'string', where + ' : contenu non textuel');
  assert.ok(content.length >= 1, where + ' : contenu vide');
  assert.ok(content.length <= 4000, where + ' : contenu de ' + content.length + ' caractères (> 4000)');
  const re = /\]\((https?:\/\/[^)\s]+)\)/g;
  let m;
  while ((m = re.exec(content))) checkHttpUrl(m[1].replace(/%28/g, '(').replace(/%29/g, ')'), where + ' lien Markdown');
}

/** Valide un payload Components V2 comme le ferait l'API Discord. */
function checkPayload(components, ctx = 'payload') {
  assert.ok(Array.isArray(components), ctx + ' : components doit être un tableau');
  assert.ok(components.length >= 1 && components.length <= 10, ctx + ' : ' + components.length + ' composants (1..10)');
  for (let i = 0; i < components.length; i += 1) {
    const c = components[i];
    const where = ctx + '[' + i + ']';
    assert.ok(c && typeof c === 'object' && !Array.isArray(c), where + ' : composant non objet');
    assert.ok(Number.isInteger(c.type), where + ' : type manquant');
    assert.ok([1, 9, 10, 11, 12, 13, 14, 17].includes(c.type), where + ' : type inconnu ' + c.type);
    if (c.type === 17) {
      assert.ok(Array.isArray(c.components) && c.components.length >= 1, where + ' : conteneur vide');
      assert.ok(Number.isInteger(c.accent_color) && c.accent_color >= 0 && c.accent_color <= 0xffffff, where + ' : accent invalide');
      assert.ok(!c.components.some((x) => x && x.type === 17), where + ' : conteneur imbriqué');
      checkPayload(c.components, where + '.components');
    } else if (c.type === 10) {
      checkContent(c.content, where);
    } else if (c.type === 12) {
      assert.ok(Array.isArray(c.items) && c.items.length >= 1 && c.items.length <= 10, where + ' : galerie vide ou trop longue');
      for (let j = 0; j < c.items.length; j += 1) {
        const it = c.items[j];
        assert.ok(it && it.media && typeof it.media.url === 'string', where + '.items[' + j + '] : média sans URL');
        assert.ok(it.media.url.length <= 2048, where + '.items[' + j + '] : URL média trop longue');
        checkHttpUrl(it.media.url, where + '.items[' + j + ']');
        if (it.description != null) {
          assert.equal(typeof it.description, 'string', where + '.items[' + j + '] : description non textuelle');
          assert.ok(it.description.length <= 1024, where + '.items[' + j + '] : description > 1024');
        }
      }
    } else if (c.type === 14) {
      assert.equal(typeof c.divider, 'boolean', where + ' : divider non booléen');
      assert.ok(Number.isInteger(c.spacing) && c.spacing >= 1 && c.spacing <= 2, where + ' : spacing invalide');
    } else if (c.type === 1) {
      assert.ok(Array.isArray(c.components) && c.components.length >= 1 && c.components.length <= 5, where + ' : action row vide ou > 5');
      assert.ok(!c.components.some((x) => x && x.type === 17), where + ' : conteneur dans une action row');
      for (let j = 0; j < c.components.length; j += 1) {
        const b = c.components[j];
        const bw = where + '.components[' + j + ']';
        assert.equal(b.type, 2, bw + ' : composant non bouton');
        assert.equal(b.style, 5, bw + ' : bouton non lien');
        assert.equal(typeof b.label, 'string', bw + ' : label manquant');
        assert.ok(b.label.length >= 1 && b.label.length <= 80, bw + ' : label de ' + b.label.length + ' caractères');
        assert.equal(b.custom_id, undefined, bw + ' : custom_id sur un bouton lien');
        assert.ok(typeof b.url === 'string' && b.url.length <= 512, bw + ' : URL de bouton > 512');
        checkHttpUrl(b.url, bw);
      }
    }
  }
}

// — Jeux d'URL —
const BAD_HOSTS = [
  'france', 'x', 'a', 'localhost', 'intranet', 'news', 'rss', 'www', 'exa',
  'server1', 'mon-site', 'localhost:8080', 'LOCALHOST', 'Localhost',
  'exa_mple.com', 'a_b.com', '-a.com', 'a-.com', 'ex..com', '.ex.com',
  'a..b', 'france.', 'x.', 'exa.-fr', 'exa-.fr', 'sous.localhost',
];
const GOOD_HOSTS = [
  'example.org', 'www.france24.com', 'news.google.com', 'ex.tld', 'x.example',
  'a.b.c.example.org', 'bbc.co.uk', 'fr.news.example.com', 'xn--exmple-cua.com',
  'ex-ample.com', 'ex1.example', '1.example', 'example.museum', 'sous.domaine.example.fr',
];
const SEGMENTS = ['a', 'article', '20261213-en-direct', 'a_(b)', 'x%20y', 'ete', 'actu-2026', '%C3%A9t%C3%A9'];
const QUERIES = ['', '?id=3&p=2', '?q=ab', '?ref=flux'];
const SCHEMES = ['http', 'https', 'HTTP', 'HTTPS'];

function pathOf() {
  const n = int(1, 3);
  const parts = [];
  for (let i = 0; i < n; i += 1) parts.push(pick(SEGMENTS));
  return '/' + parts.join('/') + pick(QUERIES);
}
const urlOf = (host) => pick(SCHEMES) + '://' + host + pathOf();
/** URL telle que rendue : parenthèses encodées, reste inchangé. */
const rendered = (u) => u.replace(/\(/g, '%28').replace(/\)/g, '%29');

// — A. Hôtes inutilisables : carte livrable, sans lien ni bouton —
test('A. hôte inutilisable : aucun lien, aucun bouton, payload valide', async (t) => {
  let i = 0;
  const cases = [];
  for (const host of BAD_HOSTS) {
    for (let k = 0; k < 8; k += 1) cases.push(urlOf(host));
  }
  while (cases.length < 700) {
    const label = pick(['france', 'x', 'exa', 'news', 'rss', 'a', 'site', 'flux', 'localhost']);
    const suffix = pick(['', '.', '.localhost']);
    cases.push(urlOf(label + suffix));
  }
  for (const url of cases) {
    const n = i++;
    await t.test('cas A' + n, () => {
      const parsed = new URL(url);
      assert.equal(hostOk(parsed.hostname), false, 'jeu de test incohérent : ' + url);
      const it = item({ url });
      const comps = buildComponents(it);
      assert.equal(hasLink(it), false, 'lien rendu pour un hôte inutilisable : ' + url);
      assert.equal(row(it), undefined, 'bouton rendu pour un hôte inutilisable : ' + url);
      checkPayload(comps, 'A' + n);
      // La carte reste informative : titre, catégorie, résumé.
      assert.match(heading(it), /^## Une découverte scientifique majeure$/);
      const texts = comps[0].components.filter((c) => c.type === 10).map((c) => c.content).join('\n');
      assert.match(texts, /MONDE/);
      assert.match(texts, /Les chercheurs publient leurs résultats/);
    });
  }
});

// — B. Hôtes résolvables : lien + bouton conformes —
test('B. hôte résolvable : lien exact, bouton conforme, payload valide', async (t) => {
  let i = 0;
  const cases = [];
  for (const host of GOOD_HOSTS) {
    for (let k = 0; k < 8; k += 1) cases.push(urlOf(host));
  }
  while (cases.length < 700) {
    const labels = [];
    const n = int(2, 4);
    for (let k = 0; k < n; k += 1) labels.push(pick(['ex', 'news', 'www', 'fr', 'a1', 'mon-site', 'x']));
    labels.push(pick(['com', 'fr', 'org', 'co.uk', 'tld', 'example']));
    cases.push(urlOf(labels.join('.')));
  }
  for (const url of cases) {
    const n = i++;
    await t.test('cas B' + n, () => {
      assert.equal(hostOk(new URL(url).hostname), true, 'jeu de test incohérent : ' + url);
      const it = item({ url });
      const comps = buildComponents(it);
      assert.equal(hasLink(it), true, 'lien absent pour un hôte valide : ' + url);
      assert.ok(heading(it).includes('](' + rendered(url.trim()) + ')'), 'lien inattendu : ' + heading(it));
      const r = row(it);
      assert.ok(r, 'bouton absent pour un hôte valide : ' + url);
      assert.equal(r.components[0].url, rendered(url.trim()));
      assert.equal(r.components.length, 2, 'bouton « Autres sources » manquant');
      checkPayload(comps, 'B' + n);
    });
  }
});

// — C. Chaîne complète : flux RSS → item → carte —
test('C. flux RSS : lien cassé livré sans lien, lien sain livré avec lien', async (t) => {
  const xmlEscape = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  let i = 0;
  for (let k = 0; k < 600; k += 1) {
    const broken = k % 2 === 0;
    const host = broken ? pick(['france', 'x', 'localhost', 'intranet']) : pick(GOOD_HOSTS);
    const link = pick(['http', 'https']) + '://' + host + pathOf();
    const title = pick([
      'En direct : suivez le discours de campagne de David Lisnard, en meeting à Lyon',
      'Une découverte scientifique majeure',
      'Le marché de l’électricité se tend',
      'Résultats du week-end : les Bleus s’imposent',
    ]);
    const xml = '<?xml version="1.0"?><rss version="2.0"><channel><item>' +
      '<title>' + xmlEscape(title) + '</title>' +
      '<link>' + xmlEscape(link) + '</link>' +
      '<pubDate>Sun, 13 Dec 2026 14:46:33 GMT</pubDate>' +
      '<description>Un résumé de l’article.</description>' +
      '<source url="https://www.france24.com">France 24</source>' +
      '</item></channel></rss>';
    const n = i++;
    await t.test('cas C' + n, () => {
      const raws = parseRssItems(xml);
      assert.equal(raws.length, 1);
      const it = buildItem(raws[0], SRC, NOW);
      assert.ok(it, 'actualité perdue alors qu’elle doit être livrée : ' + link);
      assert.equal(it.url, new URL(link).toString(), 'URL normalisée inattendue');
      const comps = buildComponents(it);
      checkPayload(comps, 'C' + n);
      if (broken) {
        assert.equal(hasLink(it), false, 'lien cassé rendu : ' + link);
        assert.equal(row(it), undefined, 'bouton cassé rendu : ' + link);
      } else {
        assert.equal(hasLink(it), true, 'lien sain perdu : ' + link);
        assert.ok(row(it), 'bouton absent pour un lien sain : ' + link);
        assert.equal(row(it).components[0].url, rendered(it.url));
      }
    });
  }
});

// — D. Fuzz : aucun payload invalide, jamais d'exception —
test('D. fuzz : images, paliers et URL mêlés ne produisent que des payloads valides', async (t) => {
  const TITLES = [
    'Une découverte scientifique majeure',
    'iOS 27 *beta* [2] _test_ `code`',
    'Séisme au Japon : le bilan se précise',
    '',
    '   ',
    'Titre très long ' + 'mot '.repeat(60),
    '# Titre qui ressemble à un titre Markdown',
    'Quiz : Sacha t’emmène en voyage si tu relies ces 8 dresseurs à leur Pokémon',
  ];
  const DESCS = ['', 'Résumé court.', 'Phrase sans fin.', 'Un texte. '.repeat(80), '<script>alert(1)</script>'];
  const STAGES = [undefined, 'full', 'no-image', 'minimal'];
  for (let k = 0; k < 900; k += 1) {
    const goodUrl = rng() < 0.5;
    const url = goodUrl ? urlOf(pick(GOOD_HOSTS)) : urlOf(pick(BAD_HOSTS));
    const goodImage = rng() < 0.6;
    const image = goodImage ? urlOf(pick(GOOD_HOSTS)) : urlOf(pick(BAD_HOSTS));
    const it = item({
      title: pick(TITLES),
      desc: pick(DESCS),
      url,
      image,
      breaking: rng() < 0.3,
      date: rng() < 0.1 ? undefined : NOW - int(0, 20) * 3600 * 1000,
      cat: pick(['monde', 'tech', 'anime', 'sport', 'inconnue']),
    });
    const opts = { stage: pick(STAGES) };
    const n = k;
    await t.test('cas D' + n, () => {
      const comps = buildComponents(it, opts);
      checkPayload(comps, 'D' + n);
      const shouldLink = hostOk(new URL(url).hostname) && rendered(url).length <= 512;
      assert.equal(hasLink(it, opts), hostOk(new URL(url).hostname), 'présence du lien incohérente : ' + url);
      const r = row(it, opts);
      if (shouldLink) {
        assert.ok(r, 'bouton attendu absent : ' + url);
      } else {
        assert.equal(r, undefined, 'bouton inattendu : ' + url);
      }
      const gallery = comps[0].components.find((c) => c.type === 12);
      if (!goodImage || opts.stage === 'no-image' || opts.stage === 'minimal') {
        assert.equal(gallery, undefined, 'galerie inattendue : ' + image);
      }
    });
  }
});

// — E. Cas exacts, non-régressions —
test('E. cas exacts : incident France 24 et bornes documentées', async (t) => {
  const BROKEN = 'http://france/20261213-en-direct-presidentielle-2027-lyon-david-lisnard-meeting-campagne-avant-treve-noel-france-politique';

  await t.test('E1 incident France 24 : carte livrable sans lien', () => {
    const it = item({
      title: 'suivez le discours de campagne de David Lisnard, en meeting à Lyon',
      url: BROKEN,
      desc: '',
      image: null,
      breaking: true,
      date: Date.parse('2026-12-13T14:46:33Z'),
    });
    const comps = buildComponents(it);
    assert.equal(hasLink(it), false);
    assert.equal(row(it), undefined);
    assert.equal(comps[0].accent_color, 0xed4245);
    checkPayload(comps, 'E1');
  });

  await t.test('E2 hôte d’un seul label refusé', () => {
    for (const u of ['https://x/a', 'http://localhost/a', 'http://intranet:8080/a', 'https://www/a']) {
      assert.equal(hasLink(item({ url: u })), false, u);
      assert.equal(row(item({ url: u })), undefined, u);
    }
  });

  await t.test('E3 hôtes publics acceptés', () => {
    for (const u of [
      'https://www.france24.com/fr/info-en-continu/20261213-article',
      'http://example.org/a',
      'HTTPS://EXAMPLE.ORG/A',
      'https://ex.com./a',
      'https://1.2.3.4/a',
      'https://news.google.com/search?q=a%20b',
    ]) {
      assert.equal(hasLink(item({ url: u })), true, u);
      assert.ok(row(item({ url: u })), u);
    }
  });

  await t.test('E4 identifiants refusés', () => {
    for (const u of ['https://user:pw@example.org/a', 'https://user@example.org/a']) {
      assert.equal(hasLink(item({ url: u })), false, u);
      assert.equal(row(item({ url: u })), undefined, u);
    }
  });

  await t.test('E5 schémas non http refusés', () => {
    for (const u of ['javascript:alert(1)', 'ftp://example.org/a', '//example.org/a', 'data:text/html,x', 'mailto:a@example.org']) {
      assert.equal(hasLink(item({ url: u })), false, u);
      assert.equal(row(item({ url: u })), undefined, u);
    }
  });

  await t.test('E6 parenthèses encodées, reste intact', () => {
    const u = 'https://example.org/a_(b)?x=1&y=2';
    const h = heading(item({ url: u }));
    assert.ok(h.includes('https://example.org/a_%28b%29?x=1&y=2'));
    assert.equal(row(item({ url: u })).components[0].url, 'https://example.org/a_%28b%29?x=1&y=2');
  });

  await t.test('E7 borne 2048 sur l’URL d’article', () => {
    const base = 'https://example.org/';
    const at = base + 'a'.repeat(2048 - base.length);
    assert.equal(at.length, 2048);
    assert.equal(hasLink(item({ url: at })), true, '2048 doit être accepté');
    assert.equal(hasLink(item({ url: at + 'a' })), false, '2049 doit être refusé');
  });

  await t.test('E8 borne 512 sur le bouton', () => {
    const base = 'https://example.org/';
    const at = base + 'a'.repeat(512 - base.length);
    assert.equal(at.length, 512);
    assert.ok(row(item({ url: at })), '512 doit donner un bouton');
    assert.equal(row(item({ url: at + 'a' })), undefined, '513 ne doit pas donner de bouton');
    assert.equal(hasLink(item({ url: at + 'a' })), true, 'le titre reste cliquable');
  });

  await t.test('E9 borne 2048 sur l’URL d’image', () => {
    const base = 'https://example.org/';
    const at = base + 'a'.repeat(2048 - base.length);
    const gallery = (u) => buildComponents(item({ image: u }))[0].components.find((c) => c.type === 12);
    assert.ok(gallery(at), '2048 doit être accepté');
    assert.equal(gallery(at + 'a'), undefined, '2049 doit être refusé');
    assert.equal(gallery('https://france/i.jpg'), undefined, 'hôte inutilisable refusé');
  });

  await t.test('E10 sans URL : carte simple, payload valide', () => {
    for (const u of ['', null, undefined, 42, {}, '   ']) {
      const comps = buildComponents(item({ url: u, image: null }));
      assert.equal(comps.length, 1, String(u));
      checkPayload(comps, 'E10');
    }
  });
});
