const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs-extra');
const { main, shouldScrape } = require('../src/scrape_watch');

test('stable watcher reads build state once, then refreshes after a scrape', async (t) => {
  let now = 1000, reads = 0, probes = 0, runs = 0;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(global, 'setTimeout', (fn, ms) => { now += ms; queueMicrotask(fn); });
  t.mock.method(fs, 'readJson', async () => {
    reads++;
    return { buildNumber: '1000', versionHash: runs === 1 ? 'aaaaaaa' : 'bbbbbbb' };
  });
  const result = await main({
    tickMs: 5, watchMs: 20, scrape: async () => { runs++; return 0; },
    fetchImpl: async () => ({ ok: true, json: async () => ({ hash: ++probes < 3 ? 'aaaaaaa' : 'bbbbbbb' }) }),
  });
  assert.equal(result.ok, true);
  assert.deepEqual({ probes, runs, reads }, { probes: 4, runs: 2, reads: 2 });
});

test('build number can repair a partial local snapshot with only a hash', () => {
  assert.equal(shouldScrape({ versionHash: 'aaaaaaa' }, { buildNumber: '1000', versionHash: 'aaaaaaa' }), true);
});
