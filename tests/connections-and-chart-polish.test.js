/**
 * Connections and Team in plain words, and the map, Vedic and Gene Keys polish that goes with it.
 * The browser half (layout, tap targets, the zoom control) is tests/e2e/chart-layout.mjs.
 */
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { analyzePenta, calculateHumanDesign } from 'natalengine';
import { buildBondEnvelope, buildEnvelope } from '@natal/contract';
import { renderPlacesPlate } from '@natal/plates/places';
import { withFakeDom } from './helpers/fake-dom.js';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith('.css')) return { shortCircuit: true, url: 'data:text/javascript,export default "";' };
    return nextResolve(specifier, context);
  }
});

const { bondPlainLead, renderBondView } = await import('../app/src/views/bond.js');
const { groupNotes, pentaPlainLine, renderTeamView } = await import('../app/src/views/team.js');
const { renderDetail } = await import('../app/src/lib/detail-renderers.js');
const { buildGeneKeysSteps, buildPlacesSteps } = await import('../app/src/lib/start-here.js');
const { getState, savePerson, setBondPair, setEphemeralPerson } = await import('../app/src/lib/store.js');

const NOW = '2026-12-22T12:00:00Z';
const NY = { place: 'New York, United States', iana: 'America/New_York', utcOffset: -4, lat: 40.7128, lon: -74.006 };
const exact = (time) => ({ certainty: 'exact', time });
const MAYA = { ...NY, name: 'Maya', date: '1990-06-05', time: exact('09:30') };
const JON = { ...NY, name: 'Jon', date: '1988-11-19', time: exact('21:10'), utcOffset: -5 };
const SAM = { ...JON, name: 'Sam', time: { certainty: 'unknown' } };

const BANNED = /\b(agree\w*|confirm\w*|scores?|ratings?|compatib\w*|soulmate)\b|\d/i;
const text = (n) => (n.nodeType === 3 ? n.textContent : (n.childNodes || []).map(text).join(''));
const byRole = (root, role) => root.find((e) => e.dataset?.role === role);

beforeEach(() => {
  Object.assign(getState(), { people: [], bondEphemeral: null, bondPair: { aId: null, bId: null, context: 'romantic' } });
});

// ---------------------------------------------------------------------------
// Bond: the plain sentence
// ---------------------------------------------------------------------------

test('bond lead: every mix of links reads as a plain sentence with no number, score or banned word', () => {
  const TYPES = ['electromagnetic', 'companionship', 'compromise', 'dominance'];
  const seen = new Set();
  for (let mask = 0; mask < 16; mask++) {
    const channels = TYPES.filter((_, i) => mask & (1 << i)).map((type) => ({ type, sensitivity: 'invariant' }));
    for (const inexact of [[], [{ name: 'Jon', certainty: 'unknown' }], [{ name: 'Maya', certainty: 'approximate' }, { name: 'Jon', certainty: 'unknown' }]]) {
      const s = bondPlainLead({ nameA: 'Maya', nameB: 'Jon', channels, inexact });
      assert.doesNotMatch(s, BANNED, s);
      assert.doesNotMatch(s, /electromagnetic|companionship|dominance|undefined/i, s);
      assert.match(s, /Maya and Jon .*\.$/, s);
      assert.equal(/alone/.test(s), channels.some((c) => c.type === 'electromagnetic'), `"neither carries alone" only for a completed channel: ${s}`);
      assert.equal(/both already have/.test(s), channels.some((c) => c.type === 'companionship'), s);
      assert.equal(/sets the tone/.test(s), channels.some((c) => /compromise|dominance/.test(c.type)), s);
      seen.add(s);
    }
  }
  assert.equal(seen.size, 24, 'eight different sentences for each of the three certainties');
});

test('bond lead: with an inexact birth time it speaks only of links that hold, and says whose time it is', () => {
  const channels = [{ type: 'electromagnetic', sensitivity: 'timeSensitive' }, { type: 'companionship', sensitivity: 'invariant' }];
  const sam = [{ name: 'Sam', certainty: 'unknown' }];
  const s = bondPlainLead({ nameA: 'Maya', nameB: 'Sam', channels, inexact: sam });
  assert.equal(s, 'Maya and Sam share some patterns they both already have. This much holds at any time on Sam’s birth day.');
  // An approximate time was sampled only across its window, so the sentence claims no more than that.
  assert.equal(bondPlainLead({ nameA: 'Maya', nameB: 'Sam', channels, inexact: [{ name: 'Sam', certainty: 'approximate' }] }),
    'Maya and Sam share some patterns they both already have. This much holds anywhere in the birth-time window given for Sam.');
  assert.equal(bondPlainLead({ nameA: 'Maya', nameB: 'Sam', channels: channels.slice(0, 1), inexact: sam }),
    'How Maya and Sam link up here depends on Sam’s exact birth time.');
  // A real pair: whatever the lead claims is in the envelope as invariant.
  const env = buildBondEnvelope({ a: MAYA, b: SAM, context: 'friend', now: NOW, detail: 'standard' });
  const held = env.data.structure.channels.filter((c) => c.sensitivity === 'invariant').map((c) => c.type);
  const lead = bondPlainLead({ nameA: 'Maya', nameB: 'Sam', channels: env.data.structure.channels, inexact: sam });
  assert.equal(/neither carries alone/.test(lead), held.includes('electromagnetic'), lead);
});

