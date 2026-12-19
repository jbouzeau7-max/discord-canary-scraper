'use strict';

/**
 * Test d'intégration de scripts/commit-state.sh avec de vrais dépôts git temporaires.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'commit-state.sh');

function sh(cwd, cmd, env = {}) {
  return execFileSync('bash', ['-c', cmd], {
    cwd,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', COMMIT_STATE_ALLOW_LOCAL: '1', ...env },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function run(cwd, cmd, env = {}) {
  return spawnSync('bash', ['-c', cmd], {
    cwd,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', COMMIT_STATE_ALLOW_LOCAL: '1', ...env },
    encoding: 'utf8',
  });
}

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'commit-state-'));
  const cfg = 'git config user.name t && git config user.email t@t';
  sh(root, 'git init -q --bare -b main origin.git && git clone -q origin.git a 2>/dev/null');
  const a = path.join(root, 'a');
  sh(a, `${cfg} && mkdir -p data builds/1 && echo '{"v":0}' > data/s.json && echo base > other.txt && echo 1 > builds/1/f && git add . && git commit -qm init && git push -q origin HEAD:main`);
  sh(root, 'git clone -q origin.git b');
  const b = path.join(root, 'b');
  sh(b, cfg);
  return { a, b };
}

test('aucun changement → exit 0 sans commit', () => {
  const { a } = setup();
  const out = sh(a, `${SCRIPT} "noop" data/s.json`);
  assert.match(out, /aucun changement/);
});

test('push simple + suppression dans un dossier', () => {
  const { a, b } = setup();
  sh(a, `echo '{"v":1}' > data/s.json && rm -rf builds/1 && mkdir -p builds/2 && echo 2 > builds/2/f`);
  sh(a, `${SCRIPT} "state" data/s.json builds`);
  sh(b, 'git pull -q');
  assert.equal(fs.readFileSync(path.join(b, 'data/s.json'), 'utf8').trim(), '{"v":1}');
  assert.ok(!fs.existsSync(path.join(b, 'builds/1')));
  assert.ok(fs.existsSync(path.join(b, 'builds/2/f')));
});

test('ne commit que le périmètre demandé et préserve les chemins déjà staged', () => {
  const { a } = setup();
  sh(a, `echo staged > unrelated.txt && git add unrelated.txt && echo '{"v":1}' > data/state.json`);

  const output = sh(a, `${SCRIPT} "state" data/state.json`);
  assert.match(output, /push OK/);
  assert.deepEqual(
    sh(a, 'git diff-tree --no-commit-id --name-only -r HEAD').trim().split('\n'),
    ['data/state.json'],
  );
  assert.deepEqual(
    sh(a, 'git diff --cached HEAD^ --name-only').trim().split('\n'),
    ['unrelated.txt'],
  );
  assert.equal(sh(a, 'git show :unrelated.txt').trim(), 'staged');
});

test('réindexe une écriture tardive dans un fichier du périmètre', () => {
  const { a, b } = setup();
  const hook = path.join(a, '.git', 'hooks', 'pre-commit');
  const marker = path.join(a, '.git', 'late-write-done');
  fs.writeFileSync(hook, `#!/bin/sh\nif [ ! -f "${marker}" ]; then\n  : > "${marker}"\n  printf '{"v":2}\\n' > data/s.json\nfi\n`);
  fs.chmodSync(hook, 0o755);
  sh(a, `echo '{"v":1}' > data/s.json`);

  const output = sh(a, `${SCRIPT} "state" data/s.json`);
  assert.match(output, /push OK/);
  sh(b, 'git pull -q');
  assert.equal(fs.readFileSync(path.join(b, 'data/s.json'), 'utf8').trim(), '{"v":2}');
});

test('autostash permet le rebase si un fichier hors périmètre reste unstaged', () => {
  const { a, b } = setup();
  const hook = path.join(a, '.git', 'hooks', 'pre-commit');
  const marker = path.join(a, '.git', 'late-write-done');
  fs.writeFileSync(hook, `#!/bin/sh\nif [ ! -f "${marker}" ]; then\n  : > "${marker}"\n  echo late > other.txt\nfi\n`);
  fs.chmodSync(hook, 0o755);
  sh(a, `echo '{"v":1}' > data/s.json`);

  const output = sh(a, `${SCRIPT} "state" data/s.json`);
  assert.match(output, /push OK/);
  assert.equal(fs.readFileSync(path.join(a, 'other.txt'), 'utf8').trim(), 'late');
  sh(b, 'git pull -q');
  assert.equal(fs.readFileSync(path.join(b, 'data/s.json'), 'utf8').trim(), '{"v":1}');
  assert.equal(fs.readFileSync(path.join(b, 'other.txt'), 'utf8').trim(), 'base');
});

test('conflit sur le même fichier : échec fermé, état distant conservé', () => {
  const { a, b } = setup();
  const recoveryPatch = path.join(path.dirname(a), 'recovery.patch');
  sh(b, `echo '{"v":"remote"}' > data/s.json && echo remote > other.txt && git commit -qam remote && git push -q`);
  sh(a, `echo '{"v":"local"}' > data/s.json`);
  const result = run(a, `${SCRIPT} "state" data/s.json`, {
    COMMIT_RECOVERY_PATCH: recoveryPatch,
  });
  assert.notEqual(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout + result.stderr, /conflit/i);
  assert.match(result.stdout + result.stderr, /data\/s\.json/);
  assert.ok(fs.existsSync(recoveryPatch), 'le commit local doit laisser un patch récupérable');
  assert.match(fs.readFileSync(recoveryPatch, 'utf8'), /"local"/);
  assert.equal(fs.readFileSync(path.join(a, 'data/s.json'), 'utf8').trim(), '{"v":"local"}');
  assert.equal(fs.readFileSync(path.join(b, 'data/s.json'), 'utf8').trim(), '{"v":"remote"}');
  assert.equal(fs.readFileSync(path.join(b, 'other.txt'), 'utf8').trim(), 'remote');
});

test('conflit avec un chemin dossier : ne supprime jamais un fichier distant ajouté', () => {
  const { a, b } = setup();
  sh(b, `echo '{"v":"remote"}' > data/s.json && echo remote > data/remote.json && git add data && git commit -qm remote && git push -q`);
  sh(a, `echo '{"v":"local"}' > data/s.json && echo local > data/local.json`);
  const result = run(a, `${SCRIPT} "state" data`);
  assert.notEqual(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout + result.stderr, /conflit/i);
  assert.equal(fs.readFileSync(path.join(b, 'data/s.json'), 'utf8').trim(), '{"v":"remote"}');
  assert.equal(fs.readFileSync(path.join(b, 'data/remote.json'), 'utf8').trim(), 'remote');
  assert.ok(!fs.existsSync(path.join(b, 'data/local.json')));
});

test('commit concurrent sur un autre fichier → simple rebase', () => {
  const { a, b } = setup();
  sh(b, `echo remote > other.txt && git commit -qam remote && git push -q`);
  sh(a, `echo '{"v":2}' > data/s.json`);
  sh(a, `${SCRIPT} "state" data/s.json`);
  sh(b, 'git pull -q');
  assert.equal(fs.readFileSync(path.join(b, 'other.txt'), 'utf8').trim(), 'remote');
  assert.equal(fs.readFileSync(path.join(b, 'data/s.json'), 'utf8').trim(), '{"v":2}');
});

test('les workflows n’ignorent pas les échecs de persistance d’état', () => {
  const dir = path.join(__dirname, '..', '.github', 'workflows');
  for (const file of fs.readdirSync(dir).filter((name) => name.endsWith('.yml'))) {
    const source = fs.readFileSync(path.join(dir, file), 'utf8');
    if (!source.includes('scripts/commit-state.sh')) continue;
    assert.ok(!source.includes('COMMIT_SOFT_FAIL'), `${file} ne doit pas masquer un conflit`);
    assert.doesNotMatch(source, /^\s+env:\s*\n\s+run:/m, `${file} ne doit pas contenir un env vide`);
    for (const line of source.split('\n').filter((row) => row.includes('scripts/commit-state.sh'))) {
      assert.ok(!line.includes('|| true'), `${file} ne doit pas ignorer l'échec de commit-state`);
    }
  }
  const scrape = fs.readFileSync(path.join(dir, 'scrape.yml'), 'utf8');
  assert.match(scrape, /COMMIT_RECOVERY_PATCH:/);
  // Version tolérante : dependabot met les actions à jour, l'important est
  // que l'artefact de récupération d'état reste uploadé.
  assert.match(scrape, /actions\/upload-artifact@v\d+/);
  assert.match(scrape, /scrape-state-recovery-\$\{\{ github\.run_id \}\}/);
  assert.match(scrape, /scrape-state-recovery\.patch\*/);
});

