/**
 * Campagne « rien n'est oublié » (~3350 cas générés et déterministes).
 *
 * Le risque réel de ce scraper n'est pas de planter, c'est de publier un build
 * incomplet : une route non détectée, une expérience écrasée lors de la fusion,
 * un message dont le texte a été aplati en perdant les balises, une string
 * locale dont la clé n'a jamais été vue. Ces pertes sont silencieuses — le run
 * est vert, les données sont fausses.
 *
 * Chaque famille vérifie donc une propriété de complétude, pas un exemple :
 *  - A. mergeExp                : la fusion ne perd aucune expérience
 *  - B. computeMapDiff          : chaque ajout/modif/suppression est vu
 *  - C. advanceStringSnapshot   : la baseline ne perd aucune string
 *  - D. extractLocaleStrings    : toutes les clés valides sont extraites
 *  - E. flattenIcu              : aucun texte d'un message n'est perdu
 *  - F. extractRoutes           : chaque route écrite est retrouvée
 *  - G. extractExperiments      : chaque expérience du bundle est retrouvée
 *  - H. decodeJsStringLiteral   : le décodage restitue le texte exact
 *
 * Les entrées sont générées par un PRNG à graine fixe : un échec est
 * reproductible à partir de son numéro de cas.
 */
const test = require('node:test');
const assert = require('node:assert');

const {
  extractRoutes,
  extractExperiments,
  extractLocaleStrings,
  flattenIcu,
  decodeJsStringLiteral,
} = require('../src/lib/extract');
const { mergeExp, computeMapDiff, advanceStringSnapshot } = require('../src/index');

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const int = (rand, min, max) => min + Math.floor(rand() * (max - min + 1));
const pick = (rand, arr) => arr[int(rand, 0, arr.length - 1)];
const WORDS = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel', 'india', 'juliet'];
const word = (rand) => pick(rand, WORDS) + int(rand, 0, 99);

// ---------------------------------------------------------------------------
// A. mergeExp — la fusion ne doit perdre aucune expérience
// ---------------------------------------------------------------------------
test('A. mergeExp — 400 cas', async (t) => {
  for (let i = 0; i < 400; i++) {
    await t.test(`cas ${i}`, () => {
      const rand = rng(0xa0000 + i);
      const n = int(rand, 1, 14);
      const prev = [];
      const next = [];
      const prevMap = new Map();
      const nextMap = new Map();

      for (let k = 0; k < n; k++) {
        const id = `2026-05-${String(k).padStart(3, '0')}-${word(rand)}`;
        const inPrev = rand() < 0.6;
        const inNext = rand() < 0.6;
        if (inPrev) {
          // Mélange d'entrées historiques : objet complet ou simple chaîne.
          const entry = rand() < 0.75
            ? { id, kind: pick(rand, ['user', 'guild']), variationCount: int(rand, 0, 30) }
            : id;
          prev.push(entry);
          prevMap.set(id, typeof entry === 'string' ? { id } : entry);
        }
        if (inNext) {
          const entry = { id, kind: pick(rand, ['user', 'guild']), variationCount: int(rand, 0, 30), fresh: true };
          next.push(entry);
          nextMap.set(id, entry);
        }
        // Entrées parasites qui ne doivent pas produire de doublon vide.
        if (rand() < 0.1) prev.push(null);
        if (rand() < 0.1) next.push({ kind: 'user' });
        if (rand() < 0.05) prev.push('');
      }

      const merged = mergeExp(prev, next);
      const ids = merged.map((e) => String(e.id));
      assert.strictEqual(new Set(ids).size, ids.length, 'aucun doublon après fusion');

      // Toute expérience connue d'un côté ou de l'autre doit survivre.
      const expectedIds = [...new Set([...prevMap.keys(), ...nextMap.keys()])]
        .sort((a, b) => String(a).localeCompare(String(b)));
      assert.deepStrictEqual(ids, expectedIds, 'aucune expérience perdue par la fusion');

      for (const e of merged) {
        const id = String(e.id);
        if (nextMap.has(id)) {
          assert.deepStrictEqual(e, nextMap.get(id), `la version fraîche gagne pour ${id}`);
        } else {
          assert.deepStrictEqual(e, prevMap.get(id), `la version historique est conservée pour ${id}`);
        }
      }
    });
  }
});

