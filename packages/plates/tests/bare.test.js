// A bare plate is what the app shows beside its own facts table: the drawing only, without the
// plate's heading and tables, yet still carrying the calc ids the Chord lights. A wider Places plate
// grows its map instead of scaling its text.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  renderBodygraphPlate, renderGeneKeysPlate, renderTropicalWheelPlate, renderVedicPlate, renderPlacesPlate
} from '../index.js';
import { BIRTHS, envelopesFor } from './helpers/envelopes.js';
import { parseSvg, calcIds } from './helpers/svg.js';

const PLATES = [
  ['hd', renderBodygraphPlate, 'Human Design', ['meta', 'columns']],
  ['gk', renderGeneKeysPlate, 'Gene Keys', ['table']],
  ['tropical', renderTropicalWheelPlate, 'Tropical wheel', ['table']],
  ['vedic', renderVedicPlate, 'Vedic chart', ['nakshatras', 'dasha']],
  ['places', renderPlacesPlate, 'Places', []]
];

const visibleText = (parsed) => parsed.texts.filter((t) => t.parent?.name === 'text' || t.parent?.name === 'tspan').map((t) => t.text);
const roles = (parsed) => new Set(parsed.elements.map((e) => e.attrs['data-role']).filter(Boolean));
const viewWidth = (parsed) => Number(parsed.elements[0].attrs.viewBox.split(' ')[2]);

test('a bare plate drops its heading and tables but keeps every drawn calc id', () => {
  const birth = BIRTHS.find((b) => b.person.time?.certainty === 'exact' && b.person.lat != null) ?? BIRTHS[0];
  const env = envelopesFor(birth);
  for (const [sys, render, title, tableRoles] of PLATES) {
    const full = parseSvg(render(env[sys], { neutral: sys === 'gk' }));
    const bare = parseSvg(render(env[sys], { neutral: sys === 'gk', bare: true }));
    assert.ok(visibleText(full).includes(title), `${sys}: the full plate shows its title`);
    assert.ok(!visibleText(bare).includes(title), `${sys}: the bare plate shows no title`);
    for (const r of tableRoles) {
      assert.ok(roles(full).has(r), `${sys}: full plate has ${r}`);
      assert.ok(!roles(bare).has(r), `${sys}: bare plate drops ${r}`);
    }
    const bareIds = calcIds(bare);
    assert.ok(bareIds.size > 0, `${sys}: the bare drawing still names calc ids`);
    for (const id of bareIds) assert.ok(calcIds(full).has(id), `${sys}: ${id} is also on the full plate`);
  }
});

test('a wider Places plate widens the map, not the text', () => {
  const birth = BIRTHS.find((b) => b.person.time?.certainty === 'exact' && b.person.lat != null) ?? BIRTHS[0];
  const env = envelopesFor(birth);
  const narrow = parseSvg(renderPlacesPlate(env.places, { bare: true }));
  const wide = parseSvg(renderPlacesPlate(env.places, { bare: true, width: 1000 }));
  assert.equal(viewWidth(narrow), 400);
  assert.equal(viewWidth(wide), 1000);
  const fontSizes = (p) => new Set(p.elements.filter((e) => e.name === 'text').map((e) => e.attrs['font-size']));
  assert.deepEqual([...fontSizes(wide)].sort(), [...fontSizes(narrow)].sort());
  assert.ok(calcIds(wide).size === calcIds(narrow).size, 'the same lines are drawn');
});
