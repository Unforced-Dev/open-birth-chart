/**
 * The Thread: one position read by all five systems.
 *
 * - Rows for all 15 bodies, with an exact and an unknown birth time, and every row that links
 *   opens a real panel (a missing item would drop the panel silently).
 * - The Design moment sits apart and never under "the same position"; the Moon's Gene Keys sphere
 *   is a Design one.
 * - Left-out and absent rows are plain text, not buttons. No "agree", "confirm", "match" or count.
 * - All 117 natal placement notes (entries/w10p) open from their own panels.
 * - Unknown-time wording: each candidate named once; Vedic ℞ read without a noon guess.
 * - Start Here on the other four systems: steps, unknown time, dismiss and restore per system.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildEnvelope, computePerson } from '@natal/contract';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const NOW = new Date('2026-12-21T12:00:00Z');
const ASOF = '2026-12-21';

// ---------------------------------------------------------------------------------------------
// A small DOM, enough for the panel renderers (zero innerHTML in the app, so createElement only).

class FakeNode {
  constructor(nodeType) { this.nodeType = nodeType; this.childNodes = []; this.parentNode = null; }
  get firstChild() { return this.childNodes[0] || null; }
  appendChild(child) { child.parentNode = this; this.childNodes.push(child); return child; }
  removeChild(child) { const i = this.childNodes.indexOf(child); if (i >= 0) this.childNodes.splice(i, 1); child.parentNode = null; return child; }
  append(...nodes) { for (const n of nodes) this.appendChild(typeof n === 'string' ? new FakeText(n) : n); }
}
class FakeText extends FakeNode {
  constructor(text) { super(3); this.textContent = text; }
}
class FakeElement extends FakeNode {
  constructor(tag) { super(1); this.tagName = tag.toUpperCase(); this.className = ''; this.attrs = {}; this.dataset = {}; this.listeners = {}; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  click() { for (const fn of this.listeners.click || []) fn({ preventDefault() {} }); }
  get textContent() { return this.childNodes.map((c) => c.textContent).join(''); }
  set textContent(v) { this.childNodes = [new FakeText(String(v))]; }
  get isConnected() { return true; }
  querySelector() { return null; }
  findAll(pred, out = []) {
    if (pred(this)) out.push(this);
    for (const c of this.childNodes) if (c instanceof FakeElement) c.findAll(pred, out);
    return out;
  }
}
const storage = new Map();
globalThis.Node = FakeNode;
globalThis.document = { createElement: (t) => new FakeElement(t), createTextNode: (t) => new FakeText(String(t)), querySelector: () => null };
globalThis.localStorage = {
  getItem: (k) => (storage.has(k) ? storage.get(k) : null),
  setItem: (k, v) => storage.set(k, String(v)),
  removeItem: (k) => storage.delete(k)
};

const { buildThread, threadStrings, threadTarget, THREAD_BODIES } = await import('../app/src/lib/thread.js');
const { mountThreadScopes } = await import('../app/src/lib/thread-scopes.js');
const { threadSection } = await import('../app/src/lib/detail-panel.js');
const { renderDetail } = await import('../app/src/lib/detail-renderers.js');
const { tracedText } = await import('../app/src/lib/trace-text.js');
const { vakriFromCalc, vakriMark } = await import('../app/src/lib/vedic-motion.js');
const startHere = await import('../app/src/lib/start-here.js');

const NY = { date: '1990-06-05', lat: 40.7128, lon: -74.006, place: 'New York' };
const EXACT = { ...NY, time: { certainty: 'exact', time: '09:30' } };
const UNKNOWN = { ...NY, time: { certainty: 'unknown' } };

const kebab = (b) => b.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
/** A panel target for each body, from the system that shows it. */
function targetFor(body) {
  if (body === 'earth') return { scope: 'hd', kind: 'planet', id: 'personality.earth' };
  if (body === 'ascendant' || body === 'midheaven') return { scope: 'tropical', kind: 'angle', id: body };
  return { scope: 'tropical', kind: 'planet', id: kebab(body) };
}

