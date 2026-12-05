'use strict';
// Rendu Components V2 : limites Discord, découpage sûr et conversion d'embeds.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const c = require('../src/lib/components_v2');

const texts = (msg) => msg.reduce((acc, comp) => acc.concat(
  (function walk(x) {
    if (!x || typeof x !== 'object') return [];
    const out = x.type === 10 ? [x.content] : [];
    return Array.isArray(x.components) ? out.concat(...x.components.map(walk)) : out;
  })(comp),
), []);

test('flags: IS_COMPONENTS_V2_FLAG vaut 1 << 15', () => {
  assert.equal(c.IS_COMPONENTS_V2_FLAG, 32768);
});

test('limites: constantes documentées', () => {
  assert.equal(c.TEXT_DISPLAY_MAX, 4000);
  assert.equal(c.CONTAINER_MAX_COMPONENTS, 10);
  assert.equal(c.MESSAGE_MAX_TEXT_CHARS, 3900);
});

test('componentTextLen: texte direct', () => {
  assert.equal(c.componentTextLen(c.textDisplay('abcd')), 4);
});

test('componentTextLen: ignore les types non texte', () => {
  assert.equal(c.componentTextLen({ type: 14, divider: true }), 0);
});

test('componentTextLen: additionne les enfants et l’accessoire', () => {
  const comp = {
    type: 17,
    components: [c.textDisplay('abc'), { type: 9, components: [c.textDisplay('de')] }],
    accessory: c.textDisplay('f'),
  };
  assert.equal(c.componentTextLen(comp), 6);
});

test('componentTextLen: entrée nulle ou primitive', () => {
  assert.equal(c.componentTextLen(null), 0);
  assert.equal(c.componentTextLen('abc'), 0);
});

test('textDisplay: contenu court inchangé', () => {
  assert.deepEqual(c.textDisplay('hi'), { type: 10, content: 'hi' });
});

test('textDisplay: tronque à 4000 avec ellipse', () => {
  const d = c.textDisplay('a'.repeat(5000));
  assert.equal(d.content.length, 4000);
  assert.ok(d.content.endsWith('…'));
});

test('textDisplay: ne coupe pas une paire de substituts', () => {
  const d = c.textDisplay('a'.repeat(3999) + '😀');
  assert.equal(/[\uD800-\uDBFF]$/.test(d.content), false);
  assert.ok(d.content.endsWith('…'));
});

test('textDisplay: convertit les valeurs non chaînes', () => {
  assert.equal(c.textDisplay(42).content, '42');
});

test('separator: valeurs par défaut', () => {
  assert.deepEqual(c.separator(), { type: 14, divider: true, spacing: 1 });
});

test('separator: paramètres personnalisés', () => {
  assert.deepEqual(c.separator(false, 2), { type: 14, divider: false, spacing: 2 });
});

test('container: sans couleur, aucune clé accent_color', () => {
  const box = c.container([c.textDisplay('x')]);
  assert.equal('accent_color' in box, false);
  assert.equal(box.type, 17);
});

test('container: couleur 0 conservée', () => {
  assert.equal(c.container([], 0).accent_color, 0);
});

test('mediaGalleryFromUrls: conserve les URL http(s)', () => {
  assert.deepEqual(c.mediaGalleryFromUrls(['https://a/x.png']), {
    type: 12,
    items: [{ media: { url: 'https://a/x.png' } }],
  });
});

test('mediaGalleryFromUrls: déduplique', () => {
  const g = c.mediaGalleryFromUrls(['https://a/x.png', ' https://a/x.png ']);
  assert.equal(g.items.length, 1);
});

test('mediaGalleryFromUrls: refuse les schémas non http', () => {
  assert.equal(c.mediaGalleryFromUrls(['file:///etc/passwd', 'javascript:alert(1)']), null);
});

test('mediaGalleryFromUrls: plafonne à quatre éléments', () => {
  const g = c.mediaGalleryFromUrls(['https://a/1', 'https://a/2', 'https://a/3', 'https://a/4', 'https://a/5']);
  assert.equal(g.items.length, 4);
});

test('mediaGalleryFromUrls: ignore les non-chaînes', () => {
  assert.equal(c.mediaGalleryFromUrls([null, 3, {}]), null);
});

test('mediaGalleryFromUrls: entrée nulle', () => {
  assert.equal(c.mediaGalleryFromUrls(null), null);
});

test('embedImageUrls: image puis miniature', () => {
  assert.deepEqual(c.embedImageUrls({ image: { url: 'i' }, thumbnail: { url: 't' } }), ['i', 't']);
});

test('embedImageUrls: embed vide', () => {
  assert.deepEqual(c.embedImageUrls({}), []);
  assert.deepEqual(c.embedImageUrls(null), []);
});

