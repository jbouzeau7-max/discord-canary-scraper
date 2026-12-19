'use strict';
/**
 * Veille IA — nouveaux modèles, nouvelles fonctionnalités et retraits chez
 * les géants de l'IA (OpenAI, Anthropic, Google, Meta, Mistral, xAI…),
 * postés sur un webhook Discord dédié (AI_NEWS_WEBHOOK_URL) le plus vite
 * possible, en Components V2.
 *
 * Rapidité
 * - Le job reste en veille (AI_NEWS_WATCH_MS) et sonde toutes les sources en
 *   parallèle toutes les AI_NEWS_TICK_MS (10 s), chacune à son rythme
 *   (everyMs). Requêtes conditionnelles (ETag / Last-Modified) + empreinte du
 *   corps : une source inchangée ne coûte presque rien.
 * - Sources officielles lues à la racine (flux RSS, sitemaps) toutes les 10 s :
 *   une annonce est vue en ~5 s en moyenne, sans attendre la presse. Un tour
 *   complet des sources prend moins d'une demi-seconde.
 * - Envoi immédiat. L'image et le résumé de la page sont lus en parallèle
 *   avec un délai court : jamais bloquants.
 *
 * Fiabilité
 * - Premier passage de chaque source : seed silencieux (aucun envoi).
 * - Une actu détectée passe par une file persistée : un échec Discord ou un
 *   run interrompu ne la perd pas.
 * - Anti-déluge : une source qui renvoie d'un coup plus de FLOOD_LIMIT
 *   nouveautés (changement d'URL, flux cassé) est re-seedée sans envoi.
 * - Doublons croisés : même URL, titre quasi identique, article de presse ou
 *   modèle OpenRouter déjà couverts par une annonce officielle.
 */
const fs = require('fs-extra');
const path = require('path');
const { createHash } = require('crypto');
const { spawn } = require('child_process');
const { sendWebhook, withComponentsUrl } = require('./lib/webhook');
const {
  IS_COMPONENTS_V2_FLAG,
  textDisplay,
  separator,
  container,
  linkButton,
  mediaGalleryFromUrls,
} = require('./lib/components_v2');
const { allowedMentions, mentionText } = require('./lib/mentions');
const { webhookIdentity } = require('./lib/webhook_identity');
const { writeJsonAtomic } = require('./lib/atomic');
const { fetchWithRetry, readResponseBody } = require('./lib/http');
const { DEFAULT_UA, envNumber, sleep } = require('./lib/utils');
const {
  parseRssItems,
  normalizeUrl,
  similarity,
  decodeXml,
  stripHtml,
  escapeMd,
  clampText,
  collapseSpace,
  safeArticleUrl,
  quoteBlock,
  summarize,
  splitSentences,
  looksEnglish,
  translateUrl,
} = require('./news');

const ROOT = path.join(__dirname, '..');
const STATE_FILE = process.env.AI_NEWS_STATE_FILE || path.join(ROOT, 'data', 'ai_news.json');
const STATE_VERSION = 1;

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const FETCH_TIMEOUT_MS = 12 * SECOND;
const PAGE_TIMEOUT_MS = 6 * SECOND;
const MAX_BODY_BYTES = 8 * 1024 * 1024;
const MAX_PAGE_BYTES = 3 * 1024 * 1024;
const MAX_SEND_PER_TICK = 6;
const FLOOD_LIMIT = 15;
const MAX_FEED_AGE_MS = 2 * DAY;
const MAX_PAGE_AGE_MS = 7 * DAY;
const MAX_SEEN_PER_SOURCE = 3000;
const SENT_MEMORY_MS = 4 * DAY;
const MAX_SENT = 300;
const QUEUE_MAX_ATTEMPTS = 6;
const QUEUE_MAX_AGE_MS = DAY;
const RETRY_MAX_TRIES = 3;
const PRESS_DUP_WINDOW_MS = DAY;
const OR_DUP_WINDOW_MS = 3 * DAY;
const OR_RECENT_MS = 21 * DAY;
const OR_REMOVAL_CONFIRM = 2;
const OR_FLOOD_LIMIT = 12;
const MAX_TITLE = 200;
const MAX_SUMMARY = 320;
const MAX_BUTTON_URL = 512;
// Entrées datées au jour (minuit UTC) : marge pour une note publiée le soir.
const CHANGELOG_MAX_AGE_MS = 4 * DAY;
const HEARTBEAT_MS = 10 * MINUTE;

function webhookUrl() {
  return process.env.AI_NEWS_WEBHOOK_URL || process.env.AI_WEBHOOK_URL || '';
}

// — Labos : nom affiché, couleur de la barre d'accent, page des annonces —
const LABS = Object.freeze({
  openai: { name: 'OpenAI', color: 0x10a37f, home: 'https://openai.com/news/' },
  anthropic: { name: 'Anthropic', color: 0xd97757, home: 'https://www.anthropic.com/news' },
  google: { name: 'Google', color: 0x4285f4, home: 'https://blog.google/technology/ai/' },
  meta: { name: 'Meta', color: 0x0866ff, home: 'https://ai.meta.com/blog/' },
  mistral: { name: 'Mistral AI', color: 0xfa520f, home: 'https://mistral.ai/news/' },
  xai: { name: 'xAI', color: 0xd4d4d8, home: null },
  microsoft: { name: 'Microsoft', color: 0x00a4ef, home: 'https://news.microsoft.com/source/topics/ai/' },
  apple: { name: 'Apple', color: 0xa1a1aa, home: 'https://www.apple.com/newsroom/' },
  amazon: { name: 'Amazon', color: 0xff9900, home: 'https://www.aboutamazon.com/news' },
  nvidia: { name: 'NVIDIA', color: 0x76b900, home: 'https://blogs.nvidia.com/' },
  deepseek: { name: 'DeepSeek', color: 0x4d6bfe, home: 'https://api-docs.deepseek.com/' },
  alibaba: { name: 'Alibaba Qwen', color: 0x615ced, home: null },
  moonshot: { name: 'Moonshot AI', color: 0x8b5cf6, home: null },
  zhipu: { name: 'Z.ai', color: 0x3b82f6, home: null },
  minimax: { name: 'MiniMax', color: 0xf43f5e, home: null },
  other: { name: 'IA', color: 0x5865f2, home: null },
});

// Détection du labo dans un titre (presse, Hugging Face). L'ordre compte :
// « Microsoft Copilot gets GPT-6 » parle d'abord de Microsoft.
const LAB_PATTERNS = [
  ['openai', /\b(?:openai|chatgpt|gpt[\s-]?\d[\w.]*|gpt-oss|sora|codex|dall[\s·-]?e)\b/i],
  ['anthropic', /\b(?:anthropic|claude)\b/i],
  ['google', /\b(?:google|gemini|deepmind|gemma|notebooklm|veo\s?\d)\b|\w*gemma\b/i],
  ['meta', /\b(?:meta|llama)\b/i],
  ['mistral', /\b(?:mistral|le chat|codestral|magistral|devstral|pixtral|ministral|voxtral)\b/i],
  ['xai', /\b(?:xai|x\.ai|grok)\b/i],
  ['microsoft', /\b(?:microsoft|copilot|phi-\d[\w.]*)\b/i],
  ['apple', /\b(?:apple|siri)\b/i],
  ['amazon', /\b(?:amazon|aws|alexa\+?)\b/i],
  ['nvidia', /\b(?:nvidia|nemotron)\b/i],
  ['deepseek', /\bdeepseek\b/i],
  ['alibaba', /\b(?:alibaba|qwen\d*)\b/i],
  ['moonshot', /\b(?:moonshot|kimi)\b/i],
  ['zhipu', /\b(?:zhipu|z\.ai|glm-?\d[\w.]*)\b/i],
  ['minimax', /\bminimax\b/i],
];

// — Types d'annonce —
const KINDS = Object.freeze({
  model: { label: 'Nouveau modèle', eyebrow: 'NOUVEAU MODÈLE' },
  feature: { label: 'Nouvelle fonctionnalité', eyebrow: 'NOUVELLE FONCTIONNALITÉ' },
  removal: { label: 'Retrait', eyebrow: 'RETRAIT' },
  deprecation: { label: 'Retrait programmé', eyebrow: 'RETRAIT PROGRAMMÉ' },
  announce: { label: 'Annonce', eyebrow: 'ANNONCE' },
});
const REMOVAL_COLOR = 0xed4245;

/**
 * Sources. everyMs : intervalle minimal entre deux sondes. official : blog
 * du labo (annonce fiable) ; press : presse tech, filtrée strictement.
 * type changelog : notes de version officielles des API (souvent la toute
 * première trace d'un nouveau modèle ou d'un retrait). lang : langue des
 * articles (bouton « Lire en français »). modelsOnly : seuls les nouveaux
 * modèles et les retraits passent (blogs très bavards).
 */
