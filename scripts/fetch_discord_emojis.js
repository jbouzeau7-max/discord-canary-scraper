#!/usr/bin/env node
'use strict';
/**
 * Récupère tous les emojis Unicode de Discord tels qu'ils sont livrés dans le
 * dernier build Canary, et les range dans discord-emojis/ :
 *
 *   svg/<codepoints>.svg  un fichier par emoji (variantes de teint incluses),
 *                         téléchargé depuis canary.discord.com/assets/
 *   index.json            build, nom(s), caractère, catégorie, version
 *                         Unicode, teint, fichier, URL d'origine
 *
 * Tout vient du build : la liste (module JSON « emojis » du client), la table
 * « ./<codepoints>.svg » → module webpack, puis module → /assets/<hash>.svg.
 * Aucun emoji n'est deviné ni pris ailleurs : un emoji sans SVG dans le build
 * est seulement signalé dans index.json (champ missing).
 *
 *   README.md             mode d'emploi + attribution
 *   GALERIE.md            aperçu de tous les emojis par catégorie
 *
 * Usage :
 *   npm run emojis
 *   node scripts/fetch_discord_emojis.js            (dossier par défaut)
 *   DISCORD_EMOJIS_DIR=/tmp/x node scripts/fetch_discord_emojis.js
 *
 * Graphismes : Twemoji, © Twitter Inc. et contributeurs, CC-BY 4.0.
 */
const fs = require('fs');
const path = require('path');

const ORIGIN = 'https://canary.discord.com';
const OUT = process.env.DISCORD_EMOJIS_DIR || path.join(__dirname, '..', 'discord-emojis');
const CONCURRENCY = 16;
const TIMEOUT_MS = 30000;
const TONES = { '1f3fb': 1, '1f3fc': 2, '1f3fd': 3, '1f3fe': 4, '1f3ff': 5 };

/**
 * Décode le contenu d'une chaîne JS entre apostrophes (sans les apostrophes),
 * sans rien exécuter : \uXXXX, \u{…}, \xXX, \n… et les échappements simples.
 */
function decodeJsString(raw) {
  const SIMPLE = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v', 0: '\0' };
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (c !== '\\') { out += c; continue; }
    const n = raw[++i];
    if (n === 'u' && raw[i + 1] === '{') {
      const close = raw.indexOf('}', i);
      out += String.fromCodePoint(parseInt(raw.slice(i + 2, close), 16));
      i = close;
    } else if (n === 'u') {
      out += String.fromCharCode(parseInt(raw.slice(i + 1, i + 5), 16));
      i += 4;
    } else if (n === 'x') {
      out += String.fromCharCode(parseInt(raw.slice(i + 1, i + 3), 16));
      i += 2;
    } else if (n === '\r' || n === '\n') {
      if (n === '\r' && raw[i + 1] === '\n') i++;
    } else {
      out += Object.prototype.hasOwnProperty.call(SIMPLE, n) ? SIMPLE[n] : n;
    }
  }
  return out;
}

/** Données emoji du client (`JSON.parse('{"emojis":[…]…}')`), ou null. */
function parseEmojiData(js) {
  const marker = "JSON.parse('{\"emojis\":[";
  const start = js.indexOf(marker);
  if (start < 0) return null;
  const from = start + "JSON.parse('".length;
  // fin de la chaîne : première apostrophe non échappée
  let i = from;
  for (; i < js.length; i++) {
    if (js[i] === '\\') { i++; continue; }
    if (js[i] === "'") break;
  }
  const data = JSON.parse(decodeJsString(js.slice(from, i)));
  return Array.isArray(data.emojis) ? data : null;
}

/** Contexte webpack des SVG : `"./1f600.svg":"864175"` → Map fichier → id. */
function parseSvgContext(js) {
  const map = new Map();
  for (const m of js.matchAll(/"\.\/([0-9a-f]+(?:-[0-9a-f]+)*)\.svg":"?(\d+)"?/g)) map.set(m[1], m[2]);
  return map;
}

/**
 * Modules d'asset : `864175(e){e.exports="/assets/<hash>.svg"}` → Map id → chemin
 * (id aussi sous forme `354e3`).
 */