// ---------------------------------------------------------------------------
// B. computeMapDiff — chaque changement doit être vu
// ---------------------------------------------------------------------------
test('B. computeMapDiff — 500 cas', async (t) => {
  const PROTOTYPE_KEYS = ['constructor', 'toString', 'hasOwnProperty', 'valueOf'];
  for (let i = 0; i < 500; i++) {
    await t.test(`cas ${i}`, async () => {
      const rand = rng(0xb0000 + i);
      const last = {};
      const cur = {};
      const n = int(rand, 0, 25);
      for (let k = 0; k < n; k++) {
        // Clés courtes + clés héritées d'Object.prototype : elles étaient
        // autrefois considérées comme « déjà connues » et jamais annoncées.
        const key = rand() < 0.1 ? pick(rand, PROTOTYPE_KEYS) : `k${int(rand, 0, 40)}`;
        const value = word(rand);
        const inLast = rand() < 0.7;
        const inCur = rand() < 0.7;
        if (inLast) last[key] = value;
        if (inCur) cur[key] = rand() < 0.6 ? value : word(rand) + 'x';
      }

      const known = new Set();
      for (const k of Object.keys(cur)) if (rand() < 0.2) known.add(k);
      const isCatchUp = rand() < 0.25;
      const diff = computeMapDiff(last, cur, { known, isCatchUp });

      const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
      const expAdded = {};
      const expModified = {};
      for (const [k, v] of Object.entries(cur)) {
        if (!hasOwn(last, k)) {
          if (isCatchUp || !known.has(k)) expAdded[k] = v;
        } else if (String(last[k]) !== String(v)) {
          expModified[k] = v;
        }
      }
      const ratio = Object.keys(cur).length / Math.max(Object.keys(last).length, 1);
      const expRemoved = {};
      if (ratio >= 0.75 && ratio <= 1.35) {
        for (const [k, v] of Object.entries(last)) if (!hasOwn(cur, k)) expRemoved[k] = v;
      }

      assert.deepStrictEqual(diff.added, expAdded, 'ajouts exacts (aucune clé manquée)');
      assert.deepStrictEqual(diff.modified, expModified, 'modifications exactes');
      assert.deepStrictEqual(diff.removed, expRemoved, 'suppressions exactes');
    });
  }
});

// ---------------------------------------------------------------------------
// C. advanceStringSnapshot — la baseline ne perd aucune string
// ---------------------------------------------------------------------------
test('C. advanceStringSnapshot — 300 cas', async (t) => {
  for (let i = 0; i < 300; i++) {
    await t.test(`cas ${i}`, async () => {
      const rand = rng(0xc0000 + i);
      const last = {};
      const cur = {};
      const total = int(rand, 200, 260);
      for (let k = 0; k < total; k++) {
        const key = `S${String(k).padStart(5, '0')}`;
        if (rand() < 0.85) last[key] = `ancien ${word(rand)}`;
        if (rand() < 0.85) cur[key] = rand() < 0.8 ? last[key] : `nouveau ${word(rand)}`;
      }
      // Quelques clés franchement nouvelles et franchement disparues.
      for (let k = 0; k < 5; k++) cur[`N${String(k).padStart(5, '0')}`] = `neuf ${word(rand)}`;
      for (let k = 0; k < 5; k++) last[`D${String(k).padStart(5, '0')}`] = `parti ${word(rand)}`;

      const res = advanceStringSnapshot(last, cur, [], 100, 101, {});
      const curCount = Object.keys(cur).length;
      const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

      if (curCount < 200) {
        // Garde-fou : une extraction sous le minimum ne remplace pas la baseline.
        assert.strictEqual(res.data, last, 'baseline conservée sous le minimum de clés');
        assert.deepStrictEqual(res.pending, []);
        return;
      }

      // Invariant central : rien de connu ne disparaît de la baseline.
      for (const [k, v] of Object.entries(last)) {
        assert.ok(hasOwn(res.data, k), `clé perdue: ${k}`);
        if (!hasOwn(cur, k)) {
          assert.strictEqual(res.data[k], v, `valeur historique écrasée: ${k}`);
        }
      }
      for (const [k, v] of Object.entries(cur)) {
        assert.strictEqual(res.data[k], v, `valeur courante non promue: ${k}`);
      }

      // Une absence n'est jamais annoncée au premier passage : elle est mise
      // en attente de confirmation au build suivant.
      const ratio = curCount / Math.max(Object.keys(last).length, 1);
      const expectedPending = ratio >= 0.75 && ratio <= 1.35
        ? Object.keys(last).filter((k) => !hasOwn(cur, k)).sort()
        : [];
      assert.deepStrictEqual([...res.pending].sort(), expectedPending, 'absences mises en attente');
      assert.deepStrictEqual(res.diff.removed, {}, 'aucune suppression annoncée sans confirmation');
    });
  }

  await t.test('extraction trop petite : la baseline précédente est conservée', () => {
    const last = { a1: 'x', a2: 'y' };
    const res = advanceStringSnapshot(last, { a1: 'x' }, [], 100, 101, {});
    assert.strictEqual(res.data, last);
    assert.deepStrictEqual(res.diff, { added: {}, modified: {}, removed: {} });
  });

  await t.test('absence confirmée sur un build plus récent : la clé est retirée', () => {
    const last = {};
    for (let k = 0; k < 220; k++) last[`S${k}`] = `v${k}`;
    const cur = { ...last };
    delete cur.S0;
    const first = advanceStringSnapshot(last, cur, [], 100, 101, {});
    assert.strictEqual(first.data.S0, 'v0', 'première absence : on conserve');
    assert.deepStrictEqual(first.pending, ['S0']);
    const second = advanceStringSnapshot(first.data, cur, first.pending, 101, 102, {});
    assert.strictEqual(Object.prototype.hasOwnProperty.call(second.data, 'S0'), false, 'seconde absence : retirée');
  });
});

