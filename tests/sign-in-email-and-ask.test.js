/**
 * Magic-link sender and Ask AI grounding tests.
 * - Mail goes from natal@unforced.dev (the domain onboarded to Cloudflare Email Sending), with an
 *   EMAIL_FROM override; a failed send logs its kind and code, never the message or the link off loopback.
 * - The Ask panel sends the person and a focus; the server answers general questions from the whole
 *   chart (profile: all five systems; chart: every fact of that system), within MAX_MESSAGE_CHARS.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getEmailFrom } from '../worker/security.js';
import { sendMagicLinkEmail } from '../worker/auth.js';
import { handleAsk, resetAskMockState, buildAskMessage, askSystemLines } from '../worker/ask.js';
import { buildEnvelope } from '@natal/contract';
import { askFocusFor, buildAskPayload } from '../app/src/lib/ask-payload.js';

const FIXED_NOW = '2026-12-19T10:00:00Z';
const PERSON = { date: '1990-04-12', time: { certainty: 'exact', time: '14:30' }, lat: 40.7128, lon: -74.006, iana: 'America/New_York', name: 'Maya' };
const RECORD = { id: 'per_maya', ...PERSON, place: 'New York', utcOffset: -4, isSelf: true };

test('magic links are sent from natal@unforced.dev; EMAIL_FROM overrides, junk falls back', async () => {
  assert.equal(getEmailFrom({}), 'natal@unforced.dev');
  assert.equal(getEmailFrom({ EMAIL_FROM: 'hello@openhumandesign.com' }), 'hello@openhumandesign.com');
  assert.equal(getEmailFrom({ EMAIL_FROM: 'not an address' }), 'natal@unforced.dev');

  const sent = [];
  await sendMagicLinkEmail({ SEND_EMAIL: { async send(m) { sent.push(m); } } },
    { email: 'a@example.com', url: 'https://natal.unforced.dev/auth/verify?token=t1' });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].from.email, 'natal@unforced.dev');
  assert.equal(sent[0].to, 'a@example.com');

  const sent2 = [];
  await sendMagicLinkEmail({ EMAIL_FROM: 'auth@unforced.dev', SEND_EMAIL: { async send(m) { sent2.push(m); } } },
    { email: 'b@example.com', url: 'https://natal.unforced.dev/auth/verify?token=t2' });
  assert.equal(sent2[0].from.email, 'auth@unforced.dev');
});

test('a failed send logs its kind and code, never the message or the secret link on a public host, and tells the person', async () => {
  const logged = [];
  const orig = { error: console.error, warn: console.warn, log: console.log };
  console.error = console.warn = console.log = (...a) => logged.push(a.join(' '));
  try {
    const err = Object.assign(new Error('550 unknown mailbox c@example.com'), { code: 'E_SENDER_DOMAIN_NOT_AVAILABLE' });
    await assert.rejects(sendMagicLinkEmail({ SEND_EMAIL: { async send() { throw err; } } },
      { email: 'c@example.com', url: 'https://natal.unforced.dev/auth/verify?token=SECRET123' }),
    (e) => e.statusCode === 503 && /couldn\u2019t send the email/.test(e.message) && !/mailbox|SECRET/.test(e.message));
  } finally {
    Object.assign(console, orig);
  }
  assert.deepEqual(logged.map((l) => JSON.parse(l)), [{ event: 'magic_link_failed', error: 'Error', code: 'E_SENDER_DOMAIN_NOT_AVAILABLE' }]);
});

test('the Ask panel payload carries the person and a focus for the page on screen', () => {
  const chartEnv = { kind: 'chart', data: { system: 'gk' }, asOf: '2026-12-19' };
  const p = buildAskPayload({ question: 'q', envelope: chartEnv, person: RECORD });
  assert.equal(p.person.date, '1990-04-12');
  assert.equal(p.person.lat, 40.7128);
  assert.equal(p.person.iana, 'America/New_York');
  assert.deepEqual(p.focus, { kind: 'chart', system: 'gk' });
  assert.equal(p.asOf, '2026-12-19');

  assert.deepEqual(askFocusFor({ kind: 'profile' }), { kind: 'profile' });
  assert.deepEqual(askFocusFor({ kind: 'timing' }, { chapterId: 'ch:x' }), { kind: 'chapter', id: 'ch:x' });
  assert.deepEqual(askFocusFor({ kind: 'chord', data: { body: 'north-node' } }), { kind: 'chord', body: 'northNode' });

  const bond = buildAskPayload({ question: 'q', envelope: { kind: 'bond', data: { context: 'family' } }, person: RECORD, other: { ...RECORD, id: 'per_b', date: '1988-11-02' } });
  assert.equal(bond.other.date, '1988-11-02');
  assert.deepEqual(bond.focus, { kind: 'bond', context: 'family' });
  assert.equal(bond.context, 'family');
});

async function ask(body, env = {}) {
  resetAskMockState();
  const req = new Request('http://localhost/api/v1/ask', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const res = await handleAsk(req, { STAGING: 'true', LOCAL_TEST_MODE: 'true', AI_GATEWAY_MODE: 'mock', NOW: FIXED_NOW, ENABLE_EXTERNAL_GEOCODE: 'false', ...env });
  return { status: res.status, json: await res.json() };
}

test('Ask with the panel payload answers 200, grounded in the real Type and Strategy (mock gateway)', async () => {
  const env = buildEnvelope({ kind: 'chart', system: 'hd', person: PERSON, now: new Date(FIXED_NOW), detail: 'standard' });
  const type = env.data.facts.find((f) => f.id === 'natal.hd.type').value;
  const strategy = env.data.facts.find((f) => f.id === 'natal.hd.strategy').value;
  const payload = buildAskPayload({ question: 'What is my type and strategy?', envelope: env, person: RECORD });
  const { status, json } = await ask(payload);
  assert.equal(status, 200, JSON.stringify(json));
  assert.ok(json.answer.includes(`Type: ${type}`), json.answer);
  assert.ok(json.answer.includes(`Strategy: ${strategy}`), json.answer);

  const missing = await ask({ question: 'x' });
  assert.equal(missing.status, 400);
  assert.equal(missing.json.error, 'missing_person');
});

test('the gateway message carries the whole chart: profile = all five systems, chart = every fact', async () => {
  let captured = null;
  const gatewayEnv = {
    AI_GATEWAY_MODE: undefined,
    AI_GATEWAY_URL: 'https://gateway.test',
    AI_GATEWAY_KEY_ANON: 'test-key',
    AI_GATEWAY_FETCH: async (_u, init) => {
      captured = JSON.parse(init.body).messages[0].content;
      return new Response(JSON.stringify({ text: 'Grounded answer.', remaining: { day: 2 } }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
  };
  const prof = buildEnvelope({ kind: 'profile', person: PERSON, now: new Date(FIXED_NOW), detail: 'standard' });
  const r = await ask({ question: 'What is my Sun, Moon and Rising, and my Life\'s Work key?', person: PERSON, focus: { kind: 'profile' } }, gatewayEnv);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.ok(captured.length <= 12_000);
  for (const sys of ['Human Design', 'Gene Keys', 'Astrology (tropical)', 'Vedic (sidereal)', 'Astrocartography']) {
    assert.ok(captured.includes(`"${sys}":[`), `profile context lacks ${sys}`);
  }
  const hdType = prof.data.systems.hd.find((f) => f.id === 'natal.hd.type').value;
  assert.ok(captured.includes(`Type: ${hdType}`));
  assert.match(captured, /Ascendant: /);
  assert.match(captured, /Life's Work · Personality Sun: Key \d+ line \d/);
  assert.match(captured, /Annual profection: age \d+/);
  // Gene Keys triad words stay with the app; the model never gets them to weave into prose.
  const gk = prof.data.systems.gk[0].value.spectrum;
  assert.ok(!captured.includes(gk.shadow) || !captured.includes(gk.siddhi), 'Gene Keys spectrum words leaked into the Ask context');

  // A chart question sees every fact of that system, not the first six.
  const hdFacts = buildEnvelope({ kind: 'chart', system: 'hd', person: PERSON, now: new Date(FIXED_NOW), detail: 'standard' }).data.facts;
  await ask({ question: 'Which channels do I have?', person: PERSON, focus: { kind: 'chart', system: 'hd' } }, gatewayEnv);
  for (const ch of hdFacts.filter((f) => f.id.startsWith('natal.hd.channel.'))) {
    assert.ok(captured.includes(ch.label), `chart context lacks ${ch.label}`);
  }
  assert.ok(hdFacts.length > 6);
});

test('buildAskMessage keeps rules and question whole and stays within 12,000 chars with a large editorial set', () => {
  const env = buildEnvelope({ kind: 'profile', person: PERSON, now: new Date(FIXED_NOW), detail: 'standard' });
  const entries = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`e${i}`, { headline: `H${i}`, tension: 'x'.repeat(1500) }]));
  const msg = buildAskMessage({ question: 'What is my type?', envelope: env, focus: { kind: 'profile' }, editorial: { entries } });
  assert.ok(msg.length <= 12_000, String(msg.length));
  assert.ok(msg.endsWith('[QUESTION]\nWhat is my type?'));
  assert.match(msg, /Type: /);
  assert.match(msg, /"e0":/, 'the most relevant editorial entry should survive the trim');
  assert.equal(askSystemLines('places', env.data.systems.places).length, 10);
});

test('a Gene Keys sphere with no line (inexact time) is written without "line undefined"', async () => {
  const { askFactLine } = await import('../worker/ask.js');
  const line = askFactLine({ id: 'natal.gk.attraction', system: 'gk', label: 'Design Moon', value: { key: 12, sequence: 'Venus Sequence' } });
  assert.doesNotMatch(line, /undefined/);
  assert.match(line, /Key 12 · Venus Sequence/);
  const unknown = { ...PERSON, time: { certainty: 'unknown' } };
  const env = buildEnvelope({ kind: 'profile', person: unknown, now: new Date(FIXED_NOW), detail: 'standard' });
  const msg = buildAskMessage({ question: 'q', envelope: env, focus: { kind: 'profile' }, editorial: { entries: {} } });
  assert.doesNotMatch(msg, /undefined/);
});

test('when the message is too long, whole systems go before the focused fact, chapter and Right Now', () => {
  const env = buildEnvelope({ kind: 'profile', person: PERSON, now: new Date(FIXED_NOW), detail: 'standard' });
  const chapter = { ...(env.data.chapters[0] || {}), id: 'ch:test', lenses: Array.from({ length: 40 }, (_, i) => ({ label: `lens ${i} `.repeat(20) })) };
  const big = { ...env, data: { ...env.data, chapters: [chapter, ...env.data.chapters] } };
  const msg = buildAskMessage({ question: 'What about this chapter?', envelope: big, focus: { kind: 'chapter', id: 'ch:test' }, editorial: { entries: {} } });
  assert.ok(msg.length <= 12_000);
  const ctx = msg.slice('[CONTEXT]\n'.length, msg.indexOf('\n\n[EDITORIAL]'));
  const parsed = JSON.parse(ctx); // still whole JSON, not a cut string
  assert.equal(parsed.chapter.id, 'ch:test');
  assert.ok('rightNow' in parsed);
  assert.ok(parsed.chart['Human Design'], 'HD stays; it is asked about most');
});

test('the Ask payload carries the house system and HD frame on screen', () => {
  const p = buildAskPayload({ question: 'q', envelope: { kind: 'chart', data: { system: 'tropical' } }, person: RECORD, houseSystem: 'placidus', compare: 'lahiri' });
  assert.equal(p.houseSystem, 'placidus');
  assert.equal(p.compare, 'lahiri');
});
