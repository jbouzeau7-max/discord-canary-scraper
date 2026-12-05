'use strict';
// Pings de rôles : politique, délais, seuils et détection de texte.
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const m = require('../src/lib/mentions');

const ENV_KEYS = [
  'PING_DISABLE',
  'PING_STATE_DIR',
  'PING_ROLE_QUESTS',
  'PING_ROLE_STR_ADDED',
  'PING_STRINGS_MIN_ADDED',
  'PING_STRINGS_COOLDOWN_H',
  'PING_ROLLOUTS_COOLDOWN_MIN',
  'PING_ROLLOUTS_MIN_DELTA',
];
let saved;
let tmpDir;

beforeEach(() => {
  saved = {};
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  for (const k of ENV_KEYS) delete process.env[k];
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ping-test-'));
  process.env.PING_STATE_DIR = tmpDir;
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('mentions: les identifiants par défaut sont des snowflakes', () => {
  for (const [key, id] of Object.entries(m.DEFAULT_ROLES)) {
    assert.match(id, /^\d{15,25}$/, key);
  }
});

test('roleId: utilise l’identifiant par défaut', () => {
  assert.equal(m.roleId('QUESTS'), m.DEFAULT_ROLES.QUESTS);
});

test('roleId: surcharge par variable d’environnement', () => {
  process.env.PING_ROLE_QUESTS = '123456789012345678';
  assert.equal(m.roleId('QUESTS'), '123456789012345678');
});

test('roleId: surcharge invalide → null (pas de ping sauvage)', () => {
  process.env.PING_ROLE_QUESTS = 'not-an-id';
  assert.equal(m.roleId('QUESTS'), null);
});

test('roleId: clé inconnue → null', () => {
  assert.equal(m.roleId('NOPE'), null);
});

test('policy: expériences sans délai, seuil 1', () => {
  assert.deepEqual(m.policy('EXP_ADDED'), { cooldownMs: 0, minCount: 1 });
});

test('policy: quêtes sans délai', () => {
  assert.equal(m.policy('QUESTS').cooldownMs, 0);
});

test('policy: strings groupées sous build avec seuil 3', () => {
  const p = m.policy('STR_ADDED');
  assert.equal(p.group, 'build');
  assert.equal(p.minCount, 3);
});

test('policy: seuil strings modifiable', () => {
  process.env.PING_STRINGS_MIN_ADDED = '10';
  assert.equal(m.policy('STR_ADDED').minCount, 10);
});

test('policy: routes seuil 1', () => {
  assert.equal(m.policy('ROUTE_REMOVED').minCount, 1);
});

test('policy: déploiements dans leur propre groupe', () => {
  assert.equal(m.policy('ROLLOUTS').group, 'rollouts');
});

test('policy: clé inconnue → null', () => {
  assert.equal(m.policy('X'), null);
});

test('claimPing: PING_DISABLE=1 désactive tout', () => {
  process.env.PING_DISABLE = '1';
  assert.equal(m.claimPing('EXP_ADDED'), null);
});

test('claimPing: rôle inconnu → null', () => {
  assert.equal(m.claimPing('NOPE'), null);
});

test('claimPing: rôle sans délai renvoie l’identifiant', () => {
  assert.equal(m.claimPing('EXP_ADDED'), m.DEFAULT_ROLES.EXP_ADDED);
});

test('claimPing: count sous le seuil → null', () => {
  assert.equal(m.claimPing('STR_ADDED', { count: 2 }), null);
});

test('claimPing: count au seuil → identifiant', () => {
  assert.equal(m.claimPing('STR_ADDED', { count: 3 }), m.DEFAULT_ROLES.STR_ADDED);
});

test('claimPing: significatif=false → null', () => {
  assert.equal(m.claimPing('EXP_ADDED', { significant: false }), null);
});

test('claimPing: délai respecté entre deux pings', () => {
  const now = 1_700_000_000_000;
  assert.ok(m.claimPing('STR_ADDED', { count: 5, now }));
  assert.equal(m.claimPing('STR_ADDED', { count: 5, now: now + 1000 }), null);
});

test('claimPing: après le délai le ping repasse', () => {
  const now = 1_700_000_000_000;
  assert.ok(m.claimPing('STR_ADDED', { count: 5, now }));
  const later = now + 7 * 3600 * 1000;
  assert.ok(m.claimPing('STR_ADDED', { count: 5, now: later }));
});

test('claimPing: les délais par clé sont indépendants', () => {
  const now = 1_700_000_000_000;
  assert.ok(m.claimPing('STR_ADDED', { count: 5, now }));
  assert.ok(m.claimPing('STR_REMOVED', { count: 5, now }));
});

test('claimPing: état corrompu ignoré', () => {
  fs.writeFileSync(path.join(tmpDir, 'ping_state.json'), '{oops');
  assert.ok(m.claimPing('STR_ADDED', { count: 5 }));
});

test('claimPing: état sans clé last toléré', () => {
  fs.writeFileSync(path.join(tmpDir, 'ping_state.json'), '{"foo":1}');
  assert.ok(m.claimPing('STR_ADDED', { count: 5 }));
});

test('claimPing: état valide relu pour le délai', () => {
  const now = 1_700_000_000_000;
  fs.writeFileSync(
    path.join(tmpDir, 'ping_state.json'),
    JSON.stringify({ last: { STR_ADDED: now } }),
  );
  assert.equal(m.claimPing('STR_ADDED', { count: 5, now: now + 1000 }), null);
});

test('stateFile: groupe build dans un fichier dédié', () => {
  assert.ok(m.stateFile('build').endsWith(path.join(tmpDir, 'ping_state.json')));
});

test('stateFile: groupe rollouts dans son propre fichier', () => {
  assert.ok(m.stateFile('rollouts').endsWith(path.join(tmpDir, 'ping_state_rollouts.json')));
});

test('allowedMentions: déduplique et convertit en chaînes', () => {
  assert.deepEqual(m.allowedMentions([1, '1', 2]), { parse: [], roles: ['1', '2'] });
});

test('allowedMentions: filtre les valeurs vides', () => {
  assert.deepEqual(m.allowedMentions([null, '', undefined]), { parse: [] });
});

test('allowedMentions: plafonne à 100 rôles', () => {
  const roles = Array.from({ length: 150 }, (_, i) => String(i));
  assert.equal(m.allowedMentions(roles).roles.length, 100);
});

test('allowedMentions: n’autorise jamais @everyone', () => {
  assert.deepEqual(m.allowedMentions([]), { parse: [] });
});

test('mentionText: format rôle Discord', () => {
  assert.equal(m.mentionText(['1', '2']), '<@&1> <@&2>');
});

test('mentionText: déduplique', () => {
  assert.equal(m.mentionText(['1', '1']), '<@&1>');
});

test('mentionText: liste vide', () => {
  assert.equal(m.mentionText([]), '');
});

test('isSignificantRollout: nouveau rollout toujours significatif', () => {
  assert.equal(m.isSignificantRollout({ kind: 'new' }), true);
});

test('isSignificantRollout: retrait significatif', () => {
  assert.equal(m.isSignificantRollout({ kind: 'removed' }), true);
});

test('isSignificantRollout: variation sous le seuil ignorée', () => {
  assert.equal(m.isSignificantRollout({ kind: 'changed', deltas: [{ delta: 2 }] }), false);
});

test('isSignificantRollout: variation au seuil retenue', () => {
  assert.equal(m.isSignificantRollout({ kind: 'changed', deltas: [{ delta: 5 }] }), true);
});

test('isSignificantRollout: seuil configurable', () => {
  process.env.PING_ROLLOUTS_MIN_DELTA = '20';
  assert.equal(m.isSignificantRollout({ kind: 'changed', deltas: [{ delta: 10 }] }), false);
});

test('isSignificantRollout: delta calculé depuis from/to', () => {
  assert.equal(m.isSignificantRollout({ kind: 'changed', deltas: [{ from: 10, to: 16 }] }), true);
});

test('isSignificantRollout: passage à 100 % significatif', () => {
  assert.equal(m.isSignificantRollout({ kind: 'changed', deltas: [{ from: 99, to: 100 }] }), true);
});

test('isSignificantRollout: passage à 0 % significatif', () => {
  assert.equal(m.isSignificantRollout({ kind: 'changed', deltas: [{ from: 1, to: 0 }] }), true);
});

test('isSignificantRollout: deltaPct direct pris en compte', () => {
  assert.equal(m.isSignificantRollout({ kind: 'changed', deltaPct: 7 }), true);
});

test('isSignificantRollout: appel sans argument ne jette pas', () => {
  assert.equal(m.isSignificantRollout(), false);
});

test('textDeltas: extrait « +12,00 pt »', () => {
  assert.deepEqual(m.textDeltas('variation +12,00 pt'), [{ delta: 12 }]);
});

test('textDeltas: extrait une valeur négative avec signe Unicode', () => {
  assert.deepEqual(m.textDeltas('baisse −3,5 pts'), [{ delta: -3.5 }]);
});

test('textDeltas: plusieurs deltas', () => {
  assert.deepEqual(m.textDeltas('+1 pt et -2 pts'), [{ delta: 1 }, { delta: -2 }]);
});

test('textDeltas: sans unité, aucun résultat', () => {
  assert.deepEqual(m.textDeltas('+12 %'), []);
});

test('textDeltas: texte vide', () => {
  assert.deepEqual(m.textDeltas(''), []);
});

test('autoPingRoles: expériences ajoutées', () => {
  const embeds = [{ title: 'Expériences', fields: [{ name: 'Ajoutées · 12', value: 'x' }] }];
  assert.deepEqual(m.autoPingRoles('experiments', embeds), [m.DEFAULT_ROLES.EXP_ADDED]);
});

test('autoPingRoles: expériences modifiées', () => {
  const embeds = [{ title: 'Expériences', fields: [{ name: 'Modifiées · 3', value: 'x' }] }];
  assert.deepEqual(m.autoPingRoles('experiments', embeds), [m.DEFAULT_ROLES.EXP_MODIFIED]);
});

test('autoPingRoles: expériences supprimées', () => {
  const embeds = [{ title: 'Expériences', fields: [{ name: 'Supprimées · 2', value: 'x' }] }];
  assert.deepEqual(m.autoPingRoles('experiments', embeds), [m.DEFAULT_ROLES.EXP_REMOVED]);
});

test('autoPingRoles: message « suite » jamais pingé', () => {
  const embeds = [{ title: 'Expériences · suite 2', fields: [{ name: 'Ajoutées · 12', value: 'x' }] }];
  assert.deepEqual(m.autoPingRoles('experiments', embeds), []);
});

test('autoPingRoles: libellé sans compte → aucun ping', () => {
  const embeds = [{ title: 'Expériences', fields: [{ name: 'Ajoutées', value: 'x' }] }];
  assert.deepEqual(m.autoPingRoles('experiments', embeds), []);
});

test('autoPingRoles: strings sous le seuil → aucun ping', () => {
  const embeds = [{ title: 'Strings', fields: [{ name: 'Ajoutées · 2', value: 'x' }] }];
  assert.deepEqual(m.autoPingRoles('strings', embeds), []);
});

test('autoPingRoles: strings au-dessus du seuil → ping', () => {
  const embeds = [{ title: 'Strings', fields: [{ name: 'Ajoutées · 4', value: 'x' }] }];
  assert.deepEqual(m.autoPingRoles('strings', embeds), [m.DEFAULT_ROLES.STR_ADDED]);
});

test('autoPingRoles: quête expirée jamais pingée', () => {
  assert.deepEqual(m.autoPingRoles('quests', [{ description: 'Expirée' }]), []);
});

test('autoPingRoles: aperçu de quête jamais pingé', () => {
  assert.deepEqual(m.autoPingRoles('quests', [{ description: 'Aperçu (preview)' }]), []);
});

test('autoPingRoles: nouvelle quête pingée', () => {
  assert.deepEqual(m.autoPingRoles('quests', [{ description: 'Nouvelle quête' }]), [
    m.DEFAULT_ROLES.QUESTS,
  ]);
});

test('autoPingRoles: rollout sans changement notable → aucun ping', () => {
  assert.deepEqual(m.autoPingRoles('apex', [{ description: 'rollout stable +1 pt' }]), []);
});

test('autoPingRoles: nouveau rollout pingé', () => {
  assert.deepEqual(m.autoPingRoles('apex', [{ description: 'Nouveau rollout' }]), [
    m.DEFAULT_ROLES.ROLLOUTS,
  ]);
});

test('autoPingRoles: passage à 100 % détecté dans le texte', () => {
  assert.deepEqual(m.autoPingRoles('userRollouts', [{ description: '→ **100,00 %**' }]), [
    m.DEFAULT_ROLES.ROLLOUTS,
  ]);
});

test('autoPingRoles: identité inconnue → aucun ping', () => {
  assert.deepEqual(m.autoPingRoles('inconnu', [{ description: 'x' }]), []);
});

test('autoPingRoles: entrées nulles ne jettent pas', () => {
  assert.deepEqual(m.autoPingRoles('experiments', null), []);
});
