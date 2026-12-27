/**
 * Sync unit tests: input validation, LWW ordering, tombstone clearing &
 * LWW revival, 100-person cap, and payload limits against real SQLite.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeD1 } from './helpers/d1.js';
import { classifyChange, handleSync, MAX_PEOPLE_FREE, MAX_BODY_BYTES } from '../worker/sync.js';


/** Minimal D1-compatible wrapper over node:sqlite for faithful SQL tests. */
const makeLocalD1 = () => makeD1({ users: ['user-1'] });

function syncReq(payload) {
  return new Request('http://localhost:8787/api/sync', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: typeof payload === 'string' ? payload : JSON.stringify(payload)
  });
}

test('classifyChange: tombstones validate id and timestamp', () => {
  const now = new Date().toISOString();
  assert.equal(classifyChange({ id: 'a1', deletedAt: now, updatedAt: now }), 'tombstone');
  assert.equal(classifyChange({ id: 'a1', deletedAt: 'not-a-date' }), null);
  assert.equal(classifyChange({ id: 'x'.repeat(65), deletedAt: now }), null);
  assert.equal(classifyChange({ id: '<svg>', deletedAt: now }), null);
});

test('classifyChange: live records validate date, time, name, and location fields', () => {
  const ok = {
    id: 'p1',
    name: 'Ada',
    birthDate: '1986-04-11',
    birthTime: '08:15',
    location: { lat: 39.7, lon: -105, timezone: -6.5, iana: 'America/Denver', name: 'Denver' }
  };
  assert.equal(classifyChange(ok), 'live');
  assert.equal(classifyChange({ ...ok, location: null }), 'live');

  const bad = [
    { birthDate: '1990-13-45' },
    { birthDate: 'not-a-date' },
    { birthTime: '25:00' },
    { name: 'n'.repeat(201) },
    { location: { ...ok.location, lat: '<svg>' } },
    { location: { ...ok.location, lon: 200 } },
    { location: { ...ok.location, timezone: Number.NaN } },
    { location: { ...ok.location, iana: '../../etc' } },
    { location: { ...ok.location, name: 'L'.repeat(2001) } },
    { location: 'Denver' },
    { createdAt: 'yesterday' }
  ];
  for (const b of bad) {
    assert.equal(classifyChange({ ...ok, ...b }), null, JSON.stringify(b).slice(0, 80));
  }
});

test('handleSync: insert, LWW update, tombstone clearing, and LWW revival', async () => {
  const db = makeLocalD1();
  const env = { DB: db };
  const session = { user: { id: 'user-1', email: 'test@example.test' } };

  // Insert
  const res1 = await handleSync(env, session, syncReq({
    since: '',
    changes: [{
      id: 'p1',
      name: 'Ada',
      birthDate: '1986-04-11',
      birthTime: '08:15',
      location: { lat: 39.7, lon: -105, timezone: -6, iana: 'America/Denver', name: 'Denver' },
      aiAccess: true,
      updatedAt: '2026-01-01T00:00:00.000Z'
    }]
  }));
  assert.equal(res1.status, 200);
  const body1 = await res1.json();
  assert.equal(body1.changes.length, 1);
  assert.equal(body1.changes[0].name, 'Ada');
  assert.equal(body1.changes[0].aiAccess, true);

  // Stale update ignored by LWW
  const res2 = await handleSync(env, session, syncReq({
    since: '',
    changes: [{
      id: 'p1',
      name: 'Stale Name',
      birthDate: '1986-04-11',
      birthTime: '08:15',
      updatedAt: '2020-01-01T00:00:00.000Z'
    }]
  }));
  const body2 = await res2.json();
  assert.equal(body2.changes[0].name, 'Ada');

  // A stale non-ISO stamp must not win a raw string compare ('M' > '2')
  const res2b = await handleSync(env, session, syncReq({
    since: '',
    changes: [{ id: 'p1', name: 'Old', birthDate: '1986-04-11', birthTime: '08:15',
      updatedAt: 'Mon, 01 Jan 1990 00:00:00 GMT' }]
  }));
  assert.equal((await res2b.json()).changes[0].name, 'Ada');

  // Newer tombstone clears personal fields
  const future = new Date(Date.now() + 60_000).toISOString();
  const res3 = await handleSync(env, session, syncReq({
    since: '',
    changes: [{ id: 'p1', deletedAt: future, updatedAt: future }]
  }));
  const body3 = await res3.json();
  assert.equal(body3.changes.length, 1);
  assert.ok(body3.changes[0].deletedAt);
  assert.equal(body3.changes[0].name, undefined);
  assert.equal(body3.changes[0].birthDate, undefined);

  // A strictly newer live write revives the tombstone (Open HD's LWW rule)
  const later = new Date(Date.now() + 120_000).toISOString();
  const res4 = await handleSync(env, session, syncReq({
    since: '',
    changes: [{
      id: 'p1',
      name: 'Back',
      birthDate: '1986-04-11',
      birthTime: '08:15',
      updatedAt: later
    }]
  }));
  const body4 = await res4.json();
  assert.ok(!body4.changes[0].deletedAt);
  assert.equal(body4.changes[0].name, 'Back');

  db.raw.close();
});

test('handleSync: enforces 100-person live cap and body size / JSON guards', async () => {
  const db = makeLocalD1();
  const env = { DB: db };
  const session = { user: { id: 'user-1', email: 'test@example.test' } };

  // 400 on malformed JSON
  const badJson = await handleSync(env, session, syncReq('{not-json'));
  assert.equal(badJson.status, 400);

  // 413 on oversized body
  const huge = await handleSync(env, session, syncReq('x'.repeat(MAX_BODY_BYTES + 1)));
  assert.equal(huge.status, 413);

  // 105 incoming live people → capped at MAX_PEOPLE_FREE (100)
  const changes = Array.from({ length: MAX_PEOPLE_FREE + 5 }, (_, i) => ({
    id: `person-${i}`,
    name: `Person ${i}`,
    birthDate: '1990-01-01',
    birthTime: '12:00',
    updatedAt: new Date().toISOString()
  }));
  const res = await handleSync(env, session, syncReq({ since: '', changes }));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.changes.length, MAX_PEOPLE_FREE);

  // Reviving a tombstone also counts against the cap: delete person-0, fill
  // the freed slot with a new person, then a newer write to person-0 is refused.
  const t1 = new Date(Date.now() + 60_000).toISOString();
  await handleSync(env, session, syncReq({ since: '', changes: [
    { id: 'person-0', deletedAt: t1, updatedAt: t1 },
    { id: 'person-new', name: 'New', birthDate: '1990-01-01', birthTime: '12:00', updatedAt: t1 }
  ] }));
  const t2 = new Date(Date.now() + 120_000).toISOString();
  await handleSync(env, session, syncReq({ since: '', changes: [
    { id: 'person-0', name: 'Revived', birthDate: '1990-01-01', birthTime: '12:00', updatedAt: t2 }
  ] }));
  const live = db.raw.prepare("SELECT COUNT(*) AS n FROM people WHERE user_id = 'user-1' AND deleted_at IS NULL").get();
  assert.equal(live.n, MAX_PEOPLE_FREE);

  db.raw.close();
});