test('mode local : conflit sur le JSON demandé → contenu du run courant conservé', () => {
  const { a, b } = setup();
  sh(b, `echo '{"v":"remote","extra":1}' > data/s.json && git commit -qam remote && git push -q`);
  sh(a, `echo '{"v":"local"}' > data/s.json`);
  const result = run(a, `${SCRIPT} "state" data/s.json`, { COMMIT_STATE_CONFLICT: 'local' });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout + result.stderr, /conflit résolu/);
  sh(b, 'git pull -q');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(b, 'data/s.json'), 'utf8')), { v: 'local' });
});

test('mode local : un changement hors périmètre reste hors du commit', () => {
  const { a, b } = setup();
  sh(b, `echo '{"v":"remote"}' > data/s.json && echo remote > other.txt && git commit -qam remote && git push -q`);
  sh(a, `echo '{"v":"local"}' > data/s.json && echo local > other.txt`);
  const result = run(a, `${SCRIPT} "state" data/s.json`, { COMMIT_STATE_CONFLICT: 'local' });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(fs.readFileSync(path.join(b, 'other.txt'), 'utf8').trim(), 'remote');
  sh(b, 'git pull -q');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(b, 'data/s.json'), 'utf8')), { v: 'local' });
  assert.equal(fs.readFileSync(path.join(b, 'other.txt'), 'utf8').trim(), 'remote');
});

