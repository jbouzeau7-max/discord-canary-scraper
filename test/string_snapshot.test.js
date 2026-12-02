'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { advanceStringSnapshot } = require('../src/index');
const base = Object.fromEntries(Array.from({length: 600}, (_, i) => ['key' + i, 'Text ' + i]));
const keys = x => Object.keys(x).length;
function step(state, current, id) {
  const opts = { known: new Set(Object.keys(state.data)), isCatchUp: true };
  return advanceStringSnapshot(state.data, current, state.pending, state.build, id, opts);
}
const start = { data: base, pending: [], build: '100' };
const partial = Object.fromEntries(Object.entries(base).slice(60));
test('one missing shard and recovery never emit removals or additions', () => {
  const a = step(start, partial, '101');
  assert.equal(keys(a.diff.removed), 0);
  assert.deepEqual(a.data, base);
  const b = step({...a, build:'101'}, base, '102');
  assert.deepEqual(b.diff, {added:{}, modified:{}, removed:{}});
  assert.equal(b.pending.length, 0);
});
test('only distinct builds confirm removals; reappearance is still a real addition', () => {
  const a = step(start, partial, '101');
  const replay = step({...a, build:'101'}, partial, '101');
  assert.equal(keys(replay.diff.removed), 0);
  const b = step({...replay, build:'101'}, partial, '104');
  assert.equal(keys(b.diff.removed), 60);
  assert.deepEqual(b.data, partial);
  const c = step({...b, build:'104'}, base, '105');
  assert.equal(keys(c.diff.added), 60);
});
test('valid edits and new keys still arrive on the first scan', () => {
  const a = step(start, {...partial,key99:'Changed',newKey:'New'}, '101');
  assert.deepEqual(a.diff.added,{newKey:'New'});
  assert.deepEqual(a.diff.modified,{key99:'Changed'});
  assert.equal(keys(a.diff.removed),0);
});
test('below minimum sample does not advance baseline or confirm absences', () => {
  const a = step(start, partial, '101');
  const b = step({...a,build:'101'}, {noise:'bad'}, '102');
  assert.deepEqual(b.data,base);
  assert.deepEqual(b.diff,{added:{},modified:{},removed:{}});
  assert.equal(b.pending.length,0);
});