const SOURCES = Object.freeze([
  {
    id: 'openai', type: 'rss', lab: 'openai', official: true, everyMs: 10 * SECOND,
    url: 'https://openai.com/news/rss.xml', label: 'blog officiel OpenAI', lang: 'en',
  },
  {
    id: 'openai-api', type: 'changelog', format: 'openai', lab: 'openai', official: true, channel: 'api',
    everyMs: 15 * SECOND, url: 'https://developers.openai.com/api/docs/changelog.md', lang: 'en',
    label: 'changelog officiel de l’API OpenAI', home: 'https://developers.openai.com/api/docs/changelog',
  },
  {
    id: 'claude-api', type: 'changelog', format: 'claude', lab: 'anthropic', labName: 'Claude', official: true,
    channel: 'api', everyMs: 15 * SECOND, url: 'https://platform.claude.com/docs/en/release-notes/overview.md',
    lang: 'en', label: 'notes de version officielles de l’API Claude',
    home: 'https://platform.claude.com/docs/en/release-notes/overview',
  },
  {
    id: 'anthropic', type: 'sitemap', lab: 'anthropic', official: true, everyMs: 10 * SECOND,
    url: 'https://www.anthropic.com/sitemap.xml', label: 'blog officiel Anthropic', lang: 'en',
    match: /^https:\/\/www\.anthropic\.com\/news\/[a-z0-9][a-z0-9-]*$/i,
  },
  {
    id: 'claude-changelog', type: 'sitemap', lab: 'anthropic', labName: 'Claude', official: true,
    everyMs: 10 * SECOND, url: 'https://claude.com/sitemap.xml', label: 'nouveautés Claude (claude.com)', lang: 'en',
    home: 'https://claude.com/changelog',
    match: /^https:\/\/claude\.com\/changelog\/[a-z0-9][a-z0-9-]*$/i,
    // Détails d'administration (API admin, entreprise, conformité) : pas
    // des nouveautés pour les utilisateurs.
    minor: /\b(?:admin|enterprise|analytics|user management|scim|sso|audit|compliance|transparency|billing|invoices?|data residency|aaif|soc ?2|hipaa)\b/i,
    // Changelog très détaillé : une fonctionnalité ne passe que si le titre
    // l'annonce comme un lancement (« Introducing… », « … is now available »).
    strictFeatures: true,
  },
  {
    id: 'deepmind', type: 'rss', lab: 'google', labName: 'Google DeepMind', official: true, everyMs: 10 * SECOND,
    url: 'https://deepmind.google/blog/rss.xml', label: 'blog Google DeepMind', lang: 'en',
    home: 'https://deepmind.google/blog/',
  },
  {
    id: 'google-ai', type: 'rss', lab: 'google', official: true, aiOnly: true, everyMs: 10 * SECOND,
    url: 'https://blog.google/technology/ai/rss/', label: 'blog officiel Google', lang: 'en',
  },
  {
    id: 'mistral', type: 'sitemap', lab: 'mistral', official: true, everyMs: 10 * SECOND,
    url: 'https://mistral.ai/sitemap-0.xml', label: 'blog officiel Mistral AI', lang: 'en',
    match: /^https:\/\/mistral\.ai\/news\/[a-z0-9][a-z0-9-]*\/?$/i,
    genericDesc: /most powerful AI platform for enterprises/i,
  },
  {
    id: 'meta', type: 'rss', lab: 'meta', official: true, aiOnly: true, everyMs: 20 * SECOND,
    url: 'https://about.fb.com/news/feed/', label: 'newsroom officiel Meta', lang: 'en',
    home: 'https://ai.meta.com/blog/',
  },
  {
    id: 'deepseek', type: 'sitemap', lab: 'deepseek', official: true, everyMs: 20 * SECOND,
    url: 'https://api-docs.deepseek.com/sitemap.xml', label: 'annonces officielles DeepSeek', lang: 'en',
    match: /^https:\/\/api-docs\.deepseek\.com\/news\/news\d+\/?$/i,
    // Pages sans date : elle est dans l'URL (news261214 = 14/12/2026 ;
    // les toutes premières, news0802, datent de 2024).
    urlDate: (u) => {
      const m = String(u).match(/\/news(\d{2})?(\d{2})(\d{2})\/?$/);
      return m ? Date.UTC(m[1] ? 2000 + Number(m[1]) : 2024, Number(m[2]) - 1, Number(m[3])) : null;
    },
    genericImage: /deepseek-social-card/i,
  },
  {
    id: 'microsoft', type: 'rss', lab: 'microsoft', official: true, aiOnly: true, everyMs: 30 * SECOND,
    url: 'https://news.microsoft.com/source/topics/ai/feed/', label: 'newsroom officiel Microsoft', lang: 'en',
  },
  {
    id: 'apple', type: 'rss', lab: 'apple', official: true, aiOnly: true, everyMs: 30 * SECOND,
    url: 'https://www.apple.com/newsroom/rss-feed.rss', label: 'newsroom officiel Apple', lang: 'en',
  },
  {
    id: 'amazon', type: 'rss', lab: 'amazon', official: true, aiOnly: true, everyMs: 30 * SECOND,
    url: 'https://www.aboutamazon.com/news/rss', label: 'newsroom officiel Amazon', lang: 'en',
  },
  {
    id: 'nvidia', type: 'rss', lab: 'nvidia', official: true, aiOnly: true, modelsOnly: true, everyMs: 30 * SECOND,
    url: 'https://blogs.nvidia.com/feed/', label: 'blog officiel NVIDIA', lang: 'en',
  },
  {
    id: 'openrouter', type: 'openrouter', everyMs: 60 * SECOND,
    url: 'https://openrouter.ai/api/v1/models', label: 'API OpenRouter',
  },
  {
    id: 'huggingface', type: 'rss', press: 'hf', everyMs: 60 * SECOND,
    url: 'https://huggingface.co/blog/feed.xml', label: 'blog Hugging Face', lang: 'en',
  },
  {
    id: 'techcrunch', type: 'rss', press: true, everyMs: 30 * SECOND,
    url: 'https://techcrunch.com/category/artificial-intelligence/feed/', label: 'TechCrunch', lang: 'en',
  },
  {
    id: 'the-decoder', type: 'rss', press: true, everyMs: 30 * SECOND,
    url: 'https://the-decoder.com/feed/', label: 'The Decoder', lang: 'en',
  },
]);
const SOURCE_BY_ID = new Map(SOURCES.map((s) => [s.id, s]));

// — Classification —
const LAUNCH_RE = new RegExp(
  '\\b(?:' + [
    'introduc(?:e|es|ed|ing)', 'announc(?:e|es|ed|ing)', 'launch(?:es|ed|ing)?', 'releas(?:e|es|ed|ing)',
    'unveil(?:s|ed|ing)?', 'debut(?:s|ed|ing)?', 'meet', 'welcome', 'roll(?:s|ed|ing)? out',
    'now (?:available|live|open|rolling|in|on|lets?|supports|has|with|for)',
    '(?:is|are) (?:now )?(?:here|live|out|available)', 'available', 'arriv(?:e|es|ed|ing)',
    'ship(?:s|ped|ping)', 'expand(?:s|ed|ing)', 'add(?:s|ed|ing)?', 'get(?:s|ting)?', 'gains?',
    'can now', 'starts? (?:testing|rolling)', 'tests?', 'testing', 'preview', 'beta',
    'try (?:the )?new', 'upgrade[sd]?', 'our (?:new|newest|latest|first|next|frontier|most (?:capable|advanced|intelligent|powerful))',
  ].join('|') + ')\\b',
  'i',
);
const REMOVAL_RE = new RegExp(
  '\\b(?:' + [
    'deprecat\\w*', 'sunset(?:s|ting)?', 'retir(?:e|es|ed|ing|ement)', 'shut(?:s|ting)? down', 'shutdown',
    'discontinu\\w*', '(?:end|ends|ending) (?:support|access)', 'no longer (?:available|supported|offered)',
    'phas(?:e|es|ed|ing) out', 'wind(?:s|ing)? down', 'remov(?:e|es|ed|ing)', 'kill(?:s|ed|ing)?',
    'scrap(?:s|ped|ping)?', 'axe[sd]?', 'going away',
  ].join('|') + ')\\b',
  'i',
);
const MODEL_FAMILIES =
  'gpt|claude|opus|sonnet|haiku|gemini|gemma|veo|imagen|lyria|genie|llama|muse|mistral|mixtral|codestral|' +
  'magistral|devstral|pixtral|ministral|voxtral|grok|deepseek|qwen|phi|nemotron|kimi|glm|minimax|sora|whisper|nova';
const MODEL_VERSION_RE = new RegExp(
  '\\b(?:o\\d+(?:-(?:mini|pro|high))?\\b|(?:' + MODEL_FAMILIES + ')(?:[\\s-]+[a-z]+){0,2}[\\s-]?\\d+(?:\\.\\d+)*(?:\\b|(?=[a-z])))',
  'i',
);
// Blogs officiels : verbes de lancement sans les tournures trop vagues de la
// presse (« expanding our safeguards… » n'est pas une sortie).
const OFFICIAL_LAUNCH_RE = new RegExp(
  '\\b(?:' + [
    'introduc(?:e|es|ed|ing)', 'announc(?:e|es|ed|ing)', 'launch(?:es|ed|ing)?', 'releas(?:e|es|ed|ing)',
    'unveil(?:s|ed|ing)?', 'debut(?:s|ed|ing)?', 'meet', 'welcome', 'roll(?:s|ed|ing)? out',
    'now (?:available|live|open|rolling|in|on|lets?|supports|has|with|for)',
    '(?:is|are) (?:now )?(?:here|live|out|available)', 'available', 'can now', 'try (?:the )?new',
    'preview', 'beta', 'early access',
    'our (?:new|newest|latest|first|frontier|most (?:capable|advanced|intelligent|powerful))',
  ].join('|') + ')\\b',
  'i',
);
const STRONG_LAUNCH_RE = /\b(?:introduc\w*|launch\w*|announc\w*|releas\w*|unveil\w*|debut\w*|meet|welcome|now available|available (?:now|today)|(?:is|are) (?:now )?(?:here|live|out)|our (?:new|newest|latest|first|frontier|most (?:capable|advanced|intelligent|powerful)))\b/i;
const FEATURE_DESC_RE = /\b(?:can now|now (?:lets?|supports|available|in|on)|you can now|is (?:now )?(?:here|live|available)|rolling out|in (?:beta|preview)|(?:experimental|public|research|limited) (?:preview|beta))\b/i;
// Déploiement d'un produit existant dans un pays : pas une nouveauté (sauf
// Europe / France / États-Unis, où sortent les fonctionnalités majeures).
const REGIONAL_RE = /\b(?:now (?:available )?in|comes? to|coming to|launch(?:es|ed)? in|arriv(?:es|ed|ing) in|expand(?:s|ed|ing)? to|roll(?:s|ed|ing)? out in)\s+(?:india|japan|brazil|canada|australia|(?:south )?korea|mexico|indonesia|the uk|uk|united kingdom|singapore|africa|latin america|asia|china|taiwan|thailand|vietnam|philippines|turkey|t[uü]rkiye|saudi arabia|the uae|uae|nigeria|kenya|argentina|colombia|chile|pakistan|bangladesh|egypt)\b/i;
const MODEL_WORD_RE = /\b(?:models?|llms?|open[\s-]weights?|weights|checkpoints?)\b/i;
// Familles qui ne désignent que des modèles (« EmbeddingGemma », « Llama 5 »…),
// contrairement à Gemini / Claude / Grok qui sont aussi des applications.
const MODEL_ONLY_FAMILY_RE = /(?:gemma|llama|qwen\d*|mixtral|codestral|devstral|magistral|pixtral|ministral|voxtral|nemotron|lyria|imagen)\b|\bveo\b/i;
// « … with 2 new models », « a new reasoning model »
const NEW_MODEL_RE = /\bnew\b(?:\s+[\w.-]+){0,3}?\s+(?:models?|llms?)\b/i;
// Sources généralistes (blog Google, newsroom Meta) : l'annonce doit parler d'IA.
const FAMILY_NAME_RE = new RegExp('\\b(?:' + MODEL_FAMILIES + ')\\b', 'i');
const AI_TERMS_RE = /\b(?:ai|gemini|agents?|agentic|models?|llms?|deepmind|notebooklm|gemma|veo|imagen|lyria|ai mode|ai overviews|meta ai|llama|muse|assistant|machine learning|superintelligence|generative|apple intelligence|siri|alexa\+?|copilot|nova|nemotron|chatbot)\b/i;
// « Lyria 4: … », « Gemini Decision 2 — … » : nom versionné en tête de titre.
const TITLE_HEAD_RE = /^[A-Z][\w.+-]*(?:\s[\w.+-]+){0,3}\s\d+(?:\.\d+)*\s*[:–—-]\s/;
const PRODUCT_RE = new RegExp(
  '\\b(?:' + [
    'chatgpt', 'codex', 'sora', 'operator', 'claude', 'gemini', 'notebooklm', 'meta ai', 'le chat', 'grok',
    'copilot', 'siri', 'alexa\\+?', 'ai mode', 'ai overviews', 'api', 'apps?', 'agents?', 'features?',
    'mode', 'voice', 'search', 'memory', 'canvas', 'projects?', 'connectors?', 'plugins?', 'extensions?',
    'integrations?', 'browser', 'assistant', 'workspace', 'tools?', 'skills', 'subscriptions?', 'plans?',
    'tier', 'pricing', 'video', 'image', 'images',
  ].join('|') + ')\\b',
  'i',
);
const HOWTO_RE = new RegExp(
  '^(?:' + [
    'how', 'why', 'what', 'when', 'where', 'who', 'inside', 'behind', 'lessons', 'a look', 'looking',
    'the (?:state|future|year|story|case|road)', 'our (?:approach|commitment|response|principles)',
    '\\d+ (?:ways|things|tips|lessons)', 'q&a', 'podcast', 'interview', 'ask', 'building', 'measuring',
    'understanding', 'staying', 'reflections', 'a conversation',
  ].join('|') + ')\\b',
  'i',
);
const RECAP_RE = /\b(?:year in review|recap|round-?up|wrapped|highlights|in review|also shipped|shipped this week|everything (?:\w+ )?(?:announced|new)|this week in|weekly|digest|newsletter)\b/i;
const PRESS_SKIP_RE = new RegExp(
  '\\b(?:' + [
    'lawsuits?', 'sues?', 'sued', 'suing', 'court', 'judge', 'antitrust', 'ftc', 'doj', 'regulat\\w*',
    'congress', 'senate', 'lawmakers?', 'valuation', 'funding', 'raises?', 'raised', 'ipo', 'investors?',
    'invest(?:s|ing|ment)', 'stock', 'shares', 'earnings', 'revenue', 'data ?cent(?:er|re)s?', 'layoffs?',
    'hires?', 'hiring', 'poach\\w*', 'interview', 'podcast', 'opinion', 'deal', 'acqui\\w+',
    'partner(?:s|ship)?', 'lobby\\w*', 'election', 'bans?', 'banned', 'chips?', 'gpus?', 'nuclear',
    'tariffs?', 'ceo', 'cfo', 'cto', 'departs', 'quits', 'resigns?', 'outage', 'breach', 'leak(?:s|ed)?',
    'hack(?:ed|ers?)?', 'reportedly', 'rumou?r\\w*', 'says?', 'wants?', 'warns?',
  ].join('|') + ')\\b',
  'i',
);
const HF_LAUNCH_RE = /^(?:welcome|introducing|announcing|meet|releasing|say hello)\b|\b(?:is (?:now )?(?:here|out|available)|released?)\b/i;
const OPENAI_SKIP_URL_RE = /^https?:\/\/(?:www\.)?openai\.com\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(?:business|customer-stories|policies|academy|careers|global-affairs)\//i;
const OPENAI_STRONG_CATS = new Set(['release', 'product']);

