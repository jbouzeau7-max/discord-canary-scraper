'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { extractLocaleStrings, resolveEnUsLocaleUrls } = require('../src/lib/extract');
const good = `JSON.parse('{"qQwWz1":["Hello"]}')`;
for (const [label, content] of Object.entries({
  truncated: `JSON.parse('{"qQwWz1":["False addition"],`,
  malformed: `JSON.parse('{"qQwWz1":["False addition"],}')`,
  mixed: good + `;JSON.parse('{"qQwWz2":["Partial"],}')`,
  unrelated: `const debug={"qQwWz1":["Not a locale export"]};`,
})) test(`locale: reject ${label} without partial keys`, () => {
  const out = { stable: 'baseline' };
  extractLocaleStrings(content, out);
  assert.deepEqual(out, { stable: 'baseline' });
});
test('locale: valid JSON blocks merge atomically', () => {
  const out = {};
  assert.equal(extractLocaleStrings(good + ';' + good.replace('qQwWz1', 'qQwWz2'), out), true);
  assert.deepEqual(out, { qQwWz1: 'Hello', qQwWz2: 'Hello' });
});
test('locale: do not lose a shard when webpack renames its loader or shortens an ID', () => {
  const web = '{4e3:"81405dcb12e2bcfb",123:"0123456789abcdef"};x={"en-US":()=>t.e(4000)};y={"en-US":()=>n.e(123)}';
  assert.deepEqual(resolveEnUsLocaleUrls(web), ['81405dcb12e2bcfb','0123456789abcdef'].map(h => `https://canary.discord.com/assets/${h}.js`));
});
