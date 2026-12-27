// The one plain line on each All Systems plate, for six sample births,
// and the shared calculation behind the five plates.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildEnvelope } from '@natal/contract';
import rawCorpus from '@natal/editorial/corpus.json' with { type: 'json' };
import { selectCorpus } from '@natal/editorial/resolve';
import { plateLine } from '../app/src/lib/plate-lines.js';
import { computeShared } from '../app/src/lib/chart-compute.js';
import { SAMPLE_CHARTS } from '../app/src/lib/store.js';

const NOW = '2026-12-16T09:00:00Z';
const AS_OF = '2026-12-16';
const SYSTEMS = ['tropical', 'hd', 'gk', 'places', 'vedic'];
const sample = (id) => SAMPLE_CHARTS.find((s) => s.id === id).person;
const NYC = { place: 'New York, United States', lat: 40.7128, lon: -74.006, iana: 'America/New_York' };
const exact = (time) => ({ certainty: 'exact', time });
const window = (start, end) => ({ certainty: 'approximate', window: { start, end } });

const BIRTHS = {
  exact: { name: 'Maya', date: '1990-06-05', time: exact('09:30'), ...NYC },
  nearEdge: sample('sample-exact-tromso'),
  approximate: { name: 'Ari', date: '1990-06-15', time: window('12:00', '18:00'), ...NYC },
  unknown: sample('sample-unknown-mumbai'),
  noPlace: { name: 'Bo', date: '1990-06-05', time: exact('09:30'), utcOffset: -4 },
  approximateNoPlace: { name: 'Cy', date: '1990-06-15', time: window('12:00', '18:00'), utcOffset: -4 }
};

function linesFor(person) {
  const base = { person, now: NOW, asOf: AS_OF };
  const env = buildEnvelope({ ...base, kind: 'profile', detail: 'standard' });
  const placesEnv = buildEnvelope({ ...base, kind: 'chart', system: 'places', detail: 'full' });
  return Object.fromEntries(SYSTEMS.map((s) => [s, plateLine(s, env, placesEnv)]));
}

const EXPECTED = {
  exact: {
    tropical: 'Sun in Gemini, Moon in Scorpio, Leo rising',
    hd: 'Manifesting Generator, 4/6',
    gk: "Life's Work: Key 35, line 4",
    places: 'Nearest line to your birthplace: Venus MC, about 1,050 km',
    vedic: 'Moon in Swati'
  },
  nearEdge: {
    tropical: 'Sun in Sagittarius, Moon in Aries, Taurus or Gemini rising',
    hd: 'Generator, 2/4',
    gk: "Life's Work: Key 10, line 2",
    places: 'Nearest line to your birthplace: Mercury MC, under 50 km',
    vedic: 'Moon in Ashwini'
  },
  approximate: {
    tropical: 'Sun in Gemini, Moon in Pisces. Rising sign needs a narrower time.',
    hd: 'Manifestor. Profile 2/5, 2/4 or 3/5.',
    gk: "Life's Work: Key 12, line 2 or 3",
    places: 'Lines need a birth time known to within 20 minutes',
    vedic: 'Moon in Purva Bhadrapada'
  },
  unknown: {
    tropical: 'Sun in Scorpio, Moon in Scorpio or Sagittarius. Rising sign needs a birth time.',
    hd: 'Projector or Manifesting Generator. Profile 5/1, 5/2 or 6/2.',
    gk: "Life's Work: Key 44, line 5 or 6",
    places: 'Lines need a birth time',
    vedic: 'Moon in Anuradha or Jyeshtha'
  },
  noPlace: {
    tropical: 'Sun in Gemini, Moon in Scorpio. Rising sign needs a birth place.',
    hd: 'Manifesting Generator, 4/6',
    gk: "Life's Work: Key 35, line 4",
    places: 'Add a birth place to find your nearest line',
    vedic: 'Moon in Swati'
  },
  approximateNoPlace: {
    tropical: 'Sun in Gemini, Moon in Pisces. Rising sign needs a birth place.',
    hd: 'Manifestor. Profile 2/5, 2/4 or 3/5.',
    gk: "Life's Work: Key 12, line 2 or 3",
    places: 'Lines need a birth time known to within 20 minutes',
    vedic: 'Moon in Purva Bhadrapada'
  }
};

for (const [name, expected] of Object.entries(EXPECTED)) {
  test(`plate lines: ${name}`, () => assert.deepEqual(linesFor(BIRTHS[name]), expected));
}

test('plate lines: a short time window gives the nearest line as a range, not one flat distance', () => {
  const at = (date, start, end) => linesFor({ name: 'x', date, time: window(start, end), ...NYC }).places;
  assert.equal(at('1990-06-05', '09:20', '09:40'), 'Nearest line to your birthplace: Venus MC or Saturn DC, about 850 to 1,100 km');
  // The window's own ends agree with the line an exact birth at that minute gets.
  // Two lines swap between coarse samples here: an exact birth at one minute inside gives about 850 km.
  const quito = { name: 'q', date: '1984-09-18', place: 'Quito', lat: -0.18, lon: -78.47, iana: 'America/Guayaquil', time: window('13:08', '13:28') };
  assert.equal(linesFor(quito).places, 'Nearest line to your birthplace: Venus MC or Jupiter AC, about 400 to 850 km');
  const exactAt = (t) => linesFor({ ...BIRTHS.exact, time: exact(t) }).places;
  assert.equal(exactAt('09:20'), 'Nearest line to your birthplace: Saturn DC, about 1,000 km');
  assert.equal(exactAt('09:40'), 'Nearest line to your birthplace: Venus MC, about 850 km');
});