const handles = new Map();
function handleFor(person) {
  const key = person.time.certainty;
  if (!handles.has(key)) {
    handles.set(key, mountThreadScopes({ own: 'none', person, asOf: ASOF, now: NOW, origin: 'https://example.test' }));
  }
  return handles.get(key);
}

const DESIGN_SPHERES = new Set(['radiance', 'purpose', 'attraction', 'sq', 'vocation', 'culture']);

for (const [label, person] of [['exact', EXACT], ['unknown', UNKNOWN]]) {
  test(`Thread rows for all 15 bodies, ${label} time: five systems, Design apart, links that open`, () => {
    const h = handleFor(person);
    assert.equal(THREAD_BODIES.length, 15);
    for (const body of THREAD_BODIES) {
      const t = h.thread(targetFor(body));
      assert.ok(t, `${body}: a Thread`);
      assert.deepEqual(t.same.map((r) => r.system), ['tropical', 'hd', 'gk', 'places', 'vedic'], body);
      assert.ok(t.same.every((r) => r.moment === 'birth'), `${body}: only the birth moment under "the same position"`);
      assert.ok(t.design.every((r) => r.moment === 'design' && (r.system === 'hd' || r.system === 'gk')), `${body}: Design rows`);
      for (const r of t.same) {
        assert.ok(r.text && !/undefined|NaN|null/.test(r.text), `${body} ${r.system}: ${r.text}`);
        assert.ok(!(r.system === 'gk' && r.detail && DESIGN_SPHERES.has(r.detail.id)), `${body}: a Design sphere under the same position`);
        assert.doesNotMatch(r.text, /one of:|Gate gate|Key key/i, `${body} ${r.system}: each candidate once: ${r.text}`);
      }
      assert.equal(t.same.filter((r) => r.here).length + t.design.filter((r) => r.here).length, 1, `${body}: one "you are here"`);

      // Every row that links opens a real panel in its own system.
      for (const r of [...t.same, ...t.design].filter((x) => x.detail && !x.here)) {
        const res = renderDetail(r.detail.scope, r.detail.kind, r.detail.id, h.context(r.detail.scope));
        assert.ok(res?.title, `${body}: ${r.system} row opens ${r.detail.kind}:${r.detail.id}`);
      }
    }

    // The Moon: Gene Keys reads it only at the Design moment, so Attraction sits in the Design block.
    const moon = h.thread(targetFor('moon'));
    const gkMoon = moon.same.find((r) => r.system === 'gk');
    assert.equal(gkMoon.detail, null);
    assert.match(gkMoon.text, /only at the Design moment/);
    assert.ok(moon.design.some((r) => r.detail?.id === 'attraction'));
    assert.ok(!moon.same.some((r) => /Attraction/.test(r.text)));

    // Bodies a system does not use are plain text.
    const nep = h.thread(targetFor('neptune'));
    assert.equal(nep.same.find((r) => r.system === 'vedic').text, "Vedic doesn't use Neptune.");
    assert.equal(nep.same.find((r) => r.system === 'vedic').detail, null);
    const asc = h.thread(targetFor('ascendant'));
    assert.equal(asc.design.length, 0, 'no Design moment for an angle');
  });
}

