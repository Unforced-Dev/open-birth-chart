/**
 * Global Open-Meteo place search and exact-time HD centers.
 *
 * Open-Meteo is faked with a `fetchImpl` serving recorded response shapes (real field names:
 * name, latitude, longitude, feature_code, admin1, country, timezone), so these stay offline.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildEnvelope, normalizePerson } from '@natal/contract';
import { resolvePlace, openMeteoFallback, handlePlacesRequest } from '../worker/places.js';
import { enrichPersonPlace } from '../worker/exports.js';
import { envelopeToHdModel } from '../app/src/components/hd-bodygraph.js';

const row = (name, admin1, country, latitude, longitude, timezone, feature_code = 'PPL') =>
  ({ name, admin1, country, latitude, longitude, timezone, feature_code });

// Keyed by the exact `name` the worker asks Open-Meteo for.
const OPEN_METEO = {
  'Evanston, IL': [],
  Evanston: [
    row('Evanston', 'Wyoming', 'United States', 41.26828, -110.96324, 'America/Denver', 'PPLA2'),
    row('Evanston Hospital Heliport', 'Illinois', 'United States', 42.0657, -87.6834, 'America/Chicago', 'AIRH'),
    row('Evanston', 'Illinois', 'United States', 42.04114, -87.69006, 'America/Chicago'),
    row('Evanston', 'Indiana', 'United States', 38.0, -86.9, 'America/Chicago')
  ],
  'Chapel Hill, NC': [],
  'Chapel Hill': [
    row('Chapel Hill', 'Tennessee', 'United States', 35.6264, -86.6933, 'America/Chicago'),
    row('Chapel Hill', 'North Carolina', 'United States', 35.9132, -79.05584, 'America/New_York')
  ],
  'Ft Worth': [],
  'Fort Worth': [
    row('Fort Worth Spinks Airport', 'Texas', 'United States', 32.5652, -97.3081, 'America/Chicago', 'AIRP'),
    row('Fort Worth', 'Texas', 'United States', 32.72541, -97.32085, 'America/Chicago', 'PPLA2')
  ],
  'Boulder Dam': [
    row('Boulder Dam', 'Nevada', 'United States', 36.0161, -114.7377, 'America/Los_Angeles', 'DAM')
  ],
  'London, Antarctica': [],
  London: [
    row('London', 'England', 'United Kingdom', 51.50853, -0.12574, 'Europe/London', 'PPLC'),
    row('London', 'Ontario', 'Canada', 42.98339, -81.23304, 'America/Toronto', 'PPL')
  ],
  Bould: [
    // Same town as CITY_TABLE's Boulder, a few hundredths of a degree off: must dedupe.
    row('Boulder', 'Colorado', 'United States', 40.01499, -105.27055, 'America/Denver', 'PPLA2'),
    row('Boulder', 'Montana', 'United States', 46.23659, -112.12083, 'America/Denver', 'PPLA2')
  ],
  Zyzzxville: [row('Zyzzxville', 'Nowhere', 'Atlantis', 10.5, 20.5, undefined)],
  York: [row('York', 'England', 'United Kingdom', 53.95763, -1.08271, 'Europe/London', 'PPLA2')],
  'Toronto, ON': [],
  Toronto: [
    { ...row('Toronto', 'Ontario', 'Canada', 43.70643, -79.39864, 'America/Toronto', 'PPLA'), country_code: 'CA' },
    { ...row('Toronto', 'Ohio', 'United States', 40.46423, -80.60091, 'America/New_York'), country_code: 'US' }
  ],
  'Ontario, CA': [],
  Ontario: [
    { ...row('Ontario', 'Ontario', 'Canada', 50.00068, -86.00098, 'America/Toronto', 'ADM1'), country_code: 'CA' },
    { ...row('Ontario', 'California', 'United States', 34.06334, -117.65089, 'America/Los_Angeles'), country_code: 'US' }
  ],
  'Richmond, CA': [],
  Richmond: [
    { ...row('Richmond', 'Virginia', 'United States', 37.55376, -77.46026, 'America/New_York', 'PPLA'), country_code: 'US' },
    { ...row('Richmond', 'California', 'United States', 37.93576, -122.34775, 'America/Los_Angeles'), country_code: 'US' }
  ],
  '北京': [{ ...row('Beijing', 'Beijing', 'China', 39.9075, 116.39723, 'Asia/Shanghai', 'PPLC'), country_code: 'CN' }],
  // Open-Meteo matches by prefix: a different town comes back for a spelling it doesn't know.
  Muenchen: [{ ...row('Münchendorf', 'Lower Austria', 'Austria', 48.03, 16.38, 'Europe/Vienna'), country_code: 'AT' }],
  Lodz: [row('Łódź', 'Łódź Voivodeship', 'Poland', 51.75, 19.46667, 'Europe/Warsaw', 'PPLA')],
  'Berlin, DE': [],
  Berlin: [
    { ...row('Berlin', 'Land Berlin', 'Germany', 52.52437, 13.41053, 'Europe/Berlin', 'PPLC'), country_code: 'DE' },
    { ...row('Berlin', 'New Hampshire', 'United States', 44.46867, -71.18508, 'America/New_York'), country_code: 'US' }
  ]
};

function fakeOpenMeteo() {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const u = new URL(url);
    assert.equal(u.origin + u.pathname, 'https://geocoding-api.open-meteo.com/v1/search');
    assert.equal(u.searchParams.get('count'), '10');
    assert.ok(init?.signal, 'every lookup carries an abort signal for the timeout');
    const name = u.searchParams.get('name');
    calls.push(name);
    const results = OPEN_METEO[name] || [];
    return new Response(JSON.stringify(results.length ? { results } : {}), {
      headers: { 'content-type': 'application/json' }
    });
  };
  return { fetchImpl, calls };
}

test('populated places win over heliports, airports and dams', async () => {
  const { fetchImpl } = fakeOpenMeteo();
  const ev = await resolvePlace('Evanston', { fetchImpl, limit: 10 });
  assert.ok(ev.candidates.length >= 3);
  assert.ok(ev.candidates.every((c) => !/Heliport/.test(c.label)), 'no heliport when towns exist');

  const fw = await resolvePlace('Fort Worth', { fetchImpl });
  assert.ok(fw.candidates.every((c) => !/Airport/.test(c.label)));

  // Only a non-populated hit exists: it is still offered rather than nothing.
  const dam = await openMeteoFallback('Boulder Dam', 5, fetchImpl);
  assert.equal(dam.length, 1);
  assert.equal(dam[0].iana, 'America/Los_Angeles');
});

test('"Evanston, IL" and "Chapel Hill, NC" retry the city and keep only the named state', async () => {
  const { fetchImpl, calls } = fakeOpenMeteo();
  const ev = await resolvePlace('Evanston, IL', { fetchImpl, date: '1985-07-04', time: '10:00' });
  assert.equal(ev.candidates.length, 1);
  assert.equal(ev.candidates[0].label, 'Evanston, Illinois, United States');
  assert.equal(ev.candidates[0].iana, 'America/Chicago');
  assert.deepEqual(calls.slice(0, 2), ['Evanston, IL', 'Evanston']);

  const ch = await resolvePlace('Chapel Hill, NC', { fetchImpl });
  assert.equal(ch.candidates.length, 1);
  assert.equal(ch.candidates[0].region, 'North Carolina');
  assert.equal(ch.candidates[0].lat, 35.9132);
  assert.equal(ch.candidates[0].lon, -79.0558);
});

test('"Ft Worth" is retried as "Fort Worth"', async () => {
  const { fetchImpl, calls } = fakeOpenMeteo();
  const { candidates } = await resolvePlace('Ft Worth', { fetchImpl });
  assert.ok(calls.includes('Fort Worth'), `asked for Fort Worth: ${calls.join(' | ')}`);
  assert.equal(candidates[0].name, 'Fort Worth');
  assert.equal(candidates[0].iana, 'America/Chicago');
});

test('a contradicting qualifier still returns nothing', async () => {
  const { fetchImpl } = fakeOpenMeteo();
  assert.deepEqual((await resolvePlace('London, Antarctica', { fetchImpl })).candidates, []);
  assert.deepEqual((await resolvePlace('Paris, Mars', { fetchImpl })).candidates, []);
});

test('offline index hits come first and Open-Meteo duplicates are dropped', async () => {
  const { fetchImpl } = fakeOpenMeteo();
  const { candidates } = await resolvePlace('Bould', { fetchImpl, limit: 5 });
  const colorado = candidates.filter((c) => c.name === 'Boulder' && c.region === 'Colorado');
  assert.equal(colorado.length, 1, candidates.map((c) => c.label).join(' | '));
  assert.equal(candidates[0].label, colorado[0].label, 'the CITY_TABLE hit leads');
  assert.ok(candidates.some((c) => c.region === 'Montana'), 'new towns from Open-Meteo are appended');

  // An exact offline hit never goes to the network.
  const exact = fakeOpenMeteo();
  await resolvePlace('Boulder', { fetchImpl: exact.fetchImpl });
  assert.deepEqual(exact.calls, []);
});

test('without ENABLE_EXTERNAL_GEOCODE or fetchImpl, resolvePlace makes no network call', async () => {
  const original = globalThis.fetch;
  let called = 0;
  globalThis.fetch = async () => {
    called++;
    throw new Error('network');
  };
  try {
    assert.deepEqual((await resolvePlace('Evanston, IL')).candidates, []);
    await resolvePlace('Zyzzxville', { env: { ENABLE_EXTERNAL_GEOCODE: 'false' } });
    assert.equal(called, 0);
    // With the flag on, the worker's global fetch is used.
    await resolvePlace('Zyzzxville', { env: { ENABLE_EXTERNAL_GEOCODE: 'true' } });
    assert.equal(called, 1);
  } finally {
    globalThis.fetch = original;
  }
});

test('Open-Meteo hits get the historical offset for the birth date, DST included', async () => {
  const { fetchImpl } = fakeOpenMeteo();
  const summer = await resolvePlace('Evanston, IL', { fetchImpl, date: '1985-07-04', time: '10:00' });
  const winter = await resolvePlace('Evanston, IL', { fetchImpl, date: '1985-01-15', time: '10:00' });
  assert.equal(summer.candidates[0].utcOffset, -5);
  assert.equal(winter.candidates[0].utcOffset, -6);
  const fw = await resolvePlace('Ft Worth', { fetchImpl, date: '1970-07-01', time: '08:00' });
  assert.equal(fw.candidates[0].utcOffset, -5);
});

test('an Open-Meteo hit without a timezone never invents UTC+0', async () => {
  const { fetchImpl } = fakeOpenMeteo();
  const { candidates } = await resolvePlace('Zyzzxville', { fetchImpl, date: '1990-06-15', time: '14:30' });
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].iana, null);
  assert.equal(candidates[0].utcOffset, null);
});

test('a failing or slow Open-Meteo degrades to the offline result', async () => {
  const failing = async () => { throw new Error('down'); };
  assert.deepEqual((await resolvePlace('Evanston, IL', { fetchImpl: failing })).candidates, []);
  const notOk = async () => new Response('busy', { status: 503 });
  assert.deepEqual((await resolvePlace('Evanston', { fetchImpl: notOk })).candidates, []);
  // A hung request is aborted by the timeout.
  const hang = (_url, init) => new Promise((_, reject) => {
    init.signal.addEventListener('abort', () => reject(new Error('aborted')));
  });
  const started = Date.now();
  await assert.rejects(openMeteoFallback('Evanston', 5, hang, { timeoutMs: 30 }));
  assert.ok(Date.now() - started < 2000);
});

// 09:00 in Boulder on 1990-06-15: the Solar Plexus is defined at the stated time and open
// 15 minutes away, so the engine marks it time-sensitive.
const BOULDER = { name: 'T', date: '1990-06-15', iana: 'America/Denver', lat: 40.015, lon: -105.2705, place: 'Boulder' };
const NOW = '2026-01-01T00:00:00Z';

test('an exact time keeps a ±15 min boundary center Defined, with its fact for the * marker', () => {
  const env = buildEnvelope({
    kind: 'chart', system: 'hd', now: NOW, detail: 'full',
    person: { ...BOULDER, time: { certainty: 'exact', time: '09:00' } }
  });
  const solar = env.data.facts.find((f) => f.id === 'natal.hd.center.solar');
  assert.equal(solar.sensitivity, 'timeSensitive', 'fixture still sits on a boundary');
  assert.equal(solar.value, 'defined');

  const model = envelopeToHdModel(env);
  assert.ok(model.centers.definedNames.includes('solar'));
  assert.ok(!model.centers.uncertainNames.includes('solar'));
  assert.equal(model.centers.factByKey.solar.sensitivity, 'timeSensitive');
  const all = [
    ...model.centers.definedNames, ...model.centers.openNames,
    ...model.centers.undefinedNames, ...model.centers.uncertainNames
  ];
  assert.equal(all.length, new Set(all).size, 'no center listed twice');
  assert.equal(all.length, 9, 'every center listed');
});

test('approximate and unknown times still hatch a center that changes', () => {
  const approx = envelopeToHdModel(buildEnvelope({
    kind: 'chart', system: 'hd', now: NOW, detail: 'full',
    person: { ...BOULDER, time: { certainty: 'approximate', window: { start: '08:45', end: '09:15' } } }
  }));
  const solar = approx.centers.factByKey.solar;
  assert.equal(solar.sensitivity, 'timeSensitive');
  assert.ok(approx.centers.uncertainNames.includes('solar'));
  assert.ok(!approx.centers.definedNames.includes('solar'));

  const unknown = envelopeToHdModel(buildEnvelope({
    kind: 'chart', system: 'hd', now: NOW, detail: 'full',
    person: { ...BOULDER, time: { certainty: 'unknown' } }
  }));
  for (const [key, cf] of Object.entries(unknown.centers.factByKey)) {
    if (cf.sensitivity === 'timeSensitive') {
      assert.ok(unknown.centers.uncertainNames.includes(key), key);
      assert.ok(!unknown.centers.definedNames.includes(key), key);
    }
  }
});

test('normalizing a person twice keeps "assumed-utc" (the app normalizes before buildEnvelope)', () => {
  const once = normalizePerson({ date: '1990-06-15', time: { certainty: 'exact', time: '14:30' } });
  assert.equal(once.timezone.source, 'assumed-utc');
  assert.equal(normalizePerson(once).timezone.source, 'assumed-utc');
  const env = buildEnvelope({ kind: 'chart', system: 'hd', now: NOW, detail: 'full', person: once });
  assert.equal(env.uncertainty.timezone.source, 'assumed-utc');
  // A real offset of 0 given by the person stays theirs.
  assert.equal(normalizePerson({ date: '1990-06-15', utcOffset: 0 }).timezone.source, 'user-offset');
  assert.equal(normalizePerson(normalizePerson({ date: '1990-06-15', utcOffset: 0 })).timezone.source, 'user-offset');
});

test('a town whose name sits inside a bigger offline city is still found, and listed first', async () => {
  const { fetchImpl, calls } = fakeOpenMeteo();
  const { candidates } = await resolvePlace('York', { fetchImpl, limit: 5 });
  assert.ok(calls.includes('York'), 'Open-Meteo was asked although the index had fuzzy hits');
  assert.equal(candidates[0].label, 'York, England, United Kingdom', candidates.map((c) => c.label).join(' | '));
  const one = await resolvePlace('York', { fetchImpl, limit: 1 });
  assert.equal(one.candidates[0].iana, 'Europe/London', 'limit 1 (exports) takes the real York');
});

test('province and ISO country codes qualify Open-Meteo hits', async () => {
  const { fetchImpl } = fakeOpenMeteo();
  const to = await openMeteoFallback('Toronto, ON', 5, fetchImpl);
  assert.deepEqual(to.map((c) => c.region), ['Ontario']);
  const be = await openMeteoFallback('Berlin, DE', 5, fetchImpl);
  assert.deepEqual(be.map((c) => c.country), ['Germany']);
});

test('an Open-Meteo outage is not cached as the answer', async () => {
  const store = new Map();
  const CALC_CACHE = { async get(k) { return store.get(k) ?? null; }, async put(k, v) { store.set(k, v); } };
  const original = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('down'); };
  try {
    const down = await resolvePlace('York', { env: { CALC_CACHE, ENABLE_EXTERNAL_GEOCODE: 'true' } });
    assert.ok(down.candidates.length > 0, 'offline fuzzy hits still answer');
    assert.equal(store.size, 0, 'nothing cached while Open-Meteo is down');
    globalThis.fetch = fakeOpenMeteo().fetchImpl;
    const up = await resolvePlace('York', { env: { CALC_CACHE, ENABLE_EXTERNAL_GEOCODE: 'true' } });
    assert.equal(up.candidates[0].label, 'York, England, United Kingdom');
    assert.equal(store.size, 1);
    assert.ok([...store.keys()][0].startsWith('places:v3:'));
  } finally {
    globalThis.fetch = original;
  }
});

test('submit-time auto-pick takes only a place that clearly matches the typed text', async () => {
  const { clearPlaceMatch } = await import('../app/src/views/entry.js');
  const evIL = { name: 'Evanston', label: 'Evanston, Illinois, United States' };
  const evWY = { name: 'Evanston', label: 'Evanston, Wyoming, United States' };
  assert.equal(clearPlaceMatch('Evanston, IL', [evIL]), evIL);
  assert.equal(clearPlaceMatch('Ft Worth', [{ name: 'Fort Worth', label: 'Fort Worth, Texas, United States' }]).name, 'Fort Worth');
  assert.equal(clearPlaceMatch('Evanston, Wyoming, United States', [evIL, evWY]), evWY);
  assert.equal(clearPlaceMatch('Evanston', [evWY, evIL]), null, 'two Evanstons: the person picks');
  assert.equal(clearPlaceMatch('Kent', [{ name: 'Tashkent', label: 'Tashkent, Uzbekistan' }]), null, 'never a different city');
  assert.equal(clearPlaceMatch('Qxz', []), null);
});

test('a US state code beats the same ISO country code when a town fits the state', async () => {
  const { fetchImpl } = fakeOpenMeteo();
  const hits = await openMeteoFallback('Ontario, CA', 5, fetchImpl);
  assert.deepEqual(hits.map((h) => h.region), ['California', 'Ontario'], 'state reading first, country kept');
});

test('ASCII typing finds towns spelled with ø/ł (fold transliterates)', async () => {
  const { fetchImpl } = fakeOpenMeteo();
  const { candidates } = await resolvePlace('Lodz', { fetchImpl });
  assert.equal(candidates[0].name, 'Łódź');
  assert.equal((await resolvePlace('Tromso')).candidates[0].iana, 'Europe/Oslo', 'offline Tromsø matches "Tromso"');
});

test('a named offline hit ("Boulder, CO") answers without the network', async () => {
  const { fetchImpl, calls } = fakeOpenMeteo();
  const { candidates } = await resolvePlace('Boulder, CO', { fetchImpl });
  assert.equal(candidates[0].region, 'Colorado');
  assert.deepEqual(calls, []);
});

test('places API sends no-store while Open-Meteo is failing', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('down'); };
  try {
    const env = { ENABLE_EXTERNAL_GEOCODE: 'true' };
    const down = await handlePlacesRequest(new Request('https://x.test/api/v1/places?q=York'), env);
    assert.equal(down.headers.get('cache-control'), 'no-store');
    globalThis.fetch = fakeOpenMeteo().fetchImpl;
    const up = await handlePlacesRequest(new Request('https://x.test/api/v1/places?q=York'), env);
    assert.equal(up.headers.get('cache-control'), 'public, max-age=3600');
  } finally {
    globalThis.fetch = original;
  }
});

test('server-side enrichment never converts a birth in a fuzzy neighbour\'s zone', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('down'); };
  try {
    const person = { date: '1990-06-15', time: { certainty: 'exact', time: '14:30' }, place: 'York' };
    const out = await enrichPersonPlace(person, { CALC_CACHE: null, ENABLE_EXTERNAL_GEOCODE: 'true' });
    assert.equal(out.iana, undefined, `York must not become ${out.iana}`);
    const boulder = await enrichPersonPlace({ ...person, place: 'Boulder, Colorado' }, { CALC_CACHE: null });
    assert.equal(boulder.iana, 'America/Denver');
  } finally {
    globalThis.fetch = original;
  }
});

test('a qualifier the index only half-matches still asks Open-Meteo ("Richmond, CA")', async () => {
  const { fetchImpl, calls } = fakeOpenMeteo();
  const { candidates } = await resolvePlace('Richmond, CA', { fetchImpl, date: '1990-06-15', time: '12:00' });
  assert.ok(calls.length > 0);
  assert.equal(candidates[0].label, 'Richmond, California, United States', candidates.map((c) => c.label).join(' | '));
  assert.equal(candidates[0].iana, 'America/Los_Angeles');
});

test('two-character names (CJK) reach Open-Meteo; server enrichment ignores prefix-only geocoder hits', async () => {
  const { fetchImpl } = fakeOpenMeteo();
  assert.equal((await resolvePlace('北京', { fetchImpl })).candidates[0].iana, 'Asia/Shanghai');
  const original = globalThis.fetch;
  globalThis.fetch = fetchImpl;
  try {
    const person = { date: '1990-06-15', time: { certainty: 'exact', time: '14:30' } };
    const env = { CALC_CACHE: null, ENABLE_EXTERNAL_GEOCODE: 'true' };
    assert.equal((await enrichPersonPlace({ ...person, place: 'Muenchen' }, env)).iana, undefined, 'not Münchendorf');
    assert.equal((await enrichPersonPlace({ ...person, place: 'Evanston, IL' }, env)).iana, 'America/Chicago');
    assert.equal((await enrichPersonPlace({ ...person, place: 'Manhattan Beach' }, env)).iana, undefined, 'not New York');
  } finally {
    globalThis.fetch = original;
  }
});

test('ISO-code and alias qualifiers on offline cities answer without the network', async () => {
  const { fetchImpl, calls } = fakeOpenMeteo();
  const { candidates } = await resolvePlace('Tokyo, JP', { fetchImpl });
  assert.equal(candidates[0].iana, 'Asia/Tokyo');
  assert.deepEqual(calls, [], 'offline alias "jp" fits Tokyo exactly');
});