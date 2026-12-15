'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');

test('CI installe les dépendances depuis un lockfile déterministe', () => {
  const pkg = JSON.parse(read('package.json'));
  const lock = JSON.parse(read('package-lock.json'));
  assert.equal(lock.lockfileVersion, 3);
  assert.equal(lock.packages[''].version, pkg.version);
  for (const [name, version] of Object.entries(pkg.dependencies)) {
    assert.equal(lock.packages[''].dependencies[name], version, `version verrouillée: ${name}`);
  }
  assert.match(read('.github/workflows/ci.yml'), /npm ci --no-audit --no-fund/);
  assert.match(read('.github/actions/setup/action.yml'), /npm ci --no-audit --no-fund/);
});

test('les contrôles lint, tests et actionlint ne sont pas masqués dans le CI', () => {
  const ci = read('.github/workflows/ci.yml');
  const pkg = JSON.parse(read('package.json'));
  // Zéro tolérance : tout avertissement ESLint doit bloquer le CI.
  assert.match(pkg.scripts.lint, /--max-warnings=0/);
  assert.match(ci, /run: npm run lint/);
  assert.match(ci, /run: npm test/);
  assert.match(ci, /\.\/actionlint -color\s*$/m);
  assert.doesNotMatch(ci, /npm run lint[^\n]*\|\|/);
  assert.doesNotMatch(ci, /npm test[^\n]*\|\|/);
  assert.doesNotMatch(ci, /actionlint -color[^\n]*\|\|/);
});

test('le workflow scrape utilise WEBHOOK_URL si le secret Discord dédié manque', () => {
  const scrape = read('.github/workflows/scrape.yml');
  assert.match(
    scrape,
    /DISCORD_WEBHOOK_URL:\s*\$\{\{\s*secrets\.DISCORD_WEBHOOK_URL\s*\|\|\s*secrets\.WEBHOOK_URL\s*\}\}/,
  );
});

test('scrape : le watcher se relaie lui-même, seulement après un succès', () => {
  const scrape = read('.github/workflows/scrape.yml');
  const relay = scrape.slice(scrape.indexOf('- name: Relay to next watcher'), scrape.indexOf('- name: Commit state'));
  assert.ok(relay.length > 0, 'étape de relais présente');
  assert.match(relay, /if:\s*success\(\)\s*&&\s*env\.WATCH_MODE == '1'/);
  assert.match(relay, /dispatches" -f event_type=trigger-scraping/);
  assert.match(scrape, /WATCH_MODE:.*inputs\.once.*'0'.*'1'/);
  // Le relais doit précéder la fin du job mais pas casser le mode « once ».
  assert.ok(scrape.indexOf('- name: Relay to next watcher') > scrape.indexOf('- name: Scrape'));
});

test('scrape : fenêtre du watcher sous le timeout du job, avec marge', () => {
  const scrape = read('.github/workflows/scrape.yml');
  const watchMs = Number((scrape.match(/SCRAPE_WATCH_MS:\s*"(\d+)"/) || [])[1]);
  const timeoutMin = Number((scrape.match(/timeout-minutes:\s*(\d+)/) || [])[1]);
  assert.ok(watchMs > 0 && timeoutMin > 0);
  // marge ≥ un scrape complet (10 min) + un commit (3 min) après la fin du budget
  assert.ok(timeoutMin * 60000 - watchMs >= 13 * 60000, `${watchMs} ms vs ${timeoutMin} min`);
});
