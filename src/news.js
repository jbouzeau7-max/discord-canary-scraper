/**
 * Actus générales → Discord webhook
 *
 * Catégories : monde (+ europe · amériques · asie · afrique · moyen-orient) ·
 *   réseaux sociaux · football · iPhone & Android · Spotify · jeux vidéo ·
 *   cinéma & séries · F1 · basket/NBA · science & espace · crypto · rap · IA ·
 *   anime & manga · tennis · MMA & boxe · auto
 *   (filtrable : NEWS_CATEGORIES=foot,tech,gaming)
 * Sources : flux RSS publics uniquement — aucune API, aucun token.
 *   monde           : BBC World, Al Jazeera, France 24, Le Monde, Guardian,
 *                     DW, Euronews, Sky News, CNN, NYT, Courrier international,
 *                     Le Figaro, 20 Minutes, Google News FR
 *   europe          : BBC Europe, Guardian Europe, Google News FR
 *   amériques       : BBC US & Canada, BBC Latin America, Guardian Americas,
 *                     Google News FR
 *   asie            : BBC Asia, Guardian Asia-Pacific, Google News FR
 *   afrique         : BBC Africa, Guardian Africa, Google News FR
 *   moyen-orient    : BBC Middle East, Guardian Middle East, Google News FR
 *   réseaux sociaux : TechCrunch Social, Google News FR
 *   football        : BBC Sport, Sky Sports, L'Équipe, RMC Sport, Google News FR
 *   iPhone & Android : iPhon.fr, Frandroid, 9to5Mac, 9to5Google
 *   Spotify         : Spotify Newsroom, Google News FR + EN
 *
 * Consigne du salon : informations importantes, PAS de politique →
 * blocklist anti-politique (globale + spécifique « monde »).
 *
 * Anti-spam : 1 actu = 1 message, mais plafonds par run — total, par
 * catégorie, par source. Tout ce qui n'est pas retenu est marqué vu :
 * pas de rattrapage différé au run suivant.
 *
 * Secret : NEWS_WEBHOOK_URL (soft-exit 0 s'il n'existe pas).
 * État : data/seen_news.json (commité par le workflow).
 */
'use strict';

const fs = require('fs-extra');
const path = require('path');
const { createHash } = require('crypto');
const { sendWebhook, withComponentsUrl } = require('./lib/webhook');
const { IS_COMPONENTS_V2_FLAG, textDisplay, separator, container, linkButton } = require('./lib/components_v2');
const { writeJsonAtomic } = require('./lib/atomic');
const { fetchTextWithRetry } = require('./lib/http');
const { DEFAULT_UA, trimRecent } = require('./lib/utils');

const WEBHOOK = process.env.NEWS_WEBHOOK_URL || '';

const DATA = path.join(__dirname, '..', 'data');
const SEEN_FILE = path.join(DATA, 'seen_news.json');
const MAX_SEEN = 8000; // 17 catégories ≈ 1 700 clés actives par run

// Anti-spam — plafonds par run (le workflow tourne toutes les 10 minutes)
const MAX_PER_RUN = Number(process.env.NEWS_MAX_PER_RUN || 10);
const MAX_PER_CATEGORY = Number(process.env.NEWS_MAX_PER_CATEGORY || 2);
const MAX_PER_SOURCE = Number(process.env.NEWS_MAX_PER_SOURCE || 2);
const MAX_AGE_HOURS = Number(process.env.NEWS_MAX_AGE_HOURS || 12);
// Fetch parallèle des flux (borné) — un run passe de ~N×latence à ~latence max.
const FETCH_CONCURRENCY = Number(process.env.NEWS_FETCH_CONCURRENCY || 12);
// Seuil de similarité (Jaccard sur mots) pour fusionner la même info vue
// par plusieurs sources dans un même run.
const SIMILAR_THRESHOLD = 0.6;
// Tolérance pour les dates dans le futur (fuseaux mal déclarés)
const FUTURE_SLACK_MS = 2 * 3600 * 1000;

const CATEGORY = {
  monde: { label: 'Monde', emoji: '🌐', color: 0x5865f2, identity: 'newsMonde' },
  europe: { label: 'Europe', emoji: '🇪🇺', color: 0x3b82f6, identity: 'newsEurope' },
  ameriques: { label: 'Amériques', emoji: '🌎', color: 0xf59e0b, identity: 'newsAmeriques' },
  asie: { label: 'Asie & Océanie', emoji: '🌏', color: 0x14b8a6, identity: 'newsAsie' },
  afrique: { label: 'Afrique', emoji: '🌍', color: 0xf97316, identity: 'newsAfrique' },
  moyenorient: { label: 'Moyen-Orient', emoji: '🕌', color: 0xeab308, identity: 'newsMoyenorient' },
  social: { label: 'Réseaux sociaux', emoji: '💬', color: 0xeb459e, identity: 'newsSocial' },
  foot: { label: 'Football', emoji: '⚽', color: 0x57f287, identity: 'newsFoot' },
  tech: { label: 'iPhone & Android', emoji: '📱', color: 0x3498db, identity: 'newsTech' },
  spotify: { label: 'Spotify', emoji: '🎧', color: 0x1db954, identity: 'newsSpotify' },
  gaming: { label: 'Jeux vidéo', emoji: '🎮', color: 0xa855f7, identity: 'newsGaming' },
  cinema: { label: 'Cinéma & séries', emoji: '🎬', color: 0xef4444, identity: 'newsCinema' },
  f1: { label: 'Formule 1', emoji: '🏎️', color: 0xff3c14, identity: 'newsF1' },
  basket: { label: 'Basket & NBA', emoji: '🏀', color: 0xfb923c, identity: 'newsBasket' },
  science: { label: 'Science & espace', emoji: '🚀', color: 0x22d3ee, identity: 'newsScience' },
  crypto: { label: 'Crypto', emoji: '🪙', color: 0xfacc15, identity: 'newsCrypto' },
  rap: { label: 'Rap & musique', emoji: '🎤', color: 0xec4899, identity: 'newsRap' },
  ia: { label: 'Intelligence artificielle', emoji: '🤖', color: 0x6366f1, identity: 'newsIa' },
  anime: { label: 'Anime & manga', emoji: '🌸', color: 0xf472b6, identity: 'newsAnime' },
  tennis: { label: 'Tennis', emoji: '🎾', color: 0xbef264, identity: 'newsTennis' },
  mma: { label: 'MMA & boxe', emoji: '🥊', color: 0xdc2626, identity: 'newsMma' },
  auto: { label: 'Auto', emoji: '🚗', color: 0x94a3b8, identity: 'newsAuto' },
};

// Filtre optionnel : NEWS_CATEGORIES=foot,tech,gaming (vide = toutes)
const ENABLED_CATS = new Set(
  String(process.env.NEWS_CATEGORIES || '')
    .split(',')
    .map((c) => c.trim().toLowerCase())
    .filter((c) => CATEGORY[c]),
);

const googleNews = (q, lang) =>
  lang === 'fr'
    ? 'https://news.google.com/rss/search?q=' + encodeURIComponent(q) + '&hl=fr&gl=FR&ceid=FR:fr'
    : 'https://news.google.com/rss/search?q=' + encodeURIComponent(q) + '&hl=en-US&gl=US&ceid=US:en';