test('mode local : conflit sur un fichier non JSON → échec fermé', () => {
  const { a, b } = setup();
  sh(b, `echo remote > data/notes.txt && git add data && git commit -qm remote && git push -q`);
  sh(a, `echo local > data/notes.txt`);
  const result = run(a, `${SCRIPT} "state" data/notes.txt`, { COMMIT_STATE_CONFLICT: 'local' });
  assert.notEqual(result.status, 0, result.stdout + result.stderr);
  assert.equal(fs.readFileSync(path.join(b, 'data/notes.txt'), 'utf8').trim(), 'remote');
});

test('mode local : résolution valable aussi pour un périmètre dossier', () => {
  const { a, b } = setup();
  sh(b, `echo '{"v":"remote"}' > data/s.json && git commit -qam remote && git push -q`);
  sh(a, `echo '{"v":"local"}' > data/s.json && echo local > data/local.json`);
  const result = run(a, `${SCRIPT} "state" data`, { COMMIT_STATE_CONFLICT: 'local' });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  sh(b, 'git pull -q');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(b, 'data/s.json'), 'utf8')), { v: 'local' });
  assert.equal(fs.readFileSync(path.join(b, 'data/local.json'), 'utf8').trim(), 'local');
});

test('mode local : périmètre avec slash final « data/ » résout le conflit', () => {
  const { a, b } = setup();
  sh(b, `echo '{"v":"remote"}' > data/s.json && echo remote > data/remote.json && git add data && git commit -qm remote && git push -q`);
  sh(a, `echo '{"v":"local"}' > data/s.json`);
  const result = run(a, `${SCRIPT} "state" data/`, { COMMIT_STATE_CONFLICT: 'local' });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout + result.stderr, /conflit résolu/);
  sh(b, 'git pull -q');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(b, 'data/s.json'), 'utf8')), { v: 'local' });
  assert.equal(fs.readFileSync(path.join(b, 'data/remote.json'), 'utf8').trim(), 'remote');
});

