'use strict';

const { DEFAULT_AVATAR_URL } = require('./utils');

const LABELS = Object.freeze({
  experiments: 'Expériences',
  strings: 'Textes',
  routes: 'Routes',
  dismissible: 'Contenus',
  apex: 'Rollouts serveurs',
  userRollouts: 'Rollouts utilisateurs',
  gistRollouts: 'Rollouts Gist',
  blog: 'Blog & aide',
  alerts: 'Alertes',
  newsMonde: 'Actus · Monde',
  newsEurope: 'Actus · Europe',
  newsAmeriques: 'Actus · Amériques',
  newsAsie: 'Actus · Asie & Océanie',
  newsAfrique: 'Actus · Afrique',
  newsMoyenorient: 'Actus · Moyen-Orient',
  newsSocial: 'Actus · Réseaux sociaux',
  newsFoot: 'Actus · Foot',
  newsTech: 'Actus · iPhone & Android',
  newsSpotify: 'Actus · Spotify',
  newsGaming: 'Actus · Jeux vidéo',
  newsCinema: 'Actus · Cinéma & séries',
  newsF1: 'Actus · F1',
  newsBasket: 'Actus · Basket & NBA',
  newsScience: 'Actus · Science & espace',
  newsCrypto: 'Actus · Crypto',
  newsRap: 'Actus · Rap & musique',
  newsIa: 'Actus · IA',
  newsAnime: 'Actus · Anime & manga',
  newsTennis: 'Actus · Tennis',
  newsMma: 'Actus · MMA & boxe',
  newsAuto: 'Actus · Auto',
  discordStatus: 'Statut Discord',
  phoenix: 'Builds Phoenix',
  mobile: 'Mobile',
  quests: 'Quêtes',
  shop: 'Boutique',
  ai: 'Veille IA',
});

// Chaque système possède son propre PNG public, versionné dans
// assets/webhook-avatars/ et servi par raw.githubusercontent (disponibilité
// immédiate, pas de CDN tiers qui peut expirer). Remplace les anciennes URLs
// files.manuscdn.com (fichiers de session temporaires → avatars cassés).
const AVATAR_BASE =
  'https://raw.githubusercontent.com/jbouzeau7-max/discord-canary-scraper/main/assets/webhook-avatars';
// Discord met les avatars en cache par URL : changer AVATAR_VERSION à chaque
// régénération (scripts/gen_avatars.js) force l'affichage des nouvelles images.
const AVATAR_VERSION = '2';
const AVATAR_URLS = Object.freeze(Object.fromEntries(
  Object.keys(LABELS).map((key) => [key, `${AVATAR_BASE}/${key}.png?v=${AVATAR_VERSION}`]),
));

function avatarEnvName(key) {
  return `WEBHOOK_AVATAR_${key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase()}`;
}

const IDENTITIES = Object.freeze(Object.fromEntries(
  Object.entries(LABELS).map(([key, label]) => [
    key,
    [label, process.env[avatarEnvName(key)] || AVATAR_URLS[key] || DEFAULT_AVATAR_URL],
  ]),
));

function webhookIdentity(type) {
  const entry = IDENTITIES[type];
  if (!entry) throw new Error(`Unknown webhook identity: ${type}`);
  return { username: `Datamining · ${entry[0]}`, avatar_url: entry[1] };
}

module.exports = { webhookIdentity, IDENTITIES, AVATAR_URLS, AVATAR_VERSION };
