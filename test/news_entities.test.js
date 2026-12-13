/**
 * Campagne « entités HTML et nom du média » du salon world-updates (~3300 cas).
 *
 * Défaut signalé (capture Discord) : un titre affiché tel quel
 * « … à leur Pokémon&nbsp;&nbsp;Seriously ». Deux causes distinctes :
 *  1. le flux ré-encode son texte, donc « &nbsp; » arrive en « &amp;nbsp; » et
 *     un seul décodage laisse l'entité en clair dans le message ;
 *  2. Google News colle le nom du média à la fin du titre, ici sans tiret mais
 *     avec des espaces insécables, donc le nettoyage « Titre - Site » ratait.
 *
 * Familles (PRNG à graine fixe : chaque cas est reproductible) :
 *  - A. décodage des entités, 1 à 4 niveaux d'encodage, titres et descriptions ;
 *  - B. suffixe « média » retiré, et tous les cas où il doit rester ;
 *  - C. rendu complet d'une carte : aucun « &…; » visible, aucun double espace ;
 *  - D. robustesse : entités absurdes, profondeur extrême, entrées cassées ;
 *  - E. non-régressions exactes, dont la capture d'écran d'origine.
 */
const test = require('node:test');
const assert = require('node:assert');

const { buildComponents, buildItem, parseRssItems } = require('../src/news');

/** PRNG mulberry32 : mêmes cas, mêmes numéros en cas d'échec. */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const int = (rand, min, max) => min + Math.floor(rand() * (max - min + 1));
const pick = (rand, arr) => arr[Math.floor(rand() * arr.length)];

const collapse = (t) =>
  String(t == null ? '' : t)
    .replace(/[\s\u00a0\u202f]+/gu, ' ')
    .trim();

