/**
 * Security and contract audit regression tests:
 * - Shared pure sky-transits module in @natal/contract (browser + Worker identity)
 * - MCP get_timing exposes humanDesignSky & geneKeysPulse with system filter
 * - Every MCP detail: "summary" call stays <= 2,000 BPE tokens; tools/list trimmed
 * - Unresolved timed birth place in MCP returns isError (never silent UTC+0); unknown-time still works
 * - Astrocartography renderPlacesPlate deduplicates pinned city matching birth place
 * - Sample charts never silently become isSelf (Me)
 * - Annual Profection: age === 0 is 1st House; pre-birth shows "Before birth"
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildEnvelope,
  computeAnnualProfection,
  buildHumanDesignSky,
  buildGeneKeysPulse,
  skyOn,
  gkPulse,
  assertNeutral
} from '@natal/contract';
import * as appSky from '../app/src/lib/sky-transits.js';
import { renderPlacesPlate } from '../packages/plates/places.js';
import { executeTool, listToolsForScopes, estimateBpeTokens, MCP_COMPACT_TOKEN_CEILING } from '../worker/mcp.js';
import { SAMPLE_CHARTS, savePerson } from '../app/src/lib/store.js';

const FIXED_NOW = '2026-12-18T12:00:00Z';
const MAYA = {
  birthDate: '1992-07-14',
  birthTime: '08:42',
  place: 'Sedona, Arizona, United States',
  lat: 34.8697,
  lon: -111.761,
  iana: 'America/Phoenix',
  utcOffset: -7
};
const SAM = {
  birthDate: '1990-11-03',
  place: 'Austin, Texas, United States',
  lat: 30.2672,
  lon: -97.7431,
  iana: 'America/Chicago',
  utcOffset: -6
};

test('app/src/lib/sky-transits.js re-exports the exact shared @natal/contract functions (zero duplication)', () => {
  assert.equal(appSky.skyOn, skyOn);
  assert.equal(appSky.gkPulse, gkPulse);
  assert.equal(appSky.buildHumanDesignSky, buildHumanDesignSky);
  assert.equal(appSky.buildGeneKeysPulse, buildGeneKeysPulse);
});

test('MCP get_timing exposes humanDesignSky + geneKeysPulse with system filter and <= 2,000 BPE summary budget', async () => {
  const env = { NOW: FIXED_NOW, STAGING: 'true', ENABLE_EXTERNAL_GEOCODE: 'false', PERSONAL_OPEN_BETA: 'true' };
  const ctx = {
    env,
    userId: null,
    scopes: ['charts:read', 'charts:write', 'notes:read', 'notes:write'],
    origin: 'https://natal.unforced.dev'
  };

  // tools/list trimmed well below old 4,908 BPE footprint even with 14 tools
  const tools = listToolsForScopes(ctx.scopes);
  assert.equal(tools.length, 14);
  const toolsBpe = estimateBpeTokens(JSON.stringify(tools));
  assert.ok(toolsBpe < 4200, `Expected tools/list < 4,200 BPE, got ${toolsBpe}`);

  // All summary calls <= 2,000 BPE
  const summaryCalls = [
    ['get_profile', { person: MAYA, detail: 'summary' }],
    ['get_chart', { person: MAYA, system: 'tropical', detail: 'summary' }],
    ['get_chart', { person: MAYA, system: 'hd', detail: 'summary' }],
    ['get_chart', { person: MAYA, system: 'hd', compare: 'lahiri', detail: 'summary' }],
    ['get_chart', { person: MAYA, system: 'gk', detail: 'summary' }],
    ['get_chart', { person: MAYA, system: 'vedic', detail: 'summary' }],
    ['get_chart', { person: MAYA, system: 'places', detail: 'summary' }],
    ['get_chord', { person: MAYA, body: 'sun', detail: 'summary' }],
    ['get_timing', { person: MAYA, from: '2026-12-18', to: '2027-01-31', detail: 'summary' }],
    ['get_timing', { person: MAYA, system: 'hd', detail: 'summary' }],
    ['get_timing', { person: MAYA, system: 'gk', detail: 'summary' }],
    ['get_timing', { person: MAYA, system: 'astrology', detail: 'summary' }],
    ['get_timing', { person: MAYA, system: 'vedic', detail: 'summary' }],
    ['get_bond', { a: MAYA, b: SAM, context: 'romantic', detail: 'summary' }]
  ];

  for (const [name, args] of summaryCalls) {
    const res = await executeTool(name, args, ctx);
    assert.ok(!res.isError, `${name} returned error: ${res.content[0].text}`);
    const text = res.content[0].text;
    const bpe = estimateBpeTokens(text);
    assert.ok(bpe <= MCP_COMPACT_TOKEN_CEILING, `${name}(${JSON.stringify(args)}) exceeded ${MCP_COMPACT_TOKEN_CEILING} BPE: ${bpe}`);
    assertNeutral(JSON.parse(text));
  }

  // Verify HD-only and GK-only get_timing payloads are razor-focused
  const hdRes = JSON.parse((await executeTool('get_timing', { person: MAYA, system: 'hd', detail: 'summary' }, ctx)).content[0].text);
  assert.equal(hdRes.system, 'hd');
  assert.ok(hdRes.data.humanDesignSky?.transitGates?.sun);
  assert.ok(Array.isArray(hdRes.data.humanDesignSky?.upcomingShifts));
  assert.equal(hdRes.data.geneKeysPulse, undefined);
  assert.equal(hdRes.data.chapters, undefined);

  const gkRes = JSON.parse((await executeTool('get_timing', { person: MAYA, system: 'gk', detail: 'summary' }, ctx)).content[0].text);
  assert.equal(gkRes.system, 'gk');
  assert.ok(gkRes.data.geneKeysPulse?.sun?.spectrum?.shadow);
  assert.ok(gkRes.data.geneKeysPulse?.earth?.partner);
  assert.ok(Array.isArray(gkRes.data.geneKeysPulse?.resonances));
  assert.ok(gkRes.data.geneKeysPulse?.upcomingSunShifts?.length >= 4);
  assert.ok(gkRes.attribution, 'Gene Keys credit must travel with geneKeysPulse');
  assert.equal(gkRes.data.humanDesignSky, undefined);
});

test('MCP blocks silent UTC+0 fallback on unresolved timed birth places while keeping unknown-time working', async () => {
  const env = { NOW: FIXED_NOW, STAGING: 'true', ENABLE_EXTERNAL_GEOCODE: 'false' };
  const ctx = { env, userId: null, scopes: ['charts:read'], origin: 'https://natal.unforced.dev' };

  const timedUnresolved = await executeTool('get_profile', {
    person: { birthDate: '1990-06-15', birthTime: '14:30', place: 'Paonia, CO' }
  }, ctx);
  assert.equal(timedUnresolved.isError, true);
  assert.match(timedUnresolved.content[0].text, /Could not resolve birth place "Paonia, CO"/);
  assert.match(timedUnresolved.content[0].text, /resolve_place/);

  const unknownUnresolved = await executeTool('get_profile', {
    person: { birthDate: '1990-06-15', place: 'Paonia, CO' }
  }, ctx);
  assert.ok(!unknownUnresolved.isError, 'Unknown birth time must continue to work without timezone');

  const explicitOffset = await executeTool('get_profile', {
    person: { birthDate: '1990-06-15', birthTime: '14:30', place: 'Paonia, CO', utcOffset: -6, lat: 38.8683, lon: -107.592 }
  }, ctx);
  assert.ok(!explicitOffset.isError, 'Explicit utcOffset + coordinates must succeed');
});

test('MCP UTC+0 guard judges the resolved zone: lat/lon alone or an empty iana still error', async () => {
  const env = { NOW: FIXED_NOW, STAGING: 'true', ENABLE_EXTERNAL_GEOCODE: 'false' };
  const ctx = { env, userId: null, scopes: ['charts:read'], origin: 'https://natal.unforced.dev' };
  for (const extra of [{ lat: 10, lon: 10 }, { iana: '' }]) {
    const res = await executeTool('get_profile', {
      person: { birthDate: '1990-06-15', birthTime: '14:30', place: 'Qwzxville', ...extra }
    }, ctx);
    assert.equal(res.isError, true, `expected an error for ${JSON.stringify(extra)}`);
    assert.match(res.content[0].text, /Could not resolve birth place/);
  }
});

test('MCP get_timing summary pages like the envelope, and system "vedic" lists Dasha periods', async () => {
  const env = { NOW: FIXED_NOW, STAGING: 'true', ENABLE_EXTERNAL_GEOCODE: 'false' };
  const ctx = { env, userId: null, scopes: ['charts:read'], origin: 'https://natal.unforced.dev' };
  const all = JSON.parse((await executeTool('get_timing', { person: MAYA }, ctx)).content[0].text);
  assert.equal(all.data.chapters.length, all.page.limit);
  assert.ok(all.page.cursor, 'summary must return a cursor for the next page');
  const next = JSON.parse((await executeTool('get_timing', { person: MAYA, cursor: all.page.cursor }, ctx)).content[0].text);
  assert.notEqual(next.data.chapters[0].id, all.data.chapters[0].id);

  for (const detail of ['summary', 'standard']) {
    const vedic = JSON.parse((await executeTool('get_timing', { person: MAYA, system: 'vedic', detail }, ctx)).content[0].text);
    assert.ok(vedic.data.chapters.length > 0, `${detail}: vedic timing must list Dasha periods`);
    assert.ok(vedic.data.chapters.every((c) => c.kind === 'period'), `${detail}: only period chapters`);
  }
});

test('renderPlacesPlate deduplicates a pinned city matching the birth place (zero duplicate SVG labels)', () => {
  const placesEnv = buildEnvelope({
    kind: 'chart',
    system: 'places',
    person: {
      name: 'Maya',
      date: '1992-07-14',
      time: { certainty: 'exact', time: '08:42' },
      place: 'Sedona, Arizona, United States',
      lat: 34.8697,
      lon: -111.761,
      iana: 'America/Phoenix',
      utcOffset: -7
    },
    now: FIXED_NOW,
    detail: 'full'
  });

  const svg = renderPlacesPlate(placesEnv, {
    bare: true,
    cities: [
      { id: 'c1', name: 'Lisbon, Portugal', lat: 38.7223, lon: -9.1393 },
      { id: 'c2', name: 'Sedona, Arizona', lat: 34.8697, lon: -111.761 }
    ]
  });
  const sedonaLabels = svg.match(/data-pin-label="[^"]+">Sedona<\/text>/g) || [];
  assert.equal(sedonaLabels.length, 1, 'Birth city Sedona must only render once on the SVG');
  assert.ok(svg.includes('>Lisbon</text>'), 'Other pinned cities still render');
});

test('a sample loaded into an empty store is not Me; the first real person saved is', () => {
  const sample = savePerson(SAMPLE_CHARTS[0].person);
  assert.equal(sample.isSelf, false, 'a sample chart never silently becomes Me');
  const real = savePerson({ name: 'Real Me', date: '1990-01-01', time: { certainty: 'unknown' } });
  assert.equal(real.isSelf, true, 'the first real person still defaults to Me');
  const again = savePerson({ ...SAMPLE_CHARTS[0].person, isSelf: true });
  assert.equal(savePerson(SAMPLE_CHARTS[0].person).isSelf, true, 'reloading a sample keeps a Me the user chose');
  assert.ok(again);
});

test('Annual Profection treats age === 0 as 1st House and returns null only before birth', () => {
  const atBirth = computeAnnualProfection({
    birthDate: '2026-06-15',
    asOf: '2026-06-15',
    risingSign: 'Leo'
  });
  assert.ok(atBirth);
  assert.equal(atBirth.age, 0);
  assert.equal(atBirth.house, 1);
  assert.equal(atBirth.sign, 'Leo');
  assert.equal(atBirth.timeLord, 'Sun');

  const sixMonthsOld = computeAnnualProfection({
    birthDate: '2026-06-15',
    asOf: '2026-12-18',
    risingSign: 'Leo'
  });
  assert.ok(sixMonthsOld);
  assert.equal(sixMonthsOld.age, 0);
  assert.equal(sixMonthsOld.house, 1);

  const beforeBirth = computeAnnualProfection({
    birthDate: '2026-06-15',
    asOf: '2026-06-14',
    risingSign: 'Leo'
  });
  assert.equal(beforeBirth, null);
});

test('MCP summaries keep the facts and caveats that matter: bond definition/held, astrology without Dasha, lean HD views, distinct ids', async () => {
  const env = { NOW: FIXED_NOW, STAGING: 'true', ENABLE_EXTERNAL_GEOCODE: 'false', PERSONAL_OPEN_BETA: 'true' };
  const ctx = { env, userId: null, scopes: ['charts:read'], origin: 'https://natal.unforced.dev' };
  const read = async (name, args) => JSON.parse((await executeTool(name, args, ctx)).content[0].text);

  const bond = await read('get_bond', { a: MAYA, b: SAM, context: 'friend' });
  assert.ok(Number.isInteger(bond.data.structure.definition.definedTogether), 'definition carries definedTogether');
  assert.ok(bond.data.structure.channels.every((c) => !['compromise', 'dominance'].includes(c.type) || typeof c.held === 'string'), 'one-sided channels say who holds them');

  const astro = await read('get_timing', { person: MAYA, system: 'astrology' });
  assert.ok(astro.data.chapters.length > 0);
  assert.ok(astro.data.chapters.every((c) => c.kind !== 'period'), 'astrology view has no Dasha periods');
  const full = await read('get_timing', { person: MAYA, detail: 'full' });
  const periods = full.data.chapters.filter((c) => c.kind === 'period').length;
  assert.ok(periods > 0, 'fixture has Dasha periods in range');
  assert.equal(astro.page.total, full.page.total - periods, 'astrology view drops every Dasha period, not just this page');

  const hdFull = await read('get_timing', { person: MAYA, system: 'hd', detail: 'full' });
  assert.equal(hdFull.page, undefined, 'no chapter paging on an HD-only view');
  assert.equal(hdFull.data.chapters, undefined);
  assert.ok(hdFull.data.humanDesignSky);

  const all = await read('get_timing', { person: MAYA });
  assert.notEqual(all.id, hdFull.id, 'filtered views never share an envelope id');
  assert.notEqual(all.id, astro.id);
});

test('MCP timed birth with no place and no zone errors; HD-only sky carries the Gene Keys credit', async () => {
  const env = { NOW: '2026-06-25T12:00:00Z', STAGING: 'true', ENABLE_EXTERNAL_GEOCODE: 'false' };
  const ctx = { env, userId: null, scopes: ['charts:read'], origin: 'https://natal.unforced.dev' };
  const bare = await executeTool('get_profile', { person: { birthDate: '1990-05-01', birthTime: '08:30', lat: 40.7, lon: -74 } }, ctx);
  assert.equal(bare.isError, true);
  assert.match(bare.content[0].text, /needs its timezone/);
  // 2026-06-25: the sky completes channels whose names are also Gene Keys words.
  const hd = await executeTool('get_timing', { person: MAYA, system: 'hd' }, ctx);
  assert.ok(!hd.isError, hd.content[0].text.slice(0, 200));
  assert.ok(JSON.parse(hd.content[0].text).attribution);
});

test('MCP filtered timing views pick their own Right Now (2026-11-22: the overall lead is a Dasha period)', async () => {
  const ctx = { env: { NOW: '2026-11-22T12:00:00Z', STAGING: 'true', ENABLE_EXTERNAL_GEOCODE: 'false' }, userId: null, scopes: ['charts:read'], origin: 'https://natal.unforced.dev' };
  const read = async (args) => JSON.parse((await executeTool('get_timing', { person: MAYA, ...args }, ctx)).content[0].text);
  const all = await read({});
  assert.match(all.data.rightNow.chapterId, /^ch:dasha\./, 'fixture: the overall lead is a Dasha period');
  for (const detail of ['summary', 'standard']) {
    const astro = await read({ system: 'astrology', detail });
    assert.match(astro.data.rightNow.chapterId, /^ch:transit\./, `${detail}: astrology view leads with a transit`);
    const vedic = await read({ system: 'vedic', detail });
    assert.match(vedic.data.rightNow?.chapterId ?? '', /^ch:dasha\./, `${detail}: vedic view shows its Right Now period`);
  }
});

test('a quiet filtered view keeps the lead natal insight, and its active causes match its chapters', async () => {
  // 2026-11-07: the overall lead is a Dasha period; the astrology view on its own is quiet.
  const ctx = { env: { NOW: '2026-11-07T12:00:00Z', STAGING: 'true', ENABLE_EXTERNAL_GEOCODE: 'false' }, userId: null, scopes: ['charts:read'], origin: 'https://natal.unforced.dev' };
  const astro = JSON.parse((await executeTool('get_timing', { person: MAYA, system: 'astrology' }, ctx)).content[0].text);
  assert.equal(astro.data.rightNow.quietSky, true, 'fixture: astrology view is quiet');
  assert.ok(astro.data.rightNow.natalInsight, 'quiet astrology view still names the lead natal insight');
  assert.ok(!(astro.data.activeCauses || []).some((c) => /dasha/.test(c)), 'no Dasha cause in the astrology view');
});
