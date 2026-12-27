/**
 * Place checks for imported and saved people.
 * - classifyPlaceHits: clear match, single hit, several same-name hits, a single wrong-name hit, no hits
 * - findPlaceIssues: missing coordinates, missing zone, assumed UTC+0, clean person, samples skipped
 * - placeFieldsFromHit: offset at the birth date from the IANA zone
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyPlaceHits,
  findPlaceIssues,
  candidateLabel,
  clearPlaceMatch,
  placeFieldsFromHit,
  MAX_PLACE_CANDIDATES
} from '../app/src/lib/place-check.js';

const evIL = { name: 'Evanston', region: 'Illinois', country: 'United States', label: 'Evanston, Illinois, United States', lat: 42.04, lon: -87.69, iana: 'America/Chicago' };
const evWY = { name: 'Evanston', region: 'Wyoming', country: 'United States', label: 'Evanston, Wyoming, United States', lat: 41.27, lon: -110.96, iana: 'America/Denver' };
const boulder = { name: 'Boulder', region: 'Colorado', country: 'United States', label: 'Boulder, Colorado, United States', lat: 40.015, lon: -105.27, iana: 'America/Denver' };

test('classifyPlaceHits: an exact label among several resolves to that hit', () => {
  const r = classifyPlaceHits('Evanston, Wyoming, United States', [evIL, evWY]);
  assert.equal(r.status, 'resolved');
  assert.equal(r.best, evWY);
});

test('classifyPlaceHits: a single hit whose name matches resolves', () => {
  const r = classifyPlaceHits('Boulder, CO', [boulder]);
  assert.equal(r.status, 'resolved');
  assert.equal(r.best, boulder);
});

test('classifyPlaceHits: several same-name towns are ambiguous, never the first hit', () => {
  const r = classifyPlaceHits('Evanston', [evIL, evWY]);
  assert.equal(r.status, 'ambiguous');
  assert.equal(r.best, null);
  assert.deepEqual(r.candidates, [evIL, evWY]);
});

test('classifyPlaceHits: offers at most five candidates', () => {
  const many = Array.from({ length: 8 }, (_, i) => ({ ...evIL, region: `Region ${i}`, label: `Evanston, Region ${i}, United States` }));
  const r = classifyPlaceHits('Evanston', many);
  assert.equal(r.status, 'ambiguous');
  assert.equal(r.candidates.length, MAX_PLACE_CANDIDATES);
});

test('classifyPlaceHits: a single hit with a different name asks, so Kent never becomes Tashkent', () => {
  const tashkent = { name: 'Tashkent', country: 'Uzbekistan', label: 'Tashkent, Uzbekistan', lat: 41.3, lon: 69.24, iana: 'Asia/Tashkent' };
  const r = classifyPlaceHits('Kent', [tashkent]);
  assert.equal(r.status, 'ambiguous');
  assert.deepEqual(r.candidates, [tashkent]);
});

test('classifyPlaceHits: no hits is unresolved', () => {
  assert.deepEqual(classifyPlaceHits('Qxz', []), { status: 'unresolved', best: null, candidates: [] });
  assert.equal(classifyPlaceHits('Qxz', null).status, 'unresolved');
});

test('clearPlaceMatch: same rule as the birth form (Ft/St, accents, never a different city)', () => {
  assert.equal(clearPlaceMatch('Ft Worth', [{ name: 'Fort Worth', label: 'Fort Worth, Texas, United States' }]).name, 'Fort Worth');
  assert.equal(clearPlaceMatch('tromso', [{ name: 'Tromsø', label: 'Tromsø, Norway' }]).name, 'Tromsø');
  assert.equal(clearPlaceMatch('Evanston', [evWY, evIL]), null);
  assert.equal(clearPlaceMatch('Kent', [{ name: 'Tashkent', label: 'Tashkent, Uzbekistan' }]), null);
});

test('candidateLabel: name, region, country', () => {
  assert.equal(candidateLabel(evWY), 'Evanston, Wyoming, United States');
  assert.equal(candidateLabel({ name: 'Singapore', country: 'Singapore' }), 'Singapore');
  assert.equal(candidateLabel({ label: 'Hong Kong' }), 'Hong Kong');
});

test('placeFieldsFromHit: offset comes from the zone at the birth date', () => {
  const summer = placeFieldsFromHit(boulder, { date: '1990-06-15', time: { certainty: 'exact', time: '14:30' } });
  assert.equal(summer.iana, 'America/Denver');
  assert.equal(summer.utcOffset, -6);
  assert.equal(summer.lat, 40.015);
  const winter = placeFieldsFromHit(boulder, { date: '1990-01-15', time: { certainty: 'unknown' } });
  assert.equal(winter.utcOffset, -7);
});

const clean = { id: 'per_1', name: 'Ada', date: '1990-06-15', place: 'Boulder, Colorado, United States', lat: 40.015, lon: -105.27, iana: 'America/Denver', utcOffset: -6, time: { certainty: 'exact', time: '09:00' } };

test('findPlaceIssues: a clean person has no issues', () => {
  assert.deepEqual(findPlaceIssues([clean]), []);
});

test('findPlaceIssues: missing coordinates', () => {
  const [issue] = findPlaceIssues([{ ...clean, lat: null, lon: null }]);
  assert.equal(issue.id, 'per_1');
  assert.deepEqual(issue.reasons.map((r) => r.code), ['missing-coords']);
});

test('findPlaceIssues: missing zone with a real offset', () => {
  const [issue] = findPlaceIssues([{ ...clean, iana: null, utcOffset: -6 }]);
  assert.deepEqual(issue.reasons.map((r) => r.code), ['missing-iana']);
});

test('findPlaceIssues: a timed birth with no zone and no offset is an assumed UTC+0; an explicit 0 is not', () => {
  const [issue] = findPlaceIssues([{ ...clean, iana: null, utcOffset: null }]);
  assert.deepEqual(issue.reasons.map((r) => r.code), ['assumed-utc']);
  const [explicitZero] = findPlaceIssues([{ ...clean, iana: null, utcOffset: 0 }]);
  assert.deepEqual(explicitZero.reasons.map((r) => r.code), ['missing-iana']);
  const [both] = findPlaceIssues([{ ...clean, iana: '', utcOffset: null, lat: null, lon: null }]);
  assert.deepEqual(both.reasons.map((r) => r.code), ['missing-coords', 'assumed-utc']);
});

test('findPlaceIssues: a date-only chart with no place has nothing to resolve', () => {
  assert.deepEqual(findPlaceIssues([{ ...clean, place: null, lat: null, lon: null, iana: null, utcOffset: null, time: { certainty: 'unknown' } }]), []);
  const [timedNoPlace] = findPlaceIssues([{ ...clean, place: null, lat: null, lon: null, iana: null, utcOffset: null }]);
  assert.deepEqual(timedNoPlace.reasons.map((r) => r.code), ['missing-coords', 'assumed-utc']);
});

test('findPlaceIssues: samples and deleted people are skipped', () => {
  const bad = { ...clean, lat: null, lon: null, iana: null, utcOffset: null };
  assert.deepEqual(findPlaceIssues([
    { ...bad, id: 'sample-ada' },
    { ...bad, id: 'per_2', deletedAt: '2026-12-01T00:00:00Z' }
  ]), []);
  assert.equal(findPlaceIssues([{ ...bad, id: 'per_3' }, clean]).length, 1);
  assert.deepEqual(findPlaceIssues(undefined), []);
});