/** Tirets typographiques (U+2010…U+2015, U+2212) → « - » : « GPT‑6.3 » = « GPT-6.3 ». */
function normText(text) {
  return collapseSpace(text).replace(/[\u2010-\u2015\u2212]/g, '-');
}

function subjectLab(title) {
  const head = String(title || '').split(/\s+/).slice(0, 3).join(' ');
  for (const [lab, re] of LAB_PATTERNS) if (re.test(head)) return lab;
  return null;
}

function labIn(text) {
  const s = String(text || '');
  let best = null;
  for (const [lab, re] of LAB_PATTERNS) {
    const m = s.match(re);
    if (m && (best == null || m.index < best.index)) best = { lab, index: m.index };
  }
  return best && best.lab;
}

function slugWords(url) {
  try {
    const parts = new URL(url).pathname.split('/').filter(Boolean);
    return (parts[parts.length - 1] || '').replace(/[-_]+/g, ' ');
  } catch {
    return '';
  }
}

/** Article de presse : sujet = un géant de l'IA, verbe de lancement/retrait dans le titre. */
function classifyPress(item) {
  const title = normText(item && item.title);
  if (!title || /\?\s*$/.test(title)) return null;
  const lab = subjectLab(title);
  if (!lab) return null;
  if (HOWTO_RE.test(title) || RECAP_RE.test(title) || PRESS_SKIP_RE.test(title)) return null;
  if (REMOVAL_RE.test(title)) return { kind: 'removal', lab };
  if (NEW_MODEL_RE.test(title)) return { kind: 'model', lab };
  if (!LAUNCH_RE.test(title)) return null;
  if (MODEL_VERSION_RE.test(title) || MODEL_WORD_RE.test(title) || MODEL_ONLY_FAMILY_RE.test(title)) return { kind: 'model', lab };
  if (PRODUCT_RE.test(title)) return { kind: 'feature', lab };
  return null;
}

/** Blog Hugging Face : uniquement les sorties de modèles des grands labos. */
function classifyHf(item) {
  const title = normText(item && item.title);
  if (!title || !HF_LAUNCH_RE.test(title)) return null;
  const lab = labIn(title);
  if (!lab) return null;
  return { kind: 'model', lab };
}

/** Blog officiel d'un labo. */
function classifyOfficial(item, src) {
  const title = normText(item && item.title);
  if (!title) return null;
  const desc = normText(item.desc);
  const slug = slugWords(item.url);
  const titleSlug = title + ' ' + slug;
  const all = [title, desc, slug].join(' ');
  const cats = (item.categories || []).map((c) => String(c).toLowerCase());
  if (RECAP_RE.test(title)) return null;
  if (HOWTO_RE.test(title) && !/\b(?:introduc|launch|announc)/i.test(title)) return null;
  if (REGIONAL_RE.test(title)) return null;
  if (src && src.minor && src.minor.test(titleSlug)) return null;
  if (src && src.aiOnly && !(AI_TERMS_RE.test(all) || MODEL_ONLY_FAMILY_RE.test(all) || MODEL_VERSION_RE.test(all))) {
    return null;
  }

  if (src && src.id === 'openai') {
    if (OPENAI_SKIP_URL_RE.test(item.url || '')) return null;
    if (!cats.some((c) => OPENAI_STRONG_CATS.has(c))) {
      // Recherche, entreprise, sécurité, sans catégorie… : seulement un vrai
      // lancement de modèle ou un retrait annoncés dans le titre.
      if (REMOVAL_RE.test(title)) return { kind: 'removal' };
      if (OFFICIAL_LAUNCH_RE.test(titleSlug) && MODEL_VERSION_RE.test(title)) return { kind: 'model' };
      return null;
    }
  }

  const versionedHead = title.search(MODEL_VERSION_RE) === 0;
  const titleHead = TITLE_HEAD_RE.test(title);
  const modelInTitle = MODEL_VERSION_RE.test(titleSlug) || titleHead || MODEL_WORD_RE.test(title) ||
    MODEL_ONLY_FAMILY_RE.test(titleSlug) || NEW_MODEL_RE.test(title);
  const modelInDesc = MODEL_WORD_RE.test(desc);
  const launchTitle = OFFICIAL_LAUNCH_RE.test(titleSlug) || titleHead || versionedHead;
  const strongDesc = STRONG_LAUNCH_RE.test(desc);

  if (REMOVAL_RE.test(title) || /\b(?:deprecat|retir|sunset|discontinu)\w*/i.test(desc)) return { kind: 'removal' };
  if (launchTitle && modelInTitle) return { kind: 'model' };
  if (STRONG_LAUNCH_RE.test(titleSlug) && modelInDesc) return { kind: 'model' };
  // « Advancing cyber defense with Gemini Titanium » + « … is our frontier model »
  if (strongDesc && modelInDesc && (FAMILY_NAME_RE.test(title) || modelInTitle)) return { kind: 'model' };
  if (versionedHead || titleHead) return { kind: 'model' };
  // « Mistral Crash Dynamics (Crashtral): physics foundation model »
  if (/:\s.*\b(?:models?|llms?)\b/i.test(title)) return { kind: 'model' };
  if ((launchTitle || FEATURE_DESC_RE.test(desc) || /\bnew\b/i.test(title)) && PRODUCT_RE.test(all)) {
    return { kind: 'feature' };
  }
  if (src && src.id === 'openai') return { kind: 'announce' };
  return null;
}

/** Applique les restrictions de la source (modelsOnly) au classement officiel. */
function classifyForSource(item, src) {
  const cls = classifyOfficial(item, src);
  if (cls && src && src.modelsOnly && cls.kind !== 'model' && cls.kind !== 'removal') return null;
  if (cls && src && src.strictFeatures && cls.kind === 'feature') {
    const title = normText(item.title);
    if (!STRONG_LAUNCH_RE.test(title) && !FEATURE_DESC_RE.test(title)) return null;
  }
  return cls;
}

// — Notes de version des API (OpenAI, Claude) —
const MONTHS = Object.freeze({ jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 });

function monthIndex(name) {
  const m = MONTHS[String(name || '').slice(0, 3).toLowerCase()];
  return m == null ? null : m;
}

/** « January 22, 2027 » → timestamp UTC, sinon null. */
function parseLongDate(text) {
  const m = String(text || '').match(/\b([A-Z][a-z]+)\s+(\d{1,2}),\s*(\d{4})\b/);
  if (!m) return null;
  const mi = monthIndex(m[1]);
  return mi == null ? null : Date.UTC(Number(m[3]), mi, Number(m[2]));
}

/** Markdown → texte : liens et gras aplatis, balises retirées, `code` conservé. */
function mdText(s) {
  return collapseSpace(String(s || '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/<\/?[A-Za-z][^>]*>/g, ' ')
    .replace(/^\s*[*-]\s+/gm, ''));
}

// Résumé affiché : les `identifiants` deviennent du texte simple (échappés,
// les accents graves s'afficheraient tels quels dans Discord).
function plainCode(s) {
  return String(s || '').replace(/`([^`]*)`/g, '$1');
}

function mdLinks(s) {
  return [...String(s || '').matchAll(/\]\((https?:\/\/[^)\s]+)\)/g)].map((m) => m[1]);
}

/** Identifiant de modèle comparable entre sources : « Claude Sonnet 5.5 » = « anthropic/claude-sonnet-5.5 ». */
function modelSlug(name) {
  return String(name || '').toLowerCase().split('/').pop().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

function joinFr(list) {
  const l = list.filter(Boolean);
  if (l.length <= 1) return l.join('');
  return l.slice(0, -1).join(', ') + ' et ' + l[l.length - 1];
}

const MODEL_ID_RE = /^(?:gpt|o\d|chatgpt|codex|sora|whisper|tts|dall|omni|text-|computer|claude|gemini|gemma)[a-z0-9.-]*$/i;

/**
 * Changelog de l'API OpenAI (markdown) → entrées classées. Une entrée
 * « Feature · Model: x » n'est un nouveau modèle que si x n'apparaissait dans
 * aucune entrée plus ancienne (sinon : nouvelle option d'un modèle connu).
 */
function parseOpenAiChangelog(md, now = Date.now(), maxAgeMs = CHANGELOG_MAX_AGE_MS) {
  const lines = String(md || '').split(/\r?\n/);
  const raw = [];
  let year = null;
  let month = null;
  let cur = null;
  for (const line of lines) {
    let m = line.match(/^##\s+([A-Za-z]+),?\s+(\d{4})\s*$/);
    if (m) { cur = null; month = monthIndex(m[1]); year = Number(m[2]); continue; }
    m = line.match(/^###\s+([A-Za-z]+)\.?\s+(\d{1,2})\s*$/);
    if (m) {
      const mi = monthIndex(m[1]);
      cur = { date: year != null && mi != null ? Date.UTC(year, mi, Number(m[2])) : null, type: null, tags: '', body: [] };
      if (month != null && mi != null && mi > month) cur.date = Date.UTC(year - 1, mi, Number(m[2]));
      raw.push(cur);
      continue;
    }
    if (!cur) continue;
    if (cur.type == null) {
      if (!line.trim()) continue;
      const t = line.match(/^(Feature|Update|Fix|Announcement|Deprecation|Removal)\b\s*(.*)$/);
      cur.type = t ? t[1] : '';
      if (t) { cur.tags = t[2]; continue; }
    }
    cur.body.push(line);
  }
  const known = new Set();
  const out = [];
  for (const e of raw.slice().reverse()) {
    const models = [...e.tags.matchAll(/Model:\s*([^\s·]+)/g)].map((m) => m[1]);
    const body = e.body.join('\n').trim();
    const text = mdText(body);
    const first = splitSentences(text)[0] || text;
    const fresh = models.filter((x) => !known.has(x));
    for (const x of models) known.add(x);
    if (!text || /\bSDK\b/.test(first)) continue;
    let kind = null;
    let list = [];
    if (/\b(?:announced the deprecation|will (?:be )?(?:shut ?down|deprecated|retired|removed)|deprecat\w*)\b/i.test(text)) {
      kind = 'deprecation';
    } else if (/\b(?:shut down|no longer available|(?:has|have) been (?:removed|retired)|(?:is|are) now retired)\b/i.test(first)) {
      kind = 'removal';
    } else if (e.type === 'Feature' && fresh.length) {
      kind = 'model';
      list = fresh;
    }
    if (!kind) continue;
    if (kind !== 'model') {
      // Modèles de la 1re phrase seulement : la suite cite les remplaçants.
      list = [...new Set([...first.matchAll(/`([^`\s]+)`/g)].map((m) => m[1]).filter((x) => MODEL_ID_RE.test(x)))];
    }
    const links = mdLinks(body);
    const modelLink = links.find((u) => /\/docs\/models\//.test(u));
    const url = (kind === 'model' && modelLink) || links.find((u) => /deprecations/.test(u)) ||
      'https://developers.openai.com/api/docs/changelog';
    let title;
    if (kind === 'model') title = joinFr(list) + (list.length > 1 ? ' disponibles' : ' disponible') + ' sur l’API OpenAI';
    else if (list.length && list.length <= 4) title = joinFr(list) + (kind === 'removal' ? ' retiré' : ' bientôt retiré') + (list.length > 1 ? 's' : '') + ' de l’API OpenAI';
    else title = first;
    if (e.date != null && now - e.date > maxAgeMs) continue;
    out.push({
      key: 'cl:openai:' + kind + ':' + sha(list.length ? list.slice().sort().join(',') : first),
      url,
      sharedUrl: url !== modelLink,
      title,
      desc: plainCode(text),
      date: e.date,
      cls: { kind },
      models: list.map((id) => ({ id, name: id })),
      exp: kind === 'deprecation' ? parseLongDate(text) : null,
    });
  }
  return { total: raw.length, entries: out.reverse() };
}

