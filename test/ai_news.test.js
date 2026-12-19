'use strict';

/**
 * Veille IA (src/ai_news.js) : tri des annonces sur des titres réels, lecture
 * des sources, catalogue OpenRouter, doublons croisés, cartes Components V2,
 * boucle de veille (seed silencieux, file persistée, anti-déluge).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ai = require('../src/ai_news');

const NOW = Date.parse('2026-12-19T12:00:00Z');
const SRC = (id) => ai.SOURCES.find((s) => s.id === id);

function quiet(t) {
  for (const level of ['log', 'warn', 'error']) t.mock.method(console, level, () => {});
}

function flatText(components) {
  const out = [];
  const walk = (c) => {
    if (!c || typeof c !== 'object') return;
    if (typeof c.content === 'string') out.push(c.content);
    if (typeof c.label === 'string') out.push(c.label);
    for (const k of ['components', 'items']) if (Array.isArray(c[k])) c[k].forEach(walk);
    if (c.accessory) walk(c.accessory);
  };
  (components || []).forEach(walk);
  return out.join('\n');
}

// — Tri : presse —
test('presse : un géant en sujet + verbe de lancement → modèle ou fonctionnalité', () => {
  const cases = [
    ['OpenAI adds live video chat to ChatGPT', 'feature', 'openai'],
    ['ChatGPT’s Skydive voice control is now on Windows', 'feature', 'openai'],
    ['Claude will now let you trigger tasks and write emails by voice', 'feature', 'anthropic'],
    ['Mistral takes aim at China’s open AI dominance with 2 new models', 'model', 'mistral'],
    ['Google launches Gemini 4.5 Pro with a 2M token context window', 'model', 'google'],
    ['Elon Musk’s xAI releases Grok 5', 'model', 'xai'],
    ['OpenAI is retiring GPT-4o from ChatGPT next month', 'removal', 'openai'],
    ['Meta kills its standalone Meta AI app', 'removal', 'meta'],
  ];
  for (const [title, kind, lab] of cases) {
    assert.deepEqual(ai.classifyPress({ title }), { kind, lab }, title);
  }
});

test('presse : sujet hors géants, business, justice, opinion ou question → ignoré', () => {
  for (const title of [
    'EFF calls on Google to let everyone turn off AI in Search, launches an AI-removing extension',
    'Thinking Machines launches its real-time AI model in limited preview',
    'Anthropic wants to pace AI development. Wall Street is betting on acceleration.',
    'Grok offered suicide advice to a man who gambled away his savings, lawsuit says',
    'Lutnick stands by embattled Nvidia CEO Jensen Huang',
    'People are going viral turning GPT-6.3 Astra into a surveillance machine',
    'Meta’s massive AI data center is putting Congress’ new permitting law to the test',
    'OpenAI raises $40B at a $500B valuation',
    'Is Gemini 4 better than GPT-6?',
    'How ChatGPT became the default search engine for teens',
    '',
  ]) {
    assert.equal(ai.classifyPress({ title }), null, title);
  }
});

test('Hugging Face : seulement les sorties de modèles des grands labos', () => {
  assert.deepEqual(ai.classifyHf({ title: 'Welcome Gemma 4: Google’s new open model family' }), { kind: 'model', lab: 'google' });
  assert.deepEqual(ai.classifyHf({ title: 'Llama 5 is here' }), { kind: 'model', lab: 'meta' });
  assert.deepEqual(ai.classifyHf({ title: 'Introducing Qwen4-Omni' }), { kind: 'model', lab: 'alibaba' });
  assert.equal(ai.classifyHf({ title: 'The finest Qwen4 harness adapters: a single LoRA adapter' }), null);
  assert.equal(ai.classifyHf({ title: 'Introducing Diffusers.js: local image generation in your browser' }), null);
  assert.equal(ai.classifyHf({ title: 'Arabic ASR with NVIDIA Nemotron 3.5 Transcribe' }), null);
});

// — Tri : blogs officiels (titres réels de décembre 2026) —
test('blogs officiels : modèles, fonctionnalités et billets ignorés', () => {
  const cases = [
    ['deepmind', { title: 'Lyria 4: Evolving music generation into co-production' }, 'model'],
    ['deepmind', { title: 'Gemini Decision 2: A frontier decision model' }, 'model'],
    ['deepmind', {
      title: 'Pushing the frontier of natural conversations with Gemini Live 1 and Gemini Live Duplex 1',
      url: 'https://deepmind.google/blog/introducing-gemini-live-duplex-1-and-gemini-live-1/',
    }, 'model'],
    ['deepmind', {
      title: 'Advancing frontier cyber defense with Gemini Titanium',
      desc: 'Gemini Titanium is our frontier cybersecurity model with state-of-the-art performance for cyber defense.',
    }, 'model'],
    ['google-ai', { title: 'Introducing EmbeddingGemma for Biomedicine', desc: 'Build private, multimodal search.' }, 'model'],
    ['google-ai', { title: 'A more helpful creative agent in Google Flow', desc: 'Google Flow agent enters experimental preview for AI Ultra.' }, 'feature'],
    ['google-ai', {
      title: 'A more helpful creative agent in Google Flow',
      url: 'https://blog.google/innovation-and-ai/models-and-research/google-labs/google-flow-agent-preview/',
    }, 'feature'],
    ['mistral', { title: 'Mistral 5. Nano and Flash' }, 'model'],
    ['mistral', { title: 'Mistral Crash Dynamics (Crashtral): physics foundation model' }, 'model'],
    ['meta', {
      title: 'Tell Your Story With New Muse Image and Video Features',
      url: 'https://about.fb.com/news/2026/12/introducing-muse-image-2-muse-video-2-new-ai-features/',
    }, 'model'],
    ['anthropic', { title: 'Introducing Claude Opus 5', desc: 'Our most intelligent model yet.' }, 'model'],
    ['anthropic', { title: 'Retiring Claude 3 Opus' }, 'removal'],
    ['claude-changelog', {
      title: 'Add connectors from your terminal',
      desc: 'On paid plans, you can now add a remote MCP server to your claude.ai account as a connector.',
    }, 'feature'],
    ['claude-changelog', {
      title: 'Approve 1Password sign-ins for Claude’s browser tasks',
      desc: 'In beta on Mac, Claude can now use logins stored in 1Password to finish browser tasks.',
    }, 'feature'],
  ];
  for (const [id, item, kind] of cases) {
    const r = ai.classifyOfficial({ url: 'https://example.com/x', ...item }, SRC(id));
    assert.equal(r && r.kind, kind, id + ' · ' + item.title);
  }
});

test('blogs officiels : bilans, coulisses, sécurité, déploiements régionaux et admin → ignorés', () => {
  const cases = [
    ['deepmind', { title: 'How Gemini 4 is helping scientists accelerate their research' }],
    ['google-ai', { title: 'Google’s 2026 year in review: Research breakthroughs for the agentic era' }],
    ['google-ai', { title: 'What artists taught us about creative tools in 2026' }],
    ['google-ai', { title: '3 things we learned from 60 million AI interactions' }],
    ['anthropic', {
      title: 'Expanding our safeguards on AI research',
      desc: 'Our Responsible Scaling Officer explains why Anthropic will block pretraining research on our next Opus model.',
    }],
    ['anthropic', { title: 'Disrupting a deceptive recruitment operation' }],
    ['meta', { title: 'Muse Is Now Available in India: The World’s First Personal AI Agent Built for Everyone' }],
    ['meta', { title: 'Meta’s 2026 Highlights: Muse, AI Glasses, and Building a Positive AI Future' }],
    ['meta', { title: 'Introducing the Strongest Standard for Teens on Instagram and Facebook' }],
    ['claude-changelog', { title: 'Claude Enterprise user management API' }],
    ['claude-changelog', { title: 'Also shipped this week: December 7–11' }],
    ['claude-changelog', {
      title: 'Manage connector requests through the APIs',
      url: 'https://claude.com/changelog/admins-can-now-audit-connectors',
    }],
  ];
  for (const [id, item] of cases) {
    assert.equal(ai.classifyOfficial({ url: 'https://example.com/x', ...item }, SRC(id)), null, id + ' · ' + item.title);
  }
});

test('OpenAI : catégories Release / Product envoyées, recherche et témoignages clients ignorés', () => {
  const openai = SRC('openai');
  const cls = (title, categories, url = 'https://openai.com/index/x', desc = '') => {
    const r = ai.classifyOfficial({ title, categories, url, desc }, openai);
    return r && r.kind;
  };
  assert.equal(cls('Introducing GPT-Live-1.2 with full-duplex video', ['Release']), 'model');
  assert.equal(cls('Introducing GPT‑6.3 Astra', ['Product']), 'model');
  assert.equal(cls('Meet Skydive', ['Product'], 'https://openai.com/index/meet-skydive', 'Control your computer with your voice in ChatGPT.'), 'feature');
  assert.equal(cls('Meet Skydive', ['Product']), 'announce', 'sans résumé : annonce produit');
  assert.equal(cls('Market beyond your means', ['Product']), 'announce');
  assert.equal(cls('Staying in the loop: Measuring human oversight of agent-mediated AI research', ['Research']), null);
  assert.equal(cls('How we built Intelligent UI in ChatGPT', ['Engineering']), null);
  assert.equal(cls('From better models to faster inference with Etched', []), null);
  assert.equal(cls('Global post-election report', ['Global Affairs']), null);
  assert.equal(cls('Qodo reviews code 1.5x as fast', ['Startup'], 'https://openai.com/business/customer-stories/qodo'), null);
  assert.equal(cls('Sunsetting GPT-4.5 in the API', ['Company']), 'removal');
  assert.equal(cls('Introducing o5-mini', ['Research']), 'model');
});

test('sujet du titre : géant reconnu dans les trois premiers mots seulement', () => {
  assert.equal(ai.subjectLab('Google’s Gemini app now edits videos'), 'google');
  assert.equal(ai.subjectLab('Elon Musk’s xAI releases Grok 5'), 'xai');
  assert.equal(ai.subjectLab('EFF calls on Google to let everyone turn off AI'), null);
  assert.equal(ai.labIn('Introducing EmbeddingGemma'), 'google');
  assert.equal(ai.labIn('Welcome Llama 5'), 'meta');
});

// — Lecture des sources —
const RSS = `<?xml version="1.0"?><rss><channel>
<item><title><![CDATA[Introducing GPT-Live-1.2 with full-duplex video]]></title>
<description><![CDATA[<p>GPT-Live-1.2 brings full-duplex video to ChatGPT.</p>]]></description>
<link>https://openai.com/index/introducing-gpt-live-1-2</link><category><![CDATA[Release]]></category>
<pubDate>Fri, 18 Dec 2026 08:00:00 GMT</pubDate></item>
<item><title>Old post</title><link>https://openai.com/index/old</link><pubDate>Fri, 04 Dec 2026 08:00:00 GMT</pubDate></item>
<item><title>No date &amp; co</title><link>https://openai.com/index/no-date?utm_source=rss</link></item>
</channel></rss>`;

test('RSS : catégories, filtre d’âge, clé stable sans utm', () => {
  const items = ai.parseSource(SRC('openai'), RSS, NOW);
  assert.deepEqual(items.map((i) => i.title), ['Introducing GPT-Live-1.2 with full-duplex video', 'No date & co']);
  assert.deepEqual(items[0].categories, ['Release']);
  assert.equal(items[0].date, Date.parse('2026-12-18T08:00:00Z'));
  assert.equal(items[1].key, ai.urlKey('https://www.openai.com/index/no-date/'));
  assert.throws(() => ai.parseSource(SRC('openai'), '<html>Cloudflare</html>', NOW), /flux vide/);
  // Aperçu : fenêtre élargie.
  assert.equal(ai.parseSource(SRC('openai'), RSS, NOW, { maxAgeMs: 30 * 86400000 }).length, 3);
});

function sitemap(urls) {
  return '<?xml version="1.0"?><urlset>' +
    urls.map(([u, d]) => `<url><loc>${u}</loc><lastmod>${d || '2026-12-01'}</lastmod></url>`).join('') +
    '</urlset>';
}

test('sitemap : seules les URL d’articles du motif, sans doublon, avec lastmod', () => {
  const xml = sitemap([
    ['https://www.anthropic.com/news'],
    ['https://www.anthropic.com/news/claude-opus-5', '2026-12-18T10:00:00Z'],
    ['https://www.anthropic.com/news/claude-opus-5'],
    ['https://www.anthropic.com/research/interp'],
    ['https://www.anthropic.com/news/retiring-claude-3'],
    ['https://www.anthropic.com/careers'],
    ['https://www.anthropic.com/news/a/b'],
  ]);
  const items = ai.parseSource(SRC('anthropic'), xml, NOW);
  assert.deepEqual(items.map((i) => i.url), [
    'https://www.anthropic.com/news/claude-opus-5',
    'https://www.anthropic.com/news/retiring-claude-3',
  ]);
  assert.equal(items[0].lastmod, Date.parse('2026-12-18T10:00:00Z'));
  assert.throws(() => ai.parseSource(SRC('anthropic'), '<html></html>', NOW), /sitemap vide/);
  const mistral = ai.parseSource(SRC('mistral'), sitemap([
    ['https://mistral.ai/news/mistral-5/'], ['https://mistral.ai/fr/news/mistral-5/'], ['https://mistral.ai/news/'],
    ['https://mistral.ai/it/news/mistral-5/'], ['https://mistral.ai/pricing'],
  ]), NOW);
  assert.deepEqual(mistral.map((i) => i.url), ['https://mistral.ai/news/mistral-5/']);
});

test('page : og:title / og:image / date, entités décodées, image relative et SVG', () => {
  const html = `<html><head><title>Fallback | OpenAI</title>
    <meta property="og:title" content="Introducing Claude Opus 5 \\ Anthropic"/>
    <meta name="og:description" content="Our most &amp;quot;capable&amp;quot; model &amp; more."/>
    <meta property="og:image" content="/img/opus.png?w=1200&amp;h=630"/>
    <meta property="article:published_time" content="2026-12-18T17:00:00.000Z"/></head></html>`;
  const meta = ai.parsePageMeta(html, 'https://www.anthropic.com/news/claude-opus-5');
  assert.equal(meta.title, 'Introducing Claude Opus 5');
  assert.equal(meta.desc, 'Our most "capable" model & more.');
  assert.equal(meta.image, 'https://www.anthropic.com/img/opus.png?w=1200&h=630');
  assert.equal(meta.date, Date.parse('2026-12-18T17:00:00Z'));
  const svg = ai.parsePageMeta('<meta property="og:image" content="https://x.com/logo.svg"><title>T | Mistral AI</title>' +
    '<script>{"datePublished":"2026-12-17T12:00:06.000Z"}</script>', 'https://mistral.ai/news/x/');
  assert.equal(svg.image, null);
  assert.equal(svg.title, 'T');
  assert.equal(svg.date, Date.parse('2026-12-17T12:00:06Z'));
  assert.equal(ai.parsePageMeta('<script>{"datePublished":"[launch date]"}</script>', 'https://x.com').date, null);
});

test('fusion page + flux : le flux prime, description générique écartée, titre de secours', () => {
  const mistral = SRC('mistral');
  const merged = ai.mergeMeta(
    { url: 'https://mistral.ai/news/mistral-5/', title: '', desc: '', image: null, date: null },
    { title: 'Mistral 5. Nano and Flash', desc: 'The most powerful AI platform for enterprises.', image: 'https://mistral.ai/i.png', date: 1 },
    mistral,
  );
  assert.equal(merged.title, 'Mistral 5. Nano and Flash');
  assert.equal(merged.desc, '');
  assert.equal(merged.image, 'https://mistral.ai/i.png');
  const fallback = ai.mergeMeta({ url: 'https://www.anthropic.com/news/claude-opus-5', title: '', desc: '' }, null, SRC('anthropic'));
  assert.equal(fallback.title, 'Claude opus 5');
  const keep = ai.mergeMeta({ url: 'https://x.com/a', title: 'Feed', desc: 'A long enough description from the feed itself.', image: 'https://x.com/f.png' },
    { title: 'Page', desc: 'Page desc', image: 'https://x.com/p.png' }, SRC('openai'));
  assert.deepEqual([keep.title, keep.desc, keep.image], ['Feed', 'A long enough description from the feed itself.', 'https://x.com/f.png']);
});

// — OpenRouter —
function orModel(id, extra = {}) {
  return {
    id,
    name: 'Lab: ' + id.split('/')[1],
    created: Math.floor(NOW / 1000) - 3600,
    description: 'A model.',
    context_length: 262144,
    architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] },
    pricing: { prompt: '0.00000015', completion: '0.0000006' },
    top_provider: { max_completion_tokens: 32768 },
    expiration_date: null,
    ...extra,
  };
}
function catalog(models) {
  const filler = Array.from({ length: 25 }, (_, i) => orModel('somelab/model-' + i));
  return { data: [...filler, ...models] };
}

test('OpenRouter : seed silencieux, ajout récent, ancien ignoré, variantes ignorées', () => {
  const base = catalog([orModel('openai/gpt-6'), orModel('anthropic/claude-opus-5')]);
  const seed = ai.diffOpenRouter(null, ai.parseOpenRouter(base), NOW);
  assert.equal(seed.seeded, true);
  assert.equal(seed.added.length, 0);
  assert.deepEqual(Object.keys(seed.next.models).sort(), ['anthropic/claude-opus-5', 'openai/gpt-6']);

  const next = catalog([
    orModel('openai/gpt-6'), orModel('anthropic/claude-opus-5'),
    orModel('mistralai/mistral-5-flash'),
    orModel('mistralai/mistral-5-nano'),
    orModel('google/gemini-1-old', { created: Math.floor(NOW / 1000) - 400 * 86400 }),
    orModel('openai/gpt-6:free'),
    orModel('~openai/gpt-latest'),
    orModel('somelab/not-a-giant'),
  ]);
  const d = ai.diffOpenRouter(seed.next, ai.parseOpenRouter(next), NOW);
  assert.deepEqual(d.added.map((m) => m.id), ['mistralai/mistral-5-flash', 'mistralai/mistral-5-nano']);
  const items = ai.openRouterItems(d, NOW);
  assert.equal(items.length, 1, 'un message par labo');
  assert.equal(items[0].title, '2 nouveaux modèles Mistral AI sur l’API');
  assert.equal(items[0].kind, 'model');
  assert.equal(items[0].channel, 'api');
});

test('OpenRouter : date de retrait qui apparaît → retrait programmé', () => {
  const s0 = ai.diffOpenRouter(null, ai.parseOpenRouter(catalog([orModel('openai/gpt-4o')])), NOW).next;
  const d = ai.diffOpenRouter(s0, ai.parseOpenRouter(catalog([orModel('openai/gpt-4o', { expiration_date: '2027-02-15' })])), NOW);
  assert.deepEqual(d.deprecated.map((m) => m.id), ['openai/gpt-4o']);
  const [item] = ai.openRouterItems(d, NOW);
  assert.equal(item.kind, 'deprecation');
  assert.equal(item.title, 'gpt-4o sera retiré de l’API');
  const text = flatText(ai.buildCard(item));
  assert.match(text, /\*\*Retrait prévu\*\* · <t:\d+:D> \(<t:\d+:R>\)/);
  // Même date au tick suivant : rien de nouveau.
  const again = ai.diffOpenRouter(d.next, ai.parseOpenRouter(catalog([orModel('openai/gpt-4o', { expiration_date: '2027-02-15' })])), NOW);
  assert.equal(again.deprecated.length, 0);
});

test('OpenRouter : retrait confirmé sur deux lectures, jamais si le catalogue fond', () => {
  const big = (models) => ({ data: [...catalog([]).data, ...Array.from({ length: 35 }, (_, i) => orModel('otherlab/x' + i)), ...models] });
  const s0 = ai.diffOpenRouter(null, ai.parseOpenRouter(big([orModel('openai/gpt-4o'), orModel('openai/gpt-6')])), NOW).next;
  const gone = big([orModel('openai/gpt-6')]);
  const d1 = ai.diffOpenRouter(s0, ai.parseOpenRouter(gone), NOW);
  assert.equal(d1.removed.length, 0, 'première absence : on attend');
  assert.equal(d1.next.missing['openai/gpt-4o'], 1);
  const d2 = ai.diffOpenRouter(d1.next, ai.parseOpenRouter(gone), NOW);
  assert.deepEqual(d2.removed.map((m) => m.id), ['openai/gpt-4o']);
  assert.equal(d2.next.models['openai/gpt-4o'], undefined);
  // Réapparition entre deux lectures : compteur remis à zéro.
  const back = ai.diffOpenRouter(d1.next, ai.parseOpenRouter(big([orModel('openai/gpt-4o'), orModel('openai/gpt-6')])), NOW);
  assert.deepEqual(back.next.missing, {});
  // Catalogue réduit de plus de 20 % (61 → 31 modèles) : aucune suppression.
  const shrunk = { data: [orModel('openai/gpt-6'), ...Array.from({ length: 30 }, (_, i) => orModel('somelab/m' + i))] };
  const d3 = ai.diffOpenRouter(d1.next, ai.parseOpenRouter(shrunk), NOW);
  assert.equal(d3.removed.length, 0);
  assert.ok(d3.next.models['openai/gpt-4o']);
});

test('OpenRouter : ajout massif → re-seed sans envoi ; JSON invalide → erreur', (t) => {
  quiet(t);
  const s0 = ai.diffOpenRouter(null, ai.parseOpenRouter(catalog([])), NOW).next;
  const many = catalog(Array.from({ length: 20 }, (_, i) => orModel('openai/model-' + i)));
  const d = ai.diffOpenRouter(s0, ai.parseOpenRouter(many), NOW);
  assert.equal(d.flood, true);
  assert.equal(d.added.length, 0);
  assert.equal(Object.keys(d.next.models).length, 20);
  assert.throws(() => ai.parseOpenRouter('<html>'), /illisible/);
  assert.throws(() => ai.parseOpenRouter({ data: [] }), /vide ou tronqué/);
});

// — Doublons —
function item(extra) {
  return {
    key: 'k-' + Math.random(), source: 'openai', lab: 'openai', kind: 'model', title: 'Title', url: 'https://openai.com/index/a',
    desc: '', official: true, press: false, ...extra,
  };
}

test('doublons : même URL, même titre sur deux blogs, presse couvrant une annonce officielle', () => {
  const official = item({
    title: 'Introducing GPT-Live-1.2 with full-duplex video',
    desc: 'GPT-Live-1.2 brings full-duplex video to ChatGPT and the OpenAI API.',
  });
  const sent = [ai.sentRecord(official, NOW - 3600e3)];
  assert.ok(ai.findDuplicate(item({ url: 'https://www.openai.com/index/a/?utm_source=x' }), sent, NOW), 'même URL');
  const press = item({ source: 'techcrunch', official: false, press: true, kind: 'feature', title: 'OpenAI adds live video chat to ChatGPT', url: 'https://techcrunch.com/x' });
  assert.ok(ai.findDuplicate(press, sent, NOW), 'presse sur la même annonce');
  const other = item({ source: 'techcrunch', official: false, press: true, kind: 'feature', title: 'OpenAI adds group chats to Sora', url: 'https://techcrunch.com/y' });
  assert.equal(ai.findDuplicate(other, sent, NOW), null, 'autre sujet du même labo');
  const deepmind = item({ source: 'deepmind', lab: 'google', title: 'Advancing frontier cyber defense with Gemini Titanium', url: 'https://deepmind.google/blog/t/' });
  const sentGoogle = [ai.sentRecord(deepmind, NOW - 60e3)];
  assert.ok(ai.findDuplicate(item({ source: 'google-ai', lab: 'google', title: 'Advancing frontier cyber defense with Gemini Titanium', url: 'https://blog.google/t/' }), sentGoogle, NOW));
  // Mémoire limitée dans le temps.
  assert.equal(ai.findDuplicate(item({ url: 'https://openai.com/index/a' }), [ai.sentRecord(official, NOW - 5 * 86400e3)], NOW), null);
});

test('doublons : presse « nouveaux modèles » après l’annonce officielle du même labo', () => {
  const sent = [ai.sentRecord(item({ source: 'mistral', lab: 'mistral', title: 'Mistral 5. Nano and Flash', url: 'https://mistral.ai/news/mistral-5/' }), NOW - 3600e3)];
  const press = (title) => item({ source: 'techcrunch', lab: 'mistral', official: false, press: true, kind: 'model', title, url: 'https://techcrunch.com/' + title.length });
  assert.ok(ai.findDuplicate(press('Mistral takes aim at China’s open AI dominance with 2 new models'), sent, NOW));
  assert.ok(ai.findDuplicate(press('Mistral releases Mistral 5'), sent, NOW));
  assert.equal(ai.findDuplicate(press('Mistral releases Devstral 3 for coding agents'), sent, NOW), null, 'autre modèle nommé');
});

test('doublons : modèle OpenRouter déjà présenté par l’annonce officielle', () => {
  const sent = [ai.sentRecord(item({ title: 'Introducing GPT-Live-1.2 with full-duplex video' }), NOW - 3600e3)];
  const or = (name, id) => ({
    ...item({ source: 'openrouter', official: false, title: name, url: 'https://openrouter.ai/' + id }),
    models: [{ id, name, lab: 'openai' }],
  });
  assert.ok(ai.findDuplicate(or('GPT-Live-1.2', 'openai/gpt-live-1.2'), sent, NOW));
  assert.equal(ai.findDuplicate(or('GPT-6.4', 'openai/gpt-6.4'), sent, NOW), null);
});

// — Cartes —
test('carte : eyebrow, titre lié, image, résumé, faits, pied et boutons (sans emoji)', () => {
  const it = {
    ...item({
      title: 'Introducing Claude Opus 5',
      url: 'https://www.anthropic.com/news/claude-opus-5',
      lab: 'anthropic',
      labName: 'Anthropic',
      source: 'anthropic',
      desc: 'Our most intelligent model yet, with state-of-the-art coding.',
      image: 'https://assets.claude.com/opus.png',
      sourceLabel: 'blog officiel Anthropic',
      sourceHome: 'https://www.anthropic.com/news',
    }),
    date: Date.parse('2026-12-19T11:59:18Z'),
    detectedAt: Date.parse('2026-12-19T12:00:00Z'),
  };
  const [card, row] = ai.buildCard(it);
  assert.equal(card.type, 17);
  assert.equal(card.accent_color, ai.LABS.anthropic.color);
  const text = flatText([card]);
  assert.match(text, /^-# ANTHROPIC · NOUVEAU MODÈLE · OFFICIEL\n## \[Introducing Claude Opus 5\]\(https:\/\/www\.anthropic\.com\/news\/claude-opus-5\)/);
  assert.ok(card.components.some((c) => c.type === 12 && c.items[0].media.url === it.image));
  assert.match(text, /^> Our most intelligent model yet/m);
  assert.doesNotMatch(text, /\*\*Type\*\*/, 'le type est déjà dans le bandeau');
  assert.match(text, /\*\*Source\*\* · blog officiel Anthropic\n\*\*Publié\*\* · <t:\d+:f> · <t:\d+:R>/);
  assert.match(text, /-# Veille IA · détecté <t:\d+:T> · 42 s après publication/);
  assert.equal(row.type, 1);
  assert.deepEqual(row.components.map((b) => b.label), ['Lire l’annonce', 'Toutes les annonces Anthropic']);
  assert.ok(card.components.length <= 10);
  assert.doesNotMatch(JSON.stringify([card, row]), /\p{Extended_Pictographic}/u);
});

