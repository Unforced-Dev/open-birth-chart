/**
 * Western Astrology Interactive Wheel + Vedic D1/D9 Navamsha & Detail Panels Tests
 * (`tests/astrology-and-vedic-interactive.test.js`).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calculateAstrology } from 'natalengine';
import { buildEnvelope, assertNeutralText } from '@natal/contract';
import { renderTropicalWheelPlate } from '@natal/plates/wheel';
import { renderVedicPlate, computeNavamsha, computeNavamshaLon, RASHI } from '@natal/plates/vedic';
import { parseSvg } from '../packages/plates/tests/helpers/svg.js';
import fx from '../packages/contract/fixtures/births.json' with { type: 'json' };

const INGRID = {
  name: 'Ingrid Solheim',
  date: '1985-12-21',
  time: { certainty: 'exact', time: '10:15' },
  iana: 'Europe/Oslo',
  lat: 69.6492,
  lon: 18.9553,
  place: 'Tromsø, Norway'
};

const SAM_UNKNOWN = {
  name: 'Sam Deshmukh',
  date: '1975-11-05',
  time: { certainty: 'unknown' },
  iana: 'Asia/Kolkata',
  lat: 19.076,
  lon: 72.8777,
  place: 'Mumbai, India'
};

const NOW = new Date('2026-12-16T09:00:00Z');

// Minimal DOM shim for testing pure CSP-safe detail renderers in Node
function createMiniDom() {
  class FakeNode {
    constructor(name) { this.nodeName = name; this.tagName = name; this.parentNode = null; this.childNodes = []; }
    appendChild(child) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.childNodes.push(child);
      return child;
    }
    append(...nodes) {
      for (const n of nodes) {
        if (typeof n === 'string') this.appendChild(doc.createTextNode(n));
        else if (n) this.appendChild(n);
      }
    }
    removeChild(child) {
      const i = this.childNodes.indexOf(child);
      if (i >= 0) { this.childNodes.splice(i, 1); child.parentNode = null; }
      return child;
    }
  }
  class FakeText extends FakeNode {
    constructor(t) { super('#text'); this.textContent = String(t); }
  }
  class FakeElement extends FakeNode {
    constructor(tag) {
      super(String(tag).toUpperCase());
      this.attributes = new Map();
      this.className = '';
      this.hidden = false;
      const self = this;
      this.dataset = new Proxy({}, {
        get(_, prop) {
          return self.attributes.get('data-' + String(prop).replace(/[A-Z]/g, (m) => '-' + m.toLowerCase()));
        },
        set(_, prop, val) {
          self.attributes.set('data-' + String(prop).replace(/[A-Z]/g, (m) => '-' + m.toLowerCase()), String(val));
          return true;
        }
      });
    }
    setAttribute(k, v) {
      if (k === 'class') this.className = String(v);
      else this.attributes.set(k, String(v));
    }
    getAttribute(k) {
      if (k === 'class') return this.className;
      return this.attributes.has(k) ? this.attributes.get(k) : null;
    }
    hasAttribute(k) { return this.attributes.has(k); }
    get textContent() { return this.childNodes.map((c) => c.textContent).join(''); }
    set textContent(v) { this.childNodes = []; if (v != null && v !== '') this.appendChild(new FakeText(v)); }
  }
  const doc = {
    createElement: (tag) => new FakeElement(tag),
    createTextNode: (t) => new FakeText(t),
    querySelector: () => null,
    querySelectorAll: () => []
  };
  const prevDoc = globalThis.document;
  const prevNode = globalThis.Node;
  globalThis.document = doc;
  globalThis.Node = FakeNode;
  return {
    restore() {
      if (prevDoc === undefined) delete globalThis.document; else globalThis.document = prevDoc;
      if (prevNode === undefined) delete globalThis.Node; else globalThis.Node = prevNode;
    }
  };
}

function collectNodes(sections) {
  const els = [];
  const texts = [];
  const walk = (n) => {
    if (!n) return;
    if (Array.isArray(n)) { n.forEach(walk); return; }
    if (typeof n === 'string') { texts.push(n); return; }
    if (n.nodeName === '#text') { texts.push(n.textContent); return; }
    els.push(n);
    for (const c of n.childNodes || []) walk(c);
  };
  walk(sections);
  return { els, text: texts.join(' ') };
}

// ---------------------------------------------------------------------------
// 1. Parashara Navamsha (D9) mathematics & golden Ingrid Solheim verification
// ---------------------------------------------------------------------------

test('computeNavamsha: Parashara element-start rule equals continuous 108-pada zodiac across all 3,600 0.1° steps', () => {
  for (let i = 0; i < 3600; i++) {
    const lon = i / 10;
    const res = computeNavamsha(lon);
    assert.ok(res, `lon=${lon}`);
    const expectedIdx = Math.floor((lon * 9) / 30) % 12;
    assert.equal(res.d9Idx, expectedIdx, `lon=${lon}: got ${res.d9Idx}, expected ${expectedIdx}`);
    assert.equal(res.sign, RASHI[expectedIdx]);
    assert.ok(res.pada >= 1 && res.pada <= 9);
    assert.equal(res.vargottama, res.rashiIdx === res.d9Idx);
  }
  // Movable/Fixed/Dual start signs check (pada 1)
  assert.equal(computeNavamshaLon(0.5).sign, 'Mesha');      // Movable Aries -> Aries
  assert.equal(computeNavamshaLon(30.5).sign, 'Makara');    // Fixed Taurus -> 9th (Capricorn)
  assert.equal(computeNavamshaLon(60.5).sign, 'Tula');      // Dual Gemini -> 5th (Libra)
  assert.equal(computeNavamshaLon(90.5).sign, 'Karka');     // Movable Cancer -> Cancer
  // Vargottama occurs on Pada 1 of Movable, Pada 5 of Fixed, Pada 9 of Dual
  assert.equal(computeNavamshaLon(1.0).vargottama, true);          // Mesha P1
  assert.equal(computeNavamshaLon(30 + 14.5).vargottama, true);    // Vrishabha P5
  assert.equal(computeNavamshaLon(60 + 28.0).vargottama, true);    // Mithuna P9
});

test('computeNavamsha(env): Ingrid Solheim exact D9 signs, houses, Vargottama Moon/Mercury & independent D9 Lagna ±15 min uncertainty', () => {
  const vedicEnv = buildEnvelope({ kind: 'chart', system: 'vedic', person: INGRID, now: NOW, detail: 'full' });
  const d9 = computeNavamsha(vedicEnv);
  assert.ok(d9, 'computeNavamsha returns structured D9 result');

  // D1 Lagna is Vrishabha (invariant), while D9 Lagna is Kumbha and independently time-sensitive (Meena at -15 min)!
  const ascFact = vedicEnv.data.facts.find((f) => f.id === 'natal.vedic.ascendant');
  assert.equal(ascFact.value.sign, 'Vrishabha');
  assert.equal(ascFact.sensitivity, 'invariant', 'D1 Lagna stays invariant across ±15 min');
  assert.equal(d9.lagna.sign, 'Kumbha');
  assert.equal(d9.lagna.westernName, 'Aquarius');
  assert.equal(d9.lagna.pada, 2);
  assert.equal(d9.lagna.house, 1);
  assert.equal(d9.lagna.sensitivity, 'timeSensitive', 'D9 Lagna flips independently at high latitude');
  assert.deepEqual(d9.lagna.alternatives, ['Meena']);

  // Golden table of expected values
  const expected = {
    sun:     { sign: 'Vrishabha',  pada: 2, house: 4,  vargottama: false },
    moon:    { sign: 'Mesha',      pada: 1, house: 3,  vargottama: true  },
    mars:    { sign: 'Makara',     pada: 4, house: 12, vargottama: false },
    mercury: { sign: 'Vrishchika', pada: 5, house: 10, vargottama: true  },
    jupiter: { sign: 'Karka',      pada: 7, house: 6,  vargottama: false },
    venus:   { sign: 'Meena',      pada: 9, house: 2,  vargottama: false },
    saturn:  { sign: 'Tula',       pada: 4, house: 9,  vargottama: false },
    rahu:    { sign: 'Simha',      pada: 5, house: 7,  vargottama: false },
    ketu:    { sign: 'Kumbha',     pada: 5, house: 1,  vargottama: false }
  };
  for (const [g, exp] of Object.entries(expected)) {
    const got = d9.grahas[g];
    assert.ok(got, `graha ${g}`);
    assert.equal(got.sign, exp.sign, `${g} D9 sign`);
    assert.equal(got.pada, exp.pada, `${g} D1 pada`);
    assert.equal(got.house, exp.house, `${g} D9 house`);
    assert.equal(got.vargottama, exp.vargottama, `${g} Vargottama`);
  }
  assert.deepEqual([...d9.vargottama].sort(), ['mercury', 'moon']);
});

test('computeNavamsha(env): unknown birth time omits D9 Lagna honestly while keeping invariant D9 grahas; wide approx window omits >=3-candidate D9 Lagna', () => {
  const samEnv = buildEnvelope({ kind: 'chart', system: 'vedic', person: SAM_UNKNOWN, now: NOW, detail: 'full' });
  const samD9 = computeNavamsha(samEnv);
  assert.equal(samD9.lagna, null);
  assert.equal(samD9.lagnaOmitted, true);
  assert.equal(samD9.grahas.sun.sign !== null, true, 'Sun D9 is invariant across day');
  assert.equal(samD9.grahas.sun.house, null, 'No D9 house without D9 Lagna');
  assert.equal(samD9.grahas.moon.sensitivity, 'timeSensitive', 'Moon D9 shifts across 24h');
  assert.ok(samD9.grahas.moon.alternatives.length >= 2);

  // Wide 3-hour approximate window (approx-denver-3h) spans > 2 D9 Lagna signs -> omits D9 Lagna honestly
  const approxBirth = fx.births.find((b) => b.id === 'approx-denver-3h');
  const approxEnv = buildEnvelope({ kind: 'chart', system: 'vedic', person: approxBirth.person, now: approxBirth.now, detail: 'full' });
  const approxD9 = computeNavamsha(approxEnv);
  assert.equal(approxD9.lagna, null);
  assert.equal(approxD9.lagnaOmitted, true);
  assert.match(approxD9.lagnaReason, /candidates/i);
});

// ---------------------------------------------------------------------------
// 2. Interactive Wheel & Vedic D1/D9 SVG Plates (Light & Dark themes)
// ---------------------------------------------------------------------------

test('renderTropicalWheelPlate: dark theme, accessible hit targets, aspect keys, zero inline styles', () => {
  const env = buildEnvelope({ kind: 'chart', system: 'tropical', person: INGRID, now: NOW, detail: 'full' });
  const lightSvg = renderTropicalWheelPlate(env, { bare: true, frameless: true, theme: 'light' });
  const darkSvg = renderTropicalWheelPlate(env, { bare: true, frameless: true, theme: 'dark' });

  assert.match(darkSvg, /data-theme="dark"/);
  assert.notEqual(darkSvg, lightSvg);
  assert.doesNotMatch(darkSvg, /(?:^|\s)style="/);
  assert.doesNotMatch(lightSvg, /(?:^|\s)style="/);

  const parsed = parseSvg(darkSvg);
  // Planets, signs, houses, angles, and aspects all expose data-detail + tabindex + role="button" + aria-label
  const details = parsed.elements.filter((el) => el.attrs['data-detail']);
  assert.ok(details.some((el) => el.attrs['data-detail'] === 'planet:sun' && el.attrs.role === 'button' && el.attrs.tabindex === '0' && el.attrs['aria-label']));
  assert.ok(details.some((el) => el.attrs['data-detail'] === 'sign:sagittarius' && el.attrs.role === 'button'));
  assert.ok(details.some((el) => el.attrs['data-detail'] === 'house:1' && el.attrs.role === 'button'));
  assert.ok(details.some((el) => /^aspect:[a-z-]+-(square|trine|sextile|opposition)-[a-z-]+$/.test(el.attrs['data-detail']) && el.attrs.role === 'button'));
  assert.ok(details.some((el) => el.attrs['data-detail'] === 'angle:ascendant' && el.attrs.role === 'button'));
  const hitCircles = parsed.elements.filter((el) => (el.attrs.class || '').includes('wheel-planet-hit'));
  assert.ok(hitCircles.length >= 10 && hitCircles.every((el) => +el.attrs.r >= 10 && +el.attrs.r <= 15));
  for (let i = 0; i < hitCircles.length; i++) {
    for (let j = i + 1; j < hitCircles.length; j++) {
      const a = hitCircles[i], b = hitCircles[j];
      const d = Math.hypot(+a.attrs.cx - +b.attrs.cx, +a.attrs.cy - +b.attrs.cy);
      assert.ok(d >= +a.attrs.r + +b.attrs.r - 0.1, `planet hit targets overlap: ${d} < ${+a.attrs.r + +b.attrs.r}`);
    }
  }
  assert.ok(parsed.elements.some((el) => (el.attrs.class || '').includes('wheel-aspect-hit') && el.attrs['stroke-width'] === '12'));
  assert.doesNotThrow(() => assertNeutralText(darkSvg, { mask: ['Ingrid Solheim', 'Tromsø, Norway'] }));
});

test('renderVedicPlate: D1 & D9 in South & North Indian layouts, dark theme, Vargottama marker, interactive attributes', () => {
  const vedicEnv = buildEnvelope({ kind: 'chart', system: 'vedic', person: INGRID, now: NOW, detail: 'full' });
  const timingEnv = buildEnvelope({ kind: 'timing', person: INGRID, now: NOW, detail: 'standard', scan: 'hero' });

  for (const style of ['south', 'north']) {
    for (const varga of ['D1', 'D9']) {
      for (const theme of ['light', 'dark']) {
        const svg = renderVedicPlate(vedicEnv, { style, varga, theme, bare: true, frameless: true });
        const parsed = parseSvg(svg);
        assert.doesNotMatch(svg, /(?:^|\s)style="/);
        if (theme === 'dark') assert.match(svg, /data-theme="dark"/);
        const chartG = parsed.elements.find((el) => el.attrs['data-role'] === 'chart');
        assert.equal(chartG.attrs['data-division'], varga.toLowerCase());
        assert.equal(chartG.attrs['data-style'], style);
        // Interactive Rāśi, Graha, and Lagna hit targets
        assert.ok(parsed.elements.some((el) => el.attrs['data-detail'] === 'rashi:mesha' && el.attrs.role === 'button'));
        assert.ok(parsed.elements.some((el) => el.attrs['data-detail'] === 'graha:moon' && el.attrs.role === 'button'));
        assert.ok(parsed.elements.some((el) => el.attrs['data-detail'] === 'lagna:self' && el.attrs.role === 'button'));
        if (varga === 'D9') {
          if (style === 'south') assert.ok(svg.includes('Navamsha (D9)'));
          assert.ok(svg.includes('D9 Lagna'));
          assert.ok(svg.includes('>V</tspan>'), `${style}/${theme}: Vargottama superscript V present`);
        }
        assert.doesNotThrow(() => assertNeutralText(svg, { mask: ['Ingrid Solheim', 'Tromsø, Norway'] }));
      }
    }
  }

  // Full plate (print/PNG) with Dasha strip emits data-detail="dasha:..." and dark theme
  const fullDark = renderVedicPlate(vedicEnv, { style: 'south', varga: 'D9', theme: 'dark', timing: timingEnv });
  assert.match(fullDark, /data-detail="dasha:[a-z]+"/);
  assert.match(fullDark, /±15 min: D9 Lagna in Meena shifts all D9 houses by 1\./);
});

// ---------------------------------------------------------------------------
// 3. Western Astrology Detail Panel Renderer (`astrology-details.js`)
// ---------------------------------------------------------------------------

test('renderAstrologyDetail: planet, sign, house, aspect, angle + .dlink integrity + unknown-time honesty + neutral IP wall', async () => {
  const dom = createMiniDom();
  try {
    const { renderAstrologyDetail, essentialDignity, SIGN_ORDER } = await import('../app/src/lib/details/astrology-details.js');
    const env = buildEnvelope({ kind: 'chart', system: 'tropical', person: INGRID, now: NOW, detail: 'full' });
    const ctx = {
      env,
      houseSystem: 'whole-sign',
      retrogradeMap: new Map([['mercury', false], ['saturn', false]]),
      aspectPhaseMap: new Map()
    };

    // Essential dignities sanity
    assert.equal(essentialDignity('sun', 'leo').status, 'Domicile');
    assert.equal(essentialDignity('sun', 'aries').status, 'Exaltation');
    assert.equal(essentialDignity('sun', 'aquarius').status, 'Detriment');
    assert.equal(essentialDignity('sun', 'libra').status, 'Fall');
    assert.equal(essentialDignity('sun', 'sagittarius').status, 'Peregrine');

    // Planet Sun: renders sign, degree, house, ruler, and clickable aspects + partner planets
    const sunRes = renderAstrologyDetail('planet', 'sun', ctx);
    assert.ok(sunRes);
    assert.match(sunRes.title, /Sun in Sagittarius/);
    assert.deepEqual(sunRes.pin, { kind: 'planet', id: 'sun' });
    assert.deepEqual(sunRes.editorialIds, ['natal.tropical.sun.sagittarius']);
    const sunCol = collectNodes(sunRes.sections);
    assert.equal(sunCol.els.filter((e) => e.hasAttribute('style')).length, 0);
    assert.ok(sunCol.els.some((e) => e.getAttribute('data-detail') === 'sign:sagittarius'));
    assert.ok(sunCol.els.some((e) => e.getAttribute('data-detail') === 'planet:jupiter'), 'Sign ruler Jupiter .dlink');
    assert.ok(sunCol.els.some((e) => /^aspect:/.test(e.getAttribute('data-detail') || '')), 'Active aspect .dlink');

    // Verify EVERY .dlink across planet, sign, house, aspect, angle resolves back to a valid detail panel
    const roots = [
      ['planet', 'sun'], ['planet', 'moon'], ['planet', 'saturn'], ['planet', 'south-node'],
      ...SIGN_ORDER.map((s) => ['sign', s]),
      ...Array.from({ length: 12 }, (_, i) => ['house', String(i + 1)]),
      ['angle', 'ascendant'], ['angle', 'midheaven']
    ];
    const firstAspect = env.data.geometry.aspects[0];
    roots.push(['aspect', `${firstAspect.a}-${firstAspect.aspect}-${firstAspect.b}`]);
    // Also verify pipe-delimited alias format
    assert.ok(renderAstrologyDetail('aspect', `${firstAspect.a}|${firstAspect.b}|${firstAspect.aspect}`, ctx));

    let checkedLinks = 0;
    for (const [k, id] of roots) {
      const res = renderAstrologyDetail(k, id, ctx);
      assert.ok(res, `root ${k}:${id} rendered`);
      const { els, text } = collectNodes(res.sections);
      assert.equal(els.filter((e) => e.hasAttribute('style')).length, 0, `${k}:${id} zero inline styles`);
      assert.doesNotThrow(() => assertNeutralText(`${res.label} ${res.title} ${text}`), `${k}:${id} neutral wall`);
      for (const node of els) {
        const ref = node.getAttribute('data-detail');
        if (!ref) continue;
        const idx = ref.indexOf(':');
        const lk = ref.slice(0, idx);
        const lid = ref.slice(idx + 1);
        const target = renderAstrologyDetail(lk, lid, ctx);
        assert.ok(target, `broken .dlink "${ref}" inside ${k}:${id}`);
        checkedLinks++;
      }
    }
    assert.ok(checkedLinks > 40, `verified ${checkedLinks} clickable .dlink targets`);

    // Unknown birth time: House detail explains uncertainty honestly
    const samEnv = buildEnvelope({ kind: 'chart', system: 'tropical', person: SAM_UNKNOWN, now: NOW, detail: 'full' });
    const samHouse = renderAstrologyDetail('house', '10', { env: samEnv });
    const samText = collectNodes(samHouse.sections).text;
    assert.match(samText, /birth time is unknown/i);
  } finally {
    dom.restore();
  }
});

// ---------------------------------------------------------------------------
// 3b. Astronomical Accuracy: Aspect Applying/Separating, Lunar Nodes & Chiron Motion
// ---------------------------------------------------------------------------

test('computeAstroMotionAndPhases computes exact applying/separating & wrap-safe arcs for Ingrid Solheim', async () => {
  const {
    minimalArcDeg,
    wrapDeltaDeg,
    isAspectApplying,
    isBodyRetrograde,
    computeAstroMotionAndPhases,
    nominalBirthUtMs,
    renderAstrologyDetail
  } = await import('../app/src/lib/details/astrology-details.js');

  // Wrap-safe geometry primitives across 0°/360°
  assert.equal(minimalArcDeg(359, 1), 2);
  assert.equal(minimalArcDeg(1, 359), 2);
  assert.equal(minimalArcDeg(269.5, 24.5), 115);
  assert.equal(wrapDeltaDeg(0.5, 359.5), 1);
  assert.equal(wrapDeltaDeg(359.5, 0.5), -1);

  const env = buildEnvelope({ kind: 'chart', system: 'tropical', person: INGRID, now: NOW, detail: 'full' });
  const aspects = env.data.geometry.aspects;
  const { retrogradeMap, aspectPhaseMap, birthUtMs } = computeAstroMotionAndPhases(INGRID, aspects, env);
  assert.equal(birthUtMs, Date.UTC(1985, 11, 21, 9, 15));

  // Ingrid Solheim (1985-12-21 10:15 Tromsø = 09:15 UTC):
  // - Moon (24°52' Ari, ~12°/day) trine Sun (29°27' Sag, ~1°/day): 115.41° -> 115.86° (+1h), closing toward 120° -> Applying
  assert.equal(aspectPhaseMap.get('sun|moon|trine'), true, 'Sun–Moon trine MUST be Applying');
  assert.equal(aspectPhaseMap.get('moon|sun|trine'), true, 'Moon–Sun symmetric key Applying');
  // - Venus direct (22°27' Sag, ~1.25°/day) conjunct Sun (29°27' Sag, ~1.02°/day): 7.01° -> 7.00° (+1h) -> Applying
  assert.equal(aspectPhaseMap.get('sun|venus|conjunction'), true, 'Sun–Venus conjunction MUST be Applying');
  // - Sun (29°27' Sag) conjunct Neptune (3°11' Cap): 3.73° -> 3.69° (+1h) -> Applying
  assert.equal(aspectPhaseMap.get('sun|neptune|conjunction'), true, 'Sun–Neptune conjunction MUST be Applying');
  // - Sun (269.45°) sextile Mars (214.06°): separation is 55.39° (< 60°), Sun moves faster (+1.02°/day vs +0.62°/day),
  //   so separation grows toward exact 60° sextile on Jan 2, 1986 -> Applying (4.609° -> 4.593° in +1h)
  assert.equal(aspectPhaseMap.get('sun|mars|sextile'), true, 'Sun–Mars sextile (55.39° -> 60°) is Applying');

  // True Separating aspects on Ingrid Solheim:
  assert.equal(aspectPhaseMap.get('mars|neptune|sextile'), false, 'Mars–Neptune sextile is Separating');
  assert.equal(aspectPhaseMap.get('moon|venus|trine'), false, 'Moon–Venus trine is Separating');
  assert.equal(aspectPhaseMap.get('venus|uranus|conjunction'), false, 'Venus–Uranus conjunction is Separating');
  assert.equal(aspectPhaseMap.get('mercury|saturn|conjunction'), false, 'Mercury–Saturn conjunction is Separating');
  assert.equal(aspectPhaseMap.get('moon|uranus|trine'), false, 'Moon–Uranus trine is Separating');

  // Direct helper parity with dt = +1h
  assert.equal(isAspectApplying('sun', 'moon', 'trine', birthUtMs), true);
  assert.equal(isAspectApplying('sun', 'venus', 'conjunction', birthUtMs), true);
  assert.equal(isAspectApplying('sun', 'neptune', 'conjunction', birthUtMs), true);
  assert.equal(isAspectApplying('mars', 'neptune', 'sextile', birthUtMs), false);

  // Lunar Nodes & Chiron motion (real t + 12h vs t - 12h wrap-safe delta):
  // - Chiron is retrograde on 1985-12-21
  assert.equal(retrogradeMap.get('chiron'), true, 'Ingrid Chiron is Retrograde');
  // - True Node on 1985-12-21 is in a brief genuine direct oscillation (+0.019°/day),
  //   while 6 days earlier (1985-12-15) and on Sydney (1978-02-03) / Denver (1992-10-10) it is Retrograde
  assert.equal(isBodyRetrograde('north-node', Date.UTC(1985, 11, 21, 9, 15)), false);
  assert.equal(isBodyRetrograde('south-node', Date.UTC(1985, 11, 21, 9, 15)), false);
  assert.equal(isBodyRetrograde('north-node', Date.UTC(1985, 11, 15, 9, 15)), true, 'True North Node Retrograde on 1985-12-15');
  assert.equal(isBodyRetrograde('south-node', Date.UTC(1985, 11, 15, 9, 15)), true, 'True South Node Retrograde on 1985-12-15');
  const sydney = fx.births.find((b) => b.id === 'exact-sydney').person;
  const sydneyUt = nominalBirthUtMs(sydney);
  assert.equal(isBodyRetrograde('north-node', sydneyUt), true, 'Sydney fixture True North Node is Retrograde');
  assert.equal(isBodyRetrograde('south-node', sydneyUt), true, 'Sydney fixture True South Node is Retrograde');
  assert.equal(isBodyRetrograde('sun', birthUtMs), null, 'Sun never has retrograde motion');
  assert.equal(isBodyRetrograde('moon', birthUtMs), null, 'Moon never has retrograde motion');

  // Detail Panel renders accurate Applying/Separating & Chiron precision note
  const dom = createMiniDom();
  try {
    const ctx = {
      env,
      houseSystem: 'whole-sign',
      retrogradeMap,
      aspectPhaseMap,
      chiron: { sign: 'Gemini', degree: 11.4, house: 2, retrograde: true }
    };
    const sunRes = renderAstrologyDetail('planet', 'sun', ctx);
    const sunText = collectNodes(sunRes.sections).text;
    assert.match(sunText, /Trine.*Moon.*Applying/);
    assert.match(sunText, /Conjunction.*Venus.*Applying/);
    assert.match(sunText, /Conjunction.*Neptune.*Applying/);
    assert.doesNotMatch(sunText, /Trine.*Moon.*Separating/);
    assert.doesNotMatch(sunText, /Conjunction.*Venus.*Separating/);

    const chironRes = renderAstrologyDetail('planet', 'chiron', ctx);
    const chironText = collectNodes(chironRes.sections).text;
    assert.match(chironRes.title, /11°/);
    assert.match(chironText, /0\.5°/);
    assert.match(chironText, /Retrograde/);
  } finally {
    dom.restore();
  }
});

test('vendored natalengine@1.8.2 calculateAstrology and downstream contract return exact applying & retrograde', () => {
  // Ingrid Solheim: 1985-12-21 10:15 Europe/Oslo (UTC+1), Tromsø
  const astro = calculateAstrology('1985-12-21', 10.25, 1, 69.6492, 18.9553, { houseSystem: 'whole-sign' });
  const findAspect = (p1, p2) => astro.aspects.find(
    (a) => (a.planet1 === p1 && a.planet2 === p2) || (a.planet1 === p2 && a.planet2 === p1)
  );

  // Applying pairs on Ingrid Solheim
  for (const [p1, p2] of [
    ['sun', 'moon'],
    ['sun', 'venus'],
    ['sun', 'neptune'],
    ['sun', 'mars']
  ]) {
    const asp = findAspect(p1, p2);
    assert.ok(asp, `expected major aspect between ${p1} and ${p2}`);
    assert.equal(asp.applying, true, `${p1}–${p2} (${asp.aspect}) must be applying: true`);
  }

  // Separating pairs on Ingrid Solheim
  for (const [p1, p2] of [
    ['mars', 'neptune'],
    ['moon', 'venus'],
    ['venus', 'uranus'],
    ['mercury', 'saturn'],
    ['moon', 'uranus']
  ]) {
    const asp = findAspect(p1, p2);
    assert.ok(asp, `expected major aspect between ${p1} and ${p2}`);
    assert.equal(asp.applying, false, `${p1}–${p2} (${asp.aspect}) must be applying: false`);
  }

  // True North Node direct oscillation on 1985-12-21 vs retrograde on 1985-12-15
  assert.equal(astro.nodes.north.retrograde, false, 'Ingrid North Node on 1985-12-21 is direct (retrograde: false)');
  assert.equal(typeof astro.nodes.north.speedDegPerDay, 'number');
  assert.ok(astro.nodes.north.speedDegPerDay > 0, 'Ingrid North Node speedDegPerDay > 0 on 1985-12-21');

  const earlier = calculateAstrology('1985-12-15', 10.25, 1, 69.6492, 18.9553, { houseSystem: 'whole-sign' });
  assert.equal(earlier.nodes.north.retrograde, true, 'North Node on 1985-12-15 is retrograde: true');
  assert.ok(earlier.nodes.north.speedDegPerDay < 0, 'North Node speedDegPerDay < 0 on 1985-12-15');

  // Downstream @natal/contract propagation (used by MCP get_chart / get_profile & API /api/v1/chart)
  const chartEnv = buildEnvelope({ kind: 'chart', system: 'tropical', person: INGRID, now: NOW, detail: 'full' });
  const envAsp = (a, b) => chartEnv.data.geometry.aspects.find(
    (x) => (x.a === a && x.b === b) || (x.a === b && x.b === a)
  );
  assert.equal(envAsp('sun', 'moon')?.applying, true, 'contract geometry aspect sun–moon applying: true');
  assert.equal(envAsp('sun', 'venus')?.applying, true, 'contract geometry aspect sun–venus applying: true');
  assert.equal(envAsp('sun', 'neptune')?.applying, true, 'contract geometry aspect sun–neptune applying: true');
  assert.equal(envAsp('sun', 'mars')?.applying, true, 'contract geometry aspect sun–mars applying: true');
  assert.equal(envAsp('mars', 'neptune')?.applying, false, 'contract geometry aspect mars–neptune applying: false');
  assert.equal(envAsp('moon', 'venus')?.applying, false, 'contract geometry aspect moon–venus applying: false');
  assert.equal(envAsp('venus', 'uranus')?.applying, false, 'contract geometry aspect venus–uranus applying: false');
  assert.equal(envAsp('mercury', 'saturn')?.applying, false, 'contract geometry aspect mercury–saturn applying: false');
  assert.equal(envAsp('moon', 'uranus')?.applying, false, 'contract geometry aspect moon–uranus applying: false');

  const nnFact = chartEnv.data.facts.find((f) => f.id === 'natal.tropical.north-node');
  assert.equal(nnFact?.value?.retrograde, false, 'contract Ingrid North Node retrograde: false');

  const earlierPerson = { ...INGRID, date: '1985-12-15' };
  const earlierEnv = buildEnvelope({ kind: 'profile', person: earlierPerson, now: NOW, detail: 'standard' });
  const earlierNn = earlierEnv.data.systems.tropical.find((f) => f.id === 'natal.tropical.north-node');
  assert.equal(earlierNn?.value?.retrograde, true, 'contract 1985-12-15 North Node retrograde: true');
});

// ---------------------------------------------------------------------------
// 4. Vedic Detail Panel Renderer (`vedic-details.js`)
// ---------------------------------------------------------------------------

test('renderVedicDetail: graha (with Vargottama & D9), rashi, nakshatra, dasha, antardasha, lagna + .dlink integrity + neutral wall', async () => {
  const dom = createMiniDom();
  try {
    const { renderVedicDetail } = await import('../app/src/lib/details/vedic-details.js');
    const vedicEnv = buildEnvelope({ kind: 'chart', system: 'vedic', person: INGRID, now: NOW, detail: 'full' });
    const timingEnv = buildEnvelope({ kind: 'timing', person: INGRID, now: NOW, detail: 'standard', scan: 'hero' });
    const era = timingEnv.data.era;
    const ctx = { env: vedicEnv, division: 'd1', era, retrogradeMap: new Map() };

    // Graha Moon: Vargottama badge, D1 Mesha, D9 Mesha, Ashwini Nakshatra, Mahadasha link
    const moonRes = renderVedicDetail('graha', 'moon', ctx);
    assert.ok(moonRes);
    const moonCol = collectNodes(moonRes.sections);
    assert.match(moonCol.text, /Vargottama/);
    assert.match(moonCol.text, /Ashwini/);
    assert.ok(moonCol.els.some((e) => e.getAttribute('data-detail') === 'rashi:mesha'));
    assert.ok(moonCol.els.some((e) => e.getAttribute('data-detail') === 'nakshatra:ashwini'));
    assert.ok(moonCol.els.some((e) => e.getAttribute('data-detail') === 'dasha:moon'));
    assert.deepEqual(moonRes.editorialIds, ['natal.vedic.moon.ashwini']);

    // Lagna: explains independent D9 Lagna ±15 min sensitivity
    const lagnaRes = renderVedicDetail('lagna', 'self', ctx);
    const lagnaText = collectNodes(lagnaRes.sections).text;
    assert.match(lagnaText, /Vrishabha/);
    assert.match(lagnaText, /Kumbha/);
    assert.match(lagnaText, /Meena/);

    // The Mahadasha sheet ends on the last day held, as the era sheet does
    const { periodDates } = await import('../app/src/lib/human.js');
    const { formatIsoDateShort } = await import('../app/src/lib/dom.js');
    const mahaText = collectNodes(renderVedicDetail('dasha', era.mahadasha.lord, ctx).sections).text;
    assert.ok(mahaText.includes(periodDates(era.mahadasha)), 'dasha sheet dates match the era dates');
    assert.ok(!mahaText.includes(formatIsoDateShort(era.mahadasha.end)), 'not the change day');

    // Verify EVERY .dlink across grahas, rashis, nakshatras, dasha, antardasha, lagna resolves cleanly
    const mahaLord = era.mahadasha.lord;
    const antarLord = era.antardasha.lord;
    const roots = [
      ...['sun', 'moon', 'mars', 'mercury', 'jupiter', 'venus', 'saturn', 'rahu', 'ketu'].map((g) => ['graha', g]),
      ...RASHI.map((r) => ['rashi', r.toLowerCase()]),
      ['nakshatra', 'ashwini'], ['nakshatra', 'mula'], ['nakshatra', 'anuradha'],
      ['dasha', mahaLord],
      ['antardasha', `${mahaLord}.${antarLord}`],
      ['lagna', 'self']
    ];

    let checkedLinks = 0;
    for (const [k, id] of roots) {
      const res = renderVedicDetail(k, id, ctx);
      assert.ok(res, `vedic root ${k}:${id} rendered`);
      const { els, text } = collectNodes(res.sections);
      assert.equal(els.filter((e) => e.hasAttribute('style')).length, 0, `${k}:${id} zero inline styles`);
      assert.doesNotThrow(() => assertNeutralText(`${res.label} ${res.title} ${text}`), `${k}:${id} neutral wall`);
      for (const node of els) {
        const ref = node.getAttribute('data-detail');
        if (!ref) continue;
        const idx = ref.indexOf(':');
        const target = renderVedicDetail(ref.slice(0, idx), ref.slice(idx + 1), ctx);
        assert.ok(target, `broken vedic .dlink "${ref}" inside ${k}:${id}`);
        checkedLinks++;
      }
    }
    assert.ok(checkedLinks > 60, `verified ${checkedLinks} clickable vedic .dlink targets`);

    // Unknown time Lagna is honest
    const samEnv = buildEnvelope({ kind: 'chart', system: 'vedic', person: SAM_UNKNOWN, now: NOW, detail: 'full' });
    const samLagna = renderVedicDetail('lagna', 'self', { env: samEnv, division: 'd9', era: null });
    assert.match(collectNodes(samLagna.sections).text, /omitted rather than guessed from noon/i);
  } finally {
    dom.restore();
  }
});
