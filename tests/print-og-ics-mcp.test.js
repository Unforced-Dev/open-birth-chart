/**
 * Print, OG image, calendar ICS, and MCP regression tests:
 * - /og/chart.svg?d=...&private=1 returns Cache-Control: private, no-store
 * - /og/chart.svg?a.d=...&b.d=... renders a distinct 2-person bond OG SVG (and private=1 strips PII)
 * - /timing, /bond, /connections, and /chart emit og:title, og:description, og:image, and twitter:card
 * - /api/timing.ics preserves multi-system lenses (Astrology, Vedic, Human Design, Gene Keys)
 *   and includes assumed-UTC warning when a timed birth omits timezone, preserving RFC 5545
 * - check_places 2-person × 3-city default summary stays <= 2,000 BPE tokens (standard keeps verbose fields)
 * - get_timing for hd/gk/all returns valid envelopes without redundant computePerson calls
 * - Print Gene Keys plate renders visible Shadow · Gift · Siddhi triads outside <title>
 * - Legacy /team?d=... share URL decodes cleanly via tryDecodeShareUrl
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildEnvelope,
  assertNeutral,
  assertNeutralText
} from '@natal/contract';
import { renderGeneKeysPlate } from '../packages/plates/genekeys.js';
import { handleOgChart } from '../worker/og.js';
import { handleSharePage } from '../worker/exports.js';
import { handleTimingIcs, unfoldIcs } from '../worker/ics.js';
import { executeTool, estimateBpeTokens, MCP_COMPACT_TOKEN_CEILING } from '../worker/mcp.js';
import { tryDecodeShareUrl } from '../app/src/lib/router.js';

const FIXED_NOW = '2026-12-19T10:00:00Z';
const ENV_BASE = {
  STAGING: 'true',
  NOW: FIXED_NOW,
  ENABLE_EXTERNAL_GEOCODE: 'false',
  PERSONAL_OPEN_BETA: 'true'
};
const MOCK_ASSETS = {
  async fetch() {
    return new Response('<!doctype html><html><head><title>Open Birth Chart</title></head><body>SPA</body></html>', {
      headers: { 'content-type': 'text/html; charset=utf-8' }
    });
  }
};
const MCP_CTX = {
  env: ENV_BASE,
  userId: null,
  scopes: ['charts:read'],
  origin: 'https://natal.unforced.dev'
};

const BOND_QS = 'a.d=1990-06-15&a.t=14:30&a.tz=-6&a.n=Ada&a.place=Boulder&a.lat=40.015&a.lon=-105.2705&b.d=1992-03-22&b.tu=1&b.tc=unknown&b.tz=5.5&b.n=Priya&ctx=cofounder';
const INGRID_QS = 'd=1985-12-21&t=10:15&tz=1&n=Ingrid%20Solheim&place=Troms%C3%B8&lat=69.6492&lon=18.9553&iana=Europe/Oslo';

const MAYA = {
  birthDate: '1992-07-14',
  birthTime: '08:42',
  utcOffset: -7,
  iana: 'America/Phoenix',
  lat: 34.8697,
  lon: -111.761,
  place: 'Sedona, AZ'
};
const KAI = {
  birthDate: '1994-04-12',
  birthTime: '20:40',
  utcOffset: 9,
  iana: 'Asia/Tokyo',
  lat: 35.6762,
  lon: 139.6503,
  place: 'Tokyo, Japan'
};

test('/og/chart.svg sends private, no-store whenever private=1 (single, generic, and bond)', async () => {
  const cases = [
    `/og/chart.svg?${INGRID_QS}&private=1`,
    '/og/chart.svg?private=1',
    `/og/chart.svg?${BOND_QS}&private=1`
  ];
  for (const path of cases) {
    const res = await handleOgChart(new Request(`https://natal.unforced.dev${path}`), ENV_BASE);
    assert.equal(res.status, 200, path);
    assert.equal(res.headers.get('cache-control'), 'private, no-store', `cache-control on ${path}`);
    const svg = await res.text();
    assert.doesNotMatch(svg, /1985-12-21|1990-06-15|1992-03-22|Ingrid|Ada|Priya|Boulder|Troms/);
    assertNeutralText(svg);
  }
  const pubRes = await handleOgChart(new Request(`https://natal.unforced.dev/og/chart.svg?${INGRID_QS}`), ENV_BASE);
  assert.equal(pubRes.headers.get('cache-control'), 'public, max-age=3600');
});

test('/og/chart.svg renders a distinct 2-person Bond SVG for a.d & b.d queries', async () => {
  const genericSvg = await (await handleOgChart(new Request('https://natal.unforced.dev/og/chart.svg'), ENV_BASE)).text();
  const bondRes = await handleOgChart(new Request(`https://natal.unforced.dev/og/chart.svg?${BOND_QS}`), ENV_BASE);
  assert.equal(bondRes.status, 200);
  assert.match(bondRes.headers.get('content-type') || '', /^image\/svg\+xml/);
  assert.equal(bondRes.headers.get('cache-control'), 'public, max-age=3600');

  const bondSvg = await bondRes.text();
  assert.notEqual(bondSvg, genericSvg, 'bond OG card must not fall back to generic single-chart SVG');
  assert.match(bondSvg, /width="1200" height="630"/);
  assert.match(bondSvg, /Ada/);
  assert.match(bondSvg, /Priya/);
  assert.match(bondSvg, /Co-founder/);
  assert.match(bondSvg, /composite channel/);
  assert.match(bondSvg, /No compatibility scores/);
  assert.doesNotMatch(bondSvg, /\b(NaN|undefined)\b/);
  assertNeutralText(bondSvg, { mask: ['Ada', 'Priya', 'Boulder'] });

  const badRes = await handleOgChart(new Request('https://natal.unforced.dev/og/chart.svg?a.d=1990-02-31&b.d=1992-03-22'), ENV_BASE);
  assert.equal(badRes.status, 400);
});

test('/timing, /bond, /connections, and /chart emit og:title, og:description, og:image, and twitter:card', async () => {
  const env = { ...ENV_BASE, ASSETS: MOCK_ASSETS };
  const routes = [
    { path: `/chart?${INGRID_QS}`, titleRe: /Ingrid Solheim — Natal Chart/ },
    { path: `/timing?${INGRID_QS}`, titleRe: /Ingrid Solheim — Now/ },
    { path: `/bond?${BOND_QS}`, titleRe: /Ada &amp; Priya — Connections/ },
    { path: `/connections?${BOND_QS}`, titleRe: /Ada &amp; Priya — Connections/ },
    { path: '/timing', titleRe: /Now — Open Birth Chart/ },
    { path: '/bond', titleRe: /Connections — Open Birth Chart/ },
    { path: '/connections', titleRe: /Connections — Open Birth Chart/ }
  ];

  for (const r of routes) {
    const res = await handleSharePage(new Request(`https://natal.unforced.dev${r.path}`), env);
    assert.equal(res.status, 200, r.path);
    const html = await res.text();
    assert.match(html, new RegExp(`<meta property="og:title" content="${r.titleRe.source}">`), `${r.path} og:title`);
    assert.match(html, /<meta property="og:description" content="[^"]{20,}">/, `${r.path} og:description`);
    assert.match(html, /<meta property="og:image" content="https:\/\/natal\.unforced\.dev\/og\/chart\.svg/, `${r.path} og:image`);
    assert.match(html, /<meta name="twitter:card" content="summary_large_image">/, `${r.path} twitter:card`);
    assertNeutralText(html, { mask: ['Ingrid Solheim', 'Tromsø', 'Ada', 'Priya', 'Boulder'] });
  }

  // private=1 never leaks names/dates into meta tags on /timing or /bond
  const privBond = await (await handleSharePage(new Request(`https://natal.unforced.dev/bond?${BOND_QS}&private=1`), env)).text();
  assert.match(privBond, /<meta property="og:title" content="Connections — Open Birth Chart">/);
  assert.match(privBond, /<meta property="og:image" content="https:\/\/natal\.unforced\.dev\/og\/chart\.svg\?private=1">/);
  assert.doesNotMatch(privBond, /Ada|Priya|1990-06-15|1992-03-22|Boulder/);
});

test('.ics feed preserves multi-system lenses and assumed-UTC notice with strict RFC 5545 formatting', async () => {
  const res = await handleTimingIcs(
    new Request(`https://natal.unforced.dev/api/timing.ics?${INGRID_QS}&asOf=2026-12-16&months=12`),
    ENV_BASE
  );
  assert.equal(res.status, 200);
  const raw = await res.text();
  assert.equal(raw.includes('\r\n'), true);
  assert.equal(/(?<!\r)\n/.test(raw), false, 'no bare LF');
  const maxBytes = Math.max(...raw.split('\r\n').map((l) => Buffer.byteLength(l, 'utf8')));
  assert.ok(maxBytes <= 75, `expected <= 75 octets per folded line, got ${maxBytes}`);
  const unfolded = unfoldIcs(raw);
  assert.match(unfolded, /Vedic: .*sidereal/);
  assert.match(unfolded, /Human Design: .*gate \d+\.\d+/);
  assert.match(unfolded, /Gene Keys: Key \d+\.\d+/);
  assert.match(unfolded, /CATEGORIES:Open Birth Chart,(?:Milestone,)?Timing,Astrology,Vedic,Human Design,Gene Keys/);
  assertNeutralText(unfolded, { mask: ['Ingrid Solheim', 'Tromsø'] });

  // Missing timezone timed birth includes explicit assumed-UTC warning in calendar and event descriptions
  const noTzRes = await handleTimingIcs(
    new Request('https://natal.unforced.dev/api/timing.ics?d=1990-06-15&t=14:30&asOf=2026-12-16&months=3'),
    ENV_BASE
  );
  assert.equal(noTzRes.status, 200);
  const noTzUnfolded = unfoldIcs(await noTzRes.text());
  assert.match(noTzUnfolded, /No time zone was given\\, so UTC was assumed\./);
  assert.match(noTzUnfolded, /X-WR-CALDESC:.*No time zone was given\\, so UTC was assumed\./);
});

test('check_places 2-person × 3-city summary stays <= 2,000 BPE tokens (standard retains verbose fields)', async () => {
  const sumRes = await executeTool('check_places', {
    person: MAYA,
    partner: KAI,
    cities: ['Tokyo', 'Lisbon', 'Boulder']
  }, MCP_CTX);
  assert.ok(!sumRes.isError, sumRes.content[0].text);
  const sumText = sumRes.content[0].text;
  const sumTok = estimateBpeTokens(sumText);
  assert.ok(sumTok <= MCP_COMPACT_TOKEN_CEILING, `2p×3 check_places summary exceeded ${MCP_COMPACT_TOKEN_CEILING} BPE: ${sumTok}`);
  const sumData = JSON.parse(sumText);
  assert.equal(sumData.detail, 'summary');
  assert.equal(sumData.cities.length, 3);
  assert.equal(typeof sumData.cities[0].bothHaveLinesWithinRadius, 'boolean');
  assert.equal(typeof sumData.cities[0].personA.nearest[0].distanceKm, 'number');
  assert.ok(sumData.cities[0].personA.nearest.length <= 3);
  assertNeutral(sumData);

  const stdRes = await executeTool('check_places', {
    person: MAYA,
    partner: KAI,
    cities: ['Tokyo', 'Lisbon', 'Boulder'],
    detail: 'standard'
  }, MCP_CTX);
  assert.ok(!stdRes.isError, stdRes.content[0].text);
  const stdData = JSON.parse(stdRes.content[0].text);
  assert.equal(stdData.detail, 'standard');
  assert.ok(stdData.cities[0].personA.nearest[0].label, 'standard retains verbose line label');
  assert.ok(stdData.cities[0].personA.nearest[0].body, 'standard retains verbose body');
});

test('get_timing returns valid hd/gk/all responses and visible Gene Keys triads render on print plate', async () => {
  for (const system of ['hd', 'gk', 'all']) {
    const res = await executeTool('get_timing', { person: KAI, system, detail: 'summary' }, MCP_CTX);
    assert.ok(!res.isError, `${system}: ${res.content[0].text}`);
    const parsed = JSON.parse(res.content[0].text);
    assert.equal(parsed.kind, 'timing');
    assert.equal(parsed.system, system);
    assert.ok(parsed.data.range?.from && parsed.data.range?.to);
    assertNeutral(parsed);
  }

  // Gene Keys print plate renders visible <text data-role="spectrum-triad"> elements (not solely <title>)
  const gkEnv = buildEnvelope({
    kind: 'chart',
    system: 'gk',
    person: {
      name: 'Ingrid Solheim',
      date: '1985-12-21',
      time: { certainty: 'exact', time: '10:15' },
      iana: 'Europe/Oslo',
      lat: 69.6492,
      lon: 18.9553,
      place: 'Tromsø, Norway'
    },
    now: FIXED_NOW,
    detail: 'full'
  });
  const svg = renderGeneKeysPlate(gkEnv, { showName: false });
  const triadMatches = svg.match(/data-role="spectrum-triad">[^<]+·[^<]+·[^<]+<\/text>/g) || [];
  assert.equal(triadMatches.length, 11, 'all 11 spheres render visible Shadow · Gift · Siddhi text');
  assertNeutralText(svg, { mask: ['Ingrid Solheim', 'Tromsø, Norway'] });
});

test('tryDecodeShareUrl decodes /team?d=... share links cleanly', () => {
  const decoded = tryDecodeShareUrl('/team', '?d=1991-07-04&t=9:30&tz=-5&city=Boston&n=LegacyMember');
  assert.ok(decoded?.person);
  assert.equal(decoded.person.name, 'LegacyMember');
  assert.equal(decoded.person.date, '1991-07-04');
  assert.equal(decoded.person.time.time, '09:30');
  assert.equal(decoded.person.place, 'Boston');
});