test('carte : retrait en rouge, presse étiquetée, paliers de repli, URL dangereuse', () => {
  const removal = ai.buildCard(item({ kind: 'removal', title: 'Retiring GPT-4o', sourceLabel: 'blog officiel OpenAI', image: 'https://x.com/i.png' }));
  assert.equal(removal[0].accent_color, 0xed4245);
  assert.match(flatText(removal), /-# OPENAI · RETRAIT · OFFICIEL\n/);
  const press = ai.buildCard(item({ press: true, official: false, source: 'techcrunch', sourceLabel: 'TechCrunch', sourceHome: 'https://openai.com/news/' }));
  assert.match(flatText(press), /\*\*Source\*\* · TechCrunch \(presse, non officiel\)/);
  assert.equal(press[1].components[0].label, 'Lire l’article');
  const withImg = item({ image: 'https://x.com/i.png', desc: 'Some description here.' });
  assert.ok(!ai.buildCard(withImg, { stage: 'no-image' })[0].components.some((c) => c.type === 12));
  const minimal = ai.buildCard(withImg, { stage: 'minimal' });
  assert.doesNotMatch(flatText(minimal), /^> /m);
  assert.equal(minimal[1].components.length, 1);
  assert.equal(ai.buildCard(withImg, { stage: 'text-only' }).length, 1);
  const bad = ai.buildCard(item({ url: 'javascript:alert(1)', title: 'A [b](c) *d*' }));
  assert.equal(bad.length, 1, 'pas de bouton vers une URL refusée');
  assert.match(flatText(bad), /## A \\\[b\\\]\(c\) \\\*d\\\*/);
});

test('carte OpenRouter : identifiant, contexte, modalités, prix, poids ouverts, Hugging Face', () => {
  const s0 = ai.diffOpenRouter(null, ai.parseOpenRouter(catalog([])), NOW).next;
  const d = ai.diffOpenRouter(s0, ai.parseOpenRouter(catalog([orModel('mistralai/mistral-5-flash', {
    name: 'Mistral: Mistral 5 Flash', is_open_weight: true, hugging_face_id: 'mistralai/Mistral-5-Flash',
  })])), NOW);
  const [it] = ai.openRouterItems(d, NOW);
  const cards = ai.buildCard(it);
  const text = flatText(cards);
  assert.match(text, /-# MISTRAL AI · NOUVEAU MODÈLE · API\n## \[Mistral 5 Flash\]\(https:\/\/openrouter\.ai\/mistralai\/mistral-5-flash\)/);
  assert.match(text, /\*\*Identifiant\*\* · `mistralai\/mistral-5-flash`/);
  assert.match(text, /\*\*Contexte\*\* · 262 k tokens · \*\*Sortie max\*\* · 33 k tokens/);
  assert.match(text, /\*\*Entrées\*\* · texte, image · \*\*Sorties\*\* · texte/);
  assert.match(text, /\*\*Prix\*\* · 0,15 \$ en entrée · 0,6 \$ en sortie \(par million de tokens\)/);
  assert.match(text, /\*\*Poids ouverts\*\* · oui/);
  assert.match(text, /\*\*Ajouté à l’API\*\* · <t:\d+:f>/);
  assert.deepEqual(cards[1].components.map((b) => [b.label, b.url]), [
    ['Voir sur OpenRouter', 'https://openrouter.ai/mistralai/mistral-5-flash'],
    ['Hugging Face', 'https://huggingface.co/mistralai/Mistral-5-Flash'],
  ]);
});

test('formats : prix, tokens, délais', () => {
  assert.equal(ai.perMillion('0.00000015'), '0,15 $');
  assert.equal(ai.perMillion('0.000015'), '15 $');
  assert.equal(ai.perMillion('0.0001'), '100 $');
  assert.equal(ai.perMillion('0.00000002'), '0,02 $');
  assert.equal(ai.perMillion('0'), 'gratuit');
  assert.equal(ai.perMillion('-1'), null);
  assert.equal(ai.perMillion(null), null);
  assert.equal(ai.fmtTokens(1048576), '1 M');
  assert.equal(ai.fmtTokens(2000000), '2 M');
  assert.equal(ai.fmtTokens(131072), '131 k');
  assert.equal(ai.fmtTokens(0), null);
  assert.equal(ai.fmtDelay(42000), '42 s');
  assert.equal(ai.fmtDelay(5 * 60000), '5 min');
  assert.equal(ai.fmtDelay(125 * 60000), '2 h 05');
});

// — Envoi —
test('envoi : repli progressif sur 400, arrêt sur 5xx, échec définitif sur 404', async (t) => {
  quiet(t);
  const it = item({ image: 'https://x.com/i.png', desc: 'desc' });
  const stages = [];
  const r = await ai.postItem(it, async (components, stage) => {
    stages.push(stage);
    return { ok: stage === 'minimal', status: stage === 'minimal' ? 204 : 400 };
  });
  assert.deepEqual(stages, ['full', 'no-image', 'minimal']);
  assert.equal(r.ok, true);
  const r5 = await ai.postItem(it, async () => ({ ok: false, status: 503 }));
  assert.deepEqual([r5.ok, r5.permanent], [false, false]);
  const r404 = await ai.postItem(it, async () => ({ ok: false, status: 404 }));
  assert.deepEqual([r404.ok, r404.permanent], [false, true]);
  const rEx = await ai.postItem(it, async () => { throw new Error('boom'); });
  assert.equal(rEx.ok, false);
});

test('envoi réel : webhook dédié, Components V2, identité « Veille IA », rôle facultatif', async (t) => {
  quiet(t);
  const webhook = require('../src/lib/webhook');
  const calls = [];
  t.mock.method(webhook, 'sendWebhook', async (url, body, opts) => {
    calls.push({ url, body, opts });
    return { ok: true, status: 204 };
  });
  // makeSender lit sendWebhook au chargement : module rechargé avec le mock.
  delete require.cache[require.resolve('../src/ai_news')];
  const fresh = require('../src/ai_news');
  const prev = { url: process.env.AI_NEWS_WEBHOOK_URL, role: process.env.AI_NEWS_PING_ROLE_ID };
  process.env.AI_NEWS_WEBHOOK_URL = 'https://discord.com/api/webhooks/1/abc';
  process.env.AI_NEWS_PING_ROLE_ID = '123456789012345678';
  try {
    await fresh.postItem(item({ kind: 'model' }));
    await fresh.postItem(item({ kind: 'feature' }));
  } finally {
    if (prev.url == null) delete process.env.AI_NEWS_WEBHOOK_URL; else process.env.AI_NEWS_WEBHOOK_URL = prev.url;
    if (prev.role == null) delete process.env.AI_NEWS_PING_ROLE_ID; else process.env.AI_NEWS_PING_ROLE_ID = prev.role;
    delete require.cache[require.resolve('../src/ai_news')];
  }
  assert.equal(calls.length, 2);
  assert.match(calls[0].url, /with_components=true/);
  assert.equal(calls[0].body.flags, 1 << 15);
  assert.equal(calls[0].opts.identity, 'ai');
  assert.equal(calls[0].body.components[0].content, '<@&123456789012345678>');
  assert.deepEqual(calls[0].body.allowed_mentions, { parse: [], roles: ['123456789012345678'] });
  assert.equal(calls[1].body.allowed_mentions, undefined, 'pas de mention pour une fonctionnalité');
  const { webhookIdentity } = require('../src/lib/webhook_identity');
  assert.equal(webhookIdentity('ai').username, 'Datamining · Veille IA');
});

// — Boucle de veille —
function response(status, body = '', headers = {}) {
  const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    ok: status >= 200 && status < 300,
    status,
    url: '',
    headers: { get: (n) => (h[String(n).toLowerCase()] == null ? null : h[String(n).toLowerCase()]) },
    text: async () => body,
  };
}

function rssFeed(items) {
  return '<rss><channel>' + items.map((i) => `<item><title>${i.title}</title><link>${i.link}</link>` +
    (i.cat ? `<category>${i.cat}</category>` : '') + `<pubDate>${new Date(i.date || NOW - 600e3).toUTCString()}</pubDate></item>`).join('') +
    '</channel></rss>';
}

function harness(t, feeds) {
  quiet(t);
  const sent = [];
  const requests = [];
  let clock = NOW;
  const deps = {
    sources: [SRC('openai'), SRC('techcrunch')],
    now: () => clock,
    pageMeta: async () => ({ title: '', desc: 'Page description long enough to be used as a summary.', image: 'https://img.example/i.png', date: null }),
    fetch: async (url, init) => {
      requests.push({ url, headers: { ...(init && init.headers) } });
      const f = feeds[url];
      return typeof f === 'function' ? f(init) : f;
    },
    send: async (components, stage, it) => {
      sent.push({ title: it.title, stage, components });
      return deps.sendResult ? deps.sendResult(it) : { ok: true, status: 204 };
    },
  };
  return { deps, sent, requests, advance: (ms) => { clock += ms; } };
}

test('veille : premier passage silencieux, puis envoi immédiat d’une nouvelle annonce', async (t) => {
  const feeds = {
    'https://openai.com/news/rss.xml': response(200, rssFeed([{ title: 'Introducing GPT-6', link: 'https://openai.com/index/gpt-6', cat: 'Release' }]), { etag: '"v1"' }),
    'https://techcrunch.com/category/artificial-intelligence/feed/': response(200, rssFeed([{ title: 'Some unrelated story', link: 'https://techcrunch.com/a' }])),
  };
  const h = harness(t, feeds);
  const state = ai.emptyState();
  const r1 = await ai.runOnce(state, h.deps);
  assert.deepEqual([r1.polled, r1.fresh, r1.sent], [2, 0, 0], 'seed : aucun envoi');
  assert.equal(state.sources.openai.seeded, true);
  assert.equal(state.sources.openai.etag, '"v1"');

  // 15 s plus tard : nouvelle annonce officielle + article de presse redondant.
  h.advance(15000);
  feeds['https://openai.com/news/rss.xml'] = (init) => {
    assert.equal(init.headers['If-None-Match'], '"v1"', 'requête conditionnelle');
    return response(200, rssFeed([
      { title: 'Introducing GPT-6.1 Turbo', link: 'https://openai.com/index/gpt-6-1-turbo', cat: 'Release', date: NOW + 5000 },
      { title: 'Introducing GPT-6', link: 'https://openai.com/index/gpt-6', cat: 'Release' },
    ]), { etag: '"v2"' });
  };
  feeds['https://techcrunch.com/category/artificial-intelligence/feed/'] = response(200, rssFeed([
    { title: 'OpenAI releases GPT-6.1 Turbo', link: 'https://techcrunch.com/gpt-6-1' },
    { title: 'Some unrelated story', link: 'https://techcrunch.com/a' },
  ]));
  const r2 = await ai.runOnce(state, h.deps);
  assert.equal(r2.sent, 1, 'l’annonce officielle seule (la presse est un doublon)');
  assert.equal(h.sent[0].title, 'Introducing GPT-6.1 Turbo');
  assert.match(flatText(h.sent[0].components), /-# Veille IA · détecté <t:\d+:T> · 10 s après publication/);
  assert.equal(state.queue.length, 0);

  // Rien de neuf : 304, aucun envoi.
  h.advance(15000);
  feeds['https://openai.com/news/rss.xml'] = response(304);
  feeds['https://techcrunch.com/category/artificial-intelligence/feed/'] = response(304);
  const r3 = await ai.runOnce(state, h.deps);
  assert.deepEqual([r3.fresh, r3.sent], [0, 0]);
});

test('veille : Discord en panne → l’annonce reste en file et part au tick suivant', async (t) => {
  const feeds = {
    'https://openai.com/news/rss.xml': response(200, rssFeed([{ title: 'Old', link: 'https://openai.com/index/old', cat: 'Release' }])),
  };
  const h = harness(t, feeds);
  h.deps.sources = [SRC('openai')];
  const state = ai.emptyState();
  await ai.runOnce(state, h.deps);
  h.advance(15000);
  feeds['https://openai.com/news/rss.xml'] = response(200, rssFeed([
    { title: 'Introducing GPT-7', link: 'https://openai.com/index/gpt-7', cat: 'Release' },
    { title: 'Introducing Sora 3', link: 'https://openai.com/index/sora-3', cat: 'Release' },
    { title: 'Old', link: 'https://openai.com/index/old', cat: 'Release' },
  ]));
  h.deps.sendResult = () => ({ ok: false, status: 503 });
  const r = await ai.runOnce(state, h.deps);
  assert.equal(r.sent, 0);
  assert.equal(state.queue.length, 2, 'rien de perdu');
  assert.equal(h.sent.length, 1, 'on n’insiste pas pendant la panne');

  // Le fichier d'état garde la file.
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ai-news-')), 'state.json');
  await ai.saveState(state, file);
  const reloaded = await ai.loadState(file);
  assert.equal(reloaded.queue.length, 2);

  h.advance(15000);
  delete h.deps.sendResult;
  feeds['https://openai.com/news/rss.xml'] = response(304);
  const r2 = await ai.runOnce(reloaded, h.deps);
  assert.equal(r2.sent, 2);
  assert.equal(reloaded.queue.length, 0);
});

test('veille : anti-déluge, source en erreur mise en pause, page d’erreur jamais seedée', async (t) => {
  const feeds = {
    'https://openai.com/news/rss.xml': response(200, '<html>maintenance</html>'),
  };
  const h = harness(t, feeds);
  h.deps.sources = [SRC('openai')];
  const state = ai.emptyState();
  const r1 = await ai.runOnce(state, h.deps);
  assert.equal(r1.errors, 1);
  assert.equal(state.sources.openai.seeded, false, 'pas de seed sur une page d’erreur');

  feeds['https://openai.com/news/rss.xml'] = response(500);
  h.advance(15000);
  const r2 = await ai.runOnce(state, h.deps);
  assert.equal(r2.errors, 1);
  assert.ok(state.sources.openai.retryAt > NOW + 15000, 'pause avant le prochain essai');
  const r3 = await ai.runOnce(state, h.deps);
  assert.equal(r3.polled, 0, 'source en pause');

  h.advance(5 * 60000);
  const items = Array.from({ length: 3 }, (_, i) => ({ title: 'Introducing Model ' + i, link: 'https://openai.com/index/m' + i, cat: 'Release' }));
  feeds['https://openai.com/news/rss.xml'] = response(200, rssFeed(items));
  await ai.runOnce(state, h.deps);
  assert.equal(state.sources.openai.seeded, true);

  h.advance(15000);
  const flood = Array.from({ length: 20 }, (_, i) => ({ title: 'Introducing Other ' + i, link: 'https://openai.com/index/o' + i, cat: 'Release' }));
  feeds['https://openai.com/news/rss.xml'] = response(200, rssFeed([...flood, ...items]));
  const r4 = await ai.runOnce(state, h.deps);
  assert.equal(r4.sent, 0, '20 nouveautés d’un coup : re-seed sans envoi');
  assert.equal(h.sent.length, 0);
});

test('veille : sitemap officiel → page lue, annonce ancienne ignorée, page illisible retentée', async (t) => {
  const base = [['https://www.anthropic.com/news/a1'], ['https://www.anthropic.com/news/a2'], ['https://www.anthropic.com/news/a3'],
    ['https://www.anthropic.com/news/a4'], ['https://www.anthropic.com/news/a5']];
  const feeds = { 'https://www.anthropic.com/sitemap.xml': response(200, sitemap(base)) };
  const h = harness(t, feeds);
  h.deps.sources = [SRC('anthropic')];
  const pages = {
    'https://www.anthropic.com/news/claude-opus-5': { title: 'Introducing Claude Opus 5', desc: 'Our most capable model.', image: null, date: NOW - 60000 },
    'https://www.anthropic.com/news/old-post': { title: 'Introducing Claude 2', desc: 'A new model.', image: null, date: NOW - 400 * 86400000 },
  };
  let flaky = 0;
  h.deps.pageMeta = async (url) => {
    if (url.endsWith('/claude-desktop')) return flaky++ ? { title: 'Claude can now use your desktop', desc: 'Rolling out today in beta.', image: null, date: NOW } : null;
    return pages[url] || null;
  };
  const state = ai.emptyState();
  await ai.runOnce(state, h.deps);
  h.advance(15000);
  feeds['https://www.anthropic.com/sitemap.xml'] = response(200, sitemap([
    ...base,
    ['https://www.anthropic.com/news/claude-opus-5'],
    ['https://www.anthropic.com/news/old-post'],
    ['https://www.anthropic.com/news/claude-desktop'],
  ]));
  const r = await ai.runOnce(state, h.deps);
  assert.equal(r.sent, 1);
  assert.equal(h.sent[0].title, 'Introducing Claude Opus 5');
  assert.equal(state.retry.length, 1, 'page illisible : nouvel essai au tick suivant');
  h.advance(15000);
  feeds['https://www.anthropic.com/sitemap.xml'] = response(304);
  const r2 = await ai.runOnce(state, h.deps);
  assert.equal(r2.sent, 1);
  assert.equal(h.sent[1].title, 'Claude can now use your desktop');
  assert.equal(state.retry.length, 0);
});

test('veille : OpenRouter seedé puis nouveau modèle envoyé', async (t) => {
  const feeds = { 'https://openrouter.ai/api/v1/models': response(200, JSON.stringify(catalog([orModel('openai/gpt-6')]))) };
  const h = harness(t, feeds);
  h.deps.sources = [SRC('openrouter')];
  const state = ai.emptyState();
  const r1 = await ai.runOnce(state, h.deps);
  assert.equal(r1.sent, 0);
  assert.equal(state.openrouter.seeded, true);
  h.advance(60000);
  feeds['https://openrouter.ai/api/v1/models'] = response(200, JSON.stringify(catalog([orModel('openai/gpt-6'), orModel('x-ai/grok-5', { name: 'xAI: Grok 5' })])));
  const r2 = await ai.runOnce(state, h.deps);
  assert.equal(r2.sent, 1);
  assert.equal(h.sent[0].title, 'Grok 5');
  // Même corps ensuite : rien ne change.
  h.advance(60000);
  const r3 = await ai.runOnce(state, h.deps);
  assert.equal(r3.sent, 0);
});

test('état : normalisation tolérante et fichier corrompu', async (t) => {
  quiet(t);
  const s = ai.normalizeState({ sources: { openai: { seeded: true, etag: 5 } }, seen: { openai: ['a', 3] }, queue: [{}, { key: 'k', source: 'openai' }], sent: [{ key: 'x', at: 1 }, null] });
  assert.equal(s.sources.openai.etag, null);
  assert.deepEqual(s.seen.openai, ['a']);
  assert.equal(s.queue.length, 1);
  assert.equal(s.sent.length, 1);
  assert.equal(s.openrouter.seeded, false);
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ai-news-')), 'state.json');
  fs.writeFileSync(file, '{oops');
  assert.deepEqual(await ai.loadState(file), ai.emptyState());
});

test('main : sans webhook, aucune veille, aucun état écrit', async (t) => {
  quiet(t);
  const prev = [process.env.AI_NEWS_WEBHOOK_URL, process.env.AI_WEBHOOK_URL];
  delete process.env.AI_NEWS_WEBHOOK_URL;
  delete process.env.AI_WEBHOOK_URL;
  try {
    const r = await ai.main({ watchMs: 0 });
    assert.deepEqual([r.ok, r.skipped], [true, true]);
  } finally {
    if (prev[0] != null) process.env.AI_NEWS_WEBHOOK_URL = prev[0];
    if (prev[1] != null) process.env.AI_WEBHOOK_URL = prev[1];
  }
});

test('workflow : secret lu par le script, relais seulement après une veille complète, état gardé', () => {
  const wf = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'ai-news.yml'), 'utf8');
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'ai_news.js'), 'utf8');
  assert.match(wf, /AI_NEWS_WEBHOOK_URL: \$\{\{ secrets\.AI_NEWS_WEBHOOK_URL/);
  assert.match(src, /process\.env\.AI_NEWS_WEBHOOK_URL/);
  assert.match(wf, /if: success\(\) && steps\.ai\.outputs\.relay == '1'/);
  assert.match(src, /writeOutput\('relay'/);
  assert.match(wf, /event_type=trigger-ai-news/);
  assert.match(wf, /types: \[trigger-ai-news\]/);
  assert.match(wf, /group: ai-news\n\s+cancel-in-progress: false/);
  assert.match(wf, /AI_NEWS_COMMIT: '1'/);
  assert.match(wf, /bash scripts\/commit-state\.sh "ai-news: état" data\/ai_news\.json/);
  assert.match(src, /path\.join\(ROOT, 'data', 'ai_news\.json'\)/);
});