/** Toute entité qui resterait visible dans un message Discord. */
const ENTITY_LEFTOVER = /&(?:#\d+|#[xX][0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]{1,31});/;

const NOW = Date.parse('2026-12-13T12:00:00Z');
const SRC = { id: 'gn-anime-fr', cat: 'anime', name: 'Google News' };

function rssItem({ title, desc = 'Un résumé quelconque.', source = '', link = 'https://ex.tld/a' }) {
  return (
    '<rss><channel><item><title>' +
    title +
    '</title><link>' +
    link +
    '</link><pubDate>Sun, 13 Dec 2026 10:00:00 GMT</pubDate><description>' +
    desc +
    '</description>' +
    (source ? '<source url="https://media.tld">' + source + '</source>' : '') +
    '</item></channel></rss>'
  );
}

// — Encodage d'entités, pour fabriquer les entrées de test —
// Chaque caractère spécial peut sortir en nommé, décimal ou hexadécimal : les
// trois écritures doivent donner le même texte à l'arrivée.
const NAME = {
  "'": 'apos',
  '"': 'quot',
  é: 'eacute',
  è: 'egrave',
  à: 'agrave',
  ç: 'ccedil',
  œ: 'oelig',
  ü: 'uuml',
  ù: 'ugrave',
  î: 'icirc',
  ñ: 'ntilde',
  '…': 'hellip',
  '—': 'mdash',
  '–': 'ndash',
  '·': 'middot',
  '©': 'copy',
  '°': 'deg',
  '€': 'euro',
  '\u00a0': 'nbsp',
};

function encodeOnce(s, rand) {
  let out = '';
  for (const ch of String(s)) {
    if (ch === '&') {
      out += '&amp;';
      continue;
    }
    const name = NAME[ch];
    if (!name) {
      out += ch;
      continue;
    }
    const cp = ch.codePointAt(0);
    const style = int(rand, 0, 2);
    if (style === 0) out += '&' + name + ';';
    else if (style === 1) out += '&#' + cp + ';';
    else out += '&#x' + cp.toString(16) + ';';
  }
  return out;
}

const TOKENS = [
  'R&D',
  "l'été",
  'café',
  'naïve',
  'Pokémon',
  'd’accord',
  '"important"',
  '50 %',
  'œuf',
  'coût',
  'a·b',
  '©2026',
  '20 °C',
  '10 €',
  'A\u00a0B',
  'é—é',
  'déjà',
  'garçon',
  'Noël',
  '1–2',
  '…',
  'séisme',
  'océan',
  'forêt',
  'hôpital',
  'enquête',
  'vidéo',
  'grand',
  'public',
  'nouvelle',
  'analyse',
  'résultat',
];

function phrase(rand, min = 4, max = 14) {
  const n = int(rand, min, max);
  const words = [];
  for (let i = 0; i < n; i++) words.push(pick(rand, TOKENS));
  return words.join(' ');
}

function encodeDeep(s, rand, depth) {
  let out = s;
  for (let d = 0; d < depth; d++) out = encodeOnce(out, rand);
  return out;
}

// — A. décodage des entités ——————————————————————————————————————————
test('A. entités : un titre ou une description ne montre jamais « &nbsp; »', async (t) => {
  const rand = rng(0xa11ce);
  for (let i = 0; i < 1200; i++) {
    await t.test('cas A' + i, () => {
      const plain = phrase(rand) + ' ' + phrase(rand, 1, 1).replace(/…$/u, '') + '.';
      const depth = int(rand, 1, 4);
      const encoded = encodeDeep(plain, rand, depth);
      const items = parseRssItems(rssItem({ title: encoded, desc: encoded }));
      assert.strictEqual(items.length, 1, 'item non parsé');
      const expected = collapse(plain);
      assert.strictEqual(
        items[0].title,
        expected,
        `titre altéré (profondeur ${depth}) : ${JSON.stringify(items[0].title)}`,
      );
      assert.strictEqual(items[0].desc, expected, `description altérée (profondeur ${depth})`);
      assert.doesNotMatch(items[0].title, ENTITY_LEFTOVER, 'entité encore visible');
      assert.doesNotMatch(items[0].desc, ENTITY_LEFTOVER, 'entité encore visible');
      assert.ok(!items[0].title.includes('&nbsp'), '« &nbsp; » littéral');
      assert.ok(!items[0].title.includes('\u00a0'), 'espace insécable non aplati');
      assert.ok(!items[0].desc.includes('\uFFFD'), 'caractère de remplacement inattendu');
    });
  }
});

// — B. suffixe média ————————————————————————————————————————————————
const HEAD_WORDS = [
  'Le',
  'climat',
  'se',
  'réchauffe',
  'plus',
  'vite',
  'que',
  'prévu',
  'une',
  'étude',
  'internationale',
  'publiée',
  'ce',
  'mardi',
  'dans',
  'revue',
  'scientifique',
  'sur',
  'les',
  'océans',
  'et',
  'les',
  'glaces',
  'du',
  'Groenland',
];
const SAFE_LAST = [
  'confirmé',
  'surprenants',
  'réchauffe',
  'prévu',
  'publiée',
  'scientifique',
  'océans',
  'Groenland',
  'résultats',
  'vite',
  'majeure',
  'inédite',
];
const SOURCE_NAMES = ['Seriously', 'Le Monde', 'BBC Sport', 'L’Équipe', '20 Minutes', 'Numerama'];
const SEPARATORS = [
  ' - ',
  ' – ',
  ' — ',
  ' | ',
  ' · ',
  ' • ',
  ': ',
  '  ',
  ' ',
  '\u00a0\u00a0',
  '\u00a0-\u00a0',
  ' -',
  '- ',
];

function headline(rand) {
  const n = int(rand, 8, 14);
  const words = [];
  for (let i = 0; i < n; i++) words.push(pick(rand, HEAD_WORDS));
  words.push(pick(rand, SAFE_LAST));
  return words.join(' ');
}

test('B. suffixe média : retiré quand c’est un séparateur, gardé sinon', async (t) => {
  const rand = rng(0xb0000);
  for (let i = 0; i < 900; i++) {
    await t.test('cas B' + i, () => {
      const head = headline(rand);
      const source = pick(rand, SOURCE_NAMES);
      const mode = i % 9;
      let title;
      let expected;
      if (mode <= 4) {
        const sep = pick(rand, SEPARATORS);
        title = head + sep + source;
        expected = head;
      } else if (mode === 5) {
        // Aucun séparateur : le média est collé au dernier mot, on ne touche pas.
        title = head + source;
        expected = title;
      } else if (mode === 6) {
        // « … selon Le Monde » : le média fait partie de la phrase.
        title = head + ' selon ' + source;
        expected = title;
      } else if (mode === 7) {
        // Titre minuscule : retirer le média laisserait un titre vide.
        title = 'Pokémon' + pick(rand, SEPARATORS) + source;
        expected = title;
      } else {
        // Flux sans balise <source> : rien à retirer.
        title = head + pick(rand, SEPARATORS);
        expected = title.trim();
      }
      const raw = {
        title,
        link: 'https://ex.tld/b' + i,
        dateRaw: new Date(NOW - int(rand, 0, 10) * 3600 * 1000).toISOString(),
        desc: 'Description de test indépendante.',
        sourceTag: mode === 8 ? '' : source,
        image: null,
      };
      const item = buildItem(raw, { ...SRC, id: 'gn-anime-fr' }, NOW);
      assert.ok(item, 'item rejeté à tort');
      assert.strictEqual(item.title, expected, `titre inattendu (mode ${mode})`);
      assert.ok(!item.title.includes('&nbsp'), 'entité dans le titre');
    });
  }
});

// — C. rendu complet ————————————————————————————————————————————————
test('C. carte rendue : aucun « &…; » ni espace parasite', async (t) => {
  const rand = rng(0xc0000);
  for (let i = 0; i < 700; i++) {
    await t.test('cas C' + i, () => {
      const source = pick(rand, SOURCE_NAMES);
      const titlePlain = phrase(rand, 5, 12);
      const descPlain = phrase(rand, 8, 18) + '. ' + phrase(rand, 6, 12) + '.';
      const depth = int(rand, 1, 3);
      const xml = rssItem({
        title: encodeDeep(titlePlain + pick(rand, SEPARATORS) + source, rand, depth),
        desc: encodeDeep(descPlain, rand, depth),
        source,
        link: 'https://ex.tld/c' + i,
      });
      const parsed = parseRssItems(xml);
      assert.strictEqual(parsed.length, 1, 'item non parsé');
      const item = buildItem(parsed[0], SRC, NOW);
      assert.ok(item, 'item rejeté à tort');
      const components = buildComponents(item);
      const texts = components[0].components.filter((c) => c.type === 10).map((c) => c.content);
      const heading = texts.find((x) => x.startsWith('## '));
      assert.ok(heading, 'titre absent de la carte');
      for (const text of texts) {
        assert.doesNotMatch(text, ENTITY_LEFTOVER, `entité visible : ${text.slice(0, 80)}`);
        assert.ok(!text.includes('&nbsp'), '« &nbsp; » littéral');
        assert.ok(!text.includes('\u00a0'), 'espace insécable non aplati');
        assert.ok(!/[ \t]{2,}/u.test(text), `double espace : ${JSON.stringify(text.slice(0, 80))}`);
      }
      assert.ok(heading.startsWith('## ['), 'titre non cliquable');
      assert.ok(heading.length <= 260, 'titre non borné');

    });
  }
});

// — D. robustesse ————————————————————————————————————————————————————
test('D. robustesse : entités absurdes et entrées cassées, aucune exception', async (t) => {
  const weird = [
    '&amp;amp;amp;amp;amp;amp;amp;amp;amp;amp;amp;',
    '&nbsp;'.repeat(40),
    '&#0;&#x0;&#xD800;&#1114112;&#999999999;',
    '&unknownentity;&anotherone;',
    'Titre\u0000avec\u0001contrôle',
    '\uD800titre\uDFFF',
    'A'.repeat(2000) + '&nbsp;',
    '&&&;;;&&amp;&',
    '&AMP;&Nbsp;&NBSP;',
    '&lt;script&gt;alert(1)&lt;/script&gt;',
    '&amp;'.repeat(200),
    '&#x1F600;&#128512;',
  ];
  for (let i = 0; i < 500; i++) {
    await t.test('cas D' + i, () => {
      const title = weird[i % weird.length];
      const desc = weird[(i + 3) % weird.length];
      let items;
      assert.doesNotThrow(() => {
        items = parseRssItems(rssItem({ title, desc, source: 'Test' }));
      }, 'parsing en exception');
      assert.ok(Array.isArray(items), 'résultat non tableau');
      for (const it of items) {
        assert.strictEqual(typeof it.title, 'string');
        assert.strictEqual(typeof it.desc, 'string');
        assert.ok(it.title.length <= 4000, 'titre non borné');
        assert.ok(!/&nbsp;/u.test(it.title), '« &nbsp; » littéral');
        assert.ok(!/&nbsp;/u.test(it.desc), '« &nbsp; » littéral');
        const built = buildItem({ ...it, link: it.link || 'https://ex.tld/d', dateRaw: 'Sun, 13 Dec 2026 10:00:00 GMT' }, SRC, NOW);
        if (built) assert.doesNotThrow(() => buildComponents(built), 'rendu en exception');
      }
    });
  }
});

// — E. non-régressions exactes ————————————————————————————————————————
test('E. non-régressions exactes', async (t) => {
  await t.test('capture d’écran : « Pokémon&nbsp;&nbsp;Seriously »', () => {
    const title =
      'Quiz : Sacha t’emmène en voyage si tu relies ces 8 dresseurs à leur Pokémon&amp;nbsp;&amp;nbsp;Seriously';
    const items = parseRssItems(rssItem({ title, source: 'Seriously' }));
    const item = buildItem(
      { ...items[0], dateRaw: 'Sun, 13 Dec 2026 10:00:00 GMT' },
      SRC,
      NOW,
    );
    assert.strictEqual(
      item.title,
      'Quiz : Sacha t’emmène en voyage si tu relies ces 8 dresseurs à leur Pokémon',
      'titre non nettoyé',
    );
    const heading = buildComponents(item)[0].components
      .filter((c) => c.type === 10)
      .map((c) => c.content)
      .find((x) => x.startsWith('## '));
    assert.ok(!heading.includes('&nbsp'), 'entité encore dans le message');
    assert.ok(!heading.includes('Seriously'), 'média encore collé au titre');
  });

  await t.test('entité seule dans le titre : item ignoré, pas de carte vide', () => {
    const items = parseRssItems(rssItem({ title: '&nbsp;&amp;nbsp;', desc: 'x' }));
    assert.strictEqual(items.length, 0);
  });

  await t.test('double encodage de l’esperluette', () => {
    const items = parseRssItems(rssItem({ title: 'Crise &amp;amp; coupures', desc: 'x' }));
    assert.strictEqual(items[0].title, 'Crise & coupures');
  });

  await t.test('les opérateurs « < » et « > » survivent au décodage', () => {
    const items = parseRssItems(
      rssItem({ title: 'Résultats &amp;lt; 5 % mais &amp;gt; 3 %', desc: 'x' }),
    );
    assert.strictEqual(items[0].title, 'Résultats < 5 % mais > 3 %');
  });

  await t.test('ancien format « Titre - Site » toujours nettoyé', () => {
    const items = parseRssItems(rssItem({ title: 'Un titre assez long pour rester - Le Monde', source: 'Le Monde' }));
    const item = buildItem(
      { ...items[0], dateRaw: 'Sun, 13 Dec 2026 10:00:00 GMT' },
      SRC,
      NOW,
    );
    assert.strictEqual(item.title, 'Un titre assez long pour rester');
  });

  await t.test('« selon Le Figaro » : le média reste dans la phrase', () => {
    const items = parseRssItems(
      rssItem({ title: 'Le gouvernement dément les fuites selon Le Figaro', source: 'Le Figaro' }),
    );
    const item = buildItem(
      { ...items[0], dateRaw: 'Sun, 13 Dec 2026 10:00:00 GMT' },
      SRC,
      NOW,
    );
    assert.strictEqual(item.title, 'Le gouvernement dément les fuites selon Le Figaro');
  });

  await t.test('nombreuses entités : décodage borné, texte intact', () => {
    const items = parseRssItems(
      rssItem({ title: '&amp;amp;amp;amp;amp;amp;amp;amp;amp;amp;', desc: 'x' }),
    );
    assert.strictEqual(items.length, 1);
    assert.ok(!ENTITY_LEFTOVER.test(items[0].title), 'entité résiduelle');
  });
});
