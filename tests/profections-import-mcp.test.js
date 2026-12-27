/**
 * Profections, People import, Start Here card, and MCP tool tests:
 * - Hellenistic Annual Profections (exact, leap-day, unknown/wide omission, private=1 omission,
 *   all 12 Whole Sign rulers, natal placement + key aspects, envelope integration)
 * - People CSV/JSON import parser
 * - Human Design "Start Here" 3-step newcomer card (NOTICE_ORDER)
 * - MCP upgrades: check_places (1 & 2 people), analyze_team (3+ Penta), isSelf default,
 *   save_person(isSelf: true), prompts/list & prompts/get (6), resources/list & resources/read (3),
 *   strict ai_access = 0 privacy isolation across tools & resources.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeD1 } from './helpers/d1.js';
import {
  buildEnvelope,
  computeAnnualProfection,
  TRADITIONAL_RULER,
  assertNeutral,
  assertNeutralText
} from '@natal/contract';
import { handleMcpRequest, MCP_TOOL_NAMES, MCP_PROMPTS, MCP_RESOURCE_DEFS } from '../worker/mcp.js';
import { parsePeopleImport } from '../app/src/lib/people-import.js';
import { buildStartHereSteps, NOTICE_ORDER } from '../app/src/lib/hd-starthere.js';

const FIXED_NOW = '2026-12-18T12:00:00.000Z';

const makeLocalD1 = () => makeD1({ users: ['u-1'] });

async function callMcp(env, msg, scopes = ['charts:read', 'charts:write', 'notes:read', 'notes:write']) {
  const req = new Request('https://natal.unforced.dev/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(msg)
  });
  const res = await handleMcpRequest(req, env, {
    props: {
      userId: 'u-1',
      email: 'ada@example.test',
      clientId: 'cli-test',
      clientName: 'Claude Test',
      scope: scopes,
      resource: 'https://natal.unforced.dev/mcp'
    }
  });
  assert.equal(res.status, 200);
  return res.json();
}

test('Annual Profections: exact math, all 12 Whole Sign rulers, leap day, and honest omission', () => {
  assert.equal(Object.keys(TRADITIONAL_RULER).length, 12);
  assert.equal(TRADITIONAL_RULER.Aries, 'Mars');
  assert.equal(TRADITIONAL_RULER.Taurus, 'Venus');
  assert.equal(TRADITIONAL_RULER.Gemini, 'Mercury');
  assert.equal(TRADITIONAL_RULER.Cancer, 'Moon');
  assert.equal(TRADITIONAL_RULER.Leo, 'Sun');
  assert.equal(TRADITIONAL_RULER.Virgo, 'Mercury');
  assert.equal(TRADITIONAL_RULER.Libra, 'Venus');
  assert.equal(TRADITIONAL_RULER.Scorpio, 'Mars');
  assert.equal(TRADITIONAL_RULER.Sagittarius, 'Jupiter');
  assert.equal(TRADITIONAL_RULER.Capricorn, 'Saturn');
  assert.equal(TRADITIONAL_RULER.Aquarius, 'Saturn');
  assert.equal(TRADITIONAL_RULER.Pisces, 'Jupiter');

  // Exact birth: 1990-06-15, asOf 2026-12-18 -> age 36 -> (36 % 12) + 1 = 1st House
  const exactPerson = {
    name: 'Ada',
    date: '1990-06-15',
    time: { certainty: 'exact', time: '14:30' },
    utcOffset: -6,
    iana: 'America/Denver',
    lat: 40.015,
    lon: -105.2705,
    place: 'Boulder, Colorado'
  };
  const envProfile = buildEnvelope({ kind: 'profile', person: exactPerson, now: FIXED_NOW, detail: 'standard' });
  const envAstro = buildEnvelope({ kind: 'chart', system: 'tropical', person: exactPerson, now: FIXED_NOW, detail: 'full' });
  const envTiming = buildEnvelope({ kind: 'timing', person: exactPerson, now: FIXED_NOW, detail: 'standard', scan: 'hero' });

  for (const env of [envProfile, envAstro, envTiming]) {
    const p = env.data.profection;
    assert.ok(p, `${env.kind} should include profection`);
    assert.equal(p.age, 36);
    assert.equal(p.house, 1);
    assert.equal(p.sign, p.risingSign);
    assert.equal(p.timeLord, TRADITIONAL_RULER[p.sign]);
    assert.equal(p.periodStart, '2026-06-15');
    assert.equal(p.periodEnd, '2027-06-15');
    assert.ok(p.natalPlacement.sign, 'natalPlacement.sign populated');
    assertNeutral(env);
  }

  // Before birthday in 2026 -> age 35 -> (35 % 12) + 1 = 12th House
  const beforeBday = computeAnnualProfection({
    birthDate: '1990-06-15',
    asOf: '2026-06-14',
    risingSign: 'Libra'
  });
  assert.equal(beforeBday.age, 35);
  assert.equal(beforeBday.house, 12);
  assert.equal(beforeBday.sign, 'Virgo');
  assert.equal(beforeBday.timeLord, 'Mercury');
  assert.equal(beforeBday.periodStart, '2025-06-15');
  assert.equal(beforeBday.periodEnd, '2026-06-15');

  // Leap-day birthday (1992-02-29) on 2026-02-28 -> age 34
  const leap = computeAnnualProfection({
    birthDate: '1992-02-29',
    asOf: '2026-02-28',
    risingSign: 'Aries'
  });
  assert.equal(leap.age, 34);
  assert.equal(leap.house, 11);
  assert.equal(leap.sign, 'Aquarius');
  assert.equal(leap.timeLord, 'Saturn');

  // Unknown birth time -> profection honestly omitted (null)
  const unknownPerson = { ...exactPerson, time: { certainty: 'unknown' } };
  const unknownEnv = buildEnvelope({ kind: 'chart', system: 'tropical', person: unknownPerson, now: FIXED_NOW, detail: 'full' });
  assert.equal(unknownEnv.data.profection, null);

  // Private link (includeBirth: false) -> profection omitted so birth date cannot be reconstructed
  const privEnv = buildEnvelope({ kind: 'profile', person: exactPerson, now: FIXED_NOW, includeBirth: false, neutralNames: true });
  assert.equal(privEnv.data.profection, null);
});

test('People CSV/JSON import parser handles headerless CSV, headered CSV, quoted places, JSON, and errors', () => {
  const csv = [
    'Ada, 1990-06-15, 14:30, Boulder, Colorado',
    'Sam, 1992-03-22, unknown, London',
    'BadRow, not-a-date, 10:00, Paris'
  ].join('\n');
  const parsedCsv = parsePeopleImport(csv);
  assert.equal(parsedCsv.format, 'csv');
  assert.equal(parsedCsv.rows.length, 3);
  assert.equal(parsedCsv.rows[0].ok, true);
  assert.equal(parsedCsv.rows[0].person.name, 'Ada');
  assert.equal(parsedCsv.rows[0].person.time.certainty, 'exact');
  assert.equal(parsedCsv.rows[0].person.place, 'Boulder, Colorado');
  assert.equal(parsedCsv.rows[1].ok, true);
  assert.equal(parsedCsv.rows[1].person.time.certainty, 'unknown');
  assert.equal(parsedCsv.rows[2].ok, false);

  const json = JSON.stringify([
    { name: 'Ingrid', birthDate: '1988-11-04', birthTime: '08:15', city: 'Oslo, Norway', relationship: 'friend' }
  ]);
  const parsedJson = parsePeopleImport(json);
  assert.equal(parsedJson.format, 'json');
  assert.equal(parsedJson.rows.length, 1);
  assert.equal(parsedJson.rows[0].ok, true);
  assert.equal(parsedJson.rows[0].person.date, '1988-11-04');
  assert.equal(parsedJson.rows[0].person.relationship, 'friend');

  // Relationship values match the app's set; coordinates need a valid zone to count as resolved.
  const tricky = parsePeopleImport(JSON.stringify([
    { name: 'Pat', birthDate: '1985-01-01', relationship: 'spouse', lat: 48.85, lon: 2.35, iana: 'America/Denver' },
    { name: 'Noz', birthDate: '1985-01-01', place: 'Lyon', lat: 45.76, lon: 4.84 },
    { name: 'Bad', birthDate: '1985-01-01', lat: 45.76, lon: 4.84, iana: 'Not/AZone', utcOffset: 99 }
  ]));
  assert.equal(tricky.rows[0].person.relationship, 'romantic');
  assert.equal(tricky.rows[0].placeStatus, 'resolved');
  assert.equal(tricky.rows[1].placeStatus, 'pending', 'coords without a zone resolve by place name');
  assert.equal(tricky.rows[2].person.iana, null);
  assert.equal(tricky.rows[2].person.utcOffset, null);
  assert.equal(tricky.rows[2].placeStatus, 'unresolved');

  // Impossible dates are row errors; an unreadable window is unknown, never a made-up one;
  // a headered file keeps a place with a comma when place is the last column.
  const edge = parsePeopleImport([
    'name,date,time,place',
    'Bob,1990-02-31,,London',
    'Ada,1990-06-15,14:30,Portland, Maine'
  ].join('\n'));
  assert.equal(edge.rows[0].ok, false);
  assert.equal(edge.rows[1].person.place, 'Portland, Maine');
  // ...but not when unmapped columns follow the place.
  const notes = parsePeopleImport('name,date,place,notes\nAda,1990-06-15,London,likes tea');
  assert.equal(notes.rows[0].person.place, 'London');
  const win = parsePeopleImport(JSON.stringify([
    { name: 'W', birthDate: '1990-01-01', time: { certainty: 'approximate', window: { start: '9am', end: '11am' } } }
  ]));
  assert.deepEqual(win.rows[0].person.time, { certainty: 'unknown' });
});

test('Human Design Start Here picks Strategy, Authority, and first undefined center in NOTICE_ORDER', () => {
  assert.equal(NOTICE_ORDER[0], 'solar');
  const mockModel = {
    certainty: 'exact',
    facts: [
      { id: 'natal.hd.type', value: 'Generator' },
      { id: 'natal.hd.authority', value: 'Sacral' },
      { id: 'natal.hd.center.solar', value: 'defined' },
      { id: 'natal.hd.center.sacral', value: 'defined' },
      { id: 'natal.hd.center.heart', value: 'undefined' },
      { id: 'natal.hd.center.spleen', value: 'undefined' }
    ]
  };
  const steps = buildStartHereSteps(mockModel);
  assert.equal(steps.length, 3);
  assert.equal(steps[0].detail, 'type:Generator');
  assert.equal(steps[1].detail, 'authority:Sacral');
  assert.equal(steps[2].detail, 'center:heart');

  // Type that changes inside the birth window is shown as varying, not as a settled fact.
  const windowed = buildStartHereSteps({
    certainty: 'approximate',
    facts: [
      { id: 'natal.hd.type', value: 'Generator', sensitivity: 'timeSensitive', alternatives: [{ value: 'Manifesting Generator' }] },
      { id: 'natal.hd.authority', value: 'Sacral' }
    ]
  });
  assert.equal(windowed[0].detail, 'type:uncertain');
  assert.match(windowed[0].subtitle, /Varies/);
  assert.equal(windowed[1].detail, 'authority:Sacral');
});

test('MCP tools: isSelf default, check_places (1 & 2 people), analyze_team, 6 prompts, 3 scope-gated resources & privacy', async () => {
  const db = makeLocalD1();
  const env = { DB: db, STAGING: 'true', PERSONAL_OPEN_BETA: 'true', NOW: FIXED_NOW };

  // Initialize advertises tools, prompts, resources
  const init = await callMcp(env, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
  assert.ok(init.result.capabilities.tools);
  assert.ok(init.result.capabilities.prompts);
  assert.ok(init.result.capabilities.resources);

  // tools/list returns all 14 tools
  const tList = await callMcp(env, { jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.equal(tList.result.tools.length, 14);
  assert.deepEqual(tList.result.tools.map((t) => t.name), [...MCP_TOOL_NAMES]);

  // prompts/list & prompts/get
  const pList = await callMcp(env, { jsonrpc: '2.0', id: 3, method: 'prompts/list' });
  assert.equal(pList.result.prompts.length, 6);
  assert.deepEqual(pList.result.prompts.map((p) => p.name), MCP_PROMPTS.map((p) => p.name));
  const pGet = await callMcp(env, {
    jsonrpc: '2.0', id: 4, method: 'prompts/get',
    params: { name: 'relocation-check', arguments: { cities: 'Lisbon, Tokyo' } }
  });
  assert.equal(pGet.result.messages.length, 1);
  assert.match(pGet.result.messages[0].content.text, /check_places/);
  assert.match(pGet.result.messages[0].content.text, /Lisbon, Tokyo/);

  // save_person with isSelf: true + partner + 3rd member
  const s1 = await callMcp(env, {
    jsonrpc: '2.0', id: 5, method: 'tools/call',
    params: {
      name: 'save_person',
      arguments: {
        name: 'Ada',
        isSelf: true,
        birth: { birthDate: '1990-06-15', birthTime: '14:30', lat: 40.015, lon: -105.2705, iana: 'America/Denver', utcOffset: -6, place: 'Boulder, Colorado' }
      }
    }
  });
  assert.ok(!s1.result.isError);
  const s1Data = JSON.parse(s1.result.content[0].text);
  assert.equal(s1Data.person.isSelf, true);

  const s2 = await callMcp(env, {
    jsonrpc: '2.0', id: 6, method: 'tools/call',
    params: {
      name: 'save_person',
      arguments: {
        name: 'Lin',
        relationship: 'cofounder',
        birth: { birthDate: '1988-11-04', birthTime: '09:15', lat: 51.5074, lon: -0.1278, iana: 'Europe/London', utcOffset: 0, place: 'London, UK' }
      }
    }
  });
  assert.ok(!s2.result.isError);

  const s3 = await callMcp(env, {
    jsonrpc: '2.0', id: 7, method: 'tools/call',
    params: {
      name: 'save_person',
      arguments: {
        name: 'Kai',
        relationship: 'friend',
        birth: { birthDate: '1994-04-12', birthTime: '20:40', lat: 35.6762, lon: 139.6503, iana: 'Asia/Tokyo', utcOffset: 9, place: 'Tokyo, Japan' }
      }
    }
  });
  assert.ok(!s3.result.isError);

  // Seed a hidden person (ai_access = 0) and a hidden note (ai_access = 0)
  db.raw.prepare(`
    INSERT INTO people (user_id, id, name, birth_date, birth_time, time_unknown, ai_access, created_at, updated_at)
    VALUES ('u-1', 'p-hidden', 'HIDDEN_PERSON_999', '1970-01-01', '12:00', 1, 0, ?, ?)
  `).run(FIXED_NOW, FIXED_NOW);
  db.raw.prepare(`
    INSERT INTO obc_notes (user_id, id, body, author, ai_access, created_at, updated_at)
    VALUES ('u-1', 'n-secret', 'HIDDEN_NOTE_999', 'person', 0, ?, ?)
  `).run(FIXED_NOW, FIXED_NOW);
  db.raw.prepare(`
    INSERT INTO obc_notes (user_id, id, body, author, ai_access, created_at, updated_at)
    VALUES ('u-1', 'n-vis', 'Public note text', 'person', 1, ?, ?)
  `).run(FIXED_NOW, FIXED_NOW);

  // get_profile omitting person -> defaults to isSelf ('Ada') + includes profection!
  const selfProf = await callMcp(env, {
    jsonrpc: '2.0', id: 8, method: 'tools/call',
    params: { name: 'get_profile', arguments: { detail: 'summary' } }
  });
  assert.ok(!selfProf.result.isError, selfProf.result.content[0].text);
  const profData = JSON.parse(selfProf.result.content[0].text);
  assert.equal(profData.subject.name, 'Ada');
  assert.ok(profData.data.profection, 'profection present on get_profile');
  assert.equal(profData.data.profection.age, 36);
  assertNeutral(profData);

  // get_timing omitting person -> defaults to isSelf + includes profection
  const selfTiming = await callMcp(env, {
    jsonrpc: '2.0', id: 9, method: 'tools/call',
    params: { name: 'get_timing', arguments: { from: '2026-11-01', to: '2027-02-01' } }
  });
  assert.ok(!selfTiming.result.isError);
  const timingData = JSON.parse(selfTiming.result.content[0].text);
  assert.equal(timingData.subject.name, 'Ada');
  assert.ok(timingData.data.profection);

  // check_places (1 person defaulting to isSelf, with city names + object)
  const cp1 = await callMcp(env, {
    jsonrpc: '2.0', id: 10, method: 'tools/call',
    params: {
      name: 'check_places',
      arguments: {
        cities: ['Lisbon', { name: 'Boulder', lat: 40.015, lon: -105.2705 }],
        radius_km: 400
      }
    }
  });
  assert.ok(!cp1.result.isError, cp1.result.content[0].text);
  const cp1Data = JSON.parse(cp1.result.content[0].text);
  assert.equal(cp1Data.kind, 'places_check');
  assert.equal(cp1Data.cities.length, 2);
  assert.equal(cp1Data.cities[0].omitted, false);
  assert.ok(cp1Data.cities[0].nearest.length > 0);
  assert.ok(typeof cp1Data.cities[0].nearest[0].distanceKm === 'number');
  assertNeutral(cp1Data);

  // check_places (2 people side-by-side)
  const cp2 = await callMcp(env, {
    jsonrpc: '2.0', id: 11, method: 'tools/call',
    params: {
      name: 'check_places',
      arguments: {
        partner: 'Lin',
        cities: ['London', 'Tokyo']
      }
    }
  });
  assert.ok(!cp2.result.isError, cp2.result.content[0].text);
  const cp2Data = JSON.parse(cp2.result.content[0].text);
  assert.equal(cp2Data.subjects.length, 2);
  assert.ok(cp2Data.cities[0].personA);
  assert.ok(cp2Data.cities[0].personB);
  assertNeutral(cp2Data);

  // analyze_team (3 people)
  const teamRes = await callMcp(env, {
    jsonrpc: '2.0', id: 12, method: 'tools/call',
    params: {
      name: 'analyze_team',
      arguments: { people: ['Ada', 'Lin', 'Kai'] }
    }
  });
  assert.ok(!teamRes.result.isError, teamRes.result.content[0].text);
  const teamData = JSON.parse(teamRes.result.content[0].text);
  assert.equal(teamData.kind, 'team_penta');
  assert.equal(teamData.memberCount, 3);
  assert.equal(teamData.isPenta, true);
  assert.ok(Array.isArray(teamData.filledRoles));
  assert.ok(Array.isArray(teamData.missingRoles));
  assert.equal(teamData.filledRoles.length + teamData.missingRoles.length, 9);
  assertNeutral(teamData);

  // resources/list (scope-gated!)
  const roResList = await callMcp(env, { jsonrpc: '2.0', id: 13, method: 'resources/list' }, ['charts:read']);
  assert.deepEqual(roResList.result.resources.map((r) => r.uri), ['natal://me/context', 'natal://people', 'natal://me/profile', 'natal://account', 'ui://open-human-design/chart']);
  const fullResList = await callMcp(env, { jsonrpc: '2.0', id: 14, method: 'resources/list' });
  assert.equal(fullResList.result.resources.length, MCP_RESOURCE_DEFS.length);

  // resources/read: natal://people must NEVER leak HIDDEN_PERSON_999
  const peopleRes = await callMcp(env, { jsonrpc: '2.0', id: 15, method: 'resources/read', params: { uri: 'natal://people' } });
  const peopleText = peopleRes.result.contents[0].text;
  assert.doesNotMatch(peopleText, /HIDDEN_PERSON_999/);
  const peoplePayload = JSON.parse(peopleText);
  assert.equal(peoplePayload.people.length, 3);
  assert.equal(peoplePayload.hiddenCount, 1);

  // resources/read: natal://me/profile
  const meRes = await callMcp(env, { jsonrpc: '2.0', id: 16, method: 'resources/read', params: { uri: 'natal://me/profile' } });
  assert.match(meRes.result.contents[0].text, /Ada/);
  assert.match(meRes.result.contents[0].text, /Annual Profection/);
  assertNeutralText(meRes.result.contents[0].text, { mask: ['Ada', 'Boulder, Colorado'] });

  // Reading the profile resource runs a profile calculation, so it is metered like get_profile.
  const unitsOf = () => db.raw.prepare("SELECT COALESCE(SUM(units), 0) AS n FROM usage WHERE user_id = 'u-1'").get().n;
  const unitsBefore = unitsOf();
  await callMcp(env, { jsonrpc: '2.0', id: 161, method: 'resources/read', params: { uri: 'natal://me/profile' } });
  assert.equal(unitsOf(), unitsBefore + 1, 'natal://me/profile costs one meter unit');

  // An AI can't replace Me: the person chooses that in People.
  const newMe = await callMcp(env, {
    jsonrpc: '2.0', id: 162, method: 'tools/call',
    params: {
      name: 'save_person',
      arguments: {
        name: 'Ada Two',
        isSelf: true,
        birth: { birthDate: '1991-03-02', birthTime: '08:00', lat: 40.015, lon: -105.2705, iana: 'America/Denver', utcOffset: -7, place: 'Boulder, Colorado' }
      }
    }
  });
  assert.equal(newMe.result.isError, true);
  assert.match(newMe.result.content[0].text, /Nothing was saved/);
  const selfRows = db.raw.prepare("SELECT p.name FROM people p JOIN obc_person_meta m ON m.person_id = p.id AND m.user_id = p.user_id WHERE m.is_self = 1").all();
  assert.deepEqual(selfRows.map((r) => r.name), ['Ada']);

  // resources/read: natal://notes/recent blocked without notes:read, and NEVER leaks HIDDEN_NOTE_999 with notes:read
  const blockedNotes = await callMcp(env, { jsonrpc: '2.0', id: 17, method: 'resources/read', params: { uri: 'natal://notes/recent' } }, ['charts:read']);
  assert.ok(blockedNotes.error);
  const okNotes = await callMcp(env, { jsonrpc: '2.0', id: 18, method: 'resources/read', params: { uri: 'natal://notes/recent' } });
  const notesText = okNotes.result.contents[0].text;
  assert.match(notesText, /Public note text/);
  assert.doesNotMatch(notesText, /HIDDEN_NOTE_999/);

  db.raw.close();
});