/**
 * Notes de version de l'API Claude (markdown) : une puce par changement.
 * Seuls passent les lancements de modèles et leurs retraits.
 */
function parseClaudeNotes(md, now = Date.now(), maxAgeMs = CHANGELOG_MAX_AGE_MS) {
  const out = [];
  let date = null;
  let total = 0;
  for (const line of String(md || '').split(/\r?\n/)) {
    const h = line.match(/^#{2,4}\s+([A-Z][a-z]+ \d{1,2},\s*\d{4})\s*$/);
    if (h) { date = parseLongDate(h[1]); total++; continue; }
    const b = line.match(/^\s*[*-]\s+(.+)$/);
    if (!b || date == null) continue;
    const bullet = b[1];
    const text = mdText(bullet);
    let kind = null;
    let names = [];
    const bold = [...bullet.matchAll(/\*\*(Claude [^*]{2,40}?)\*\*/g)].map((m) => collapseSpace(m[1]));
    let m = text.match(/\bannounced the deprecation of (?:the )?(Claude [A-Z][\w.]*(?: [A-Z0-9][\w.]*){0,3}) models?\b/);
    if (m) { kind = 'deprecation'; names = [m[1]]; }
    if (!kind && (m = text.match(/\b(?:we['’]ve|we have) retired (?:the )?(Claude [A-Z][\w.]*(?: [A-Z0-9][\w.]*){0,3}) models?\b/i))) {
      kind = 'removal';
      names = [m[1]];
    }
    if (!kind && bold.length && /\b(?:launch\w*|introduc\w*|releas\w*)\b/i.test(text.split(bold[0])[0] || '')) {
      kind = 'model';
      names = [...new Set(bold)];
    }
    if (!kind) continue;
    if (now - date > maxAgeMs) continue;
    const ids = [...new Set([...bullet.matchAll(/`(claude-[a-z0-9-]+)`/g)].map((x) => x[1]))];
    const links = mdLinks(bullet);
    const modelLink = links.find((u) => /\/(?:models|about-claude\/models)\//.test(u));
    const url = modelLink || 'https://platform.claude.com/docs/en/release-notes/overview';
    const names2 = joinFr(names);
    const plural = names.length > 1;
    const title = kind === 'model'
      ? names2 + (plural ? ' disponibles' : ' disponible') + ' sur l’API Claude'
      : names2 + (kind === 'removal' ? ' retiré' : ' bientôt retiré') + (plural ? 's' : '') + ' de l’API Claude';
    out.push({
      key: 'cl:claude:' + kind + ':' + sha(names.map(modelSlug).sort().join(',')),
      url,
      sharedUrl: !modelLink,
      title,
      desc: plainCode(text),
      date,
      cls: { kind },
      models: names.map((name, i) => ({ id: ids[i] || modelSlug(name), name })),
      exp: kind === 'deprecation' ? parseLongDate((text.match(/scheduled for ([A-Z][a-z]+ \d{1,2},\s*\d{4})/) || [])[1]) : null,
    });
  }
  return { total, entries: out };
}

// — Texte : mots significatifs (doublons) —
const WORD_STOP = new Set((
  'a an the of to in on for and or is are be was were it its this that these those with from by as at into ' +
  'over our your their we you they i new now today just more most than how what why when who which will can ' +
  'about after before not no all any via out up has have had his her them us de la le les des et en du un une'
).split(' '));
const LAB_WORDS = new Set((
  'ai openai chatgpt anthropic claude google gemini deepmind meta mistral xai grok microsoft copilot apple ' +
  'amazon aws nvidia deepseek qwen alibaba model models launch launches launched launching introduces ' +
  'introducing introduced announces announced adds added add rolls rolling roll users feature features app ' +
  'apps available release releases released gets get brings bring'
).split(' '));

function words(text) {
  return String(text || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9.]+/g, ' ')
    .split(' ')
    .map((w) => w.replace(/^\.+|\.+$/g, ''))
    .filter((w) => w && !WORD_STOP.has(w) && (w.length > 1 || /\d/.test(w)));
}

function significant(list) {
  return [...new Set(list)].filter((w) => !LAB_WORDS.has(w));
}

// — Utilitaires —
function sha(s) {
  return createHash('sha1').update(String(s)).digest('hex').slice(0, 16);
}

/** URL comparable : sans www, utm_*, ancre ni barre finale. */
function canonicalUrl(u) {
  const n = normalizeUrl(u);
  if (!n) return '';
  try {
    const url = new URL(n);
    url.hash = '';
    url.hostname = url.hostname.toLowerCase().replace(/^www\./, '');
    for (const k of [...url.searchParams.keys()]) if (/^(?:utm_\w+|ref|src)$/i.test(k)) url.searchParams.delete(k);
    return url.toString().replace(/\/+(?=\?|$)/, '');
  } catch {
    return '';
  }
}

function urlKey(u) {
  const c = canonicalUrl(u);
  return c ? sha(c) : '';
}

function parseDate(raw) {
  if (raw == null || raw === '') return null;
  const t = typeof raw === 'number' ? raw : Date.parse(String(raw));
  return Number.isFinite(t) && t > 0 ? t : null;
}

function header(res, name) {
  try {
    return res && res.headers && typeof res.headers.get === 'function' ? res.headers.get(name) : null;
  } catch {
    return null;
  }
}

function labOf(id) {
  return LABS[id] || LABS.other;
}

function sourceOf(id) {
  return SOURCE_BY_ID.get(id) || null;
}

// — Lecture des sources —
async function fetchConditional(src, meta, deps = {}) {
  const headers = { 'User-Agent': DEFAULT_UA, Accept: src.type === 'openrouter' ? 'application/json' : '*/*' };
  if (meta && meta.etag) headers['If-None-Match'] = meta.etag;
  if (meta && meta.lastModified) headers['If-Modified-Since'] = meta.lastModified;
  const res = await fetchWithRetry(src.url, {
    headers,
    timeout: FETCH_TIMEOUT_MS,
    maxAttempts: 2,
    baseDelayMs: 400,
    maxDelayMs: 2000,
    maxRetryAfterMs: 30 * SECOND,
    label: 'ia ' + src.id,
    fetch: deps.fetch,
  });
  if (res.status === 304) return { notModified: true };
  if (!res.ok) {
    try { await readResponseBody(res, { maxBytes: 64 * 1024 }); } catch {}
    throw new Error('HTTP ' + res.status);
  }
  const body = await readResponseBody(res, { maxBytes: MAX_BODY_BYTES });
  return { body, etag: header(res, 'etag'), lastModified: header(res, 'last-modified') };
}

/** Catégories RSS (<category>) par lien : OpenAI y range Release / Product. */
function rssCategories(xml) {
  const map = new Map();
  for (const [block] of String(xml || '').matchAll(/<(?:item|entry)[\s>][\s\S]*?<\/(?:item|entry)>/gi)) {
    const link = (block.match(/<link>([^<]+)<\/link>/i) || block.match(/<link[^>]*href=["']([^"']+)["']/i) || [])[1];
    if (!link) continue;
    const cats = [...block.matchAll(/<category\b([^>]*)>([\s\S]*?)<\/category>|<category\b[^>]*term=["']([^"']+)["'][^>]*\/>/gi)]
      .map((m) => collapseSpace(stripHtml(decodeXml(m[2] != null ? m[2] : m[3]))))
      .filter(Boolean);
    map.set(canonicalUrl(decodeXml(link.trim())), cats);
  }
  return map;
}

/**
 * Corps d'une source → candidats { key, source, url, title, desc, image, date }.
 * Lève une erreur si le corps n'a pas la forme attendue (page d'erreur servie
 * en 200…) : la source n'est alors ni seedée ni marquée à jour.
 */
function parseSource(src, body, now = Date.now(), options = {}) {
  const maxAge = Number(options.maxAgeMs) || MAX_FEED_AGE_MS;
  if (src.type === 'rss') {
    const items = parseRssItems(body);
    if (!items.length) throw new Error('flux vide ou illisible');
    const cats = rssCategories(body);
    const out = [];
    for (const it of items.slice(0, 80)) {
      const date = parseDate(decodeXml(it.dateRaw || '').trim());
      if (date != null && now - date > maxAge) continue;
      const key = urlKey(it.link);
      if (!key) continue;
      out.push({
        key,
        source: src.id,
        url: it.link,
        title: it.title,
        desc: it.desc,
        image: it.image || null,
        date,
        categories: cats.get(canonicalUrl(it.link)) || [],
      });
    }
    return out;
  }
  if (src.type === 'sitemap') {
    const entries = [...String(body || '').matchAll(/<url>([\s\S]*?)<\/url>/gi)].map((m) => ({
      loc: decodeXml((m[1].match(/<loc>\s*([^<\s]+)\s*<\/loc>/i) || [])[1] || ''),
      lastmod: parseDate((m[1].match(/<lastmod>\s*([^<\s]+)\s*<\/lastmod>/i) || [])[1]),
    }));
    if (entries.length < 5) throw new Error('sitemap vide ou illisible');
    const out = [];
    const seen = new Set();
    for (const { loc, lastmod } of entries) {
      if (!loc || !src.match.test(loc)) continue;
      const key = urlKey(loc);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const date = typeof src.urlDate === 'function' ? src.urlDate(loc) : null;
      out.push({ key, source: src.id, url: loc, title: '', desc: '', image: null, date, lastmod: lastmod || date, categories: [] });
    }
    if (!out.length) throw new Error('aucune URL d’article dans le sitemap');
    return out;
  }
  if (src.type === 'changelog') {
    const age = Number(options.maxAgeMs) || CHANGELOG_MAX_AGE_MS;
    const parsed = src.format === 'claude' ? parseClaudeNotes(body, now, age) : parseOpenAiChangelog(body, now, age);
    if (parsed.total < 3) throw new Error('changelog vide ou illisible');
    return parsed.entries.map((e) => ({
      key: e.key, source: src.id, url: e.url, title: e.title, desc: e.desc, image: null, date: e.date,
      lastmod: null, categories: [], cls: e.cls, models: e.models, sharedUrl: e.sharedUrl, exp: e.exp,
    }));
  }
  if (src.type === 'links') {
    const out = [];
    const seen = new Set();
    for (const [link] of String(body || '').matchAll(src.match)) {
      const key = urlKey(link);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push({ key, source: src.id, url: link, title: '', desc: '', image: null, date: null, lastmod: null, categories: [] });
    }
    if (out.length < 3) throw new Error('page du blog sans liens d’articles');
    return out;
  }
  throw new Error('type de source inconnu : ' + src.type);
}

// — Métadonnées de la page (og:title, og:image, date…) —
const TITLE_SUFFIX_RE = /\s+[|\\–—-]\s+(?:OpenAI|Anthropic|Google DeepMind|Google|Meta AI|AI at Meta|Mistral AI|Mistral|The Verge|TechCrunch|Hugging Face|Microsoft Source|Microsoft|NVIDIA Blog|NVIDIA|Apple Newsroom(?: \([^)]*\))?|Apple|About Amazon|Amazon|DeepSeek API Docs|DeepSeek|The Decoder)\s*$/i;

function parsePageMeta(html, baseUrl) {
  const head = String(html || '').slice(0, 800000);
  const meta = {};
  for (const [tag] of head.matchAll(/<meta\b[^>]*>/gi)) {
    const k = (tag.match(/\b(?:property|name|itemprop)\s*=\s*(["'])(.*?)\1/i) || [])[2];
    const v = (tag.match(/\bcontent\s*=\s*(["'])([\s\S]*?)\1/i) || [])[2];
    if (!k || v == null) continue;
    const key = k.toLowerCase();
    if (!(key in meta)) meta[key] = collapseSpace(stripHtml(decodeXml(v)));
  }
  const titleTag = (head.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1];
  const title = collapseSpace(
    (meta['og:title'] || meta['twitter:title'] || collapseSpace(stripHtml(decodeXml(titleTag || '')))).replace(TITLE_SUFFIX_RE, ''),
  );
  const desc = meta['og:description'] || meta.description || meta['twitter:description'] || '';
  let image = null;
  for (const raw of [meta['og:image:secure_url'], meta['og:image'], meta['twitter:image'], meta['twitter:image:src']]) {
    if (!raw) continue;
    try {
      const u = new URL(raw, baseUrl).toString();
      if (/^https?:\/\//i.test(u) && !/\.(?:svgz?|ico|gif)(?:[?#]|$)/i.test(u)) { image = u; break; }
    } catch {}
  }
  const ld = (head.match(/"datePublished"\s*:\s*"([^"]+)"/) || [])[1];
  const date = parseDate(meta['article:published_time'] || meta['og:published_time'] || ld);
  return { title, desc, image, date };
}

async function fetchPageMeta(url, deps = {}, attempts = 1) {
  if (typeof deps.pageMeta === 'function') return deps.pageMeta(url);
  try {
    const res = await fetchWithRetry(url, {
      headers: { 'User-Agent': DEFAULT_UA, Accept: 'text/html,application/xhtml+xml' },
      timeout: PAGE_TIMEOUT_MS,
      maxAttempts: attempts,
      baseDelayMs: 300,
      maxDelayMs: 1000,
      maxRetryAfterMs: 5 * SECOND,
      label: 'ia page',
      fetch: deps.fetch,
    });
    if (!res.ok) {
      try { await readResponseBody(res, { maxBytes: 64 * 1024 }); } catch {}
      return null;
    }
    const html = await readResponseBody(res, { maxBytes: MAX_PAGE_BYTES });
    return parsePageMeta(html, res.url || url);
  } catch (e) {
    console.warn('[ia] page illisible', url, String((e && e.message) || e).slice(0, 100));
    return null;
  }
}

function titleFromSlug(url) {
  const s = slugWords(url).trim();
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : '';
}

/** Complète un candidat avec les métadonnées de sa page (sans écraser le flux). */
function mergeMeta(c, meta, src) {
  const out = { ...c };
  if (meta) {
    if (!out.title && meta.title) out.title = meta.title;
    const genericDesc = src && src.genericDesc && meta.desc && src.genericDesc.test(meta.desc);
    if (meta.desc && !genericDesc && (!out.desc || out.desc.length < 40)) out.desc = meta.desc;
    if (!out.image && meta.image && !(src && src.genericImage && src.genericImage.test(meta.image))) out.image = meta.image;
    if (out.date == null && meta.date != null) out.date = meta.date;
  }
  if (!out.title) out.title = titleFromSlug(out.url);
  return out;
}

// — Préparation : classification + enrichissement —
function finalizeItem(c, cls, src, now) {
  const labId = cls.lab || src.lab || 'other';
  const lab = labOf(labId);
  return {
    key: c.key,
    altKeys: [],
    source: src.id,
    lab: labId,
    labName: (!cls.lab || cls.lab === src.lab) && src.labName ? src.labName : lab.name,
    kind: cls.kind,
    title: clampText(collapseSpace(c.title), MAX_TITLE),
    url: c.url,
    desc: collapseSpace(c.desc),
    image: c.image || null,
    date: c.date != null ? c.date : null,
    official: Boolean(src.official),
    press: Boolean(src.press),
    sourceLabel: src.label,
    sourceHome: src.home && (!cls.lab || cls.lab === src.lab) ? src.home : lab.home,
    lang: src.lang || (looksEnglish(c.title + ' ' + (c.desc || '')) ? 'en' : null),
    channel: src.channel || undefined,
    models: Array.isArray(c.models) && c.models.length ? c.models.slice(0, 10) : undefined,
    sharedUrl: c.sharedUrl || undefined,
    exp: c.exp != null ? c.exp : undefined,
    detectedAt: c.detectedAt || now,
    attempts: 0,
  };
}

/**
 * Candidats frais → { items, retry }. Les pages officielles sont toutes
 * enrichies (titre/date des sitemaps, image, résumé) ; la presse n'est lue
 * que si son titre passe le filtre. Une page officielle illisible dont le
 * classement dépend du résumé est retentée (RETRY_MAX_TRIES ticks).
 */
async function prepareItems(candidates, deps = {}, now = Date.now()) {
  const results = await Promise.all((candidates || []).map(async (c) => {
    const src = sourceOf(c.source);
    if (!src) return null;
    if (src.type === 'changelog') {
      if (!c.cls) return null;
      const item = finalizeItem(c, c.cls, src, now);
      console.log('[ia]', item.kind, '·', src.id, '·', item.title.slice(0, 90));
      return item;
    }
    if (src.press) {
      const cls = src.press === 'hf' ? classifyHf(c) : classifyPress(c);
      if (!cls) {
        console.log('[ia] ignoré ·', src.id, '·', String(c.title).slice(0, 90));
        return null;
      }
      const meta = c.image ? null : await fetchPageMeta(c.url, deps, 1);
      const item = finalizeItem(mergeMeta(c, meta, src), cls, src, now);
      console.log('[ia]', item.kind, '·', src.id, '·', item.title.slice(0, 90));
      return item;
    }
    if (src.id === 'openai' && OPENAI_SKIP_URL_RE.test(c.url)) return null;
    const meta = await fetchPageMeta(c.url, deps, c.title ? 1 : 2);
    const merged = mergeMeta(c, meta, src);
    if (merged.date != null && now - merged.date > MAX_PAGE_AGE_MS) {
      console.log('[ia] ancien article ignoré ·', src.id, '·', merged.title.slice(0, 90));
      return null;
    }
    const cls = classifyForSource(merged, src);
    if (!cls) {
      const tries = (c.tries || 0) + 1;
      if (!meta && tries < RETRY_MAX_TRIES) return { retry: { ...c, tries } };
      console.log('[ia] ignoré ·', src.id, '·', merged.title.slice(0, 90));
      return null;
    }
    const item = finalizeItem(merged, cls, src, now);
    console.log('[ia]', item.kind, '·', src.id, '·', item.title.slice(0, 90));
    return item;
  }));
  const items = [];
  const retry = [];
  for (const r of results) {
    if (!r) continue;
    if (r.retry) retry.push(r.retry);
    else items.push(r);
  }
  return { items, retry };
}

// — OpenRouter : catalogue des modèles de l'API —
const OR_PROVIDERS = Object.freeze({
  openai: 'openai',
  anthropic: 'anthropic',
  google: 'google',
  'meta-llama': 'meta',
  meta: 'meta',
  mistralai: 'mistral',
  'x-ai': 'xai',
  deepseek: 'deepseek',
  qwen: 'alibaba',
  microsoft: 'microsoft',
  amazon: 'amazon',
  nvidia: 'nvidia',
  moonshotai: 'moonshot',
  'z-ai': 'zhipu',
  minimax: 'minimax',
});

function modelDisplayName(m) {
  const name = collapseSpace(m && m.name);
  return name.replace(/^[^:]{1,40}:\s+/, '') || String((m && m.id) || '').split('/').pop();
}

function parseOpenRouter(body) {
  let json;
  try {
    json = typeof body === 'string' ? JSON.parse(body) : body;
  } catch {
    throw new Error('JSON OpenRouter illisible');
  }
  const list = json && Array.isArray(json.data) ? json.data : null;
  if (!list || list.length < 20) throw new Error('catalogue OpenRouter vide ou tronqué');
  const models = new Map();
  for (const m of list) {
    const id = String((m && m.id) || '');
    if (!id || id.includes(':') || id.startsWith('~')) continue;
    const lab = OR_PROVIDERS[id.split('/')[0]];
    if (!lab) continue;
    const arch = (m && m.architecture) || {};
    const pricing = (m && m.pricing) || {};
    models.set(id, {
      id,
      lab,
      name: modelDisplayName(m),
      created: Number.isFinite(Number(m.created)) ? Number(m.created) : null,
      exp: m.expiration_date ? String(m.expiration_date) : null,
      desc: collapseSpace(m.description),
      context: Number(m.context_length) || null,
      maxOut: Number(m.top_provider && m.top_provider.max_completion_tokens) || null,
      input: Array.isArray(arch.input_modalities) ? arch.input_modalities.map(String) : [],
      output: Array.isArray(arch.output_modalities) ? arch.output_modalities.map(String) : [],
      promptPrice: pricing.prompt != null ? String(pricing.prompt) : null,
      completionPrice: pricing.completion != null ? String(pricing.completion) : null,
      openWeight: m.is_open_weight === true,
      hf: m.hugging_face_id ? String(m.hugging_face_id) : null,
    });
  }
  return { total: list.length, models };
}

function emptyOpenRouterState() {
  return { seeded: false, total: 0, models: {}, missing: {} };
}

/**
 * Compare le catalogue au précédent : nouveaux modèles (récents) des grands
 * labos, date de retrait qui apparaît, modèle disparu (confirmé sur
 * OR_REMOVAL_CONFIRM lectures, jamais si le catalogue a fondu).
 */
function diffOpenRouter(prev, parsed, now = Date.now()) {
  const before = prev && prev.seeded ? prev : null;
  const snapshot = {};
  for (const m of parsed.models.values()) snapshot[m.id] = { c: m.created, e: m.exp, n: m.name, l: m.lab };
  if (!before) {
    return { next: { seeded: true, total: parsed.total, models: snapshot, missing: {} }, added: [], deprecated: [], removed: [], seeded: true };
  }
  const known = before.models || {};
  const added = [];
  const deprecated = [];
  for (const m of parsed.models.values()) {
    const old = known[m.id];
    if (!old) {
      if (m.created == null || now - m.created * 1000 <= OR_RECENT_MS) added.push(m);
      continue;
    }
    if (m.exp && m.exp !== old.e) deprecated.push(m);
  }
  const missing = {};
  const removed = [];
  const sane = parsed.total >= Math.floor((before.total || 0) * 0.8);
  for (const [id, old] of Object.entries(known)) {
    if (parsed.models.has(id)) continue;
    if (!sane) { snapshot[id] = old; continue; }
    const count = ((before.missing || {})[id] || 0) + 1;
    if (count >= OR_REMOVAL_CONFIRM) {
      removed.push({ id, name: old.n || id.split('/').pop(), lab: old.l || OR_PROVIDERS[id.split('/')[0]] || 'other', exp: old.e || null });
    } else {
      missing[id] = count;
      snapshot[id] = old;
    }
  }
  const next = { seeded: true, total: parsed.total, models: snapshot, missing };
  if (added.length > OR_FLOOD_LIMIT || removed.length > OR_FLOOD_LIMIT) {
    console.warn('[ia] OpenRouter : changement massif (' + added.length + ' ajouts, ' + removed.length + ' retraits) — re-seed sans envoi');
    return { next: { seeded: true, total: parsed.total, models: Object.fromEntries(Object.entries(snapshot).filter(([id]) => parsed.models.has(id))), missing: {} }, added: [], deprecated: [], removed: [], flood: true };
  }
  return { next, added, deprecated, removed };
}

function groupByLab(list) {
  const map = new Map();
  for (const m of list) {
    if (!map.has(m.lab)) map.set(m.lab, []);
    map.get(m.lab).push(m);
  }
  return map;
}

/** Événements OpenRouter → cartes en file (une par labo et par type). */
function openRouterItems(diff, now = Date.now()) {
  const src = sourceOf('openrouter');
  const items = [];
  const push = (kind, lab, models) => {
    const ids = models.map((m) => m.id).sort();
    const single = models.length === 1 ? models[0] : null;
    let title;
    if (kind === 'model') {
      title = single ? single.name : models.length + ' nouveaux modèles ' + labOf(lab).name + ' sur l’API';
    } else if (kind === 'deprecation') {
      title = single
        ? single.name + ' sera retiré de l’API'
        : models.length + ' modèles ' + labOf(lab).name + ' bientôt retirés de l’API';
    } else {
      title = single
        ? single.name + ' n’est plus disponible sur l’API'
        : models.length + ' modèles ' + labOf(lab).name + ' retirés de l’API';
    }
    const created = models.map((m) => (m.created ? m.created * 1000 : null)).filter((x) => x != null);
    items.push({
      key: 'or:' + kind + ':' + sha(ids.join(',')),
      altKeys: [],
      source: 'openrouter',
      lab,
      labName: labOf(lab).name,
      kind,
      channel: 'api',
      title: clampText(title, MAX_TITLE),
      url: single ? 'https://openrouter.ai/' + single.id : 'https://openrouter.ai/models',
      desc: single && kind === 'model' ? single.desc : '',
      image: null,
      date: kind === 'model' && created.length ? Math.max(...created) : null,
      official: false,
      press: false,
      sourceLabel: src ? src.label : 'API OpenRouter',
      sourceHome: 'https://openrouter.ai/models',
      detectedAt: now,
      attempts: 0,
      models: models.slice(0, 10),
    });
  };
  for (const [lab, list] of groupByLab(diff.added || [])) push('model', lab, list);
  for (const [lab, list] of groupByLab(diff.deprecated || [])) push('deprecation', lab, list);
  for (const [lab, list] of groupByLab(diff.removed || [])) push('removal', lab, list);
  return items;
}

// — Doublons —
/** Clés d'URL d'un item (aucune pour une page partagée : changelog, page des retraits). */
function itemKeys(item) {
  return [item.key, ...(item.altKeys || []), item.sharedUrl ? '' : urlKey(item.url)].filter(Boolean);
}

/** Clés « même modèle, même type d'annonce » : anthropic/claude-sonnet-5.5 = Claude Sonnet 5.5. */
function modelKeys(item) {
  const kind = item.kind === 'removal' || item.kind === 'deprecation' ? item.kind : item.kind === 'model' ? 'model' : null;
  if (!kind) return [];
  return [...new Set((item.models || []).flatMap((m) => [modelSlug(m.id), modelSlug(m.name)]).filter(Boolean))]
    .map((slug) => 'mk:' + kind + ':' + slug);
}

function isApi(r) {
  return r.channel === 'api' || r.source === 'openrouter';
}

function sentRecord(item, now) {
  return {
    key: item.key,
    keys: itemKeys(item),
    mkeys: modelKeys(item),
    lab: item.lab,
    kind: item.kind,
    source: item.source,
    channel: item.channel || undefined,
    official: Boolean(item.official),
    at: now,
    title: item.title,
    words: [...new Set(words(item.title + ' ' + (item.desc || '')))].slice(0, 80),
  };
}

/** Renvoie l'envoi récent dont `item` est un doublon, sinon null. */
function findDuplicate(item, sent, now = Date.now()) {
  const keys = new Set(itemKeys(item));
  const titleWords = significant(words(item.title));
  // Même modèle déjà signalé (changelog, OpenRouter…) : doublon si TOUS ses
  // modèles l'ont été pour le même type d'annonce.
  const mkeys = modelKeys(item);
  if (mkeys.length) {
    const sentM = new Map();
    for (const r of sent || []) {
      if (!r || now - r.at > SENT_MEMORY_MS) continue;
      for (const k of r.mkeys || []) if (!sentM.has(k)) sentM.set(k, r);
    }
    const slugsByModel = (item.models || []).map((m) => [modelSlug(m.id), modelSlug(m.name)].filter(Boolean));
    const prefix = mkeys[0].split(':').slice(0, 2).join(':') + ':';
    const hits = slugsByModel.map((slugs) => slugs.map((sl) => sentM.get(prefix + sl)).find(Boolean));
    if (hits.length && hits.every(Boolean)) return hits[0];
  }
  for (const r of sent || []) {
    if (!r || now - r.at > SENT_MEMORY_MS) continue;
    if ((r.keys || [r.key]).some((k) => keys.has(k))) return r;
    if (!isApi(item) && !isApi(r) && similarity(item.title, r.title) >= 0.6) return r;
    if (!item.lab || r.lab !== item.lab || isApi(r)) continue;
    const recentWords = new Set(r.words || []);
    // Presse : article sur une annonce officielle déjà envoyée — nouveau
    // modèle du même labo (sans nom de modèle différent dans le titre), ou
    // ≥ 2 mots significatifs communs couvrant au moins un tiers du titre.
    if (item.press && now - r.at <= PRESS_DUP_WINDOW_MS) {
      if (r.official && item.kind === 'model' && r.kind === 'model') {
        const named = significant(words((normText(item.title).match(MODEL_VERSION_RE) || [])[0]));
        if (named.every((w) => recentWords.has(w))) return r;
      }
      const common = titleWords.filter((w) => recentWords.has(w)).length;
      if (titleWords.length && common >= 2 && common / titleWords.length >= 0.34) return r;
    }
    // API (OpenRouter, changelog) : modèle déjà présenté par une annonce
    // officielle (tous les mots de son nom).
    if (isApi(item) && item.kind === 'model' && now - r.at <= OR_DUP_WINDOW_MS) {
      const models = item.models || [];
      if (models.length && models.every((m) => {
        const w = words(m.name);
        return w.length && w.every((x) => recentWords.has(x));
      })) return r;
    }
  }
  return null;
}

// — Mise en forme —
function fmtNumberFr(v) {
  const s = String(v);
  return s.replace('.', ',');
}

/** Prix OpenRouter (USD par token) → « 0,15 $ » par million de tokens. */
function perMillion(price) {
  if (price == null || price === '') return null;
  const n = Number(price);
  if (!Number.isFinite(n) || n < 0) return null;
  if (n === 0) return 'gratuit';
  const v = n * 1e6;
  let s = v >= 100 ? v.toFixed(0) : v >= 1 ? v.toFixed(2) : v.toFixed(3);
  if (s.includes('.')) s = s.replace(/0+$/, '').replace(/\.$/, '');
  return fmtNumberFr(s) + ' $';
}

function fmtTokens(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return null;
  if (v >= 1e6) return fmtNumberFr(String(Math.round(v / 1e5) / 10)) + ' M';
  if (v >= 1000) return Math.round(v / 1000) + ' k';
  return String(v);
}

const MODALITY_FR = Object.freeze({ text: 'texte', image: 'image', audio: 'audio', video: 'vidéo', file: 'fichier' });
function fmtModalities(list) {
  return [...new Set((list || []).map((m) => MODALITY_FR[m] || m))].join(', ');
}

function fmtDelay(ms) {
  const s = Math.max(1, Math.round(ms / 1000));
  if (s < 60) return s + ' s';
  const m = Math.round(s / 60);
  if (m < 60) return m + ' min';
  const h = Math.floor(m / 60);
  const r = m % 60;
  return h + ' h' + (r ? ' ' + String(r).padStart(2, '0') : '');
}

function ts(ms, style) {
  return '<t:' + Math.floor(ms / 1000) + ':' + style + '>';
}

/** Une date à minuit pile (UTC) n'a pas d'heure : pas de délai affiché. */
function hasClockTime(ms) {
  return ms % DAY !== 0;
}

function modelFacts(m) {
  const lines = ['**Identifiant** · `' + m.id + '`'];
  const ctx = fmtTokens(m.context);
  const out = fmtTokens(m.maxOut);
  if (ctx || out) {
    lines.push([ctx && '**Contexte** · ' + ctx + ' tokens', out && '**Sortie max** · ' + out + ' tokens'].filter(Boolean).join(' · '));
  }
  const inp = fmtModalities(m.input);
  const outp = fmtModalities(m.output);
  if (inp || outp) lines.push([inp && '**Entrées** · ' + inp, outp && '**Sorties** · ' + outp].filter(Boolean).join(' · '));
  const pIn = perMillion(m.promptPrice);
  const pOut = perMillion(m.completionPrice);
  if (pIn || pOut) {
    lines.push('**Prix** · ' + [pIn && pIn + ' en entrée', pOut && pOut + ' en sortie'].filter(Boolean).join(' · ') + ' (par million de tokens)');
  }
  if (m.openWeight) lines.push('**Poids ouverts** · oui');
  return lines;
}

function expiryText(exp) {
  const t = typeof exp === 'number' ? exp : parseDate(exp);
  return t != null ? ts(t, 'D') + ' (' + ts(t, 'R') + ')' : escapeMd(String(exp));
}

function itemFacts(item) {
  const lines = [];
  const models = item.models || [];
  if (item.source !== 'openrouter' && models.length) {
    // Changelog officiel : identifiants exacts à utiliser dans l'API.
    const ids = models.slice(0, 6).map((m) => '`' + String(m.id).replace(/`/g, '') + '`');
    lines.push('**' + (models.length > 1 ? 'Identifiants' : 'Identifiant') + '** · ' + ids.join(' · '));
    if (item.kind === 'deprecation' && item.exp != null) lines.push('**Retrait prévu** · ' + expiryText(item.exp));
  } else if (item.source === 'openrouter' && models.length === 1) {
    const m = models[0];
    lines.push(...modelFacts(m));
    if (item.kind === 'deprecation' && m.exp) lines.push('**Retrait prévu** · ' + expiryText(m.exp));
  } else if (item.source === 'openrouter' && models.length > 1) {
    for (const m of models.slice(0, 8)) {
      const bits = ['**' + escapeMd(m.name) + '** · `' + m.id + '`'];
      if (item.kind === 'model') {
        const ctx = fmtTokens(m.context);
        const pIn = perMillion(m.promptPrice);
        const pOut = perMillion(m.completionPrice);
        if (ctx) bits.push(ctx + ' tokens');
        if (pIn && pOut) bits.push(pIn + ' / ' + pOut + ' par M tokens');
      } else if (item.kind === 'deprecation' && m.exp) {
        bits.push('retrait ' + expiryText(m.exp));
      }
      lines.push('- ' + bits.join(' · '));
    }
    if (models.length > 8) lines.push('-# et ' + (models.length - 8) + ' autre(s)');
  }
  lines.push('**Source** · ' + escapeMd(item.sourceLabel || item.source) + (item.press ? ' (presse, non officiel)' : ''));
  if (item.date != null) {
    const label = item.source === 'openrouter' ? 'Ajouté à l’API' : 'Publié';
    // Changelogs datés au jour : pas d'heure inventée.
    lines.push('**' + label + '** · ' + (hasClockTime(item.date) ? ts(item.date, 'f') + ' · ' + ts(item.date, 'R') : ts(item.date, 'D')));
  }
  if (item.lang === 'en') lines.push('**Langue** · anglais');
  return lines;
}

function footerText(item) {
  const detected = item.detectedAt || Date.now();
  let s = '-# Veille IA · détecté ' + ts(detected, 'T');
  if (item.date != null && hasClockTime(item.date)) {
    const delay = detected - item.date;
    if (delay >= 0 && delay <= 3 * HOUR) s += ' · ' + fmtDelay(delay) + ' après publication';
  }
  return s;
}

function secondaryLabel(item, lab) {
  if (item.source === 'openrouter') return 'Tous les modèles';
  const src = sourceOf(item.source);
  if (src && src.type === 'changelog') return 'Toutes les notes de version';
  return 'Toutes les annonces ' + (item.labName || lab.name);
}

function primaryLabel(item) {
  const src = sourceOf(item.source);
  if (src && src.type === 'changelog') return item.sharedUrl ? 'Voir les notes de version' : 'Voir la documentation';
  if (item.source === 'openrouter') return 'Voir sur OpenRouter';
  return item.press ? 'Lire l’article' : 'Lire l’annonce';
}

/**
 * Carte Components V2. Paliers de repli (comme les actus) : full → no-image
 * → minimal (sans résumé ni bouton secondaire) → text-only (sans boutons).
 */
function buildCard(item, options = {}) {
  const stage = ['no-image', 'minimal', 'text-only'].includes(options.stage) ? options.stage : 'full';
  const it = item && typeof item === 'object' ? item : {};
  const lab = labOf(it.lab);
  const kind = KINDS[it.kind] || KINDS.announce;
  const url = safeArticleUrl(it.url);
  const title = clampText(collapseSpace(it.title) || 'Annonce IA', MAX_TITLE);
  const eyebrow = [String(it.labName || lab.name).toUpperCase(), kind.eyebrow];
  if (it.channel === 'api') eyebrow.push('API');
  if (it.official) eyebrow.push('OFFICIEL');
  else if (it.press) eyebrow.push('PRESSE');

  const inner = [];
  inner.push(textDisplay(
    '-# ' + eyebrow.map((s) => escapeMd(s)).join(' · ') + '\n' +
    (url ? '## [' + escapeMd(title) + '](' + url + ')' : '## ' + escapeMd(title)),
  ));
  if (stage === 'full' && it.image) {
    const gallery = mediaGalleryFromUrls([it.image]);
    if (gallery) inner.push(gallery);
  }
  const summary = stage === 'minimal' || stage === 'text-only' ? '' : summarize(it.desc, MAX_SUMMARY);
  if (summary && summary.toLowerCase() !== title.toLowerCase()) inner.push(textDisplay(quoteBlock(escapeMd(summary))));
  inner.push(separator(true, 1));
  inner.push(textDisplay(itemFacts(it).join('\n')));
  inner.push(textDisplay(footerText(it)));

  const color = it.kind === 'removal' || it.kind === 'deprecation' ? REMOVAL_COLOR : lab.color;
  const cards = [container(inner, color)];
  if (stage !== 'text-only' && url && url.length <= MAX_BUTTON_URL) {
    const row = [linkButton(primaryLabel(it), url)];
    if (stage !== 'minimal') {
      const tr = it.lang === 'en' && it.source !== 'openrouter' ? translateUrl(url) : null;
      if (tr) row.push(linkButton('Lire en français', tr));
      const models = it.models || [];
      const hf = models.length === 1 && models[0].hf ? 'https://huggingface.co/' + models[0].hf : null;
      const second = hf
        ? ['Hugging Face', hf]
        : it.sourceHome && canonicalUrl(it.sourceHome) !== canonicalUrl(url)
          ? [secondaryLabel(it, lab), it.sourceHome]
          : null;
      const safe = second && safeArticleUrl(second[1]);
      if (safe && safe.length <= MAX_BUTTON_URL) row.push(linkButton(second[0], safe));
    }
    cards.push({ type: 1, components: row });
  }
  return cards;
}

function pingRoleFor(item) {
  const role = String(process.env.AI_NEWS_PING_ROLE_ID || '').trim();
  if (!/^\d{5,25}$/.test(role)) return null;
  const kinds = String(process.env.AI_NEWS_PING_KINDS || 'model').split(/[\s,]+/).filter(Boolean);
  return kinds.includes(item.kind) ? role : null;
}

function makeSender(item) {
  const url = webhookUrl();
  return (components) => {
    const role = pingRoleFor(item);
    const body = role
      ? { flags: IS_COMPONENTS_V2_FLAG, components: [textDisplay(mentionText([role])), ...components], allowed_mentions: allowedMentions([role]) }
      : { flags: IS_COMPONENTS_V2_FLAG, components };
    return sendWebhook(withComponentsUrl(url), body, {
      identity: 'ai',
      label: 'ia ' + item.source,
      timeoutMs: 15000,
      minGapMs: 100,
    });
  };
}

/** Envoie la carte avec repli progressif. → { ok, status, permanent } */
async function postItem(item, send) {
  const sendFn = typeof send === 'function' ? (components, stage) => send(components, stage, item) : makeSender(item);
  const stages = ['full'];
  if (item && item.image) stages.push('no-image');
  stages.push('minimal', 'text-only');
  let last = null;
  for (const stage of stages) {
    try {
      last = await sendFn(buildCard(item, { stage }), stage);
    } catch (e) {
      console.warn('[ia] webhook exception (' + stage + '):', String((e && e.message) || e).slice(0, 120));
      return { ok: false, status: 0, permanent: false };
    }
    if (last && last.ok) {
      if (stage !== 'full') console.warn('[ia] envoyé en repli (' + stage + ')');
      return { ok: true, status: last.status };
    }
    if (!last || last.status !== 400) break;
    console.warn('[ia] webhook 400 (' + stage + ') — repli suivant');
  }
  const status = last ? last.status : 0;
  // 400 sur tous les paliers, 401/403/404 (webhook supprimé) : inutile de
  // réessayer la même carte.
  return { ok: false, status, permanent: status === 400 || status === 404 };
}

// — État —
function emptyState() {
  return { version: STATE_VERSION, sources: {}, seen: {}, queue: [], retry: [], sent: [], openrouter: emptyOpenRouterState() };
}

function normalizeState(raw) {
  const s = raw && typeof raw === 'object' ? raw : {};
  const out = emptyState();
  if (s.sources && typeof s.sources === 'object') {
    for (const [id, meta] of Object.entries(s.sources)) {
      if (!meta || typeof meta !== 'object') continue;
      out.sources[id] = {
        seeded: meta.seeded === true,
        etag: typeof meta.etag === 'string' ? meta.etag : null,
        lastModified: typeof meta.lastModified === 'string' ? meta.lastModified : null,
        hash: typeof meta.hash === 'string' ? meta.hash : null,
        at: Number(meta.at) || 0,
        fails: Number(meta.fails) || 0,
        retryAt: Number(meta.retryAt) || 0,
      };
    }
  }
  if (s.seen && typeof s.seen === 'object') {
    for (const [id, list] of Object.entries(s.seen)) {
      if (Array.isArray(list)) out.seen[id] = list.filter((k) => typeof k === 'string').slice(-MAX_SEEN_PER_SOURCE);
    }
  }
  if (Array.isArray(s.queue)) out.queue = s.queue.filter((x) => x && typeof x === 'object' && x.key && x.source);
  if (Array.isArray(s.retry)) out.retry = s.retry.filter((x) => x && typeof x === 'object' && x.key && x.source);
  if (Array.isArray(s.sent)) out.sent = s.sent.filter((x) => x && typeof x === 'object' && x.key && Number(x.at)).slice(-MAX_SENT);
  if (s.openrouter && typeof s.openrouter === 'object') {
    out.openrouter = {
      seeded: s.openrouter.seeded === true,
      total: Number(s.openrouter.total) || 0,
      models: s.openrouter.models && typeof s.openrouter.models === 'object' ? s.openrouter.models : {},
      missing: s.openrouter.missing && typeof s.openrouter.missing === 'object' ? s.openrouter.missing : {},
    };
  }
  return out;
}

async function loadState(file = STATE_FILE) {
  try {
    if (await fs.pathExists(file)) return normalizeState(await fs.readJson(file));
  } catch (e) {
    console.warn('[ia] état illisible:', String((e && e.message) || e).slice(0, 120));
  }
  return emptyState();
}

async function saveState(state, file = STATE_FILE) {
  const s = normalizeState(state);
  const now = Date.now();
  s.sent = s.sent.filter((r) => now - r.at <= SENT_MEMORY_MS).slice(-MAX_SENT);
  await fs.ensureDir(path.dirname(file));
  await writeJsonAtomic(file, s);
}

function markSeen(state, id, keys) {
  const list = state.seen[id] || [];
  const set = new Set(list);
  for (const k of keys) {
    if (set.has(k)) continue;
    set.add(k);
    list.push(k);
  }
  state.seen[id] = list.length > MAX_SEEN_PER_SOURCE ? list.slice(-MAX_SEEN_PER_SOURCE) : list;
}

// — Boucle —
function isDue(state, src, now) {
  const meta = state.sources[src.id];
  if (!meta) return true;
  if (meta.retryAt && now < meta.retryAt) return false;
  return now - (meta.at || 0) >= src.everyMs - 1000;
}

async function pollSource(src, state, deps, now) {
  const meta = state.sources[src.id] || (state.sources[src.id] = { seeded: false, etag: null, lastModified: null, hash: null, at: 0, fails: 0, retryAt: 0 });
  let res;
  try {
    res = await fetchConditional(src, meta, deps);
  } catch (e) {
    meta.fails = (meta.fails || 0) + 1;
    meta.retryAt = now + Math.min(5 * MINUTE, 15 * SECOND * 2 ** Math.min(meta.fails - 1, 5));
    console.warn('[ia]', src.id, 'indisponible:', String((e && e.message) || e).slice(0, 140));
    return { src, error: e };
  }
  meta.at = now;
  meta.fails = 0;
  meta.retryAt = 0;
  if (res.notModified) return { src, notModified: true };
  const hash = sha(res.body);
  if (hash === meta.hash && meta.seeded) {
    meta.etag = res.etag || meta.etag;
    meta.lastModified = res.lastModified || meta.lastModified;
    return { src, notModified: true };
  }
  try {
    const parsed = src.type === 'openrouter' ? parseOpenRouter(res.body) : parseSource(src, res.body, now);
    meta.etag = res.etag || null;
    meta.lastModified = res.lastModified || null;
    meta.hash = hash;
    return { src, parsed, body: res.body };
  } catch (e) {
    console.warn('[ia]', src.id, 'réponse invalide:', String((e && e.message) || e).slice(0, 140));
    return { src, error: e };
  }
}

/** Candidats d'une source → nouveautés (seed silencieux, anti-déluge). */
function takeFresh(state, src, candidates) {
  const meta = state.sources[src.id];
  const seen = new Set(state.seen[src.id] || []);
  if (!meta.seeded) {
    markSeen(state, src.id, candidates.map((c) => c.key));
    meta.seeded = true;
    console.log('[ia]', src.id, ': seed de', candidates.length, 'articles — aucun envoi');
    return [];
  }
  const fresh = candidates.filter((c) => !seen.has(c.key));
  markSeen(state, src.id, candidates.map((c) => c.key));
  if (fresh.length > FLOOD_LIMIT) {
    console.warn('[ia]', src.id, ':', fresh.length, 'nouveautés d’un coup — re-seed sans envoi (URL changées ?)');
    return [];
  }
  return fresh;
}

async function commitState(deps = {}) {
  if (typeof deps.commit === 'function') return deps.commit();
  if (process.env.AI_NEWS_COMMIT !== '1') return null;
  return new Promise((resolve) => {
    let done = false;
    const finish = (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(code);
    };
    const child = spawn('bash', ['scripts/commit-state.sh', 'ai-news: état', path.relative(ROOT, STATE_FILE)], {
      cwd: ROOT,
      env: process.env,
      stdio: 'inherit',
    });
    const timer = setTimeout(() => {
      console.warn('[ia] commit-state trop long — on continue (le dernier step le refera)');
      try { child.kill('SIGTERM'); } catch {}
      finish(124);
    }, 90 * SECOND);
    child.on('exit', (code) => finish(code));
    child.on('error', () => finish(-1));
  });
}

function sortQueue(queue) {
  // Annonce officielle (la plus riche) d'abord, puis l'API, puis la presse :
  // dans un même tick, les suivants sont reconnus comme doublons.
  const rank = (it) => (it.official && !isApi(it) ? 0 : isApi(it) ? 1 : 2);
  return queue.sort((a, b) => rank(a) - rank(b) || (a.detectedAt || 0) - (b.detectedAt || 0) || (a.date || 0) - (b.date || 0));
}

async function flushQueue(state, deps = {}, now = Date.now()) {
  let sent = 0;
  let failed = 0;
  const keep = [];
  const queue = sortQueue(state.queue.slice());
  let stop = false;
  for (const item of queue) {
    if (stop || sent >= MAX_SEND_PER_TICK) { keep.push(item); continue; }
    if (now - (item.detectedAt || now) > QUEUE_MAX_AGE_MS) {
      console.warn('[ia] trop ancien dans la file, abandonné ·', item.title);
      continue;
    }
    const dup = findDuplicate(item, state.sent, now);
    if (dup) {
      console.log('[ia] doublon ignoré ·', item.source, '·', String(item.title).slice(0, 80), '≈', String(dup.title).slice(0, 60));
      continue;
    }
    const r = await postItem(item, deps.send);
    if (r.ok) {
      sent++;
      state.sent.push(sentRecord(item, now));
      console.log('[ia] envoyé ·', item.kind, '·', item.source, '·', String(item.title).slice(0, 90));
      continue;
    }
    failed++;
    item.attempts = (item.attempts || 0) + 1;
    if (r.permanent || item.attempts >= QUEUE_MAX_ATTEMPTS) {
      console.warn('NOTIFY_FAIL ia', item.source, r.status, String(item.title).slice(0, 80));
      continue;
    }
    keep.push(item);
    // Discord indisponible : inutile d'enchaîner, on retente au tick suivant.
    stop = true;
  }
  state.queue = keep;
  state.sent = state.sent.slice(-MAX_SENT);
  return { sent, failed, pending: keep.length };
}

/** Un tick : sonde les sources dues, met les nouveautés en file, envoie. */
async function runOnce(state, deps = {}) {
  const now = typeof deps.now === 'function' ? deps.now() : Date.now();
  const sources = deps.sources || SOURCES;
  const due = sources.filter((s) => isDue(state, s, now));
  const polled = await Promise.all(due.map((s) => pollSource(s, state, deps, now)));
  const fresh = [];
  const orQueued = [];
  let errors = 0;
  for (const p of polled) {
    if (p.error) { errors++; continue; }
    if (p.notModified || !p.parsed) continue;
    if (p.src.type === 'openrouter') {
      const diff = diffOpenRouter(state.openrouter, p.parsed, now);
      state.openrouter = diff.next;
      state.sources[p.src.id].seeded = true;
      if (diff.seeded) console.log('[ia] openrouter : seed de', p.parsed.models.size, 'modèles — aucun envoi');
      orQueued.push(...openRouterItems(diff, now));
      continue;
    }
    for (const c of takeFresh(state, p.src, p.parsed)) fresh.push({ ...c, detectedAt: now });
  }
  const retry = state.retry || [];
  state.retry = [];
  const prepared = await prepareItems([...fresh, ...retry], deps, now);
  state.retry = prepared.retry;
  state.queue.push(...prepared.items, ...orQueued);
  const flush = state.queue.length ? await flushQueue(state, deps, now) : { sent: 0, failed: 0, pending: 0 };
  return {
    polled: due.length,
    errors,
    fresh: fresh.length,
    queued: prepared.items.length + orQueued.length,
    sent: flush.sent,
    failed: flush.failed,
    pending: flush.pending,
  };
}

/** Ligne d'état périodique : sources en panne, file d'attente. */
function heartbeatLine(state, sources = SOURCES) {
  const down = sources
    .filter((s) => ((state.sources[s.id] || {}).fails || 0) > 0)
    .map((s) => s.id + ' (' + state.sources[s.id].fails + ' échec' + (state.sources[s.id].fails > 1 ? 's' : '') + ')');
  return '[ia] état · sources ' + (sources.length - down.length) + '/' + sources.length + ' OK' +
    (down.length ? ' · en panne : ' + down.join(', ') : '') +
    ' · en file ' + state.queue.length + ' · à relire ' + (state.retry || []).length;
}

function writeOutput(name, value) {
  const file = process.env.GITHUB_OUTPUT;
  if (!file) return;
  try {
    fs.appendFileSync(file, name + '=' + value + '\n');
  } catch {}
}

async function main(options = {}) {
  console.log('=== Veille IA — modèles, fonctionnalités, retraits ===');
  if (!webhookUrl() && !options.send) {
    console.log('::notice::AI_NEWS_WEBHOOK_URL absent — veille IA désactivée (ajoutez le secret pour l’activer)');
    return { ok: true, skipped: true, sent: 0 };
  }
  const watchMs = options.watchMs == null ? envNumber('AI_NEWS_WATCH_MS', 0, { min: 0 }) : options.watchMs;
  const tickMs = options.tickMs == null ? envNumber('AI_NEWS_TICK_MS', 10000, { min: 5000 }) : options.tickMs;
  const started = Date.now();
  const deadline = started + watchMs;
  const deps = { send: options.send, fetch: options.fetch, commit: options.commit };
  let state = await loadState();
  let totalSent = 0;
  let ticks = 0;
  let lastError = null;
  let lastBeat = started;

  for (;;) {
    const tickStart = Date.now();
    ticks++;
    let r = null;
    try {
      r = await runOnce(state, deps);
      totalSent += r.sent;
      lastError = null;
      if (r.fresh || r.sent || r.failed) {
        console.log('[ia] tick', ticks, '· sources', r.polled, '· nouveautés', r.fresh, '· envoyés', r.sent, '· en file', r.pending);
      }
    } catch (e) {
      lastError = e;
      console.warn('[ia] tick en échec:', String((e && e.message) || e).slice(0, 200));
    }
    await saveState(state);
    // Envoi fait : l'état part tout de suite sur GitHub (un run coupé ne
    // renverra pas la même actu au suivant).
    if (r && r.sent > 0) {
      const code = await commitState(deps);
      if (code != null && code !== 0) console.warn('[ia] commit-state code', code, '— nouvel essai en fin de run');
    }
    if (Date.now() - lastBeat >= HEARTBEAT_MS) {
      lastBeat = Date.now();
      console.log(heartbeatLine(state) + ' · envoyés depuis le début ' + totalSent);
    }
    if (Date.now() + tickMs > deadline) break;
    await sleep(Math.max(0, tickMs - (Date.now() - tickStart)));
  }

  console.log(heartbeatLine(state));
  for (const src of SOURCES) {
    const fails = (state.sources[src.id] || {}).fails || 0;
    if (fails >= 5) console.log('::warning::Veille IA : la source ' + src.id + ' (' + src.label + ') est en panne (' + fails + ' échecs de suite)');
  }

  const full = watchMs > 0 && Date.now() - started >= watchMs * 0.9;
  writeOutput('relay', full ? '1' : '0');
  console.log('Done. Ticks', ticks, '· envoyés', totalSent);
  return { ok: lastError == null, ticks, sent: totalSent };
}

/**
 * Aperçu sans état ni envoi : lit toutes les sources une fois et montre ce
 * qui serait posté pour les articles des `days` derniers jours.
 */
async function preview(options = {}) {
  const days = Number(options.days) || 7;
  const now = Date.now();
  const deps = { fetch: options.fetch };
  const state = emptyState();
  const items = [];
  const polled = await Promise.all(SOURCES.map((s) => pollSource(s, state, deps, now)));
  for (const p of polled) {
    if (!p.parsed) continue;
    if (p.src.type === 'openrouter') {
      const recent = [...p.parsed.models.values()].filter((m) => m.created && now - m.created * 1000 <= days * DAY);
      items.push(...openRouterItems({ added: recent.slice(0, 6), deprecated: [...p.parsed.models.values()].filter((m) => m.exp).slice(0, 3), removed: [] }, now));
      continue;
    }
    let parsed = p.parsed;
    if (p.src.type === 'rss' && p.body) parsed = parseSource(p.src, p.body, now, { maxAgeMs: days * DAY });
    else if (p.src.type !== 'rss') parsed = parsed.slice().sort((a, b) => (b.lastmod || 0) - (a.lastmod || 0));
    const list = parsed.slice(0, p.src.type === 'rss' ? 40 : 10).map((c) => ({ ...c, detectedAt: now }));
    const { items: prepared } = await prepareItems(list, deps, now);
    items.push(...prepared.filter((it) => it.date == null || now - it.date <= days * DAY));
  }
  const kept = [];
  const sent = [];
  for (const it of sortQueue(items)) {
    if (findDuplicate(it, sent, now)) continue;
    sent.push(sentRecord(it, now));
    kept.push(it);
  }
  return kept;
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args[0] === '--preview') {
    preview({ days: args[1] }).then((items) => {
      for (const it of items) console.log(JSON.stringify({ kind: it.kind, lab: it.lab, source: it.source, title: it.title, url: it.url }));
      if (process.env.AI_NEWS_PREVIEW_FILE) {
        fs.writeFileSync(
          process.env.AI_NEWS_PREVIEW_FILE,
          items.map((it) => JSON.stringify({
            url: 'preview',
            label: 'ia ' + it.source,
            body: { flags: IS_COMPONENTS_V2_FLAG, components: buildCard(it), ...webhookIdentity('ai') },
          })).join('\n') + '\n',
        );
      }
    }).catch((e) => {
      console.error('Aperçu IA error:', e.message || e);
      process.exit(1);
    });
  } else {
    main().catch((e) => {
      console.error('Veille IA error:', e.message || e);
      process.exit(1);
    });
  }
}

module.exports = {
  main,
  runOnce,
  preview,
  LABS,
  KINDS,
  SOURCES,
  STATE_FILE,
  classifyPress,
  classifyHf,
  classifyOfficial,
  classifyForSource,
  subjectLab,
  labIn,
  parseSource,
  parsePageMeta,
  mergeMeta,
  prepareItems,
  parseOpenRouter,
  diffOpenRouter,
  openRouterItems,
  findDuplicate,
  sentRecord,
  buildCard,
  postItem,
  flushQueue,
  takeFresh,
  emptyState,
  normalizeState,
  loadState,
  saveState,
  canonicalUrl,
  urlKey,
  parseOpenAiChangelog,
  heartbeatLine,
  parseClaudeNotes,
  modelSlug,
  modelKeys,
  looksEnglish,
  words,
  perMillion,
  fmtTokens,
  fmtDelay,
  webhookUrl,
};
