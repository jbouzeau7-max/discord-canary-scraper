#!/usr/bin/env node
'use strict';
/**
 * Génère les emojis Discord « Datamining » : assets/emojis/<nom>.png
 * (128 × 128, fond transparent, < 256 Ko — format accepté par Discord pour
 * les emojis de serveur), dans le style de assets/webhook-avatar.png :
 * badge rond bleu Discord, anneau clair, icône blanche.
 *
 * Icônes : Phosphor Icons (licence MIT, https://phosphoricons.com).
 *
 * Usage :
 *   npm i --no-save @phosphor-icons/core@2 sharp
 *   node scripts/gen_emojis.js
 */
const fs = require('fs');
const path = require('path');

const OUT = path.join(__dirname, '..', 'assets', 'emojis');
const SIZE = 512; // dessin en 512, export en 128 (bords nets)
const EXPORT = 128;

/** nom de l'emoji → [icône Phosphor, couleur claire, couleur foncée] */
const EMOJIS = {
  datamining: ['flask', '#7C83FF', '#3B44E0'],
  datamining_search: ['magnifying-glass', '#7C83FF', '#3B44E0'],
  datamining_code: ['code', '#7C83FF', '#3B44E0'],
  datamining_data: ['database', '#7C83FF', '#3B44E0'],
  datamining_ia: ['robot', '#5EEAD4', '#115E59'],
};

function iconsDir() {
  let dir = path.dirname(require.resolve('@phosphor-icons/core'));
  while (!fs.existsSync(path.join(dir, 'assets', 'fill'))) {
    const up = path.dirname(dir);
    if (up === dir) throw new Error('@phosphor-icons/core : dossier assets/fill introuvable');
    dir = up;
  }
  return path.join(dir, 'assets', 'fill');
}

function glyphInner(name) {
  const svg = fs.readFileSync(path.join(iconsDir(), `${name}-fill.svg`), 'utf8');
  return svg.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '');
}

function emojiSvg(key) {
  const [icon, light, dark] = EMOJIS[key];
  const glyph = 250;
  const off = (SIZE - glyph) / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 ${SIZE} ${SIZE}">
  <defs>
    <linearGradient id="ring" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${light}"/>
      <stop offset="1" stop-color="${dark}"/>
    </linearGradient>
    <radialGradient id="core" cx="0.35" cy="0.3" r="0.85">
      <stop offset="0" stop-color="${light}"/>
      <stop offset="1" stop-color="${dark}"/>
    </radialGradient>
    <radialGradient id="glow" cx="0.3" cy="0.22" r="0.7">
      <stop offset="0" stop-color="#FFFFFF" stop-opacity="0.35"/>
      <stop offset="0.6" stop-color="#FFFFFF" stop-opacity="0"/>
    </radialGradient>
    <filter id="drop" x="-30%" y="-30%" width="160%" height="160%">
      <feGaussianBlur in="SourceAlpha" stdDeviation="8"/>
      <feOffset dx="0" dy="8"/>
      <feComponentTransfer><feFuncA type="linear" slope="0.3"/></feComponentTransfer>
      <feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge>
    </filter>
  </defs>
  <circle cx="256" cy="256" r="248" fill="url(#ring)"/>
  <circle cx="256" cy="256" r="248" fill="#FFFFFF" fill-opacity="0.18"/>
  <circle cx="256" cy="256" r="206" fill="url(#core)"/>
  <circle cx="256" cy="256" r="206" fill="url(#glow)"/>
  <g filter="url(#drop)">
    <g transform="translate(${off} ${off}) scale(${glyph / 256})" fill="#FFFFFF">${glyphInner(icon)}</g>
  </g>
</svg>`;
}

async function main() {
  const sharp = require('sharp');
  fs.mkdirSync(OUT, { recursive: true });
  for (const key of Object.keys(EMOJIS)) {
    const file = path.join(OUT, `${key}.png`);
    await sharp(Buffer.from(emojiSvg(key)))
      .resize(EXPORT, EXPORT)
      .png({ compressionLevel: 9 })
      .toFile(file);
    console.log('ok', key, fs.statSync(file).size, 'octets');
  }
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}

module.exports = { EMOJIS, emojiSvg };
