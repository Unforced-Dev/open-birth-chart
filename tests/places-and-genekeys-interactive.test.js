/**
 * Astrocartography Pan/Zoom & Regions + Gene Keys Interactive Chart & Detail Panels
 * (`tests/places-and-genekeys-interactive.test.js`)
 *
 * Verifies:
 * 1. `summarizeHorizonRegions` returns real landmasses and ZERO "Horizon curve" labels across all 20
 *    horizon curves on Ingrid Solheim (Tromsø) and all exact/narrow birth fixtures.
 * 2. `places-panzoom.js` viewBox clamping, zoom-at-point, pan boundaries, `+`/`−`/`Reset` controls,
 *    and ZERO `[style]` attributes.
 * 3. `renderPlacesPlate` & `renderGeneKeysPlate` native dark-theme SVG output and interactive
 *    `data-detail` + `stroke-width="12"` hit-target geometry.
 * 4. `renderPlacesDetail` across planetary line (meridian & horizon + approximate band),
 *    crossing/paran, and birth/checked city pins with clickable `.dlink` navigation chips.
 * 5. `renderGeneKeysDetail` across ALL 11 spheres, ALL pathways, ALL 21 Codon Rings and ALL 64 keys:
 *    sphere and sequence names, Shadow → Gift → Siddhi pills, clickable Programming Partner and Codon
 *    Ring chips, the genekeys.com credit naming Rudd, and zero wall violations (no label words woven
 *    into our sentences), plus I Ching glyphs, trigrams, Line 1–6 structure and `editorialIds`.
 * 6. The /gene-keys positions table (`genekeys-facts.js`): grouped by sequence, sphere names over
 *    planet sources, Key.Line, labels, Codon Ring, Programming Partner, credit, zero violations.
 * 7. No file in app/src imports GENE_KEY_DESCRIPTIONS.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  buildEnvelope, assertNeutralText, findNeutralTextViolations, hasCredit, seg,
  GK_SEQUENCES, GK_SPHERE_NAMES, spectrumOf, ringNameOf
} from '@natal/contract';
import {
  renderPlacesPlate,
  summarizeHorizonRegions,
  summarizeMeridianRegions,
  crossingId
} from '@natal/plates/places';
import { renderGeneKeysPlate } from '@natal/plates/genekeys';
import { CODON_RINGS, PROGRAMMING_PARTNERS } from 'natalengine';
import fx from '@natal/contract/fixtures/births.json' with { type: 'json' };

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

// ---------------------------------------------------------------------------
// Minimal deterministic DOM shim for testing SPA Detail Panels & Pan/Zoom
// ---------------------------------------------------------------------------

function installMiniDom() {
  class FakeNode {
    constructor(name) {
      this.nodeName = name;
      this.tagName = name;
      this.parentNode = null;
      this.childNodes = [];
    }
    get firstChild() { return this.childNodes[0] || null; }
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === doc.documentElement || cur === doc.body) return true;
        cur = cur.parentNode;
      }
      return false;
    }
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
      const idx = this.childNodes.indexOf(child);
      if (idx >= 0) {
        this.childNodes.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }
    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
    }
  }

  class FakeText extends FakeNode {
    constructor(text) {
      super('#text');
      this.textContent = String(text);
    }
  }

  class FakeClassList {
    constructor() { this.set = new Set(); }
    syncFromString(s) { this.set = new Set(String(s || '').split(/\s+/).filter(Boolean)); }
    add(...names) { for (const n of names) if (n) this.set.add(n); }
    remove(...names) { for (const n of names) this.set.delete(n); }
    contains(n) { return this.set.has(n); }
    toggle(n, force) {
      if (force === undefined) {
        if (this.set.has(n)) { this.set.delete(n); return false; }
        this.set.add(n); return true;
      }
      if (force) this.set.add(n); else this.set.delete(n);
      return Boolean(force);
    }
    toString() { return [...this.set].join(' '); }
  }

  class FakeElement extends FakeNode {
    constructor(tag) {
      super(String(tag).toUpperCase());
      this.attributes = new Map();
      this.classList = new FakeClassList();
      this.listeners = new Map();
      this.hidden = false;
      this.disabled = false;
      this.rect = { width: 1000, height: 420, left: 0, top: 0 };
      const self = this;
      this.dataset = new Proxy({}, {
        get(_, prop) {
          const attr = 'data-' + String(prop).replace(/[A-Z]/g, (m) => '-' + m.toLowerCase());
          return self.attributes.get(attr);
        },
        set(_, prop, val) {
          const attr = 'data-' + String(prop).replace(/[A-Z]/g, (m) => '-' + m.toLowerCase());
          self.attributes.set(attr, String(val));
          return true;
        }
      });
    }
    get className() { return this.classList.toString(); }
    set className(v) { this.classList.syncFromString(v); }
    get textContent() {
      return this.childNodes.map((c) => c.textContent).join('');
    }
    set textContent(v) {
      this.childNodes = [];
      if (v !== '' && v != null) this.appendChild(new FakeText(v));
    }
    setAttribute(k, v) {
      if (k === 'class') this.className = v;
      else if (k === 'hidden') this.hidden = true;
      else if (k === 'disabled') this.disabled = true;
      else this.attributes.set(k, String(v));
    }
    getAttribute(k) {
      if (k === 'class') return this.className;
      return this.attributes.has(k) ? this.attributes.get(k) : null;
    }
    hasAttribute(k) {
      if (k === 'hidden') return this.hidden;
      if (k === 'disabled') return this.disabled;
      return this.attributes.has(k);
    }
    removeAttribute(k) {
      if (k === 'hidden') this.hidden = false;
      else if (k === 'disabled') this.disabled = false;
      else this.attributes.delete(k);
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) {
      this.listeners.get(type)?.delete(fn);
    }
    dispatchEvent(evt) {
      evt.target = evt.target || this;
      const set = this.listeners.get(evt.type);
      if (set) for (const fn of [...set]) fn(evt);
    }
    click() {
      if (this.disabled) return;
      this.dispatchEvent({ type: 'click', preventDefault() {}, stopPropagation() {} });
    }
    getBoundingClientRect() { return this.rect; }
    matches(sel) {
      if (sel.startsWith('.')) return this.classList.contains(sel.slice(1));
      if (sel.startsWith('svg[')) {
        if (this.tagName !== 'SVG') return false;
        const inner = sel.slice(4, -1);
        const [a, v] = inner.split('=');
        return this.getAttribute(a) === v.replace(/^["']|["']$/g, '');
      }
      if (sel.startsWith('[') && sel.endsWith(']')) {
        const inner = sel.slice(1, -1);
        const eq = inner.indexOf('=');
        if (eq < 0) return this.hasAttribute(inner);
        return this.getAttribute(inner.slice(0, eq)) === inner.slice(eq + 1).replace(/^["']|["']$/g, '');
      }
      return this.tagName.toLowerCase() === sel.toLowerCase();
    }
    querySelectorAll(sel) {
      const out = [];
      const walk = (n) => {
        for (const c of n.childNodes) {
          if (c instanceof FakeElement) {
            if (c.matches(sel)) out.push(c);
            walk(c);
          }
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  }

  const doc = {
    documentElement: new FakeElement('html'),
    body: new FakeElement('body'),
    createElement: (t) => new FakeElement(t),
    createTextNode: (s) => new FakeText(s),
    querySelector: (s) => doc.documentElement.querySelector(s),
    querySelectorAll: (s) => doc.documentElement.querySelectorAll(s)
  };
  doc.documentElement.appendChild(doc.body);

  const prevDoc = globalThis.document;
  const prevNode = globalThis.Node;
  globalThis.document = doc;
  globalThis.Node = FakeNode;

  return {
    doc,
    FakeElement,
    restore() {
      if (prevDoc === undefined) delete globalThis.document; else globalThis.document = prevDoc;
      if (prevNode === undefined) delete globalThis.Node; else globalThis.Node = prevNode;
    }
  };
}

function collectDomTextAndAudit(nodes) {
  const texts = [];
  const dlinks = [];
  let inlineStyleCount = 0;

  const walk = (n) => {
    if (!n) return;
    if (Array.isArray(n)) { n.forEach(walk); return; }
    if (typeof n === 'string') { texts.push(n); return; }
    if (n.nodeName === '#text') { texts.push(n.textContent); return; }
    if (n.hasAttribute?.('style')) inlineStyleCount++;
    const detail = n.getAttribute?.('data-detail');
    if (detail) dlinks.push(detail);
    for (const c of n.childNodes || []) walk(c);
  };
  walk(nodes);
  return { text: texts.join('\n'), dlinks, inlineStyleCount };
}

const tromso = fx.births.find((b) => b.id === 'exact-tromso');
const london20m = fx.births.find((b) => b.id === 'approx-london-20m');

const tromsoPlacesEnv = buildEnvelope({
  kind: 'chart', system: 'places', person: tromso.person, now: tromso.now, detail: 'full'
});
const londonPlacesEnv = buildEnvelope({
  kind: 'chart', system: 'places', person: london20m.person, now: london20m.now, detail: 'full'
});
const tromsoGkEnv = buildEnvelope({
  kind: 'chart', system: 'gk', person: tromso.person, now: tromso.now, detail: 'full'
});

// ---------------------------------------------------------------------------
// 1. Offline Natural Earth Horizon Region Summaries
// ---------------------------------------------------------------------------

test('summarizeHorizonRegions returns real landmasses and ZERO "Horizon curve" labels across Ingrid Solheim 20 curves', () => {
  const geoLines = tromsoPlacesEnv.data.geometry.lines;
  const horizonLines = geoLines.filter((l) => l.id.endsWith('.asc') || l.id.endsWith('.dsc'));
  assert.equal(horizonLines.length, 20, '20 horizon curves for 10 planets');

  const byId = new Map();
  for (const l of horizonLines) {
    const summary = summarizeHorizonRegions(l.points);
    assert.ok(summary && typeof summary === 'string', `${l.id}: non-empty string`);
    assert.ok(!/horizon curve/i.test(summary), `${l.id}: must never say "Horizon curve", got "${summary}"`);
    assert.ok(summary.split(' · ').length >= 1 && summary.split(' · ').length <= 3, `${l.id}: 1-3 regions, got "${summary}"`);
    byId.set(l.id, summary);
  }

  // Spot-check verified outputs
  assert.equal(byId.get('natal.places.sun.asc'), 'Northern Europe · South America');
  assert.equal(byId.get('natal.places.sun.dsc'), 'Siberia · East Asia · Australia');
  assert.equal(byId.get('natal.places.moon.asc'), 'Siberia · Central Asia · Middle East');
  assert.equal(byId.get('natal.places.jupiter.asc'), 'Northern Europe · Eastern Europe · North Africa');

  // Meridian region helper also returns real landmasses
  const mer = summarizeMeridianRegions(18.95);
  assert.ok(/Northern Europe|Eastern Europe|Africa/.test(mer), `meridian 18.95E: ${mer}`);
});

// ---------------------------------------------------------------------------
// 2. Places & Gene Keys Dark Theme + Interactive Hit-Target SVG Output
// ---------------------------------------------------------------------------

test('renderPlacesPlate dark theme and bare interactive hit targets (lines, crossings, city pins)', () => {
  const darkBare = renderPlacesPlate(tromsoPlacesEnv, {
    bare: true,
    frameless: true,
    width: 1000,
    theme: 'dark',
    cities: [
      { id: 'tokyo', name: 'Tokyo', lat: 35.68, lon: 139.65 },
      { id: 'yokohama', name: 'Yokohama', lat: 35.44, lon: 139.64 },
      { id: 'paris', name: 'Paris', lat: 48.86, lon: 2.35 }
    ]
  });

  assert.match(darkBare, /data-theme="dark"/, 'marks SVG data-theme="dark"');
  assert.match(darkBare, /fill="#12161c"/, 'dark ocean fill');
  assert.match(darkBare, /fill="#252a30"/, 'dark land fill');
  assert.match(darkBare, /stroke-width="12"[^>]*class="hit-target"|class="hit-target"[^>]*stroke-width="12"|stroke="transparent" stroke-width="12"/, 'generous 12px transparent hit targets on lines');
  assert.match(darkBare, /data-detail="line:sun-mc"/, 'line detail hit target');
  assert.match(darkBare, /data-detail="line:jupiter-asc"/, 'horizon line detail hit target');
  assert.match(darkBare, /data-detail="crossing:[^"]+"/, 'crossing dot detail hit target');
  assert.match(darkBare, /data-detail="city:birth"/, 'birth pin detail hit target');
  for (const id of ['tokyo', 'yokohama', 'paris']) {
    assert.match(darkBare, new RegExp(`data-pin-id="${id}"[^>]*data-detail="city:${id}"`), `pin + detail target for ${id}`);
  }
  // Labels of near neighbours (Tokyo / Yokohama, 0.24° apart) must not overlap
  const labelBoxes = [...darkBare.matchAll(/<text x="([\d.]+)" y="([\d.]+)" text-anchor="(start|end)"[^>]*data-pin-label="city"[^>]*>([^<]+)</g)]
    .map((m) => ({ x: +m[1], y: +m[2], anchor: m[3], text: m[4] }));
  const tokyo = labelBoxes.find((b) => b.text === 'Tokyo');
  const yoko = labelBoxes.find((b) => b.text === 'Yokohama');
  assert.ok(tokyo && yoko, `both labels drawn: ${JSON.stringify(labelBoxes)}`);
  const span = (b) => { const w = b.text.length * 6; return b.anchor === 'start' ? [b.x, b.x + w] : [b.x - w, b.x]; };
  const [t0, t1] = span(tokyo);
  const [y0, y1] = span(yoko);
  const overlap = t0 < y1 && t1 > y0 && Math.abs(tokyo.y - yoko.y) < 10;
  assert.ok(!overlap, `Tokyo and Yokohama labels overlap: ${JSON.stringify({ tokyo, yoko })}`);
  assert.ok(!/style="/.test(darkBare), 'ZERO inline style attributes in SVG');
});

test('renderGeneKeysPlate dark theme and bare interactive hit targets (spheres, pathways, codon groups)', () => {
  const darkBare = renderGeneKeysPlate(tromsoGkEnv, {
    bare: true,
    frameless: true,
    codonRings: true,
    theme: 'dark'
  });

  assert.match(darkBare, /data-theme="dark"/, 'marks SVG data-theme="dark"');
  assert.match(darkBare, /fill="#1f281b"/, 'dark Activation Sequence sphere tint');
  assert.match(darkBare, /data-detail="sphere:life-work"/, 'sphere hit target');
  assert.match(darkBare, /data-detail="pathway:life-work--evolution"/, 'pathway hit target');
  assert.match(darkBare, /data-detail="codon:[a-z]+"/, 'codon group hit target');
  assert.ok(!/style="/.test(darkBare), 'ZERO inline style attributes in SVG');
  assert.doesNotThrow(() => assertNeutralText(darkBare, { mask: [tromso.person.name, tromso.person.place] }));
});

// ---------------------------------------------------------------------------
// 3. Places Pan & Zoom ViewBox Clamping & Zero Inline Styles
// ---------------------------------------------------------------------------

test('places-panzoom: clampViewBox, zoomViewBox, panViewBox & DOM controller with 0 [style] attributes', async () => {
  const env = installMiniDom();
  try {
    const {
      clampViewBox,
      zoomViewBox,
      panViewBox,
      attachPlacesPanZoom
    } = await import('../app/src/components/places-panzoom.js');

    const base = { x: 0, y: 0, w: 1000, h: 420 };
    // Clamping prevents zooming below 1x or above 6x or panning outside bounds
    const tooWide = clampViewBox({ x: -50, y: -20, w: 2000, h: 840 }, base, 1, 6);
    assert.deepEqual(tooWide, { x: 0, y: 0, w: 1000, h: 420 });

    const tooZoomed = clampViewBox({ x: 900, y: 400, w: 50, h: 21 }, base, 1, 6);
    assert.ok(Math.abs(tooZoomed.w - 1000 / 6) < 0.05, `clamped width ${tooZoomed.w}`);
    assert.ok(tooZoomed.x + tooZoomed.w <= base.w + 0.05, 'clamped inside right edge');
    assert.ok(tooZoomed.y + tooZoomed.h <= base.h + 0.05, 'clamped inside bottom edge');

    const zoomedIn = zoomViewBox(base, base, 2, 0.5, 0.5, 1, 6);
    assert.deepEqual(zoomedIn, { x: 250, y: 105, w: 500, h: 210 });

    const panned = panViewBox(zoomedIn, base, -400, 300, 1, 6);
    assert.deepEqual(panned, { x: 0, y: 210, w: 500, h: 210 });

    // Mount controller on fake host + svg
    const host = env.doc.createElement('figure');
    const svg = env.doc.createElement('svg');
    svg.setAttribute('data-plate', 'places');
    svg.setAttribute('viewBox', '0 0 1000 420');
    host.appendChild(svg);
    env.doc.body.appendChild(host);

    const pz = attachPlacesPanZoom(host);
    assert.equal(pz.getZoom(), 1);

    const btnIn = host.querySelector('[data-pz="in"]');
    const btnOut = host.querySelector('[data-pz="out"]');
    const btnReset = host.querySelector('[data-pz="reset"]');
    assert.ok(btnIn && btnOut && btnReset, 'renders +, −, Reset buttons');
    assert.equal(btnReset.disabled, true);

    btnIn.click();
    assert.ok(pz.getZoom() > 1.4, `zoomed in to ${pz.getZoom()}`);
    assert.equal(btnReset.disabled, false);
    assert.notEqual(svg.getAttribute('viewBox'), '0 0 1000 420');

    btnReset.click();
    assert.equal(pz.getZoom(), 1);
    assert.equal(svg.getAttribute('viewBox'), '0 0 1000 420');

    // Assert ZERO inline [style] attributes anywhere in host
    const audit = collectDomTextAndAudit(host);
    assert.equal(audit.inlineStyleCount, 0, 'ZERO [style] attributes created by pan/zoom');

    pz.destroy();
    assert.equal(host.querySelector('[data-role="places-panzoom-controls"]'), null);
  } finally {
    env.restore();
  }
});

// ---------------------------------------------------------------------------
// 4. Astrocartography Detail Panel Renderer (Line, Crossing, City)
// ---------------------------------------------------------------------------

test('renderPlacesDetail covers planetary line (meridian + horizon + approx band), crossing/paran, and city pins', async () => {
  const env = installMiniDom();
  try {
    const { renderPlacesDetail } = await import('../app/src/lib/details/places-details.js');
    const removed = [];
    const pinnedCities = [
      { id: 'tokyo-n3568e13965', label: 'Tokyo, Japan', name: 'Tokyo', lat: 35.6762, lon: 139.6503, iana: 'Asia/Tokyo' },
      { id: 'paris-n4886e235', label: 'Paris, France', name: 'Paris', lat: 48.8566, lon: 2.3522, iana: 'Europe/Paris' }
    ];
    const ctx = { chartEnv: tromsoPlacesEnv, pinnedCities, removeCity: (id) => removed.push(id) };

    // Planetary horizon line (Sun AC)
    const sunAc = renderPlacesDetail('line', 'sun-asc', ctx);
    assert.ok(sunAc, 'renders Sun AC line detail');
    assert.match(sunAc.title, /Sun Ascendant \(AC\)/);
    assert.deepEqual(sunAc.editorialIds, ['places.sun', 'places.angle.asc']);
    const acAudit = collectDomTextAndAudit(sunAc.sections);
    assert.equal(acAudit.inlineStyleCount, 0);
    assert.match(acAudit.text, /Northern Europe · South America/);
    assert.ok(!/Horizon curve/i.test(acAudit.text.replace(/Rising \/ setting horizon/gi, '')), 'never uses generic "Horizon curve" placeholder for regions');
    assert.ok(acAudit.dlinks.some((d) => d.startsWith('crossing:')), 'links to crossings involving this line');
    assert.ok(acAudit.dlinks.some((d) => d.startsWith('city:')), 'links to nearby cities');
    assert.ok(acAudit.dlinks.includes('line:sun-mc'), 'links to sibling angles');

    // Planetary meridian line with narrow approximate birth-time band
    const approxMc = renderPlacesDetail('line', 'sun-mc', { chartEnv: londonPlacesEnv, pinnedCities: [] });
    assert.ok(approxMc, 'renders narrow-window meridian detail');
    const approxAudit = collectDomTextAndAudit(approxMc.sections);
    assert.match(approxAudit.text, /birth-time window|every 4 minutes/i, 'honest birth-time uncertainty note');

    // Crossing / Paran
    const sampleCrossing = tromsoPlacesEnv.data.geometry.crossings.find((c) => Number.isFinite(c.lat) && Math.abs(c.lat) < 70);
    assert.ok(sampleCrossing, 'fixture has crossing');
    const cid = crossingId(sampleCrossing);
    const cr = renderPlacesDetail('crossing', cid, ctx);
    assert.ok(cr, `renders crossing detail for ${cid}`);
    const crAudit = collectDomTextAndAudit(cr.sections);
    assert.equal(crAudit.inlineStyleCount, 0);
    const [aPlanet, aAngle] = sampleCrossing.a.split('.');
    const [bPlanet, bAngle] = sampleCrossing.b.split('.');
    assert.ok(crAudit.dlinks.includes(`line:${aPlanet}-${aAngle}`), 'links to intersecting line A');
    assert.ok(crAudit.dlinks.includes(`line:${bPlanet}-${bAngle}`), 'links to intersecting line B');

    // Birth city & Checked city
    const birthCity = renderPlacesDetail('city', 'birth', ctx);
    assert.ok(birthCity, 'renders birth city detail');
    const birthAudit = collectDomTextAndAudit(birthCity.sections);
    assert.match(birthAudit.text, /Natal birth place/);
    assert.ok(birthAudit.dlinks.some((d) => d.startsWith('line:')), 'city links to nearest planetary lines');

    // Each pinned city resolves by its own id and carries a Remove from map action
    for (const city of pinnedCities) {
      const detail = renderPlacesDetail('city', city.id, ctx);
      assert.ok(detail, `renders pinned city detail for ${city.id}`);
      assert.match(detail.title, new RegExp(city.name));
      assert.deepEqual(detail.pin, { kind: 'city', id: city.id, lat: city.lat, lon: city.lon });
      const audit = collectDomTextAndAudit(detail.sections);
      assert.ok(audit.dlinks.some((d) => d.startsWith('line:')), 'pinned city links to nearest lines');
      assert.match(audit.text, /Remove from map/);
      const sections = Array.isArray(detail.sections) ? detail.sections : [detail.sections];
      const findRemove = (n) => (n?.dataset?.action === 'remove-city' ? n : [...(n?.childNodes || [])].map(findRemove).find(Boolean));
      const btn = sections.map(findRemove).find(Boolean);
      assert.ok(btn, 'Remove from map button present');
      btn.click();
      assert.equal(removed.at(-1), city.id, 'Remove from map removes this city');
    }
    assert.equal(renderPlacesDetail('city', 'checked', ctx), null, 'the old single checked-city id is gone');
    assert.equal(renderPlacesDetail('city', 'nope', ctx), null);
  } finally {
    env.restore();
  }
});

// ---------------------------------------------------------------------------
// 5. Gene Keys Detail Panel Renderer — ALL 64 Keys, 11 Spheres, Pathways, 21 Codon Groups
//    Strict IP Wall (0 Rudd Leaks) + Unicode Hexagram + Trigrams + Editorial IDs
// ---------------------------------------------------------------------------

test('renderGeneKeysDetail covers all 11 spheres, pathways, 21 Codon Rings and all 64 keys: labels with credit, no copied prose', async () => {
  const env = installMiniDom();
  try {
    const {
      renderGeneKeysDetail,
      hexagramUnicode,
      hexagramTrigrams
    } = await import('../app/src/lib/details/genekeys-details.js');

    const ctx = { chartEnv: tromsoGkEnv };
    const SPHERES = ['life-work', 'evolution', 'radiance', 'purpose', 'attraction', 'iq', 'eq', 'sq', 'vocation', 'culture', 'pearl'];

    const SEQ_OF = Object.fromEntries(GK_SEQUENCES.flatMap((q) => q.spheres.map((sp) => [seg(sp), q.name])));
    const NAME_OF = Object.fromEntries(Object.entries(GK_SPHERE_NAMES).map(([sp, n]) => [seg(sp), n]));

    // All 11 spheres
    for (const slug of SPHERES) {
      const res = renderGeneKeysDetail('sphere', slug, ctx);
      assert.ok(res, `sphere:${slug} rendered`);
      assert.equal(res.label, `Gene Keys · ${SEQ_OF[slug]}`, `sphere:${slug} label names its sequence`);
      assert.ok(res.title.startsWith(`${NAME_OF[slug]} · `), `sphere:${slug} title leads with the sphere name, got ${res.title}`);
      assert.ok(Array.isArray(res.editorialIds) && res.editorialIds.length === 1 && /^hexagram\.\d+$/.test(res.editorialIds[0]), `sphere:${slug} sets lazy editorialIds`);
      const audit = collectDomTextAndAudit(res.sections);
      assert.equal(audit.inlineStyleCount, 0, `sphere:${slug} has 0 inline styles`);
      const f = tromsoGkEnv.data.facts.find((x) => x.id === `natal.gk.${slug}`);
      const key = f.value?.key ?? f.stable?.key;
      assert.ok(audit.text.includes(f.label), `sphere:${slug} shows its planet source ${f.label}`);
      assert.ok(audit.text.includes(SEQ_OF[slug]), `sphere:${slug} sequence badge`);
      assert.ok(audit.text.includes(`Shadow\n${spectrumOf(key).shadow}`), `sphere:${slug} Shadow pill`);
      assert.ok(audit.text.includes(`Siddhi\n${spectrumOf(key).siddhi}`), `sphere:${slug} Siddhi pill`);
      assert.match(audit.text, /Programming Partner/, `sphere:${slug} names its Programming Partner`);
      assert.ok(audit.dlinks.includes(`hexagram:${f.value?.programmingPartner ?? ''}`) || !f.value, `sphere:${slug} Programming Partner chip opens that key`);
      assert.ok(audit.dlinks.some((d) => d.startsWith('codon:')), `sphere:${slug} Codon Ring chip`);
      if (f.value?.codonRing) assert.ok(audit.text.includes(f.value.codonRing.name), `sphere:${slug} names ${f.value.codonRing.name}`);
      assert.ok(audit.dlinks.some((d) => d.startsWith('pathway:')), `sphere:${slug} links to connected Pathways`);
      assert.match(audit.text, /To reflect on/, `sphere:${slug} carries our own framing`);
      assert.ok(hasCredit(audit.text), `sphere:${slug} credit names Rudd and genekeys.com`);
      assert.ok(!/Wheel Opposite|Codon Group|Numbers, lines/.test(audit.text), `sphere:${slug} has no stale wording`);
      assert.deepEqual(findNeutralTextViolations(`${res.label}\n${res.title}\n${audit.text}`), [], `sphere:${slug} passes the wall`);
    }

    // Pathway (including Moon-derived uncertainty caveat)
    const moonPath = renderGeneKeysDetail('pathway', 'purpose--attraction', ctx);
    assert.ok(moonPath, 'renders Moon-derived pathway');
    const pathAudit = collectDomTextAndAudit(moonPath.sections);
    assert.equal(pathAudit.inlineStyleCount, 0);
    assert.ok(pathAudit.dlinks.includes('sphere:purpose') && pathAudit.dlinks.includes('sphere:attraction'));
    assert.match(pathAudit.text, /Design Moon|birth-time/i, 'includes Moon-derived uncertainty caveat');
    assert.equal(moonPath.title, 'Purpose ↔ Attraction');
    assert.deepEqual(findNeutralTextViolations(`${moonPath.label}\n${moonPath.title}\n${pathAudit.text}`), []);

    // All 21 Codon Rings
    const ringIds = Object.keys(CODON_RINGS);
    assert.equal(ringIds.length, 21);
    for (const ringId of ringIds) {
      const res = renderGeneKeysDetail('codon', ringId, ctx);
      assert.ok(res, `codon:${ringId} rendered`);
      assert.equal(res.label, 'Gene Keys · Codon Ring');
      assert.equal(res.title, `${ringNameOf(ringId)} · ${CODON_RINGS[ringId].aminoAcid}`);
      const audit = collectDomTextAndAudit(res.sections);
      assert.equal(audit.inlineStyleCount, 0);
      assert.ok(audit.dlinks.some((d) => d.startsWith('hexagram:')), `codon:${ringId} lists member keys`);
      assert.ok(hasCredit(audit.text), `codon:${ringId} credit`);
      assert.deepEqual(findNeutralTextViolations(`${res.label}\n${res.title}\n${audit.text}`), [], `codon:${ringId} passes the wall`);
    }

    // All 64 keys (hexagrams 1..64)
    for (let k = 1; k <= 64; k++) {
      assert.equal(hexagramUnicode(k), String.fromCodePoint(0x4dc0 + k - 1));
      const tri = hexagramTrigrams(k);
      assert.ok(tri?.upper?.name && tri?.lower?.name, `hexagram ${k} trigrams`);

      const res = renderGeneKeysDetail('hexagram', String(k), ctx);
      assert.ok(res, `hexagram:${k} rendered`);
      assert.deepEqual(res.editorialIds, [`hexagram.${k}`]);
      const audit = collectDomTextAndAudit(res.sections);
      assert.equal(audit.inlineStyleCount, 0, `hexagram:${k} has 0 inline styles`);
      const opp = PROGRAMMING_PARTNERS[String(k)];
      assert.ok(audit.dlinks.includes(`hexagram:${opp}`), `hexagram:${k} links to Programming Partner ${opp}`);
      assert.match(audit.text, /Programming Partner/);
      assert.ok(audit.dlinks.some((d) => d.startsWith('codon:')), `hexagram:${k} links to its Codon Ring`);
      const t = spectrumOf(k);
      assert.ok(audit.text.includes(`Shadow\n${t.shadow}`) && audit.text.includes(`Gift\n${t.gift}`) && audit.text.includes(`Siddhi\n${t.siddhi}`), `hexagram:${k} spectrum pills`);
      assert.ok(hasCredit(audit.text), `hexagram:${k} credit`);
      assert.deepEqual(findNeutralTextViolations(`${res.label}\n${res.title}\n${audit.text}`), [], `hexagram:${k} passes the wall`);
    }
  } finally {
    env.restore();
  }
});

// ---------------------------------------------------------------------------
// 6. /gene-keys positions table
// ---------------------------------------------------------------------------

test('Gene Keys table: grouped by sequence, sphere names over sources, labels, Codon Ring, Programming Partner, credit', async () => {
  const env = installMiniDom();
  try {
    const { buildGeneKeysFacts } = await import('../app/src/views/systems/genekeys-facts.js');
    for (const [envName, gkEnv] of [['exact', tromsoGkEnv], ['20m window', buildEnvelope({ kind: 'chart', system: 'gk', person: london20m.person, now: london20m.now, detail: 'full' })]]) {
      const panel = buildGeneKeysFacts(gkEnv);
      const audit = collectDomTextAndAudit(panel);
      assert.equal(audit.inlineStyleCount, 0, `${envName}: 0 inline styles`);

      // Three sequence groups, in order, each holding its spheres
      const bodies = panel.querySelectorAll('tbody');
      assert.deepEqual(bodies.map((b) => b.getAttribute('data-sequence')), GK_SEQUENCES.map((q) => q.id));
      bodies.forEach((tb, i) => {
        const q = GK_SEQUENCES[i];
        assert.ok(tb.querySelector('th').textContent.includes(q.name), `${envName}: header ${q.name}`);
        const rows = tb.querySelectorAll('tr').filter((r) => r.getAttribute('data-sphere-row'));
        assert.deepEqual(rows.map((r) => r.getAttribute('data-sphere-row')), q.spheres.map(seg), `${envName}: ${q.name} rows`);
      });

      const head = panel.querySelector('thead').textContent;
      for (const h of ['Sphere', 'Key.Line', 'Shadow · Gift · Siddhi', 'Codon Ring', 'Programming Partner']) assert.ok(head.includes(h), `${envName}: column ${h}`);
      assert.ok(!/Opposite|Codon Group|Position\b/.test(head), `${envName}: no stale headers`);

      for (const f of gkEnv.data.facts) {
        const row = panel.querySelectorAll('tr').find((r) => r.getAttribute('data-fact-ref') === f.id);
        assert.ok(row, `${envName}: row for ${f.id}`);
        const text = collectDomTextAndAudit(row).text.replace(/\n/g, '');
        const sphere = Object.keys(GK_SPHERE_NAMES).find((sp) => `natal.gk.${seg(sp)}` === f.id);
        assert.ok(text.startsWith(GK_SPHERE_NAMES[sphere] + f.label), `${envName}: ${f.id} sphere name then source, got ${text}`);
        const key = f.value?.key ?? f.stable?.key;
        if (key != null) {
          const t = spectrumOf(key);
          assert.ok(text.includes(`${t.shadow} · ${t.gift} · ${t.siddhi}`), `${envName}: ${f.id} triad`);
          assert.ok(text.includes(`${ringNameOf(row.getAttribute('data-codon-ring'))} · `), `${envName}: ${f.id} Codon Ring name`);
          assert.ok(text.endsWith(String(PROGRAMMING_PARTNERS[String(key)])), `${envName}: ${f.id} Programming Partner`);
        }
        if (f.value?.key != null) assert.ok(text.includes(`${f.value.key}.${f.value.line}`), `${envName}: ${f.id} Key.Line`);
      }
      assert.match(audit.text, /also the Venus Core/, `${envName}: Vocation notes it is also the Venus Core`);
      assert.ok(panel.querySelector('[data-role="gk-codon-chips"]'), `${envName}: Codon Ring chips`);
      assert.ok(hasCredit(audit.text), `${envName}: visible credit names Rudd and genekeys.com`);
      const link = panel.querySelector('[data-role="gk-credit"]').querySelector('a');
      assert.equal(link.getAttribute('href'), 'https://genekeys.com');
      assert.ok(!/Numbers, lines|numbers only/i.test(audit.text), `${envName}: no stale neutrality copy`);
      assert.deepEqual(findNeutralTextViolations(audit.text, { mask: [tromso.person.name, london20m.person.name] }), [], `${envName}: passes the wall`);
    }
  } finally {
    env.restore();
  }
});

test('no file in app/src imports GENE_KEY_DESCRIPTIONS', () => {
  const offenders = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(m?js|ts)$/.test(name)) {
        const src = readFileSync(p, 'utf8');
        if (/import\s*\{[^}]*\bGENE_KEY_DESCRIPTIONS\b[^}]*\}\s*from|\bGENE_KEY_DESCRIPTIONS\s*[.[]/.test(src)) offenders.push(p);
      }
    }
  };
  walk(join(ROOT, 'app', 'src'));
  assert.deepEqual(offenders, []);
});

test('build check: editorial-corpus is NOT modulepreloaded in app/dist/index.html', () => {
  const html = readFileSync(join(ROOT, 'app', 'dist', 'index.html'), 'utf8');
  assert.ok(!/editorial-corpus/i.test(html), 'editorial-corpus must remain lazy, not preloaded in index.html');
});

// ---------------------------------------------------------------------------
// Pinned cities: per-person storage, unsaved charts keyed by birth data, carried over on save
// ---------------------------------------------------------------------------

test('pinned cities: unsaved charts never share one list, and pins follow a shared chart when it is saved', async () => {
  const mem = new Map();
  const prev = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k) => (mem.has(k) ? mem.get(k) : null),
      setItem: (k, v) => mem.set(k, String(v)),
      removeItem: (k) => mem.delete(k)
    }
  });
  try {
    const store = await import('../app/src/lib/store.js');
    const { addPinnedCity } = await import('../app/src/lib/places.js');
    const tokyo = addPinnedCity([], { label: 'Tokyo, Japan', lat: 35.68, lon: 139.65 }).list;

    // A chart with no date or place gets no key, so it can never pick up someone else's pins
    assert.equal(store.unsavedChartPinKey({ date: '1990-01-01', lat: null, lon: null }), null);
    store.setPinnedCities(null, tokyo);
    assert.deepEqual(store.getPinnedCities(null), []);

    // A shared chart (no id) pins Tokyo under its birth key; saving moves the pins to the new id
    const shared = { date: '1985-12-21', lat: 69.65, lon: 18.96 };
    const ephKey = store.unsavedChartPinKey(shared);
    store.setPinnedCities(ephKey, tokyo);
    store.movePinnedCities(ephKey, 'per_saved');
    assert.deepEqual(store.getPinnedCities('per_saved').map((c) => c.name), ['Tokyo']);
    assert.deepEqual(store.getPinnedCities(ephKey), [], 'birth key is cleared once saved');

    // A saved person who already has pins keeps them and gains the carried ones, deduped
    const paris = addPinnedCity([], { label: 'Paris, France', lat: 48.86, lon: 2.35 }).list;
    store.setPinnedCities(ephKey, [...tokyo, ...paris]);
    store.movePinnedCities(ephKey, 'per_saved');
    assert.deepEqual(store.getPinnedCities('per_saved').map((c) => c.name), ['Tokyo', 'Paris']);

    // Dedupe and cap when adding
    assert.ok(addPinnedCity(tokyo, { label: 'Tokyo, Japan', lat: 35.7, lon: 139.7 }).existing, 'same label is already pinned');
    assert.ok(addPinnedCity(tokyo, { label: 'Shinjuku', lat: 35.69, lon: 139.66 }).existing, 'within 0.05° is already pinned');
    let full = [];
    for (let i = 0; i < 12; i++) full = addPinnedCity(full, { label: `City ${i}`, lat: i, lon: i }).list;
    assert.equal(addPinnedCity(full, { label: 'One more', lat: 50, lon: 50 }).full, true, 'cap of 12');

    // Saving an unsaved chart by any path (Save to device, the edit drawer) carries its pins
    const sharedB = { name: 'Shared', date: '1990-06-15', lat: 40.01, lon: -105.27 };
    store.setPinnedCities(store.unsavedChartPinKey(sharedB), paris);
    const savedB = store.savePerson(sharedB, { makeActive: false });
    assert.deepEqual(store.getPinnedCities(savedB.id).map((c) => c.name), ['Paris'], 'pins follow the first save');
    assert.deepEqual(store.getPinnedCities(store.unsavedChartPinKey(sharedB)), []);

    // Over the cap, the extra carried cities stay under the old key instead of vanishing
    store.setPinnedCities('per_full', full);
    store.setPinnedCities(ephKey, paris);
    store.movePinnedCities(ephKey, 'per_full');
    assert.equal(store.getPinnedCities('per_full').length, 12);
    assert.deepEqual(store.getPinnedCities(ephKey).map((c) => c.name), ['Paris'], 'overflow kept, not dropped');

    // Deleting a saved person drops their pins
    store.savePerson({ id: 'per_saved', name: 'X', date: '1985-12-21', lat: 69.65, lon: 18.96 }, { makeActive: false });
    store.deletePerson('per_saved');
    assert.deepEqual(store.getPinnedCities('per_saved'), []);
  } finally {
    if (prev) Object.defineProperty(globalThis, 'localStorage', prev);
    else delete globalThis.localStorage;
  }
});
