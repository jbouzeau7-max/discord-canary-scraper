'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const em = require('../scripts/fetch_discord_emojis');

// Extrait fidèle au format du build : chaîne JS entre apostrophes, \uXXXX.
const DATA = {
  emojis: [
    { names: ['grinning', 'grinning_face'], surrogates: '\u{1F600}', unicodeVersion: 6.1, spriteIndex: 0 },
    { names: ['relaxed'], surrogates: '\u263A\uFE0F', unicodeVersion: 1.1 },
    { names: ['thumbsup', '+1'], surrogates: '\u{1F44D}', hasDiversity: true, unicodeVersion: 6, diversityChildren: [4] },
    { names: ['flag_us'], surrogates: '\u{1F1FA}\u{1F1F8}', unicodeVersion: 6 },
    { names: ['thumbsup_tone1'], surrogates: '\u{1F44D}\u{1F3FB}', hasDiversityParent: true, diversity: ['1f3fb'], unicodeVersion: 8 },
    { names: ['man_detective'], surrogates: '\u{1F575}\uFE0F\u200D\u2642\uFE0F', unicodeVersion: 7 },
  ],
  emojisByCategory: { people: [0, 3], flags: [3, 4], extra: [5, 6] },
  nameToEmoji: {},
};

function jsLiteral(obj) {
  // comme le minifieur : non-ASCII en \uXXXX, apostrophes échappées
  return JSON.stringify(obj)
    .replace(/[\u007f-\uffff]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))
    .replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

const VENDOR = `"use strict";(self.webpackChunk=self.webpackChunk||[]).push([["123"],{
13474(e){e.exports=JSON.parse('${jsLiteral(DATA)}')},
354e3(e){e.exports="/assets/aaaa000000000001.svg"},
864175(e){e.exports="/assets/aaaa000000000002.svg"},
5: function(e,t,n){e.exports=n.p+"aaaa000000000003.svg"},
777(e){e.exports="/assets/notanemoji.png"}}]);`;

const WEB = `var m={"./1f600.svg":"864175","./263a.svg":"354000","./1f44d.svg":"5","./1f44d-1f3fb.svg":"901",` +
  `"./1f1fa-1f1f8.svg":"902","./1f575-fe0f-200d-2642-fe0f.svg":"903","./1f9b0.svg":"904"};` +
  `901(e){e.exports="/assets/bbbb000000000001.svg"},902(e){e.exports="/assets/bbbb000000000002.svg"},` +
  `903(e){e.exports="/assets/bbbb000000000003.svg"},904(e){e.exports="/assets/bbbb000000000004.svg"}`;

test('decodeJsString décode les échappements JS sans rien exécuter', () => {
  assert.strictEqual(em.decodeJsString("a\\'b\\\\c\\u00e9\\x41\\n\\u{1F600}"), "a'b\\cé" + 'A\n\u{1F600}');
  assert.strictEqual(em.decodeJsString('"); process.exit(1); ("'), '"); process.exit(1); ("');
});

test('parseEmojiData lit le module JSON des emojis', () => {
  const data = em.parseEmojiData(VENDOR);
  assert.strictEqual(data.emojis.length, 6);
  assert.strictEqual(data.emojis[1].surrogates, '\u263A\uFE0F');
  assert.strictEqual(data.emojis[3].surrogates, '\u{1F1FA}\u{1F1F8}');
  assert.strictEqual(em.parseEmojiData('var x = 1;'), null);
});

test('parseSvgContext et parseAssetModules (ids exponentiels, n.p + hash)', () => {
  const ctx = em.parseSvgContext(WEB);
  assert.strictEqual(ctx.size, 7);
  assert.strictEqual(ctx.get('1f600'), '864175');
  const mods = em.parseAssetModules(VENDOR + WEB);
  assert.strictEqual(mods.get('354000'), '/assets/aaaa000000000001.svg');
  assert.strictEqual(mods.get('5'), '/assets/aaaa000000000003.svg');
  assert.strictEqual(mods.get('904'), '/assets/bbbb000000000004.svg');
  assert.ok(!mods.has('777'), 'un PNG n’est pas un emoji');
});