test('bond page: the sentence comes before the counts, and the Share menu says what the link carries', async () => {
  const a = savePerson({ ...MAYA, isSelf: true });
  const c = savePerson({ ...JON, name: 'Ravi', date: '1988-11-02', relationship: 'romantic' }, { makeActive: false });
  const b = savePerson({ ...JON, relationship: 'family' }, { makeActive: false });
  const contextOf = (host) => host.find((e) => e.dataset?.view === 'bond').dataset.context;
  const pick = (host, id, slot = 'b') => {
    const select = host.find((e) => e.dataset?.control === `bond-person-${slot}`);
    select.value = id;
    select.dispatchEvent({ type: 'change', target: select });
  };
  await withFakeDom(async ({ doc, body }) => {
    const host = doc.createElement('div');
    body.appendChild(host);
    renderBondView(host);
    const roles = host.findAll((e) => ['bond-lead', 'bond-hero-stats'].includes(e.dataset?.role)).map((e) => e.dataset.role);
    assert.deepEqual(roles, ['bond-lead', 'bond-hero-stats']);
    const copy = host.find((e) => e.dataset?.action === 'bond-copy-link');
    const note = byRole(host, 'bond-link-privacy');
    assert.equal(copy.getAttribute('aria-describedby'), note.id || note.getAttribute('id'));
    assert.match(text(note), /names, birth dates, times and places left out/);
    assert.match(text(note), /still carries a code made from each birth/);

    // Untouched, the page starts from how the two are saved as related; a chosen context is kept.
    assert.equal(contextOf(host), 'family');
    pick(host, b.id, 'a');
    assert.equal(contextOf(host), 'family', 'picking the other person swaps the two, and it is the same pair');
    assert.deepEqual([getState().bondPair.aId, getState().bondPair.bId], [b.id, a.id]);
    pick(host, b.id);
    assert.deepEqual([getState().bondPair.aId, getState().bondPair.bId], [a.id, b.id]);
    pick(host, c.id);
    assert.equal(contextOf(host), 'romantic', 'the next person brings their own saved relationship');
    setBondPair({ aId: a.id, bId: b.id, context: 'cofounder' });
    renderBondView(host);
    assert.equal(contextOf(host), 'cofounder');
    pick(host, c.id);
    assert.equal(contextOf(host), 'cofounder', 'a context chosen on its own stays when the person changes');
    setBondPair({ aId: a.id, bId: 'per_deleted', context: 'romantic' });
    renderBondView(host);
    assert.equal(contextOf(host), 'family', 'a pair with a deleted person passes no context on to the next one');
    setEphemeralPerson({ ...a, id: undefined, name: 'Unsaved' });
    setBondPair({ aId: null, bId: b.id, context: 'friend' });
    renderBondView(host);
    pick(host, b.id, 'a');
    assert.equal(getState().bondEphemeral?.b?.name, 'Unsaved', 'swapping keeps a chart that is not saved yet');
  });
});

test('bond page: comparing with the sample opens on how the sample is saved as related', async () => {
  savePerson({ ...MAYA, isSelf: true });
  await withFakeDom(async ({ doc, body }) => {
    const host = doc.createElement('div');
    body.appendChild(host);
    renderBondView(host);
    host.find((e) => e.dataset?.action === 'load-sample-bond-people').click();
    assert.equal(host.find((e) => e.dataset?.view === 'bond').dataset.context, 'family');
  });
});

// ---------------------------------------------------------------------------
// Team
// ---------------------------------------------------------------------------

const DEFICIT = /\b(missing|gaps?|critical|struggle|lacks?|may resist|should|stakeholders)\b/i;
// Three Projectors: open roles, the engine's "Critical Gaps" and "No Builders" notes.
const OPEN_TRIO = [['Ana', '1978-01-27', '14:00', -5], ['Ben', '1978-05-19', '15:00', -4], ['Cleo', '1979-01-24', '14:00', -5]];