function parseAssetModules(js) {
  const map = new Map();
  const re = /(?:^|[,{;\s])(\d+(?:e\d+)?)(?:\s*:\s*(?:function\s*)?|\s*)\((\w+)(?:,\w+)*\)\s*(?:=>\s*)?\{\s*\2\.exports\s*=\s*(?:\w+\.p\s*\+\s*)?"(\/assets\/[0-9a-f]+\.svg|[0-9a-f]+\.svg)"/g;
  for (const m of js.matchAll(re)) {
    const p = m[3].startsWith('/') ? m[3] : '/assets/' + m[3];
    // Les ids ronds sont minifiés en notation exponentielle : 354e3 = 354000.
    map.set(String(Number(m[1])), p);
  }
  return map;
}

/** Nom de fichier Twemoji : codepoints en hexa, FE0F retiré hors séquences ZWJ. */
function codepointsOf(surrogates) {
  const cps = [...String(surrogates)].map((c) => c.codePointAt(0).toString(16));
  const zwj = cps.includes('200d');
  return (zwj ? cps : cps.filter((c) => c !== 'fe0f')).join('-');
}

/** Caractère(s) d'un nom de fichier « 1f468-200d-1f384 ». */
function emojiFromFile(file) {
  return String.fromCodePoint(...file.split('-').map((h) => parseInt(h, 16)));
}

/** Toutes les entrées emoji (parents puis variantes de teint), avec catégorie. */
function flattenEmojis(data) {
  const categoryOf = (idx) => {
    for (const [cat, range] of Object.entries(data.emojisByCategory || {})) {
      if (Array.isArray(range) && idx >= range[0] && idx < range[1]) return cat;
    }
    return null;
  };
  const parentOf = new Map();
  data.emojis.forEach((e, idx) => {
    for (const child of e.diversityChildren || []) parentOf.set(child, idx);
  });
  return data.emojis.map((e, idx) => {
    const parent = parentOf.has(idx) ? parentOf.get(idx) : null;
    const tones = (e.diversity || []).map((d) => TONES[d]).filter(Boolean);
    return {
      name: e.names[0],
      names: e.names,
      emoji: e.surrogates,
      category: categoryOf(parent === null ? idx : parent),
      unicodeVersion: e.unicodeVersion ?? null,
      skinTone: tones.length ? tones : null,
      parent: parent === null ? null : data.emojis[parent].names[0],
      file: codepointsOf(e.surrogates),
    };
  });
}

/**
 * Associe chaque emoji à son SVG du build. Essaie le nom Twemoji, puis la
 * forme avec FE0F (quelques fichiers la gardent), puis sans aucun FE0F.
 */
function resolveEmojis(entries, svgContext, assetModules) {
  const resolved = [];
  const missing = [];
  for (const e of entries) {
    const cps = [...e.emoji].map((c) => c.codePointAt(0).toString(16));
    const candidates = [e.file, cps.join('-'), cps.filter((c) => c !== 'fe0f').join('-')];
    let asset = null;
    let file = null;
    for (const c of candidates) {
      const id = svgContext.get(c);
      if (id && assetModules.has(id)) { asset = assetModules.get(id); file = c; break; }
    }
    if (asset) resolved.push({ ...e, file, asset });
    else missing.push(e.name);
  }
  return { resolved, missing };
}

/** JSON lisible et diff-friendly : une ligne par emoji. */
function formatIndex(index) {
  const lines = [];
  for (const [k, v] of Object.entries(index)) {
    if (Array.isArray(v) && v.length && typeof v[0] === 'object') {
      lines.push(`  ${JSON.stringify(k)}: [\n${v.map((e) => '    ' + JSON.stringify(e)).join(',\n')}\n  ]`);
    } else {
      lines.push(`  ${JSON.stringify(k)}: ${JSON.stringify(v)}`);
    }
  }
  return '{\n' + lines.join(',\n') + '\n}\n';
}

const CATEGORY_LABELS = {
  people: 'Personnes',
  nature: 'Nature',
  food: 'Nourriture',
  activity: 'Activités',
  travel: 'Voyages',
  objects: 'Objets',
  symbols: 'Symboles',
  flags: 'Drapeaux',
};

function renderReadme(index) {
  const tones = index.emojis.filter((e) => e.parent).length;
  const rows = Object.entries(index.categories)
    .map(([c, n]) => `| ${CATEGORY_LABELS[c] || c} | ${n} |`).join('\n');
  return `# Emojis Discord (build Canary ${index.buildNumber})

Tous les emojis Unicode intégrés à Discord, extraits du build Canary
**${index.buildNumber}** (\`${String(index.versionHash).slice(0, 10)}\`), relevé du ${index.fetchedAt.slice(0, 10)}.

- **${index.count}** emojis nommés : ${index.count - tones} de base + ${tones} variantes de teint
- **${index.extras.length}** SVG présents dans le build hors de la liste nommée (voir \`extras\`)
- **${index.files}** fichiers SVG au total dans [\`svg/\`](svg/)
- Aperçu visuel : [GALERIE.md](GALERIE.md)

| Catégorie | Emojis (hors teints) |
| --- | ---: |
${rows}

## Fichiers

- \`svg/<codepoints>.svg\` : le SVG exact servi par Discord. Nom = codepoints
  Unicode en hexadécimal séparés par \`-\` (ex. \`1f600.svg\` = 😀).
- \`index.json\` : une entrée par emoji :
  \`name\` (nom Discord, \`:name:\`), \`names\` (alias), \`emoji\` (caractère),
  \`category\`, \`unicodeVersion\`, \`skinTone\` (1 à 5, ou \`null\`),
  \`parent\` (emoji de base d'une variante de teint), \`file\`, \`url\` (asset
  d'origine sur canary.discord.com).

## Mettre à jour

\`\`\`sh
npm run emojis
\`\`\`

Le script relit le dernier build Canary et remplace le contenu de ce dossier
(les SVG disparus du build sont supprimés).

## Licence

Graphismes **Twemoji** : © Twitter, Inc. et autres contributeurs, sous licence
[CC-BY 4.0](https://creativecommons.org/licenses/by/4.0/), tels que distribués
par Discord. Noms et catégories : données du client Discord.
`;
}

function renderGallery(index) {
  const parts = [`# Galerie des emojis Discord (build ${index.buildNumber})\n`,
    'Emojis de base uniquement (les variantes de teint sont dans `index.json`). Survoler une image pour voir son nom.\n'];
  for (const cat of Object.keys(index.categories)) {
    const list = index.emojis.filter((e) => e.category === cat && !e.parent);
    parts.push(`## ${CATEGORY_LABELS[cat] || cat} (${list.length})\n`);
    parts.push(list.map((e) => `<img src="${e.file}" width="32" height="32" alt="${e.emoji}" title=":${e.name}:">`).join(' ') + '\n');
  }
  if (index.extras.length) {
    parts.push(`## Hors liste (${index.extras.length})\n`);
    parts.push(index.extras.map((e) => `<img src="${e.file}" width="32" height="32" alt="${e.emoji}" title="${e.file}">`).join(' ') + '\n');
  }
  return parts.join('\n');
}

async function fetchText(url, fetchImpl) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, { signal: ctl.signal });
    if (!res.ok) throw new Error('HTTP ' + res.status + ' ' + url);
    return await res.text();
  } finally {
    clearTimeout(t);
  }
}

