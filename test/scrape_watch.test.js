const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { shouldScrape, isRetryableScrapeCode, probeVersionHash, probeHtml, main, scrapeOnce } = require('../src/scrape_watch');

const res = (body, ok = true) => ({ ok, json: async () => JSON.parse(body), text: async () => body });

describe('scrape_watch', () => {
  test('code 2 est rejouable, les erreurs d’exécution ne le sont pas', () => {
    assert.equal(isRetryableScrapeCode(2), true);
    assert.equal(isRetryableScrapeCode(1), false);
    assert.equal(isRetryableScrapeCode(0), false);
  });

  test('shouldScrape: hash changé → oui', () => {
    assert.equal(shouldScrape({ versionHash: 'aaa1111', buildNumber: '100' }, { versionHash: 'bbb2222' }), true);
  });
  test('shouldScrape: identique → non', () => {
    assert.equal(shouldScrape({ versionHash: 'aaa1111', buildNumber: '100' }, { versionHash: 'aaa1111' }), false);
    assert.equal(shouldScrape({ versionHash: 'aaa1111' }, null), false);
  });
  test('shouldScrape: build plus récent seulement', () => {
    assert.equal(shouldScrape({ buildNumber: '100' }, { buildNumber: '101' }), true);
    assert.equal(shouldScrape({ buildNumber: '100' }, { buildNumber: '99' }), false);
  });
  test('shouldScrape: pas d’état local → oui', () => {
    assert.equal(shouldScrape({}, { versionHash: 'abcdef1' }), true);
  });
  test('probeVersionHash parse + erreurs', async () => {
    assert.equal(await probeVersionHash(async () => res('{"hash":"b205f700c2d6","required":false}')), 'b205f700c2d6');
    assert.equal(await probeVersionHash(async () => res('{}', false)), null);
    assert.equal(await probeVersionHash(async () => { throw new Error('net'); }), null);
    assert.equal(await probeVersionHash(async () => res('{"hash":"<x>"}')), null);
  });
  test('probeHtml extrait BUILD_NUMBER', async () => {
    const html = '<script>window.GLOBAL_ENV = {"BUILD_NUMBER":"673959","VERSION_HASH":"b205f700"};</script>';
    const r = await probeHtml(async () => res(html));
    assert.equal(r && r.buildNumber, '673959');
  });
  test('main: scrape au démarrage puis sur changement uniquement', async () => {
    process.env.SCRAPE_WATCH_COMMIT = '0';
    const calls = [];
    let n = 0;
    const fetchImpl = async () => res(JSON.stringify({ hash: n++ < 2 ? '0000000' : 'fffffff1' }));
    await main({
      fetchImpl,
      scrape: async (r) => { calls.push(r); return 0; },
      watchMs: 1200,
      tickMs: 250,
    });
    assert.equal(calls[0], 'startup');
    assert.ok(calls.length >= 2 && /remote/.test(calls[1]), JSON.stringify(calls));
  });

  test('scrapeOnce : échec enfant → aucun commit', async () => {
    const calls = [];
    const code = await scrapeOnce('test failure', {
      waitForCommit: async () => {},
      runScrape: async () => 1,
      commitState: () => calls.push('commit'),
    });
    assert.equal(code, 1);
    assert.deepEqual(calls, []);
  });

  test('scrapeOnce : succès enfant → commit planifié', async () => {
    const calls = [];
    const code = await scrapeOnce('test success', {
      waitForCommit: async () => {},
      runScrape: async () => 0,
      commitState: () => calls.push('commit'),
    });
    assert.equal(code, 0);
    assert.deepEqual(calls, ['commit']);
  });

  test('main : échec au démarrage arrête le watcher avant les sondes', async () => {
    let probes = 0;
    const result = await main({
      fetchImpl: async () => { probes++; return res('{"hash":"new"}'); },
      scrape: async () => 1,
      watchMs: 500,
      tickMs: 10,
    });
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'startup-scrape-failed');
    assert.equal(probes, 0);
  });

  test('main : échec de notification au démarrage rejoué sans arrêter le watcher', async () => {
    let probes = 0;
    let scrapes = 0;
    const result = await main({
      fetchImpl: async () => { probes++; return res('{"hash":"abcdef1"}'); },
      scrape: async () => { scrapes++; return scrapes === 1 ? 2 : 0; },
      watchMs: 500,
      tickMs: 250,
    });
    assert.equal(result.ok, true);
    assert.ok(probes > 0);
    assert.ok(scrapes >= 2);
  });
});

