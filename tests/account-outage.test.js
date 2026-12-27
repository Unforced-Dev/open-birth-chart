/** An outage is not "signed out": the app says it can't reach the account, and tries again. */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { accountLabel, getState, hydrateAccountWithRetry } from '../app/src/lib/store.js';

const realFetch = globalThis.fetch;
after(() => { globalThis.fetch = realFetch; });

/** /api/me gives these answers in turn, then the last one for good. */
function answers(...list) {
  let calls = 0;
  globalThis.fetch = async (path) => (path === '/api/me' ? list[Math.min(calls++, list.length - 1)]() : new Response('{}', { status: 404 }));
  return () => calls;
}
const down = () => Response.json({ error: 'temporarily_unavailable' }, { status: 503, headers: { 'retry-after': '0' } });
const signedIn = () => Response.json({ authenticated: true, user: { id: 'u-1', email: 'ada@example.test' } });
const signedOut = () => Response.json({ authenticated: false });
const offline = () => { throw new TypeError('fetch failed'); };

test('a 503 says "Can\'t reach your account", then the retry signs the visitor in', async () => {
  let seen;
  const calls = answers(() => down(), () => { seen = accountLabel(getState().auth); return signedIn(); });
  await hydrateAccountWithRetry();
  assert.equal(getState().auth.unreachable, false, 'a real boolean: the header toggles a class with it');
  assert.equal(seen, 'Can’t reach your account');
  assert.equal(calls(), 2);
  assert.equal(accountLabel(getState().auth), 'ada');
});

test('signed out and offline still say "Sign in", and are not retried; a long outage stops after three', async () => {
  let calls = answers(signedOut);
  await hydrateAccountWithRetry();
  assert.deepEqual([accountLabel(getState().auth), calls()], ['Sign in', 1]);
  calls = answers(offline);
  await hydrateAccountWithRetry();
  assert.deepEqual([accountLabel(getState().auth), calls()], ['Sign in', 1]);
  calls = answers(down);
  await hydrateAccountWithRetry();
  assert.deepEqual([accountLabel(getState().auth), calls()], ['Can’t reach your account', 4]);
  answers(offline);
  await hydrateAccountWithRetry();
  assert.equal(accountLabel(getState().auth), 'Sign in');
});
