/**
 * All Systems tracing words and People place status tests.
 * - An inexact birth time keeps each system's own wording and adds "(or: …)"; nothing reads "undefined".
 * - After a place is saved, the status names what is still missing (time zone vs coordinates).
 * - A whole-chart Ask about places keeps the Astrocartography lines when the message is trimmed.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildEnvelope } from '@natal/contract';
import { tracedText, tracingWhere } from '../app/src/lib/trace-text.js';
import { statusAfterSave } from '../app/src/lib/place-check.js';
import { buildAskMessage } from '../worker/ask.js';

const NOW = new Date('2026-12-19T10:00:00Z');
const EXACT = { date: '1990-04-12', time: { certainty: 'exact', time: '14:30' }, lat: 40.7128, lon: -74.006, iana: 'America/New_York' };

const chord = (person, body) => buildEnvelope({ kind: 'chord', body, person, now: NOW, detail: 'standard' });
const bySys = (env) => new Map(env.data.notations.map((n) => [n.system, n]));

test('exact time: each system in its own words', () => {
  const m = bySys(chord(EXACT, 'sun'));
  assert.match(tracedText(m.get('tropical')), /^22°35′ Aries · House 9$/);
  assert.match(tracedText(m.get('hd')), /^Gate 42\.2 · Design 61\.5$/);
  assert.match(tracedText(m.get('gk')), /^Key 42\.2 · Life's Work$/);
  assert.match(tracedText(m.get('places')), /^MC \/ IC \/ AC \/ DC lines$/);
  assert.equal(tracingWhere(chord(EXACT, 'sun')), "22°35′ Aries (Tropical)");
  assert.equal(tracedText(bySys(chord(EXACT, 'pluto')).get('gk')), null);
});

test('inexact time: candidates are named, the per-system wording stays, nothing is undefined', () => {
  // A window wide enough that the Moon's sign, gate and line can all change.
  const windowed = { ...EXACT, time: { certainty: 'approximate', window: { start: '06:00', end: '18:00' } } };
  const unknown = { ...EXACT, time: { certainty: 'unknown' } };
  for (const person of [windowed, unknown]) {
    const env = chord(person, 'moon');
    const m = bySys(env);
    for (const sys of ['tropical', 'vedic', 'hd', 'gk', 'places']) {
      const t = tracedText(m.get(sys));
      if (t != null) assert.doesNotMatch(t, /undefined|NaN/, `${sys}: ${t}`);
    }
    if (person === windowed) {
      // The Moon moves ~6° in 12 h, so at least one system has candidates, and they are named.
      const withAlts = ['tropical', 'vedic', 'hd', 'gk'].filter((sys) => m.get(sys)?.fact?.value && m.get(sys).fact.alternatives?.length);
      assert.ok(withAlts.length > 0, 'fixture should produce candidates');
      for (const sys of withAlts) assert.match(tracedText(m.get(sys)), /\(or: /, `${sys} hides its candidates`);
    }
    const trop = m.get('tropical').fact;
    if (trop?.alternatives?.length) assert.match(tracingWhere(env) + tracedText(m.get('tropical')), /\(or: |one of: /);
    const hd = tracedText(m.get('hd'));
    if (hd && m.get('hd').fact.value) assert.match(hd, /^Gate /, 'HD keeps its own wording');
    if (hd && m.get('hd').also?.length) assert.match(hd, / · Design /, `HD keeps the Design: ${hd}`);
    if (person === unknown) assert.match(hd, /^Gate /, `HD keeps "Gate" with an unknown time: ${hd}`);
    const places = tracedText(m.get('places'));
    assert.ok(places == null || /lines$/.test(places), `places: ${places}`);
  }
});

test('statusAfterSave: nothing left, only the zone left, or coordinates still missing', () => {
  const base = { id: 'p1', name: 'A', date: '1990-01-01', time: { certainty: 'exact', time: '09:00' }, place: 'Lisbon' };
  assert.equal(statusAfterSave({ ...base, lat: 38.7, lon: -9.1, iana: 'Europe/Lisbon', utcOffset: 0 }), null);
  assert.equal(statusAfterSave({ ...base, lat: 38.7, lon: -9.1, iana: null, utcOffset: null }), 'needs-zone');
  assert.equal(statusAfterSave({ ...base, lat: null, lon: null, iana: 'Europe/Lisbon', utcOffset: 0 }), 'unresolved');
});

test('a whole-chart Ask about cities keeps the Astrocartography lines when trimmed; other questions drop them first', () => {
  const env = buildEnvelope({ kind: 'profile', person: EXACT, now: NOW, detail: 'standard' });
  const entries = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`e${i}`, { headline: `H${i}`, tension: 'x'.repeat(700) }]));
  const ctxOf = (msg) => JSON.parse(msg.slice('[CONTEXT]\n'.length, msg.indexOf('\n\n[EDITORIAL]')));
  const cities = buildAskMessage({ question: 'Which cities are good for me to live in?', envelope: env, focus: { kind: 'profile' }, editorial: { entries } });
  assert.ok(cities.length <= 12_000);
  assert.ok(ctxOf(cities).chart.Astrocartography, 'places question lost its lines');
  const type = buildAskMessage({ question: 'What is my type?', envelope: env, focus: { kind: 'profile' }, editorial: { entries } });
  assert.ok(type.length <= 12_000);
  assert.equal(ctxOf(type).chart.Astrocartography, undefined);
  assert.match(type, /"e0":/, 'tradition notes kept once the lines are gone');
});

test('ordinary HD questions are not places questions; a places question keeps its lines to the last', () => {
  const env = buildEnvelope({ kind: 'profile', person: EXACT, now: NOW, detail: 'standard' });
  const entries = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`e${i}`, { headline: `H${i}`, tension: 'x'.repeat(700) }]));
  const ctxOf = (msg) => JSON.parse(msg.slice('[CONTEXT]\n'.length, msg.indexOf('\n\n[EDITORIAL]')));
  for (const q of ['What does my 2/5 line profile mean?', 'How should I live my design?']) {
    const msg = buildAskMessage({ question: q, envelope: env, focus: { kind: 'profile' }, editorial: { entries } });
    assert.equal(ctxOf(msg).chart.Astrocartography, undefined, q);
  }
  const huge = { ...env, data: { ...env.data, chapters: [{ ...(env.data.chapters[0] || {}), id: 'ch:big', lenses: Array.from({ length: 60 }, (_, i) => ({ label: `lens ${i} `.repeat(25) })) }] } };
  const msg = buildAskMessage({ question: 'Which cities suit me?', envelope: huge, focus: { kind: 'profile' }, editorial: { entries } });
  const ctx = ctxOf(msg);
  assert.ok(ctx.chart.Astrocartography, 'places lines dropped before Vedic and Gene Keys');
});
