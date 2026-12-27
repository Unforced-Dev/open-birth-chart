/**
 * Visual polish, profection cusp states, and interpretation copy regression tests:
 * 1. buildProfectionCard(null, ...) distinguishes before-birth, cusp-uncertain
 *    ("Rising near sign cusp"), and missing time/place ("Needs birth time & place"),
 *    and isRisingCuspUncertain matches chart geometry (Jordan 1991-05-18 04:20 Denver).
 * 2. hd-starthere.js uses neutral undefined-Heart copy (zero "prove your worth").
 * 3. export-options.js renders left-aligned .export-choice checkbox for #export-interpretations,
 *    crisp "× Close" button, .export-url-wrap click-to-select live URL, and 0 inline styles.
 * 4. buildInterpretationNotes('hd', ...) does not repeat "Human Design" on every row, keeps a
 *    single source note, leaves the center notes to their panels, and preserves
 *    "I Ching" tags on Gene Keys summaries.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildEnvelope } from '@natal/contract';
import { corpus as rawCorpus } from '@natal/editorial/corpus';
import { selectCorpus } from '@natal/editorial/resolve';
import { buildProfectionCard, isRisingCuspUncertain } from '../app/src/views/timing-lens-views.js';
import { buildStartHereSteps } from '../app/src/lib/hd-starthere.js';
import { openExportOptions } from '../app/src/views/export-options.js';
import { buildInterpretationNotes } from '../app/src/views/chart-facts.js';

const FIXED_NOW = '2026-12-19T19:00:00.000Z';
const ORIGIN = 'https://natal.unforced.dev';

const JORDAN_PERSON = {
  name: 'Jordan',
  date: '1991-05-18',
  time: { certainty: 'exact', time: '04:20' },
  place: 'Denver, Colorado, United States',
  lat: 39.7392,
  lon: -104.9903,
  utcOffset: -6,
  iana: 'America/Denver'
};

function makeFakeDom() {
  class FakeNode {
    constructor(nodeType) {
      this.nodeType = nodeType;
      this.childNodes = [];
      this.parentNode = null;
    }
    get firstChild() { return this.childNodes[0] || null; }
    appendChild(child) {
      child.parentNode = this;
      this.childNodes.push(child);
      return child;
    }
    append(...nodes) {
      for (const n of nodes) {
        if (n == null || n === false) continue;
        this.appendChild(typeof n === 'string' ? new FakeText(n) : n);
      }
    }
    removeChild(child) {
      const idx = this.childNodes.indexOf(child);
      if (idx >= 0) this.childNodes.splice(idx, 1);
      child.parentNode = null;
      return child;
    }
    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
    }
  }
  class FakeText extends FakeNode {
    constructor(text) {
      super(3);
      this.textContent = text;
    }
  }
  class FakeElement extends FakeNode {
    constructor(tag) {
      super(1);
      this.tagName = tag.toUpperCase();
      this.className = '';
      this.attrs = {};
      this.dataset = {};
      this.listeners = {};
    }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    getAttribute(k) { return this.attrs[k] ?? null; }
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
    removeEventListener(type, fn) {
      if (!this.listeners[type]) return;
      this.listeners[type] = this.listeners[type].filter((f) => f !== fn);
    }
    get textContent() { return this.childNodes.map((c) => c.textContent).join(''); }
    set textContent(v) { this.childNodes = [new FakeText(String(v))]; }
    findAll(pred, out = []) {
      if (pred(this)) out.push(this);
      for (const c of this.childNodes) {
        if (c instanceof FakeElement) c.findAll(pred, out);
      }
      return out;
    }
    find(pred) {
      return this.findAll(pred)[0] || null;
    }
  }
  const body = new FakeElement('body');
  return {
    Node: FakeNode,
    body,
    window: { location: { origin: ORIGIN } },
    document: {
      body,
      createElement: (tag) => new FakeElement(tag),
      createTextNode: (text) => new FakeText(String(text)),
      addEventListener: () => {},
      removeEventListener: () => {}
    }
  };
}

function withDom(fn) {
  const prevNode = globalThis.Node;
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const dom = makeFakeDom();
  globalThis.Node = dom.Node;
  globalThis.document = dom.document;
  globalThis.window = dom.window;
  try {
    return fn(dom);
  } finally {
    if (prevNode === undefined) delete globalThis.Node;
    else globalThis.Node = prevNode;
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
  }
}

test('buildProfectionCard distinguishes before-birth, cusp-uncertain, and missing time/place states', () => {
  withDom(() => {
    // 1. Pre-birth takes precedence even if cusp-uncertain is passed
    const preBirth = buildProfectionCard(null, {
      birthDate: '1991-05-18',
      asOf: '1991-05-17',
      omittedReason: 'cusp-uncertain'
    });
    assert.equal(preBirth.dataset.omitted, 'true');
    assert.equal(preBirth.dataset.omittedReason, 'before-birth');
    assert.equal(preBirth.find((e) => /\bbadge\b/.test(e.className))?.textContent, 'Before birth');
    assert.match(preBirth.textContent, /Annual Profections begin on the date of birth/);

    // 2. Exact time + place near a sign cusp
    const cusp = buildProfectionCard(null, {
      birthDate: '1991-05-18',
      asOf: '2026-12-19',
      omittedReason: 'cusp-uncertain'
    });
    assert.equal(cusp.dataset.omitted, 'true');
    assert.equal(cusp.dataset.omittedReason, 'cusp-uncertain');
    assert.equal(cusp.find((e) => /\bbadge\b/.test(e.className))?.textContent, 'Rising near sign cusp');
    assert.match(cusp.textContent, /±15 min sensitivity window/);
    assert.doesNotMatch(cusp.textContent, /Needs birth time & place/);

    // 3. Missing / unknown time or place
    const missing = buildProfectionCard(null, {
      birthDate: '1991-05-18',
      asOf: '2026-12-19'
    });
    assert.equal(missing.dataset.omitted, 'true');
    assert.equal(missing.dataset.omittedReason, undefined);
    assert.equal(missing.find((e) => /\bbadge\b/.test(e.className))?.textContent, 'Needs birth time & place');
    assert.match(missing.textContent, /count Whole Sign houses from a pinned Rising sign/);

    // Chart verification: Jordan (1991-05-18 04:20 Denver) hits cusp-uncertain; unknown time does not
    const jordanEnv = buildEnvelope({ kind: 'chart', system: 'tropical', person: JORDAN_PERSON, now: FIXED_NOW, detail: 'full' });
    assert.equal(jordanEnv.data.profection, null);
    assert.equal(isRisingCuspUncertain(jordanEnv.data.facts), true);

    const unknownEnv = buildEnvelope({
      kind: 'chart',
      system: 'tropical',
      person: { ...JORDAN_PERSON, time: { certainty: 'unknown' } },
      now: FIXED_NOW,
      detail: 'full'
    });
    assert.equal(unknownEnv.data.profection, null);
    assert.equal(isRisingCuspUncertain(unknownEnv.data.facts), false);

    const pinnedEnv = buildEnvelope({
      kind: 'chart',
      system: 'tropical',
      person: { ...JORDAN_PERSON, time: { certainty: 'exact', time: '09:00' } },
      now: FIXED_NOW,
      detail: 'full'
    });
    assert.ok(pinnedEnv.data.profection);
    assert.equal(isRisingCuspUncertain(pinnedEnv.data.facts), false);
  });
});

test('hd-starthere.js uses neutral undefined-Heart copy without "prove your worth"', () => {
  const steps = buildStartHereSteps({
    certainty: 'exact',
    facts: [
      { id: 'natal.hd.type', value: 'Manifesting Generator' },
      { id: 'natal.hd.authority', value: 'Emotional' },
      { id: 'natal.hd.center.solar', value: 'defined' },
      { id: 'natal.hd.center.sacral', value: 'defined' },
      { id: 'natal.hd.center.heart', value: 'open' }
    ]
  });
  assert.equal(steps[2].title, 'Undefined Heart (Ego)');
  assert.doesNotMatch(steps[2].subtitle, /prove your worth/i);
  assert.match(steps[2].subtitle, /willpower|commitments/i);
});

test('export-options.js renders left-aligned .export-choice checkbox, × Close, and wrapped URL preview with 0 inline styles', () => {
  withDom((dom) => {
    const { close } = openExportOptions({
      personRecord: { name: 'Jordan' },
      contractPerson: JORDAN_PERSON,
      currentSystem: 'hd',
      currentLabel: 'Human Design'
    });
    try {
      const modal = dom.body.find((e) => e.dataset?.modal === 'export-options');
      assert.ok(modal, 'export modal mounted');

      // Zero inline style attributes anywhere in the modal
      assert.equal(modal.findAll((e) => e.attrs?.style != null).length, 0);

      // Left-aligned .export-choice checkbox before label copy (no .switch-row)
      assert.equal(modal.findAll((e) => /\bswitch-row\b/.test(e.className)).length, 0);
      const interpLabel = modal.find((e) => e.attrs?.for === 'export-interpretations');
      assert.ok(interpLabel, 'label for export-interpretations exists');
      assert.match(interpLabel.className, /\bexport-choice\b/);
      assert.equal(interpLabel.childNodes[0].attrs?.id, 'export-interpretations', 'checkbox precedes text for left alignment');
      assert.equal(interpLabel.childNodes[0].attrs?.type, 'checkbox');
      assert.match(interpLabel.textContent, /Include reference interpretations & tradition notes/);
      assert.match(interpLabel.textContent, /Original reference notes \(CC BY 4\.0\) so your AI reads from the same anchors\. Uncheck for raw facts only\./);

      // Crisp × Close control
      const closeBtn = modal.find((e) => e.tagName === 'BUTTON' && /\bexport-close-btn\b/.test(e.className));
      assert.ok(closeBtn, 'export close button present');
      assert.equal(closeBtn.textContent, '× Close');

      // Wrapped URL preview
      const urlWrap = modal.find((e) => /\bexport-url-wrap\b/.test(e.className));
      assert.ok(urlWrap, 'export URL wrap present');
      const urlBox = urlWrap.find((e) => e.dataset?.role === 'export-live-url');
      assert.ok(urlBox, 'live URL preview inside wrap');
      assert.equal(urlBox.attrs?.role, 'textbox');
      assert.equal(urlBox.attrs?.['aria-readonly'], 'true');
      assert.match(urlBox.textContent, /interpretations=1/);
    } finally {
      close();
    }
  });
});

test('buildInterpretationNotes drops redundant row tags, leaves centers to their panels, and keeps I Ching on Gene Keys', () => {
  withDom(() => {
    const selected = selectCorpus(rawCorpus, { allowReviewed: true });
    const hdEnv = buildEnvelope({ kind: 'chart', system: 'hd', person: JORDAN_PERSON, now: FIXED_NOW, detail: 'full', corpus: selected });
    const hdRoot = buildInterpretationNotes('hd', hdEnv);

    // One subtle source note, zero repeated "Human Design" tags on HD rows
    const sourceNotes = hdRoot.findAll((e) => /\binterp-source-note\b/.test(e.className));
    assert.equal(sourceNotes.length, 1);
    assert.match(sourceNotes[0].textContent, /Human Design/);
    assert.equal(hdRoot.findAll((e) => /\bhex-tradition\b/.test(e.className)).length, 0);

    // The nine center notes open from each center's panel, not from this list.
    assert.equal(hdRoot.findAll((e) => e.dataset?.interpGroup === 'hd-centers').length, 0);
    assert.doesNotMatch(hdRoot.textContent, /Center/);

    // Gene Keys keeps "I Ching" tag on every hexagram summary
    const gkEnv = buildEnvelope({ kind: 'chart', system: 'gk', person: JORDAN_PERSON, now: FIXED_NOW, detail: 'full', corpus: selected });
    const gkRoot = buildInterpretationNotes('gk', gkEnv);
    const gkTags = gkRoot.findAll((e) => /\bhex-tradition\b/.test(e.className));
    assert.ok(gkTags.length >= 4);
    assert.ok(gkTags.every((t) => t.textContent === 'I Ching'));
  });
});