test('linkButton: tronque label et URL', () => {
  const b = c.linkButton('x'.repeat(200), 'https://a/' + 'y'.repeat(600));
  assert.equal(b.label.length, 80);
  assert.equal(b.url.length, 512);
  assert.equal(b.style, 5);
  assert.equal(b.type, 2);
});

test('dismissButton: bouton lien dans une rangée', () => {
  const b = c.dismissButton();
  assert.equal(b.type, 1);
  assert.equal(b.components.length, 1);
  assert.equal(b.components[0].style, 5);
});

test('dismissButton: label personnalisé', () => {
  assert.equal(c.dismissButton('Fermer').components[0].label, 'Fermer');
});

test('addDismissToMessages: aucun bouton ajouté (compat API)', () => {
  const msgs = [[c.textDisplay('x')]];
  assert.equal(c.addDismissToMessages(msgs), msgs);
});

test('chunkText: maxLen invalide lève RangeError', () => {
  assert.throws(() => c.chunkText('x', 0), RangeError);
  assert.throws(() => c.chunkText('x', -1), RangeError);
  assert.throws(() => c.chunkText('x', 1.5), RangeError);
});

test('chunkText: texte court en un morceau', () => {
  assert.deepEqual(c.chunkText('abc', 10), ['abc']);
});

test('chunkText: texte vide en un morceau vide', () => {
  assert.deepEqual(c.chunkText('', 10), ['']);
  assert.deepEqual(c.chunkText(null, 10), ['']);
});

test('chunkText: coupe sur un saut de ligne', () => {
  assert.deepEqual(c.chunkText('aaa\nbbb', 6), ['aaa\n', 'bbb']);
});

test('chunkText: coupe sur un espace quand aucun saut de ligne', () => {
  assert.deepEqual(c.chunkText('aaa bbb', 5), ['aaa ', 'bbb']);
});

test('chunkText: aucun séparateur, coupe brute', () => {
  assert.deepEqual(c.chunkText('abcdef', 3), ['abc', 'def']);
});

test('chunkText: ne coupe pas une paire de substituts', () => {
  const chunks = c.chunkText('😀😀', 3);
  assert.deepEqual(chunks, ['😀', '😀']);
});

test('chunkText: aucun morceau vide et concaténation préservée', () => {
  const src = 'lorem ipsum dolor sit amet '.repeat(60);
  const chunks = c.chunkText(src, 50);
  assert.ok(chunks.every((x) => x.length > 0));
  assert.equal(chunks.join(''), src);
});

test('chunkText: longueur de chaque morceau ≤ maxLen', () => {
  const chunks = c.chunkText('x'.repeat(1000), 37);
  assert.ok(chunks.every((x) => x.length <= 37));
});

test('chunkIntoMessages: un seul conteneur pour du texte court', () => {
  const msgs = c.chunkIntoMessages([c.textDisplay('hi')], 0x123);
  assert.equal(msgs.length, 1);
  assert.equal(msgs[0].length, 1);
  assert.equal(msgs[0][0].type, 17);
  assert.equal(msgs[0][0].accent_color, 0x123);
});

test('chunkIntoMessages: séparateur de tête supprimé', () => {
  const msgs = c.chunkIntoMessages([c.separator(), c.textDisplay('hi')]);
  assert.equal(msgs[0][0].components.length, 1);
  assert.equal(msgs[0][0].components[0].type, 10);
});

test('chunkIntoMessages: plafonne à 10 composants par conteneur', () => {
  const comps = Array.from({ length: 25 }, (_, i) => c.textDisplay('l' + i));
  const msgs = c.chunkIntoMessages(comps);
  assert.equal(msgs.length, 3);
  assert.ok(msgs.every((m) => m[0].components.length <= c.CONTAINER_MAX_COMPONENTS));
});

test('chunkIntoMessages: découpe un texte trop long en plusieurs messages', () => {
  const msgs = c.chunkIntoMessages([{ type: 10, content: 'a'.repeat(9000) }]);
  assert.equal(msgs.length, 3);
});

test('textDisplay seul plafonne à 4000 caractères (pas de division en amont)', () => {
  assert.equal(c.textDisplay('a'.repeat(9000)).content.length, 4000);
});

test('chunkIntoMessages: aucune entrée → aucune sortie', () => {
  assert.deepEqual(c.chunkIntoMessages([]), []);
});

test('buildSectionMessages: ignore une section sans lignes', () => {
  const msgs = c.buildSectionMessages({
    bn: '123',
    sections: [{ label: 'Vide', lines: [] }, { label: 'Plein', lines: ['a'] }],
  });
  assert.equal(msgs.length, 1);
  assert.ok(texts(msgs[0]).join('\n').includes('Plein'));
});

test('buildSectionMessages: aucune section → aucun message', () => {
  assert.deepEqual(c.buildSectionMessages({ bn: null, sections: [] }), []);
});

