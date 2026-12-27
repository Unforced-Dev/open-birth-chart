/**
 * Full exports and grounded interpretations for AI clients.
 *
 * - /chart.md?detail=full writes every placement (HD channels, 11 Gene Keys spheres, all tropical
 *   planets and twelve houses, aspects, Vimshottari era, D9); standard .md keeps its shape.
 * - interpretations=1 (.md and .json) and MCP includeInterpretations hydrate every matching
 *   CC-BY-4.0 editorial entry through the shared withInterpretations().
 * - lookup_reference returns entries for known ids and lists unknown ones; get_editorial still runs.
 * - MCP summary and tools/list budgets hold.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertNeutral, assertNeutralText, buildEnvelope, renderMarkdown, withInterpretations } from '@natal/contract';
import { defaultHandler } from '../worker/handler.js';
import { loadContractCorpus } from '../worker/editorial.js';
import { executeTool, estimateBpeTokens, listToolsForScopes, MCP_COMPACT_TOKEN_CEILING } from '../worker/mcp.js';

const ENV = { STAGING: 'true', NOW: '2026-12-19T10:00:00Z', ENABLE_EXTERNAL_GEOCODE: 'false', PERSONAL_OPEN_BETA: 'true' };
const ORIGIN = 'https://natal.unforced.dev';
const QS = 'd=1990-06-15&t=14:30&tz=-6&n=Ada&place=Boulder&lat=40.015&lon=-105.2705';
const MCP_CTX = { env: ENV, userId: null, scopes: ['charts:read'], origin: ORIGIN };
const PERSON = { birthDate: '1990-06-15', birthTime: '14:30', utcOffset: -6, lat: 40.015, lon: -105.2705, place: 'Boulder' };
const HEADING = '## Grounded Tradition Notes & Interpretations';

async function get(path) {
  const res = await defaultHandler.fetch(new Request(`${ORIGIN}${path}`), ENV);
  return { res, text: await res.text() };
}

test('/chart.md?detail=full&interpretations=1 carries every placement and the grounded notes', async () => {
  const { res, text } = await get(`/chart.md?${QS}&detail=full&interpretations=1`);
  assert.equal(res.status, 200, text.slice(0, 300));
  assertNeutralText(text, { mask: ['Ada', 'Boulder'] });

  const env = buildEnvelope({ kind: 'profile', person: { date: '1990-06-15', time: { certainty: 'exact', time: '14:30' }, utcOffset: -6, lat: 40.015, lon: -105.2705 }, now: ENV.NOW, detail: 'full' });
  const facts = env.data.systems;
  const channels = facts.hd.filter((f) => f.id.startsWith('natal.hd.channel.'));
  assert.ok(channels.length >= 1);
  for (const f of [...channels, ...facts.tropical, ...facts.vedic, ...facts.places]) assert.ok(text.includes(`\`${f.id}\``), `missing ${f.id}`);
  for (const c of channels) assert.match(text, new RegExp(`defined · gates ${c.value.gates.join('-')}`));
  assert.equal(facts.gk.length, 11);
  for (const sphere of ["Life's Work", 'Evolution', 'Radiance', 'Purpose', 'Attraction', 'IQ', 'EQ', 'SQ', 'Vocation', 'Culture', 'Pearl']) {
    assert.ok(text.includes(`| ${sphere} · `), `missing GK sphere ${sphere}`);
  }
  assert.match(text, /Activation Sequence/);
  // All twelve houses, not just the first.
  assert.match(text, /1st Libra \(180°\).*12th Virgo \(150°\)/);
  assert.match(text, /## Aspects \(tropical\)/);
  assert.match(text, /## Era \(Vimshottari periods\)[\s\S]*`dasha\.mercury`/);
  assert.match(text, /D9 Makara \(Capricorn\) house 8, vargottama/);

  const notes = text.split(HEADING)[1];
  assert.ok(notes, 'interpretations section present');
  assert.match(notes, /CC BY 4\.0/);
  assert.match(notes, /### Manifestor/);
  assert.match(notes, /### Sun in Gemini/);
  assert.match(notes, /`hexagram\.22`/, 'HD gate positions bring their hexagram note');
  assert.ok(!text.includes('## What the traditions say'), 'the short notes section is replaced, not doubled');
});

test('standard /chart.md keeps its shape: no full-only sections, no interpretations heading', async () => {
  const { text } = await get(`/chart.md?${QS}`);
  assert.ok(!text.includes(HEADING));
  assert.ok(!text.includes('## Aspects (tropical)'));
  assert.ok(!text.includes('## Era (Vimshottari periods)'));

  const std = await get(`/chart.md?${QS}&detail=standard`);
  assert.match(std.text, /\| Houses \| whole-sign · 1st house Libra \|/);
  assert.ok(!std.text.includes(' · D9 '), 'D9 stays in .json at standard');
  assert.match(std.text, /\| Channel 12-22 \| defined \|/);
});

test('/chart.json?interpretations=1 hydrates editorial entries; private=1 stays private', async () => {
  const plain = JSON.parse((await get(`/chart.json?${QS}`)).text);
  assert.ok(Object.values(plain.editorial).every((e) => !e.headline), 'summary editorial is ids only');

  const { res, text } = await get(`/chart.json?${QS}&interpretations=1`);
  assert.equal(res.headers.get('cache-control'), 'public, max-age=3600');
  const env = JSON.parse(text);
  assertNeutral(env);
  const entries = Object.values(env.editorial).filter((e) => e.headline);
  assert.ok(entries.length >= 15, `hydrated ${entries.length}`);
  for (const e of entries) {
    assert.equal(typeof e.tension, 'string');
    assert.equal(e.license, 'CC-BY-4.0');
  }
  assert.ok(env.editorial['natal.hd.type.manifestor']?.headline);
  assert.match(env.attribution.editorial.text, /CC BY 4\.0/);
  assert.ok(env.attribution.geneKeys, 'Gene Keys credit kept');

  const priv = await get(`/chart.json?${QS}&interpretations=1&private=1`);
  assert.equal(priv.res.headers.get('cache-control'), 'private, no-store');
  assert.ok(!priv.text.includes('Boulder'));

  const one = JSON.parse((await get(`/chart.json?${QS}&system=vedic&interpretations=1`)).text);
  assert.equal(one.kind, 'chart');
  assert.equal(one.data.system, 'vedic');
  assert.ok(Object.values(one.editorial).some((e) => e.headline));
  assert.equal((await get(`/bond.json?a.d=1990-06-15&b.d=1992-03-22&system=hd`)).res.status, 400);
});

test('withInterpretations is pure and shared: the browser-side render matches the export', async () => {
  const corpus = await loadContractCorpus(ENV);
  const env = buildEnvelope({ kind: 'profile', person: { date: '1990-06-15', time: { certainty: 'exact', time: '14:30' }, utcOffset: -6, lat: 40.015, lon: -105.2705 }, now: ENV.NOW, corpus });
  const before = JSON.stringify(env);
  const hydrated = withInterpretations(env, corpus);
  assert.equal(JSON.stringify(env), before, 'input untouched');
  const md = renderMarkdown(hydrated, { interpretations: true });
  assert.ok(md.includes(HEADING));
  // Draft never resolves, and with no corpus nothing is invented.
  const none = withInterpretations(env, null);
  assert.ok(Object.values(none.editorial).every((e) => !e.headline));
  assert.match(renderMarkdown(none, { interpretations: true }), /No reference notes are published yet/);
});

test('MCP includeInterpretations returns entries; plain summaries stay within budget', async () => {
  const plain = await executeTool('get_profile', { person: PERSON }, MCP_CTX);
  const plainTok = estimateBpeTokens(plain.content[0].text);
  assert.ok(plainTok <= MCP_COMPACT_TOKEN_CEILING, `summary ${plainTok}`);
  assert.equal(JSON.parse(plain.content[0].text).editorialCredit, undefined);

  const rich = await executeTool('get_profile', { person: PERSON, includeInterpretations: true }, MCP_CTX);
  assert.ok(!rich.isError, rich.content[0].text);
  const data = JSON.parse(rich.content[0].text);
  assert.ok(data.editorial['natal.hd.type.manifestor']?.headline);
  assert.match(data.editorialCredit, /CC BY 4\.0/);
  assertNeutral(data);

  const full = JSON.parse((await executeTool('get_profile', { person: PERSON, detail: 'full', includeInterpretations: true }, MCP_CTX)).content[0].text);
  assert.ok(full.data.era?.mahadasha, 'full profile carries the Vimshottari era');
  assert.ok(full.editorial['hexagram.22']?.headline);

  const timing = JSON.parse((await executeTool('get_timing', { person: PERSON, includeInterpretations: true }, MCP_CTX)).content[0].text);
  assert.ok(Object.values(timing.editorial).some((e) => e.headline));
  const bond = await executeTool('get_bond', { a: PERSON, b: { birthDate: '1992-03-22', utcOffset: 5.5 }, context: 'cofounder', includeInterpretations: true }, MCP_CTX);
  assert.ok(!bond.isError, bond.content[0].text);
  assert.ok(Object.values(JSON.parse(bond.content[0].text).editorial).some((e) => e.headline));
});

test('lookup_reference returns known ids, lists unknown ones; the old get_editorial name still runs', async () => {
  const res = await executeTool('lookup_reference', { ids: ['natal.hd.type.projector', 'hexagram.42', 'natal.tropical.sun.aries', 'places.sun', 'no.such.id'] }, MCP_CTX);
  assert.ok(!res.isError, res.content[0].text);
  const out = JSON.parse(res.content[0].text);
  for (const id of ['natal.hd.type.projector', 'hexagram.42', 'natal.tropical.sun.aries', 'places.sun']) {
    assert.ok(out.entries[id]?.headline, `missing ${id}`);
    assert.equal(out.entries[id].license, 'CC-BY-4.0');
  }
  assert.deepEqual(out.unresolved, ['no.such.id']);

  assert.ok((await executeTool('lookup_reference', { ids: [] }, MCP_CTX)).isError);
  assert.ok((await executeTool('lookup_reference', { ids: Array(21).fill('hexagram.1') }, MCP_CTX)).isError);
  const legacy = JSON.parse((await executeTool('get_editorial', { ids: ['hexagram.1'] }, MCP_CTX)).content[0].text);
  assert.ok(legacy.entries['hexagram.1']?.headline);
});

test('tools/list stays lean: lookup_reference listed, get_editorial not, < 4,500 tokens', () => {
  const tools = listToolsForScopes(['charts:read', 'charts:write', 'notes:read', 'notes:write']);
  const names = tools.map((t) => t.name);
  assert.ok(names.includes('lookup_reference'));
  assert.ok(!names.includes('get_editorial'));
  for (const n of ['get_profile', 'get_timing', 'get_bond']) {
    assert.equal(tools.find((t) => t.name === n).inputSchema.properties.includeInterpretations.type, 'boolean');
  }
  const json = JSON.stringify({ tools });
  assert.ok(json.length / 4 < 4500, `chars/4 ${json.length / 4}`);
  assert.ok(estimateBpeTokens(json) < 4500, `BPE ${estimateBpeTokens(json)}`);
});

test('get_timing system hd at standard detail keeps the notes the caller asked for', async () => {
  const run = async (includeInterpretations) => JSON.parse((await executeTool('get_timing',
    { person: PERSON, system: 'hd', detail: 'standard', includeInterpretations }, MCP_CTX)).content[0].text);
  const without = await run(false);
  const withNotes = await run(true);
  assert.equal(without.editorial, undefined);
  const keys = Object.keys(withNotes.editorial || {});
  assert.ok(keys.length > 0, 'no notes for the HD sky');
  // Only the sky's own gates (I Ching hexagram notes), never the other systems' chapter notes.
  assert.ok(keys.every((k) => k.startsWith('hexagram.')), JSON.stringify(keys));
  const sky = withNotes.data.humanDesignSky;
  const skyGates = new Set([
    ...Object.values(sky.transitGates),
    ...(sky.upcomingShifts || []).flatMap((x) => [x.to, x.earthTo])
  ].filter((v) => v != null).map((v) => `hexagram.${parseInt(v, 10)}`));
  assert.ok(keys.every((k) => skyGates.has(k)), JSON.stringify(keys));
  assert.ok(withNotes.attribution?.editorial, 'editorial credit missing');
  assert.ok(withNotes.attribution?.geneKeys, 'Gene Keys credit dropped');
});

test('full aspect table rounds orbs and never guesses a phase', () => {
  const env = buildEnvelope({ kind: 'chart', system: 'tropical', person: { date: '1990-06-15', time: { certainty: 'exact', time: '14:30' }, utcOffset: -6, lat: 40.015, lon: -105.2705 }, now: ENV.NOW, detail: 'full' });
  const md = renderMarkdown(env, { detail: 'full' });
  const rows = md.split('\n').filter((l) => /^\| \w+ (conjunction|opposition|trine|square|sextile)/.test(l));
  for (const r of rows) {
    assert.doesNotMatch(r, /\d\.\d{3,}°/, `unrounded orb: ${r}`);
    assert.match(r, /\| (applying|separating|—) \|$/);
  }
});

test('get_timing system gk notes cover the resonances and upcoming Sun shifts it lists', async () => {
  const r = JSON.parse((await executeTool('get_timing', { person: PERSON, system: 'gk', detail: 'standard', includeInterpretations: true }, MCP_CTX)).content[0].text);
  const keys = new Set(Object.keys(r.editorial || {}));
  const pulse = r.data.geneKeysPulse;
  for (const k of [...pulse.resonances.flatMap((x) => [x.key, x.sphereKey]), pulse.sun.partner, pulse.earth.partner, ...(pulse.upcomingSunShifts || []).flatMap((x) => [x.sunKey, x.earthKey])].filter((x) => x != null)) {
    assert.ok(keys.has(`hexagram.${k}`), `no note for key ${k}`);
  }
});
