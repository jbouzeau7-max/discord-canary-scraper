'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { commitState, COMMIT_RETRYABLE_CODE } = require('../src/rollouts_watch');

const fail = (status) => () => { const e = new Error('exit ' + status); e.status = status; throw e; };

test('rollouts_watch.commitState : code de sortie remonté, budget réseau transmis', () => {
  let env;
  assert.equal(commitState({ exec: (cmd, args, opts) => { env = opts.env; } }), 0);
  assert.equal(env.COMMIT_NETWORK_BUDGET_S, '20');
  assert.equal(commitState({ exec: fail(COMMIT_RETRYABLE_CODE) }), COMMIT_RETRYABLE_CODE);
  assert.equal(commitState({ exec: fail(1) }), 1);
  assert.equal(commitState({ budgetS: 150, exec: (cmd, args, opts) => { env = opts.env; } }), 0);
  assert.equal(env.COMMIT_NETWORK_BUDGET_S, '150');
});
