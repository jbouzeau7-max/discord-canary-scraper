#!/usr/bin/env node
'use strict';
/**
 * Génère les photos de profil des webhooks : assets/webhook-avatars/<clé>.png
 * (512 × 512), une par identité de src/lib/webhook_identity.js, plus une
 * planche de contrôle (preview.png, non utilisée par Discord).
 *
 * Style unique pour les 37 identités : fond dégradé vif propre à chaque
 * rubrique, reflet doux en haut à gauche, anneaux décoratifs discrets, et une
 * grande icône blanche pleine avec ombre portée. L'icône reste dans le
 * cercle central : Discord affiche les avatars rognés en rond.
 *
 * Icônes : Phosphor Icons (licence MIT, https://phosphoricons.com).
 *
 * Usage :
 *   npm i --no-save @phosphor-icons/core@2 sharp
 *   node scripts/gen_avatars.js
 */
const fs = require('fs');
const path = require('path');

const OUT = path.join(__dirname, '..', 'assets', 'webhook-avatars');
const SIZE = 512;
const GLYPH = 276; // taille de l'icône (zone sûre dans le cercle Discord)
// « fill » : icônes pleines, lisibles à la taille réelle d'un avatar (≈ 40 px).
const WEIGHT = process.env.AVATAR_ICON_WEIGHT || 'fill';

/** clé → [icône Phosphor, couleur claire, couleur foncée] */
const AVATARS = {
  experiments: ['flask', '#A78BFA', '#5B21B6'],
  strings: ['text-aa', '#60A5FA', '#1E40AF'],
  routes: ['signpost', '#22D3EE', '#0E7490'],
  dismissible: ['cards', '#2DD4BF', '#0F766E'],
  apex: ['rocket-launch', '#818CF8', '#3730A3'],
  userRollouts: ['users-three', '#E879F9', '#86198F'],
  gistRollouts: ['code', '#34D399', '#047857'],
  blog: ['book-open-text', '#FBBF24', '#B45309'],
  alerts: ['warning', '#F87171', '#991B1B'],
  newsMonde: ['globe', '#38BDF8', '#075985'],
  newsEurope: ['globe-hemisphere-east', '#60A5FA', '#1E3A8A'],
  newsAmeriques: ['globe-hemisphere-west', '#4ADE80', '#166534'],
  newsAsie: ['globe-stand', '#FB923C', '#9A3412'],
  newsAfrique: ['sun-horizon', '#FACC15', '#A16207'],
  newsMoyenorient: ['mosque', '#C084FC', '#6B21A8'],
  newsSocial: ['chats-circle', '#F472B6', '#9D174D'],
  newsFoot: ['soccer-ball', '#4ADE80', '#14532D'],
  newsTech: ['devices', '#94A3B8', '#1E293B'],
  newsSpotify: ['headphones', '#4ADE80', '#0B6B30'],
  newsGaming: ['game-controller', '#A78BFA', '#4C1D95'],
  newsCinema: ['film-slate', '#FB7185', '#9F1239'],
  newsF1: ['flag-checkered', '#F87171', '#7F1D1D'],
  newsBasket: ['basketball', '#FDBA74', '#C2410C'],
  newsScience: ['atom', '#818CF8', '#312E81'],
  newsCrypto: ['currency-btc', '#FCD34D', '#92400E'],
  newsRap: ['microphone-stage', '#E879F9', '#4A044E'],
  newsIa: ['brain', '#67E8F9', '#155E75'],
  newsAnime: ['sparkle', '#F9A8D4', '#BE185D'],
  newsTennis: ['tennis-ball', '#BEF264', '#3F6212'],
  newsMma: ['boxing-glove', '#F87171', '#450A0A'],
  newsAuto: ['car-profile', '#7DD3FC', '#0C4A6E'],
  discordStatus: ['pulse', '#8B93FF', '#3C45A5'],
  phoenix: ['fire', '#FDBA74', '#B91C1C'],
  mobile: ['device-mobile-camera', '#93C5FD', '#1D4ED8'],
  quests: ['treasure-chest', '#FDE68A', '#B45309'],
  shop: ['shopping-bag', '#FDA4AF', '#881337'],
  ai: ['robot', '#5EEAD4', '#115E59'],
};

function iconsDir() {
  // Le package n'exporte pas package.json : on remonte depuis son point d'entrée.
  let dir = path.dirname(require.resolve('@phosphor-icons/core'));
  while (!fs.existsSync(path.join(dir, 'assets', WEIGHT))) {
    const up = path.dirname(dir);
    if (up === dir) throw new Error('@phosphor-icons/core : dossier assets/' + WEIGHT + ' introuvable');
    dir = up;
  }
  return path.join(dir, 'assets', WEIGHT);
}

