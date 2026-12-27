// The one gate and the locked numbers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { entitlementsFor, tierFor, limits } from '../index.js';

const BETA = { PERSONAL_OPEN_BETA: 'true' };

test('tier: signed out, free, open beta, Personal', () => {
  assert.equal(tierFor(null), 'anon');
  assert.equal(tierFor(undefined, BETA), 'anon', 'the beta is for signed-in accounts');
  assert.equal(tierFor({ id: 'u1' }), 'free');
  assert.equal(tierFor({ id: 'u1', plan: 'free' }, {}), 'free');
  assert.equal(tierFor({ id: 'u1' }, BETA), 'beta');
  assert.equal(tierFor({ id: 'u1', plan: 'personal' }), 'personal');
  assert.equal(tierFor({ id: 'u1', plan: 'personal' }, BETA), 'personal', 'a subscriber is Personal, not beta');
  assert.equal(tierFor({ id: 'u1', entitlements: { plan: 'personal' } }), 'personal');
  for (const off of [true, 'TRUE', '1', 'yes', 'false', '', undefined, 1]) assert.equal(tierFor({ id: 'u1' }, { PERSONAL_OPEN_BETA: off }), 'free', `only the string "true" turns the beta on (got ${JSON.stringify(off)})`);
  assert.equal(tierFor({ id: 'u1', plan: 'enterprise' }), 'free', 'an unknown plan is free');
});

test('the entitlements table, row by row', () => {
  const row = (e) => [e.tier, e.notebookSync, e.notesMcp, e.relationalTimeline, e.folioPrint, e.digest, e.askPerDay, e.deepPerMonth];
  assert.deepEqual(row(entitlementsFor(null)), ['anon', false, 'none', false, false, 'none', 3, 0]);
  assert.deepEqual(row(entitlementsFor({ id: 'u' })), ['free', false, 'read', false, false, 'own', 5, 0]);
  assert.deepEqual(row(entitlementsFor({ id: 'u' }, BETA)), ['beta', true, 'read+write', true, true, 'own+relational', 10, 10]);
  assert.deepEqual(row(entitlementsFor({ id: 'u', plan: 'personal' })), ['personal', true, 'read+write', true, true, 'own+relational', 20, 25]);
  assert.equal(entitlementsFor({ id: 'u' }, BETA).beta, true);
  assert.equal(entitlementsFor({ id: 'u', plan: 'personal' }, BETA).beta, false);
});

test('what every tier gets: 100 synced people, ±366 days, 1,000 MCP units', () => {
  for (const [user, env] of [[null, {}], [{ id: 'u' }, {}], [{ id: 'u' }, BETA], [{ id: 'u', plan: 'personal' }, {}]]) {
    const e = entitlementsFor(user, env);
    assert.deepEqual([e.syncedPeople, e.timeTravelDays, e.mcpUnitsPerMonth, e.digestWindowDays], [100, 366, 1000, 30]);
    assert.equal(e.digestMaxPerWindow, { none: 0, own: 2, 'own+relational': 4 }[e.digest]);
    assert.ok(Object.isFrozen(e));
    assert.throws(() => { 'use strict'; e.relationalTimeline = true; }, TypeError, 'a caller cannot grant itself anything');
  }
});

test('the locked numbers', () => {
  assert.deepEqual(limits.PRICE, { monthlyUsd: 9, yearlyUsd: 72 });
  assert.deepEqual(limits.DEEP_WORKFLOWS, ['active-chapter-deep-dive', 'deep-bond-synthesis']);
  assert.deepEqual(limits.MCP_METERED_TOOLS, ['get_my_context', 'get_profile', 'get_chart', 'get_chord', 'get_timing', 'get_bond', 'check_places', 'analyze_team']);
  assert.deepEqual(limits.MCP_SCOPES, ['charts:read', 'charts:write', 'notes:read', 'notes:write']);
  assert.deepEqual([limits.CORPUS_ENTRIES, limits.MCP_TOOL_COUNT, limits.OPEN_BETA_FLAG], [626, 14, 'PERSONAL_OPEN_BETA']);
  assert.deepEqual([limits.CHAPTER_THRESHOLD, limits.HERO_SCAN_DAYS, limits.PEAK_SPAN_DAYS, limits.MERGE_GAP_DAYS, limits.PERIOD_HALF_SPAN_DAYS], [0.45, 30, 14, 45, 30]);
  assert.deepEqual([limits.SPREAD_DAY_MAX, limits.SPREAD_APPROX_MAX, limits.PLACES_BAND_MAX_MINUTES, limits.WINDOW_MIN_MINUTES, limits.WINDOW_MAX_MINUTES], [3, 14, 20, 10, 720]);
  assert.deepEqual(limits.TIMING_PAGE_LIMIT, { summary: 10, standard: 25, full: 100 });
});