test('buildSectionMessages: accord singulier', () => {
  const msgs = c.buildSectionMessages({ bn: '1', sections: [{ label: 'S', lines: ['x'] }] });
  assert.ok(texts(msgs[0]).join('\n').includes('**1 élément**'));
});

test('buildSectionMessages: accord pluriel', () => {
  const msgs = c.buildSectionMessages({ bn: '1', sections: [{ label: 'S', lines: ['x', 'y'] }] });
  assert.ok(texts(msgs[0]).join('\n').includes('**2 éléments**'));
});

test('buildSectionMessages: préfixe Build omis sans numéro', () => {
  const msgs = c.buildSectionMessages({ bn: '', sections: [{ label: 'S', lines: ['x'] }] });
  assert.equal(texts(msgs[0]).join('\n').includes('Build '), false);
});

test('buildSectionMessages: count fourni remplace le nombre de lignes', () => {
  const msgs = c.buildSectionMessages({
    bn: null,
    sections: [{ label: 'S', count: 12, lines: ['x'] }],
  });
  assert.ok(texts(msgs[0]).join('\n').includes('**12 éléments**'));
});

test('buildSectionMessages: couleur reprise de la première section colorée', () => {
  const msgs = c.buildSectionMessages({
    bn: null,
    sections: [{ label: 'A', lines: ['x'] }, { label: 'B', lines: ['y'], color: 42 }],
  });
  assert.equal(msgs[0][0].accent_color, 42);
});

test('embedToComponents: embed vide produit un espace', () => {
  const msgs = c.embedToComponents({});
  assert.deepEqual(texts(msgs[0]), [' ']);
});

test('embedToComponents: auteur, titre et description rendus dans l’ordre', () => {
  const msgs = c.embedToComponents({
    author: { name: 'Auteur' },
    title: 'Titre',
    description: 'Desc',
  });
  const body = texts(msgs[0]).join('\n');
  assert.ok(body.indexOf('Auteur') < body.indexOf('Titre'));
  assert.ok(body.indexOf('Titre') < body.indexOf('Desc'));
});

test('embedToComponents: source http affichée', () => {
  const msgs = c.embedToComponents({ url: 'https://example.com/x' });
  assert.ok(texts(msgs[0]).join('\n').includes('Source : <https://example.com/x>'));
});

test('embedToComponents: URL avec identifiants non exposée', () => {
  const msgs = c.embedToComponents({ url: 'https://user:pass@example.com/x' });
  assert.equal(texts(msgs[0]).join('\n').includes('pass'), false);
});

test('embedToComponents: URL malformée ignorée sans jeter', () => {
  const msgs = c.embedToComponents({ url: 'http://[::1' , title: 'T' });
  assert.ok(texts(msgs[0]).join('\n').includes('T'));
});

test('embedToComponents: champs nommés en gras', () => {
  const msgs = c.embedToComponents({ fields: [{ name: 'N', value: 'V' }] });
  assert.ok(texts(msgs[0]).join('\n').includes('**N**\nV'));
});

test('embedToComponents: champ sans nom rendu brut', () => {
  const msgs = c.embedToComponents({ fields: [{ value: 'V' }] });
  assert.ok(texts(msgs[0]).join('\n').includes('V'));
});

test('embedToComponents: pied de page préfixé', () => {
  const msgs = c.embedToComponents({ footer: { text: 'pied' } });
  assert.ok(texts(msgs[0]).join('\n').includes('-# pied'));
});

test('embedToComponents: galerie d’images', () => {
  const msgs = c.embedToComponents({ image: { url: 'https://a/i.png' } });
  const flat = msgs[0][0].components;
  assert.ok(flat.some((x) => x.type === 12));
});

test('embedToComponents: couleur conservée', () => {
  const msgs = c.embedToComponents({ color: 7 });
  assert.equal(msgs[0][0].accent_color, 7);
});

test('embedsToComponents: sépare deux embeds', () => {
  const msgs = c.embedsToComponents([{ title: 'A' }, { title: 'B' }]);
  const seps = msgs[0][0].components.filter((x) => x.type === 14);
  assert.equal(seps.length, 1);
});

test('embedsToComponents: un seul embed sans séparateur', () => {
  const msgs = c.embedsToComponents([{ title: 'A' }]);
  assert.equal(msgs[0][0].components.filter((x) => x.type === 14).length, 0);
});

test('embedsToComponents: liste vide produit un espace', () => {
  const msgs = c.embedsToComponents([]);
  assert.deepEqual(texts(msgs[0]), [' ']);
});

test('embedsToComponents: couleur du premier embed coloré', () => {
  const msgs = c.embedsToComponents([{ title: 'A' }, { title: 'B', color: 99 }]);
  assert.equal(msgs[0][0].accent_color, 99);
});
