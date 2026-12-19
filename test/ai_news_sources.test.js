'use strict';
/**
 * Veille IA : notes de version des API (OpenAI, Claude), nouvelles sources
 * (DeepSeek, Apple, NVIDIA…), doublons par identifiant de modèle, carte
 * (bandeau OFFICIEL/PRESSE, identifiants, « Lire en français ») et état.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const ai = require('../src/ai_news');

const NOW = Date.parse('2026-12-19T16:00:00Z');
const src = (id) => ai.SOURCES.find((s) => s.id === id);

const OPENAI_MD = `# Changelog

> The latest features and updates to the OpenAI API.

## December, 2026

### Dec 18

Feature · Model: gpt-live-1.2 · API: v1/live/sessions

[GPT-Live-1.2](https://developers.openai.com/api/docs/models/gpt-live-1.2) accepts live video input during a voice conversation.

### Dec 17

Feature · Model: gpt-6.3-astra · API: v1/responses

\`gpt-6.3-astra\` now supports the \`verbosity\` parameter.

### Dec 17

Update

Announced the deprecation of \`whisper-1\` and \`gpt-4o-transcribe\`. These models will shut down on February 26, 2027. Migrate to [\`gpt-live-transcribe\`](https://developers.openai.com/api/docs/deprecations).

### Dec 16

Update · API: v1/fine_tuning

The [self-serve fine-tuning API](https://developers.openai.com/api/docs/deprecations#ft) shut down. You can no longer create jobs.

### Dec 16

Feature

Released [OpenAI Java SDK 5.0](https://github.com/openai/openai-java) with removal of retired APIs.

### Dec 15

Feature · API: v1/organization/webhooks

Organization webhooks are now available.

### Dec 11

Feature · Model: gpt-6.3-astra · API: v1/responses

[GPT-6.3 Astra](https://developers.openai.com/api/docs/models/gpt-6.3-astra) is our most capable model.
`;

const CLAUDE_MD = `---
title: Claude Platform release notes
---

### December 18, 2026

* We’ve launched **Claude Opus 6** (\`claude-opus-6\`), our most capable model. See [What's new](https://platform.claude.com/docs/en/models/opus-6/whats-new).
* We’ve launched the [Rust SDK](https://platform.claude.com/docs/en/sdks/rust) in public beta.

### December 17, 2026

* We announced the deprecation of the Claude Opus 4.5 model (\`claude-opus-4-5-20251101\`), with retirement on the Claude API scheduled for January 22, 2027. We recommend migrating to Claude Opus 6.
* We’ve removed fast mode for Claude Opus 4.8. Claude Opus 4.8 itself remains available.

### December 16, 2026

* We’ve retired the Claude Sonnet 4.5 model (\`claude-sonnet-4-5-20250929\`) on the Claude API.
`;

test('changelog OpenAI : nouveaux modèles, retraits, sans les options ni les SDK', () => {
  const { total, entries } = ai.parseOpenAiChangelog(OPENAI_MD, NOW);
  assert.equal(total, 7);
  const byKind = entries.map((e) => [e.cls.kind, e.title]);
  assert.deepEqual(byKind, [
    ['model', 'gpt-live-1.2 disponible sur l’API OpenAI'],
    ['deprecation', 'whisper-1 et gpt-4o-transcribe bientôt retirés de l’API OpenAI'],
    ['removal', 'The self-serve fine-tuning API shut down.'],
  ]);
  const live = entries[0];
  assert.equal(live.url, 'https://developers.openai.com/api/docs/models/gpt-live-1.2');
  assert.equal(live.sharedUrl, false);
  assert.equal(live.date, Date.UTC(2026, 11, 18));
  assert.deepEqual(live.models, [{ id: 'gpt-live-1.2', name: 'gpt-live-1.2' }]);
  // gpt-6.3-astra existait déjà (11 déc.) : l'entrée du 17 est une option, pas un modèle.
  assert.ok(!entries.some((e) => /astra/.test(e.title)));
  const dep = entries[1];
  assert.equal(dep.exp, Date.UTC(2027, 1, 26));
  assert.equal(dep.sharedUrl, true, 'page des retraits partagée : pas de clé d’URL');
  // Entrées trop anciennes ignorées (seed seulement)
  assert.equal(ai.parseOpenAiChangelog(OPENAI_MD, NOW + 10 * 864e5).entries.length, 0);
});

test('notes de version Claude : lancements et retraits de modèles uniquement', () => {
  const { total, entries } = ai.parseClaudeNotes(CLAUDE_MD, NOW);
  assert.equal(total, 3);
  assert.deepEqual(entries.map((e) => [e.cls.kind, e.title]), [
    ['model', 'Claude Opus 6 disponible sur l’API Claude'],
    ['deprecation', 'Claude Opus 4.5 bientôt retiré de l’API Claude'],
    ['removal', 'Claude Sonnet 4.5 retiré de l’API Claude'],
  ]);
  assert.deepEqual(entries[0].models, [{ id: 'claude-opus-6', name: 'Claude Opus 6' }]);
  assert.equal(entries[0].url, 'https://platform.claude.com/docs/en/models/opus-6/whats-new');
  assert.equal(entries[1].exp, Date.UTC(2027, 0, 22));
  // clés stables : un texte retouché ne renvoie pas l'annonce
  const edited = ai.parseClaudeNotes(CLAUDE_MD.replace('our most capable model', 'our best model'), NOW);
  assert.equal(edited.entries[0].key, entries[0].key);
});

test('parseSource changelog : entrées classées, erreur si la page est vide', () => {
  const list = ai.parseSource(src('claude-api'), CLAUDE_MD, NOW);
  assert.equal(list.length, 3);
  assert.equal(list[0].source, 'claude-api');
  assert.equal(list[0].cls.kind, 'model');
  assert.throws(() => ai.parseSource(src('openai-api'), '<html>maintenance</html>', NOW), /changelog vide/);
});

test('prepareItems : une entrée de changelog devient une annonce API officielle', async (t) => {
  t.mock.method(console, 'log', () => {});
  const [c] = ai.parseSource(src('claude-api'), CLAUDE_MD, NOW);
  const { items } = await ai.prepareItems([{ ...c, detectedAt: NOW }], { pageMeta: async () => { throw new Error('pas de lecture de page'); } }, NOW);
  assert.equal(items.length, 1);
  const it = items[0];
  assert.equal(it.kind, 'model');
  assert.equal(it.channel, 'api');
  assert.equal(it.official, true);
  assert.equal(it.lab, 'anthropic');
  assert.equal(it.lang, 'en');
  const [card, row] = ai.buildCard(it);
  const text = card.components.filter((x) => x.type === 10).map((x) => x.content).join('\n');
  assert.match(text, /^-# CLAUDE · NOUVEAU MODÈLE · API · OFFICIEL/);
  assert.match(text, /\*\*Identifiant\*\* · `claude-opus-6`/);
  assert.match(text, /\*\*Publié\*\* · <t:\d+:D>/, 'date au jour, sans heure inventée');
  assert.match(text, /\*\*Langue\*\* · anglais/);
  assert.deepEqual(row.components.map((b) => b.label), ['Voir la documentation', 'Lire en français', 'Toutes les notes de version']);
});

test('doublons : même modèle via changelog, OpenRouter ou blog → un seul message', () => {
  const base = { altKeys: [], attempts: 0, detectedAt: NOW, image: null, desc: '' };
  const changelog = { ...base, key: 'cl1', source: 'claude-api', channel: 'api', official: true, lab: 'anthropic', kind: 'model', title: 'Claude Opus 6 disponible sur l’API Claude', url: 'https://platform.claude.com/docs/en/models/opus-6/whats-new', models: [{ id: 'claude-opus-6', name: 'Claude Opus 6' }] };
  const openrouter = { ...base, key: 'or1', source: 'openrouter', channel: 'api', lab: 'anthropic', kind: 'model', title: 'Claude Opus 6', url: 'https://openrouter.ai/anthropic/claude-opus-6', models: [{ id: 'anthropic/claude-opus-6', name: 'Claude Opus 6' }] };
  const sent = [ai.sentRecord(changelog, NOW)];
  assert.ok(ai.findDuplicate(openrouter, sent, NOW + 60e3), 'OpenRouter après le changelog');
  assert.ok(ai.findDuplicate(changelog, [ai.sentRecord(openrouter, NOW)], NOW + 60e3), 'changelog après OpenRouter');
  // Retrait du même modèle : ce n'est pas un doublon du lancement.
  const removal = { ...openrouter, key: 'or2', kind: 'removal', title: 'Claude Opus 6 n’est plus disponible sur l’API' };
  assert.equal(ai.findDuplicate(removal, sent, NOW + 60e3), null);
  // Annonce officielle du blog puis changelog : le changelog est un doublon.
  const blog = { ...base, key: 'b1', source: 'anthropic', official: true, lab: 'anthropic', kind: 'model', title: 'Introducing Claude Opus 6', url: 'https://www.anthropic.com/news/claude-opus-6', desc: 'Claude Opus 6 is our most capable model.' };
  assert.ok(ai.findDuplicate(changelog, [ai.sentRecord(blog, NOW)], NOW + 60e3));
  // Deux entrées différentes qui pointent vers la même page partagée ne se confondent pas.
  const dep1 = { ...base, key: 'd1', source: 'openai-api', channel: 'api', official: true, lab: 'openai', kind: 'deprecation', title: 'whisper-1 bientôt retiré', url: 'https://developers.openai.com/api/docs/deprecations', sharedUrl: true, models: [{ id: 'whisper-1', name: 'whisper-1' }] };
  const dep2 = { ...dep1, key: 'd2', title: 'gpt-4o bientôt retiré', models: [{ id: 'gpt-4o', name: 'gpt-4o' }] };
  assert.equal(ai.findDuplicate(dep2, [ai.sentRecord(dep1, NOW)], NOW + 60e3), null);
  assert.equal(ai.modelSlug('anthropic/claude-sonnet-5.5'), ai.modelSlug('Claude Sonnet 5.5'));
});

test('sources : DeepSeek daté par l’URL, Apple daté en CDATA, NVIDIA modèles seulement', () => {
  const ds = src('deepseek');
  const sitemap = '<urlset>' + ['news261214', 'news250120', 'news0802', 'news261201', 'news261130'].map((n) => `<url><loc>https://api-docs.deepseek.com/news/${n}/</loc></url>`).join('') +
    '<url><loc>https://api-docs.deepseek.com/guides/x</loc></url></urlset>';
  const list = ai.parseSource(ds, sitemap, NOW);
  assert.equal(list.length, 5);
  assert.equal(list[0].date, Date.UTC(2026, 11, 14));
  assert.equal(list[2].date, Date.UTC(2024, 7, 2));
  const merged = ai.mergeMeta(list[0], { title: 'DeepSeek-V4.1-Flash-1214: More Autonomy', desc: 'is here', image: 'https://api-docs.deepseek.com/img/deepseek-social-card.jpeg' }, ds);
  assert.equal(merged.image, null, 'image générique du site écartée');

  const apple = '<feed><entry><title>Apple Intelligence gets a new Siri model</title><link href="https://www.apple.com/newsroom/2026/12/a/"/><updated><![CDATA[2026-12-18T14:00:00.000Z]]></updated></entry><entry><title>Old</title><link href="https://www.apple.com/newsroom/2020/01/b/"/><updated><![CDATA[2020-01-01T00:00:00Z]]></updated></entry></feed>';
  const a = ai.parseSource(src('apple'), apple, NOW);
  assert.equal(a.length, 1, 'l’article de 2020 est trop ancien');
  assert.equal(a[0].date, Date.parse('2026-12-18T14:00:00Z'));

  const nv = src('nvidia');
  assert.equal(ai.classifyForSource({ title: 'NVIDIA launches new Omniverse tools for developers', desc: 'Now available.', url: 'https://blogs.nvidia.com/blog/x/' }, nv), null);
  assert.deepEqual(ai.classifyForSource({ title: 'Introducing Nemotron 4 Ultra', desc: 'Our new open model.', url: 'https://blogs.nvidia.com/blog/nemotron-4/' }, nv), { kind: 'model' });
});

test('claude.com : une fonctionnalité mineure ne passe que si elle est annoncée comme un lancement', () => {
  const cc = src('claude-changelog');
  const desc = 'Claude can now do this. Rolling out to all users.';
  const cls = (title) => ai.classifyForSource({ title, desc, url: 'https://claude.com/changelog/x' }, cc);
  assert.equal(cls('Approve 1Password sign-ins for Claude’s browser tasks'), null);
  assert.equal(cls('Add connectors from your terminal'), null);
  assert.deepEqual(cls('Claude in Chrome is now available to all paid plans'), { kind: 'feature' });
  assert.deepEqual(cls('Introducing Claude Design'), { kind: 'feature' });
});

test('carte presse : bandeau PRESSE, « non officiel », bouton de traduction', () => {
  const it = {
    key: 'p', altKeys: [], attempts: 0, source: 'the-decoder', lab: 'openai', labName: 'OpenAI', kind: 'feature',
    title: 'OpenAI launches Skydive to let ChatGPT control computers', url: 'https://the-decoder.com/openai-skydive/',
    desc: '', image: null, date: NOW - 60e3, official: false, press: true, sourceLabel: 'The Decoder', lang: 'en', detectedAt: NOW,
  };
  const [card, row] = ai.buildCard(it);
  const text = card.components.filter((x) => x.type === 10).map((x) => x.content).join('\n');
  assert.match(text, /^-# OPENAI · NOUVELLE FONCTIONNALITÉ · PRESSE/);
  assert.match(text, /The Decoder \(presse, non officiel\)/);
  assert.equal(row.components[1].label, 'Lire en français');
  assert.match(row.components[1].url, /^https:\/\/translate\.google\.com\/translate\?sl=auto&tl=fr&u=https%3A%2F%2Fthe-decoder\.com/);
  // OpenRouter : pas de traduction (fiche de modèle)
  const or = ai.buildCard({ ...it, source: 'openrouter', press: false, channel: 'api', url: 'https://openrouter.ai/x/y' });
  assert.ok(!or[1].components.some((b) => b.label === 'Lire en français'));
});

test('état périodique : sources en panne et file d’attente', () => {
  const state = ai.emptyState();
  state.sources.openai = { fails: 0 };
  state.sources.apple = { fails: 3 };
  state.queue.push({ key: 'x', source: 'openai' });
  const line = ai.heartbeatLine(state, [src('openai'), src('apple'), src('nvidia')]);
  assert.match(line, /sources 2\/3 OK · en panne : apple \(3 échecs\) · en file 1/);
});

test('toutes les sources sont bien formées', () => {
  const ids = new Set();
  for (const s of ai.SOURCES) {
    assert.ok(!ids.has(s.id), 'id unique : ' + s.id);
    ids.add(s.id);
    assert.match(s.url, /^https:\/\//, s.id);
    assert.ok(s.everyMs >= 10000, s.id);
    assert.ok(['rss', 'sitemap', 'links', 'openrouter', 'changelog'].includes(s.type), s.id);
    if (s.type === 'sitemap') assert.ok(s.match instanceof RegExp, s.id);
    if (s.official) assert.ok(ai.LABS[s.lab], s.id);
  }
});
