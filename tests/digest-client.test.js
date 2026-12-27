/**
 * The shared /api/v1/digest client (app/src/lib/digest.js) used by the Now card and Settings.
 * The guards are the point: a late reply can't paint another account, one write at a time,
 * an outage never reads as "off". Only the network (fetch) is faked.
 */
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createDigestSetting, digestAccountKey } from '../app/src/lib/digest.js';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

/** A fetch whose replies are released by hand, in any order. */
function heldFetch() {
  const calls = [];
  globalThis.fetch = (url, init = {}) => new Promise((resolve, reject) => {
    calls.push({ url, init, resolve, reject });
  });
  const reply = (call, status, body) => call.resolve(new Response(JSON.stringify(body), { status }));
  return { calls, reply };
}
const tick = () => new Promise((r) => setTimeout(r, 0));
const signedIn = (id) => ({ authenticated: true, unreachable: false, user: { id } });

test('account key: only a reachable signed-in account has one', () => {
  assert.equal(digestAccountKey(signedIn('u1')), 'u1');
  assert.equal(digestAccountKey({ authenticated: true, unreachable: true, user: { id: 'u1' } }), null);
  assert.equal(digestAccountKey({ authenticated: false }), null);
  assert.equal(digestAccountKey(null), null);
});

test('a late read for the previous account never paints the new one', async () => {
  const { calls, reply } = heldFetch();
  const d = createDigestSetting();
  d.follow(signedIn('alice'));
  d.follow(signedIn('bob'));
  assert.equal(calls.length, 2);
  reply(calls[1], 200, { cadence: 'off', confirmed: false });
  await tick();
  reply(calls[0], 200, { cadence: 'peaks', confirmed: true }); // Alice's reply arrives last
  await tick();
  assert.equal(d.account, 'bob');
  assert.deepEqual(d.status, { cadence: 'off', confirmed: false });
});

test('signing out mid-read drops the reply', async () => {
  const { calls, reply } = heldFetch();
  const d = createDigestSetting();
  d.follow(signedIn('alice'));
  d.follow({ authenticated: false });
  reply(calls[0], 200, { cadence: 'peaks', confirmed: true });
  await tick();
  assert.equal(d.account, null);
  assert.equal(d.status, null);
});

test('an outage reads as an error, not "off", and saving is refused', async () => {
  const { calls, reply } = heldFetch();
  const d = createDigestSetting();
  d.follow(signedIn('alice'));
  reply(calls[0], 503, { error: 'down' });
  await tick();
  assert.deepEqual(d.status, { error: true });
  assert.deepEqual(await d.save('off'), { skipped: true });
  assert.equal(calls.length, 1, 'no POST was sent');
});

test('one write at a time, and a save reply after an account switch is stale', { timeout: 5000 }, async () => {
  const { calls, reply } = heldFetch();
  const d = createDigestSetting();
  d.follow(signedIn('alice'));
  reply(calls[0], 200, { cadence: 'off', confirmed: false });
  await tick();

  const first = d.save('peaks');
  assert.equal(d.sending, true);
  assert.deepEqual(await d.save('peaks'), { skipped: true });
  assert.equal(calls.length, 2, 'the second save sent nothing');

  d.follow(signedIn('bob')); // switch accounts while Alice's POST is in flight
  reply(calls[1], 200, { confirmed: false });
  assert.deepEqual(await first, { stale: true });
  assert.equal(d.account, 'bob');
  assert.equal(d.status, null, "Bob's setting is still being read, not Alice's saved one");
});

test('a retry read blocks saving until it lands', async () => {
  const { calls, reply } = heldFetch();
  const d = createDigestSetting();
  d.follow(signedIn('alice'));
  reply(calls[0], 200, { cadence: 'off', confirmed: false });
  await tick();
  d.read(); // a retry, still in flight
  assert.equal(d.status, null);
  // nothing read now, so a save is refused until the retry lands
  assert.deepEqual(await d.save('peaks'), { skipped: true });
  reply(calls[1], 200, { cadence: 'peaks', confirmed: true });
  await tick();
  assert.deepEqual(d.status, { cadence: 'peaks', confirmed: true });
});

test("a save still in flight for the old account doesn't lock the new account's controls", async () => {
  const { calls, reply } = heldFetch();
  const d = createDigestSetting();
  d.follow(signedIn('alice'));
  reply(calls[0], 200, { cadence: 'off', confirmed: false });
  await tick();
  const first = d.save('peaks'); // Alice's POST hangs
  d.follow(signedIn('bob'));
  reply(calls[2], 200, { cadence: 'off', confirmed: false }); // Bob's read lands first
  await tick();
  assert.equal(d.sending, false, "Bob's controls are free");
  const second = d.save('peaks');
  assert.equal(calls.length, 4, "Bob's save is sent");
  reply(calls[1], 200, { confirmed: false }); // Alice's late reply
  assert.deepEqual(await first, { stale: true });
  assert.equal(d.sending, true, "Alice's late reply doesn't clear Bob's in-flight save");
  reply(calls[3], 200, { confirmed: false });
  assert.equal((await second).ok, true);
  assert.equal(d.sending, false);
  assert.deepEqual(d.status, { cadence: 'peaks', confirmed: false });
});

test('a save from before a sign-out and back in is stale; the card then re-reads what the server holds', async () => {
  const { calls, reply } = heldFetch();
  const d = createDigestSetting();
  d.follow(signedIn('alice'));
  reply(calls[0], 200, { cadence: 'off', confirmed: false });
  await tick();
  const a1 = d.save('peaks'); // hangs
  d.follow({ authenticated: false });
  d.follow(signedIn('alice'));
  reply(calls[2], 200, { cadence: 'off', confirmed: false });
  await tick();
  const a2 = d.save('off');
  reply(calls[3], 200, { cadence: 'off', confirmed: false });
  assert.equal((await a2).ok, true);
  reply(calls[1], 200, { confirmed: true }); // the old save lands last, so the server may now hold 'peaks'
  assert.deepEqual(await a1, { stale: true });
  assert.equal(calls.length, 5, 'the card reads the setting again');
  assert.equal(calls[4].init.method, undefined, 'a GET');
  assert.equal(d.status, null, 'nothing guessed while it reads');
  reply(calls[4], 200, { cadence: 'peaks', confirmed: false });
  await tick();
  assert.deepEqual(d.status, { cadence: 'peaks', confirmed: false }, 'the card shows what the server holds');
});

test('a stale save for an account that is not signed in again does not read', async () => {
  const { calls, reply } = heldFetch();
  const d = createDigestSetting();
  d.follow(signedIn('alice'));
  reply(calls[0], 200, { cadence: 'off', confirmed: false });
  await tick();
  const a1 = d.save('peaks');
  d.follow(signedIn('bob'));
  reply(calls[1], 200, { confirmed: false });
  assert.deepEqual(await a1, { stale: true });
  assert.equal(calls.length, 3, "only Bob's own read, no extra read for Alice");
});
