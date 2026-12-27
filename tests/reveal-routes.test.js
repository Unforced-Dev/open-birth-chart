// Which view a first visit opens, per host, and the /places alias on the Worker.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ALL_CHART_TABS, defaultSystemForHost, systemByPath, isChartRoute } from '../app/src/lib/systems.js';
import { getLastSystem, setLastSystem } from '../app/src/lib/store.js';
import { defaultHandler } from '../worker/handler.js';

test('All Systems is the first tab and the default view; only openhumandesign.com opens Human Design', () => {
  assert.deepEqual(ALL_CHART_TABS.map((t) => t.slug), ['compare', 'astrology', 'human-design', 'gene-keys', 'astrocartography', 'vedic']);
  for (const host of ['natal.unforced.dev', 'localhost', 'staging.openhumandesign.com', 'constructor', '', undefined]) {
    assert.equal(defaultSystemForHost(host), 'compare', String(host));
  }
  for (const host of ['openhumandesign.com', 'www.openhumandesign.com']) assert.equal(defaultSystemForHost(host), 'human-design');
});

test('the last view: a stored system is kept, All Systems can be stored, nonsense falls back to the default', () => {
  const kept = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const data = new Map();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, v) }
  });
  try {
    assert.equal(getLastSystem(), 'compare');
    setLastSystem('vedic');
    assert.equal(getLastSystem(), 'vedic');
    setLastSystem('compare');
    assert.equal(getLastSystem(), 'compare');
    data.set('obc_last_system_v1', 'nonsense');
    assert.equal(getLastSystem(), 'compare');
  } finally {
    if (kept) Object.defineProperty(globalThis, 'localStorage', kept);
    else delete globalThis.localStorage;
  }
});

test('/places is another name for /astrocartography, in the app and on the Worker', async () => {
  assert.equal(systemByPath('/places').slug, 'astrocartography');
  assert.ok(isChartRoute('/places'));
  const qs = 'd=1985-12-21&t=10:15&tz=1&lat=69.6492&lon=18.9553';
  const res = await defaultHandler.fetch(new Request(`https://natal.unforced.dev/places?${qs}`), {});
  assert.equal(res.status, 301);
  assert.equal(res.headers.get('location'), `https://natal.unforced.dev/astrocartography?${qs}`);
});