async function pool(items, n, fn) {
  let next = 0;
  const workers = Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      await fn(items[i], i);
    }
  });
  await Promise.all(workers);
}

async function withRetry(fn, attempts = 3) {
  let err;
  for (let i = 0; i < attempts; i++) {
    try { return await fn(); } catch (e) { err = e; await new Promise((r) => setTimeout(r, 500 * (i + 1))); }
  }
  throw err;
}

async function main({ fetchImpl = fetch, out = OUT, log = console.log, minSvg = 1000 } = {}) {
  const canary = require('../src/lib/canary');
  const html = await canary.fetchAppHtml(4, fetchImpl);
  const env = canary.parseGlobalEnv ? canary.parseGlobalEnv(html) : {};
  const buildNumber = (html.match(/"?BUILD_NUMBER"?\s*:\s*"?(\d+)/) || [])[1] || env.BUILD_NUMBER || null;
  const versionHash = (html.match(/"?VERSION_HASH"?\s*:\s*"([0-9a-f]+)"/) || [])[1] || env.VERSION_HASH || null;
  const scripts = canary.extractAssetUrls(html).js;
  log(`build ${buildNumber} · ${scripts.length} scripts JS`);

  let data = null;
  const svgContext = new Map();
  const assetModules = new Map();
  await pool(scripts, 8, async (url) => {
    const js = await withRetry(() => fetchText(url, fetchImpl));
    if (!data && js.includes('{"emojis":[')) data = parseEmojiData(js);
    if (js.includes('.svg":')) for (const [k, v] of parseSvgContext(js)) svgContext.set(k, v);
    if (js.includes('e.exports="/assets/') || js.includes('.exports=')) {
      for (const [k, v] of parseAssetModules(js)) assetModules.set(k, v);
    }
  });
  if (!data) throw new Error('données emoji introuvables dans le build');
  if (svgContext.size < minSvg) throw new Error('table des SVG emoji introuvable (' + svgContext.size + ')');

  const { resolved, missing } = resolveEmojis(flattenEmojis(data), svgContext, assetModules);
  log(`${data.emojis.length} emojis · ${resolved.length} SVG trouvés · ${missing.length} sans SVG`);

  const svgDir = path.join(out, 'svg');
  fs.mkdirSync(svgDir, { recursive: true });
  const wanted = new Map(resolved.map((e) => [e.file, e.asset]));
  // SVG emoji présents dans le build mais absents de la liste nommée
  // (composants de coiffure, séquences pas encore exposées…) : gardés aussi.
  const extras = [];
  for (const [file, id] of svgContext) {
    if (!wanted.has(file) && assetModules.has(id)) {
      wanted.set(file, assetModules.get(id));
      extras.push({ file: 'svg/' + file + '.svg', emoji: emojiFromFile(file), url: ORIGIN + assetModules.get(id) });
    }
  }
  extras.sort((a, b) => a.file.localeCompare(b.file));
  // Retire les SVG d'un build précédent qui n'existent plus.
  for (const f of fs.readdirSync(svgDir)) {
    if (f.endsWith('.svg') && !wanted.has(f.slice(0, -4))) fs.unlinkSync(path.join(svgDir, f));
  }
  let done = 0;
  await pool([...wanted], CONCURRENCY, async ([file, asset]) => {
    const svg = await withRetry(() => fetchText(ORIGIN + asset, fetchImpl));
    if (!/<svg[\s>]/i.test(svg)) throw new Error('réponse non SVG pour ' + file);
    fs.writeFileSync(path.join(svgDir, file + '.svg'), svg.trimEnd() + '\n');
    if (++done % 500 === 0) log(`  ${done}/${wanted.size}`);
  });

  const index = {
    source: ORIGIN + '/app',
    buildNumber: buildNumber ? Number(buildNumber) : null,
    versionHash,
    fetchedAt: new Date().toISOString(),
    license: 'Twemoji graphics CC-BY 4.0 (https://creativecommons.org/licenses/by/4.0/)',
    count: resolved.length,
    files: wanted.size,
    categories: Object.fromEntries(Object.keys(data.emojisByCategory || {}).map((c) => [c, resolved.filter((e) => e.category === c && !e.parent).length])),
    missing,
    extras,
    emojis: resolved.map((e) => ({
      name: e.name,
      names: e.names,
      emoji: e.emoji,
      category: e.category,
      unicodeVersion: e.unicodeVersion,
      skinTone: e.skinTone,
      parent: e.parent,
      file: 'svg/' + e.file + '.svg',
      url: ORIGIN + e.asset,
    })),
  };
  fs.writeFileSync(path.join(out, 'index.json'), formatIndex(index));
  fs.writeFileSync(path.join(out, 'README.md'), renderReadme(index));
  fs.writeFileSync(path.join(out, 'GALERIE.md'), renderGallery(index));
  log(`écrit : ${wanted.size} SVG (${extras.length} hors liste) + index.json dans ${path.relative(process.cwd(), out) || out}`);
  return index;
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err && err.stack ? err.stack : err);
    process.exit(1);
  });
}

module.exports = {
  decodeJsString,
  parseEmojiData,
  parseSvgContext,
  parseAssetModules,
  codepointsOf,
  emojiFromFile,
  flattenEmojis,
  resolveEmojis,
  formatIndex,
  renderReadme,
  renderGallery,
  main,
};
