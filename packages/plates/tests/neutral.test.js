// The IP wall: standard Gene Keys terms and the
// Shadow · Gift · Siddhi labels may show as labels, with the genekeys.com credit on the same plate.
// No sentence on any plate weaves a label word in, and every rendered plate passes assertNeutralText.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertNeutralText, findNeutralTextViolations, hasCredit, GK_SEQUENCES, GK_SPHERE_NAMES } from '@natal/contract';
import { renderAllPlates, renderGeneKeysPlate } from '../index.js';
import { BIRTHS, SYSTEMS, AYANAMSA_IDS, envelopesFor } from './helpers/envelopes.js';
import { parseSvg, textOf } from './helpers/svg.js';
import { GENE_KEY_SPECTRUM, CODON_RING_LABELS } from 'natalengine/gene-key-labels';

const TRIAD_WORDS = new Set(Object.values(GENE_KEY_SPECTRUM).flat());
const RING_NAMES = Object.values(CODON_RING_LABELS);
const strings = (parsed) => [
  ...parsed.texts.map((t) => t.text),
  ...parsed.elements.flatMap((el) => Object.values(el.attrs))
];
const ordinaryWords = (s) => s.match(/(?<![A-Za-z])[a-z][a-z'’-]*/g)?.length ?? 0;

test('every plate passes assertNeutralText, for every fixture and frame', () => {
  for (const b of BIRTHS) {
    for (const compare of [undefined, ...AYANAMSA_IDS]) {
      const env = envelopesFor(b, compare ? { compare } : {});
      const plates = renderAllPlates({ ...env, profile: undefined }, { gk: { codonRings: true, frame: compare ? 'compare' : undefined }, hd: { frame: compare ? 'compare' : undefined } });
      for (const s of [...SYSTEMS, 'chord']) {
        const parsed = parseSvg(plates[s]);
        const mask = [b.person.name, b.person.place].filter(Boolean);
        assert.doesNotThrow(() => assertNeutralText(textOf(parsed), { mask }), `${b.id} ${s} text`);
        assert.doesNotThrow(() => assertNeutralText(plates[s], { mask }), `${b.id} ${s} markup`);
      }
      if (!compare) {
        // A profile too (no geometry).
        for (const svg of Object.values(renderAllPlates(env.profile))) assert.doesNotThrow(() => assertNeutralText(svg, { mask: [b.person.name, b.person.place].filter(Boolean) }));
      }
    }
  }
});

test('the full Gene Keys plate names sequences, spheres and Codon Rings, with the credit beside them', () => {
  for (const b of BIRTHS) {
    const env = envelopesFor(b);
    const svg = renderGeneKeysPlate(env.gk, { codonRings: true });
    const parsed = parseSvg(svg);
    const visible = textOf(parsed);
    for (const q of GK_SEQUENCES) assert.ok(visible.includes(q.name), `${b.id}: legend names ${q.name}`);
    for (const name of Object.values(GK_SPHERE_NAMES)) assert.ok(visible.includes(name), `${b.id}: table names ${name}`);
    assert.ok(hasCredit(visible), `${b.id}: the credit (Rudd + genekeys.com) is on the plate`);
    for (const f of env.gk.data.facts) {
      if (f.value?.codonRing?.name) assert.ok(visible.includes(f.value.codonRing.name), `${b.id}: ring ${f.value.codonRing.name}`);
      const t = f.value?.spectrum;
      if (t) assert.ok(visible.includes(`${t.shadow} · ${t.gift} · ${t.siddhi}`), `${b.id}: ${f.id} labels in its hover title`);
    }
    // The old group names are gone.
    for (const old of ['Sun and Earth', 'Moon, Venus and Mars', 'Jupiter positions']) assert.ok(!visible.includes(old), `${b.id}: "${old}"`);
    assert.deepEqual(findNeutralTextViolations(svg, { mask: [b.person.name, b.person.place].filter(Boolean) }), [], `${b.id}: no wall violation`);
  }
});

test('no sentence on the Gene Keys plate carries a label word or ring name', () => {
  for (const b of BIRTHS) {
    const parsed = parseSvg(renderGeneKeysPlate(envelopesFor(b).gk, { codonRings: true }));
    for (const s of strings(parsed)) {
      if (ordinaryWords(s) < 4) continue;
      const hits = s.split(/[^A-Za-z-]+/).filter((w) => TRIAD_WORDS.has(w));
      assert.deepEqual(hits, [], `${b.id}: label word inside "${s}"`);
      for (const r of RING_NAMES) assert.ok(!s.includes(r), `${b.id}: ring name inside "${s}"`);
    }
  }
});

test('the bare (in-app) plate carries no spectrum labels or ring names; the app shows them beside its credit', () => {
  for (const b of BIRTHS) {
    const parsed = parseSvg(renderGeneKeysPlate(envelopesFor(b).gk, { codonRings: true, bare: true }));
    const all = strings(parsed).join('\n');
    for (const r of RING_NAMES) assert.ok(!all.includes(r), `${b.id}: ${r} on the bare plate`);
    const hits = all.split(/[^A-Za-z-]+/).filter((w) => TRIAD_WORDS.has(w) && !['Personality', 'Design'].includes(w));
    assert.deepEqual(hits, [], `${b.id}: spectrum labels on the bare plate`);
  }
});

test('the wall is live: planted prose, a missing credit and an unapproved term are caught', () => {
  const env = envelopesFor(BIRTHS[0]);
  const svg = renderGeneKeysPlate(env.gk);
  const [shadow, gift] = GENE_KEY_SPECTRUM[1];
  const prose = svg.replace('</svg>', `<text>The ${shadow} slowly turns into the ${gift} when you learn to rest.</text></svg>`);
  assert.ok(findNeutralTextViolations(prose).some((v) => v.rule === 'prose'), 'prose caught');
  const uncredited = svg.split('Rudd').join('R.');
  assert.ok(findNeutralTextViolations(uncredited).some((v) => v.rule === 'attribution'), 'missing credit caught');
  assert.ok(findNeutralTextViolations(svg.replace('</svg>', '<text>Golden Path</text></svg>')).length > 0, 'term caught');
});