// ── Panne GitHub : l'état non poussé ne doit plus être perdu (2026-12-18) ────
describe('scrape_watch — push en attente (GitHub injoignable)', () => {
  const { commitState, COMMIT_RETRYABLE_CODE } = require('../src/scrape_watch');
  // Sonde Canary muette : aucun nouveau scrape, seul le push en attente compte.
  const noRemote = async () => res('{}', false);

  test('code 75 : le watcher continue, retente dès que GitHub répond, et finit OK', async () => {
    const commits = [];
    let probes = 0;
    const result = await main({
      fetchImpl: noRemote,
      scrape: async () => { commitState(); return 0; },
      commit: async (opts) => { commits.push(opts); return commits.length === 1 ? COMMIT_RETRYABLE_CODE : 0; },
      probeRemote: async () => { probes++; return true; },
      commitRetryMs: 20,
      watchMs: 400,
      tickMs: 25,
    });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(commits.length, 2, JSON.stringify(commits));
    assert.ok(probes >= 1);
    assert.equal(commits[1].pushOnly, false);
  });

  test('GitHub muet pendant la boucle : aucun essai inutile, push final en fin de fenêtre', async () => {
    const commits = [];
    const result = await main({
      fetchImpl: noRemote,
      scrape: async () => { commitState(); return 0; },
      commit: async (opts) => { commits.push(opts); return commits.length === 1 ? COMMIT_RETRYABLE_CODE : 0; },
      probeRemote: async () => false,
      commitRetryMs: 20,
      watchMs: 300,
      tickMs: 25,
    });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(commits.length, 2, 'sonde négative → pas de commit-state voué à l’échec');
    assert.ok(commits[1].budgetS > commits[0].budgetS, 'le push final a un budget réseau plus long');
  });

  test('GitHub injoignable jusqu’au bout : job en échec (patch de récupération uploadé)', async () => {
    const result = await main({
      fetchImpl: noRemote,
      scrape: async () => { commitState(); return 0; },
      commit: async () => COMMIT_RETRYABLE_CODE,
      probeRemote: async () => false,
      commitRetryMs: 20,
      watchMs: 150,
      tickMs: 25,
    });
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'state-push-pending');
  });

  test('les scrapes continuent pendant la panne (aucune notification retardée)', async () => {
    let scrapes = 0;
    let n = 0;
    const result = await main({
      // Nouveau hash à chaque sonde → un scrape par tick possible.
      fetchImpl: async () => res(JSON.stringify({ hash: (0x1000000 + n++).toString(16) })),
      scrape: async () => { scrapes++; commitState(); return 0; },
      commit: async () => COMMIT_RETRYABLE_CODE,
      probeRemote: async () => false,
      commitRetryMs: 20,
      watchMs: 600,
      tickMs: 25,
    });
    assert.equal(result.reason, 'state-push-pending');
    assert.ok(scrapes >= 3, `scrapes bloqués par la panne (${scrapes})`);
  });

  test('échec non réseau (conflit) : arrêt du runner comme avant', async () => {
    let n = 0;
    const result = await main({
      fetchImpl: async () => res(JSON.stringify({ hash: (0x2000000 + n++).toString(16) })),
      scrape: async () => { commitState(); return 0; },
      commit: async () => 1,
      probeRemote: async () => true,
      commitRetryMs: 20,
      watchMs: 2000,
      tickMs: 25,
    });
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'commit-failed');
    assert.equal(result.code, 1);
  });

  test('scrape en échec avec un push en attente : flush des commits existants seulement', async () => {
    const commits = [];
    let scrapes = 0;
    let n = 0;
    const result = await main({
      fetchImpl: async () => res(JSON.stringify({ hash: (0x3000000 + n++).toString(16) })),
      scrape: async () => {
        scrapes++;
        if (scrapes >= 2) return 1; // publication à moitié promue
        commitState();
        return 0;
      },
      commit: async (opts) => { commits.push(opts); return commits.length === 1 ? COMMIT_RETRYABLE_CODE : 0; },
      probeRemote: async () => false,
      commitRetryMs: 60000,
      watchMs: 2000,
      tickMs: 25,
    });
    assert.equal(result.reason, 'remote-scrape-failed');
    assert.equal(commits.length, 2);
    assert.equal(commits[1].pushOnly, true, 'jamais de commit de l’état à moitié promu');
  });
});
