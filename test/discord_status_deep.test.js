'use strict';

/**
 * Statut Discord (discordstatus.com) — parsing, diff d'état, cartes V2,
 * replis d'envoi et boucle de veille.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const status = require('../src/discord_status');
const {
  INDICATORS,
  parseSummary,
  diffState,
  stateFromSummary,
  normalizeState,
  emptyState,
  buildCard,
  postEvent,
  runOnce,
  indicatorOf,
  impactOf,
  componentStatusOf,
} = status;

const T0 = '2026-12-06T10:00:00.000Z';
const T1 = '2026-12-06T10:05:00.000Z';

function fixture(overrides = {}) {
  return {
    page: { id: 'p', name: 'Discord Status' },
    status: { indicator: 'none', description: 'All Systems Operational' },
    components: [
      { id: 'api', name: 'API', status: 'operational', position: 1, showcase: true, group_id: null, group: false },
      { id: 'gateway', name: 'Gateway', status: 'operational', position: 2, showcase: true, group_id: null, group: false },
      { id: 'voice', name: 'Voice', status: 'operational', position: 3, showcase: false, group: true, group_id: null },
      { id: 'atlanta', name: 'Atlanta', status: 'operational', position: 1, showcase: false, group: false, group_id: 'voice' },
    ],
    incidents: [],
    scheduled_maintenances: [],
    ...overrides,
  };
}

function incident(overrides = {}) {
  return {
    id: 'inc1',
    name: 'Issues detected',
    status: 'investigating',
    impact: 'major',
    shortlink: 'https://stspg.io/abc',
    started_at: T0,
    updated_at: T1,
    incident_updates: [
      { id: 'u1', status: 'investigating', body: 'We are investigating.', created_at: T0 },
      { id: 'u2', status: 'monitoring', body: 'A fix has been implemented.', created_at: T1 },
    ],
    components: [{ code: 'api', name: 'API', old_status: 'operational', new_status: 'partial_outage' }],
    ...overrides,
  };
}

// — Parsing —

test('parseSummary : champs absents, null ou JSON vide', () => {
  for (const raw of [null, undefined, {}, [], 'x']) {
    const s = parseSummary(raw);
    assert.equal(s.indicator, 'none');
    assert.equal(s.components.length, 0);
    assert.equal(s.incidents.length, 0);
    assert.equal(s.maintenances.length, 0);
    assert.ok(s.description);
  }
});

test('parseSummary : indicateur inconnu ramené à « none »', () => {
  assert.equal(parseSummary({ status: { indicator: 'weird' } }).indicator, 'none');
  assert.equal(parseSummary({ status: { indicator: 'major' } }).indicator, 'major');
});

test('parseSummary : description de repli selon l’indicateur', () => {
  assert.match(parseSummary({ status: { indicator: 'minor', description: '' } }).description, /mineure/i);
});

test('parseSummary : les groupes de composants sont ignorés', () => {
  const s = parseSummary(fixture());
  assert.deepEqual(s.components.map((c) => c.id), ['api', 'atlanta', 'gateway']);
});

test('parseSummary : composants triés par position puis nom', () => {
  const raw = fixture();
  raw.components = [
    { id: 'b', name: 'Bravo', status: 'operational', position: 2, group: false },
    { id: 'a', name: 'Alpha', status: 'operational', position: 2, group: false },
    { id: 'c', name: 'Charlie', status: 'operational', position: 1, group: false },
  ];
  assert.deepEqual(parseSummary(raw).components.map((c) => c.id), ['c', 'a', 'b']);
});

test('parseSummary : composant sans id ou sans nom ignoré', () => {
  const raw = fixture({ components: [{ id: '', name: 'X' }, { id: 'x', name: '  ' }, { id: 'ok', name: 'OK', group: false }] });
  assert.deepEqual(parseSummary(raw).components.map((c) => c.id), ['ok']);
});

test('parseSummary : état de composant inconnu → operational', () => {
  const raw = fixture({ components: [{ id: 'x', name: 'X', status: 'exploded', group: false }] });
  assert.equal(parseSummary(raw).components[0].status, 'operational');
});

test('parseSummary : nom et description nettoyés (espaces multiples)', () => {
  const raw = fixture({ status: { indicator: 'none', description: '  All   Systems\nOperational ' } });
  assert.equal(parseSummary(raw).description, 'All Systems Operational');
});

test('parseSummary : incidents triés du plus récent au plus ancien', () => {
  const raw = fixture({
    incidents: [
      incident({ id: 'old', started_at: '2026-12-01T00:00:00Z' }),
      incident({ id: 'new', started_at: T1 }),
    ],
  });
  assert.deepEqual(parseSummary(raw).incidents.map((i) => i.id), ['new', 'old']);
});

test('parseSummary : mises à jour triées de la plus récente à la plus ancienne', () => {
  const s = parseSummary(fixture({ incidents: [incident()] }));
  assert.deepEqual(s.incidents[0].updates.map((u) => u.id), ['u2', 'u1']);
});

test('parseSummary : impact inconnu → none, shortlink invalide → null', () => {
  const raw = fixture({ incidents: [incident({ impact: 'apocalypse', shortlink: 'javascript:x' })] });
  const inc = parseSummary(raw).incidents[0];
  assert.equal(inc.impact, 'none');
  assert.equal(inc.shortlink, null);
});

test('parseSummary : incident sans id ou nom ignoré', () => {
  const raw = fixture({ incidents: [{ id: '', name: 'X' }, { id: 'x', name: '' }] });
  assert.equal(parseSummary(raw).incidents.length, 0);
});

test('parseSummary : corps de mise à jour tronqué proprement', () => {
  const raw = fixture({ incidents: [incident({ incident_updates: [{ id: 'u', status: 'investigating', body: 'mot '.repeat(600), created_at: T0 }] })] });
  const body = parseSummary(raw).incidents[0].updates[0].body;
  assert.ok(body.length <= 601);
  assert.ok(body.endsWith('…'));
});

test('parseSummary : composants concernés nommés et plafonnés', () => {
  const raw = fixture({ incidents: [incident({ components: Array.from({ length: 30 }, (_, i) => ({ name: 'C' + i })) })] });
  const inc = parseSummary(raw).incidents[0];
  assert.equal(inc.components.length, 12);
  assert.equal(inc.components[0], 'C0');
});

test('parseSummary : maintenances triées par date de début', () => {
  const mk = (id, at) => ({ id, name: id, status: 'scheduled', scheduled_for: at, scheduled_until: at });
  const raw = fixture({ scheduled_maintenances: [mk('b', '2026-12-10T00:00:00Z'), mk('a', '2026-12-08T00:00:00Z')] });
  assert.deepEqual(parseSummary(raw).maintenances.map((m) => m.id), ['a', 'b']);
});

test('parseSummary : maintenance sans nom ignorée', () => {
  const raw = fixture({ scheduled_maintenances: [{ id: 'm', name: '' }] });
  assert.equal(parseSummary(raw).maintenances.length, 0);
});

// — État —

test('emptyState / normalizeState : valeurs par défaut stables', () => {
  const e = emptyState();
  assert.equal(e.seeded, false);
  assert.equal(e.indicator, null);
  assert.deepEqual(e.seen, []);
  const n = normalizeState(null);
  assert.deepEqual(n, e);
});

test('normalizeState : types incohérents corrigés', () => {
  const n = normalizeState({ seeded: 'oui', indicator: 42, components: [], incidents: null, seen: ['a', 3, 'b'] });
  assert.equal(n.seeded, false);
  assert.equal(n.indicator, null);
  assert.deepEqual(n.components, {});
  assert.deepEqual(n.seen, ['a', 'b']);
});

test('stateFromSummary : indexe composants, incidents et maintenances', () => {
  const raw = fixture({ incidents: [incident()], scheduled_maintenances: [{ id: 'm', name: 'M', status: 'scheduled', scheduled_for: T0 }] });
  const s = stateFromSummary(parseSummary(raw), emptyState());
  assert.equal(s.indicator, 'none');
  assert.equal(s.components.api.status, 'operational');
  assert.equal(s.components.voice, undefined);
  assert.equal(s.incidents.inc1.status, 'investigating');
  assert.deepEqual(s.incidents.inc1.updateIds, ['u2', 'u1']);
  assert.equal(s.maintenances.m.status, 'scheduled');
});

test('stateFromSummary : plafonne les mises à jour mémorisées', () => {
  const updates = Array.from({ length: 30 }, (_, i) => ({ id: 'u' + i, body: 'x', status: 'investigating', created_at: T0 }));
  const s = stateFromSummary(parseSummary(fixture({ incidents: [incident({ incident_updates: updates })] })), emptyState());
  assert.equal(s.incidents.inc1.updateIds.length, 12);
});

test('stateFromSummary : conserve seed et historique vus', () => {
  const prev = { ...emptyState(), seeded: true, seen: ['x'] };
  const s = stateFromSummary(parseSummary(fixture()), prev);
  assert.equal(s.seeded, true);
  assert.deepEqual(s.seen, ['x']);
});

// — Diff —

function seeded(sum) {
  const s = stateFromSummary(sum, emptyState());
  s.seeded = true;
  return s;
}

test('diffState : premier run, aucun événement', () => {
  const { events, state: next } = diffState(emptyState(), parseSummary(fixture()));
  assert.deepEqual(events, []);
  assert.equal(next.seeded, false);
});

test('diffState : résumé identique, aucun événement', () => {
  const sum = parseSummary(fixture());
  const { events } = diffState(seeded(sum), sum);
  assert.deepEqual(events, []);
});

test('diffState : nouvel incident', () => {
  const sum = parseSummary(fixture({ incidents: [incident()] }));
  const { events } = diffState(seeded(parseSummary(fixture())), sum);
  assert.deepEqual(events.map((e) => e.kind), ['incident-new']);
  assert.equal(events[0].incident.id, 'inc1');
});

test('diffState : nouvelle mise à jour sur un incident connu', () => {
  const first = seeded(parseSummary(fixture({ incidents: [incident()] })));
  const sum = parseSummary(fixture({ incidents: [incident({ status: 'monitoring', incident_updates: [{ id: 'u3', status: 'monitoring', body: 'Toujours en cours.', created_at: '2026-12-06T10:09:00Z' }, ...incident().incident_updates] })] }));
  const { events } = diffState(first, sum);
  assert.deepEqual(events.map((e) => e.kind), ['incident-update']);
  assert.equal(events[0].update.id, 'u3');
});

test('diffState : changement de statut sans nouvelle mise à jour', () => {
  const first = seeded(parseSummary(fixture({ incidents: [incident()] })));
  const sum = parseSummary(fixture({ incidents: [incident({ status: 'identified' })] }));
  const { events } = diffState(first, sum);
  assert.deepEqual(events.map((e) => e.kind), ['incident-update']);
  assert.equal(events[0].incident.status, 'identified');
});

test('diffState : incident résolu via mise à jour', () => {
  const first = seeded(parseSummary(fixture({ incidents: [incident()] })));
  const sum = parseSummary(fixture({ incidents: [incident({ status: 'resolved', incident_updates: [{ id: 'r1', status: 'resolved', body: 'Résolu.', created_at: '2026-12-06T10:20:00Z' }] })] }));
  const { events } = diffState(first, sum);
  assert.deepEqual(events.map((e) => e.kind), ['incident-resolved']);
});

test('diffState : incident disparu du résumé → résolu', () => {
  const first = seeded(parseSummary(fixture({ incidents: [incident()] })));
  const sum = parseSummary(fixture());
  const { events } = diffState(first, sum);
  assert.deepEqual(events.map((e) => e.kind), ['incident-resolved']);
  assert.equal(events[0].disappeared, true);
  assert.equal(events[0].incident.name, 'Issues detected');
  assert.equal(events[0].incident.impact, 'major');
});

test('diffState : incident déjà résolu puis disparu → silence', () => {
  const first = seeded(parseSummary(fixture({ incidents: [incident({ status: 'resolved' })] })));
  const { events } = diffState(first, parseSummary(fixture()));
  assert.deepEqual(events, []);
});

test('diffState : dégradation globale sans incident', () => {
  const first = seeded(parseSummary(fixture()));
  const sum = parseSummary(fixture({ status: { indicator: 'minor', description: 'Partially Degraded' } }));
  const { events } = diffState(first, sum);
  assert.deepEqual(events.map((e) => e.kind), ['status']);
  assert.equal(events[0].from, 'none');
  assert.equal(events[0].to, 'minor');
});

test('diffState : retour à la normale', () => {
  const first = seeded(parseSummary(fixture({ status: { indicator: 'major', description: 'Major Outage' } })));
  const sum = parseSummary(fixture());
  const { events } = diffState(first, sum);
  assert.deepEqual(events.map((e) => e.kind), ['status']);
  assert.equal(events[0].to, 'none');
});

test('diffState : un incident explique la dégradation → pas de carte statut en double', () => {
  const first = seeded(parseSummary(fixture()));
  const sum = parseSummary(fixture({ status: { indicator: 'major', description: 'Major Outage' }, incidents: [incident()] }));
  const { events } = diffState(first, sum);
  assert.deepEqual(events.map((e) => e.kind), ['incident-new']);
});

test('diffState : composant mis en avant qui change d’état', () => {
  const first = seeded(parseSummary(fixture()));
  const raw = fixture();
  raw.components[0] = { ...raw.components[0], status: 'degraded_performance' };
  const { events } = diffState(first, parseSummary(raw));
  assert.deepEqual(events.map((e) => e.kind), ['component']);
  assert.equal(events[0].component.name, 'API');
  assert.equal(events[0].from, 'operational');
  assert.equal(events[0].to, 'degraded_performance');
});

test('diffState : composant non mis en avant ignoré', () => {
  const first = seeded(parseSummary(fixture()));
  const raw = fixture();
  raw.components[3] = { ...raw.components[3], status: 'major_outage' };
  const { events } = diffState(first, parseSummary(raw));
  assert.deepEqual(events, []);
});

test('diffState : incident en cours → pas de carte composant', () => {
  const first = seeded(parseSummary(fixture({ incidents: [incident()] })));
  const raw = fixture({ incidents: [incident()] });
  raw.components[0] = { ...raw.components[0], status: 'major_outage' };
  const { events } = diffState(first, parseSummary(raw));
  assert.deepEqual(events, []);
});

test('diffState : nouvelle maintenance planifiée', () => {
  const first = seeded(parseSummary(fixture()));
  const sum = parseSummary(fixture({ scheduled_maintenances: [{ id: 'm1', name: 'Maintenance API', status: 'scheduled', scheduled_for: T0, scheduled_until: T1 }] }));
  const { events } = diffState(first, sum);
  assert.deepEqual(events.map((e) => e.kind), ['maintenance-new']);
});

test('diffState : maintenance qui démarre', () => {
  const m = { id: 'm1', name: 'Maintenance', status: 'scheduled', scheduled_for: T0, scheduled_until: T1 };
  const first = seeded(parseSummary(fixture({ scheduled_maintenances: [m] })));
  const sum = parseSummary(fixture({ scheduled_maintenances: [{ ...m, status: 'in_progress' }] }));
  const { events } = diffState(first, sum);
  assert.deepEqual(events.map((e) => e.kind), ['maintenance']);
  assert.equal(events[0].to, 'in_progress');
});

test('diffState : maintenance terminée puis retirée → silence', () => {
  const m = { id: 'm1', name: 'Maintenance', status: 'completed', scheduled_for: T0 };
  const first = seeded(parseSummary(fixture({ scheduled_maintenances: [m] })));
  const { events } = diffState(first, parseSummary(fixture()));
  assert.deepEqual(events, []);
});

test('diffState : maintenance disparue sans être terminée → terminée', () => {
  const m = { id: 'm1', name: 'Maintenance', status: 'in_progress', scheduled_for: T0 };
  const first = seeded(parseSummary(fixture({ scheduled_maintenances: [m] })));
  const { events } = diffState(first, parseSummary(fixture()));
  assert.deepEqual(events.map((e) => e.kind), ['maintenance']);
  assert.equal(events[0].to, 'completed');
});

test('diffState : l’état retourné reflète le nouveau résumé', () => {
  const first = seeded(parseSummary(fixture()));
  const sum = parseSummary(fixture({ status: { indicator: 'critical' }, incidents: [incident()] }));
  const { state: next } = diffState(first, sum);
  assert.equal(next.indicator, 'critical');
  assert.equal(next.incidents.inc1.status, 'investigating');
  assert.equal(next.seeded, true);
});

test('diffState : entrées null tolérées', () => {
  const { events, state: next } = diffState(null, parseSummary(null));
  assert.deepEqual(events, []);
  assert.equal(next.seeded, false);
});

// — Cartes —

const cardText = (cards) => cards[0].components.filter((c) => c.type === 10).map((c) => c.content).join('\n');

test('carte statut : couleur, titre, composants touchés, bouton', () => {
  const sum = parseSummary(fixture({ status: { indicator: 'major', description: 'Major Outage' }, components: [
    { id: 'api', name: 'API', status: 'major_outage', position: 1, showcase: true, group: false },
    { id: 'gw', name: 'Gateway', status: 'operational', position: 2, showcase: true, group: false },
  ] }));
  const cards = buildCard({ kind: 'status', from: 'none', to: 'major', summary: sum });
  assert.equal(cards[0].accent_color, INDICATORS.major.color);
  assert.match(cardText(cards), /Discord : perturbation majeure/);
  assert.match(cardText(cards), /API/);
  assert.match(cardText(cards), /Panne majeure/);
  assert.equal(cards[1].components[0].url, 'https://discordstatus.com');
});

test('carte statut : rétablissement en vert', () => {
  const sum = parseSummary(fixture());
  const cards = buildCard({ kind: 'status', from: 'critical', to: 'none', summary: sum });
  assert.equal(cards[0].accent_color, INDICATORS.none.color);
  assert.match(cardText(cards), /Retour à la normale/);
  assert.match(cardText(cards), /composants suivis/);
});

test('carte incident : impact, mise à jour la plus récente, composants, lien', () => {
  const inc = parseSummary(fixture({ incidents: [incident()] })).incidents[0];
  const cards = buildCard({ kind: 'incident-new', incident: inc, update: inc.updates[0] });
  assert.equal(cards[0].accent_color, impactOf('major').color);
  assert.match(cardText(cards), /Issues detected/);
  assert.match(cardText(cards), /A fix has been implemented/);
  assert.match(cardText(cards), /API/);
  const urls = cards[1].components.map((b) => b.url);
  assert.ok(urls.includes('https://stspg.io/abc'));
  assert.ok(urls.includes('https://discordstatus.com'));
});

test('carte incident : impact critique en rouge', () => {
  const inc = parseSummary(fixture({ incidents: [incident({ impact: 'critical' })] })).incidents[0];
  const cards = buildCard({ kind: 'incident-update', incident: inc, update: inc.updates[0] });
  assert.equal(cards[0].accent_color, impactOf('critical').color);
});

test('carte incident résolu : verte, libellé dédié', () => {
  const inc = parseSummary(fixture({ incidents: [incident({ status: 'resolved' })] })).incidents[0];
  const cards = buildCard({ kind: 'incident-resolved', incident: inc, update: inc.updates[0] });
  assert.equal(cards[0].accent_color, INDICATORS.none.color);
  assert.match(cardText(cards), /INCIDENT RÉSOLU/);
  assert.match(cardText(cards), /Résolu </);
});

test('carte incident disparu : texte de résolution explicite', () => {
  const cards = buildCard({
    kind: 'incident-resolved',
    incident: { id: 'x', name: 'Latence API', status: 'resolved', impact: 'minor', shortlink: null, startedAt: Date.parse(T0), updates: [], components: [] },
    disappeared: true,
  });
  assert.match(cardText(cards), /plus sur discordstatus\.com/);
  assert.equal(cards[1].components.length, 1, 'un seul bouton (site) même sans shortlink');
});

test('carte incident : sans shortlink, un seul bouton', () => {
  const inc = parseSummary(fixture({ incidents: [incident({ shortlink: null })] })).incidents[0];
  const cards = buildCard({ kind: 'incident-new', incident: inc });
  assert.equal(cards[1].components.length, 1);
});

test('carte composant : dégradation puis retour', () => {
  const down = buildCard({ kind: 'component', component: { id: 'api', name: 'API' }, from: 'operational', to: 'major_outage' });
  assert.equal(down[0].accent_color, impactOf('major').color);
  assert.match(cardText(down), /API — Panne majeure/);
  const up = buildCard({ kind: 'component', component: { id: 'api', name: 'API' }, from: 'major_outage', to: 'operational' });
  assert.equal(up[0].accent_color, INDICATORS.none.color);
  assert.match(cardText(up), /Opérationnel/);
});

test('carte maintenance : bleue, fenêtre datée, bouton', () => {
  const m = parseSummary(fixture({ scheduled_maintenances: [{ id: 'm', name: 'Migration', status: 'in_progress', scheduled_for: T0, scheduled_until: T1, shortlink: 'https://stspg.io/m' }] })).maintenances[0];
  const cards = buildCard({ kind: 'maintenance', maintenance: m, from: 'scheduled', to: 'in_progress' });
  assert.equal(cards[0].accent_color, INDICATORS.maintenance.color);
  assert.match(cardText(cards), /Migration/);
  assert.match(cardText(cards), /<t:\d+:F>/);
  assert.ok(cards[1].components.some((b) => b.url === 'https://stspg.io/m'));
});

test('carte inconnue : repli sans exception', () => {
  const cards = buildCard({ kind: 'mystère' });
  assert.equal(cards[0].type, 17);
  assert.match(cardText(cards), /Mise à jour/);
  assert.equal(buildCard(null)[0].type, 17);
});

test('cartes : limites Discord respectées', () => {
  const sum = parseSummary(fixture({ status: { indicator: 'critical' }, components: Array.from({ length: 40 }, (_, i) => ({ id: 'c' + i, name: 'Composant ' + i, status: 'major_outage', position: i, showcase: true, group: false })) }));
  for (const event of [
    { kind: 'status', from: 'none', to: 'critical', summary: sum },
    { kind: 'incident-new', incident: parseSummary(fixture({ incidents: [incident()] })).incidents[0] },
  ]) {
    const cards = buildCard(event);
    assert.ok(cards[0].components.length <= 10);
    const size = cards[0].components.reduce((n, c) => n + (c.content?.length || 0), 0);
    assert.ok(size < 3900);
  }
});

test('cartes : Markdown échappé dans les titres', () => {
  const inc = parseSummary(fixture({ incidents: [incident({ name: '*API* [down]' })] })).incidents[0];
  const cards = buildCard({ kind: 'incident-new', incident: inc });
  assert.ok(cardText(cards).includes('\\*API\\*'));
  assert.ok(cardText(cards).includes('\\[down\\]'));
});

// — Envoi —

test('postEvent : succès direct', async () => {
  const stages = [];
  const inc = parseSummary(fixture({ incidents: [incident()] })).incidents[0];
  const ok = await postEvent({ kind: 'incident-new', incident: inc }, async (cards, stage) => {
    stages.push(stage);
    return { ok: true, status: 204 };
  });
  assert.equal(ok, true);
  assert.deepEqual(stages, ['full']);
});

test('postEvent : 400 → carte minimale', async () => {
  const stages = [];
  const inc = parseSummary(fixture({ incidents: [incident()] })).incidents[0];
  const ok = await postEvent({ kind: 'incident-new', incident: inc }, async (cards, stage) => {
    stages.push(stage);
    return stage === 'full' ? { ok: false, status: 400 } : { ok: true, status: 204 };
  });
  assert.equal(ok, true);
  assert.deepEqual(stages, ['full', 'minimal']);
});

test('postEvent : deux 400 → échec propre', async () => {
  const inc = parseSummary(fixture({ incidents: [incident()] })).incidents[0];
  assert.equal(await postEvent({ kind: 'incident-new', incident: inc }, async () => ({ ok: false, status: 400 })), false);
});

test('postEvent : 500 → échec immédiat', async () => {
  const stages = [];
  const inc = parseSummary(fixture({ incidents: [incident()] })).incidents[0];
  const ok = await postEvent({ kind: 'incident-new', incident: inc }, async (c, stage) => {
    stages.push(stage);
    return { ok: false, status: 500 };
  });
  assert.equal(ok, false);
  assert.deepEqual(stages, ['full']);
});

test('postEvent : exception réseau → échec propre', async () => {
  const inc = parseSummary(fixture({ incidents: [incident()] })).incidents[0];
  await assert.rejects(() => postEvent({ kind: 'incident-new', incident: inc }, async () => { throw new Error('ECONNRESET'); }));
});

test('postEvent : la carte minimale reste cliquable', async () => {
  let minimal = null;
  const inc = parseSummary(fixture({ incidents: [incident()] })).incidents[0];
  await postEvent({ kind: 'incident-new', incident: inc }, async (cards, stage) => {
    if (stage === 'minimal') minimal = cards;
    return stage === 'minimal' ? { ok: true, status: 204 } : { ok: false, status: 400 };
  });
  assert.equal(minimal[1].components[0].url, 'https://discordstatus.com');
});

// — runOnce —

test('runOnce : premier run → seed sans envoi', async () => {
  const r = await runOnce(emptyState(), { fetch: async () => parseSummary(fixture()) });
  assert.equal(r.seeded, true);
  assert.equal(r.sent, 0);
  assert.equal(r.state.seeded, true);
  assert.deepEqual(r.events, []);
});

test('runOnce : sans webhook, aucun envoi mais état à jour', async () => {
  const first = seeded(parseSummary(fixture()));
  const r = await runOnce(first, { fetch: async () => parseSummary(fixture({ status: { indicator: 'minor' } })), webhook: false });
  assert.equal(r.sent, 0);
  assert.equal(r.state.indicator, 'minor');
});

test('runOnce : publie les événements et met à jour l’état', async () => {
  const first = seeded(parseSummary(fixture()));
  const sent = [];
  const r = await runOnce(first, {
    fetch: async () => parseSummary(fixture({ status: { indicator: 'major' }, incidents: [incident()] })),
    webhook: true,
    send: async (cards, stage) => {
      sent.push(stage);
      return { ok: true, status: 204 };
    },
  });
  assert.equal(r.sent, 1);
  assert.equal(sent[0], 'full');
  assert.equal(r.state.indicator, 'major');
  assert.equal(r.state.incidents.inc1.status, 'investigating');
});

test('runOnce : une erreur de fetch est propagée (état non modifié par l’appelant)', async () => {
  const first = seeded(parseSummary(fixture()));
  await assert.rejects(() => runOnce(first, { fetch: async () => { throw new Error('503'); } }), /503/);
});

// — Divers —

test('libellés : tous les indicateurs et états ont un texte français', () => {
  for (const [key, meta] of Object.entries(INDICATORS)) {
    assert.ok(meta.label && meta.short, key);
    assert.equal(indicatorOf(key), meta);
  }
  for (const [key, meta] of Object.entries(status.COMPONENT_STATUS)) {
    assert.ok(meta.label && meta.short, key);
    assert.equal(componentStatusOf(key), meta);
  }
  for (const [key, meta] of Object.entries(status.IMPACT)) assert.ok(meta.label, key);
});

test('inconnu : indicateur, impact et composant ont un repli', () => {
  assert.equal(indicatorOf('x').label, 'Statut inconnu');
  assert.equal(impactOf('x').label, 'Impact inconnu');
  assert.equal(componentStatusOf('x').label, 'État inconnu');
});

test('eventKey : clé stable par type et cible', () => {
  assert.equal(status.eventKey({ kind: 'incident-new', incident: { id: 'a' } }), 'incident-new:a');
  assert.equal(status.eventKey({ kind: 'status' }), 'status:');
});
