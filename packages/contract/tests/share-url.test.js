import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeShareUrl, decodeShareUrl, carriesBirthDetails, normalizePerson, subjectRef, ORIGIN, buildEnvelope } from '../index.js';
import { BIRTHS, byId } from './helpers/fixtures.js';

const same = (a, b) => assert.deepEqual(normalizePerson(a), normalizePerson(b));

test('round trip: every fixture birth survives /chart, /timing and /bond in all three forms', () => {
  for (const b of BIRTHS) {
    for (const route of ['chart', 'timing']) for (const ext of ['', 'json', 'md']) {
      const url = encodeShareUrl({ route, ext, person: b.person });
      assert.ok(url.startsWith(`${ORIGIN}/${route}${ext ? '.' + ext : ''}?d=${b.person.date}`), url);
      const d = decodeShareUrl(url);
      assert.deepEqual([d.route, d.ext, d.private, d.neutral], [route, ext, false, false]);
      same(d.person, b.person);
      assert.equal(encodeShareUrl({ route, ext, person: d.person }), url, 'canonical: decode then encode gives the same URL');
    }
    const other = BIRTHS[(BIRTHS.indexOf(b) + 1) % BIRTHS.length];
    const bondUrl = encodeShareUrl({ route: 'bond', ext: 'json', a: b.person, b: other.person, context: 'cofounder' });
    const d = decodeShareUrl(bondUrl);
    same(d.a, b.person); same(d.b, other.person);
    assert.equal(d.context, 'cofounder');
  }
});

test('Open HD parameter names, and natal\'s additions for certainty', () => {
  const exact = encodeShareUrl({ route: 'chart', person: normalizePerson(byId('exact-nyc').person), origin: '' });
  assert.equal(exact, '/chart?d=1990-06-15&t=14%3A30&tz=-4&n=Ada%20Lindqvist&place=New%20York%2C%20United%20States&lat=40.7128&lon=-74.006&iana=America%2FNew_York');
  const approx = encodeShareUrl({ route: 'chart', person: byId('approx-denver-3h').person, origin: '' });
  assert.match(approx, /&tc=approx&tw=09%3A00-12%3A00$/);
  assert.ok(!/[?&]t=/.test(approx), 'a window is not a time');
  const unknown = encodeShareUrl({ route: 'chart', person: byId('unknown-mumbai').person, origin: '' });
  assert.match(unknown, /&tu=1&tc=unknown$/);
  assert.deepEqual(decodeShareUrl('/chart?d=1990-06-15&tu=1').person.time, { certainty: 'unknown' }, 'an Open HD link with tu=1 reads as unknown');
  assert.deepEqual(decodeShareUrl('/chart?d=1990-06-15').person.time, { certainty: 'unknown' }, 'no time is unknown, never noon');
  assert.equal(decodeShareUrl('https://openbirthchart.com/chart?d=1990-06-15&t=14:30&tz=-4').person.time.time, '14:30');
});

test('frame, neutral, detail, range and cursor pass through; unknown parameters are ignored', () => {
  const p = byId('exact-nyc').person;
  const url = encodeShareUrl({ route: 'timing', ext: 'json', person: p, frame: 'lahiri', neutral: true, detail: 'full', from: '2026-01-01', to: '2026-12-31', cursor: 'c25' });
  assert.match(url, /&frame=lahiri&neutral=1&detail=full&from=2026-01-01&to=2026-12-31&cursor=c25$/);
  assert.ok(!url.includes('Ada'), 'neutral drops the name');
  const d = decodeShareUrl(url);
  assert.deepEqual([d.frame, d.neutral, d.detail, d.from, d.to, d.cursor], ['lahiri', true, 'full', '2026-01-01', '2026-12-31', 'c25']);
  assert.equal(d.person.name, undefined);
  assert.equal(decodeShareUrl('/chart?d=1990-06-15&n=Ada&neutral=1').person.name, undefined, 'neutral wins over a name left in the link');
  const odd = decodeShareUrl('/chart.json?d=1990-06-15&t=14:30&labels=true&utm_source=x&d=2000-01-01#top');
  assert.equal(odd.labels, undefined, '`labels` cannot be switched on from a URL');
  assert.equal(odd.person.date, '1990-06-15', 'the first value of a repeated parameter wins');
});