test('plate lines: every line stays whole across dates, times and certainties', () => {
  const times = [{ certainty: 'unknown' }, window('00:00', '06:00'), window('12:00', '12:15'), exact('00:03'), exact('23:58')];
  for (let i = 0; i < 40; i++) {
    const date = new Date(Date.UTC(1950 + i * 2, (i * 5) % 12, 1 + (i * 7) % 28)).toISOString().slice(0, 10);
    const place = i % 3 ? NYC : { utcOffset: 5.5 };
    const person = { name: 'x', date, time: times[i % times.length], ...place };
    const lines = linesFor(person);
    for (const [system, line] of Object.entries(lines)) {
      const at = `${date} ${JSON.stringify(person.time)} ${system}: "${line}"`;
      assert.doesNotMatch(line, /undefined|null|NaN|12:00/, at);
      assert.doesNotMatch(line, /\b(in|Key|(?<!nearest )line|or|Profile|needs)(?=$|[,.])|^[,.]|  |, ,/, at);
    }
    if (person.time.certainty === 'unknown') {
      assert.match(lines.tropical, /Rising sign needs a birth time\.$/);
      assert.equal(lines.places, 'Lines need a birth time');
    }
  }
});

// ---- Compute once ---------------------------------------------------------------------------

const corpus = selectCorpus(rawCorpus, { allowReviewed: true });

/** Every envelope the page builds, in page order, from one shared result or each on its own. */
function pageEnvelopes(person, { houseSystem, compare }, shared) {
  const base = { person, now: NOW, asOf: AS_OF, corpus };
  const houses = { ...base, houseSystem };
  const chart = (system, extra = {}) => buildEnvelope({
    ...base, kind: 'chart', system, detail: 'full', ...extra, computed: shared?.forSystem(system)
  });
  return {
    profile: buildEnvelope({ ...houses, kind: 'profile', detail: 'standard', compare, computed: shared?.timed }),
    timing: buildEnvelope({ ...houses, kind: 'timing', detail: 'standard', scan: 'hero', computed: shared?.timed }),
    hd: chart('hd', { compare }),
    gk: chart('gk'),
    tropical: chart('tropical', { houseSystem }),
    vedic: chart('vedic'),
    places: chart('places'),
    chordMoon: buildEnvelope({ ...houses, kind: 'chord', body: 'moon', detail: 'standard', computed: shared?.natal }),
    chordPluto: buildEnvelope({ ...houses, kind: 'chord', body: 'pluto', detail: 'standard', computed: shared?.natal })
  };
}

/** A result computed with timing also says the period lord was left out. True, and the only difference
 *  allowed: one omission, in the list, the count, the note and the brief. */
function withoutPeriodLord(env) {
  const u = env.uncertainty;
  const extra = u.omitted.includes('dasha') ? 1 : 0;
  return {
    ...env,
    uncertainty: {
      ...u,
      counts: { ...u.counts, omitted: u.counts.omitted - extra },
      brief: u.brief.replace(', the period lord.', '.'),
      omitted: u.omitted.filter((id) => id !== 'dasha'),
      notes: u.notes.filter((n) => !/^The Vimshottari period lord is/.test(n))
    }
  };
}

const PARITY = {
  exact: BIRTHS.exact,
  'quiet sky': sample('sample-quiet-nyc'),
  'unknown time': BIRTHS.unknown
};
const VIEWS = {
  'Whole Sign': { houseSystem: 'whole-sign', compare: null },
  Placidus: { houseSystem: 'placidus', compare: null },
  'Lahiri compare': { houseSystem: 'whole-sign', compare: 'lahiri' },
  'Placidus + Lahiri compare': { houseSystem: 'placidus', compare: 'lahiri' }
};

for (const [birthName, person] of Object.entries(PARITY)) {
  for (const [viewName, view] of Object.entries(VIEWS)) {
    test(`compute once: ${birthName}, ${viewName}: shared envelopes equal separate ones`, () => {
      const shared = computeShared({ person, asOf: AS_OF, ...view });
      const one = pageEnvelopes(person, view, shared);
      const own = pageEnvelopes(person, view, null);
      for (const name of Object.keys(own)) {
        const [a, b] = person.time.certainty === 'unknown'
          ? [withoutPeriodLord(one[name]), withoutPeriodLord(own[name])]
          : [one[name], own[name]];
        assert.deepEqual(a, b, name);
      }
    });
  }
}

test('compute once: the same inputs reuse the result, any changed input does not', () => {
  const base = { person: BIRTHS.exact, asOf: AS_OF, houseSystem: 'whole-sign', compare: null };
  const first = computeShared(base);
  assert.equal(computeShared({ ...base, person: { ...BIRTHS.exact } }), first);
  for (const change of [
    { person: { ...BIRTHS.exact, time: exact('09:31') } }, { asOf: '2026-12-17' }, { houseSystem: 'placidus' }, { compare: 'lahiri' }
  ]) {
    assert.notEqual(computeShared({ ...base, ...change }), computeShared(base), JSON.stringify(change));
  }
});