// ---------------------------------------------------------------------------
// D. extractLocaleStrings — toutes les clés valides sont extraites
// ---------------------------------------------------------------------------
test('D. extractLocaleStrings — 500 cas', async (t) => {
  const ALPHA = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_';
  for (let i = 0; i < 500; i++) {
    await t.test(`cas ${i}`, async () => {
      const rand = rng(0xd0000 + i);
      const blocks = int(rand, 1, 3);
      const expected = {};
      const parts = ['const a=1;'];
      for (let b = 0; b < blocks; b++) {
        const obj = {};
        const keys = int(rand, 1, 6);
        for (let k = 0; k < keys; k++) {
          // Clé de 6 caractères non hexadécimale (sinon filtrée comme hash).
          let key = 'z';
          for (let c = 1; c < 6; c++) key += ALPHA[int(rand, 0, ALPHA.length - 1)];
          obj[key] = `${word(rand)} ${int(rand, 0, 9999)}`;
          expected[key] = obj[key];
        }
        parts.push(`JSON.parse('${JSON.stringify(obj)}');`);
      }
      parts.push('const z=2;');
      const content = parts.join('');

      const out = {};
      const ok = extractLocaleStrings(content, out);
      assert.strictEqual(ok, true, 'extraction attendue comme réussie');
      assert.deepStrictEqual(out, expected, 'aucune string perdue ni altérée');
    });
  }

  await t.test('clé hexadécimale (hash) et clé trop courte restent écartées', () => {
    const out = {};
    const ok = extractLocaleStrings(
      `JSON.parse('${JSON.stringify({ abc123: 'valeur', abcd: 'courte', Zk9_x1: 'bonne' })}')`,
      out,
    );
    assert.strictEqual(ok, true);
    assert.deepStrictEqual(out, { Zk9_x1: 'bonne' });
  });

  await t.test('JSON tronqué : rien n\'est inventé', () => {
    const out = {};
    const ok = extractLocaleStrings('JSON.parse(\'{"Zk9_x1":"bonne"', out);
    assert.strictEqual(ok, false);
    assert.deepStrictEqual(out, {});
  });
});

