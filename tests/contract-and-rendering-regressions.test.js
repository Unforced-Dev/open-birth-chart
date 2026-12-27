/**
 * Contract and rendering audit regression tests:
 * - Invalid calendar dates return HTTP 400 (invalid_date) in handlePlacesRequest
 * - Unknown birth time on 2026-03-18 UTC+0 includes 23:59 sample & Uttara Bhadrapada
 * - Typed get_timing paging cursor rejects cross-system/filter reuse
 * - /chart.md renders ## Annual Profection for pinned Ascendant (and omits when unknown)
 * - get_profile({ detail: 'summary' }), /chart.json, /chart.md include HD Strategy,
 *   all 4 Activation Sequence Gene Keys spheres (incl. purpose), Shadow·Gift·Siddhi triads,
 *   and attribution credit, all <= 2,000 BPE tokens with 0 neutrality leaks
 * - analyze_team({ detail: 'summary' }) for 8 people <= 2,000 BPE tokens
 * - get_timing(all) & get_bond(summary w/ timeline) <= 2,000 BPE tokens
 * - /llms.txt documents /people and /connect-ai within 6,000 chars
 * - renderPlacesPlate supports externalLegend while standalone export stays self-contained
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildEnvelope,
  buildBondEnvelope,
  samplePlan,
  normalizeBirthTime,
  renderMarkdown,
  assertNeutral,
  assertNeutralText
} from '@natal/contract';
import { renderPlacesPlate } from '../packages/plates/places.js';
import { handlePlacesRequest, resolvePlace } from '../worker/places.js';
import { handleExport } from '../worker/exports.js';
import { LLMS_TXT } from '../worker/llms.js';
import { executeTool, estimateBpeTokens, MCP_COMPACT_TOKEN_CEILING } from '../worker/mcp.js';

const FIXED_NOW = '2026-12-18T12:00:00Z';
const KAI = {
  birthDate: '1994-04-12',
  birthTime: '20:40',
  place: 'Tokyo, Japan',
  lat: 35.6762,
  lon: 139.6503,
  iana: 'Asia/Tokyo',
  utcOffset: 9
};
const KAI_CONTRACT = {
  name: 'Kai',
  date: '1994-04-12',
  time: { certainty: 'exact', time: '20:40' },
  place: 'Tokyo, Japan',
  lat: 35.6762,
  lon: 139.6503,
  iana: 'Asia/Tokyo',
  utcOffset: 9
};
const SAM = {
  birthDate: '1990-11-03',
  place: 'Austin, Texas, United States',
  lat: 30.2672,
  lon: -97.7431,
  iana: 'America/Chicago',
  utcOffset: -6
};
const TEAM8 = [
  { birthDate: '1992-07-14', birthTime: '08:42', utcOffset: -7, lat: 34.87, lon: -111.76 },
  { birthDate: '1990-11-03', utcOffset: -6, lat: 30.27, lon: -97.74 },
  { birthDate: '1988-03-22', birthTime: '14:15', utcOffset: -5, lat: 40.71, lon: -74.01 },
  { birthDate: '1995-09-09', birthTime: '21:30', utcOffset: 1, lat: 51.51, lon: -0.13 },
  { birthDate: '1985-12-01', birthTime: '05:00', utcOffset: 9, lat: 35.68, lon: 139.65 },
  { birthDate: '1998-06-18', birthTime: '11:20', utcOffset: 2, lat: 48.86, lon: 2.35 },
  { birthDate: '1991-01-30', birthTime: '17:45', utcOffset: -8, lat: 37.77, lon: -122.42 },
  { birthDate: '1987-05-11', birthTime: '03:10', utcOffset: 10, lat: -33.87, lon: 151.21 }
];

const MCP_ENV = { NOW: FIXED_NOW, STAGING: 'true', ENABLE_EXTERNAL_GEOCODE: 'false', PERSONAL_OPEN_BETA: 'true' };
const MCP_CTX = { env: MCP_ENV, userId: null, scopes: ['charts:read'], origin: 'https://natal.unforced.dev' };

test('handlePlacesRequest rejects invalid calendar dates with HTTP 400 (never HTTP 500)', async () => {
  for (const badDate of ['2025-02-29', '1975-99-99', '2026-04-31', '2026-00-10']) {
    const req = new Request(`https://natal.unforced.dev/api/v1/places?q=London&date=${badDate}&time=12:00`);
    const res = await handlePlacesRequest(req, {});
    assert.equal(res.status, 400, `expected 400 for ${badDate}`);
    const body = await res.json();
    assert.equal(body.error, 'invalid_date');
    // Direct resolvePlace also never throws on invalid dates
    const direct = await resolvePlace('London', { date: badDate, time: '12:00' });
    assert.ok(Array.isArray(direct.candidates) && direct.candidates.length > 0);
  }
  // Valid leap day stays 200
  const okRes = await handlePlacesRequest(new Request('https://natal.unforced.dev/api/v1/places?q=London&date=2024-02-29&time=12:00'), {});
  assert.equal(okRes.status, 200);
});

test('unknown birth time samples 23:59 and captures Uttara Bhadrapada on 2026-03-18 UTC+0', () => {
  const plan = samplePlan('2026-03-18', normalizeBirthTime({ certainty: 'unknown' }));
  assert.equal(plan.natal.length, 97);
  assert.equal(plan.natal.at(-1).minutes, 1439);

  const env = buildEnvelope({
    kind: 'chart',
    system: 'vedic',
    person: { date: '2026-03-18', time: { certainty: 'unknown' }, utcOffset: 0 },
    now: FIXED_NOW
  });
  const moon = env.data.facts.find((f) => f.id === 'natal.vedic.moon');
  assert.ok(moon, 'vedic Moon fact present');
  assert.equal(moon.sensitivity, 'timeSensitive');
  assert.ok(
    moon.alternatives.some((alt) => alt.nakshatra === 'Uttara Bhadrapada'),
    `expected Uttara Bhadrapada in ${JSON.stringify(moon.alternatives)}`
  );
});

test('typed get_timing paging cursor rejects cross-system and cross-filter reuse', async () => {
  const call = (args) => executeTool('get_timing', { person: KAI, ...args }, MCP_CTX);

  const astroPage1 = JSON.parse((await call({ system: 'astrology' })).content[0].text);
  assert.ok(astroPage1.page.cursor, 'astrology page 1 returns a typed cursor');
  assert.match(astroPage1.page.cursor, /^c\d+\.astrology\./);

  // Same system cursor works
  const astroPage2 = await call({ system: 'astrology', cursor: astroPage1.page.cursor });
  assert.ok(!astroPage2.isError, astroPage2.content[0].text);

  // Cross-system reuse is explicitly rejected
  for (const target of ['vedic', 'all', 'hd', 'gk']) {
    const bad = await call({ system: target, cursor: astroPage1.page.cursor });
    assert.equal(bad.isError, true, `expected astrology -> ${target} cursor error`);
    assert.match(bad.content[0].text, /cursor/i);
    assert.match(bad.content[0].text, /system/i);
  }

  // all -> vedic rejected
  const allPage1 = JSON.parse((await call({ system: 'all' })).content[0].text);
  assert.ok(allPage1.page.cursor);
  const allToVedic = await call({ system: 'vedic', cursor: allPage1.page.cursor });
  assert.equal(allToVedic.isError, true, 'expected all -> vedic cursor error');
  assert.match(allToVedic.content[0].text, /omit cursor/i);

  // Different asOf rejected
  const diffAsOf = await call({ system: 'astrology', asOf: '2026-12-25', cursor: astroPage1.page.cursor });
  assert.equal(diffAsOf.isError, true, 'expected mismatched asOf cursor error');
});

test('/chart.md renders ## Annual Profection for pinned Ascendant (Kai) and omits for unknown time', async () => {
  const envPinned = buildEnvelope({ kind: 'profile', person: KAI_CONTRACT, now: FIXED_NOW, detail: 'summary' });
  const mdPinned = renderMarkdown(envPinned);
  assert.ok(envPinned.data.profection, 'Kai has pinned profection');
  assert.match(mdPinned, /## Annual Profection/);
  assert.match(mdPinned, new RegExp(`Age ${envPinned.data.profection.age}`));
  assert.match(mdPinned, new RegExp(`Time lord: ${envPinned.data.profection.timeLord}`));

  const envUnknown = buildEnvelope({
    kind: 'profile',
    person: { name: 'Sam', date: '1990-11-03', time: { certainty: 'unknown' }, utcOffset: -6 },
    now: FIXED_NOW,
    detail: 'summary'
  });
  assert.equal(envUnknown.data.profection, null);
  assert.doesNotMatch(renderMarkdown(envUnknown), /## Annual Profection/);

  // Real HTTP export route parity
  const url = 'https://natal.unforced.dev/chart.md?d=1994-04-12&t=20:40&tz=9&lat=35.6762&lon=139.6503&iana=Asia%2FTokyo&detail=summary';
  const res = await handleExport(new Request(url), { NOW: FIXED_NOW });
  assert.equal(res.status, 200);
  const httpMd = await res.text();
  assert.match(httpMd, /## Annual Profection/);
  assert.match(httpMd, /natal\.hd\.strategy/);
  assert.match(httpMd, /natal\.gk\.purpose/);
  assert.match(httpMd, /genekeys\.com/);
});

test('get_profile, /chart.json, /chart.md summary include HD Strategy, GK purpose, spectrum triads & attribution within 2,000 BPE', async () => {
  // MCP get_profile
  const res = await executeTool('get_profile', { person: KAI, detail: 'summary' }, MCP_CTX);
  assert.ok(!res.isError, res.content[0].text);
  const text = res.content[0].text;
  const bpe = estimateBpeTokens(text);
  assert.ok(bpe <= MCP_COMPACT_TOKEN_CEILING, `get_profile summary too large: ${bpe} BPE`);
  const payload = JSON.parse(text);
  assertNeutral(payload);

  const hdIds = payload.data.systems.hd.map((f) => f.id);
  assert.deepEqual(hdIds, ['natal.hd.type', 'natal.hd.strategy', 'natal.hd.authority', 'natal.hd.profile']);
  const gk = payload.data.systems.gk;
  assert.deepEqual(gk.map((f) => f.id), ['natal.gk.life-work', 'natal.gk.evolution', 'natal.gk.radiance', 'natal.gk.purpose']);
  assert.ok(gk.every((f) => / · .+ · .+ · /.test(f.value)), `expected compact Shadow · Gift · Siddhi triads: ${JSON.stringify(gk)}`);
  assert.ok(payload.attribution && /genekeys\.com/i.test(payload.attribution));

  // /chart.json
  const jsonUrl = 'https://natal.unforced.dev/chart.json?d=1994-04-12&t=20:40&tz=9&lat=35.6762&lon=139.6503&iana=Asia%2FTokyo&detail=summary';
  const jsonRes = await handleExport(new Request(jsonUrl), { NOW: FIXED_NOW });
  assert.equal(jsonRes.status, 200);
  const chartJson = await jsonRes.json();
  assertNeutral(chartJson);
  assert.ok(chartJson.data.systems.hd.some((f) => f.id === 'natal.hd.strategy' && typeof f.value === 'string'));
  assert.deepEqual(
    chartJson.data.systems.gk.map((f) => f.id),
    ['natal.gk.life-work', 'natal.gk.evolution', 'natal.gk.radiance', 'natal.gk.purpose']
  );
  assert.ok(chartJson.data.systems.gk.every((f) => f.value?.spectrum?.shadow && f.value?.spectrum?.gift && f.value?.spectrum?.siddhi));
  assert.ok(chartJson.attribution?.geneKeys?.text);

  // /chart.md
  const md = renderMarkdown(chartJson);
  assertNeutralText(md);
  assert.match(md, /natal\.hd\.strategy/);
  assert.match(md, /natal\.gk\.purpose/);
  assert.match(md, /Purpose · Design Earth/);
  assert.match(md, /Gene Keys labels:/);
});

test('analyze_team(8) defaults to lean summary <= 2,000 BPE tokens; standard preserves full detail', async () => {
  const sumRes = await executeTool('analyze_team', { people: TEAM8 }, MCP_CTX);
  assert.ok(!sumRes.isError, sumRes.content[0].text);
  const sumText = sumRes.content[0].text;
  const sumBpe = estimateBpeTokens(sumText);
  assert.ok(sumBpe <= MCP_COMPACT_TOKEN_CEILING, `analyze_team(8) summary exceeded ${MCP_COMPACT_TOKEN_CEILING} BPE: ${sumBpe}`);
  const sumData = JSON.parse(sumText);
  assertNeutral(sumData);
  assert.equal(sumData.detail, 'summary');
  assert.equal(sumData.memberCount, 8);
  assert.equal(sumData.filledRoles.length + sumData.missingRoles.length, 9);
  assert.equal(sumData.roles, undefined, 'summary drops duplicate roles map');

  const stdRes = await executeTool('analyze_team', { people: TEAM8, detail: 'standard' }, MCP_CTX);
  assert.ok(!stdRes.isError, stdRes.content[0].text);
  const stdData = JSON.parse(stdRes.content[0].text);
  assertNeutral(stdData);
  assert.equal(stdData.detail, 'standard');
  assert.ok(stdData.roles, 'standard retains full roles map');
});

test('get_timing(all) summary and get_bond(summary with timeline) stay <= 2,000 BPE tokens', async () => {
  const timingRes = await executeTool('get_timing', { person: KAI, system: 'all', detail: 'summary' }, MCP_CTX);
  assert.ok(!timingRes.isError, timingRes.content[0].text);
  const timingText = timingRes.content[0].text;
  const timingBpe = estimateBpeTokens(timingText);
  assert.ok(timingBpe <= MCP_COMPACT_TOKEN_CEILING, `get_timing(all) summary exceeded ${MCP_COMPACT_TOKEN_CEILING} BPE: ${timingBpe}`);
  assertNeutral(JSON.parse(timingText));

  const bondRes = await executeTool('get_bond', { a: KAI, b: SAM, context: 'romantic', detail: 'summary' }, MCP_CTX);
  assert.ok(!bondRes.isError, bondRes.content[0].text);
  const bondBpe = estimateBpeTokens(bondRes.content[0].text);
  assert.ok(bondBpe <= MCP_COMPACT_TOKEN_CEILING, `get_bond summary exceeded ${MCP_COMPACT_TOKEN_CEILING} BPE: ${bondBpe}`);
});

test('/llms.txt documents /people and /connect-ai within 6,000 chars', () => {
  assert.ok(LLMS_TXT.length <= 6000, `LLMS_TXT too long: ${LLMS_TXT.length}`);
  assert.ok(LLMS_TXT.includes('/people'));
  assert.ok(LLMS_TXT.includes('/connect-ai'));
  assert.doesNotMatch(LLMS_TXT, /Gene Keys Gene Keys/);
  assertNeutralText(LLMS_TXT);
});

test('renderPlacesPlate externalLegend omits in-SVG legend while default stays self-contained', () => {
  const placesEnv = buildEnvelope({
    kind: 'chart',
    system: 'places',
    person: KAI_CONTRACT,
    now: FIXED_NOW,
    detail: 'full'
  });
  const interactiveSvg = renderPlacesPlate(placesEnv, { bare: true, frameless: true, externalLegend: true, width: 1000 });
  assert.ok(!interactiveSvg.includes('data-role="legend"'), 'interactive SVG defers legend to fixed HTML');
  assert.ok(interactiveSvg.includes('data-role="labels"'), 'interactive SVG keeps MC glyphs');

  const standaloneSvg = renderPlacesPlate(placesEnv, { width: 1000 });
  assert.ok(standaloneSvg.includes('data-role="legend"'), 'standalone SVG stays self-contained with legend');
});