const SOURCES = [
  // Monde (hors politique, voir POLITICS_*)
  { id: 'bbc-world', cat: 'monde', name: 'BBC News', url: 'https://feeds.bbci.co.uk/news/world/rss.xml' },
  { id: 'aljazeera', cat: 'monde', name: 'Al Jazeera', url: 'https://www.aljazeera.com/xml/rss/all.xml' },
  { id: 'france24', cat: 'monde', name: 'France 24', url: 'https://www.france24.com/fr/rss' },
  { id: 'lemonde-intl', cat: 'monde', name: 'Le Monde', url: 'https://www.lemonde.fr/international/rss_full.xml' },
  { id: 'guardian-world', cat: 'monde', name: 'The Guardian', url: 'https://www.theguardian.com/world/rss' },
  { id: 'dw-world', cat: 'monde', name: 'DW', url: 'https://rss.dw.com/rdf/rss-en-world' },
  { id: 'euronews', cat: 'monde', name: 'Euronews', url: 'https://www.euronews.com/rss?level=theme&name=news' },
  { id: 'sky-world', cat: 'monde', name: 'Sky News', url: 'https://feeds.skynews.com/feeds/rss/world.xml' },
  { id: 'cbs-world', cat: 'monde', name: 'CBS News', url: 'https://www.cbsnews.com/latest/rss/world' },
  { id: 'npr-world', cat: 'monde', name: 'NPR', url: 'https://feeds.npr.org/1004/rss.xml' },
  { id: 'nyt-world', cat: 'monde', name: 'The New York Times', url: 'https://rss.nytimes.com/services/xml/rss/nyt/World.xml' },
  { id: 'courrier-intl', cat: 'monde', name: 'Courrier international', url: 'https://www.courrierinternational.com/feed/all/rss.xml' },
  { id: 'figaro-intl', cat: 'monde', name: 'Le Figaro', url: 'https://www.lefigaro.fr/rss/figaro_international.xml' },
  { id: '20minutes-monde', cat: 'monde', name: '20 Minutes', url: 'https://www.20minutes.fr/feeds/rss-monde.xml' },
  { id: 'gn-monde-fr', cat: 'monde', name: 'Google News', url: googleNews('actualités internationales', 'fr') },
  // Europe
  { id: 'bbc-europe', cat: 'europe', name: 'BBC News', url: 'https://feeds.bbci.co.uk/news/world/europe/rss.xml' },
  { id: 'guardian-europe', cat: 'europe', name: 'The Guardian', url: 'https://www.theguardian.com/world/europe-news/rss' },
  { id: 'gn-europe-fr', cat: 'europe', name: 'Google News', url: googleNews('Europe actualité', 'fr') },
  // Amériques
  { id: 'bbc-us-canada', cat: 'ameriques', name: 'BBC News', url: 'https://feeds.bbci.co.uk/news/world/us_and_canada/rss.xml' },
  { id: 'bbc-latam', cat: 'ameriques', name: 'BBC News', url: 'https://feeds.bbci.co.uk/news/world/latin_america/rss.xml' },
  { id: 'guardian-americas', cat: 'ameriques', name: 'The Guardian', url: 'https://www.theguardian.com/world/americas/rss' },
  { id: 'gn-ameriques-fr', cat: 'ameriques', name: 'Google News', url: googleNews('Amériques actualité', 'fr') },
  // Asie & Océanie
  { id: 'bbc-asia', cat: 'asie', name: 'BBC News', url: 'https://feeds.bbci.co.uk/news/world/asia/rss.xml' },
  { id: 'guardian-asia', cat: 'asie', name: 'The Guardian', url: 'https://www.theguardian.com/world/asia-pacific/rss' },
  { id: 'gn-asie-fr', cat: 'asie', name: 'Google News', url: googleNews('Asie Océanie actualité', 'fr') },
  // Afrique
  { id: 'bbc-africa', cat: 'afrique', name: 'BBC News', url: 'https://feeds.bbci.co.uk/news/world/africa/rss.xml' },
  { id: 'guardian-africa', cat: 'afrique', name: 'The Guardian', url: 'https://www.theguardian.com/world/africa/rss' },
  { id: 'gn-afrique-fr', cat: 'afrique', name: 'Google News', url: googleNews('Afrique actualité', 'fr') },
  // Moyen-Orient
  { id: 'bbc-middle-east', cat: 'moyenorient', name: 'BBC News', url: 'https://feeds.bbci.co.uk/news/world/middle_east/rss.xml' },
  { id: 'guardian-middle-east', cat: 'moyenorient', name: 'The Guardian', url: 'https://www.theguardian.com/world/middleeast/rss' },
  { id: 'gn-moyenorient-fr', cat: 'moyenorient', name: 'Google News', url: googleNews('Moyen-Orient actualité', 'fr') },
  // Réseaux sociaux
  { id: 'tc-social', cat: 'social', name: 'TechCrunch', url: 'https://techcrunch.com/category/social/feed/' },
  { id: 'gn-social-fr', cat: 'social', name: 'Google News', url: googleNews('réseaux sociaux OR Instagram OR TikTok OR Snapchat OR WhatsApp', 'fr') },
  // Football
  { id: 'bbc-foot', cat: 'foot', name: 'BBC Sport', url: 'https://feeds.bbci.co.uk/sport/football/rss.xml' },
  // 11095 = football ; 12040 mélangeait cricket, hippisme et boxe.
  { id: 'sky-foot', cat: 'foot', name: 'Sky Sports', url: 'https://www.skysports.com/rss/11095' },
  { id: 'lequipe-foot', cat: 'foot', name: "L'Équipe", url: 'https://dwh.lequipe.fr/api/edito/rss?path=/Football/' },
  { id: 'rmc-foot', cat: 'foot', name: 'RMC Sport', url: 'https://rmcsport.bfmtv.com/rss/football/' },
  { id: 'gn-foot-fr', cat: 'foot', name: 'Google News', url: googleNews('football', 'fr') },
  // iPhone & Android
  { id: 'iphonfr', cat: 'tech', name: 'iPhon.fr', url: 'https://www.iphon.fr/feed' },
  { id: 'frandroid', cat: 'tech', name: 'Frandroid', url: 'https://www.frandroid.com/feed' },
  { id: '9to5mac', cat: 'tech', name: '9to5Mac', url: 'https://9to5mac.com/feed/' },
  { id: '9to5google', cat: 'tech', name: '9to5Google', url: 'https://9to5google.com/feed/' },
  // Spotify
  { id: 'spotify-newsroom', cat: 'spotify', name: 'Spotify Newsroom', url: 'https://newsroom.spotify.com/feed/' },
  { id: 'gn-spotify-fr', cat: 'spotify', name: 'Google News', url: googleNews('Spotify', 'fr') },
  { id: 'gn-spotify-en', cat: 'spotify', name: 'Google News', url: googleNews('Spotify', 'en') },
  // Jeux vidéo
  { id: 'jvcom', cat: 'gaming', name: 'Jeuxvideo.com', url: 'https://www.jeuxvideo.com/rss/rss.xml' },
  { id: 'gamekult', cat: 'gaming', name: 'Gamekult', url: 'https://www.gamekult.com/feed.xml' },
  { id: 'ign', cat: 'gaming', name: 'IGN', url: 'https://feeds.feedburner.com/ign/news' },
  { id: 'gn-gaming-fr', cat: 'gaming', name: 'Google News', url: googleNews('jeux vidéo', 'fr') },
  // Cinéma & séries
  { id: 'allocine', cat: 'cinema', name: 'AlloCiné', url: 'https://www.allocine.fr/rss/news.xml' },
  { id: 'variety', cat: 'cinema', name: 'Variety', url: 'https://variety.com/feed/' },
  { id: 'gn-cinema-fr', cat: 'cinema', name: 'Google News', url: googleNews('cinéma OR Netflix OR série', 'fr') },
  // Formule 1
  { id: 'motorsport-f1', cat: 'f1', name: 'Motorsport.com', url: 'https://fr.motorsport.com/rss/f1/news/' },
  { id: 'lequipe-f1', cat: 'f1', name: "L'Équipe", url: 'https://dwh.lequipe.fr/api/edito/rss?path=/Formule-1/' },
  { id: 'autosport-f1', cat: 'f1', name: 'Autosport', url: 'https://www.autosport.com/rss/f1/news/' },
  { id: 'bbc-f1', cat: 'f1', name: 'BBC Sport', url: 'https://feeds.bbci.co.uk/sport/formula1/rss.xml' },
  // Basket & NBA
  { id: 'basketusa', cat: 'basket', name: 'Basket USA', url: 'https://www.basketusa.com/feed/' },
  { id: 'lequipe-basket', cat: 'basket', name: "L'Équipe", url: 'https://dwh.lequipe.fr/api/edito/rss?path=/Basket/' },
  { id: 'gn-nba-fr', cat: 'basket', name: 'Google News', url: googleNews('NBA', 'fr') },
  // Science & espace
  { id: 'numerama-sci', cat: 'science', name: 'Numerama', url: 'https://www.numerama.com/sciences/feed/' },
  { id: 'sciav', cat: 'science', name: 'Sciences et Avenir', url: 'https://www.sciencesetavenir.fr/rss.xml' },
  // feeds/all redirige parfois vers http:// (refusé) : flux canonique en https.
  { id: 'space', cat: 'science', name: 'Space.com', url: 'https://www.space.com/feeds.xml' },
  { id: 'nasa', cat: 'science', name: 'NASA', url: 'https://www.nasa.gov/news-release/feed/' },
  // Crypto
  { id: 'cointelegraph', cat: 'crypto', name: 'Cointelegraph', url: 'https://cointelegraph.com/rss' },
  // CoinDesk retiré : HTTP 429 systématique depuis les runners GitHub.
  { id: 'journalducoin', cat: 'crypto', name: 'Journal du Coin', url: 'https://journalducoin.com/feed/' },
  { id: 'cryptoast', cat: 'crypto', name: 'Cryptoast', url: 'https://cryptoast.fr/feed/' },
  // Rap & musique
  { id: 'gn-rap-fr', cat: 'rap', name: 'Google News', url: googleNews('rap OR rappeur OR album rap', 'fr') },
  { id: 'booska', cat: 'rap', name: 'Booska-P', url: 'https://www.booska-p.com/feed/' },
  { id: 'raplume', cat: 'rap', name: 'Raplume', url: 'https://www.raplume.eu/feed/' },
  { id: 'hiphopdx', cat: 'rap', name: 'HipHopDX', url: 'https://hiphopdx.com/rss/news.xml' },
  // Intelligence artificielle
  { id: 'gn-ia-fr', cat: 'ia', name: 'Google News', url: googleNews('intelligence artificielle OR ChatGPT OR OpenAI', 'fr') },
  { id: 'verge-ai', cat: 'ia', name: 'The Verge', url: 'https://www.theverge.com/rss/ai-artificial-intelligence/index.xml' },
  { id: 'tc-ai', cat: 'ia', name: 'TechCrunch', url: 'https://techcrunch.com/category/artificial-intelligence/feed/' },
  // Anime & manga
  { id: 'adala', cat: 'anime', name: 'Adala News', url: 'https://adala-news.fr/feed/' },
  { id: 'ann', cat: 'anime', name: 'Anime News Network', url: 'https://www.animenewsnetwork.com/news/rss.xml' },
  { id: 'gn-anime-fr', cat: 'anime', name: 'Google News', url: googleNews('anime OR manga', 'fr') },
  // Tennis
  { id: 'lequipe-tennis', cat: 'tennis', name: "L'Équipe", url: 'https://dwh.lequipe.fr/api/edito/rss?path=/Tennis/' },
  { id: 'bbc-tennis', cat: 'tennis', name: 'BBC Sport', url: 'https://feeds.bbci.co.uk/sport/tennis/rss.xml' },
  { id: 'gn-tennis-fr', cat: 'tennis', name: 'Google News', url: googleNews('tennis', 'fr') },
  // MMA & boxe
  { id: 'gn-mma-fr', cat: 'mma', name: 'Google News', url: googleNews('UFC OR MMA OR boxe', 'fr') },
  { id: 'lequipe-mma', cat: 'mma', name: "L'Équipe", url: 'https://dwh.lequipe.fr/api/edito/rss?path=/Mma/' },
  // Auto
  { id: 'gn-auto-fr', cat: 'auto', name: 'Google News', url: googleNews('voiture OR automobile OR Tesla', 'fr') },
];

