'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { awaitExpectedBuild } = require('../src/lib/expected_build');

for (const [name, error, expectedTimes] of [
  ['long server cooldown', { retryAfterTooLong: true }, [5]],
  ['cooldown outside polling window', { retryAfterMs: 50 }, [5]],
  ['cooldown inside polling window', { retryAfterMs: 12 }, [5, 17]],
]) {
  test(`expected build respects ${name}`, async (t) => {
    let now = 0;
    t.mock.method(Date, 'now', () => now);
    t.mock.method(global, 'setTimeout', (fn, ms) => { now += ms; queueMicrotask(fn); });
    const calls = [];
    const initial = { buildNumber: '1000' };
    const updated = { buildNumber: '1001' };
    const result = await awaitExpectedBuild(initial, '1001', {
      delayMs: 5, maxWaitMs: 25,
      fetchBuild: async () => {
        calls.push(now);
        if (calls.length === 1) throw Object.assign(new Error('CDN busy'), error);
        return updated;
      },
    });
    assert.deepEqual(calls, expectedTimes);
    assert.equal(now, expectedTimes.at(-1));
    assert.equal(result, expectedTimes.length === 1 ? initial : updated);
  });
}