test('Thread for the Sun reads one line per system, exact and unknown', () => {
  const exact = handleFor(EXACT).thread({ scope: 'tropical', kind: 'planet', id: 'sun' });
  const by = (t, s) => t.same.find((r) => r.system === s);
  assert.match(by(exact, 'tropical').text, /^\d+°\d{2}′ Gemini · House \d+$/);
  assert.equal(by(exact, 'tropical').here, true);
  assert.equal(by(exact, 'hd').text, 'Gate 35.4');
  assert.deepEqual(by(exact, 'hd').detail, { scope: 'hd', kind: 'planet', id: 'personality.sun' });
  assert.equal(by(exact, 'gk').text, "Key 35.4 · Life's Work");
  assert.equal(by(exact, 'places').text, 'MC, IC, AC and DC lines');
  assert.deepEqual(by(exact, 'places').detail, { scope: 'places', kind: 'line', id: 'sun-mc' });
  assert.match(by(exact, 'vedic').text, /Vrishabha \(Taurus\) · Rohini · House \d+$/);
  assert.deepEqual(exact.design.map((r) => r.text), ['Gate 63.6', 'Key 63.6 · Radiance']);
  assert.match(exact.note, /^One Sun, measured once\. Vedic counts from a different starting point, 23\.7° away/);

  const unknown = handleFor(UNKNOWN).thread({ scope: 'tropical', kind: 'planet', id: 'sun' });
  assert.equal(by(unknown, 'places').text, 'Lines need a birth time');
  assert.equal(by(unknown, 'places').detail, null, 'a left-out row is not a link');
  assert.equal(by(unknown, 'hd').text, 'Gate 35.3 or 35.4');
  const ascU = handleFor(UNKNOWN).thread({ scope: 'tropical', kind: 'angle', id: 'ascendant' });
  assert.equal(by(ascU, 'tropical').text, 'Needs a birth time');
  assert.equal(by(ascU, 'vedic').detail, null);
});

test('Thread from each system marks its own row and links the other four', () => {
  const h = handleFor(EXACT);
  const targets = [
    { scope: 'tropical', kind: 'planet', id: 'sun' },
    { scope: 'hd', kind: 'planet', id: 'personality.sun' },
    { scope: 'gk', kind: 'sphere', id: 'life-work' },
    { scope: 'places', kind: 'line', id: 'sun-asc' },
    { scope: 'vedic', kind: 'graha', id: 'sun' }
  ];
  for (const target of targets) {
    const t = h.thread(target);
    const here = t.same.find((r) => r.here);
    assert.equal(here?.system, target.scope, `${target.scope}: you are here`);
    assert.equal(t.same.filter((r) => r.detail && !r.here).length, 4, `${target.scope}: four other systems open`);
  }
  // A Design panel is "here" in the Design block.
  const design = h.thread({ scope: 'gk', kind: 'sphere', id: 'radiance' });
  assert.equal(design.design.find((r) => r.here)?.detail?.id, 'radiance');
  assert.equal(threadTarget('tropical', 'sign', 'gemini'), null, 'a sign is not one position');
  assert.equal(threadTarget('hd', 'channel', '13-33'), null);
  assert.equal(threadTarget('vedic', 'rashi', 'tula'), null);
});

test('Thread text: no "agree", "confirm", "match" and no count; HD comparison says Tropical frame', () => {
  for (const person of [EXACT, UNKNOWN]) {
    const h = handleFor(person);
    for (const body of THREAD_BODIES) {
      for (const s of threadStrings(h.thread(targetFor(body)))) {
        assert.doesNotMatch(s, /\b(agree\w*|confirm\w*|match\w*)\b/i, s);
        assert.doesNotMatch(s, /\b\d+\s*(of|\/)\s*\d+\b|\b\d+ (systems?|rows?|times)\b|\b(two|three|four|five) systems\b/i, `count: ${s}`);
      }
    }
  }
  const calc = computePerson(EXACT, {});
  const withCompare = buildThread(calc.natal, { scope: 'hd', kind: 'planet', id: 'personality.sun' }, { compare: true });
  assert.ok(withCompare.same.find((r) => r.system === 'hd').frame === 'Tropical frame');
});

