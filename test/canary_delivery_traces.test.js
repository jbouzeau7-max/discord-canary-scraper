'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { sendWebhook } = require('../src/lib/webhook');
const { canAdvanceNotificationState } = require('../src/lib/notification_gate');
const { fetchBuild } = require('../src/lib/canary');
const { shouldScrape } = require('../src/scrape_watch');

// Exhaust every distinct terminal trace up to three attempts; never contact Discord.
const transient = ['network', 502, 503];
const terminal = [200, 204, 400, 401, 403, 404];
function* traces(prefix = []) {
  for (const outcome of [...terminal, ...transient]) {
    const trace = [...prefix, outcome];
    if (terminal.includes(outcome) || trace.length === 3) yield trace;
    else yield* traces(trace);
  }
}
const endpoint = 'https://discord.com/api/webhooks/1/test';
const response = (status) => ({ ok: status >= 200 && status < 300, status, headers: { get: () => null }, text: async () => '' });
for (const trace of traces()) {
  test(`delivery and acknowledgement: ${trace.join(' -> ')}`, async () => {
    const bodies = [];
    const result = await sendWebhook(endpoint, { content: '@everyone build' }, {
      maxAttempts: 3, baseDelayMs: 0, maxDelayMs: 0, minGapMs: 0,
      fetchImpl: async (_url, init) => {
        const outcome = trace[bodies.length];
        bodies.push(JSON.parse(init.body));
        if (outcome === 'network') throw new Error('offline');
        return response(outcome);
      },
    });
    const end = trace.at(-1);
    const delivered = end === 200 || end === 204;
    assert.deepEqual([bodies.length, result.attempts, result.ok, result.status], [trace.length, trace.length, delivered, end === 'network' ? 0 : end]);
    for (const body of bodies) assert.deepEqual(body, { content: '@everyone build', allowed_mentions: { parse: [] } });
    for (const other of [true, false]) {
      assert.equal(canAdvanceNotificationState({ webhookConfigured: true, hasNormalDiff: true, hasExpDiff: true, normalNotifyOk: result.ok, experimentNotifyOk: other }), delivered && other);
    }
  });
}

for (const count of [2, 10, 40]) {
  test(`concurrent sends: ${count} ordered, no losses after permanent failures`, async () => {
    const seen = [];
    let active = 0, peak = 0;
    const results = await Promise.all(Array.from({ length: count }, (_, i) => sendWebhook(endpoint + '?thread_id=' + i, { content: String(i) }, {
      minGapMs: 0, fetchImpl: async (_url, init) => {
        peak = Math.max(peak, ++active);
        seen.push(JSON.parse(init.body).content);
        await new Promise(resolve => setImmediate(resolve));
        active--;
        return response(i % 3 === 0 ? 403 : 204);
      },
    })));
    assert.equal(peak, 1);
    assert.deepEqual(seen, Array.from({ length: count }, (_, i) => String(i)));
    assert.deepEqual(results.map(r => [r.ok, r.attempts]), seen.map((_, i) => [i % 3 !== 0, 1]));
  });
}

for (const [remote, versionHash, expected] of [['9999', 'bbbbbbb', false], ['10000', 'aaaaaaa', false], ['10000', 'bbbbbbb', true], ['10001', 'aaaaaaa', true], ['10001', 'bbbbbbb', true]]) {
  for (const quoted of [true, false]) for (const suffix of ['', '?v=2', '#cache']) {
    test(`HTML to watcher: ${remote}/${versionHash}, quoted=${quoted}, suffix=${suffix}`, async () => {
      const html = `<script>window.GLOBAL_ENV={"BUILD_NUMBER":${quoted ? JSON.stringify(remote) : remote},"VERSION_HASH":"${versionHash}"}</script><script src="/assets/web.test.js${suffix}"></script><script src="/assets/web.test.js"></script><link rel="stylesheet" href="/assets/core.css${suffix}">`;
      const build = await fetchBuild({ fetch: async () => ({ ok: true, text: async () => html }) });
      assert.equal(build.buildNumber, remote);
      assert.equal(build.versionHash, versionHash);
      assert.deepEqual(build.assets, ['https://canary.discord.com/assets/web.test.js']);
      assert.deepEqual(build.cssAssets, ['https://canary.discord.com/assets/core.css']);
      assert.equal(shouldScrape({ buildNumber: '10000', versionHash: 'aaaaaaa' }, build), expected);
    });
  }
}