test('team: open roles read as open, never missing, on the page, in the notes and in the panel', async () => {
  for (const [name, date, time, utcOffset] of OPEN_TRIO) savePerson({ ...NY, name, date, time: exact(time), utcOffset });
  await withFakeDom(async ({ doc, body }) => {
    const host = doc.createElement('div');
    body.appendChild(host);
    renderTeamView(host);
    const page = text(host);
    assert.doesNotMatch(page, DEFICIT);
    assert.match(page, /Penta Group Aura \(3–5\)/, 'the practitioner term stays');
    assert.match(text(byRole(host, 'team-plain')), /Human Design’s word for a small group/);
    const open = byRole(host, 'team-missing-roles');
    assert.match(text(open), /Open roles \(3\)/);
    assert.equal(open.findAll((e) => /is-gap/.test(e.className || '')).length, 3, 'the roles themselves are all still there');
  });

  const charts = OPEN_TRIO.map(([, date, time, tz]) => calculateHumanDesign(date, Number(time.slice(0, 2)), tz));
  const penta = analyzePenta(charts, OPEN_TRIO.map(([n]) => n));
  assert.ok(penta.recommendations.some((r) => r.category === 'Critical Gaps'), 'the engine still words it as a gap');
  const notes = groupNotes(penta);
  assert.equal(notes.length, penta.recommendations.length, 'no note is dropped');
  assert.match(notes.find((n) => n.category === 'Open roles').insight, /Worker \(Sacral\) on their own, but the group does together/);
  assert.match(groupNotes({ ...penta, groupCenters: [] }).find((n) => n.category === 'Open roles').insight, /Worker \(Sacral\) is open here/);

  await withFakeDom(() => {
    const label = (id, p) => renderDetail('team', 'center', id, { penta: p }).label;
    assert.equal(label('sacral', penta), 'Open role · defined only together');
    assert.equal(label('sacral', { ...penta, groupCenters: [] }), 'Open role · not carried in this group');
    assert.equal(label(penta.filledRoles[0].center, penta), 'Penta role');
    const noG = { ...penta, groupCenters: [], roles: { ...penta.roles, g: { ...penta.roles.g, filled: false, contributors: [] } } };
    const panel = renderDetail('team', 'center', 'g', { penta: noG }).sections.map(text).join(' ');
    assert.match(panel, /a defined G Center, so/);
  });
});

test('team: every group note the engine can write is reworded, for 3 to 8 people', () => {
  const pool = Array.from({ length: 60 }, (_, i) => calculateHumanDesign(new Date(Date.UTC(1978, 0, 1 + i * 37)).toISOString().slice(0, 10), 14, 0));
  const categories = new Set();
  for (let n = 3; n <= 8; n++) {
    for (let i = 0; i + n <= pool.length; i += 2) {
      const penta = analyzePenta(pool.slice(i, i + n));
      penta.recommendations.forEach((r) => categories.add(r.category));
      const own = new Set(penta.recommendations.map((r) => r.insight));
      for (const note of groupNotes(penta)) {
        assert.ok(!own.has(note.insight), `the engine's own words: ${note.insight}`);
        assert.doesNotMatch(`${note.category} ${note.insight}`, DEFICIT);
        assert.doesNotMatch(note.insight, /undefined|NaN/);
      }
      assert.equal(/bigger than a Penta/.test(pentaPlainLine(penta)), n > 5);
    }
  }
  assert.ok(['Group Energy', 'Critical Gaps', 'Circuit Balance', 'Team Composition', 'Group Size'].every((c) => categories.has(c)), [...categories].join());
});

// ---------------------------------------------------------------------------
// Start Here and the map
// ---------------------------------------------------------------------------

test('Gene Keys Start Here: opposite your Sun, and three months in plain words', () => {
  const env = buildEnvelope({ kind: 'chart', system: 'gk', person: MAYA, now: NOW });
  const [, two, three] = buildGeneKeysSteps(env);
  assert.match(two.subtitle, /opposite your Sun/);
  assert.match(three.subtitle, /about three months before birth \(88° earlier\)/);
});

test('Astrocartography: the plate, its legend and Start Here use the same four names, and IC is dashed in the legend', () => {
  const env = buildEnvelope({ kind: 'chart', system: 'places', person: MAYA, now: NOW, detail: 'full' });
  const svg = renderPlacesPlate(env);
  const legend = svg.slice(svg.indexOf('data-role="legend"'));
  for (const name of ['MC', 'IC', 'AC', 'DC']) assert.ok(legend.includes(`>${name}</text>`), name);
  assert.match(legend, /<line[^>]*stroke-dasharray="2 3\.5"[^>]*data-legend-angle="ic"/);
  assert.doesNotMatch(svg, />[^<]*\b(ASC|DSC)\b/);
  // Start Here names the nearest line; put a setting line nearest to see its name.
  const near = structuredClone(env);
  for (const f of near.data.facts) if (f.value) f.value.distanceDeg = /\.dsc$/.test(f.id) ? 1 : 50;
  assert.match(buildPlacesSteps(near)[0].title, / DC$/);
});

test('Astrocartography, time unknown: the box is opaque and a pin under it takes no focus', () => {
  const plate = (lat, lon) => renderPlacesPlate(buildEnvelope({
    kind: 'chart', system: 'places', now: NOW, person: { ...MAYA, time: { certainty: 'unknown' }, lat, lon }
  }), { bare: true });
  const pin = (svg) => /<g class="places-pin-group"[^>]*>/.exec(svg)[0];
  const ny = plate(40.7128, -74.006);
  assert.doesNotMatch(/data-role="empty-state"[^>]*>(<rect[^>]*>)/.exec(ny)[1], /fill-opacity/);
  assert.match(pin(ny), /aria-hidden="true"/);
  assert.doesNotMatch(pin(ny), /tabindex/);
  assert.match(pin(plate(-54.8, -68.3)), /tabindex="0"/, 'Ushuaia is clear of the box and stays a button');
});