// Sources en anglais (bouton « Lire en français ») ; les autres sont
// détectées sur le texte (Google News renvoie surtout des médias français).
const ENGLISH_SOURCES = new Set([
  'bbc-world', 'aljazeera', 'guardian-world', 'dw-world', 'euronews', 'sky-world', 'cbs-world', 'npr-world',
  'nyt-world', 'bbc-europe', 'guardian-europe', 'bbc-us-canada', 'bbc-latam', 'guardian-americas', 'bbc-asia',
  'guardian-asia', 'bbc-africa', 'guardian-africa', 'bbc-middle-east', 'guardian-middle-east', 'tc-social',
  'bbc-foot', 'sky-foot', '9to5mac', '9to5google', 'spotify-newsroom', 'gn-spotify-en', 'ign', 'variety',
  'autosport-f1', 'bbc-f1', 'space', 'nasa', 'cointelegraph', 'hiphopdx', 'verge-ai', 'tc-ai', 'ann', 'bbc-tennis',
]);

/**
 * Google News renvoie surtout la presse régionale (matchs amateurs, faits
 * divers locaux). On ne garde que des médias nationaux ou spécialisés
 * reconnus. Clé = nom du média sans accents, ponctuation ni domaine.
 */
const TRUSTED_PUBLISHERS = new Set((
  // généralistes FR / internationaux
  'lemonde lefigaro liberation lesechos lepoint lexpress lobs nouvelobs leparisien franceinfo francetvinfo ' +
  'france24 rfi tf1info lci bfmtv rmc europe1 rtl franceinter 20minutes euronews courrierinternational ' +
  'huffpost huffingtonpost mediapart marianne challenges latribune capital lejdd slate konbini afp reuters ' +
  'apnews associatedpress bbc bbcnews theguardian guardian cnn nytimes thenewyorktimes newyorktimes ' +
  'bloomberg cnbc washingtonpost thewashingtonpost aljazeera skynews dw npr cbsnews abcnews politico ' +
  'lalibre lesoir rtbf rtsinfo letemps lavenir ' +
  // tech, IA, réseaux sociaux
  'theverge techcrunch engadget wired arstechnica lesnumeriques numerama 01net clubic frandroid ' +
  'journaldugeek pressecitron iphonfr macg macgeneration igeneration siecledigital blogdumoderateur zdnet ' +
  'zdnetfr tomsguide tomsguidefr phonandroid androidpit 9to5mac 9to5google macrumors theinformation ' +
  'usinedigitale lemondeinformatique korben begeek ' +
  // jeux vidéo
  'jeuxvideocom jeuxvideo gamekult millenium gamergen actugaming gameblog ign ignfrance jvfrance ' +
  'gamespot eurogamer polygon kotaku pokemonfrancecom nintendolife ' +
  // cinéma, séries, musique, rap
  'allocine premiere ecranlarge telerama lesinrocks lesinrockuptibles variety hollywoodreporter ' +
  'thehollywoodreporter deadline serieously cineseries vanityfair rollingstone billboard pitchfork ' +
  'musicbusinessworldwide booskap raplume rapelite mouv abcdrduson generations hiphopdx ' +
  // sport
  'lequipe rmcsport eurosport sofoot footmercato beinsports canalplus basketusa trashtalk bebasket ' +
  'welovetennis tennisactu tennistemple lasueur espn skysports bbcsport goal onzemondial ' +
  'motorsport motorsportcom autosport f1i nextgenauto ' +
  // auto, science, crypto, anime
  'autoplus caradisiac automobilemagazine lautomobilemagazine automobilepropre largus autojournal ' +
  'futura futurasciences sciencesetavenir scienceetvie cieletespace spacecom nasa esa cnes ' +
  'cryptoast journalducoin cointribune coinacademy cointelegraph theblock decrypt ' +
  'adalanews animotaku manganews crunchyroll animenewsnetwork'
).split(/\s+/).filter(Boolean));

function publisherKey(name) {
  return String(name || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/^www\./, '')
    .replace(/\.(?:com|fr|net|org|eu|be|ch|info|io|tv|co\.uk)$/, '')
    .replace(/[^a-z0-9]+/g, '');
}

function isTrustedPublisher(name) {
  return TRUSTED_PUBLISHERS.has(publisherKey(name));
}