test('mode par défaut : aucun changement de comportement fail-closed', () => {
  const { a, b } = setup();
  sh(b, `echo '{"v":"remote"}' > data/s.json && git commit -qam remote && git push -q`);
  sh(a, `echo '{"v":"local"}' > data/s.json`);
  const result = run(a, `${SCRIPT} "state" data/s.json`);
  assert.notEqual(result.status, 0, result.stdout + result.stderr);
  assert.doesNotMatch(result.stdout + result.stderr, /conflit résolu/);
});

test('snapshots déclarés : un conflit markdown est résolu en faveur du run courant', () => {
  const { a, b } = setup();
  sh(b, `printf '# etat distant\\n' > data/rapport.md && git add data && git commit -qm remote && git push -q`);
  sh(a, `printf '# etat local\\n' > data/rapport.md`);
  const result = run(a, `${SCRIPT} "state" data/rapport.md`, {
    COMMIT_STATE_CONFLICT: 'local',
    COMMIT_STATE_LOCAL_PATHS: 'data/rapport.md',
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout + result.stderr, /conflit résolu/);
  sh(b, 'git pull -q');
  assert.equal(fs.readFileSync(path.join(b, 'data/rapport.md'), 'utf8').trim(), '# etat local');
});

test('snapshots déclarés : résolution valable dans un périmètre dossier', () => {
  const { a, b } = setup();
  sh(b, `printf 'distant\\n' > data/rapport.md && git add data && git commit -qm remote && git push -q`);
  sh(a, `printf 'local\\n' > data/rapport.md`);
  const result = run(a, `${SCRIPT} "state" data`, {
    COMMIT_STATE_CONFLICT: 'local',
    COMMIT_STATE_LOCAL_PATHS: 'data/rapport.md',
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  sh(b, 'git pull -q');
  assert.equal(fs.readFileSync(path.join(b, 'data/rapport.md'), 'utf8').trim(), 'local');
});

test('snapshots déclarés : liste virgules/espaces et entrées vides tolérées', () => {
  const { a, b } = setup();
  sh(b, `printf 'distant\\n' > data/rapport.md && git add data && git commit -qm remote && git push -q`);
  sh(a, `printf 'local\\n' > data/rapport.md`);
  const result = run(a, `${SCRIPT} "state" data/rapport.md`, {
    COMMIT_STATE_CONFLICT: 'local',
    COMMIT_STATE_LOCAL_PATHS: ' data/autre.md , data/rapport.md ',
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  sh(b, 'git pull -q');
  assert.equal(fs.readFileSync(path.join(b, 'data/rapport.md'), 'utf8').trim(), 'local');
});

test('snapshots déclarés : un markdown NON déclaré reste fail-closed', () => {
  const { a, b } = setup();
  sh(b, `printf 'distant\\n' > data/rapport.md && printf 'distant\\n' > data/autre.md && git add data && git commit -qm remote && git push -q`);
  sh(a, `printf 'local\\n' > data/rapport.md && printf 'local\\n' > data/autre.md`);
  const result = run(a, `${SCRIPT} "state" data`, {
    COMMIT_STATE_CONFLICT: 'local',
    COMMIT_STATE_LOCAL_PATHS: 'data/rapport.md',
  });
  assert.notEqual(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout + result.stderr, /data\/autre\.md/);
  assert.equal(fs.readFileSync(path.join(b, 'data/autre.md'), 'utf8').trim(), 'distant');
});

test('snapshots déclarés : un chemin hors périmètre ne peut pas être résolu', () => {
  const { a, b } = setup();
  sh(b, `printf 'distant\\n' > data/rapport.md && printf 'distant\\n' > other.md && git add . && git commit -qm remote && git push -q`);
  sh(a, `printf 'local\\n' > data/rapport.md && printf 'local\\n' > other.md`);
  const result = run(a, `${SCRIPT} "state" data/rapport.md`, {
    COMMIT_STATE_CONFLICT: 'local',
    COMMIT_STATE_LOCAL_PATHS: 'other.md',
  });
  assert.notEqual(result.status, 0, result.stdout + result.stderr);
  assert.equal(fs.readFileSync(path.join(b, 'other.md'), 'utf8').trim(), 'distant');
});

test('snapshots déclarés : sans COMMIT_STATE_CONFLICT=local, échec fermé inchangé', () => {
  const { a, b } = setup();
  sh(b, `printf 'distant\\n' > data/rapport.md && git add data && git commit -qm remote && git push -q`);
  sh(a, `printf 'local\\n' > data/rapport.md`);
  const result = run(a, `${SCRIPT} "state" data/rapport.md`, {
    COMMIT_STATE_LOCAL_PATHS: 'data/rapport.md',
  });
  assert.notEqual(result.status, 0, result.stdout + result.stderr);
  assert.doesNotMatch(result.stdout + result.stderr, /conflit résolu/);
  assert.equal(fs.readFileSync(path.join(b, 'data/rapport.md'), 'utf8').trim(), 'distant');
});

test('snapshots déclarés : un JSON déclaré reste résolu et un autre JSON aussi', () => {
  const { a, b } = setup();
  sh(b, `printf '{"v":"remote"}' > data/rapport.json && git add data && git commit -qm remote && git push -q`);
  sh(a, `printf '{"v":"local"}' > data/rapport.json`);
  const result = run(a, `${SCRIPT} "state" data/rapport.json`, {
    COMMIT_STATE_CONFLICT: 'local',
    COMMIT_STATE_LOCAL_PATHS: 'data/rapport.json',
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  sh(b, 'git pull -q');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(b, 'data/rapport.json'), 'utf8')), { v: 'local' });
});

test('snapshots déclarés : résolution répétée de deux conflits hétérogènes', () => {
  const { a, b } = setup();
  sh(b, `printf '{"v":"remote"}' > data/s.json && printf 'distant\\n' > data/rapport.md && git add data && git commit -qm remote && git push -q`);
  sh(a, `printf '{"v":"local"}' > data/s.json && printf 'local\\n' > data/rapport.md`);
  const result = run(a, `${SCRIPT} "state" data/s.json data/rapport.md`, {
    COMMIT_STATE_CONFLICT: 'local',
    COMMIT_STATE_LOCAL_PATHS: 'data/rapport.md',
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  sh(b, 'git pull -q');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(b, 'data/s.json'), 'utf8')), { v: 'local' });
  assert.equal(fs.readFileSync(path.join(b, 'data/rapport.md'), 'utf8').trim(), 'local');
});

test('le workflow rollouts déclare son rapport markdown comme snapshot généré', () => {
  const dir = path.join(__dirname, '..', '.github', 'workflows');
  const source = fs.readFileSync(path.join(dir, 'rollouts.yml'), 'utf8');
  assert.match(source, /COMMIT_STATE_CONFLICT:\s*local/);
  assert.match(source, /COMMIT_STATE_LOCAL_PATHS:\s*data\/gist_user_rollouts\.md/);
  // Le fichier déclaré doit bien être produit par le workflow.
  const fast = fs.readFileSync(path.join(__dirname, '..', 'src', 'rollouts_fast.js'), 'utf8');
  assert.match(fast, /'data\/gist_user_rollouts\.md'/);
});

test('fetch impossible : échec explicite, patch de récupération et aucun push', () => {
  const { a } = setup();
  const recoveryPatch = path.join(path.dirname(a), 'fetch-recovery.patch');
  sh(a, 'git remote set-url origin /nonexistent/repo.git');
  sh(a, `echo '{"v":"offline"}' > data/s.json`);
  const result = run(a, `${SCRIPT} "state" data/s.json`, {
    COMMIT_RECOVERY_PATCH: recoveryPatch,
    COMMIT_MAX_ATTEMPTS: '1',
    COMMIT_NETWORK_BUDGET_S: '0',
  });
  // 75 = GitHub injoignable : l'appelant (watcher) sait qu'un nouvel essai est sûr.
  assert.equal(result.status, 75, result.stdout + result.stderr);
  assert.match(result.stdout + result.stderr, /fetch/i);
  assert.match(result.stdout + result.stderr, /aucun push/);
  assert.ok(fs.existsSync(recoveryPatch), 'le patch doit rester récupérable');
  assert.match(fs.readFileSync(recoveryPatch, 'utf8'), /offline/);
});

test('hors GitHub Actions sans autorisation explicite : ni commit ni push', () => {
  const { a, b } = setup();
  const head = sh(a, 'git rev-parse HEAD').trim();
  sh(a, `echo '{"v":"offline"}' > data/s.json`);
  const out = sh(a, `${SCRIPT} "state" data/s.json`, { GITHUB_ACTIONS: '', COMMIT_STATE_ALLOW_LOCAL: '' });
  assert.match(out, /hors GitHub Actions/);
  assert.equal(sh(a, 'git rev-parse HEAD').trim(), head, 'aucun commit local');
  sh(b, 'git pull -q');
  assert.equal(fs.readFileSync(path.join(b, 'data/s.json'), 'utf8').trim(), '{"v":0}', 'origin intact');
});

test('dans GitHub Actions (GITHUB_ACTIONS=true) : push autorisé sans variable locale', () => {
  const { a, b } = setup();
  sh(a, `echo '{"v":"ci"}' > data/s.json`);
  const out = sh(a, `${SCRIPT} "state" data/s.json`, { GITHUB_ACTIONS: 'true', COMMIT_STATE_ALLOW_LOCAL: '' });
  assert.match(out, /push OK/);
  sh(b, 'git pull -q');
  assert.equal(fs.readFileSync(path.join(b, 'data/s.json'), 'utf8').trim(), '{"v":"ci"}');
});

test('autostash en conflit (fichier hors périmètre modifié localement ET sur origin) : aucun marqueur, contenu local conservé', () => {
  const { a, b } = setup();
  sh(a, `echo '{"o":0}' > data/other.json && git add data/other.json && git commit -qm other && git push -q origin HEAD:main`);
  sh(b, 'git pull -q');
  sh(b, `echo '{"o":"remote"}' > data/other.json && git commit -qam remote && git push -q`);
  sh(a, `echo '{"v":1}' > data/s.json && echo '{"o":"local"}' > data/other.json`);
  const stashBefore = sh(a, 'git stash list');
  const out = sh(a, `${SCRIPT} "state" data/s.json`);
  assert.match(out, /push OK/);
  const other = fs.readFileSync(path.join(a, 'data/other.json'), 'utf8');
  assert.doesNotMatch(other, /<<<<<<<|>>>>>>>|=======/, 'pas de marqueur de conflit dans un JSON');
  assert.equal(other.trim(), '{"o":"local"}');
  assert.doesNotThrow(() => JSON.parse(other));
  assert.equal(sh(a, 'git stash list'), stashBefore, 'aucun stash orphelin');
  sh(b, 'git pull -q');
  assert.equal(fs.readFileSync(path.join(b, 'data/s.json'), 'utf8').trim(), '{"v":1}');
  assert.equal(fs.readFileSync(path.join(b, 'data/other.json'), 'utf8').trim(), '{"o":"remote"}', 'origin non écrasé');
});

test('autostash sans conflit : modifications locales hors périmètre réappliquées, stash utilisateur intact', () => {
  const { a, b } = setup();
  sh(a, `echo keep > user.txt && git add user.txt && git commit -qm u && git push -q origin HEAD:main && echo stashed > user.txt && git stash -q`);
  sh(b, `git pull -q && echo remote > other.txt && git commit -qam remote && git push -q`);
  sh(a, `echo '{"v":2}' > data/s.json && echo '1-local' > builds/1/f`);
  const out = sh(a, `${SCRIPT} "state" data/s.json`);
  assert.match(out, /push OK/);
  assert.doesNotMatch(out, /contenu local restauré/);
  assert.equal(fs.readFileSync(path.join(a, 'builds/1/f'), 'utf8').trim(), '1-local');
  assert.equal(fs.readFileSync(path.join(a, 'other.txt'), 'utf8').trim(), 'remote');
  assert.equal(sh(a, 'git stash list').trim().split('\n').length, 1, 'le stash de l\'utilisateur reste');
});

// ── Résilience réseau (panne GitHub du 2026-12-18) ──────────────────────────

test('échec réseau puis reprise : le commit local en attente est poussé même sans nouveau changement', () => {
  const { a, b } = setup();
  sh(a, 'git remote set-url origin /nonexistent/repo.git');
  sh(a, `echo '{"v":"pending"}' > data/s.json`);
  const failed = run(a, `${SCRIPT} "state" data/s.json`, { COMMIT_NETWORK_BUDGET_S: '0' });
  assert.equal(failed.status, 75, failed.stdout + failed.stderr);

  sh(a, `git remote set-url origin ${path.join(path.dirname(a), 'origin.git')}`);
  const retry = run(a, `${SCRIPT} "state" data/s.json`);
  assert.equal(retry.status, 0, retry.stdout + retry.stderr);
  assert.match(retry.stdout, /en attente de push/);
  assert.match(retry.stdout, /push OK/);
  sh(b, 'git pull -q');
  assert.equal(fs.readFileSync(path.join(b, 'data/s.json'), 'utf8').trim(), '{"v":"pending"}');
});

test('sans commit en attente ni changement : toujours « aucun changement », aucun push', () => {
  const { a, b } = setup();
  const before = sh(b, 'git ls-remote origin refs/heads/main').split('\t')[0];
  const out = sh(a, `${SCRIPT} "noop" data/s.json`);
  assert.match(out, /aucun changement/);
  assert.equal(sh(b, 'git ls-remote origin refs/heads/main').split('\t')[0], before);
});

test('budget réseau : GitHub revient pendant les réessais → push OK sans perte', () => {
  const { a, b } = setup();
  const origin = path.join(path.dirname(a), 'origin.git');
  const offline = origin + '.off';
  fs.renameSync(origin, offline);
  sh(a, `echo '{"v":"after-outage"}' > data/s.json`);
  // Le dépôt distant « revient » ~1 s après le début (2e essai à t≈2 s).
  const result = run(a, `(sleep 1 && mv "${offline}" "${origin}") & ${SCRIPT} "state" data/s.json; status=$?; wait; exit $status`, {
    COMMIT_NETWORK_BUDGET_S: '30',
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /GitHub injoignable \(essai 1\)/);
  assert.match(result.stdout, /fetch rétabli/);
  assert.match(result.stdout, /push OK/);
  sh(b, 'git pull -q');
  assert.equal(fs.readFileSync(path.join(b, 'data/s.json'), 'utf8').trim(), '{"v":"after-outage"}');
});

test('fetch figé : coupé par COMMIT_GIT_TIMEOUT_S au lieu de bloquer le watcher', () => {
  const { a } = setup();
  const shimDir = fs.mkdtempSync(path.join(os.tmpdir(), 'git-shim-'));
  const realGit = execFileSync('bash', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  // Shim : `git ... fetch ...` ne répond jamais (connexion figée), le reste passe.
  fs.writeFileSync(path.join(shimDir, 'git'), `#!/bin/bash\nfor arg in "$@"; do [ "$arg" = fetch ] && exec sleep 60; done\nexec "${realGit}" "$@"\n`);
  fs.chmodSync(path.join(shimDir, 'git'), 0o755);
  sh(a, `echo '{"v":"hung"}' > data/s.json`);
  const t0 = Date.now();
  const result = run(a, `${SCRIPT} "state" data/s.json`, {
    PATH: `${shimDir}:${process.env.PATH}`,
    COMMIT_NETWORK_BUDGET_S: '0',
    COMMIT_GIT_TIMEOUT_S: '2',
    COMMIT_RECOVERY_PATCH: path.join(path.dirname(a), 'hung.patch'),
  });
  const elapsed = Date.now() - t0;
  assert.equal(result.status, 75, result.stdout + result.stderr);
  assert.ok(elapsed < 15000, `fetch figé non coupé (${elapsed} ms)`);
  assert.match(fs.readFileSync(path.join(path.dirname(a), 'hung.patch'), 'utf8'), /hung/);
});

test('patch de récupération : contient TOUS les commits locaux non poussés', () => {
  const { a } = setup();
  const recoveryPatch = path.join(path.dirname(a), 'multi.patch');
  const env = { COMMIT_NETWORK_BUDGET_S: '0', COMMIT_RECOVERY_PATCH: recoveryPatch };
  sh(a, 'git remote set-url origin /nonexistent/repo.git');
  sh(a, `echo '{"v":"first"}' > data/s.json`);
  assert.equal(run(a, `${SCRIPT} "state one" data/s.json`, env).status, 75);
  sh(a, `echo '{"v":"second"}' > data/s.json && echo extra > data/t.json`);
  assert.equal(run(a, `${SCRIPT} "state two" data`, env).status, 75);
  const patch = fs.readFileSync(recoveryPatch, 'utf8');
  assert.match(patch, /state one/);
  assert.match(patch, /state two/);
  assert.match(patch, /"first"/);
  assert.match(patch, /extra/);
});

test('reprise après échec : un nouveau changement crée son propre commit (pas d’amend du précédent)', () => {
  const { a, b } = setup();
  sh(a, 'git remote set-url origin /nonexistent/repo.git');
  sh(a, `echo '{"v":1}' > data/s.json`);
  assert.equal(run(a, `${SCRIPT} "state one" data/s.json`, { COMMIT_NETWORK_BUDGET_S: '0' }).status, 75);
  sh(a, `git remote set-url origin ${path.join(path.dirname(a), 'origin.git')}`);
  sh(a, `echo '{"v":2}' > data/s.json`);
  const out = sh(a, `${SCRIPT} "state two" data/s.json`);
  assert.match(out, /push OK/);
  sh(b, 'git pull -q');
  assert.equal(fs.readFileSync(path.join(b, 'data/s.json'), 'utf8').trim(), '{"v":2}');
  const subjects = sh(b, 'git log --format=%s -3').trim().split('\n');
  assert.deepEqual(subjects.slice(0, 2), ['state two', 'state one']);
});

test('COMMIT_STATE_PUSH_ONLY : pousse les commits en attente sans committer le working tree', () => {
  const { a, b } = setup();
  sh(a, 'git remote set-url origin /nonexistent/repo.git');
  sh(a, `echo '{"v":"notified"}' > data/s.json`);
  assert.equal(run(a, `${SCRIPT} "state ok" data/s.json`, { COMMIT_NETWORK_BUDGET_S: '0' }).status, 75);
  sh(a, `git remote set-url origin ${path.join(path.dirname(a), 'origin.git')}`);
  // Scrape suivant en échec : état à moitié promu qui ne doit PAS partir.
  sh(a, `echo '{"v":"half-promoted"}' > data/s.json`);
  const out = sh(a, `${SCRIPT} "flush" data/`, { COMMIT_STATE_PUSH_ONLY: '1' });
  assert.match(out, /push OK/);
  sh(b, 'git pull -q');
  assert.equal(fs.readFileSync(path.join(b, 'data/s.json'), 'utf8').trim(), '{"v":"notified"}');
  assert.equal(fs.readFileSync(path.join(a, 'data/s.json'), 'utf8').trim(), '{"v":"half-promoted"}');
});

test('COMMIT_STATE_PUSH_ONLY sans commit en attente : rien à pousser, exit 0', () => {
  const { a } = setup();
  sh(a, `echo '{"v":"dirty"}' > data/s.json`);
  const result = run(a, `${SCRIPT} "flush" data/`, { COMMIT_STATE_PUSH_ONLY: '1' });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /rien à pousser/);
  assert.equal(sh(a, 'git log --format=%s -1').trim(), 'init');
});