// ---------------------------------------------------------------------------
// E. flattenIcu — aucun texte de message perdu
// ---------------------------------------------------------------------------
test('E. flattenIcu — 500 cas', async (t) => {
  for (let i = 0; i < 500; i++) {
    await t.test(`cas ${i}`, async () => {
      const rand = rng(0xe0000 + i);
      const tokens = [];
      const vars = [];
      const bolds = [];
      const parts = [];

      // Premier fragment littéral : la séquence reste une concaténation.
      const head = `T${i}tete`;
      tokens.push(head);
      parts.push(head);

      const extra = int(rand, 0, 5);
      for (let k = 0; k < extra; k++) {
        const shape = int(rand, 0, 4);
        if (shape === 0) {
          const t = `L${i}_${k}txt`;
          tokens.push(t);
          parts.push(t);
        } else if (shape === 1) {
          const t = `Z${i}_${k}lit`;
          tokens.push(t);
          parts.push([0, t]);
        } else if (shape === 2) {
          const v = `var${i}_${k}`;
          vars.push(v);
          parts.push([1, v]);
        } else if (shape === 3) {
          parts.push([7]);
        } else {
          const t = `B${i}_${k}gras`;
          tokens.push(t);
          bolds.push(t);
          parts.push([8, '$b', [t]]);
        }
      }

      const out = flattenIcu(parts);
      assert.strictEqual(typeof out, 'string', 'aplatissement attendu');
      // Aucun fragment de texte ne doit disparaître, et aucun ne doit doubler.
      for (const token of tokens) {
        const occurrences = out.split(token).length - 1;
        assert.strictEqual(occurrences, 1, `texte perdu ou dupliqué: ${token} → ${JSON.stringify(out)}`);
      }
      for (const v of vars) assert.ok(out.includes(`{${v}}`), `variable perdue: ${v}`);
      for (const b of bolds) assert.ok(out.includes(`**${b}**`), `mise en forme perdue: ${b}`);
    });
  }

  await t.test('types de nœuds connus rendus tels quels', () => {
    assert.strictEqual(flattenIcu([[1, 'user']]), '{user}');
    assert.strictEqual(flattenIcu([[2, 'n']]), '{n, number}');
    assert.strictEqual(flattenIcu([[2, 'n', 'percent']]), '{n, number, percent}');
    assert.strictEqual(flattenIcu([[3, 'd', 'short']]), '{d, date, short}');
    assert.strictEqual(flattenIcu([[8, '$link', ['voir'], ['url']]]), '[voir](url)');
    assert.strictEqual(flattenIcu([[8, '$p', ['simple']]]), 'simple');
    assert.strictEqual(flattenIcu(['a', [7], 'b']), 'a#b');
    assert.strictEqual(flattenIcu([[5, 'g', { a: ['un'], other: ['deux'] }]]), '{g, select, a {un} other {deux}}');
  });

  await t.test('entrée non textuelle : null plutôt qu\'un faux texte', () => {
    assert.strictEqual(flattenIcu(null), null);
    assert.strictEqual(flattenIcu(42), null);
    assert.strictEqual(flattenIcu({}), null);
  });
});

// ---------------------------------------------------------------------------
// F. extractRoutes — chaque route écrite est retrouvée
// ---------------------------------------------------------------------------
test('F. extractRoutes — 450 cas', async (t) => {
  for (let i = 0; i < 450; i++) {
    await t.test(`cas ${i}`, async () => {
      const rand = rng(0xf0000 + i);
      const count = int(rand, 1, 8);
      const expected = {};
      const lines = [];
      for (let k = 0; k < count; k++) {
        const key = `ROUTE_${i}_${k}`;
        const withParam = rand() < 0.4;
        const seg = `${word(rand)}`;
        const raw = withParam ? `/${seg}/origin/\${id}` : `/${seg}/origin`;
        const norm = raw.replace(/\$\{[^{}]+\}/g, ':param');
        expected[key] = norm;
        const shape = k % 5;
        if (shape === 0) lines.push(`${key}:"${raw}"`);
        else if (shape === 1) lines.push(`"${key}":"${raw}"`);
        else if (shape === 2) lines.push(`Api.${key}="${raw}"`);
        else if (shape === 3) lines.push(`${key}:e=>\`${raw}\``);
        else lines.push(`${key}:function(e){return"${raw}"}`);
      }
      const content = `const Api={};const routes={${lines.join(',')}};`;

      const out = {};
      extractRoutes(content, out);
      for (const [key, path] of Object.entries(expected)) {
        assert.strictEqual(out[key], path, `route perdue ou déformée: ${key}`);
      }
      assert.strictEqual(Object.keys(out).length, Object.keys(expected).length, 'aucune route en trop');
    });
  }

  await t.test('une route dans une chaîne de caractères n\'est pas extraite', () => {
    const out = {};
    extractRoutes('const s="ROUTE_STRING:\'/faux/chemin\'";', out);
    assert.strictEqual(out.ROUTE_STRING, undefined);
  });

  await t.test('même clé, deux chemins : le plus spécifique gagne, de façon stable', () => {
    const a = {};
    const b = {};
    extractRoutes('const r={DUP:"/simple/route"};const q={DUP:"/autre/${id}"};', a);
    extractRoutes('const q={DUP:"/autre/${id}"};const r={DUP:"/simple/route"};', b);
    assert.deepStrictEqual(a, b, 'résultat indépendant de l\'ordre de scan');
    assert.strictEqual(a.DUP, '/autre/:param');
  });
});

