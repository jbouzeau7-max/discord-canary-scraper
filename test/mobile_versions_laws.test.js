'use strict';

/**
 * Système mobile — lois et propriétés des fonctions de décision.
 *
 * Ces tests vérifient les invariants qui garantissent un envoi fiable :
 *  - une version supérieure produit exactement un changement, jamais deux ;
 *  - une version déjà annoncée ne repart jamais ;
 *  - une régression ou une indisponibilité de source ne crée pas de release ;
 *  - une release échouée est rejouable, une release livrée est acquittée ;
 *  - les cartes envoyées respectent le schéma Components V2 de Discord.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  detectChanges,
  intermediateVersions,
  holdBackFailedChannels,
  preserveUnavailableChannels,
  preserveRegressedChannels,
  buildReleaseComponents,
  buildSummaryComponents,
  sortChanges,
  cmpVersion,
  decodeAndroidBuild,
} = require('../src/mobile_versions');

// — Aléatoire déterministe —
function mulberry32(a) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rng = mulberry32(0x517e12);
const int = (a, b) => a + Math.floor(rng() * (b - a + 1));
const pick = (arr) => arr[int(0, arr.length - 1)];
const chance = (p) => rng() < p;

const PLATFORMS = ['ios', 'android'];
const TRACKS = ['stable', 'beta', 'alpha'];
const keyOf = (c) => c.platform + '/' + c.channel;
const fpOf = (c) => (c && c.version ? c.platform + '|' + c.channel + '|' + c.version : null);

function makeVersion() {
  return int(340, 360) + '.' + int(0, 25);
}

function makeChannel(overrides = {}) {
  const platform = pick(PLATFORMS);
  const channel = pick(TRACKS);
  return {
    platform,
    channel,
    version: makeVersion(),
    build: chance(0.5) ? String(int(100000, 999999)) : null,
    source: pick(['itunes_lookup', 'discord_ota_manifest', 'aptoide', 'apkmirror']),
    ...overrides,
  };
}

function makeKeyedChannels(count) {
  const used = new Set();
  const out = [];
  for (let i = 0; i < count; i += 1) {
    const c = makeChannel();
    if (used.has(keyOf(c))) continue;
    used.add(keyOf(c));
    out.push(c);
  }
  return out;
}

// — A. detectChanges —
test('A. detectChanges : invariants sur 1200 états aléatoires', async (t) => {
  for (let i = 0; i < 1200; i += 1) {
    const prevChannels = makeKeyedChannels(int(0, 4)).map((c) => (chance(0.15) ? { ...c, version: null } : c));
    const nextChannels = makeKeyedChannels(int(0, 4)).map((c) => {
      const roll = rng();
      if (roll < 0.25) return { ...c, version: null };
      if (roll < 0.35) return { ...c, stale: true };
      return c;
    });
    const notified = [];
    for (const c of [...prevChannels, ...nextChannels]) {
      if (c.version && chance(0.3)) notified.push(fpOf(c));
    }
    const previous = { channels: prevChannels, notifiedFingerprints: notified };
    const snapshot = { channels: nextChannels };

    await t.test('cas A' + i, () => {
      const res = detectChanges(previous, snapshot);
      const again = detectChanges(previous, snapshot);
      assert.deepEqual(again, res, 'déterministe');

      const prevByKey = new Map(prevChannels.filter((c) => c.version).map((c) => [keyOf(c), c]));
      for (const ch of res.changes) {
        const cur = ch.channel;
        assert.ok(cur && cur.version, 'un changement porte toujours une version');
        assert.ok(!cur.stale, 'un canal périmé ne produit jamais de release');
        assert.equal(typeof ch.fp, 'string');
        assert.ok(['new', 'updated', 'rebuild'].includes(ch.type));
        const prev = prevByKey.get(keyOf(cur));
        if (ch.type === 'new') {
          assert.ok(!prev || !prev.version, 'type new sans version précédente');
          assert.equal(ch.previous, null);
        } else if (ch.type === 'updated') {
          assert.ok(prev && prev.version, 'type updated avec version précédente');
          assert.ok(cmpVersion(cur.version, prev.version) > 0, 'updated = version supérieure');
        } else {
          assert.ok(prev && prev.version, 'rebuild avec version précédente');
          assert.equal(cmpVersion(cur.version, prev.version), 0, 'rebuild = même version');
          assert.ok(cur.build && prev.build && String(cur.build) !== String(prev.build), 'rebuild = build différent');
        }
      }

      const byKey = new Map(res.changes.map((c) => [keyOf(c.channel), c]));
      assert.equal(byKey.size, res.changes.length, 'au plus un changement par canal');
      for (const c of nextChannels) {
        if (!c.version || c.stale) continue;
        const prev = prevByKey.get(keyOf(c));
        const fp = fpOf(c);
        const already = notified.includes(fp);
        const sameVersion = prev && prev.version && cmpVersion(c.version, prev.version) === 0;
        const sameBuild = !prev || !prev.build || !c.build || String(prev.build) === String(c.build);
        if (sameVersion && sameBuild && already) {
          assert.ok(!byKey.has(keyOf(c)), 'version déjà annoncée : aucun changement');
        }
        if (sameVersion && sameBuild && !already) {
          assert.ok(!byKey.has(keyOf(c)), 'version identique : aucun changement');
        }
      }
    });
  }
});

test('A bis. detectChanges : cas exacts', async (t) => {
  const ch = (version, extra = {}) => ({ platform: 'ios', channel: 'stable', version, build: null, ...extra });
  const prev = (c) => ({ channels: [c], notifiedFingerprints: [] });

  await t.test('montée de version → updated', () => {
    const res = detectChanges(prev(ch('350.0')), { channels: [ch('350.1')] });
    assert.equal(res.changes.length, 1);
    assert.equal(res.changes[0].type, 'updated');
    assert.equal(res.changes[0].previous.version, '350.0');
  });

  await t.test('version identique → rien', () => {
    assert.equal(detectChanges(prev(ch('350.0')), { channels: [ch('350.0')] }).changes.length, 0);
  });

  await t.test('version identique mais build neuf → rebuild', () => {
    const res = detectChanges(
      { channels: [ch('350.0', { build: '111' })], notifiedFingerprints: [] },
      { channels: [ch('350.0', { build: '222' })] },
    );
    assert.equal(res.changes.length, 1);
    assert.equal(res.changes[0].type, 'rebuild');
    assert.equal(res.changes[0].fp, 'ios|stable|350.0|222');
  });

  await t.test('rebuild déjà annoncé → rien', () => {
    const res = detectChanges(
      { channels: [ch('350.0', { build: '111' })], notifiedFingerprints: ['ios|stable|350.0|222'] },
      { channels: [ch('350.0', { build: '222' })] },
    );
    assert.equal(res.changes.length, 0);
  });

  await t.test('première apparition d’un canal → new', () => {
    const res = detectChanges({ channels: [], notifiedFingerprints: [] }, { channels: [ch('350.0')] });
    assert.equal(res.changes.length, 1);
    assert.equal(res.changes[0].type, 'new');
    assert.equal(res.changes[0].previous, null);
  });

  await t.test('version déjà notifiée → rien', () => {
    const res = detectChanges(
      { channels: [ch('350.0')], notifiedFingerprints: ['ios|stable|350.1'] },
      { channels: [ch('350.1')] },
    );
    assert.equal(res.changes.length, 0, 'le fingerprint prime sur la comparaison');
  });

  await t.test('canal périmé → rien', () => {
    const res = detectChanges(prev(ch('350.0')), { channels: [ch('350.9', { stale: true })] });
    assert.equal(res.changes.length, 0);
  });

  await t.test('régression de version → rien', () => {
    assert.equal(detectChanges(prev(ch('350.5')), { channels: [ch('350.1')] }).changes.length, 0);
  });

  await t.test('versions intermédiaires listées triées', () => {
    const res = detectChanges(prev(ch('350.0')), {
      channels: [ch('350.4')],
      otaIndex: { ios: [{ version: '350.3' }, { version: '350.1' }, { version: '350.9' }] },
    });
    assert.equal(res.changes.length, 1);
    assert.deepEqual(res.changes[0].skipped, ['350.1', '350.3']);
  });
});

// — B. intermediateVersions —
test('B. intermediateVersions : bornes strictes et tri croissant (400 cas)', async (t) => {
  for (let i = 0; i < 400; i += 1) {
    let from = makeVersion();
    let to = int(Number(from.split('.')[0]), 360) + '.' + int(0, 25);
    if (cmpVersion(to, from) <= 0) {
      const [major, minor] = from.split('.').map(Number);
      to = major + '.' + (minor + int(1, 6));
      from = major + '.' + minor;
    }
    const ota = Array.from({ length: int(0, 6) }, () => ({ version: makeVersion(), build: chance(0.5) ? String(int(100000, 999999)) : null }));
    const snapshot = { otaIndex: { ios: ota, android: [] }, sources: { androidTrackVersions: { beta: [makeVersion()], alpha: [] } } };
    await t.test('cas B' + i, () => {
      const out = intermediateVersions(snapshot, { platform: 'ios', channel: 'beta' }, from, to);
      for (let k = 0; k < out.length; k += 1) {
        assert.ok(cmpVersion(out[k], from) > 0, 'strictement après from');
        assert.ok(cmpVersion(out[k], to) < 0, 'strictement avant to');
        if (k > 0) assert.ok(cmpVersion(out[k - 1], out[k]) <= 0, 'tri croissant');
      }
      assert.deepEqual(intermediateVersions(snapshot, { platform: 'ios', channel: 'beta' }, to, from), [], 'bornes inversées = vide');
      assert.deepEqual(intermediateVersions(snapshot, { platform: 'ios', channel: 'beta' }, from, from), [], 'même version = vide');
    });
  }
});

// — C. holdBackFailedChannels —
test('C. holdBackFailedChannels : une release échouée est rejouable (400 cas)', async (t) => {
  for (let i = 0; i < 400; i += 1) {
    const snapshot = { channels: makeKeyedChannels(int(1, 5)) };
    const failed = [];
    for (const c of snapshot.channels) {
      if (!chance(0.5)) continue;
      failed.push({
        type: pick(['new', 'updated', 'rebuild']),
        channel: c,
        previous: chance(0.2) ? null : { ...c, version: makeVersion() },
      });
    }
    const before = JSON.parse(JSON.stringify(snapshot));
    await t.test('cas C' + i, () => {
      const out = holdBackFailedChannels(snapshot, failed);
      assert.equal(out, snapshot, 'même objet retourné');
      const failedByKey = new Map(failed.map((f) => [keyOf(f.channel), f]));
      assert.ok(out.channels.length <= before.channels.length);
      for (const c of out.channels) {
        const f = failedByKey.get(keyOf(c));
        if (!f) continue;
        assert.equal(c.version, f.previous.version, 'version précédente restaurée');
      }
      for (const f of failed) {
        if (f.previous) {
          assert.ok(out.channels.some((c) => keyOf(c) === keyOf(f.channel)), 'canal restauré présent');
        } else {
          assert.ok(!out.channels.some((c) => keyOf(c) === keyOf(f.channel)), 'canal inédit retiré');
        }
      }
      const untouched = before.channels.filter((c) => !failedByKey.has(keyOf(c)));
      for (const c of untouched) {
        assert.ok(out.channels.some((x) => keyOf(x) === keyOf(c) && x.version === c.version), 'canal non concerné intact');
      }
      const emptySnapshot = { channels: makeKeyedChannels(2) };
      const copy = JSON.parse(JSON.stringify(emptySnapshot));
      assert.deepEqual(holdBackFailedChannels(emptySnapshot, []), copy, 'aucun échec = aucun changement');
    });
  }
});

// — D. preserveUnavailableChannels / preserveRegressedChannels —
test('D. preserveUnavailableChannels : aucune version connue perdue (300 cas)', async (t) => {
  for (let i = 0; i < 300; i += 1) {
    const prevChannels = makeKeyedChannels(int(0, 4));
    const snapshot = {
      channels: prevChannels
        .filter(() => chance(0.6))
        .map((c) => (chance(0.5) ? { ...c, version: null } : { ...c, version: makeVersion() })),
    };
    await t.test('cas D' + i, () => {
      const out = preserveUnavailableChannels({ channels: prevChannels }, snapshot);
      const prevByKey = new Map(prevChannels.map((c) => [keyOf(c), c]));
      for (const c of out.channels) {
        const hadVersion = prevByKey.has(keyOf(c)) && prevByKey.get(keyOf(c)).version;
        const missing = !c.version;
        if (missing && hadVersion) assert.fail('un canal connu ne peut pas perdre sa version');
        if (c.stale) {
          assert.equal(typeof c.staleReason, 'string');
          assert.ok(c.version, 'un canal périmé garde sa version');
        }
      }
      for (const p of prevChannels) {
        assert.ok(out.channels.some((c) => keyOf(c) === keyOf(p)), 'aucun canal connu ne disparaît');
      }
    });
  }
});

test('D bis. preserveRegressedChannels : une version ne recule jamais (300 cas)', async (t) => {
  for (let i = 0; i < 300; i += 1) {
    const prevChannels = makeKeyedChannels(int(1, 4));
    const snapshot = {
      channels: prevChannels.map((c) => ({
        ...c,
        version: chance(0.5) ? c.version : makeVersion(),
      })),
    };
    await t.test('cas D bis' + i, () => {
      const out = preserveRegressedChannels({ channels: prevChannels }, snapshot);
      const prevByKey = new Map(prevChannels.map((c) => [keyOf(c), c]));
      for (const c of out.channels) {
        const prev = prevByKey.get(keyOf(c));
        if (!prev) continue;
        assert.ok(cmpVersion(c.version, prev.version) >= 0, 'jamais de régression conservée');
        if (cmpVersion(c.version, prev.version) === 0 && c.version !== prev.version) {
          assert.fail('version normalisée inattendue');
        }
        if (c.stale) assert.match(String(c.staleReason), /régressée/i);
      }
    });
  }
});

// — E. Cartes Discord —
function checkUrl(raw, where) {
  assert.equal(typeof raw, 'string', where + ' : URL absente');
  assert.match(raw, /^https?:\/\//i, where + ' : schéma invalide');
  assert.ok(!/[\s<>"']/.test(raw), where + ' : caractère invalide');
  const host = new URL(raw).hostname;
  assert.ok(host.includes('.'), where + ' : hôte sans domaine « ' + host + ' »');
  assert.ok(raw.length <= 2048, where + ' : URL trop longue');
}

function checkComponents(comps, where) {
  assert.ok(Array.isArray(comps) && comps.length >= 1, where + ' : aucun composant');
  for (let i = 0; i < comps.length; i += 1) {
    const c = comps[i];
    const w = where + '[' + i + ']';
    assert.ok(c && typeof c === 'object', w + ' : composant invalide');
    assert.ok([1, 9, 10, 11, 12, 14, 17].includes(c.type), w + ' : type inconnu ' + c.type);
    if (c.type === 10) {
      assert.equal(typeof c.content, 'string', w + ' : texte absent');
      assert.ok(c.content.length >= 1 && c.content.length <= 4000, w + ' : texte de ' + c.content.length + ' caractères');
    } else if (c.type === 14) {
      assert.equal(typeof c.divider, 'boolean', w + ' : divider invalide');
      assert.ok([1, 2].includes(c.spacing), w + ' : spacing invalide');
    } else if (c.type === 1) {
      assert.ok(Array.isArray(c.components) && c.components.length >= 1 && c.components.length <= 5, w + ' : action row invalide');
      for (let j = 0; j < c.components.length; j += 1) {
        const b = c.components[j];
        const bw = w + '.bouton[' + j + ']';
        assert.equal(b.type, 2, bw + ' : non bouton');
        assert.equal(b.style, 5, bw + ' : bouton non lien');
        assert.ok(typeof b.label === 'string' && b.label.length >= 1 && b.label.length <= 80, bw + ' : label invalide');
        assert.equal(b.custom_id, undefined, bw + ' : custom_id interdit');
        checkUrl(b.url, bw);
        assert.ok(b.url.length <= 512, bw + ' : URL de bouton > 512');
      }
    } else if (c.type === 9) {
      assert.ok(Array.isArray(c.components) && c.components.length >= 1, w + ' : section vide');
      checkComponents(c.components, w + '.section');
      assert.ok(c.accessory && c.accessory.type === 11, w + ' : accessoire attendu');
      checkUrl(c.accessory.media.url, w + '.thumbnail');
    } else if (c.type === 11 || c.type === 12 || c.type === 17) {
      // Types non produits ici : on vérifie seulement qu'ils restent bien formés.
      assert.ok(c.media || c.items || c.components, w + ' : structure incomplète');
    }
  }
}

const LONG = 'lorem ipsum dolor sit amet '.repeat(400);
const WEIRD_STRINGS = ['', ' ', '\n', LONG, 'émoji 🍎🤖', '<script>', 'a'.repeat(5000), 'line1\nline2\nline3'];

function randomRelease(overrides = {}) {
  const platform = pick(PLATFORMS);
  return {
    type: pick(['new', 'updated', 'rebuild']),
    channel: {
      platform,
      channel: pick(TRACKS),
      version: makeVersion(),
      build: chance(0.6) ? (platform === 'android' ? String(int(10000000000, 99999999999)) : String(int(1000, 99999))) : null,
      source: pick(['itunes_lookup', 'discord_ota_manifest', 'aptoide', 'apkmirror', 'inconnue']),
      storeUrl: chance(0.7) ? 'https://apps.apple.com/app/id985746746' : undefined,
      releaseNotes: chance(0.4) ? pick(WEIRD_STRINGS) : null,
      releaseName: chance(0.3) ? pick(WEIRD_STRINGS) : null,
      commit: chance(0.3) ? pick(WEIRD_STRINGS) : null,
      size: chance(0.3) ? '123.4 MB' : null,
      requires: chance(0.3) ? 'iOS 17.0+' : null,
      releaseDate: chance(0.5) ? '2026-12-01T10:00:00Z' : 'date invalide',
      checkedAt: '2026-12-14T12:00:00Z',
      artwork: chance(0.5) ? 'https://is1-ssl.mzstatic.com/image.jpg' : pick(['pas une url', '', null, 'https://x/i.jpg']),
      note: chance(0.3) ? pick(WEIRD_STRINGS) : null,
      ...overrides.channel,
    },
    previous: chance(0.7) ? { version: makeVersion(), build: chance(0.5) ? String(int(1000, 99999)) : null } : null,
    skipped: chance(0.2) ? Array.from({ length: int(1, 20) }, makeVersion) : undefined,
    ...overrides,
  };
}

test('E. cartes de release : schéma Discord et bornes (700 cas)', async (t) => {
  for (let i = 0; i < 700; i += 1) {
    const rel = randomRelease();
    const where = 'E' + i;
    await t.test('cas ' + where, () => {
      const comps = buildReleaseComponents(rel);
      checkComponents(comps, where);
      const text = comps
        .flatMap((c) => (c.type === 9 ? c.components : [c]))
        .filter((c) => c.type === 10)
        .map((c) => c.content)
        .join('\n');
      assert.ok(text.includes(rel.channel.version), 'la version annoncée figure dans la carte');
      if (rel.previous && rel.type === 'updated') {
        assert.ok(text.includes('→'), 'une mise à jour affiche la flèche');
      }
    });
  }
});

test('E bis. cartes de release : cas limites ciblés', async (t) => {
  await t.test('notes énormes tronquées, jamais > 4000 par bloc', () => {
    const rel = randomRelease({ channel: { releaseNotes: 'x'.repeat(20000) } });
    const comps = buildReleaseComponents(rel);
    checkComponents(comps, 'notes');
    const notes = comps.filter((c) => c.type === 10).map((c) => c.content).find((s) => s.includes('Nouveautés'));
    assert.ok(notes && notes.length <= 4000);
  });

  await t.test('artwork invalide : pas de section média', () => {
    for (const artwork of ['pas une url', '', null, 'javascript:alert(1)']) {
      const comps = buildReleaseComponents(randomRelease({ channel: { artwork } }));
      assert.equal(comps.some((c) => c.type === 9), false, 'aucune section pour ' + artwork);
      checkComponents(comps, 'artwork');
    }
  });

  await t.test('champ version absent : rendu sans exception', () => {
    const comps = buildReleaseComponents(randomRelease({ channel: { version: '' } }));
    checkComponents(comps, 'sans version');
  });

  await t.test('build Android décodé et affiché', () => {
    const rel = randomRelease({ channel: { platform: 'android', build: '35000800463173' } });
    const text = buildReleaseComponents(rel).filter((c) => c.type === 10).map((c) => c.content).join('\n');
    assert.match(text, /canal 0 \(stable\)/);
    assert.deepEqual(decodeAndroidBuild('35000800463173'), { version: '350.8', track: 0, trackName: 'stable' });
  });

  await t.test('résumé : une ligne par canal, comptage exact', () => {
    const changes = Array.from({ length: 5 }, () => randomRelease());
    const comps = buildSummaryComponents(changes);
    checkComponents(comps, 'résumé');
    const text = comps.filter((c) => c.type === 10).map((c) => c.content).join('\n');
    assert.match(text, /5/);
    for (const ch of changes) assert.ok(text.includes(ch.channel.version), 'version listée');
  });
});

// — F. sortChanges —
test('F. sortChanges : ordre stable et contenu préservé (200 cas)', async (t) => {
  for (let i = 0; i < 200; i += 1) {
    const changes = Array.from({ length: int(0, 8) }, () => randomRelease());
    const copy = [...changes];
    await t.test('cas F' + i, () => {
      const out = sortChanges(changes);
      assert.equal(out.length, changes.length);
      assert.deepEqual(changes, copy, 'entrée non mutée');
      const order = (c) => [
        c.channel.platform === 'ios' ? 0 : c.channel.platform === 'android' ? 1 : 9,
        c.channel.channel === 'stable' ? 0 : c.channel.channel === 'beta' ? 1 : c.channel.channel === 'alpha' ? 2 : 9,
      ];
      for (let k = 1; k < out.length; k += 1) {
        const a = order(out[k - 1]);
        const b = order(out[k]);
        assert.ok(a[0] < b[0] || (a[0] === b[0] && a[1] <= b[1]), 'ordre iOS/Android puis stable>beta>alpha');
      }
      assert.equal(new Set(out).size, new Set(changes).size, 'aucun élément perdu');
    });
  }
});

// — G. Versions : comparaison et normalisation —
test('G. comparaison de versions : propriétés (300 cas)', async (t) => {
  for (let i = 0; i < 300; i += 1) {
    const a = makeVersion();
    const b = makeVersion();
    await t.test('cas G' + i, () => {
      assert.equal(cmpVersion(a, a), 0, 'réflexif');
      assert.equal(Math.sign(cmpVersion(a, b)), -Math.sign(cmpVersion(b, a)), 'antisymétrique');
      if (a === b) return;
      const sorted = [a, b].sort((x, y) => cmpVersion(x, y));
      assert.ok(cmpVersion(sorted[0], sorted[1]) <= 0, 'tri cohérent');
    });
  }
});