test('private=1: the link carries the person ref and no birth detail, in either direction', () => {
  for (const b of BIRTHS) {
    const ref = subjectRef(normalizePerson(b.person));
    const url = encodeShareUrl({ route: 'chart', ext: 'json', ref, private: true });
    assert.equal(url, `${ORIGIN}/chart.json?p=${ref}&private=1`);
    assert.equal(carriesBirthDetails(url), false);
    assert.equal(carriesBirthDetails(encodeShareUrl({ route: 'chart', person: b.person })), true);
    assert.deepEqual([decodeShareUrl(url).ref, decodeShareUrl(url).person], [ref, null]);
    // Even if someone passes the person along with private: true, nothing of theirs is written.
    const careless = encodeShareUrl({ route: 'chart', person: b.person, ref, private: true });
    assert.equal(careless, `${ORIGIN}/chart?p=${ref}&private=1`);
  }
  const leaky = decodeShareUrl('/chart?d=1990-06-15&t=14:30&n=Ada&p=p_aaaaaaaaaaaa&private=1');
  assert.equal(leaky.person, null, 'birth details in a private link are not read');
  const bondUrl = encodeShareUrl({ route: 'bond', refA: 'p_aaaaaaaaaaaa', refB: 'p_bbbbbbbbbbbb', private: true, context: 'family' });
  assert.equal(bondUrl, `${ORIGIN}/bond?a.p=p_aaaaaaaaaaaa&b.p=p_bbbbbbbbbbbb&private=1`);
  assert.throws(() => encodeShareUrl({ route: 'chart', private: true }), /needs the person ref/);
  assert.throws(() => encodeShareUrl({ route: 'chart', private: true, ref: 'ada@example.com' }), RangeError);
  assert.throws(() => decodeShareUrl('/chart?p=1990-06-15&private=1'), RangeError, 'a ref is not a place to smuggle a date');
});

test('the person ref is derived, stable, and says nothing about the birth', () => {
  const p = normalizePerson(byId('exact-nyc').person);
  const ref = subjectRef(p);
  assert.match(ref, /^p_[a-z2-7]{12}$/);
  assert.equal(subjectRef(normalizePerson({ ...byId('exact-nyc').person, name: 'Another Name' })), ref, 'the name is not part of it');
  assert.notEqual(subjectRef(normalizePerson({ ...byId('exact-nyc').person, date: '1990-06-16' })), ref);
  assert.ok(!ref.includes('1990'));
});

test('bad links are refused', () => {
  for (const bad of ['/people?d=1990-06-15', 'not a url', '/chart?d=15-06-1990', '/chart?d=1990-06-15&tc=approx', '/chart?d=1990-06-15&tc=approx&tw=09:00-09:05',
    '/chart?d=1990-06-15&tc=maybe', '/chart?d=1990-06-15&tz=east', '/chart?d=1990-06-15&frame=tropical', '/chart?d=1990-06-15&detail=max', '/bond?a.d=1990-06-15&b.d=1991-01-01&ctx=rival', '/timing?d=1990-06-15&from=jan']) {
    assert.throws(() => decodeShareUrl(bad), RangeError, bad);
  }
  assert.throws(() => encodeShareUrl({ route: 'people', person: {} }), RangeError);
  assert.throws(() => encodeShareUrl({ route: 'chart' }), TypeError);
  assert.equal(decodeShareUrl('/chart?d=1990-06-15&n=%E0%A4%A').person.name, undefined, 'a broken escape is dropped, not guessed');
  assert.equal(decodeShareUrl('/chart').person, null);
});

test('an envelope\'s own link reopens the very same envelope', () => {
  for (const b of BIRTHS) {
    const original = buildEnvelope({ kind: 'profile', person: b.person, now: b.now });
    const d = decodeShareUrl(original.links.json);
    assert.equal(d.ext, 'json');
    assert.equal(JSON.stringify(buildEnvelope({ kind: 'profile', person: d.person, now: b.now })), JSON.stringify(original), b.id);
  }
});
