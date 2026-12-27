/** Public pages and images: unknown slugs, private links, cache headers and edge-cache keys. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultHandler } from '../worker/handler.js';
import { decodeShareUrl } from '@natal/contract';

const ORIGIN = 'https://natal.unforced.dev';
const env = { STAGING: 'false', NOW: '2026-12-21T12:00:00Z' };
const get = (path, init, e = env) => defaultHandler.fetch(new Request(`${ORIGIN}${path}`, init), e);
const BIRTH = 'd=1991-05-18&t=04:20&n=Secret%20Name&tz=-6&lat=39.7392&lon=-104.9903&place=Denver';
const LEAK = /1991-05-18|Secret|39\.7392|104\.9903|04:20|Denver/;

async function withEdgeCache(run) {
  const before = globalThis.caches;
  const store = new Map();
  const log = { hits: 0, keys: [] };
  globalThis.caches = { default: {
    async match(req) { const r = store.get(req.url); if (r) log.hits++; return r?.clone(); },
    async put(req, res) { log.keys.push(req.url); store.set(req.url, res); }
  } };
  try { return await run(store, log); } finally { globalThis.caches = before; }
}

test('prototype keys are unknown slugs, not pages', async () => {
  for (const ns of ['celebrity', 'type', 'center', 'circuit', 'channel', 'profile', 'gate']) {
    for (const slug of ['constructor', 'toString', '__proto__', 'valueof', 'hasOwnProperty']) {
      assert.equal((await get(`/${ns}/${slug}`)).status, 404, `/${ns}/${slug}`);
    }
  }
});

test('/gate/01 goes to the one canonical page', async () => {
  const res = await get('/gate/01');
  assert.equal(res.status, 301);
  assert.equal(res.headers.get('location'), `${ORIGIN}/gate/1`);
  assert.equal((await get('/gate/00')).status, 404);
  assert.equal((await get('/gate/10')).status, 200);
});

test('private links are never stored, on share pages and the /hexagrams redirect too', async () => {
  for (const path of ['/hexagrams', '/chart', '/timing', '/bond', '/', '/human-design', '/chart.json', '/chart.svg', '/og/chart.svg', '/api/timing.ics']) {
    const res = await get(`${path}?private=1&${BIRTH}`);
    assert.equal(res.headers.get('cache-control'), 'private, no-store', path);
  }
  const redirect = await get(`/hexagrams?private=1&${BIRTH}`);
  assert.equal(redirect.status, 301);
  assert.match(redirect.headers.get('location'), /^https:\/\/natal\.unforced\.dev\/gene-keys\?private=1&/);
});

test('`private` in any case, with any value but 0 or false, makes the link private', async () => {
  for (const flag of ['private=true', 'private=TRUE', 'private=0&private=1', 'private=1&private=0', 'private=&private=true',
    'private', 'private=yes', 'private=on', 'Private=1', 'PRIVATE=TRUE', 'private=0&Private=on', 'private=%E0%A4%A']) {
    assert.equal(decodeShareUrl(`/chart?${flag}&${BIRTH}`).private, true, flag);
    assert.equal(decodeShareUrl(`/chart?${flag}&${BIRTH}`).person, null, flag);
    for (const path of ['/chart', '/chart.json', '/chart.md', '/timing.md', '/chart.svg', '/og/chart.svg', '/api/timing.ics', '/api/v1/chart']) {
      const res = await get(`${path}?${flag}&${BIRTH}`);
      assert.equal(res.status, 200, `${path}?${flag}`);
      assert.match(res.headers.get('cache-control'), /^private, no-store$/, `${path}?${flag}`);
      assert.doesNotMatch(`${[...res.headers].flat().join(' ')} ${await res.text()}`, LEAK, `${path}?${flag}`);
    }
  }
  for (const flag of ['private=0', 'private=false', 'Private=FALSE']) {
    assert.match((await get(`/chart.json?${flag}&${BIRTH}`)).headers.get('cache-control'), /^public/, flag);
  }
});

test('emitted links use the site origin, not a spoofed Host', async () => {
  const spoof = (path) => defaultHandler.fetch(new Request(`https://evil.example${path}`), env);
  for (const path of ['/chart', '/bond', '/human-design', '/chart.json', '/chart.md', '/og/chart.svg', '/api/timing.ics']) {
    const qs = path === '/bond' ? 'a.d=1991-05-18&b.d=1991-09-14' : BIRTH;
    const res = await spoof(`${path}?${qs}`);
    assert.equal(res.status, 200, path);
    assert.doesNotMatch(`${[...res.headers].flat().join(' ')} ${await res.text()}`, /evil\.example/, path);
  }
  assert.match((await spoof('/hexagrams?d=1991-05-18')).headers.get('location'), /^https:\/\/natal\.unforced\.dev\/gene-keys/);
});

test('/chart.svg is cached for a day, and an old edge copy is not reused', async () => {
  await withEdgeCache(async (store, log) => {
    // What the previous release stored, for a year, under the plain URL.
    store.set(`${ORIGIN}/chart.svg?${BIRTH}`, new Response('stale drawing'));
    const res = await get(`/chart.svg?${BIRTH}`);
    assert.equal(res.headers.get('cache-control'), 'public, max-age=86400, stale-while-revalidate=604800');
    assert.match(await res.text(), /^<svg/);
    await get(`/chart.svg?${BIRTH}`);
    assert.equal(log.hits, 1);
  });
});

test('reference pages answer from the edge cache without rendering, under a versioned key', async () => {
  await withEdgeCache(async (store, log) => {
    assert.match(await (await get('/gate/7')).text(), /Gate 7/);
    assert.equal(log.keys.length, 1);
    assert.notEqual(log.keys[0], `${ORIGIN}/gate/7`, 'the key carries a version');
    // Replace the stored copy: getting it back proves the second request used it.
    store.set(log.keys[0], new Response('from the edge', { headers: { 'content-type': 'text/html' } }));
    assert.equal(await (await get('/gate/7')).text(), 'from the edge');
    // A path only the cache knows is served before rendering is even attempted.
    const unknown = log.keys[0].replace('/gate/7', '/gate/99');
    store.set(unknown, new Response('cached first'));
    assert.equal(await (await get('/gate/99')).text(), 'cached first');
    store.delete(unknown);
    assert.equal((await get('/gate/99')).status, 404);
    assert.equal(log.keys.length, 1, 'a 404 is not stored');
  });
});

test('robots.txt points at the sitemap when the site may be indexed', async () => {
  assert.equal(await (await get('/robots.txt')).text(), `User-agent: *\nAllow: /\nSitemap: ${ORIGIN}/sitemap.xml\n`);
  assert.equal(await (await get('/robots.txt', {}, { STAGING: 'true' })).text(), 'User-agent: *\nDisallow: /\n');
});