test('threadSection: links are buttons naming their system; left-out rows are plain text', () => {
  const t = handleFor(UNKNOWN).thread({ scope: 'tropical', kind: 'planet', id: 'moon' });
  const node = threadSection(t);
  assert.equal(node.dataset.role, 'dp-thread');
  const rows = node.findAll((e) => /\bdp-thread-row\b/.test(e.className));
  assert.equal(rows.length, t.same.length + t.design.length);
  for (const r of rows) {
    if (r.dataset.thread === 'link') {
      assert.equal(r.tagName, 'BUTTON');
      assert.ok(r.dataset.detail && r.dataset.detailScope, 'a link names its system');
    } else {
      assert.equal(r.tagName, 'DIV', `${r.dataset.thread} row is text`);
      assert.equal(r.dataset.detail, undefined, 'a plain row carries no data-detail');
      assert.equal(r.findAll((e) => e.tagName === 'BUTTON').length, 0);
    }
  }
  const plain = rows.filter((r) => r.dataset.thread === 'plain').map((r) => r.textContent);
  assert.ok(plain.some((x) => /Lines need a birth time/.test(x)));
  assert.ok(rows.some((r) => r.dataset.thread === 'here' && /you are here/.test(r.textContent)));
  assert.match(node.textContent, /The same position, elsewhere/);
  assert.match(node.textContent, /About three months earlier \(Design\)/);
  assert.equal(node.findAll((e) => 'style' in e.attrs).length, 0, 'zero inline styles');
});

test('tracedText: Design can be left out; an open value names each candidate once', () => {
  const env = (person, body) => buildEnvelope({ kind: 'chord', body, person, now: NOW, detail: 'standard' });
  const n = (person, body, sys) => env(person, body).data.notations.find((x) => x.system === sys);
  assert.match(tracedText(n(EXACT, 'sun', 'hd')), / · Design /);
  assert.equal(tracedText(n(EXACT, 'sun', 'hd'), { design: false }), 'Gate 35.4');
  assert.equal(tracedText(n(UNKNOWN, 'moon', 'vedic')), 'Tula · Swati or Vishakha');
  const hd = tracedText(n(UNKNOWN, 'moon', 'hd'));
  assert.match(hd, /^Gate 28, 44 or 1 · Design 62, 56 or 31$/);
  assert.doesNotMatch(tracedText(n(UNKNOWN, 'venus', 'gk')), /one of|Key key/i);
});

// ---------------------------------------------------------------------------------------------
// The 117 natal placement notes (entries/w10p), each opened from its own panel. These generated births between them hold every
// center state, channel, type, definition, Midheaven sign and Lagna (found by a seeded search).

const COVER = [
  ['1992-04-18', '23:40', 25.77, -117.83], ['2010-09-24', '17:20', 40.27, -110.8], ['1986-03-06', '18:52', 46.28, -139.92],
  ['1977-09-11', '06:22', 55.25, 133.48], ['1973-06-23', '04:09', -16.86, -44.29], ['1980-12-14', '18:13', -2.68, 134.44],
  ['2005-04-16', '20:42', -41.67, 32.13], ['1947-09-12', '16:15', -9.13, -35.86], ['1973-12-13', '00:15', -39.05, 60.07],
  ['1940-04-08', '10:13', 41.4, -7.43], ['1983-11-18', '16:01', 11.49, -18.47], ['1980-08-09', '11:57', -30.82, 6.91],
  ['1993-11-17', '16:05', 57.1, -148.52], ['1959-06-23', '07:51', -26.83, 109.68], ['1972-06-01', '07:42', 44.15, 105.93],
  ['2019-08-25', '07:00', -24.5, 10.24], ['1950-07-06', '16:26', -16.51, 66.62], ['1968-05-07', '07:07', 10.18, 169.05],
  ['1996-07-24', '19:19', 2.32, -7.68], ['1977-05-20', '15:34', -13.52, -23.82], ['1942-05-11', '04:53', -19.62, 163.53],
  ['2002-08-18', '13:05', 54.24, 88.27], ['1942-08-09', '19:43', 59.15, 9.21], ['2010-03-04', '05:54', 40.86, -83.04],
  ['1965-11-22', '16:42', -31.14, 118.71], ['2005-10-07', '03:05', -25.63, -55.85], ['1997-10-28', '15:40', -38.97, 105.88],
  ['1971-06-24', '13:55', 60.59, 166.38], ['2014-09-10', '02:40', 44.36, -0.12], ['1997-01-09', '11:59', 52.47, 114.04],
  ['1995-11-04', '15:56', 36.88, 101.15], ['2017-09-23', '09:54', 45.95, 135.55]
];

