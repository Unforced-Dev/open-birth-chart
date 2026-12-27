/**
 * Export routes, agent discovery, private redaction, labels=true 400 rejection,
 * caching/rate-limiting, and OG preview SVG tests.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import {
  assertNeutral,
  assertNeutralText,
  carriesBirthDetails
} from '@natal/contract';
import { defaultHandler } from '../worker/handler.js';
import { withSecurityHeaders } from '../worker/security.js';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const FIXED_NOW = '2026-12-16T12:00:00.000Z';

const run = async (request, env) =>
  withSecurityHeaders(await defaultHandler.fetch(request, env), env);

function makeLocalD1() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  const migDir = join(ROOT, 'migrations');
  for (const f of readdirSync(migDir).filter((n) => n.endsWith('.sql')).sort()) {
    db.exec(readFileSync(join(migDir, f), 'utf8'));
  }
  return {
    raw: db,
    prepare(sql) {
      const stmt = db.prepare(sql);
      return {
        async first() { return stmt.get() ?? null; },
        bind(...params) {
          return {
            async first() { return stmt.get(...params) ?? null; },
            async all() { return { results: stmt.all(...params) }; },
            async run() { return stmt.run(...params); }
          };
        }
      };
    }
  };
}

const CHART_QS = 'd=1990-06-15&t=14:30&tz=-6&n=Ada&place=Boulder&lat=40.015&lon=-105.2705&iana=America/Denver';
const BOND_QS = 'a.d=1990-06-15&a.t=14:30&a.tz=-6&a.n=Ada&b.d=1992-03-22&b.tu=1&b.tz=0&b.n=Sam&ctx=cofounder';

test('all 6 zero-auth export routes return valid natal.calc/1 JSON & Markdown with Link headers and pass assertNeutral', async () => {
  const env = { STAGING: 'true', NOW: FIXED_NOW };

  // 1 & 2: /chart.json and /chart.md
  const chartJsonRes = await run(new Request(`https://natal.unforced.dev/chart.json?${CHART_QS}`), env);
  assert.equal(chartJsonRes.status, 200);
  assert.match(chartJsonRes.headers.get('content-type'), /^application\/json/);
  assert.match(chartJsonRes.headers.get('link') || '', /rel="alternate"; type="application\/json"/);
  assert.match(chartJsonRes.headers.get('link') || '', /rel="alternate"; type="text\/markdown"/);
  const chartEnv = await chartJsonRes.json();
  assert.equal(chartEnv.contract, 'natal.calc/1');
  assert.equal(chartEnv.kind, 'profile');
  assert.equal(chartEnv.asOf, '2026-12-16');
  assertNeutral(chartEnv);

  const chartMdRes = await run(new Request(`https://natal.unforced.dev/chart.md?${CHART_QS}`), env);
  assert.equal(chartMdRes.status, 200);
  assert.match(chartMdRes.headers.get('content-type'), /^text\/markdown/);
  const chartMd = await chartMdRes.text();
  assert.match(chartMd, new RegExp(chartEnv.id));
  assertNeutralText(chartMd, { mask: ['Ada', 'Boulder'] });

  // 3 & 4: /timing.json and /timing.md
  const timingJsonRes = await run(
    new Request(`https://natal.unforced.dev/timing.json?${CHART_QS}&from=2026-11-01&to=2027-02-01`),
    env
  );
  assert.equal(timingJsonRes.status, 200);
  const timingEnv = await timingJsonRes.json();
  assert.equal(timingEnv.kind, 'timing');
  assert.equal(timingEnv.data.range.from, '2026-11-01');
  assert.equal(timingEnv.data.range.to, '2027-02-01');
  assertNeutral(timingEnv);

  const timingMdRes = await run(
    new Request(`https://natal.unforced.dev/timing.md?${CHART_QS}&from=2026-11-01&to=2027-02-01`),
    env
  );
  assert.equal(timingMdRes.status, 200);
  const timingMd = await timingMdRes.text();
  assert.match(timingMd, new RegExp(timingEnv.id));
  assertNeutralText(timingMd, { mask: ['Ada', 'Boulder'] });

  // 5 & 6: /bond.json and /bond.md (never returns Personal timeline on zero-auth!)
  const bondJsonRes = await run(new Request(`https://natal.unforced.dev/bond.json?${BOND_QS}`), env);
  assert.equal(bondJsonRes.status, 200);
  const bondEnv = await bondJsonRes.json();
  assert.equal(bondEnv.kind, 'bond');
  assert.equal(bondEnv.data.context, 'cofounder');
  assert.equal(bondEnv.data.timeline, undefined);
  assert.equal(bondEnv.data.entitlement.timeline, false);
  assertNeutral(bondEnv);

  const bondMdRes = await run(new Request(`https://natal.unforced.dev/bond.md?${BOND_QS}`), env);
  assert.equal(bondMdRes.status, 200);
  const bondMd = await bondMdRes.text();
  assert.match(bondMd, new RegExp(bondEnv.id));
  assertNeutralText(bondMd, { mask: ['Ada', 'Sam'] });
});

test('HTML share routes inject <link rel="alternate"> tags and Link HTTP header for <= 2-fetch discovery', async () => {
  const env = {
    STAGING: 'true',
    ASSETS: {
      async fetch() {
        return new Response('<!doctype html><html><head><title>Natal</title></head><body>SPA</body></html>', {
          headers: { 'content-type': 'text/html; charset=utf-8' }
        });
      }
    }
  };

  for (const route of ['chart', 'timing', 'bond']) {
    const qs = route === 'bond' ? BOND_QS : CHART_QS;
    const res = await run(new Request(`https://natal.unforced.dev/${route}?${qs}`), env);
    assert.equal(res.status, 200);
    const link = res.headers.get('link') || '';
    assert.match(link, new RegExp(`/${route}\\.json\\?`));
    assert.match(link, /rel="alternate"; type="application\/json"/);
    assert.match(link, new RegExp(`/${route}\\.md\\?`));
    assert.match(link, /rel="alternate"; type="text\/markdown"/);

    const html = await res.text();
    assert.match(html, new RegExp(`<link rel="alternate" type="application/json" href="https://natal\\.unforced\\.dev/${route}\\.json\\?`));
    assert.match(html, new RegExp(`<link rel="alternate" type="text/markdown" href="https://natal\\.unforced\\.dev/${route}\\.md\\?`));
    if (route === 'chart') {
      assert.match(html, /<meta property="og:image" content="https:\/\/natal\.unforced\.dev\/og\/chart\.svg\?/);
    }
  }
});

test('private=1 strips every birth detail from JSON, Markdown, links, and /og/chart.svg', async () => {
  const env = { STAGING: 'true', NOW: FIXED_NOW };

  const jsonRes = await run(new Request(`https://natal.unforced.dev/chart.json?${CHART_QS}&private=1`), env);
  assert.equal(jsonRes.status, 200);
  const jsonText = await jsonRes.text();
  const envelope = JSON.parse(jsonText);

  assert.equal(envelope.subject.birth, undefined);
  assert.equal(envelope.subject.name, undefined);
  assert.equal(carriesBirthDetails(envelope.links.human), false);
  assert.equal(carriesBirthDetails(envelope.links.json), false);
  assert.equal(carriesBirthDetails(envelope.links.md), false);
  assert.doesNotMatch(jsonText, /1990-06-15|14:30|Boulder|40\.015|-105\.2705|America\/Denver|\bAda\b/);

  const mdRes = await run(new Request(`https://natal.unforced.dev/chart.md?${CHART_QS}&private=1`), env);
  assert.equal(mdRes.status, 200);
  const mdText = await mdRes.text();
  assert.doesNotMatch(mdText, /1990-06-15|14:30|Boulder|40\.015|-105\.2705|America\/Denver|\bAda\b/);

  const ogRes = await run(new Request(`https://natal.unforced.dev/og/chart.svg?${CHART_QS}&private=1`), env);
  assert.equal(ogRes.status, 200);
  assert.match(ogRes.headers.get('content-type'), /^image\/svg\+xml/);
  const svg = await ogRes.text();
  assert.match(svg, /^<\?xml[\s\S]*<svg[\s\S]*<\/svg>$/);
  assert.doesNotMatch(svg, /1990-06-15|14:30|Boulder|40\.015|-105\.2705|America\/Denver|\bAda\b/);
  assertNeutralText(svg);
});

test('labels=true is rejected with HTTP 400 everywhere, and removing it succeeds', async () => {
  const env = { STAGING: 'true', NOW: FIXED_NOW };
  const paths = [
    `/chart.json?${CHART_QS}`,
    `/chart.md?${CHART_QS}`,
    `/timing.json?${CHART_QS}`,
    `/timing.md?${CHART_QS}`,
    `/bond.json?${BOND_QS}`,
    `/bond.md?${BOND_QS}`,
    `/og/chart.svg?${CHART_QS}`
  ];

  for (const p of paths) {
    // Break: add labels=true → must fail with 400
    const bad = await run(new Request(`https://natal.unforced.dev${p}&labels=true`), env);
    assert.equal(bad.status, 400, `Expected 400 for labels=true on ${p}`);
    const body = await bad.json();
    assert.equal(body.error, 'labels_not_supported');

    // Also reject geneKeysLabels=true
    const bad2 = await run(new Request(`https://natal.unforced.dev${p}&geneKeysLabels=true`), env);
    assert.equal(bad2.status, 400, `Expected 400 for geneKeysLabels=true on ${p}`);
  }

  // Restore: without labels=true → succeeds 200
  const ok = await run(new Request(`https://natal.unforced.dev/chart.json?${CHART_QS}`), env);
  assert.equal(ok.status, 200);
});

test('/og/chart.svg escapes XSS in names and renders generic preview without birth data', async () => {
  const env = { STAGING: 'true', NOW: FIXED_NOW };

  const xssRes = await run(
    new Request(`https://natal.unforced.dev/og/chart.svg?d=1990-06-15&t=14:30&tz=-6&n=${encodeURIComponent('<script>alert(1)</script>')}`),
    env
  );
  assert.equal(xssRes.status, 200);
  const svg = await xssRes.text();
  assert.doesNotMatch(svg, /<script>/i);
  assert.match(svg, /&lt;script&gt;/);

  const genericRes = await run(new Request('https://natal.unforced.dev/og/chart.svg?private=1'), env);
  assert.equal(genericRes.status, 200);
  const genericSvg = await genericRes.text();
  assert.match(genericSvg, /Private Natal Chart/);
  assertNeutralText(genericSvg);
});

test('export route enforces 60 req/min rate limit in D1', async () => {
  const db = makeLocalD1();
  const env = { DB: db, STAGING: 'true' };

  const url = `https://natal.unforced.dev/chart.json?${CHART_QS}`;
  const req = () => new Request(url, { headers: { 'cf-connecting-ip': '203.0.113.42' } });

  const first = await run(req(), env);
  assert.equal(first.status, 200);

  // Simulate hitting 60 requests in current minute
  db.raw.prepare('UPDATE "rateLimit" SET "count" = 60, "lastRequest" = ? WHERE "key" = ?')
    .run(Date.now(), 'calc:203.0.113.42');

  const blocked = await run(req(), env);
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers.get('retry-after')) >= 1);

  db.raw.close();
});

test('exports never read or write KV: no birth data in key names, no stale answer after an engine change', async () => {
  const touched = [];
  const CALC_CACHE = {
    async get(k) { touched.push(k); return 'stale answer'; },
    async put(k) { touched.push(k); }
  };
  for (const path of ['/chart.json', '/chart.md', '/timing.json']) {
    const res = await run(new Request(`https://natal.unforced.dev${path}?${CHART_QS}`), { CALC_CACHE, STAGING: 'true' });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'public, max-age=3600', 'the browser hour stays');
    assert.notEqual(await res.text(), 'stale answer');
  }
  assert.deepEqual(touched, []);
});

test('single-system and compare share routes render system-aware <title>, OG tags, chart alternates, privacy redaction, and neutrality', async () => {
  const env = {
    STAGING: 'true',
    NOW: FIXED_NOW,
    ASSETS: {
      async fetch() {
        return new Response('<!doctype html><html><head><title>Open Birth Chart</title></head><body>SPA</body></html>', {
          headers: { 'content-type': 'text/html; charset=utf-8' }
        });
      }
    }
  };

  const ingridQs = 'd=1985-12-21&t=10:15&tz=1&n=Ingrid&place=Tromso&lat=69.6492&lon=18.9553&iana=Europe/Oslo';
  const expectedRoutes = [
    ['human-design', 'Human Design'],
    ['astrology', 'Astrology'],
    ['vedic', 'Vedic'],
    ['astrocartography', 'Astrocartography'],
    ['gene-keys', 'Gene Keys'],
    ['compare', 'All Systems'],
    ['all-systems', 'All Systems']
  ];

  for (const [slug, label] of expectedRoutes) {
    const res = await run(new Request(`https://natal.unforced.dev/${slug}?${ingridQs}`), env);
    assert.equal(res.status, 200, `Expected 200 for /${slug}`);

    const link = res.headers.get('link') || '';
    assert.match(link, /\/chart\.json\?/, `/${slug} Link header must point to /chart.json`);
    assert.match(link, /\/chart\.md\?/, `/${slug} Link header must point to /chart.md`);
    assert.doesNotMatch(link, new RegExp(`/${slug}\\.json`), `/${slug} must not advertise non-existent /${slug}.json`);

    const html = await res.text();
    assert.match(html, new RegExp(`<title>Ingrid — ${label}</title>`));
    assert.match(html, new RegExp(`<meta property="og:title" content="Ingrid — ${label}">`));
    assert.match(html, /<meta property="og:type" content="website">/);
    assert.match(html, /<meta property="og:image" content="https:\/\/natal\.unforced\.dev\/og\/chart\.svg\?/);
    assert.match(html, /<link rel="alternate" type="application\/json" href="https:\/\/natal\.unforced\.dev\/chart\.json\?/);
    assert.match(html, /<link rel="alternate" type="text\/markdown" href="https:\/\/natal\.unforced\.dev\/chart\.md\?/);
    assertNeutralText(html, { mask: ['Ingrid', 'Tromso'] });
  }

  // /connections is the Connections page's name for /bond: it advertises the bond exports.
  const conn = await run(new Request(`https://natal.unforced.dev/connections?a.d=1990-06-15&b.d=1988-11-04`), env);
  assert.equal(conn.status, 200);
  assert.match(conn.headers.get('link') || '', /\/bond\.json\?/, '/connections Link header must point to /bond.json');

  // private=1 redacts name and birth params and omits broken .json/.md alternates on single-system routes
  for (const [slug, label] of [['human-design', 'Human Design'], ['astrocartography', 'Astrocartography']]) {
    const privRes = await run(new Request(`https://natal.unforced.dev/${slug}?${ingridQs}&private=1`), env);
    assert.equal(privRes.status, 200);
    const privLink = privRes.headers.get('link') || '';
    assert.doesNotMatch(privLink, /rel="alternate"/);
    assert.match(privLink, /\/llms\.txt>; rel="describedby"/);
    assert.doesNotMatch(privLink, /1985-12-21|Ingrid|Tromso/);

    const privHtml = await privRes.text();
    assert.doesNotMatch(privHtml, /rel="alternate"/);
    assert.match(privHtml, new RegExp(`<title>${label} — Open Birth Chart</title>`));
    assert.match(privHtml, new RegExp(`<meta property="og:title" content="${label} — Open Birth Chart">`));
    assert.match(privHtml, /<meta property="og:image" content="https:\/\/natal\.unforced\.dev\/og\/chart\.svg\?private=1">/);
    assert.doesNotMatch(privHtml, /1985-12-21|Ingrid|Tromso/);
    assertNeutralText(privHtml);
  }

  // XSS and $-pattern safety in ?n= on single-system route
  const xssRes = await run(
    new Request(`https://natal.unforced.dev/human-design?d=1990-06-15&n=${encodeURIComponent('<script>$&</script>')}`),
    env
  );
  assert.equal(xssRes.status, 200);
  const xssHtml = await xssRes.text();
  assert.doesNotMatch(xssHtml, /<script>/i);
  assert.match(xssHtml, /<title>&lt;script&gt;\$&amp;&lt;\/script&gt; — Human Design<\/title>/);
  assert.equal((xssHtml.match(/<title>/g) || []).length, 1);

  // Bidi overrides and zero-width characters do not reach the preview title
  const bidiRes = await run(new Request(`https://natal.unforced.dev/astrology?d=1990-06-15&n=${encodeURIComponent('\u202eAda\u200b')}`), env);
  assert.match(await bidiRes.text(), /<title>Ada — Astrology<\/title>/);
  const zwjRes = await run(new Request(`https://natal.unforced.dev/astrology?d=1990-06-15&n=${encodeURIComponent('👩\u200d💻 Sara')}`), env);
  assert.ok((await zwjRes.text()).includes('<title>👩\u200d💻 Sara — Astrology</title>'), 'ZWJ sequences stay intact');
  const sepRes = await run(new Request(`https://natal.unforced.dev/astrology?d=1990-06-15&n=${encodeURIComponent('Ada\u2028Lovelace')}`), env);
  assert.match(await sepRes.text(), /<title>Ada Lovelace — Astrology<\/title>/);
  const blankRes = await run(new Request(`https://natal.unforced.dev/astrology?d=1990-06-15&n=${encodeURIComponent('\u200d\ufeff\u3164\u115f\u1160')}`), env);
  assert.match(await blankRes.text(), /<title>Astrology — Open Birth Chart<\/title>/);

  // Legacy /hexagrams redirects cleanly to /gene-keys preserving query params
  const legacyGk = await run(new Request(`https://natal.unforced.dev/hexagrams?${ingridQs}`), env);
  assert.equal(legacyGk.status, 301);
  assert.equal(legacyGk.headers.get('location'), `https://natal.unforced.dev/gene-keys?${ingridQs}`);

  // labels=true rejected with 400 on single-system routes
  const badLabels = await run(new Request(`https://natal.unforced.dev/gene-keys?${ingridQs}&labels=true`), env);
  assert.equal(badLabels.status, 400);
  assert.equal((await badLabels.json()).error, 'labels_not_supported');
});