// Requêtes Google News larges : le titre doit vraiment parler du sujet.
const CATEGORY_TERMS = {
  ia: /\b(?:IA|intelligence artificielle|AI|ChatGPT|OpenAI|Gemini|Claude|Anthropic|Mistral|LLM|Copilot|Grok|DeepSeek|Llama|chatbot|agents? IA|Nvidia|Sora)\b/i,
  social: /\b(?:réseaux? sociaux?|Instagram|TikTok|Snapchat|WhatsApp|Facebook|Meta|Twitter|Threads|Bluesky|YouTube|Discord|Telegram|Reddit|Twitch|Messenger|influenceu\w+)\b/i,
  spotify: /\bspotify\b/i,
  auto: /\b(?:voitures?|automobiles?|auto|Tesla|électrique|constructeur|SUV|Renault|Peugeot|Citroën|Stellantis|Volkswagen|BMW|Mercedes|Toyota|BYD|Dacia|modèle|moteur|batterie)\b/i,
  anime: /\b(?:anime|animé|animés|manga|mangas|Crunchyroll|ADN|One Piece|Naruto|Dragon Ball|Demon Slayer|Jujutsu|Chainsaw|Shonen|seinen|studio|webtoon)\b/i,
  mma: /\b(?:UFC|MMA|boxe|boxeur|boxeuse|combat|KO|ceinture|PFL|Bellator|Ares|Ngannou|Taylor|Fury|Usyk)\b/i,
  tennis: /\b(?:tennis|ATP|WTA|Roland-Garros|Wimbledon|US Open|Open d['’]Australie|Masters|Coupe Davis|Billie Jean King|Sinner|Alcaraz|Djokovic|Swiatek|Sabalenka)\b/i,
  rap: /\b(?:rap|rappeu\w+|hip-hop|album|clip|freestyle|feat|featuring|concert|tournée|single|disque|morceau)\b/i,
};

// Contenus sans valeur d'info : diaporamas, guides TV, bons plans, comparatifs.
const JUNK_TITLE_RE = /^(?:photos?|vid[ée]os?|en images|diaporama|podcast|replay|quiz|horoscope|m[ée]t[ée]o|programme tv|bon plan|bons plans|promo|soldes|code promo|vente flash|infographie|sondage|tribune|chronique|[ée]dito(?:rial)?|portrait|interview|entretien)\b\s*[:\-–|.]/iu;
const JUNK_ANY_RE = /(?<![\p{L}\d])(?:bons? plans?|codes? promo|prix (?:cass[ée]|choc|en baisse|r[ée]duit)|black friday|cyber monday|french days|meilleures? offres?|o[uù] regarder|sur quelle cha[iî]ne|[àa] quelle heure|streaming gratuit|pronostics?|cotes? (?:et|&) pronos?|horoscope)(?![\p{L}\d])|-\d{1,2}\s?%/iu;
const LISTING_RE = /\b(?:classement|r[ée]sultats|calendrier|scores?)\b[^.]*\b(?:classement|r[ée]sultats|calendrier|scores?)\b/iu;
// Guides de jeu, listes « top 10 », idées cadeaux, pages de match en direct.
const GUIDE_RE = /(?:^|[–—:|-]\s*)(?:how to|guide|astuces?|soluce|tuto(?:riel)?s?)\b|\bcomment (?:d[ée]bloquer|obtenir|trouver|r[ée]ussir|battre|affronter|regarder|jouer|participer|activer|d[ée]sactiver|installer|t[ée]l[ée]charger|changer|supprimer)\b/iu;
const LISTICLE_RE = /\b(?:les|top|voici|nos)\s+\d{1,2}\s+(?:meilleur\w*|jeux|films|s[ée]ries|choses|astuces|raisons|applis?|id[ée]es)\b|\bles meilleur(?:e)?s\b[^.]*\b(?:[àa] voir|[àa] regarder|[àa] offrir|de l['’]ann[ée]e|de 20\d\d)\b|\b[àa] offrir\b|\bid[ée]es? cadeaux?\b|\bcalendrier de l['’]avent\b|\bnot[ée] \d+(?:[,.]\d)?\s*(?:sur|\/)\s*\d\b/iu;
// Accroches de catalogue streaming (« cette série… », « ce chef-d'œuvre… »).
const TEASER_RE = /\b(?:ce|cette|cet) (?:film|s[ée]rie|chef-d['’][œo]e?uvre|merveille|p[ée]pite|com[ée]die|thriller|western|saga|drame|polar|documentaire)\b/iu;
// Promotions et prix (tech, jeux vidéo).
const DEALS_RE = /(?<![\p{L}\d])(?:comparatif|comparer|deals?|on sale|sale price|[àa] seulement \d+|seulement \d+ ?(?:€|euros?)|[àa] \d+ ?€ seulement)(?![\p{L}])/iu;
const LIVE_MATCH_RE = /^(?:suivez|live)\b|\ben direct\b|\blive!?\s*$/iu;
// « Montluel. RCM Tennis : … » : dateline de la presse locale.
const LOCAL_DATELINE_RE = /^[A-ZÀ-Ý][\p{L}'’-]+(?:[ -][\p{L}'’-]+){0,3}\.\s+\S/u;
// Sport amateur et compétitions régionales.
const AMATEUR_RE = /\b(?:district|r[ée]gionale? ?[123]|national [23]|division d['’]honneur|amateurs?|U1[0-9]|U2[0-3]|s[ée]niors? [AB]|coupe (?:de |du |des )?(?:bretagne|normandie|lorraine|alsace|bourgogne|provence|occitanie|picardie|champagne|auvergne|aquitaine|savoie|vend[ée]e|corse|gironde|loire|ain|allier|ard[eè]che|is[eè]re|var|vaucluse|bourgogne-franche-comt[ée]|hauts-de-france|grand est)|ligue (?:de )?(?:bretagne|normandie|occitanie|auvergne|paris [iî]le-de-france))\b/iu;
// Faits divers routiers glissés dans « auto ».
const ROAD_NEWS_RE = /\b(?:accident|bless[ée]s?|morts?|tu[ée]e?s?|d[ée]c[eè]s|collision|percut\w*|gendarm\w*|chauffard|alcool[ée]?|ivre|incendie|course-poursuite|refus d['’]obtemp[ée]rer|interpell\w*|fauch\w*|carambolage)\b/iu;

/**
 * Raison de rejet d'une actu (qualité), ou null si elle passe.
 * Les filtres « Google News » ne s'appliquent qu'aux résultats de recherche.
 */
function qualityReject(it) {
  const title = String((it && it.title) || '');
  const text = title + ' ' + String((it && it.desc) || '');
  const cat = it && it.cat;
  if (JUNK_TITLE_RE.test(title) || /^\[[^\]]{2,24}\]/u.test(title)) return 'rubrique';
  if (GUIDE_RE.test(title)) return 'guide';
  if (LISTICLE_RE.test(title)) return 'liste/cadeaux';
  if (/^APOD\b/u.test(title)) return 'photo du jour';
  if (cat === 'cinema' && TEASER_RE.test(title)) return 'accroche streaming';
  if (['tech', 'gaming', 'spotify', 'auto'].includes(cat) && DEALS_RE.test(title)) return 'promo/guide';
  if (['foot', 'basket', 'tennis', 'mma', 'f1'].includes(cat) && LIVE_MATCH_RE.test(title)) return 'match en direct';
  if (JUNK_ANY_RE.test(title)) return 'promo/guide';
  if (LISTING_RE.test(title)) return 'classement/résultats';
  if (['foot', 'basket', 'tennis', 'mma'].includes(cat) && AMATEUR_RE.test(text)) return 'sport amateur';
  if (cat === 'auto' && ROAD_NEWS_RE.test(title)) return 'fait divers';
  if (it && it.sourceName === 'Google News') {
    if (!isTrustedPublisher(it.publisher)) return 'média non retenu';
    if (LOCAL_DATELINE_RE.test(title)) return 'presse locale';
    const terms = CATEGORY_TERMS[cat];
    if (terms && !terms.test(title)) return 'hors sujet';
  }
  return null;
}

// — Filtre anti-politique —
// Blocklist globale (toutes catégories). « politique de » est toléré
// (« politique de confidentialité », « politique de prix »...).
const POLITICS_GLOBAL = [
  /\bpolitics\b/i,
  /\bpolitical\b/i,
  /\bpolitique\b(?!\s+de\b)/i,
  /\bpoliticien\w*/i,
  /\b(élection|election|élections|elections)\b/i,
  /\b(référendum|referendum)\b/i,
  /\b(sénat|senate|sénateur|senator|senateur)\b/i,
  /\bcongress(man|woman)?\b/i,
  /\bcongrès\b/i,
  /\b(parlement|parliament|député|depute)\w*/i,
  /\b(législativ\w*|legislativ\w*)/i,
  /\b(ministre|minister|ministry)\b/i,
  /\b(gouvernement|government)\b/i,
  /\bassemblée nationale\b/i,
  /\b(prime minister|premier ministre)\b/i,
];
// Mots strictement politiques mais ambigus ailleurs — « président » d'un club
// de foot reste une actu légitime. Appliqué à « monde » seulement.
const POLITICS_MONDE = [
  /\b(président|president)\b/i,
  /\b(white house|élysée|downing street)\b/i,
  /\b(macron|trump|biden|poutine|putin|scholz|merkel)\b/i,
  /\b(partis?|party|parties|sondages?|polls?|coalition|opposition|chancelier|chancellor|candidats?|candidates?|campagne électorale|electoral|voters?|électeurs?|démocrates?|républicains?|democrats?|republicans?|ambassadeurs?|ambassadors?|diplomat\w*|sanctions?|lawmakers?|législateurs?)\b/i,
];

// Catégories « actualité du monde » : la blocklist stricte s'y applique aussi.
const WORLD_CATS = new Set(['monde', 'europe', 'ameriques', 'asie', 'afrique', 'moyenorient']);

function isPolitical(title, desc, cat) {
  const text = (String(title || '') + ' ' + String(desc || '')).toLowerCase();
  for (const re of POLITICS_GLOBAL) if (re.test(text)) return true;
  if (WORLD_CATS.has(cat)) for (const re of POLITICS_MONDE) if (re.test(text)) return true;
  return false;
}

// — Entités HTML —
// Beaucoup de flux ré-encodent le texte d'origine : « &nbsp; » devient
// « &amp;nbsp; » dans le XML. Un seul décodage laisse alors « &nbsp; » en
// clair dans le message Discord, où ça s'affiche littéralement. On décode
// donc les niveaux successifs (les cas réels en comptent un ou deux), avec
// une borne dure pour que le décodage se termine toujours.
const NAMED_ENTITIES = Object.freeze({
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  ensp: ' ', emsp: ' ', thinsp: ' ', shy: '', zwj: '', zwnj: '',
  hellip: '…', mdash: '—', ndash: '–', minus: '−',
  lsquo: '‘', rsquo: '’', sbquo: '‚', ldquo: '“', rdquo: '”', bdquo: '„',
  laquo: '«', raquo: '»', lsaquo: '‹', rsaquo: '›',
  copy: '©', reg: '®', trade: '™', deg: '°', plusmn: '±',
  times: '×', divide: '÷', middot: '·', bull: '•',
  euro: '€', pound: '£', yen: '¥', cent: '¢',
  sect: '§', para: '¶', micro: 'µ', iexcl: '¡', iquest: '¿',
  frac12: '½', frac14: '¼', frac34: '¾', sup2: '²', sup3: '³',
  agrave: 'à', aacute: 'á', acirc: 'â', atilde: 'ã', auml: 'ä', aring: 'å',
  aelig: 'æ', ccedil: 'ç', egrave: 'è', eacute: 'é', ecirc: 'ê', euml: 'ë',
  igrave: 'ì', iacute: 'í', icirc: 'î', iuml: 'ï', ntilde: 'ñ',
  ograve: 'ò', oacute: 'ó', ocirc: 'ô', otilde: 'õ', ouml: 'ö', oslash: 'ø',
  oelig: 'œ', ugrave: 'ù', uacute: 'ú', ucirc: 'û', uuml: 'ü',
  yacute: 'ý', yuml: 'ÿ', szlig: 'ß', ordf: 'ª', ordm: 'º',
});

const ENTITY_RE = /&(?:#(\d+)|#[xX]([0-9a-fA-F]+)|([a-zA-Z][a-zA-Z0-9]{1,31}));/g;
const ENTITY_TEST_RE = /&(?:#\d+|#[xX][0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]{1,31});/;

/** Décode un niveau d'entités ; ce qui est inconnu reste intact. */
function decodeEntitiesOnce(s) {
  return String(s).replace(ENTITY_RE, (whole, dec, hex, name) => {
    if (dec != null || hex != null) {
      const n = dec != null ? Number(dec) : parseInt(hex, 16);
      if (n === 160 || n === 0x2009 || n === 0x200a || n === 0x202f) return ' ';
      if (n === 0x200b || n === 0xfeff) return '';
      if (!(n > 0 && n <= 0x10ffff) || (n >= 0xd800 && n <= 0xdfff)) return '\uFFFD';
      return String.fromCodePoint(n);
    }
    const v = NAMED_ENTITIES[name] ?? NAMED_ENTITIES[name.toLowerCase()];
    return v == null ? whole : v;
  });
}

// — Parsing RSS / Atom (items uniquement) —
function decodeXml(s) {
  let out = String(s || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  for (let pass = 0; pass < 32 && ENTITY_TEST_RE.test(out); pass++) {
    const next = decodeEntitiesOnce(out);
    if (next === out) break;
    out = next;
  }
  return out;
}

function stripHtml(s) {
  // Ne retire que de vraies balises : « &lt; 5 % » ne doit pas manger le texte
  // jusqu'au « &gt; » suivant.
  return String(s || '')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/?[a-zA-Z][^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function pickTag(block, tag) {
  const m = block.match(new RegExp('<' + tag + '[^>]*>([\\s\\S]*?)</' + tag + '>', 'i'));
  return m ? m[1].trim() : null;
}

function parseRssItems(xml) {
  const out = [];
  const blocks = [...String(xml || '').matchAll(/<(?:item|entry)[\s>][\s\S]*?<\/(?:item|entry)>/gi)].map((m) => m[0]);
  for (const block of blocks) {
    const title = stripHtml(decodeXml(pickTag(block, 'title') || ''));
    let link = /^<entry[\s>]/i.test(block) ? '' : decodeXml(pickTag(block, 'link') || '');
    if (!link) {
      for (const [tag] of block.matchAll(/<link(?=[\s/>])[^>]*>/gi)) {
        const attr = (name) => tag.match(new RegExp('\\s' + name + '\\s*=\\s*(["\'])(.*?)\\1', 'i'))?.[2];
        if (!/^alternate$/i.test(attr('rel') || 'alternate')) continue;
        if (!/^(text\/html|application\/xhtml\+xml)(?:;|$)/i.test(attr('type') || 'text/html')) continue;
        const href = decodeXml(attr('href')).trim();
        if (normalizeUrl(href)) { link = href; break; }
      }
    }
    const dateRaw =
      pickTag(block, 'pubDate') || pickTag(block, 'published') || pickTag(block, 'updated') || null;
    const desc = stripHtml(
      decodeXml(pickTag(block, 'description') || pickTag(block, 'summary') || ''),
    );
    const sourceTag = stripHtml(decodeXml(pickTag(block, 'source') || ''));
    if (!title || !link) continue;
    out.push({ title, link, dateRaw, desc, sourceTag, image: pickImage(block) });
  }
  return out;
}

// — Image de l'article (media:content > media:thumbnail > enclosure > <img>) —
const IMG_EXT_BAD = /\.(svg|svgz|ico|gif)(\?|#|$)/i;
function upgradeImage(u) {
  // BBC : vignettes 240 px → 976 px (même CDN, URL documentée)
  return String(u).replace(/(ichef\.bbci\.co\.uk\/(?:ace\/)?(?:standard|news)\/)\d+\//i, '$1976/');
}
function pickImage(block) {
  const b = String(block || '');
  const cands = [];
  const attr = (re) => {
    for (const m of b.matchAll(re)) {
      const tag = m[0];
      if (/medium=["'](video|audio)["']/i.test(tag) || /type=["'](video|audio)\//i.test(tag)) continue;
      const u = tag.match(/url=["']([^"']+)["']/i);
      const w = Number((tag.match(/width=["'](\d+)["']/i) || [])[1] || 0);
      if (u) cands.push({ url: decodeXml(u[1]), w });
    }
  };
  attr(/<media:content\b[^>]*>/gi);
  attr(/<media:thumbnail\b[^>]*>/gi);
  attr(/<enclosure\b[^>]*>/gi);
  if (!cands.length) {
    const html = decodeXml(pickTag(b, 'content:encoded') || pickTag(b, 'description') || '');
    const m = html.match(/<img[^>]+src=["']([^"']+)["']/i);
    if (m) cands.push({ url: m[1], w: 0 });
  }
  cands.sort((a, c) => c.w - a.w);
  for (const c of cands) {
    const u = c.url.trim().replace(/^\/\//, 'https://');
    if (!/^https?:\/\//i.test(u) || IMG_EXT_BAD.test(u)) continue;
    return upgradeImage(u);
  }
  return null;
}

// — Dédup : URL normalisée + titre normalisé (croisé entre sources) —
function normalizeUrl(u) {
  let s = String(u || '').trim();
  try {
    const url = new URL(s);
    if (!/^https?:$/.test(url.protocol)) return '';
    for (const p of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'fbclid']) {
      url.searchParams.delete(p);
    }
    s = url.toString();
  } catch { return ''; }
  return s;
}

function normalizeTitle(t) {
  return String(t || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

function key(s) {
  return createHash('sha1').update(s).digest('hex').slice(0, 20);
}

// Préfixes « 🔴 En direct : », « BREAKING: », « Urgent - »...
const BREAKING_RE = /^\s*(?:🔴\s*)?(?:en direct|direct|live|breaking(?: news)?|urgent|alerte|flash)\s*[:\-–|]\s*/i;

// Mots qui, juste avant le nom du média, prouvent qu'il fait partie du titre
// (« … selon Le Figaro ») : on ne le retire pas.
const KEEP_BEFORE_SOURCE = new Set([
  'selon', 'pour', 'avec', 'chez', 'de', 'du', 'des', 'le', 'la', 'les', 'un', 'une',
  'par', 'sur', 'dans', 'et', 'ou', 'à', 'a', 'au', 'aux', 'en', 'the', 'of', 'and', 'to',
]);

/**
 * Google News colle le média à la fin du titre (« Titre - Site »). Quand le
 * séparateur est un tiret, un pipe ou une suite d'espaces insécables issue
 * d'un flux mal encodé, on garde le titre seul : le média est déjà affiché
 * dans le bandeau de la carte. Un simple mot du titre identique au média est
 * conservé grâce à la garde KEEP_BEFORE_SOURCE.
 */
function stripSourceSuffix(title, sourceTag) {
  const t = String(title == null ? '' : title).trim();
  const src = String(sourceTag == null ? '' : sourceTag).trim();
  if (!t || !src) return t;
  if (t.length < src.length + 12) return t;
  if (t.slice(-src.length).toLowerCase() !== src.toLowerCase()) return t;
  const head = t.slice(0, t.length - src.length);
  const sep = head.match(/[\s\u00a0]*[-–—|·:•]+[\s\u00a0]*$/u);
  if (!sep && !/[\s\u00a0]$/u.test(head)) return t; // « PokémonSeriously »
  const rest = (sep ? head.slice(0, head.length - sep[0].length) : head).trim();
  if (!rest || rest.length < 12) return t;
  const lastWord = (rest.match(/([^\s\u00a0]+)$/u) || [])[1] || '';
  if (KEEP_BEFORE_SOURCE.has(lastWord.toLowerCase().replace(/[^\p{L}]+$/gu, ''))) return t;
  return rest.replace(/[\s\u00a0,;:.!?–—…|·-]+$/u, '').trim() || t;
}

/**
 * Description utile ou vide : Google News répète le titre + le site, beaucoup
 * de flux finissent par « Lire la suite », « The post ... appeared first ».
 */
function cleanDesc(desc, title, sourceTag) {
  let d = String(desc || '')
    .replace(/\s*(?:\[(?:…|\.\.\.)\]|lire la suite|read more|continue reading)\W*$/i, '')
    .replace(/\s*The post .* appeared first on .*$/i, '')
    .replace(/\s*L’article .* est apparu en premier sur .*$/i, '')
    .replace(/\s*L'article .* est apparu en premier sur .*$/i, '')
    .trim();
  if (!d) return '';
  const nd = normalizeTitle(d);
  const nt = normalizeTitle(title);
  const folded = d.toLowerCase();
  const headline = String(title || '').trim();
  if (headline && folded.startsWith(headline.toLowerCase())) {
    const tail = d.slice(headline.length);
    if (!tail || /^\s*[:;,.!?–—-](?:\s|$)/u.test(tail)) {
      d = tail.replace(/^[\s:;,.!?–—-]+/u, '');
      if (!d || d.toLowerCase() === String(sourceTag || '').toLowerCase()) return '';
    }
  } else if (nd && nt && (nd === nt || nt.startsWith(nd + ' '))) return '';
  // Même règle que le rendu : phrases complètes, jamais coupées au milieu.
  return summarize(d, 280);
}

function buildItem(raw, src, now) {
  const title = String((raw && raw.title) == null ? '' : raw.title).trim();
  // Google News : « Titre - Site », « Titre&nbsp;&nbsp;Site »… → on garde le titre
  const sourceTag = String((raw && raw.sourceTag) || '');
  let finalTitle = stripSourceSuffix(title, sourceTag);
  const url = normalizeUrl(raw && raw.link);
  const t = Date.parse((raw && raw.dateRaw) || '');
  if (!finalTitle || !url || !Number.isFinite(t)) return null;
  // Garde une marge pour le titre, le résumé et les métadonnées de la carte.
  if (url.replace(/[()]/g, '%28').length > 2048) return null;
  if (t - now > FUTURE_SLACK_MS) return null;
  const date = Math.min(t, now);
  if (now - date > MAX_AGE_HOURS * 3600 * 1000) return null;
  let breaking = false;
  const bm = finalTitle.match(BREAKING_RE);
  if (bm) {
    breaking = true;
    finalTitle = finalTitle.slice(bm[0].length).trim() || finalTitle;
  }
  if (/\b(breaking|urgent)\b/i.test(finalTitle)) breaking = true;
  return {
    cat: src.cat,
    sourceId: src.id,
    sourceName: src.name,
    publisher: src.name === 'Google News' ? sourceTag.slice(0, 80) : '',
    title: finalTitle,
    url,
    desc: cleanDesc(raw && raw.desc, finalTitle, sourceTag),
    image: (raw && raw.image) || null,
    breaking,
    date,
    lang: ENGLISH_SOURCES.has(src.id) || looksEnglish(finalTitle + ' ' + String((raw && raw.desc) || '')) ? 'en' : 'fr',
    keys: [key('u:' + url), key('t:' + normalizeTitle(finalTitle))],
  };
}

// — Même info, sources différentes (Jaccard sur mots significatifs) —
const STOP = new Set('le la les un une des de du d l et en au aux a pour par sur dans avec est sont the of to in on for and is are at by with from as after its it this that new'.split(' '));
function titleTokens(t) {
  return new Set(normalizeTitle(t).split(' ').filter((w) => w.length > 2 && !STOP.has(w)));
}
function similarity(a, b) {
  return tokenSimilarity(titleTokens(a), titleTokens(b));
}
function tokenSimilarity(A, B) {
  if (A.size < 3 || B.size < 3) return 0;
  let inter = 0;
  for (const w of A) if (B.has(w)) inter++;
  return inter / (A.size + B.size - inter);
}
/** Retire les quasi-doublons (garde le 1er = le plus récent / prioritaire). */
function dedupeSimilar(items, threshold = SIMILAR_THRESHOLD) {
  const kept = [];
  const dropped = [];
  const groups = new Map();
  const tokens = [];
  const byKey = new Map();
  for (const it of items) {
    const words = titleTokens(it.title);
    let owner;
    for (const k of it.keys || []) {
      if (byKey.has(k)) { owner = byKey.get(k); break; }
    }
    if (!owner) owner = kept[tokens.findIndex((other) => tokenSimilarity(other, words) >= threshold)];
    if (!owner) {
      owner = it;
      kept.push(it);
      tokens.push(words);
      groups.set(it, [it]);
    } else {
      dropped.push(it);
      groups.get(owner).push(it);
      if (it.sourceName && it.sourceName !== owner.sourceName) {
        owner.alsoBy ||= [];
        if (!owner.alsoBy.includes(it.sourceName)) owner.alsoBy.push(it.sourceName);
      }
      if (!owner.image && it.image) owner.image = it.image;
    }
    for (const k of it.keys || []) if (!byKey.has(k)) byKey.set(k, owner);
  }
  return { kept, dropped, groups };
}

// — Mémoire inter-runs : la même info reprise par un autre média 20 min
// plus tard ne doit pas repartir. On garde les mots des titres envoyés.
const RECENT_MS = 36 * 3600 * 1000;
const MAX_RECENT = 600;
const CROSS_RUN_THRESHOLD = 0.5;

function recentStories(list, now) {
  return (Array.isArray(list) ? list : [])
    .filter((r) => r && Array.isArray(r.w) && Number(r.at) && now - Number(r.at) <= RECENT_MS)
    .slice(-MAX_RECENT);
}

/** Envoi récent (autre run) qui raconte la même info, sinon null. */
function findRecentStory(it, recent) {
  const words = titleTokens(it.title);
  for (const r of recent || []) {
    if (tokenSimilarity(words, new Set(r.w)) >= CROSS_RUN_THRESHOLD) return r;
  }
  return null;
}

function storyRecord(it, now) {
  return { w: [...titleTokens(it.title)].slice(0, 24), at: now, c: it.cat };
}

/**
 * Couverture : nombre de médias distincts qui publient la même info dans
 * tous les flux lus (pas seulement les nouveautés). Sert au classement et au
 * pied de carte « repris par N médias ».
 */
function annotateCoverage(kept, all, threshold = CROSS_RUN_THRESHOLD) {
  const pool = (all || []).map((x) => ({ x, w: titleTokens(x.title) }));
  for (const it of kept) {
    const own = titleTokens(it.title);
    const names = new Set();
    const mine = collapseSpace(it.publisher) || collapseSpace(it.sourceName);
    for (const { x, w } of pool) {
      if (x === it || tokenSimilarity(own, w) < threshold) continue;
      const name = collapseSpace(x.publisher) || collapseSpace(x.sourceName);
      if (name && name !== mine && name !== 'Google News') names.add(name);
    }
    for (const n of it.alsoBy || []) if (n && n !== mine && n !== 'Google News') names.add(n);
    it.alsoBy = [...names];
    it.coverage = 1 + names.size;
  }
  return kept;
}

/** Ordre d'envoi : urgences, puis infos les plus reprises, puis les plus récentes. */
function rankItems(items) {
  return items.slice().sort((a, b) =>
    (b.breaking ? 1 : 0) - (a.breaking ? 1 : 0) ||
    Math.min(b.coverage || 1, 4) - Math.min(a.coverage || 1, 4) ||
    b.date - a.date);
}

// — Plafonds anti-spam (items triés du plus récent au plus ancien) —
function pickItems(items, opts = {}) {
  const o = {
    maxPerRun: MAX_PER_RUN,
    maxPerCategory: MAX_PER_CATEGORY,
    maxPerSource: MAX_PER_SOURCE,
    ...opts,
  };
  const perSource = new Map();
  const perCategory = new Map();
  const picked = [];
  for (const it of items) {
    if (picked.length >= o.maxPerRun) break;
    const s = perSource.get(it.sourceId) || 0;
    if (s >= o.maxPerSource) continue;
    const c = perCategory.get(it.cat) || 0;
    if (c >= o.maxPerCategory) continue;
    perSource.set(it.sourceId, s + 1);
    perCategory.set(it.cat, c + 1);
    picked.push(it);
  }
  return picked;
}

async function loadSeen(file = SEEN_FILE) {
  const set = new Set();
  let recent = [];
  try {
    if (await fs.pathExists(file)) {
      const d = await fs.readJson(file);
      for (const k of d.ids || []) set.add(String(k));
      recent = recentStories(d.recent, Date.now());
    }
  } catch (e) {
    console.warn('loadSeen fail:', e.message);
  }
  set.recent = recent;
  return set;
}

async function saveSeen(set, file = SEEN_FILE) {
  const ids = trimRecent(set, MAX_SEEN);
  const recent = recentStories(set.recent, Date.now());
  await fs.ensureDir(path.dirname(file));
  await writeJsonAtomic(file, { updatedAt: new Date().toISOString(), count: ids.length, ids, recent }, 2);
}

async function fetchSource(src, now) {
  try {
    const xml = await fetchTextWithRetry(src.url, {
      headers: {
        'User-Agent': DEFAULT_UA,
        Accept: 'application/rss+xml,application/atom+xml,application/xml,text/xml, */*',
      },
      timeout: 15000,
      maxAttempts: 2,
      label: src.id,
    });
    if (!xml) return [];
    const items = parseRssItems(xml)
      .map((raw) => buildItem(raw, src, now))
      .filter(Boolean);
    console.log('source', src.id, items.length);
    return items;
  } catch (e) {
    console.warn('source fail', src.id, String(e.message || e).slice(0, 120));
    return [];
  }
}

function activeSources(sources = SOURCES, enabled = ENABLED_CATS) {
  return enabled.size ? sources.filter((src) => enabled.has(src.cat)) : sources;
}

async function fetchAll(now, sources = activeSources(), fetcher = fetchSource) {
  const results = new Array(sources.length);
  let next = 0;
  const worker = async () => {
    while (next < sources.length) {
      const i = next++;
      results[i] = await fetcher(sources[i], now);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(FETCH_CONCURRENCY, sources.length)) }, worker));
  // ordre des sources préservé → résultat déterministe
  return results.flat();
}

// — Rendu du message (Components V2) —

const MAX_TITLE = 160;
const MAX_SUMMARY = 300;
const MAX_ALT = 1000;
const MAX_BUTTON_URL = 512;
const MAX_MEDIA_URL = 2048;

const FALLBACK_CATEGORY = { label: 'Actu', emoji: '📰', color: 0x5865f2, identity: 'newsMonde' };

function categoryOf(cat) {
  return Object.prototype.hasOwnProperty.call(CATEGORY, cat) ? CATEGORY[cat] : FALLBACK_CATEGORY;
}

/** Espaces (dont insécables et retours ligne) aplatis : une carte = des lignes nettes. */
function collapseSpace(t) {
  return String(t == null ? '' : t)
    .replace(/[\s\u00a0\u202f]+/gu, ' ')
    .trim();
}

/** Mots outils : finir un texte coupé sur « du », « de » ou « the » ne veut rien dire. */
const DANGLING_WORDS = new Set([
  'le', 'la', 'les', 'un', 'une', 'des', 'du', 'de', 'd', 'l', 'et', 'ou', 'ni',
  'à', 'a', 'au', 'aux', 'en', 'dans', 'sur', 'sous', 'par', 'pour', 'avec', 'sans',
  'chez', 'vers', 'entre', 'depuis', 'que', 'qui', 'quoi', 'dont', 'où', 'ce', 'cet',
  'cette', 'ces', 'son', 'sa', 'ses', 'leur', 'leurs', 'notre', 'nos', 'votre', 'vos',
  'the', 'an', 'of', 'to', 'in', 'on', 'for', 'and', 'as', 'at', 'by', 'from', 'with',
  'its', 'it', 'his', 'her', 'their', 'this', 'that',
]);

/** Retire les mots outils en fin de texte, sans descendre sous 12 caractères. */
function trimDangling(text) {
  let out = String(text == null ? '' : text);
  for (let i = 0; i < 8; i++) {
    const m = out.match(/(\S+)$/u);
    if (!m) break;
    const word = m[1].toLowerCase().replace(/[^\p{L}]+$/gu, '');
    if (!DANGLING_WORDS.has(word)) break;
    const rest = out.slice(0, out.length - m[1].length).replace(/[\s,;:–—-]+$/u, '');
    if (rest.length < 12) break;
    out = rest;
  }
  return out;
}

/** Tronque proprement : pas de mot coupé, pas de mot outil orphelin, pas de paire de substituts cassée. */
function clampText(text, max, ellipsis = '…') {
  let s = typeof text === 'string' ? text : String(text == null ? '' : text);
  s = typeof s.toWellFormed === 'function' ? s.toWellFormed() : s;
  if (s.length <= max) return s;
  if (max <= 0) return '';
  const room = Math.max(1, max - ellipsis.length);
  let cut = s.slice(0, room);
  if (/[\uD800-\uDBFF]$/u.test(cut)) cut = cut.slice(0, -1);
  // Jamais au milieu d'un mot : on recule jusqu'à l'espace précédent.
  if (cut && !/\s$/u.test(cut)) {
    const sp = cut.lastIndexOf(' ');
    if (sp > 0) cut = cut.slice(0, sp);
  }
  cut = trimDangling(cut.replace(/[\s,;:.!?–—…]+$/u, ''));
  if (!cut) cut = s.slice(0, room).replace(/[\s,;:.!?–—]+$/u, '');
  if (!cut) return ellipsis;
  return cut + ellipsis;
}

// Abréviations suivies d'un point qui ne terminent PAS une phrase
// (ancrées au début d'un mot : « system. » ou « forum. » restent des fins).
const ABBREV_RE = /(?:^|[^\p{L}\p{Nd}])(?:etc|vs|art|fig|vol|éd|inc|ltd|corp|co|dr|mr|mrs|ms|st|ste|pr|mm|mme|mlle|no|janv|févr|avr|juil|sept|oct|nov|déc|jan|feb|mar|apr|may|jun|jul|aug|sep|dec)$/iu;

/** Vrai si le caractère en position i termine réellement une phrase. */
function isSentenceEnd(s, i) {
  const ch = s[i];
  if (ch !== '.' && ch !== '!' && ch !== '?' && ch !== '…' && ch !== '»') return false;
  const next = s[i + 1];
  if (next && !/[\s«"“'(\[]/.test(next)) return false; // « 3.5 », « exemple.org »
  if (ch === '.') {
    const before = s.slice(Math.max(0, i - 16), i);
    // Initiale seule « J. Dupont » — mais pas un acronyme « UEFA. »
    if (/(?:^|[^\p{L}\p{Nd}])\p{Lu}$/u.test(before)) return false;
    if (ABBREV_RE.test(before)) return false; // « M. », « Dr. », « etc. »
  }
  return true;
}

/** Découpe en phrases complètes ; le dernier fragment sans ponctuation est gardé. */
function splitSentences(s) {
  const out = [];
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    if (!isSentenceEnd(s, i)) continue;
    out.push(s.slice(start, i + 1));
    start = i + 1;
  }
  if (start < s.length) out.push(s.slice(start));
  return out.map((t) => t.trim()).filter(Boolean);
}

/**
 * Résumé : n'assemble QUE des phrases complètes (jamais coupées au milieu).
 * Si même la première phrase dépasse la limite, repli au mot avec « … ».
 */
function summarize(text, max = MAX_SUMMARY) {
  const s = collapseSpace(text);
  if (s.length <= max) return s;
  let out = '';
  for (const sentence of splitSentences(s)) {
    const candidate = out ? out + ' ' + sentence : sentence;
    if (candidate.length > max) break;
    out = candidate;
  }
  return out || clampText(s, max);
}

/** Échappe le Markdown : caractères inline + marqueurs en début de ligne. */
function escapeMd(t) {
  return String(t == null ? '' : t)
    .replace(/([\\*_`~|\[\]<>])/g, '\\$1')
    .replace(/^([ \t]*)([>#])/gm, '$1\\$2')
    .replace(/^([ \t]*)(\d+)([.)])(\s)/gm, '$1$2\\$3$4');
}

/**
 * Hôte réellement résolvable : au moins deux labels (un TLD), pas de localhost.
 * Certains flux publient des liens tronqués du type « http://france/... » :
 * syntaxiquement valides, mais Discord refuse le bouton (400) et le lecteur
 * tombe sur une impasse.
 */
function plausibleHost(hostname) {
  const h = String(hostname || '').trim().toLowerCase().replace(/\.$/, '');
  if (!h || h.length > 253) return false;
  if (h.startsWith('[')) return true;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(h)) return true;
  if (h === 'localhost' || h.endsWith('.localhost')) return false;
  return /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(h);
}

/** URL d'article acceptée par Discord (parenthèses encodées, hôte plausible), sinon null. */
function safeArticleUrl(url) {
  if (typeof url !== 'string') return null;
  const s = url.trim();
  if (!s || s.length > 2048) return null;
  if (/[\s<>"']/.test(s) || !/^https?:\/\//i.test(s)) return null;
  try {
    const parsed = new URL(s);
    if (parsed.username || parsed.password) return null;
    if (!plausibleHost(parsed.hostname)) return null;
  } catch {
    return null;
  }
  return s.replace(/\(/g, '%28').replace(/\)/g, '%29');
}

/** URL d'image : http(s), sans espace ni chevron, hôte plausible. */
function safeMediaUrl(url) {
  if (typeof url !== 'string') return null;
  const s = url.trim();
  if (!s || s.length > MAX_MEDIA_URL) return null;
  if (/[\s<>"']/.test(s) || !/^https?:\/\//i.test(s)) return null;
  try {
    const parsed = new URL(s);
    if (parsed.username || parsed.password) return null;
    if (!plausibleHost(parsed.hostname)) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function imageGallery(it, alt) {
  const url = safeMediaUrl(it && it.image);
  if (!url) return null;
  const item = { media: { url } };
  const description = clampText(collapseSpace(alt), MAX_ALT);
  if (description) item.description = description;
  return { type: 12, items: [item] };
}

function quoteBlock(text) {
  return String(text)
    .split('\n')
    .map((line) => (line ? '> ' + line : '>'))
    .join('\n');
}

// — Langue et traduction —
// Mots outils très fréquents : quelques-uns suffisent à reconnaître un titre
// + chapô anglais. Les homographes (« son », « plus », « a ») sont exclus.
const EN_WORDS = new Set((
  'the of and to in is for on with as at by from that this are was were will its has have had after ' +
  'over into says said how why what who you your their than more about new could would should be been ' +
  'not but they it he she we our out up off amid against can now just first gets launches announces adds lets let'
).split(' '));
const FR_WORDS = new Set((
  'le la les des du de un une et est pour sur dans avec au aux par qui que ce cette ses sont été après ' +
  'selon chez sa leur leurs il elle ils nous vous mais pas ne être fait face contre entre'
).split(' '));

/** Vrai si le texte est manifestement en anglais (mots outils anglais majoritaires). */
function looksEnglish(text) {
  const ws = String(text == null ? '' : text).toLowerCase().split(/[^a-z\u00e0-\u00ff']+/).filter(Boolean);
  let en = 0;
  let fr = 0;
  for (const w of ws) {
    if (EN_WORDS.has(w)) en++;
    if (FR_WORDS.has(w)) fr++;
  }
  return en >= 2 && en > fr * 1.5;
}

/** Lien « Lire en français » (traduction automatique de la page), ou null. */
function translateUrl(url) {
  const safe = safeArticleUrl(url);
  if (!safe) return null;
  const out = 'https://translate.google.com/translate?sl=auto&tl=fr&u=' + encodeURIComponent(safe);
  return out.length <= MAX_BUTTON_URL ? out : null;
}

/** Recherche Google News sur le titre : voir la couverture des autres médias. */
function otherSourcesUrl(title) {
  const t = collapseSpace(title);
  if (!t || t === 'Actualité') return null;
  const url = 'https://news.google.com/search?q=' + encodeURIComponent(t) + '&hl=fr&gl=FR&ceid=FR:fr';
  return url.length <= MAX_BUTTON_URL ? url : null;
}

function formatAlsoBy(alsoBy) {
  if (!Array.isArray(alsoBy)) return [];
  const out = [];
  for (const name of alsoBy) {
    const clean = collapseSpace(name);
    if (!clean || out.includes(clean)) continue;
    out.push(clean);
    if (out.length >= 3) break;
  }
  return out;
}

/**
 * Carte d'une actu : bandeau catégorie, titre cliquable, image plein cadre,
 * résumé en citation, heure relative + provenances, bouton d'ouverture.
 * options.stage : 'full' (défaut) · 'no-image' · 'minimal'.
 */
function buildComponents(it, options = {}) {
  const stage = ['no-image', 'minimal', 'text-only'].includes(options.stage)
    ? options.stage
    : 'full';
  const item = it && typeof it === 'object' ? it : {};
  const cat = categoryOf(item.cat);

  const url = safeArticleUrl(item.url);
  const title = clampText(collapseSpace(item.title) || 'Actualité', MAX_TITLE);
  const publisher = collapseSpace(item.publisher) || collapseSpace(item.sourceName);
  const sourceName = collapseSpace(item.sourceName);

  const inner = [];

  const eyebrow = [cat.emoji + ' ' + cat.label.toUpperCase()];
  if (item.breaking) eyebrow.unshift('🚨 URGENT');
  if (publisher) eyebrow.push(escapeMd(clampText(publisher, 80)));
  inner.push(textDisplay('-# ' + eyebrow.join(' · ')));

  const heading = url
    ? '## [' + escapeMd(title) + '](' + url + ')'
    : '## ' + escapeMd(title);
  inner.push(textDisplay(heading));

  // Lecture d'abord (titre puis résumé), image ensuite, repères en pied.
  const summary = stage === 'minimal' || stage === 'text-only' ? '' : summarize(item.desc);
  if (summary) inner.push(textDisplay(quoteBlock(escapeMd(summary))));

  const gallery = stage === 'full' ? imageGallery(item, title) : null;
  if (gallery) inner.push(gallery);

  const meta = [];
  if (Number.isFinite(item.date)) meta.push('🕒 publié <t:' + Math.floor(item.date / 1000) + ':R>');
  if (sourceName && sourceName !== publisher) meta.push('📡 via ' + escapeMd(clampText(sourceName, 60)));
  const also = formatAlsoBy(item.alsoBy);
  if (also.length) {
    const total = Math.max(Number(item.coverage) || 0, also.length + 1);
    meta.push('📰 repris par ' + total + ' médias : ' + also.map((n) => escapeMd(n)).join(', ') +
      (total - 1 > also.length ? '…' : ''));
  }
  if (item.lang === 'en') meta.push('article en anglais');
  if (meta.length) {
    if (summary) inner.push(separator(true, 1));
    inner.push(textDisplay('-# ' + meta.join(' · ')));
  }

  const cards = [container(inner, item.breaking ? 0xed4245 : cat.color)];
  // Dernier palier : sans action row. Une URL de bouton que Discord refuse
  // (400 {"components":["1"]}) ne doit jamais faire perdre l'actualité — le
  // titre reste cliquable, seul le bouton disparaît.
  if (stage !== 'text-only' && url && url.length <= MAX_BUTTON_URL) {
    const row = [linkButton('📰 Lire l\'article', url)];
    const others = otherSourcesUrl(title);
    if (others) row.push(linkButton('🌐 Autres sources', others));
    const fr = item.lang === 'en' ? translateUrl(url) : null;
    if (fr) row.push(linkButton('Lire en français', fr));
    cards.push({ type: 1, components: row });
  }
  return cards;
}

function makeSender(it) {
  const cat = categoryOf(it && it.cat);
  return (components) =>
    sendWebhook(
      withComponentsUrl(WEBHOOK),
      { flags: IS_COMPONENTS_V2_FLAG, components },
      { identity: cat.identity, label: 'news ' + (it && it.cat), timeoutMs: 15000, minGapMs: 100 },
    );
}

/**
 * Envoie la carte en repli progressif : complète → sans image → minimale.
 * Un 400 isolé (image refusée, composant invalide) ne doit jamais perdre l'actu.
 */
async function postWebhook(it, send) {
  const sendFn = typeof send === 'function' ? send : makeSender(it);
  const stages = ['full'];
  if (imageGallery(it, it && it.title)) stages.push('no-image');
  stages.push('minimal');
  // Repli ultime : le palier minimal garde le bouton. Si c'est lui que Discord
  // refuse (400 {"components":["1"]}), l'actu n'était jamais livrée.
  stages.push('text-only');

  let last = null;
  for (const stage of stages) {
    try {
      last = await sendFn(buildComponents(it, { stage }), stage);
    } catch (e) {
      console.warn('webhook exception (' + stage + '):', String((e && e.message) || e).slice(0, 120));
      return false;
    }
    if (last && last.ok) {
      if (stage !== 'full') console.warn('news envoyée en repli (' + stage + ')');
      console.log('webhook', last.status, (it && it.cat) || '?', String((it && it.title) || '').slice(0, 60));
      return true;
    }
    const status = last && last.status;
    if (status !== 400) return false;
    console.warn('webhook 400 (' + stage + ') — repli suivant');
  }
  return false;
}

/**
 * Un run complet. options (tests) : fetchAll(now), post(item), seenFile, now.
 */
async function main(options = {}) {
  console.log('=== Actus — ' + Object.keys(CATEGORY).join(' · ') + ' ===');
  const post = typeof options.post === 'function' ? options.post : postWebhook;
  if (!WEBHOOK && !options.post) {
    console.warn('NEWS_WEBHOOK_URL manquant — soft skip');
    process.exit(0);
  }
  const seenFile = options.seenFile || SEEN_FILE;
  const saveSeenTo = (set) => saveSeen(set, seenFile);
  const seen = await loadSeen(seenFile);
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const all = await (typeof options.fetchAll === 'function' ? options.fetchAll(now) : fetchAll(now));
  console.log('Items:', all.length, '· vus:', seen.size);
  if (!all.length) {
    console.warn('Aucun item fetché (soft)');
    return { ok: true, fetched: 0, sent: 0 };
  }

  const fresh = all.filter((it) => !it.keys.some((k) => seen.has(k)));
  const isFirstRun = seen.size === 0;
  if (isFirstRun) {
    for (const it of all) for (const k of it.keys) seen.add(k);
    await saveSeenTo(seen);
    console.log('Seed', seen.size, 'clés — aucun envoi au premier run');
    return { ok: true, seeded: seen.size };
  }
  console.log('Fresh:', fresh.length);

  const rejected = new Map();
  const reject = (why) => rejected.set(why, (rejected.get(why) || 0) + 1);
  const recent = seen.recent || (seen.recent = []);
  const clean = fresh.filter((it) => {
    if (isPolitical(it.title, it.desc, it.cat)) { reject('politique'); return false; }
    const why = qualityReject(it);
    if (why) { reject(why); return false; }
    if (findRecentStory(it, recent)) { reject('déjà envoyée (autre média)'); return false; }
    return true;
  });
  if (rejected.size) console.log('Écartés:', [...rejected].map(([k, v]) => k + ' ' + v).join(' · '));
  // Urgences d'abord, puis du plus récent au plus ancien
  clean.sort((a, b) => (b.breaking ? 1 : 0) - (a.breaking ? 1 : 0) || b.date - a.date);
  const { kept, dropped, groups } = dedupeSimilar(clean);
  if (dropped.length) console.log('Quasi-doublons fusionnés:', dropped.length);
  const picked = pickItems(rankItems(annotateCoverage(kept, all)));

  let sentOk = 0;
  let sentFail = 0;
  const retryKeys = new Set();
  for (const it of picked) {
    const ok = await post(it);
    if (ok) {
      sentOk++;
      for (const k of it.keys) seen.add(k);
      recent.push(storyRecord(it, now));
    } else {
      sentFail++;
      for (const member of groups.get(it)) for (const k of member.keys) retryKeys.add(k);
      console.warn('NOTIFY_FAIL', it.title.slice(0, 60), '- retry au prochain run');
    }
  }
  // Anti-spam : tout ce qui n'est pas retenu (plafonné ou politique) est
  // marqué vu — pas de rattrapage différé au run suivant.
  const pickedSet = new Set(picked);
  for (const it of clean) {
    if (!pickedSet.has(it)) for (const k of it.keys) if (!retryKeys.has(k)) seen.add(k);
  }
  const cleanSet = new Set(clean);
  for (const it of fresh) {
    if (!cleanSet.has(it)) for (const k of it.keys) if (!retryKeys.has(k)) seen.add(k);
  }
  // Rafraîchit la récence des clés encore présentes dans les flux : elles ne
  // doivent jamais être évincées tant qu'elles peuvent réapparaître.
  for (const it of all) {
    for (const k of it.keys) {
      if (seen.has(k)) {
        seen.delete(k);
        seen.add(k);
      }
    }
  }
  await saveSeenTo(seen);
  console.log('Done. Fresh', fresh.length, '· envoyés', sentOk, '· échecs', sentFail);
  if (sentFail > 0 && sentOk === 0 && picked.length > 0) process.exitCode = 2;
  return { ok: sentFail === 0, fetched: all.length, fresh: fresh.length, sent: sentOk };
}

if (require.main === module) {
  main().catch((e) => {
    console.error('News error:', e.message || e);
    process.exit(1);
  });
}

module.exports = {
  main,
  WORLD_CATS,
  postWebhook,
  CATEGORY,
  SOURCES,
  activeSources,
  buildItem,
  buildComponents,
  cleanDesc,
  summarize,
  splitSentences,
  dedupeSimilar,
  similarity,
  fetchAll,
  pickImage,
  isPolitical,
  pickItems,
  parseRssItems,
  normalizeTitle,
  normalizeUrl,
  decodeXml,
  stripHtml,
  escapeMd,
  clampText,
  collapseSpace,
  safeArticleUrl,
  quoteBlock,
  looksEnglish,
  translateUrl,
  qualityReject,
  isTrustedPublisher,
  publisherKey,
  findRecentStory,
  storyRecord,
  recentStories,
  annotateCoverage,
  rankItems,
};
