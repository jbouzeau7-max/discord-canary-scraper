const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs-extra');
const { main } = require('../src/scrape_watch');

test('ignore retired hash-only probes but accept a numbered reuse of that hash', async (t) => {
  let now = 10000, probes = 0, runs = 0;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(global, 'setTimeout', (fn, ms) => { now += ms; queueMicrotask(fn); });
  t.mock.method(fs, 'readJson', async () => ({ buildNumber: String(999 + runs), versionHash: runs === 2 ? 'bbbbbbb' : 'aaaaaaa' }));
  const calls = [];
  await main({ tickMs: 500, watchMs: 2500,
    scrape: async (reason) => { calls.push(reason); runs++; return 0; },
    fetchImpl: async (url) => url.includes('/app')
      ? { ok: true, text: async () => '{"BUILD_NUMBER":"1002","VERSION_HASH":"aaaaaaa"}' }
      : { ok: true, json: async () => ({ hash: ++probes === 1 ? 'bbbbbbb' : 'aaaaaaa' }) },
  });
  assert.deepEqual(calls, ['startup', 'remote ? bbbbbbb vs local 1000 aaaaaaa', 'remote 1002 aaaaaaa vs local 1001 bbbbbbb']);
});
