'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { main } = require('../src/quests');

test('main utilise uniquement la source publique et retourne le code 1 si elle est vide', async (t) => {
  // Logs coupés : sous `node --test`, une ligne qui commence par un emoji
  // (« 🎮 Récupération… ») juste après un message du runner est mal décodée
  // par le parent (« Unable to deserialize cloned data ») → échec aléatoire.
  for (const level of ['log', 'warn', 'error']) t.mock.method(console, level, () => {});
  let publicCalls = 0;
  let exitCode = 0;
  const result = await main({
    fetchQuestRegions: async () => new Map(),
    fetchPublicQuests: async () => { publicCalls++; return []; },
    setExitCode: (code) => { exitCode = code; },
  });

  // Les assertions après await prouvent que main() retourne normalement au watcher.
  assert.equal(publicCalls, 1);
  assert.equal(exitCode, 1);
  assert.equal(result.reason, 'no-quests');
  assert.equal('fetchOfficialQuests' in require('../src/quests'), false);
});
