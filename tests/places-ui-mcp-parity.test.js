/**
 * UI <-> MCP Spherical Distance Parity & Visual Polish Tests
 *
 * Covers:
 * 1. Shared `packages/contract/places-distance.js` exact 0 km parity between
 *    `places-view` / `places-details` helpers and MCP `check_places` for Tokyo,
 *    Reykjavik, antimeridian (Auckland, Honolulu), and polar (Tromso) cities.
 * 2. Exact great-circle arc projection across antimeridian seams, steep equatorial
 *    horizon crossings, and branch-cut discontinuity skipping.
 * 3. Polar high-latitude (Tromso 69.65°N) Placidus -> Whole Sign fallback note
 *    behavior in `astrology-view.js` + zero inline `[style]`.
 * 4. Dark-mode Astrocartography line contrast, distinct DC/IC dashes, zoom-pill inset,
 *    city-near highlight rules, and bottom pinned-city padding CSS.
 * 5. Gene Keys table spacing/overflow safety (`Partner` never clipped) and Vedic D9
 *    `"D1 Navamsha"` header & `Navamsha X/9` / `N1–N9` wording (keeping Nakshatra Pada 1–4).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  buildEnvelope,
  EARTH_RADIUS_KM,
  KM_PER_DEG,
  haversineKm,
  meridianDistanceKm,
  minDistanceToCurveKm,
  distanceToLineKm,
  nearestLinesForPlace
} from '@natal/contract';
import { renderPlacesPlate } from '@natal/plates/places';
import { computeNavamsha } from '@natal/plates/vedic';
import { executeTool } from '../worker/mcp.js';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const FIXED_NOW = '2026-12-20T17:00:00Z';

const JORDAN_DENVER = {
  name: 'Jordan',
  date: '1991-05-18',
  time: { certainty: 'exact', time: '04:20' },
  utcOffset: -6,
  lat: 39.7392,
  lon: -104.9903,
  place: 'Denver, CO',
  iana: 'America/Denver'
};

const JORDAN_MCP = {
  birthDate: '1991-05-18',
  birthTime: '04:20',
  utcOffset: -6,
  lat: 39.7392,
  lon: -104.9903,
  place: 'Denver, CO',
  iana: 'America/Denver'
};

const INGRID_TROMSO = {
  name: 'Ingrid Solheim',
  date: '1985-12-21',
  time: { certainty: 'exact', time: '10:15' },
  utcOffset: 1,
  lat: 69.6492,
  lon: 18.9553,
  place: 'Tromso, Norway',
  iana: 'Europe/Oslo'
};

const MCP_CTX = {
  env: {
    STAGING: 'true',
    NOW: FIXED_NOW,
    ENABLE_EXTERNAL_GEOCODE: 'false',
    PERSONAL_OPEN_BETA: 'true'
  },
  userId: null,
  scopes: ['charts:read'],
  origin: 'https://natal.unforced.dev'
};

function installMiniDom() {
  class FakeNode {
    constructor(name) {
      this.nodeName = name;
      this.tagName = name;
      this.parentNode = null;
      this.childNodes = [];
    }
    get textContent() {
      return this.childNodes.map((c) => c.textContent).join('');
    }
    appendChild(child) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.childNodes.push(child);
      return child;
    }
    append(...nodes) {
      for (const n of nodes) {
        if (typeof n === 'string') this.appendChild(new FakeText(n));
        else if (n) this.appendChild(n);
      }
    }
    removeChild(child) {
      const idx = this.childNodes.indexOf(child);
      if (idx >= 0) {
        this.childNodes.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }
  }
  class FakeText extends FakeNode {
    constructor(text) {
      super('#text');
      this._text = String(text);
    }
    get textContent() { return this._text; }
    set textContent(v) { this._text = String(v); }
  }
  class FakeElement extends FakeNode {
    constructor(tag) {
      super(String(tag).toUpperCase());
      this.attributes = new Map();
      this.dataset = {};
      this._className = '';
      this.classList = {
        add: (...cs) => {
          const s = new Set(this._className.split(/\s+/).filter(Boolean));
          for (const c of cs) if (c) s.add(c);
          this._className = [...s].join(' ');
        },
        remove: (...cs) => {
          const s = new Set(this._className.split(/\s+/).filter(Boolean));
          for (const c of cs) s.delete(c);
          this._className = [...s].join(' ');
        },
        contains: (c) => this._className.split(/\s+/).includes(c)
      };
    }
    get className() { return this._className; }
    set className(v) {
      this._className = String(v || '');
      this.attributes.set('class', this._className);
    }
    setAttribute(k, v) {
      this.attributes.set(k, String(v));
      if (k === 'class') this._className = String(v);
      if (k.startsWith('data-')) {
        const key = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        this.dataset[key] = String(v);
      }
    }
    removeAttribute(k) { this.attributes.delete(k); }
    getAttribute(k) { return this.attributes.get(k) ?? null; }
    addEventListener() {}
    querySelectorAll(sel) {
      const out = [];
      const walk = (n) => {
        for (const c of n.childNodes) {
          if (c instanceof FakeElement) {
            if (sel === '[style]' && c.attributes.has('style')) out.push(c);
            else if (sel === 'th' && c.tagName === 'TH') out.push(c);
            else if (sel === 'td' && c.tagName === 'TD') out.push(c);
            else if (sel === 'tr' && c.tagName === 'TR') out.push(c);
            walk(c);
          }
        }
      };
      walk(this);
      return out;
    }
  }
  const prevDoc = globalThis.document;
  const prevNode = globalThis.Node;
  const prevEl = globalThis.Element;
  globalThis.Node = FakeNode;
  globalThis.Element = FakeElement;
  globalThis.document = {
    createElement: (tag) => new FakeElement(tag),
    createTextNode: (t) => new FakeText(t),
    createDocumentFragment: () => new FakeNode('#fragment'),
    querySelector: () => null,
    querySelectorAll: () => [],
    head: new FakeElement('head'),
    body: new FakeElement('body'),
    documentElement: new FakeElement('html')
  };
  return () => {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
    if (prevNode === undefined) delete globalThis.Node;
    else globalThis.Node = prevNode;
    if (prevEl === undefined) delete globalThis.Element;
    else globalThis.Element = prevEl;
  };
}

function collectText(node) {
  if (!node) return '';
  if (typeof node === 'string') return node;
  if (node.nodeName === '#text') return node.textContent || '';
  if (node.childNodes) return node.childNodes.map(collectText).join(' ');
  return node.textContent || '';
}

function findElements(root, pred, out = []) {
  if (!root || !root.childNodes) return out;
  for (const c of root.childNodes) {
    if (c.attributes) {
      if (pred(c)) out.push(c);
      findElements(c, pred, out);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// 1. Shared spherical distance math (edge cases)
// ---------------------------------------------------------------------------

test('places-distance: spherical radius, meridian parity, antimeridian wrap, steep curve & branch cuts', () => {
  assert.equal(EARTH_RADIUS_KM, 6371);
  assert.ok(Math.abs(KM_PER_DEG - 111.1949266) < 1e-4);

  // Meridian distance equals exact haversine at (lat, lon) -> (lat, lineLon)
  for (const [lat, lon, lineLon] of [
    [35.6762, 139.6503, 145.2],
    [64.1466, -21.9426, -10.5],
    [69.6492, 18.9553, -175.0],
    [-36.8485, 174.7633, -179.0]
  ]) {
    assert.equal(
      meridianDistanceKm(lat, lon, lineLon),
      haversineKm(lat, lon, lat, lineLon)
    );
  }

  // Antimeridian segment [10, 179] -> [10, -179] passes right through [10, 180]
  const antiDist = minDistanceToCurveKm(10, 180, [[10, 179], [10, -179]]);
  assert.ok(antiDist < 1, `expected < 1 km across antimeridian, got ${antiDist}`);

  // Steep real equatorial horizon segment (dLat = 25.6°, dLon = 2°) is NOT skipped
  const steepDist = minDistanceToCurveKm(0, 78.6, [[-7.84, 78], [17.77, 80]]);
  assert.ok(steepDist < 10, `expected steep equatorial segment to be projected (< 10 km), got ${steepDist}`);

  // Branch cut discontinuity (dLon = 130°) IS skipped (uses nearest endpoint, not chord across Earth)
  const branchDist = minDistanceToCurveKm(-79.8, -11, [[-79.93, -76], [-79.63, 54]]);
  const endMin = Math.min(
    haversineKm(-79.8, -11, -79.93, -76),
    haversineKm(-79.8, -11, -79.63, 54)
  );
  assert.ok(Math.abs(branchDist - endMin) < 1e-6, 'branch cut should fall back to endpoints');

  // Invalid inputs return Infinity safely
  assert.equal(haversineKm(NaN, 0, 10, 10), Infinity);
  assert.equal(meridianDistanceKm(10, 10, undefined), Infinity);
  assert.equal(minDistanceToCurveKm(10, 10, []), Infinity);
  assert.equal(distanceToLineKm(null, null, 10, 10), Infinity);
});

// ---------------------------------------------------------------------------
// 2. Exact 0 km UI (places-details + shared helper) <-> MCP check_places parity
// ---------------------------------------------------------------------------

test('UI <-> MCP check_places match to EXACT 0 km across Tokyo, Reykjavik, antimeridian & polar cities', async () => {
  const placesEnv = buildEnvelope({
    kind: 'chart',
    system: 'places',
    person: JORDAN_DENVER,
    detail: 'full',
    now: FIXED_NOW
  });

  const testCities = [
    { id: 'tokyo', name: 'Tokyo, Japan', lat: 35.6762, lon: 139.6503, iana: 'Asia/Tokyo' },
    { id: 'reykjavik', name: 'Reykjavik, Iceland', lat: 64.1466, lon: -21.9426, iana: 'Atlantic/Reykjavik' },
    { id: 'auckland', name: 'Auckland, New Zealand', lat: -36.8485, lon: 174.7633, iana: 'Pacific/Auckland' },
    { id: 'honolulu', name: 'Honolulu, HI', lat: 21.3069, lon: -157.8583, iana: 'Pacific/Honolulu' },
    { id: 'tromso', name: 'Tromso, Norway', lat: 69.6492, lon: 18.9553, iana: 'Europe/Oslo' }
  ];

  const mcpRes = await executeTool('check_places', {
    person: JORDAN_MCP,
    cities: testCities.map((c) => ({ name: c.name, lat: c.lat, lon: c.lon })),
    radius_km: 300,
    detail: 'standard'
  }, MCP_CTX);
  const mcpData = JSON.parse(mcpRes.content[0].text);

  const restoreDom = installMiniDom();
  try {
    const { renderPlacesDetail } = await import('../app/src/lib/details/places-details.js');

    for (let i = 0; i < testCities.length; i++) {
      const city = testCities[i];
      const mcpCity = mcpData.cities[i];
      assert.equal(mcpCity.omitted, false, city.name);

      // Shared helper (used by places-view.js chips)
      const uiShared = nearestLinesForPlace(city.lat, city.lon, placesEnv.data.geometry.lines, {
        facts: placesEnv.data.facts,
        maxKm: 300,
        limit: 5
      });

      assert.deepEqual(
        uiShared.nearest.map((x) => ({ id: x.id, distanceKm: x.distanceKm })),
        mcpCity.nearest.map((x) => ({ id: x.id, distanceKm: x.distanceKm })),
        `0 km exact parity for ${city.name} (places-view helper vs MCP check_places)`
      );

      // Detail panel rendered chips (places-details.js)
      const detail = renderPlacesDetail('city', city.id, {
        chartEnv: placesEnv,
        pinnedCities: [city]
      });
      assert.ok(detail, `detail rendered for ${city.name}`);
      const chipButtons = findElements(
        { childNodes: detail.sections },
        (n) => (n.dataset?.detail || n.attributes?.get('data-detail') || '').startsWith('line:')
      );
      assert.ok(chipButtons.length >= 1, `city detail lists line chips for ${city.name}`);

      const expectedChips = mcpCity.withinRadius.length ? mcpCity.withinRadius : mcpCity.nearest;
      for (let j = 0; j < Math.min(expectedChips.length, chipButtons.length); j++) {
        const exp = expectedChips[j];
        const chip = chipButtons[j];
        const wantDetail = `line:${exp.id.split('.')[2]}-${exp.id.split('.')[3]}`;
        assert.equal(chip.dataset?.detail || chip.getAttribute('data-detail'), wantDetail, `${city.name} rank #${j}`);
        const text = collectText(chip).replace(/,/g, '');
        assert.ok(
          text.includes(`${exp.distanceKm} km`),
          `${city.name} ${exp.id}: expected "${exp.distanceKm} km" in detail chip "${text}"`
        );
      }

      // Check zero inline [style]
      for (const sec of detail.sections) {
        assert.equal(sec.querySelectorAll('[style]').length, 0, `${city.name} zero inline style`);
      }
    }
  } finally {
    restoreDom();
  }

  // Confirm Tokyo Sun DC and Reykjavik Jupiter AC match exact arc projection
  const tokyoMcp = mcpData.cities[0].nearest;
  assert.equal(tokyoMcp[0].id, 'natal.places.sun.dsc');
  const tokyoArc = nearestLinesForPlace(35.6762, 139.6503, placesEnv.data.geometry.lines, {
    facts: placesEnv.data.facts,
    limit: 4
  });
  for (let k = 0; k < 4; k++) {
    assert.equal(tokyoArc.nearest[k].distanceKm, tokyoMcp[k].distanceKm);
  }
  const reykjavikMcp = mcpData.cities[1].nearest;
  assert.equal(reykjavikMcp[0].id, 'natal.places.jupiter.asc');
});

test('places-view.js, places-details.js, and worker/mcp.js share @natal/contract distance helper with zero duplicate math', () => {
  for (const rel of [
    'app/src/views/systems/places-view.js',
    'app/src/lib/details/places-details.js',
    'worker/mcp.js'
  ]) {
    const src = readFileSync(resolve(ROOT, rel), 'utf8');
    assert.match(src, /from '@natal\/contract'/, `${rel} imports @natal/contract`);
    assert.match(src, /\bnearestLinesForPlace\b/, `${rel} uses shared nearestLinesForPlace`);
    assert.doesNotMatch(src, /111\.32/, `${rel} has no legacy 111.32 constant`);
    assert.doesNotMatch(src, /function angularDistanceDeg\b/, `${rel} has no duplicate angularDistanceDeg`);
    assert.doesNotMatch(src, /function minDistanceToCurveKm\b/, `${rel} has no duplicate minDistanceToCurveKm`);
    assert.doesNotMatch(src, /function haversineKm\b/, `${rel} has no duplicate haversineKm`);
  }
});

// ---------------------------------------------------------------------------
// 3. Polar high-latitude Placidus -> Whole Sign inline note
// ---------------------------------------------------------------------------

test('polar Placidus fallback: Tromso returns whole-sign and astrology-view renders calm inline note with zero inline [style]', () => {
  const tromsoPlacidus = buildEnvelope({
    kind: 'chart',
    system: 'tropical',
    houseSystem: 'placidus',
    person: INGRID_TROMSO,
    detail: 'full',
    now: FIXED_NOW
  });
  const houses = tromsoPlacidus.data.facts.find((f) => f.id === 'natal.tropical.houses');
  assert.equal(houses?.value?.system, 'whole-sign');
  assert.equal(houses?.value?.signs?.length, 12);

  const astroSrc = readFileSync(resolve(ROOT, 'app/src/views/systems/astrology-view.js'), 'utf8');
  assert.match(astroSrc, /function houseSystemFallbackText\(requested, actual\)/);
  assert.match(astroSrc, /Placidus isn't defined above the polar circle/);
  assert.match(astroSrc, /house-system-fallback-note/);
  assert.match(astroSrc, /house-fallback-note/);
  assert.doesNotMatch(astroSrc, /\.style\b|style\s*:/, 'astrology-view.js sets zero inline styles');

  const astroCss = readFileSync(resolve(ROOT, 'app/src/styles/astro-vedic.css'), 'utf8');
  assert.match(astroCss, /\.house-fallback-note\s*\{/);
});

// ---------------------------------------------------------------------------
// 4. Dark-mode Astrocartography contrast, zoom-pill inset, city highlight & bottom padding
// ---------------------------------------------------------------------------

test('Astrocartography dark-mode contrast, distinct DC/IC dashes, zoom-pill inset & pinned-city bottom padding', () => {
  const placesEnv = buildEnvelope({
    kind: 'chart',
    system: 'places',
    person: JORDAN_DENVER,
    detail: 'full',
    now: FIXED_NOW
  });
  const darkSvg = renderPlacesPlate(placesEnv, { bare: true, theme: 'dark', width: 1000 });
  const lightSvg = renderPlacesPlate(placesEnv, { bare: true, theme: 'light', width: 1000 });

  // Preserves existing dark map fills asserted by places-and-genekeys-interactive.test.js
  assert.match(darkSvg, /fill="#12161c"/);
  assert.match(darkSvg, /fill="#252a30"/);
  // Elevated line opacity in dark mode (0.86) and crisp light mode (0.76)
  assert.match(darkSvg, /stroke-opacity="0\.86"/);
  assert.match(lightSvg, /stroke-opacity="0\.76"/);
  // Distinct DC dashed and IC dotted patterns
  assert.match(darkSvg, /data-angle="dsc"[^>]*stroke-dasharray="6 4\.5"|stroke-dasharray="6 4\.5"[^>]*data-angle="dsc"/);
  assert.match(darkSvg, /data-angle="ic"[^>]*stroke-dasharray="2 3\.5"|stroke-dasharray="2 3\.5"[^>]*data-angle="ic"/);
  // Zero inline [style] attributes in SVG output
  assert.doesNotMatch(darkSvg, /\sstyle=/);
  assert.doesNotMatch(lightSvg, /\sstyle=/);

  const pgCss = readFileSync(resolve(ROOT, 'app/src/styles/places-genekeys.css'), 'utf8');
  assert.match(pgCss, /\.places-pz-controls\s*\{[\s\S]*top:\s*calc\(var\(--s3\) \+ var\(--s4\) \+ var\(--s1\)\);[\s\S]*right:\s*calc\(var\(--s3\) \+ var\(--s5\)\);/);
  assert.match(pgCss, /\.places-line-group\.is-city-near/);
  assert.match(pgCss, /\[data-theme="dark"\]\s+svg\[data-plate="places"\]\.places-has-focus/);

  const appCss = readFileSync(resolve(ROOT, 'app/src/styles/app.css'), 'utf8');
  assert.match(appCss, /\.places-city-pinned\s*\{[\s\S]*padding-bottom:\s*var\(--s4\);/);
  assert.match(appCss, /\.places-lower\s*\{[\s\S]*padding-bottom:\s*var\(--s4\);/);
});

// ---------------------------------------------------------------------------
// 5. Gene Keys table spacing/overflow safety & Vedic D9 "D1 Navamsha" clarity
// ---------------------------------------------------------------------------

test('Gene Keys table spacing, Partner padding & overflow-x safety with drawer open', async () => {
  const gkEnv = buildEnvelope({
    kind: 'chart',
    system: 'gk',
    person: JORDAN_DENVER,
    detail: 'full',
    now: FIXED_NOW
  });
  const restoreDom = installMiniDom();
  try {
    const { buildGeneKeysFacts } = await import('../app/src/views/systems/genekeys-facts.js');
    const panel = buildGeneKeysFacts(gkEnv);
    assert.equal(panel.querySelectorAll('[style]').length, 0, 'zero inline [style]');
    const ths = findElements(panel, (n) => n.tagName === 'TH' && n.getAttribute('scope') === 'col');
    assert.equal(ths.length, 4);
    assert.match(ths[1].className, /gk-keyline-head/);
    assert.match(ths[2].className, /gk-spectrum-head/);
    assert.match(ths[3].className, /gk-partner-head/);
    const scroller = findElements(panel, (n) => /gk-table-scroll/.test(n.className || ''));
    assert.equal(scroller.length, 1);
  } finally {
    restoreDom();
  }

  const pgCss = readFileSync(resolve(ROOT, 'app/src/styles/places-genekeys.css'), 'utf8');
  assert.match(pgCss, /\.gk-table-scroll\s*\{[\s\S]*overflow-x:\s*auto;/);
  assert.match(pgCss, /\.gk-positions-table th\.gk-keyline-head,\s*\.gk-positions-table td\.gk-keyline\s*\{[\s\S]*padding-right:\s*16px;/);
  assert.match(pgCss, /\.gk-positions-table th\.gk-partner-head,\s*\.gk-positions-table td\.gk-partner\s*\{[\s\S]*padding-right:\s*10px;/);

  const appCss = readFileSync(resolve(ROOT, 'app/src/styles/app.css'), 'utf8');
  assert.match(appCss, /body\.dp-side-open \.gk-positions-table th\.gk-keyline-head/);
  assert.match(appCss, /body\.dp-side-open \.gk-positions-table th\.gk-partner-head/);
  assert.match(appCss, /body\.dp-side-open \.chart-stage-split\[data-detail-scope="gk"\]/);
});

test('Vedic D9 uses "D1 Navamsha" / N1–N9 / "navamsha division" while preserving Nakshatra Pada 1–4', async () => {
  const vedicViewSrc = readFileSync(resolve(ROOT, 'app/src/views/systems/vedic-view.js'), 'utf8');
  assert.doesNotMatch(vedicViewSrc, /'D1 Pada'/);
  assert.match(vedicViewSrc, /'D1 Navamsha'/);
  assert.match(vedicViewSrc, /`N\$\{g9\.pada\}`/);
  assert.match(vedicViewSrc, /Navamsha division \(1–9, each 3°20′\)/);
  // Nakshatra Pada in D1 table stays Pada
  assert.match(vedicViewSrc, /Pada \$\{moonFact\.value\.pada\}/);

  const vedicEnv = buildEnvelope({
    kind: 'chart',
    system: 'vedic',
    person: JORDAN_DENVER,
    detail: 'full',
    now: FIXED_NOW
  });
  const d9 = computeNavamsha(vedicEnv);
  const restoreDom = installMiniDom();
  try {
    const { renderVedicDetail } = await import('../app/src/lib/details/vedic-details.js');
    const lagnaDetail = renderVedicDetail('lagna', 'lagna', { env: vedicEnv, d9, activeDiv: 'd9' });
    const lagnaText = collectText(lagnaDetail.sections ? { childNodes: lagnaDetail.sections } : lagnaDetail);
    assert.match(lagnaText, /navamsha division boundary|Navamsha \d\/9/);
    assert.doesNotMatch(lagnaText, /3°20′ pada boundary/);

    const sunDetail = renderVedicDetail('graha', 'sun', { env: vedicEnv, d9, activeDiv: 'd9' });
    const sunText = collectText({ childNodes: sunDetail.sections });
    assert.match(sunText, /Navamsha \d\/9/);
    assert.match(sunText, /Pada [1-4]/, 'Nakshatra pada 1–4 preserved');
  } finally {
    restoreDom();
  }
});
