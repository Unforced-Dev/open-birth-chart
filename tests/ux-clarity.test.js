/**
 * UX polish and clarity regression tests:
 * 1. OMISSION_RULES.angles & OMISSION_RULES.houses distinguish place-without-coordinates
 *    ("no coordinates were given for Chicago") from absent place ("no birth place was given"),
 *    and buildEnvelope redacts the place label when includeBirth is false.
 * 2. openAskDrawer renders "× Close", omits the duplicate "Ask about this" sub-kicker,
 *    strips the trailing CONTINUE_FOOTER from rendered answers, and shows exactly 1
 *    "Continue in your own AI →" CTA across 200, 429, and 503 states (while standalone
 *    buildAskPanel with inDrawer: false keeps its single button in answerHost).
 * 3. /timing captures out-of-range ?asOf= dates into a quiet dismissible date-clamp-notice
 *    banner and separates "Vedic · Vimshottari Dasha" from the Mahadasha title.
 * 4. /team roster checkboxes use brand accent-color, clarify 3–5 Penta vs 6–8 extended
 *    group/WA dynamics, and modified views contain zero inline style attributes.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildEnvelope, OMISSION_RULES } from '@natal/contract';
import { buildAskPanel, openAskDrawer, stripContinueFooter } from '../app/src/views/readings.js';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const FIXED_NOW = '2026-12-20T12:00:00.000Z';
const ORIGIN = 'https://natal.unforced.dev';

const CHICAGO_NO_COORDS = {
  name: 'Ephemeral Test',
  date: '1992-08-14',
  time: { certainty: 'exact', time: '09:30' },
  utcOffset: -5,
  place: 'Chicago'
};

const NO_PLACE_PERSON = {
  name: 'No Place',
  date: '1992-08-14',
  time: { certainty: 'exact', time: '09:30' },
  utcOffset: -5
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
      this.value = '';
      this.disabled = false;
    }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    getAttribute(k) { return this.attrs[k] ?? null; }
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
    removeEventListener(type, fn) {
      if (!this.listeners[type]) return;
      this.listeners[type] = this.listeners[type].filter((f) => f !== fn);
    }
    async dispatch(type, event = {}) {
      const evt = { preventDefault() {}, target: this, ...event };
      for (const fn of [...(this.listeners[type] || [])]) {
        await fn(evt);
      }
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
    find(pred) { return this.findAll(pred)[0] || null; }
  }

  const body = new FakeElement('body');
  const docListeners = {};
  const document = {
    body,
    createElement: (tag) => new FakeElement(tag),
    createTextNode: (text) => new FakeText(text),
    addEventListener(type, fn) { (docListeners[type] ||= []).push(fn); },
    removeEventListener(type, fn) {
      if (!docListeners[type]) return;
      docListeners[type] = docListeners[type].filter((f) => f !== fn);
    }
  };
  return { document, body, FakeNode, FakeElement };
}

function countOccurrences(haystack, needle) {
  let count = 0;
  let pos = 0;
  while ((pos = haystack.indexOf(needle, pos)) >= 0) {
    count++;
    pos += needle.length;
  }
  return count;
}

test('OMISSION_RULES distinguish placeLabel without coordinates from absent birth place', () => {
  const withPlace = { certainty: 'exact', hasPlace: false, placeLabel: 'Chicago', windowMinutes: 0, risingCandidates: 0, risingInvariant: false };
  const blankPlace = { certainty: 'exact', hasPlace: false, placeLabel: '   ', windowMinutes: 0, risingCandidates: 0, risingInvariant: false };
  const noPlace = { certainty: 'exact', hasPlace: false, windowMinutes: 0, risingCandidates: 0, risingInvariant: false };

  assert.equal(OMISSION_RULES.angles(withPlace), 'no coordinates were given for Chicago');
  assert.equal(OMISSION_RULES.houses(withPlace), 'no coordinates were given for Chicago');
  assert.equal(OMISSION_RULES.angles(blankPlace), 'no birth place was given');
  assert.equal(OMISSION_RULES.houses(blankPlace), 'no birth place was given');
  assert.equal(OMISSION_RULES.angles(noPlace), 'no birth place was given');
  assert.equal(OMISSION_RULES.houses(noPlace), 'no birth place was given');

  const chicagoEnv = buildEnvelope({ kind: 'chart', system: 'tropical', person: CHICAGO_NO_COORDS, now: FIXED_NOW, origin: ORIGIN });
  assert.ok(chicagoEnv.uncertainty.notes.some((n) => n.includes('no coordinates were given for Chicago')));
  assert.ok(!chicagoEnv.uncertainty.notes.some((n) => n.includes('no birth place was given')));

  const privateEnv = buildEnvelope({ kind: 'chart', system: 'tropical', person: CHICAGO_NO_COORDS, includeBirth: false, now: FIXED_NOW, origin: ORIGIN });
  assert.ok(privateEnv.uncertainty.notes.some((n) => n.includes('no coordinates were given for the birth place')));
  assert.ok(!privateEnv.uncertainty.notes.some((n) => n.includes('Chicago')));

  const missingEnv = buildEnvelope({ kind: 'chart', system: 'tropical', person: NO_PLACE_PERSON, now: FIXED_NOW, origin: ORIGIN });
  assert.ok(missingEnv.uncertainty.notes.some((n) => n.includes('no birth place was given')));
});

test('stripContinueFooter strips trailing worker footer without disturbing answer prose', () => {
  assert.equal(
    stripContinueFooter('Sun in Leo.\n\nContinue in your own AI →'),
    'Sun in Leo.'
  );
  assert.equal(
    stripContinueFooter('Sun in Leo.   Continue in your own AI →  \n'),
    'Sun in Leo.'
  );
  assert.equal(stripContinueFooter('Keep my wording intact.'), 'Keep my wording intact.');
});

test('openAskDrawer shows × Close, no duplicate sub-kicker, and exactly 1 Continue CTA across 200/429/503', async () => {
  const prevDoc = globalThis.document;
  const prevNode = globalThis.Node;
  const prevFetch = globalThis.fetch;
  const { document, body, FakeNode } = makeFakeDom();
  globalThis.document = document;
  globalThis.Node = FakeNode;

  const env = buildEnvelope({ kind: 'chart', system: 'tropical', person: CHICAGO_NO_COORDS, now: FIXED_NOW, origin: ORIGIN });
  const CTA_TEXT = 'Continue in your own AI';

  try {
    // 1. Answered (HTTP 200) inside drawer
    globalThis.fetch = async () => new Response(JSON.stringify({
      answer: 'Sun is in Leo.\n\nContinue in your own AI →',
      remaining: { day: 2 }
    }), { status: 200, headers: { 'content-type': 'application/json' } });

    const drawer = openAskDrawer({ envelope: env, targetLabel: 'Tropical chart', person: CHICAGO_NO_COORDS });
    const closeBtn = body.find((n) => n.tagName === 'BUTTON' && n.textContent.includes('Close'));
    assert.equal(closeBtn?.textContent, '× Close');

    const kickers = body.findAll((n) => n.className === 'kicker').map((n) => n.textContent);
    assert.ok(!kickers.includes('Ask about this'), `expected no duplicate sub-kicker, got ${JSON.stringify(kickers)}`);

    const input = body.find((n) => n.tagName === 'INPUT');
    const form = body.find((n) => n.tagName === 'FORM');
    input.value = 'What is my Sun sign?';
    await form.dispatch('submit');

    const answerP = body.find((n) => n.tagName === 'P' && n.className === 'serif');
    assert.equal(answerP?.textContent, 'Sun is in Leo.');
    assert.equal(countOccurrences(body.textContent, CTA_TEXT), 1, 'drawer must show exactly 1 Continue CTA after 200 answer');
    assert.ok(body.textContent.includes('Grounded in your chart & editorial library'));
    assert.equal(body.findAll((n) => n.tagName === 'BUTTON' && n.textContent.includes(CTA_TEXT)).length, 1);
    assert.ok(body.textContent.includes('2 left today'));

    // 2. Rate-limited (HTTP 429) inside drawer
    globalThis.fetch = async () => new Response(JSON.stringify({
      message: 'Daily limit reached.'
    }), { status: 429, headers: { 'content-type': 'application/json' } });
    await form.dispatch('submit');
    assert.equal(countOccurrences(body.textContent, CTA_TEXT), 1, 'drawer must show exactly 1 Continue CTA on 429');

    // 3. Gateway resting (HTTP 503) inside drawer
    globalThis.fetch = async () => new Response(null, { status: 503 });
    await form.dispatch('submit');
    assert.equal(countOccurrences(body.textContent, CTA_TEXT), 1, 'drawer must show exactly 1 Continue CTA on 503');
    drawer.close();

    // 4. Standalone buildAskPanel (inDrawer: false) keeps 1 button in answerHost and strips inline footer
    globalThis.fetch = async () => new Response(JSON.stringify({
      answer: 'Sun is in Leo.\n\nContinue in your own AI →',
      remaining: { day: 1 }
    }), { status: 200, headers: { 'content-type': 'application/json' } });
    const standalone = buildAskPanel({ envelope: env, targetLabel: 'Tropical chart', person: CHICAGO_NO_COORDS });
    const standaloneKickers = standalone.findAll((n) => n.className === 'kicker').map((n) => n.textContent);
    assert.ok(standaloneKickers.includes('Ask about this'));
    standalone.find((n) => n.tagName === 'INPUT').value = 'What is my Sun sign?';
    await standalone.find((n) => n.tagName === 'FORM').dispatch('submit');
    assert.equal(standalone.find((n) => n.tagName === 'P' && n.className === 'serif')?.textContent, 'Sun is in Leo.');
    assert.equal(standalone.findAll((n) => n.tagName === 'BUTTON' && n.textContent.includes(CTA_TEXT)).length, 1);
  } finally {
    globalThis.document = prevDoc;
    globalThis.Node = prevNode;
    globalThis.fetch = prevFetch;
  }
});

test('/timing out-of-range notice and Vedic disclosure separator are wired cleanly', () => {
  const src = readFileSync(resolve(ROOT, 'app/src/views/timing.js'), 'utf8');
  assert.match(src, /clampedFromDate/);
  assert.match(src, /role: 'date-clamp-notice'/);
  assert.match(src, /Time Travel covers ±1 year around today/);
  assert.match(src, /dateClampNoticeEl\.hidden = true;/);
  assert.match(src, /'aria-hidden': 'true'[\s\S]{0,60}' · '/);
  assert.doesNotMatch(src, /style\s*:/);
});

test('/team roster checkboxes use brand accent-color and clarify 3–5 vs 6–8 with zero inline styles', () => {
  const css = readFileSync(resolve(ROOT, 'app/src/styles/app.css'), 'utf8');
  const m = /\.team-member-check input\[type="checkbox"\]\s*\{([^}]+)\}/.exec(css);
  assert.ok(m, 'missing .team-member-check checkbox rule');
  assert.match(m[1], /accent-color:\s*var\(--ochre-strong\)/);

  const teamSrc = readFileSync(resolve(ROOT, 'app/src/views/team.js'), 'utf8');
  assert.match(teamSrc, /Penta group aura covers 3–5 members; 6–8 members show extended group\/WA dynamics\./);
  assert.doesNotMatch(teamSrc, /style\s*:/);

  const readingsSrc = readFileSync(resolve(ROOT, 'app/src/views/readings.js'), 'utf8');
  assert.doesNotMatch(readingsSrc, /style\s*:/);
});
