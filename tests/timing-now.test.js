/**
 * Now, the returning home on /timing.
 * - compareVisit: first visit, same sky, began / peaked / ended, a same-day revisit keeps the
 *   comparison with the day before, a stored date after today is not a past visit.
 * - activeItems: three systems; the Moon never makes a Human Design item; Gene Keys counts only
 *   the Sun or Earth on a sphere's own key.
 * - skyLine reads the real 12:00 UTC sky; visitKey carries no birth data.
 * - The install manifest and its icons are local, linked from index.html and typed in _headers.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { skyOn, buildEnvelope, timingOn, selectRightNow } from '@natal/contract';
import {
  compareVisit,
  activeItems,
  skyLine,
  signOf,
  visitKey,
  readVisit,
  writeVisit,
  pickQuestion,
  vedicItem
} from '../app/src/lib/now.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const A = { id: 'ch:transit.saturn.square.sun@2026-11-01', system: 'astrology', label: 'Saturn square birth Sun', phase: 'approaching', peaks: ['2026-12-20', '2027-03-01'] };
const B = { id: 'ch:transit.jupiter.trine.moon@2026-10-01', system: 'astrology', label: 'Jupiter trine birth Moon', phase: 'integrating', peaks: ['2026-11-10'] };
const H = { id: 'hd:channel:20-34', system: 'hd', label: 'Channel 20–34 Charisma' };

test('compareVisit: a first visit, then the same sky, then what began, peaked and ended', () => {
  const first = compareVisit(null, [B], '2026-12-10');
  assert.equal(first.visit.kind, 'first');
  assert.deepEqual(first.record.items.map((i) => i.id), [B.id]);
  assert.equal(first.record.prior, null);

  const same = compareVisit(first.record, [B], '2026-12-12');
  assert.equal(same.visit.kind, 'same');
  assert.equal(same.visit.since, '2026-12-10');

  const changed = compareVisit(same.record, [A, H], '2026-12-22');
  assert.equal(changed.visit.kind, 'changed');
  assert.equal(changed.visit.since, '2026-12-12');
  const byKind = Object.fromEntries(changed.visit.changes.map((c) => [c.id, c.kind]));
  // A peaked on 12-20, inside the gap: told once, by its peak (not also as "began")
  assert.equal(byKind[A.id], 'peaked');
  assert.equal(changed.visit.changes.find((c) => c.id === A.id).date, '2026-12-20');
  assert.equal(byKind[H.id], 'began');
  assert.equal(byKind[B.id], 'ended');
  assert.equal(changed.visit.changes.length, 3);
});

test('compareVisit: coming back the same day still compares with the visit before today', () => {
  const day1 = compareVisit(null, [B], '2026-12-10').record;
  const day2 = compareVisit(day1, [A], '2026-12-22');
  const again = compareVisit(day2.record, [A], '2026-12-22');
  assert.equal(again.visit.kind, 'changed');
  assert.equal(again.visit.since, '2026-12-10');
  assert.deepEqual(again.visit.changes, day2.visit.changes);
  // A first visit revisited the same day is still a first visit
  const once = compareVisit(null, [A], '2026-12-22').record;
  assert.equal(compareVisit(once, [A], '2026-12-22').visit.kind, 'first');
});

test('compareVisit: a stored date after today, or junk, is not a past visit', () => {
  assert.equal(compareVisit({ date: '2027-05-01', items: [B] }, [A], '2026-12-22').visit.kind, 'first');
  assert.equal(compareVisit({ date: 'nope', items: [] }, [A], '2026-12-22').visit.kind, 'first');
  assert.equal(compareVisit('garbage', [A], '2026-12-22').visit.kind, 'first');
  // Bad items from an older format are dropped, not trusted (and never crash the page)
  const r = compareVisit({ date: '2026-12-01', items: [null, 7, { id: 3 }, { id: B.id, system: 'astrology', label: B.label }] }, [A], '2026-12-22');
  assert.deepEqual(r.visit.changes.map((c) => [c.id, c.kind]), [[A.id, 'peaked'], [B.id, 'ended']]);
});

test('compareVisit stores ids, systems and labels only', () => {
  const { record } = compareVisit(null, [A], '2026-12-22');
  assert.deepEqual(Object.keys(record.items[0]).sort(), ['id', 'label', 'system']);
});

test('activeItems: Western chapters by the Right Now rule, HD channels without the Moon, GK Sun/Earth on own keys', () => {
  const person = { name: 'I', date: '1985-12-21', time: { certainty: 'exact', time: '10:15' }, iana: 'Europe/Oslo', lat: 69.6492, lon: 18.9553 };
  const env = buildEnvelope({ kind: 'timing', person, now: '2026-12-16T09:00:00Z', asOf: '2026-12-16', detail: 'full', scan: 'full' });
  const chapters = timingOn(env.data, '2026-12-16').chapters;
  const items = activeItems({
    chapters,
    date: '2026-12-16',
    headlineOf: (c) => `H ${c.id}`,
    hdReport: { personal: [
      { gates: [20, 34], name: 'Charisma', natalGate: 20, transitGate: 34, bodies: ['mars'] },
      { gates: [1, 8], name: 'Inspiration', natalGate: 1, transitGate: 8, bodies: ['moon'] },
      { gates: [2, 14], name: 'the Beat', natalGate: 2, transitGate: 14, bodies: ['moon', 'venus'] }
    ] },
    gkHits: [
      { body: 'sun', kind: 'key', key: 38, slug: 'lifes-work', sphereName: 'Life’s Work' },
      { body: 'sun', kind: 'partner', key: 39, slug: 'evolution', sphereName: 'Evolution' },
      { body: 'mars', kind: 'key', key: 5, slug: 'radiance', sphereName: 'Radiance' }
    ]
  });
  const western = items.filter((i) => i.system === 'astrology');
  // The first Western item is the chapter Right Now picks; every one clears the threshold
  assert.equal(western[0].id, selectRightNow(chapters.filter((c) => c.kind !== 'period'), '2026-12-16').chapterId);
  assert.ok(western.length < chapters.filter((c) => ['approaching', 'peak', 'integrating'].includes(c.phase)).length, 'weaker active chapters stay out');
  assert.equal(western[0].label, `H ${western[0].id}`);
  assert.deepEqual(items.filter((i) => i.system !== 'astrology').map((i) => i.id), ['hd:channel:20-34', 'hd:channel:2-14', 'gk:lifes-work:38']);
  assert.match(items.find((i) => i.id === 'hd:channel:2-14').label, /with Venus in Gate 14$/);
  // The Quiet Sky sample date: no Western item
  const quietPerson = { name: 'A', date: '1990-06-15', time: { certainty: 'exact', time: '14:30' }, iana: 'America/New_York', lat: 40.7128, lon: -74.006 };
  const qEnv = buildEnvelope({ kind: 'timing', person: quietPerson, now: '2026-12-16T09:00:00Z', asOf: '2026-12-16', detail: 'full', scan: 'full' });
  assert.equal(activeItems({ chapters: timingOn(qEnv.data, '2026-12-16').chapters, date: '2026-12-16' }).length, 0);
  assert.equal(activeItems({}).length, 0);
});

test('compareVisit: a chapter still running that left the list eased; a past one ended', () => {
  const { record } = compareVisit(null, [A, B], '2026-12-10');
  const r = compareVisit(record, [], '2026-12-22', (id) => id === B.id);
  assert.deepEqual(r.visit.changes.map((c) => [c.id, c.kind]), [[A.id, 'eased'], [B.id, 'ended']]);
});

test('skyLine reads the real noon sky in one line; signOf wraps', () => {
  const line = skyLine(skyOn('2026-12-22'));
  assert.match(line, /^Sun in Capricorn · Moon in [A-Z][a-z]+ · Sun in Gate \d+\.\d, Earth in Gate \d+\.\d$/);
  assert.equal(signOf(359.9), 'Pisces');
  assert.equal(signOf(-0.1), 'Pisces');
  assert.equal(signOf(NaN), null);
  assert.equal(skyLine({}), '');
});

test('visitKey is stable per birth and carries no birth data; storage failures are quiet', () => {
  const p = { date: '1990-06-15', time: { certainty: 'exact', time: '14:30' }, lat: 40.7128, lon: -74.006, iana: 'America/New_York' };
  const k = visitKey(p);
  assert.equal(k, visitKey({ ...p }));
  assert.notEqual(k, visitKey({ ...p, date: '1990-06-16' }));
  assert.ok(!/1990|14:30|40\.7/.test(k));
  // A house system or a different approximate window is a different chart: its own snapshot
  assert.notEqual(visitKey(p, 'placidus'), visitKey(p, 'whole-sign'));
  const approx = (start, end) => ({ ...p, time: { certainty: 'approximate', window: { start, end } } });
  assert.notEqual(visitKey(approx('08:00', '10:00')), visitKey(approx('09:00', '11:00')));
  const broken = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('quota'); } };
  assert.equal(readVisit(k, broken), null);
  assert.doesNotThrow(() => writeVisit(k, { date: '2026-12-22', items: [] }, broken));
  const mem = new Map();
  const store = { getItem: (key) => mem.get(key) ?? null, setItem: (key, v) => mem.set(key, v) };
  writeVisit(k, { date: '2026-12-22', items: [] }, store);
  assert.deepEqual(readVisit(k, store), { date: '2026-12-22', items: [] });
});

test('pickQuestion: only a real question from an active Astrology chapter, else nothing', () => {
  assert.equal(pickQuestion([A, H], () => null), null);
  assert.equal(pickQuestion([A], () => '   '), null);
  assert.equal(pickQuestion([H], () => 'Never asked of HD items?'), null);
  assert.deepEqual(pickQuestion([A], () => ' What are you building? '), { id: A.id, label: A.label, question: 'What are you building?' });
});

test('vedicItem names the period, or nothing without an era', () => {
  assert.equal(vedicItem(null, () => 'x'), null);
  assert.deepEqual(vedicItem({ mahadasha: { lord: 'mercury' }, antardasha: { lord: 'moon' } }, () => 'Moon in Mercury'),
    { id: 'dasha:mercury.moon', system: 'vedic', label: 'Moon in Mercury' });
});

test('install: local manifest and icons, linked from index.html, typed in _headers', () => {
  const manifest = JSON.parse(readFileSync(join(ROOT, 'app/public/manifest.webmanifest'), 'utf8'));
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.start_url, '/timing');
  assert.ok(manifest.name && manifest.short_name);
  for (const icon of manifest.icons) {
    assert.ok(icon.src.startsWith('/'), `icon ${icon.src} is local`);
    assert.ok(existsSync(join(ROOT, 'app/public', icon.src)), `icon ${icon.src} exists`);
  }
  assert.ok(manifest.icons.some((i) => i.sizes === '512x512' && i.type === 'image/png'));
  const html = readFileSync(join(ROOT, 'app/index.html'), 'utf8');
  assert.match(html, /<link rel="manifest" href="\/manifest\.webmanifest">/);
  assert.match(html, /<link rel="apple-touch-icon" href="\/icons\/apple-touch-icon\.png">/);
  assert.ok(!/https?:\/\//.test(html), 'index.html loads nothing from another origin');
  const headers = readFileSync(join(ROOT, 'app/public/_headers'), 'utf8');
  assert.match(headers, /\/manifest\.webmanifest\n {2}Content-Type: application\/manifest\+json/);
});