test('codepointsOf suit la convention Twemoji pour FE0F', () => {
  assert.strictEqual(em.codepointsOf('\u263A\uFE0F'), '263a');
  assert.strictEqual(em.codepointsOf('\u{1F575}\uFE0F\u200D\u2642\uFE0F'), '1f575-fe0f-200d-2642-fe0f');
  assert.strictEqual(em.emojiFromFile('1f1fa-1f1f8'), '\u{1F1FA}\u{1F1F8}');
});

test('flattenEmojis + resolveEmojis : catégories, teints, parents, fichiers', () => {
  const entries = em.flattenEmojis(DATA);
  const tone = entries.find((e) => e.name === 'thumbsup_tone1');
  assert.deepStrictEqual([tone.parent, tone.category, tone.skinTone], ['thumbsup', 'people', [1]]);
  assert.strictEqual(entries.find((e) => e.name === 'flag_us').category, 'flags');
  const { resolved, missing } = em.resolveEmojis(entries, em.parseSvgContext(WEB), em.parseAssetModules(VENDOR + WEB));
  assert.deepStrictEqual(missing, []);
  assert.strictEqual(resolved.length, 6);
  assert.strictEqual(resolved.find((e) => e.name === 'relaxed').asset, '/assets/aaaa000000000001.svg');
});

test('main télécharge tout le build dans le dossier, sans réseau', async (t) => {
  t.mock.method(console, 'log', () => {});
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'emojis-'));
  fs.mkdirSync(path.join(out, 'svg'));
  fs.writeFileSync(path.join(out, 'svg', 'dead.svg'), '<svg/>');
  const html = '<!DOCTYPE html><html><head><script>window.GLOBAL_ENV = {"BUILD_NUMBER":"700001","VERSION_HASH":"abcdef0123"}</script>' +
    '<script src="/assets/vnd.js"></script><script src="/assets/web.js"></script></head><body><div id="app-mount"></div></body></html>';
  const pages = { '/assets/vnd.js': VENDOR, '/assets/web.js': WEB };
  const calls = [];
  const fakeFetch = async (url) => {
    const u = new URL(url);
    calls.push(u.pathname);
    let body;
    if (u.pathname === '/app') body = html;
    else if (pages[u.pathname]) body = pages[u.pathname];
    else if (u.pathname.endsWith('.svg')) body = `<svg xmlns="http://www.w3.org/2000/svg"><title>${u.pathname}</title></svg>`;
    else return { ok: false, status: 404, headers: new Map(), text: async () => '', body: null };
    return {
      ok: true, status: 200, headers: new Map(),
      text: async () => body,
      body: require('stream').Readable.from([Buffer.from(body)]),
    };
  };
  const index = await em.main({ fetchImpl: fakeFetch, out, log: () => {}, minSvg: 1 });
  assert.strictEqual(index.buildNumber, 700001);
  assert.strictEqual(index.count, 6);
  assert.strictEqual(index.files, 7);
  assert.deepStrictEqual(index.extras.map((e) => e.file), ['svg/1f9b0.svg']);
  const files = fs.readdirSync(path.join(out, 'svg')).sort();
  assert.ok(!files.includes('dead.svg'), 'les SVG retirés du build sont supprimés');
  assert.strictEqual(files.length, 7);
  assert.match(fs.readFileSync(path.join(out, 'svg', '263a.svg'), 'utf8'), /aaaa000000000001/);
  const saved = JSON.parse(fs.readFileSync(path.join(out, 'index.json'), 'utf8'));
  assert.deepStrictEqual(saved.emojis.map((e) => e.name), DATA.emojis.map((e) => e.names[0]));
  assert.match(fs.readFileSync(path.join(out, 'README.md'), 'utf8'), /CC-BY 4\.0/);
  assert.match(fs.readFileSync(path.join(out, 'GALERIE.md'), 'utf8'), /title=":grinning:"/);
  fs.rmSync(out, { recursive: true, force: true });
});
