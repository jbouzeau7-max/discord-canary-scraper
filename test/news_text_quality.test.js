/**
 * Campagne « qualité des messages » du salon world-updates (~4100 cas).
 *
 * Objectif : verrouiller le rendu des cartes d'actu, en particulier le défaut
 * signalé — une phrase coupée en plein milieu, qui « ne se finit pas » et ne
 * veut plus rien dire en fin de message. Chaque famille balaie un espace
 * d'entrées reproductible (PRNG à graine fixe) :
 *  - A. summarize           : troncature lisible (phrase > proposition > mot)
 *  - B. cleanDesc           : nettoyage des descriptions de flux
 *  - C. titres rendus       : limite, échappement Markdown, pas de mot coupé
 *  - D. résumés rendus      : citation, échappement, aucune balise brute
 *  - E. structure par étapes: full / no-image / minimal cohérents
 *  - F. parsing RSS         : entités, CDATA, opérateurs « < » « > », balises
 *  - G. déduplication       : fusion, déterminisme, comptabilité des items
 *  - H. plafonds pickItems  : anti-spam par run / catégorie / source
 *  - I. robustesse          : entrées absurdes, jamais d'exception
 *
 * Invariants garantis : un texte affiché ne finit jamais au milieu d'un mot,
 * jamais sur un mot outil orphelin (« du… », « the… »), toujours par une
 * ponctuation, et reste un préfixe exact de la source (aucun caractère inventé).
 */
const test = require('node:test');
const assert = require('node:assert');

const {
  buildComponents,
  buildItem,
  cleanDesc,
  dedupeSimilar,
  pickItems,
  parseRssItems,
  similarity,
  summarize,
} = require('../src/news');

/** PRNG mulberry32 : cas reproductibles, mêmes numéros de cas en cas d'échec. */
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