// ---------------------------------------------------------------------------
// G. extractExperiments — chaque expérience du bundle est retrouvée
// ---------------------------------------------------------------------------
test('G. extractExperiments — 400 cas', async (t) => {
  for (let i = 0; i < 400; i++) {
    await t.test(`cas ${i}`, async () => {
      const rand = rng(0x80000 + i);
      const count = int(rand, 1, 10);
      const expected = new Map();
      const objects = [];
      for (let k = 0; k < count; k++) {
        const id = `2026-05-${String(i * 20 + k).padStart(4, '0')}_${word(rand)}`;
        const kind = pick(rand, ['user', 'guild']);
        expected.set(id, kind);
        // Les deux ordres de champs existent dans les bundles réels.
        objects.push(
          rand() < 0.5
            ? `{name:"${id}",kind:"${kind}",variations:{a:{},b:{}}}`
            : `{kind:"${kind}",name:"${id}",defaultConfig:{}}`,
        );
      }
      const content = `const experiments=[${objects.join(',')}];`;

      const map = new Map();
      extractExperiments(content, map);
      assert.strictEqual(map.size, count, 'toutes les expériences sont présentes, sans doublon');
      for (const [id, kind] of expected) {
        const exp = map.get(id);
        assert.ok(exp, `expérience perdue: ${id}`);
        assert.strictEqual(exp.id, id);
        assert.strictEqual(exp.kind, kind, `type perdu pour ${id}`);
      }
    });
  }

  await t.test('régression : le kind du voisin ne contamine pas l\'expérience', () => {
    // Forme minifiée `{kind:…,name:…}` : la fenêtre de détection allait jusqu\'au
    // `kind` de l\'expérience suivante, et une expérience `user` suivie d\'une
    // `guild` était publiée comme `guild`.
    const map = new Map();
    extractExperiments(
      'const e=[{kind:"user",name:"2026-05-aa_user"},{kind:"guild",name:"2026-05-bb_guild"}];',
      map,
    );
    assert.strictEqual(map.get('2026-05-aa_user').kind, 'user');
    assert.strictEqual(map.get('2026-05-bb_guild').kind, 'guild');
  });

  await t.test('une date simple n\'est pas une expérience', () => {
    const map = new Map();
    extractExperiments('const d=["2026-05"];', map);
    assert.strictEqual(map.size, 0);
  });
});

// ---------------------------------------------------------------------------
// H. decodeJsStringLiteral — restitution exacte du texte
// ---------------------------------------------------------------------------
test('H. decodeJsStringLiteral — 300 cas', async (t) => {
  const escape = (s) => {
    let out = '';
    for (const ch of s) {
      const code = ch.codePointAt(0);
      if (/[A-Za-z0-9 ]/.test(ch)) out += ch;
      else if (ch === '\n') out += '\\n';
      else if (ch === '\t') out += '\\t';
      else if (ch === '\r') out += '\\r';
      else if (ch === '\\') out += '\\\\';
      else if (ch === "'") out += "\\'";
      else if (ch === '"') out += '\\"';
      else if (code <= 0xffff) out += '\\u' + code.toString(16).padStart(4, '0');
      else out += '\\u{' + code.toString(16) + '}';
    }
    return out;
  };

  const PIECES = ['a', 'Z', '0', ' ', 'é', 'ß', '你', '🎉', '\n', '\t', '\r', '\\', "'", '"', '#'];
  for (let i = 0; i < 300; i++) {
    await t.test(`cas ${i}`, async () => {
      const rand = rng(0x70000 + i);
      let original = '';
      const len = int(rand, 1, 24);
      for (let k = 0; k < len; k++) original += pick(rand, PIECES);
      const literal = escape(original);
      assert.strictEqual(decodeJsStringLiteral(literal), original, 'texte non restitué à l\'identique');
    });
  }

  await t.test('séquences connues', () => {
    assert.strictEqual(decodeJsStringLiteral('a\\nb'), 'a\nb');
    assert.strictEqual(decodeJsStringLiteral('\\u00e9'), 'é');
    assert.strictEqual(decodeJsStringLiteral('\\u{1f389}'), '🎉');
    assert.strictEqual(decodeJsStringLiteral('\\\\'), '\\');
  });
});
