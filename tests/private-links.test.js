/** A private link says as little as it can. (Every spelling of the flag: public-routes.test.js.) */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeShareUrl, encodeShareUrl } from '@natal/contract';
import { savedBondContext } from '../app/src/lib/store.js';

const ORIGIN = 'https://natal.unforced.dev';

test('a private bond link does not say how the two are related; older links that do still open', () => {
  const refs = { refA: 'p_aaaaaaaaaaaa', refB: 'p_bbbbbbbbbbbb' };
  const url = encodeShareUrl({ route: 'bond', ...refs, private: true, context: 'romantic' });
  assert.equal(url, `${ORIGIN}/bond?a.p=p_aaaaaaaaaaaa&b.p=p_bbbbbbbbbbbb&private=1`);
  assert.equal(decodeShareUrl(url).context, null, 'not said, rather than "friend"');
  assert.equal(decodeShareUrl(`${url}&ctx=family`).context, 'family');

  const me = { isSelf: true, relationship: 'self' };
  assert.equal(savedBondContext(me, { relationship: 'family' }), 'family', 'the opener\'s own record says it');
  assert.equal(savedBondContext({ relationship: 'partner' }, me), 'romantic');
  assert.equal(savedBondContext({ relationship: 'family' }, { relationship: 'romantic' }), 'friend', 'both are related to me, not to each other');
});