/** Texte sans son « … » final ni sa ponctuation finale : la partie « mots ». */
const stripTail = (s) => s.replace(/…$/u, '').replace(/[.,;:!?»"'\u2019]+$/u, '');

/** Mots outils : un texte ne doit jamais se terminer là-dessus. */
const DANGLING =
  /(?:^|\s)(le|la|les|un|une|des|du|de|d|l|et|ou|ni|à|a|au|aux|en|dans|sur|sous|par|pour|avec|sans|chez|vers|entre|depuis|que|qui|quoi|dont|où|ce|cet|cette|ces|son|sa|ses|leur|leurs|notre|nos|votre|vos|the|an|of|to|in|on|for|and|as|at|by|from|with|its|it|his|her|their|this|that)\s*…$/iu;

const WORDS = [
  'le', 'la', 'les', 'un', 'une', 'des', 'de', 'du', 'et', 'ou', 'à', 'au', 'aux',
  'en', 'dans', 'sur', 'par', 'pour', 'avec', 'sans', 'selon', 'après', 'avant',
  'monde', 'climat', 'séisme', 'janvier', 'iPhone', 'Apple', 'Mbappé', 'ouragan',
  'tropicaux', 'services', 'météorologiques', 'recherche', 'découverte', 'analyse',
  'résultat', 'victoire', 'défaite', 'équipe', 'match', 'saison', 'économie',
  'marché', 'technologie', 'intelligence', 'artificielle', 'film', 'série',
  'album', 'artiste', 'scientifiques', 'étude', 'publiée', 'experts',
  'environnement', 'énergie', 'santé', 'école', 'ville', 'pays', 'région',
  'frontière', 'accord', 'négociations', 'Genève', 'Paris', 'Londres', '2026',
  '12', '%', '3,5', 'hausse', 'baisse', 'record', 'finale', 'annonce',
];

/** Phrase terminée : longueur variable, ponctuation finale réelle. */
function sentence(rand, minWords = 4, maxWords = 20) {
  const n = int(rand, minWords, maxWords);
  const words = [];
  for (let i = 0; i < n; i++) words.push(pick(rand, WORDS));
  return words.join(' ') + pick(rand, ['.', '.', '.', '.', '!', '?']);
}

/** Paragraphe de plusieurs phrases (texte réel de flux). */
function prose(rand, minSentences = 2, maxSentences = 10) {
  const n = int(rand, minSentences, maxSentences);
  const out = [];
  for (let i = 0; i < n; i++) out.push(sentence(rand));
  return out.join(' ');
}

/** Une seule phrase interminable, sans ponctuation : force la coupe au mot. */
function runOn(rand, minWords = 90, maxWords = 220) {
  const n = int(rand, minWords, maxWords);
  const words = [];
  for (let i = 0; i < n; i++) words.push(pick(rand, WORDS));
  return words.join(' ');
}

/** Phrase longue mais ponctuée de virgules : force la coupe à la proposition. */
function commaRun(rand, minWords = 80, maxWords = 180) {
  const n = int(rand, minWords, maxWords);
  const words = [];
  for (let i = 0; i < n; i++) {
    words.push(pick(rand, WORDS));
    if (i > 0 && i % int(rand, 6, 12) === 0) words[words.length - 1] += ',';
  }
  return words.join(' ');
}

const NOW = Date.parse('2026-12-13T12:00:00Z');
const SRC = { id: 'src', cat: 'monde', name: 'Source' };

/** Un titre affiché est toujours un préfixe propre de la source. */
function assertReadablePrefix(plain, source, label) {
  const body = stripTail(plain);
  const full = collapse(source);
  if (body) {
    assert.ok(full.startsWith(body), `${label} : « ${plain} » n'est pas un préfixe de la source`);
    const next = full[body.length];
    assert.ok(
      next === undefined || !/[\p{L}\p{N}]/u.test(next),
      `${label} : mot coupé en plein milieu (« ${plain} »)`,
    );
  }
  assert.doesNotMatch(plain, /……/u, `${label} : double points de suspension`);
  assert.doesNotMatch(plain, DANGLING, `${label} : fin sur un mot outil orphelin (« ${plain} »)`);
}

// — A. summarize : troncature lisible ————————————————————————————————
test('A. summarize : coupe lisible, jamais de phrase suspendue', async (t) => {
  const rand = rng(0xa11ce);
  for (let i = 0; i < 700; i++) {
    await t.test('cas A' + i, () => {
      const mode = i % 4;
      const text =
        mode === 0 ? prose(rand) : mode === 1 ? runOn(rand) : mode === 2 ? prose(rand) + ' ' + runOn(rand, 40, 90) : commaRun(rand);
      const max = [120, 200, 300][i % 3];
      const full = collapse(text);
      const out = summarize(text, max);

      assert.strictEqual(typeof out, 'string');
      assert.ok(out.length <= max, `longueur ${out.length} > ${max}`);
      assert.strictEqual(summarize(text.replace(/\s+/g, ' '), max), out, 'résultat dépendant des espaces');

      if (full.length <= max) {
        // Rien à couper : le texte est rendu tel quel, sans retouche.
        assert.strictEqual(out, full);
        return;
      }
      // Coupé : le texte finit toujours par une ponctuation.
      assert.match(out, /[.!?…]$/u, `fin incompréhensible : « ${out.slice(-40)} »`);
      assertReadablePrefix(out, text, 'summarize');
    });
  }
});

// — B. cleanDesc : nettoyage des descriptions ————————————————————————
test('B. cleanDesc : nettoyage, dédoublonnage et coupe lisible', async (t) => {
  const rand = rng(0xb0000);
  for (let i = 0; i < 500; i++) {
    await t.test('cas B' + i, () => {
      const mode = i % 5;
      const title = 'Titre ' + sentence(rand, 3, 8).replace(/[.!?]$/u, '');
      let desc = prose(rand, 1, 6);
      if (mode === 1) desc = desc + ' Lire la suite';
      if (mode === 2) desc = desc + ' The post Apparition appeared first on Site.';
      if (mode === 3) desc = title + ' : ' + prose(rand, 1, 4);
      if (mode === 4) desc = commaRun(rand, 20, 90);
      const out = cleanDesc(desc, title);

      assert.strictEqual(typeof out, 'string');
      assert.ok(out.length <= 281, `longueur ${out.length} > 281`);
      assert.doesNotMatch(out, /……/u, 'double points de suspension');
      assert.strictEqual(cleanDesc(desc, title), out, 'résultat non déterministe');
      if (mode === 1) assert.ok(!/lire la suite/i.test(out), '« Lire la suite » non retiré');
      if (mode === 2) assert.ok(!/appeared first on/i.test(out), 'mention de source non retirée');
      if (mode === 3) assert.ok(!out.toLowerCase().startsWith(title.toLowerCase()), 'titre répété dans le résumé');
      if (!out) return;
      // Le résumé est toujours extrait de la description d'origine.
      assert.ok(collapse(desc).includes(stripTail(out)), 'texte inventé par cleanDesc');
      if (out.endsWith('…')) {
        assert.match(out, /[.!?…]$/u);
        assertReadablePrefix(out, desc, 'cleanDesc');
      }
    });
  }
});

// — C. titres rendus ————————————————————————————————————————————————
const unescapeMd = (s) => String(s).replace(/\\(.)/g, '$1');

function headingOf(item, stage = 'minimal') {
  const cards = buildComponents(item, { stage });
  const texts = cards[0].components.filter((c) => c.type === 10).map((c) => c.content);
  return texts.find((c) => c.startsWith('## '));
}

test('C. titres rendus : limite, échappement, jamais de mot coupé', async (t) => {
  const rand = rng(0xc0000);
  for (let i = 0; i < 500; i++) {
    await t.test('cas C' + i, () => {
      const mode = i % 5;
      let title = sentence(rand, 3, 30).replace(/[.!?]$/u, '');
      if (mode === 1) title = '*gras* _italique_ `code` | [lien] <b> ' + title;
      if (mode === 2) title = '  ' + title.replace(/ /g, '   ') + '  ';
      if (mode === 3) title = title + ' ' + runOn(rand, 20, 60);
      if (mode === 4) title = '😀 ' + title + ' ' + '😀'.repeat(int(rand, 1, 30));
      const item = { cat: 'monde', title, url: 'https://ex.tld/a' + i, desc: '', sourceName: 'S', date: NOW };
      const heading = headingOf(item);
      assert.match(heading, /^## /u);
      const withLink = heading.includes('](');
      const label = withLink ? heading.slice(4, heading.lastIndexOf('](')) : heading.slice(3);
      const plain = unescapeMd(label);
      const full = collapse(title) || 'Actualité';

      assert.ok(plain.length <= 161, `titre affiché trop long : ${plain.length}`);
      assert.doesNotMatch(label, /\n/u, 'retour ligne dans le titre');
      assert.ok(withLink, 'lien absent alors que l’URL est valide');
      if (['*', '_', '`', '[', ']', '<', '>', '|'].some((ch) => full.includes(ch))) {
        assert.ok(label.includes('\\'), 'caractères Markdown non échappés');
      }
      if (full.length <= 160) {
        assert.strictEqual(plain, full, 'titre tronqué sans raison');
      } else {
        assert.ok(plain.endsWith('…'), `titre coupé sans « … » : « ${plain} »`);
        assertReadablePrefix(plain, title, 'titre');
      }
    });
  }
});

// — D. résumés rendus ————————————————————————————————————————————————
function summaryOf(item, stage = 'no-image') {
  const cards = buildComponents(item, { stage });
  const texts = cards[0].components.filter((c) => c.type === 10).map((c) => c.content);
  return texts.find((c) => c.startsWith('> '));
}

test('D. résumés rendus : citation, échappement, aucune balise brute', async (t) => {
  const rand = rng(0xd0000);
  for (let i = 0; i < 500; i++) {
    await t.test('cas D' + i, () => {
      const mode = i % 4;
      let desc = prose(rand, 1, 6);
      if (mode === 1) desc = desc + ' *gras* <b>html</b> [lien](https://x.tld)';
      if (mode === 2) desc = runOn(rand, 60, 160);
      if (mode === 3) desc = desc + ' 10 % < 20 % > 5 %';
      const item = { cat: 'monde', title: 'Titre', url: 'https://ex.tld/a' + i, desc, sourceName: 'S', date: NOW };
      const content = summaryOf(item);
      assert.ok(content, 'résumé absent');
      assert.match(content, /^> /u);
      assert.ok(!content.includes('\n'), 'résumé sur plusieurs lignes');
      assert.doesNotMatch(content, /(?<!\\)<\/?[a-zA-Z]/u, 'balise non échappée dans le résumé');
      assert.doesNotMatch(content, /(?<!\\)[*_`]/u, 'Markdown non échappé dans le résumé');
      const plain = unescapeMd(content.slice(2));
      assert.strictEqual(plain, summarize(desc), 'rendu différent de summarize()');
      assert.ok(plain.length <= 300, `résumé trop long : ${plain.length}`);
      if (plain.length > 0 && collapse(desc).length > 300) {
        assert.match(plain, /[.!?…]$/u, `résumé suspendu : « ${plain.slice(-40)} »`);
      }
      if (/…$/u.test(plain)) assertReadablePrefix(plain, desc, 'résumé');
    });
  }
});

// — E. structure par étapes ——————————————————————————————————————————
test('E. structure : full / no-image / minimal cohérents', async (t) => {
  const rand = rng(0xe0000);
  for (let i = 0; i < 400; i++) {
    await t.test('cas E' + i, () => {
      const withImage = i % 3 !== 0;
      const withDesc = i % 4 !== 0;
      const url = i % 11 === 0 ? 'ftp://ex.tld/a' : 'https://ex.tld/a' + i;
      const item = {
        cat: pick(rand, ['monde', 'foot', 'tech', 'inconnue']),
        title: sentence(rand, 2, 12).replace(/[.!?]$/u, ''),
        url,
        desc: withDesc ? prose(rand, 1, 4) : '',
        image: withImage ? 'https://ex.tld/i' + i + '.jpg' : null,
        sourceName: 'Source',
        publisher: i % 5 === 0 ? 'Éditeur' : '',
        alsoBy: i % 7 === 0 ? ['Autre', 'Encore', 'Autre'] : [],
        date: NOW,
        breaking: i % 9 === 0,
      };
      for (const stage of ['full', 'no-image', 'minimal']) {
        const cards = buildComponents(item, { stage });
        assert.ok(Array.isArray(cards) && cards.length >= 1, `${stage} : aucune carte`);
        assert.strictEqual(cards[0].type, 17, `${stage} : conteneur attendu`);
        assert.ok(Number.isInteger(cards[0].accent_color), `${stage} : couleur invalide`);
        const comps = cards[0].components;
        assert.ok(comps.length > 0, `${stage} : conteneur vide`);
        for (const c of comps) {
          assert.ok([10, 12, 14].includes(c.type), `${stage} : composant inattendu ${c.type}`);
          if (c.type === 10) {
            assert.strictEqual(typeof c.content, 'string');
            assert.ok(c.content.length > 0, `${stage} : texte vide`);
            assert.ok(!c.content.includes('undefined'), `${stage} : « undefined » affiché`);
            assert.ok(!c.content.includes('null'), `${stage} : « null » affiché`);
            assert.ok(!c.content.includes('\n'), `${stage} : saut de ligne`);
          }
          if (c.type === 12) {
            assert.strictEqual(stage, 'full', `${stage} : image inattendue`);
            assert.match(c.items[0].media.url, /^https?:\/\//u);
          }
        }
        const hasImage = comps.some((c) => c.type === 12);
        const hasSummary = comps.some((c) => c.type === 10 && c.content.startsWith('> '));
        assert.strictEqual(hasImage, stage === 'full' && withImage, `${stage} : image incohérente`);
        assert.strictEqual(hasSummary, stage !== 'minimal' && withDesc, `${stage} : résumé incohérent`);
        const validUrl = url.startsWith('https://');
        assert.strictEqual(cards.length, validUrl ? 2 : 1, `${stage} : bouton incohérent`);
        if (cards.length === 2) {
          assert.ok(cards[1].components[0].url.length <= 512);
          assert.match(cards[1].components[0].url, /^https?:\/\//u);
        }
        // Un conteneur ne doit contenir que des valeurs sérialisables.
        assert.strictEqual(JSON.parse(JSON.stringify(cards)).length, cards.length);
      }
      // La version minimale reste un sous-ensemble textuel de la version complète.
      const fullTexts = buildComponents(item, { stage: 'full' })[0].components
        .filter((c) => c.type === 10)
        .map((c) => c.content);
      const minimalTexts = buildComponents(item, { stage: 'minimal' })[0].components
        .filter((c) => c.type === 10)
        .map((c) => c.content);
      for (const text of minimalTexts) assert.ok(fullTexts.includes(text), 'texte perdu en repli');
    });
  }
});

// — F. parsing RSS ——————————————————————————————————————————————————
const xmlEscape = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const numericEscape = (s) =>
  Array.from(String(s))
    .map((ch) => (ch.codePointAt(0) > 127 ? '&#' + ch.codePointAt(0) + ';' : ch))
    .join('');

function rssItem({ title, desc, date = 'Sun, 13 Dec 2026 10:00:00 GMT', link = 'https://ex.tld/a' }) {
  return (
    '<rss><channel><item><title>' +
    title +
    '</title><link>' +
    link +
    '</link><pubDate>' +
    date +
    '</pubDate><description>' +
    desc +
    '</description></item></channel></rss>'
  );
}

test('F. parsing RSS : entités, CDATA, opérateurs, balises', async (t) => {
  const rand = rng(0xf0000);
  for (let i = 0; i < 600; i++) {
    await t.test('cas F' + i, () => {
      const mode = i % 6;
      let text = sentence(rand, 3, 12);
      let xml;
      let expected;
      if (mode === 0) {
        // Texte simple : aucune perte, aucun caractère inventé.
        xml = rssItem({ title: xmlEscape(text), desc: xmlEscape(text) });
        expected = collapse(text);
      } else if (mode === 1) {
        // Opérateurs de comparaison : ils ne doivent pas être pris pour des balises.
        text = 'Une étude montre < 5 % de cas et > 3 % d erreurs. ' + text;
        xml = rssItem({ title: xmlEscape(text), desc: xmlEscape(text) });
        expected = collapse(text);
      } else if (mode === 2) {
        // Esperluettes, guillemets, apostrophes.
        text = 'R&D « ' + text + ' » & plus d\'infos "ici".';
        xml = rssItem({ title: xmlEscape(text), desc: xmlEscape(text) });
        expected = collapse(text);
      } else if (mode === 3) {
        // Entités numériques (accents, symboles).
        text = 'Résumé café naïve ' + text;
        xml = rssItem({ title: numericEscape(text), desc: numericEscape(text) });
        expected = collapse(text);
      } else if (mode === 4) {
        // CDATA : contenu brut, opérateurs conservés.
        text = 'Analyse < 10 % et > 20 % — ' + text;
        xml = rssItem({ title: '<![CDATA[' + text + ']]>', desc: '<![CDATA[' + text + ']]>' });
        expected = collapse(text);
      } else {
        // Balises HTML : retirées, texte intérieur conservé.
        text = 'alpha <b>gras</b> beta <a href="https://x.tld">lien</a> gamma';
        xml = rssItem({ title: xmlEscape(text), desc: xmlEscape(text) });
        expected = 'alpha gras beta lien gamma';
      }
      const items = parseRssItems(xml);
      assert.strictEqual(items.length, 1, 'item non parsé');
      assert.strictEqual(items[0].title, expected, `titre altéré (mode ${mode}) : ${items[0].title}`);
      assert.strictEqual(items[0].desc, expected, `description altérée (mode ${mode}) : ${items[0].desc}`);
      assert.doesNotMatch(items[0].title, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])/u, 'substitut isolé');
      assert.doesNotMatch(items[0].desc, /<\/?[a-zA-Z][^>]*>/u, 'balise non retirée');
      assert.ok(!items[0].title.includes('&lt;'), 'entité non décodée');
      assert.ok(!items[0].desc.includes('&amp;'), 'entité non décodée');
    });
  }
});

test('F bis. buildItem : URL normalisée, dates et titres préservés', async (t) => {
  const rand = rng(0xf0001);
  for (let i = 0; i < 120; i++) {
    await t.test('cas Fbis' + i, () => {
      const raw = {
        title: 'Titre ' + sentence(rand, 2, 10).replace(/[.!?]$/u, ''),
        link: 'https://ex.tld/a' + i + '?utm_source=x&id=' + i,
        dateRaw: new Date(NOW - int(rand, 0, 11) * 3600 * 1000).toISOString(),
        desc: prose(rand, 1, 3),
        sourceTag: '',
        image: null,
      };
      const item = buildItem(raw, SRC, NOW);
      assert.ok(item, 'item rejeté à tort');
      assert.strictEqual(item.url, 'https://ex.tld/a' + i + '?id=' + i, 'UTM non retirés');
      assert.strictEqual(item.title, collapse(raw.title), 'titre altéré');
      assert.ok(item.date <= NOW, 'date dans le futur');
      assert.ok(item.date >= NOW - 12 * 3600 * 1000, 'date trop ancienne acceptée');
      assert.strictEqual(item.keys.length, 2);
      assert.ok(item.keys.every((k) => /^[0-9a-f]{20}$/u.test(k)), 'clés invalides');
      assert.strictEqual(buildItem(raw, SRC, NOW).keys[0], item.keys[0], 'clé non déterministe');
    });
  }
});

// — G. déduplication ————————————————————————————————————————————————
test('G. déduplication : fusion, déterminisme, comptabilité', async (t) => {
  const rand = rng(0x90000);
  const titles = [
    'Real Madrid signs Mbappe on five-year deal',
    'Mbappe signs five-year deal with Real Madrid',
    'Séisme au Japon : un bilan provisoire',
    'Un séisme frappe le Japon, bilan provisoire',
    'Apple dévoile iOS 27',
    'Apple présente iOS 27 et ses nouveautés',
    'Le Sénat adopte la loi sur le climat',
    'Nouvelle victoire de Mbappé avec le Real',
  ];
  for (let i = 0; i < 400; i++) {
    await t.test('cas G' + i, () => {
      const n = int(rand, 0, 12);
      const items = [];
      for (let k = 0; k < n; k++) {
        const sharedKey = rand() < 0.2 ? 'k' + int(rand, 0, 3) : null;
        items.push({
          title: pick(rand, titles) + (rand() < 0.5 ? ' ' + int(rand, 1, 3) : ''),
          sourceId: 's' + int(rand, 0, 3),
          sourceName: 'Source' + int(rand, 0, 3),
          image: rand() < 0.5 ? 'https://ex.tld/i.jpg' : null,
          keys: sharedKey ? [sharedKey] : [],
        });
      }
      const before = items.map((it) => it.title);
      const { kept, dropped, groups } = dedupeSimilar(items);
      assert.strictEqual(kept.length + dropped.length, items.length, 'items perdus ou dupliqués');
      assert.strictEqual(groups.size, kept.length, 'groupes incohérents');
      assert.deepStrictEqual(items.map((it) => it.title), before, 'entrée modifiée');
      for (const owner of kept) {
        const group = groups.get(owner);
        assert.ok(Array.isArray(group) && group.length >= 1, 'groupe manquant');
        assert.strictEqual(group[0], owner);
        for (const member of group.slice(1)) {
          assert.strictEqual(
            member.sourceName === owner.sourceName || (owner.alsoBy || []).includes(member.sourceName),
            true,
            'source non créditée',
          );
        }
        if (group.some((m) => m.image)) assert.ok(owner.image, 'image de secours non reprise');
      }
      // Un même item n'apparaît que dans un seul groupe.
      const seen = new Set();
      for (const owner of kept) {
        for (const member of groups.get(owner)) {
          assert.ok(!seen.has(member), 'item présent dans deux groupes');
          seen.add(member);
        }
      }
      assert.strictEqual(seen.size, items.length, 'item non rattaché à un groupe');
      // Sans clé partagée, deux items gardés ne peuvent pas être quasi identiques.
      const keyless = items.every((it) => !it.keys.length);
      if (keyless) {
        for (let a = 0; a < kept.length; a++) {
          for (let b = a + 1; b < kept.length; b++) {
            assert.ok(
              similarity(kept[a].title, kept[b].title) < 0.6,
              `doublon non fusionné : « ${kept[a].title} » / « ${kept[b].title} »`,
            );
          }
        }
      }
      // Déterminisme : deux passes donnent le même résultat.
      const again = dedupeSimilar(items.map((it) => ({ ...it })));
      assert.deepStrictEqual(again.kept.map((it) => it.title), kept.map((it) => it.title));
      assert.strictEqual(again.dropped.length, dropped.length);
    });
  }
});

// — H. plafonds pickItems ————————————————————————————————————————————
test('H. pickItems : plafonds par run, catégorie et source', async (t) => {
  const rand = rng(0x80000);
  for (let i = 0; i < 300; i++) {
    await t.test('cas H' + i, () => {
      const n = int(rand, 0, 40);
      const items = [];
      for (let k = 0; k < n; k++) {
        items.push({
          title: 'Titre ' + k,
          cat: pick(rand, ['monde', 'foot', 'tech', 'crypto']),
          sourceId: 's' + int(rand, 0, 5),
        });
      }
      const opts = { maxPerRun: int(rand, 1, 12), maxPerCategory: int(rand, 1, 4), maxPerSource: int(rand, 1, 3) };
      const picked = pickItems(items, opts);
      assert.ok(picked.length <= opts.maxPerRun, 'plafond global dépassé');
      const perCat = new Map();
      const perSrc = new Map();
      for (const it of picked) {
        perCat.set(it.cat, (perCat.get(it.cat) || 0) + 1);
        perSrc.set(it.sourceId, (perSrc.get(it.sourceId) || 0) + 1);
      }
      for (const [, c] of perCat) assert.ok(c <= opts.maxPerCategory, 'plafond catégorie dépassé');
      for (const [, c] of perSrc) assert.ok(c <= opts.maxPerSource, 'plafond source dépassé');
      // L'ordre de la sélection suit l'ordre d'entrée.
      let cursor = 0;
      for (const it of picked) {
        const idx = items.indexOf(it, cursor);
        assert.ok(idx >= cursor, 'ordre de sélection incohérent');
        cursor = idx + 1;
      }
      assert.deepStrictEqual(pickItems(items, opts).map((it) => it.title), picked.map((it) => it.title), 'sélection non déterministe');
    });
  }
});

// — I. robustesse ———————————————————————————————————————————————————
test('I. robustesse : entrées absurdes, aucune exception', async (t) => {
  const rand = rng(0x70000);
  for (let i = 0; i < 200; i++) {
    await t.test('cas I' + i, () => {
      const garbage = [
        null,
        undefined,
        0,
        42,
        '',
        '   ',
        [],
        {},
        { title: 42 },
        { title: null, url: 42, desc: {}, date: 'hier', image: 42, alsoBy: 'nope', publisher: 42 },
        { title: 'Titre', url: 'javascript:alert(1)', desc: 'x', date: NaN },
        { title: 'Titre', url: 'https://ex.tld/a', desc: 'x'.repeat(5000), date: NOW },
        { title: '😀'.repeat(400), url: 'https://ex.tld/a', desc: '…', date: NOW },
      ];
      const item = i % 3 === 0 ? garbage[int(rand, 0, garbage.length - 1)] : {
        cat: pick(rand, ['monde', 'foot', 'inconnue']),
        title: pick(rand, ['Titre', '', null, 42, '😀']),
        url: pick(rand, ['https://ex.tld/a', 'ftp://x', '', null]),
        desc: pick(rand, ['Résumé.', '', null, 42]),
        image: pick(rand, [null, 'https://ex.tld/i.jpg', 'javascript:alert(1)', 42]),
        date: pick(rand, [NOW, NaN, 'hier', null]),
      };
      for (const stage of ['full', 'no-image', 'minimal']) {
        const cards = buildComponents(item, { stage });
        assert.ok(Array.isArray(cards) && cards.length >= 1);
        assert.strictEqual(cards[0].type, 17);
        for (const c of cards[0].components) {
          if (c.type === 10) assert.strictEqual(typeof c.content, 'string');
        }
        assert.doesNotThrow(() => JSON.stringify(cards));
      }
      assert.strictEqual(summarize(item && item.desc), summarize(item && item.desc));
      assert.strictEqual(typeof cleanDesc(item && item.desc, 'Titre'), 'string');
      const built = buildItem(garbage[int(rand, 0, garbage.length - 1)], SRC, NOW);
      assert.ok(built === null || typeof built === 'object', 'buildItem a produit autre chose');
      assert.deepStrictEqual(pickItems([]), []);
      assert.deepStrictEqual(dedupeSimilar([]).kept, []);
      assert.deepStrictEqual(parseRssItems(''), []);
      assert.deepStrictEqual(parseRssItems('<rss></rss>'), []);
      assert.strictEqual(cleanDesc(null, null), '');
      assert.strictEqual(summarize(null), '');
      assert.strictEqual(summarize('   '), '');
      assert.match(cleanDesc('Un résumé utile. Lire la suite', 'Titre'), /^Un résumé utile\.$/u);
    });
  }
});

// — J. non-régression des défauts signalés ————————————————————————————
test('J. non-régression : phrases et mots ne sont plus coupés n’importe où', async (t) => {
  await t.test('titre long : jamais coupé au milieu d’un mot', () => {
    const title = 'Mot '.repeat(38) + 'anticonstitutionnellement';
    const heading = headingOf({ cat: 'monde', title, url: 'https://ex.tld/a', desc: '', sourceName: 'S', date: NOW });
    const plain = unescapeMd(heading.slice(4, heading.lastIndexOf('](')));
    assert.ok(plain.endsWith('…'), plain);
    assert.ok(!/anticon/u.test(plain), 'mot coupé en plein milieu : ' + plain.slice(-30));
    assertReadablePrefix(plain, title, 'titre long');
  });

  await t.test('résumé : jamais de fin sur un mot outil', () => {
    const desc =
      'Les chercheurs de plusieurs universités européennes ont annoncé mardi une avancée majeure dans la ' +
      'compréhension des mécanismes qui régissent la formation des ouragans tropicaux, une découverte qui ' +
      'pourrait améliorer les modèles de prévision utilisés par les services météorologiques du monde entier ' +
      'selon les auteurs de l étude publiée cette semaine dans une revue scientifique internationale, avec ' +
      'des mesures effectuées sur plus de dix mille stations réparties sur tous les continents et des ' +
      'simulations numériques qui confirment la tendance observée depuis plusieurs décennies';
    const plain = unescapeMd(summaryOf({ cat: 'monde', title: 'Titre', url: 'https://ex.tld/a', desc, sourceName: 'S', date: NOW }).slice(2));
    assert.match(plain, /[.!?…]$/u, plain);
    assert.doesNotMatch(plain, DANGLING, 'fin incompréhensible : ' + plain.slice(-40));
    assertReadablePrefix(plain, desc, 'résumé');
  });

  await t.test('résumé court sans ponctuation finale : rendu tel quel, rien d’inventé', () => {
    const desc = 'Les négociations ont repris lundi à Genève autour du dossier climatique';
    const plain = unescapeMd(summaryOf({ cat: 'monde', title: 'Titre', url: 'https://ex.tld/a', desc, sourceName: 'S', date: NOW }).slice(2));
    assert.strictEqual(plain, desc);
  });

  await t.test('description : les opérateurs « < » et « > » ne sont plus avalés', () => {
    const text = 'Une étude montre < 5 % de cas et > 3 % d erreurs.';
    const xml =
      '<rss><channel><item><title>' + xmlEscape(text) + '</title><link>https://ex.tld/a</link>' +
      '<pubDate>Sun, 13 Dec 2026 10:00:00 GMT</pubDate><description>' + xmlEscape(text) +
      '</description></item></channel></rss>';
    const [item] = parseRssItems(xml);
    assert.strictEqual(item.title, text);
    assert.strictEqual(item.desc, text);
  });

  await t.test('item incomplet : aucune exception, aucun item fantôme', () => {
    for (const raw of [null, {}, { title: 42 }, { title: null, link: 42, dateRaw: null }]) {
      assert.strictEqual(buildItem(raw, SRC, NOW), null);
    }
    assert.ok(buildItem({ title: 'Titre', link: 'https://ex.tld/a', dateRaw: '2026-12-13T11:00:00Z' }, SRC, NOW));
  });
});
