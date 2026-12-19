'use strict';

/**
 * Régressions des incidents de production du 2026-12-18 :
 *  - checkout en échec (panne GitHub) → l'étape de commit tournait quand même
 *    (« scripts/commit-state.sh: No such file », exit 127) ;
 *  - x-watch : 100 % de runs rouges (secrets mal nommés, twikit absent,
 *    sauvegarde d'un fichier d'état inexistant).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '..', '.github', 'workflows');
const read = (name) => fs.readFileSync(path.join(DIR, name), 'utf8');

/** Découpe grossière des étapes (`      - ` = étape d'un job). */
function steps(source) {
  const out = [];
  let cur = null;
  for (const line of source.split('\n')) {
    if (/^ {6}- /.test(line)) {
      cur = { text: line + '\n' };
      out.push(cur);
    } else if (cur && (/^ {8}/.test(line) || line.trim() === '')) {
      cur.text += line + '\n';
    } else if (cur && /^ {0,5}\S/.test(line)) {
      cur = null;
    }
  }
  for (const s of out) {
    const id = s.text.match(/^\s+id:\s*(\S+)/m);
    const cond = s.text.match(/^\s+if:\s*(.+)$/m);
    s.id = id ? id[1] : null;
    s.if = cond ? cond[1].trim() : null;
  }
  return out;
}

test('une étape de commit d’état ne tourne jamais quand le producteur n’a pas tourné', () => {
  for (const file of fs.readdirSync(DIR).filter((n) => n.endsWith('.yml'))) {
    const source = read(file);
    for (const step of steps(source)) {
      if (!step.text.includes('scripts/commit-state.sh')) continue;
      if (!step.if) continue; // séquentiel : sauté automatiquement si une étape précédente échoue
      assert.notEqual(step.if, 'always()', `${file} : « if: always() » seul relance le commit après un checkout en échec`);
      assert.doesNotMatch(step.if, /outcome != 'cancelled'/, `${file} : une étape sautée (« skipped ») n’est pas « cancelled »`);
      const ids = [...step.if.matchAll(/steps\.([\w-]+)\.outcome/g)].map((m) => m[1]);
      for (const id of ids) {
        assert.ok(steps(source).some((s) => s.id === id), `${file} : condition sur une étape inconnue « ${id} »`);
      }
    }
  }
});

test('x-watch : secrets transmis sous les noms lus par scripts/x_watch.py', () => {
  const wf = read('x-watch.yml');
  const script = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'x_watch.py'), 'utf8');
  for (const name of ['X_WATCH_WEBHOOK_URL', 'TWIKIT_COOKIES_JSON', 'TWIKIT_AUTH_INFO_1', 'TWIKIT_AUTH_INFO_2', 'TWIKIT_PASSWORD']) {
    assert.match(script, new RegExp(`environ\\.get\\("${name}"\\)`), `x_watch.py ne lit plus ${name}`);
    assert.match(wf, new RegExp(`^\\s+${name}: \\$\\{\\{ secrets\\.`, 'm'), `x-watch.yml ne transmet pas ${name}`);
  }
  // Variables que le script n'a jamais lues (ancien workflow).
  assert.doesNotMatch(wf, /^\s+X_BEARER_TOKEN:/m);
  assert.doesNotMatch(wf, /^\s+X_WEBHOOK_URL:/m);
});

test('x-watch : twikit installé avant le script, et seulement si un webhook est configuré', () => {
  const run = steps(read('x-watch.yml')).find((s) => s.id === 'xwatch');
  assert.ok(run, 'étape xwatch introuvable');
  const install = run.text.indexOf('pip install');
  const exec = run.text.indexOf('python3 scripts/x_watch.py');
  const guard = run.text.search(/if \[ -z "\$\{X_WATCH_WEBHOOK_URL\}/);
  assert.ok(install > 0 && exec > install, 'twikit doit être installé avant x_watch.py');
  assert.ok(guard > 0 && guard < install, 'sans webhook : sortie propre avant l’installation');
  assert.match(run.text, /twikit/);
});

test('x-watch : la sauvegarde tolère l’absence du fichier d’état (1er run, x-watch inactif)', () => {
  const save = steps(read('x-watch.yml')).find((s) => s.text.includes('commit-state.sh'));
  assert.ok(save);
  const guard = save.text.indexOf('data/seen_x_posts.json ]');
  assert.ok(guard > 0 && guard < save.text.indexOf('bash scripts/commit-state.sh'), 'garde fichier absent manquante');
});