test('all 117 natal placement notes open from their own panels', () => {
  const dir = join(ROOT, 'packages/editorial/entries/w10p');
  const want = new Set(readdirSync(dir).flatMap((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')).map((e) => e.id)));
  assert.equal(want.size, 117);

  const found = new Set();
  const take = (res) => { for (const id of res?.editorialIds || []) if (want.has(id)) found.add(id); };
  const CENTERS = ['head', 'ajna', 'throat', 'g', 'heart', 'sacral', 'spleen', 'solar', 'root'];
  for (const [date, time, lat, lon] of COVER) {
    const h = mountThreadScopes({ own: 'none', person: { date, time: { certainty: 'exact', time }, lat, lon }, asOf: ASOF, now: NOW });
    const trop = h.context('tropical');
    for (const p of ['mercury', 'venus', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune', 'pluto', 'north-node']) take(renderDetail('tropical', 'planet', p, trop));
    for (let i = 1; i <= 12; i++) take(renderDetail('tropical', 'house', String(i), trop));
    take(renderDetail('tropical', 'angle', 'midheaven', trop));
    const hd = h.context('hd');
    for (const c of CENTERS) take(renderDetail('hd', 'center', c, hd));
    for (const f of hd.chartEnv.data.facts.filter((x) => x.id.startsWith('natal.hd.channel.'))) {
      take(renderDetail('hd', 'channel', f.id.slice('natal.hd.channel.'.length), hd));
    }
    const typeFact = hd.chartEnv.data.facts.find((f) => f.id === 'natal.hd.type');
    if (typeof typeFact?.value === 'string') take(renderDetail('hd', 'type', typeFact.value, hd));
    const defFact = hd.chartEnv.data.facts.find((f) => f.id === 'natal.hd.definition');
    if (typeof defFact?.value === 'string') take(renderDetail('hd', 'definition', defFact.value, hd));
    const vedic = h.context('vedic');
    for (const g of ['sun', 'mercury', 'venus', 'mars', 'jupiter', 'saturn', 'rahu', 'ketu']) take(renderDetail('vedic', 'graha', g, vedic));
    take(renderDetail('vedic', 'lagna', 'self', vedic));
    h.destroy();
  }
  const missing = [...want].filter((id) => !found.has(id));
  assert.deepEqual(missing, [], `notes no panel opens: ${missing.join(', ')}`);
});

test('a center that varies by birth time shows no definite center note; a held one does', () => {
  const h = handleFor(UNKNOWN);
  const hd = h.context('hd');
  // Head varies across the unknown-time day for this birth; Throat is defined all day.
  assert.deepEqual(renderDetail('hd', 'center', 'head', hd).editorialIds, []);
  assert.deepEqual(renderDetail('hd', 'center', 'throat', hd).editorialIds, ['hd.center.throat.defined']);
});

// ---------------------------------------------------------------------------------------------
// Vedic ℞ without a noon guess

test('Vedic ℞ is read across the birth window; a planet that turns that day says so', () => {
  for (const f of ['app/src/views/systems/vedic-view.js', 'app/src/views/chart-facts.js']) {
    assert.doesNotMatch(readFileSync(join(ROOT, f), 'utf8'), /time: '12:00'/, `${f} still guesses noon`);
  }
  // Mercury stationed retrograde on 2023-04-21 (about 08:35 UTC); an unknown time in London spans it.
  const turning = computePerson({ date: '2023-04-21', time: { certainty: 'unknown' }, lat: 51.5, lon: -0.12 }, {});
  assert.equal(vakriFromCalc(turning).get('mercury'), 'changes');
  assert.equal(vakriMark('changes'), '℞ changes that day');
  const exact = computePerson({ date: '2023-04-21', time: { certainty: 'exact', time: '23:00' }, lat: 51.5, lon: -0.12 }, {});
  assert.equal(vakriFromCalc(exact).get('mercury'), true);
  // The test birth's Saturn is retrograde whatever the time, with no time substituted.
  for (const person of [EXACT, UNKNOWN, { ...NY, time: { certainty: 'approximate', window: { start: '06:00', end: '12:00' } } }]) {
    assert.equal(vakriFromCalc(computePerson(person, {})).get('saturn'), true);
  }
  const vedic = handleFor(UNKNOWN).context('vedic');
  assert.equal(vedic.retrogradeMap.get('saturn'), true, 'a Vedic panel opened from another system keeps its ℞');
});

// ---------------------------------------------------------------------------------------------
// Start Here on the other four systems

test('Start Here steps for Astrology, Gene Keys, Astrocartography and Vedic, exact and unknown', () => {
  const env = (system, person) => buildEnvelope({ kind: 'chart', system, person, now: NOW, asOf: ASOF, detail: 'full' });
  const a = startHere.buildAstrologySteps(env('tropical', EXACT));
  assert.deepEqual(a.map((s) => s.detail), ['planet:sun', 'planet:moon', 'angle:ascendant']);
  assert.equal(a[0].title, 'Sun in Gemini');
  assert.equal(a[1].title, 'Moon in Scorpio');
  assert.match(a[2].title, / rising$/);
  const au = startHere.buildAstrologySteps(env('tropical', UNKNOWN));
  assert.equal(au[0].title, 'Sun in Gemini', 'the Sun holds that day');
  assert.equal(au[2].subtitle, 'Needs a birth time');
  assert.equal(au[2].detail, 'angle:ascendant', 'still opens');

  const g = startHere.buildGeneKeysSteps(env('gk', EXACT));
  assert.deepEqual(g.map((s) => s.title), ["Life's Work, Key 35", 'Evolution, Key 5', 'Radiance, Key 63']);
  const gu = startHere.buildGeneKeysSteps(env('gk', UNKNOWN));
  assert.equal(gu[0].title, "Life's Work, Key 35");
  assert.equal(gu[2].title, 'Radiance, Key 63 or 22');

  const p = startHere.buildPlacesSteps(env('places', EXACT), { onFindCity: () => {} });
  assert.match(p[0].detail, /^line:[a-z]+-(mc|ic|asc|dsc)$/);
  assert.equal(p[0].subtitle, 'Your nearest line');
  assert.equal(p[1].detail, 'city:birth');
  assert.equal(typeof p[2].onClick, 'function');
  assert.equal(startHere.buildPlacesSteps(env('places', UNKNOWN)), null, 'no card without lines');

  const vEnv = env('vedic', EXACT);
  const v = startHere.buildVedicSteps(vEnv, undefined);
  assert.equal(v[0].title, 'Moon in Swati');
  assert.equal(v[1].detail, 'lagna:self');
  assert.equal(v[2].detail, undefined, 'the period fills in when it arrives');
  const era = buildEnvelope({ kind: 'timing', person: EXACT, now: NOW, asOf: ASOF, detail: 'standard', scan: 'hero' }).data.era;
  const v2 = startHere.buildVedicSteps(vEnv, era);
  assert.match(v2[2].detail, /^dasha:[a-z]+$/);
  assert.match(v2[2].title, / period$/);
  const vu = startHere.buildVedicSteps(env('vedic', UNKNOWN), null);
  assert.equal(vu[0].title, 'Moon in Swati or Vishakha');
  assert.equal(vu[1].subtitle, 'Needs a birth time');
  assert.equal(vu[2].subtitle, 'Needs a birth time');
});

test('Start Here card: one per system, dismissed and restored on its own key', () => {
  storage.clear();
  const steps = [{ step: 'Step 1', title: 'A', subtitle: 'a', detail: 'planet:sun' }, { step: 'Step 2', title: 'B', subtitle: 'b' }];
  const card = startHere.renderStartHereCard({ system: 'gk', heading: 'Gene Keys', steps });
  const find = (pred) => card.findAll(pred);
  assert.equal(find((e) => e.dataset.role === 'gk-starthere').length, 1);
  assert.equal(card.dataset.role, 'gk-starthere-wrap');
  assert.equal(find((e) => e.dataset.startHereStep === '1')[0].tagName, 'BUTTON');
  assert.equal(find((e) => e.dataset.startHereStep === '2')[0].tagName, 'DIV', 'a step with nothing to open is text');
  find((e) => e.dataset.action === 'starthere-dismiss')[0].click();
  assert.equal(storage.get('obc_gk_starthere_dismissed_v1'), '1');
  assert.equal(find((e) => e.dataset.role === 'gk-starthere').length, 0);
  assert.equal(startHere.isStartHereDismissed('vedic'), false, 'other systems keep their card');
  find((e) => e.dataset.action === 'starthere-restore')[0].click();
  assert.equal(storage.has('obc_gk_starthere_dismissed_v1'), false);
  assert.equal(find((e) => e.dataset.role === 'gk-starthere').length, 1);
});

test('no nominal value shown as certain; an exact time never "changes"; window wording; Design-only gates', () => {
  // Start Here: a rising sign that changes inside the window lists both, nominal or not.
  const env = { data: { facts: [
    { id: 'natal.tropical.sun', value: { sign: 'Leo' }, sensitivity: 'invariant' },
    { id: 'natal.tropical.moon', value: { sign: 'Aries' }, sensitivity: 'timeSensitive', alternatives: [{ sign: 'Taurus' }], stable: null },
    { id: 'natal.tropical.ascendant', value: { sign: 'Leo' }, sensitivity: 'timeSensitive', alternatives: [{ sign: 'Virgo' }] }
  ] } };
  const steps = startHere.buildAstrologySteps({ ...env, uncertainty: { birthTime: { certainty: 'approximate' } } });
  assert.equal(steps[1].title, 'Moon in Aries or Taurus');
  assert.equal(steps[2].title, 'Leo or Virgo rising');
  // An exact time keeps its value, as the facts beside the card do.
  const exactSteps = startHere.buildAstrologySteps({ ...env, uncertainty: { birthTime: { certainty: 'exact' } } });
  assert.equal(exactSteps[2].title, 'Leo rising');
  // A Lagna that changes keeps its western names.
  const lagna = startHere.buildVedicSteps({ uncertainty: { birthTime: { certainty: 'approximate' } }, data: { facts: [
    { id: 'natal.vedic.ascendant', value: { sign: 'Vrishchika', westernName: 'Scorpio' }, sensitivity: 'timeSensitive', alternatives: [{ sign: 'Dhanu' }] }
  ] } }, null);
  assert.equal(lagna[1].title, 'Vrishchika (Scorpio) or Dhanu (Sagittarius) rising');

  // Vakri: three exact samples straddling a station still give one answer.
  const charts = (lons) => lons.map((l) => ({ vedic: { positions: { mercury: { longitude: l } } } }));
  const exact = vakriFromCalc({ person: { time: { certainty: 'exact' } }, natal: { charts: charts([10.0002, 10.0001, 10.0003]) } });
  assert.equal(exact.get('mercury'), false);
  const windowed = vakriFromCalc({ person: { time: { certainty: 'approximate' } }, natal: { charts: charts([10.0002, 10.0001, 10.0003]) } });
  assert.equal(windowed.get('mercury'), 'changes');
  assert.equal(vakriMark('changes', 'approximate'), '℞ changes within the birth window');
  assert.equal(vakriMark('changes', 'unknown'), '℞ changes that day');

  // A gate held only at the Design moment follows its Design planet.
  const h = handleFor(EXACT);
  const hd = h.context('hd');
  const designOnly = hd.chartEnv.data.facts.find((f) => /^natal\.hd\.design\./.test(f.id) && f.value?.gate != null
    && !hd.chartEnv.data.facts.some((p) => p.id.startsWith('natal.hd.personality.') && p.value?.gate === f.value.gate));
  assert.ok(designOnly, 'fixture has a Design-only gate');
  const gate = renderDetail('hd', 'gate', String(designOnly.value.gate), hd);
  const section = gate.sections.find((s) => s?.dataset?.role === 'dp-thread' || /The same position/.test(s?.textContent || ''));
  assert.ok(section, `Gate ${designOnly.value.gate} has a Thread`);
});