/** Contenu interne du SVG Phosphor (viewBox 256), en blanc. */
function glyphInner(name) {
  const suffix = WEIGHT === 'regular' ? '' : `-${WEIGHT}`;
  const file = path.join(iconsDir(), `${name}${suffix}.svg`);
  const svg = fs.readFileSync(file, 'utf8');
  const inner = svg.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '');
  // Variante duotone (AVATAR_ICON_WEIGHT=duotone) : couche de fond plus présente.
  return inner.replace(/opacity="0\.2"/g, 'opacity="0.32"');
}

function avatarSvg(key) {
  const [icon, light, dark] = AVATARS[key];
  const scale = GLYPH / 256;
  const off = (SIZE - GLYPH) / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 ${SIZE} ${SIZE}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${light}"/>
      <stop offset="1" stop-color="${dark}"/>
    </linearGradient>
    <radialGradient id="glow" cx="0.3" cy="0.22" r="0.75">
      <stop offset="0" stop-color="#FFFFFF" stop-opacity="0.38"/>
      <stop offset="0.6" stop-color="#FFFFFF" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="shade" cx="0.75" cy="0.95" r="0.8">
      <stop offset="0" stop-color="#000000" stop-opacity="0.28"/>
      <stop offset="0.7" stop-color="#000000" stop-opacity="0"/>
    </radialGradient>
    <filter id="drop" x="-30%" y="-30%" width="160%" height="160%">
      <feGaussianBlur in="SourceAlpha" stdDeviation="10"/>
      <feOffset dx="0" dy="10" result="blur"/>
      <feComponentTransfer><feFuncA type="linear" slope="0.35"/></feComponentTransfer>
      <feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge>
    </filter>
  </defs>
  <rect width="${SIZE}" height="${SIZE}" fill="url(#bg)"/>
  <rect width="${SIZE}" height="${SIZE}" fill="url(#shade)"/>
  <circle cx="256" cy="256" r="214" fill="none" stroke="#FFFFFF" stroke-opacity="0.10" stroke-width="3"/>
  <circle cx="256" cy="256" r="178" fill="#FFFFFF" fill-opacity="0.10"/>
  <circle cx="256" cy="256" r="178" fill="none" stroke="#FFFFFF" stroke-opacity="0.22" stroke-width="2.5"/>
  <rect width="${SIZE}" height="${SIZE}" fill="url(#glow)"/>
  <g filter="url(#drop)">
    <g transform="translate(${off} ${off}) scale(${scale})" fill="#FFFFFF">${glyphInner(icon)}</g>
  </g>
</svg>`;
}

async function main() {
  const sharp = require('sharp');
  const { IDENTITIES } = require('../src/lib/webhook_identity');
  const keys = Object.keys(IDENTITIES);
  const missing = keys.filter((k) => !AVATARS[k]);
  if (missing.length) throw new Error('identités sans avatar : ' + missing.join(', '));
  fs.mkdirSync(OUT, { recursive: true });
  for (const key of keys) {
    await sharp(Buffer.from(avatarSvg(key)))
      // Palette 256 couleurs avec tramage : ~3× plus léger, dégradés sans bandes.
      .png({ compressionLevel: 9, palette: true, quality: 100, effort: 10, dither: 1 })
      .toFile(path.join(OUT, `${key}.png`));
    console.log('ok', key);
  }

  // Planche de contrôle : avatars ronds (comme dans Discord) sur fond sombre.
  const cols = 9;
  const cell = 120;
  const pad = 16;
  const rows = Math.ceil(keys.length / cols);
  const mask = Buffer.from(`<svg width="${cell}" height="${cell}"><circle cx="${cell / 2}" cy="${cell / 2}" r="${cell / 2}"/></svg>`);
  const tiles = [];
  for (const [i, key] of keys.entries()) {
    const tile = await sharp(path.join(OUT, `${key}.png`))
      .resize(cell, cell)
      .composite([{ input: mask, blend: 'dest-in' }])
      .png()
      .toBuffer();
    tiles.push({ input: tile, left: pad + (i % cols) * (cell + pad), top: pad + Math.floor(i / cols) * (cell + pad) });
  }
  await sharp({
    create: {
      width: cols * cell + (cols + 1) * pad,
      height: rows * cell + (rows + 1) * pad,
      channels: 4,
      background: '#313338',
    },
  }).composite(tiles).png().toFile(path.join(OUT, 'preview.png'));
  console.log('preview ->', path.join(OUT, 'preview.png'));
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}

module.exports = { AVATARS, avatarSvg };
