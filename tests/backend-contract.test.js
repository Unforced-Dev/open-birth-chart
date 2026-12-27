/**
 * Backend contract integration tests: editorial parity, sync, MCP budget and privacy.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeD1 } from './helpers/d1.js';

import { selectCorpus } from '@natal/editorial/resolve';
import {
  buildEnvelope,
  buildBondEnvelope,
  renderMarkdown,
  renderPromptCard,
  timingOn,
  assertNeutral,
  assertNeutralText,
  utcOffsetFor
} from '@natal/contract';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:workers') {
      return { shortCircuit: true, url: 'data:text/javascript,export class WorkerEntrypoint {}' };
    }
    return nextResolve(specifier, context);
  }
});

const { default: worker } = await import('../worker/index.js');
const { defaultHandler } = await import('../worker/handler.js');
const { loadRawCorpus, loadContractCorpus } = await import('../worker/editorial.js');
const { handleSync } = await import('../worker/sync.js');
const { handleNotes } = await import('../worker/api.js');
const { executeTool } = await import('../worker/mcp.js');
const { validateMcpAudience, withSecurityHeaders } = await import('../worker/security.js');
const { resolvePlace, OFFLINE_CITY_COUNT, getOfflineCities } = await import('../worker/places.js');

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const FIXTURES = JSON.parse(readFileSync(join(ROOT, 'packages/contract/fixtures/births.json'), 'utf8')).births;
const FIXED_NOW = '2026-12-16T12:00:00.000Z';

const makeLocalD1 = () => makeD1({ users: ['u-1'] });

// ---------------------------------------------------------------------------
// 1. Shared Staging Editorial Gate
// ---------------------------------------------------------------------------

test('selectCorpus gates reviewed/draft strictly without mutating entry.status', async () => {
  const raw = await loadRawCorpus();
  const sampleId = 'cycle.neptune.square';
  assert.equal(raw.entries[sampleId].status, 'reviewed');

  const prod = selectCorpus(raw, { allowReviewed: false });
  assert.equal(prod.allowReviewed, false);
  assert.equal(prod.editorialStatus, 'approved-only');
  assert.equal(prod.counts.reviewed, 0);
  assert.equal(Object.keys(prod.entries).length, prod.counts.approved);
  assert.equal(prod.entries[sampleId], undefined);

  const staging = selectCorpus(raw, { allowReviewed: true });
  assert.equal(staging.allowReviewed, true);
  assert.equal(staging.editorialStatus, 'staging-reviewed');
  assert.equal(staging.counts.reviewed, 626);
  // Status must NEVER be mutated from 'reviewed' to 'approved'
  assert.equal(staging.entries[sampleId].status, 'reviewed');
  assert.equal(raw.entries[sampleId].status, 'reviewed');

  // Draft entries are ALWAYS excluded even when allowReviewed is true
  const withDraft = {
    version: 'editorial@test',
    license: 'CC-BY-4.0',
    entries: {
      a: { id: 'a', status: 'approved', headline: 'A' },
      r: { id: 'r', status: 'reviewed', headline: 'R' },
      d: { id: 'd', status: 'draft', headline: 'D' }
    }
  };
  const sDraft = selectCorpus(withDraft, { allowReviewed: true });
  assert.deepEqual(Object.keys(sDraft.entries).sort(), ['a', 'r']);
  assert.equal(sDraft.entries.r.status, 'reviewed');
});

test('STAGING unset / false resolves 0 reviewed entries across /chart.json, /chart.md, /bond.json, MCP get_profile & MCP get_bond', async () => {
  const tromsoQs = 'd=1985-12-21&t=10:15&tz=1&n=Ingrid&place=Tromso&lat=69.6492&lon=18.9553&iana=Europe/Oslo';
  const bondQs = 'a.d=1985-12-21&a.t=10:15&a.tz=1&a.n=Ingrid&b.d=1992-10-10&b.tc=approx&b.tw=09:00-12:00&b.tz=-6&b.n=Kit&ctx=cofounder';
  const tromsoBirth = { birthDate: '1985-12-21', birthTime: '10:15', lat: 69.6492, lon: 18.9553, iana: 'Europe/Oslo', utcOffset: 1 };
  const kitBirth = { birthDate: '1992-10-10', timeWindow: { start: '09:00', end: '12:00' }, lat: 39.7392, lon: -104.9903, iana: 'America/Denver', utcOffset: -6 };

  for (const stagingEnv of [{ NOW: FIXED_NOW }, { STAGING: 'false', NOW: FIXED_NOW }]) {
    // /chart.json
    const chartJson = await (await defaultHandler.fetch(new Request(`https://natal.unforced.dev/chart.json?${tromsoQs}&detail=standard`), stagingEnv)).json();
    assert.equal(chartJson.editorialStatus, 'approved-only');
    assert.deepEqual(chartJson.editorial, {});
    assert.equal(chartJson.data.chapters[0].resolved.length, 0);

    // /chart.md
    const chartMd = await (await defaultHandler.fetch(new Request(`https://natal.unforced.dev/chart.md?${tromsoQs}&detail=standard`), stagingEnv)).text();
    assert.match(chartMd, /We haven't written about this yet\./);
    assert.ok(!chartMd.includes('Neptune square natal Neptune'));

    // /bond.json
    const bondJson = await (await defaultHandler.fetch(new Request(`https://natal.unforced.dev/bond.json?${bondQs}&detail=standard`), stagingEnv)).json();
    assert.equal(bondJson.editorialStatus, 'approved-only');
    assert.deepEqual(bondJson.editorial, {});

    // MCP get_profile & get_bond
    const mcpCtx = { env: stagingEnv, userId: 'u-1', scopes: ['charts:read'], origin: 'https://natal.unforced.dev' };
    const mcpProf = JSON.parse((await executeTool('get_profile', { person: tromsoBirth, detail: 'summary' }, mcpCtx)).content[0].text);
    assert.equal(mcpProf.editorialStatus, 'approved-only');
    assert.equal(mcpProf.data.rightNow.resolved.length, 0);
    assert.equal(mcpProf.data.rightNow.editorial, undefined);

    const mcpBond = JSON.parse((await executeTool('get_bond', { a: tromsoBirth, b: kitBirth, context: 'cofounder', detail: 'standard' }, mcpCtx)).content[0].text);
    assert.equal(mcpBond.editorialStatus, 'approved-only');
    assert.deepEqual(mcpBond.editorial, {});
  }

  // Restore: STAGING='true' resolves reviewed prose consistently on ALL 5 surfaces
  const stagingOn = { STAGING: 'true', NOW: FIXED_NOW };
  const stgChartJson = await (await defaultHandler.fetch(new Request(`https://natal.unforced.dev/chart.json?${tromsoQs}&detail=standard`), stagingOn)).json();
  assert.equal(stgChartJson.editorialStatus, 'staging-reviewed');
  assert.ok(stgChartJson.data.chapters[0].resolved.includes('cycle.neptune.square'));
  assert.ok(stgChartJson.editorial['cycle.neptune.square']?.headline);

  const stgChartMd = await (await defaultHandler.fetch(new Request(`https://natal.unforced.dev/chart.md?${tromsoQs}&detail=standard`), stagingOn)).text();
  assert.ok(stgChartMd.includes(stgChartJson.editorial['cycle.neptune.square'].headline));

  const stgBondJson = await (await defaultHandler.fetch(new Request(`https://natal.unforced.dev/bond.json?${bondQs}&detail=standard`), stagingOn)).json();
  assert.equal(stgBondJson.editorialStatus, 'staging-reviewed');
  assert.ok(Object.keys(stgBondJson.editorial).length > 0);

  const mcpCtxStg = { env: stagingOn, userId: 'u-1', scopes: ['charts:read'], origin: 'https://natal.unforced.dev' };
  const stgMcpProf = JSON.parse((await executeTool('get_profile', { person: tromsoBirth, detail: 'summary' }, mcpCtxStg)).content[0].text);
  assert.equal(stgMcpProf.editorialStatus, 'staging-reviewed');
  assert.equal(stgMcpProf.data.rightNow.editorial.headline, stgChartJson.editorial['cycle.neptune.square'].headline);

  const stgMcpBond = JSON.parse((await executeTool('get_bond', { a: tromsoBirth, b: kitBirth, context: 'cofounder', detail: 'standard' }, mcpCtxStg)).content[0].text);
  assert.equal(stgMcpBond.editorialStatus, 'staging-reviewed');
  assert.ok(Object.keys(stgMcpBond.editorial).length > 0);
});

test('Worker injects <meta name="natal-staging">, <meta name="natal-reviewed-notes"> and <meta name="natal-open-beta"> on SPA HTML; corpus.js has no hostname check', async () => {
  const shell = '<!doctype html><html><head><title>Natal</title></head><body>SPA</body></html>';
  const assets = {
    async fetch(req) {
      const p = new URL(req.url).pathname;
      if (p.endsWith('.js')) return new Response('console.log(1)', { headers: { 'content-type': 'application/javascript' } });
      return new Response(shell, { headers: { 'content-type': 'text/html; charset=utf-8' } });
    }
  };

  for (const path of ['/', '/chart?d=1990-06-15', '/people', '/settings']) {
    const prodHtml = await (await defaultHandler.fetch(new Request(`https://natal.unforced.dev${path}`), { ASSETS: assets, STAGING: 'false', PERSONAL_OPEN_BETA: 'false' })).text();
    assert.match(prodHtml, /<meta name="natal-staging" content="false">/);
    assert.match(prodHtml, /<meta name="natal-reviewed-notes" content="false">/);
    assert.match(prodHtml, /<meta name="natal-open-beta" content="false">/);

    const stgHtml = await (await defaultHandler.fetch(new Request(`https://natal.unforced.dev${path}`), { ASSETS: assets, STAGING: 'true', PERSONAL_OPEN_BETA: 'true' })).text();
    assert.match(stgHtml, /<meta name="natal-staging" content="true">/);
    assert.match(stgHtml, /<meta name="natal-reviewed-notes" content="true">/);
    assert.match(stgHtml, /<meta name="natal-open-beta" content="true">/);
  }

  // Non-HTML assets are not modified
  const jsRes = await defaultHandler.fetch(new Request('https://natal.unforced.dev/app.js'), { ASSETS: assets, STAGING: 'true' });
  assert.equal(await jsRes.text(), 'console.log(1)');

  // app/src/lib/corpus.js must NEVER decide staging from location.hostname
  const corpusSrc = readFileSync(join(ROOT, 'app/src/lib/corpus.js'), 'utf8');
  assert.doesNotMatch(corpusSrc, /STAGING_HOSTS|location\.hostname/);
  assert.match(corpusSrc, /natal-reviewed-notes/);
  assert.match(corpusSrc, /selectCorpus/);
});

// ---------------------------------------------------------------------------
// 2. Quiet Sky natalInsightRef, Sidereal Compare on Profile, Chapter Card Margin
// ---------------------------------------------------------------------------

test('Quiet Sky populates natalInsightRef and resolves its editorial entry; timingOn preserves it', async () => {
  const corpus = await loadContractCorpus({ STAGING: 'true' });
  const quietFx = FIXTURES.find((f) => f.id === 'exact-nyc');
  const prof = buildEnvelope({ kind: 'profile', person: quietFx.person, now: FIXED_NOW, detail: 'standard', corpus });
  assert.equal(prof.data.rightNow.quietSky, true);
  assert.equal(prof.data.rightNow.natalInsight, 'natal.hd.type');
  assert.deepEqual(prof.data.natalInsightRef, { factId: 'natal.hd.type', editorialId: prof.data.natalInsightRef.editorialId });
  assert.match(prof.data.natalInsightRef.editorialId, /^natal\.hd\.type\./);
  assert.deepEqual(prof.data.rightNow.natalInsightRef, prof.data.natalInsightRef);
  assert.ok(prof.editorial[prof.data.natalInsightRef.editorialId]?.headline, 'Quiet Sky profile must resolve Lead Natal Insight entry');

  const timing = buildEnvelope({ kind: 'timing', person: quietFx.person, now: FIXED_NOW, detail: 'standard', corpus });
  assert.deepEqual(timing.data.natalInsightRef, prof.data.natalInsightRef);
  assert.ok(timing.editorial[timing.data.natalInsightRef.editorialId]?.headline);

  // timingOn preserves natalInsightRef when moving to another Quiet Sky day
  const moved = timingOn(timing.data, '2026-12-17');
  if (moved.rightNow.quietSky) {
    assert.deepEqual(moved.rightNow.natalInsightRef, timing.data.natalInsightRef);
  }

  // A timing envelope on a busy day still carries the entry, for when timingOn() lands on a quiet day.
  const busy = FIXTURES.map((f) => buildEnvelope({ kind: 'timing', person: f.person, now: FIXED_NOW, detail: 'standard', corpus }))
    .find((e) => !e.data.rightNow.quietSky && e.data.natalInsightRef?.editorialId);
  assert.ok(busy, 'a fixture with a busy Right Now');
  assert.ok(busy.editorial[busy.data.natalInsightRef.editorialId]?.headline);
});

test('Sidereal HD comparison on profile envelopes gets distinct id and renders in .md', async () => {
  const env = { STAGING: 'true' };
  const baseQs = 'd=1985-12-21&t=10:15&tz=1&n=Ingrid&lat=69.6492&lon=18.9553&iana=Europe/Oslo';

  const tropJson = await (await defaultHandler.fetch(new Request(`https://natal.unforced.dev/chart.json?${baseQs}`), env)).json();
  const lahiriJson = await (await defaultHandler.fetch(new Request(`https://natal.unforced.dev/chart.json?${baseQs}&frame=lahiri`), env)).json();
  const trueSidJson = await (await defaultHandler.fetch(new Request(`https://natal.unforced.dev/chart.json?${baseQs}&frame=true-sidereal-midpoint`), env)).json();

  assert.equal(tropJson.data.compare, undefined);
  assert.ok(lahiriJson.data.compare);
  assert.equal(lahiriJson.data.compare.frame.ayanamsa, 'lahiri');
  assert.equal(lahiriJson.frames.hd.zodiac, 'tropical');
  assert.equal(lahiriJson.frames.hdCompare.ayanamsa, 'lahiri');
  assert.equal(trueSidJson.data.compare.frame.ayanamsa, 'true-sidereal-midpoint');

  assert.equal(new Set([tropJson.id, lahiriJson.id, trueSidJson.id]).size, 3);

  // Markdown renders Sidereal HD Comparison section naming the ayanamsa
  const lahiriMd = await (await defaultHandler.fetch(new Request(`https://natal.unforced.dev/chart.md?${baseQs}&frame=lahiri`), env)).text();
  assert.match(lahiriMd, /Sidereal HD Comparison/i);
  assert.match(lahiriMd, /Comparison frame:/i);
  assert.match(lahiriMd, /Lahiri/i);
  assertNeutralText(lahiriMd, { mask: ['Ingrid'] });
});

test('chapter prompt cards stay comfortably under 390 tokens @ 4ch/tok across fixtures with staging corpus', async () => {
  const corpus = await loadContractCorpus({ STAGING: 'true' });
  let maxTokens4 = 0;
  for (const fx of FIXTURES) {
    const prof = buildEnvelope({ kind: 'profile', person: fx.person, now: fx.now, detail: 'standard', corpus });
    const card = renderPromptCard(prof, { task: 'chapter' });
    const tok4 = Math.ceil(card.length / 4);
    if (tok4 > maxTokens4) maxTokens4 = tok4;
    assert.ok(tok4 < 390, `${fx.id} chapter card was ${tok4} tokens (>= 390)`);
  }
  assert.ok(maxTokens4 > 0 && maxTokens4 < 390);
});

// ---------------------------------------------------------------------------
// 3. Compact MCP Summary Responses & Token Budget
// ---------------------------------------------------------------------------

test('MCP get_profile(summary) + get_chord(sun, summary) < 1,600 tok @ 4ch/tok AND < 1,900 tok @ 3.2ch/tok with exact id parity', async () => {
  const env = { STAGING: 'true', NOW: FIXED_NOW };
  const ctx = { env, userId: 'u-1', scopes: ['charts:read'], origin: 'https://natal.unforced.dev' };
  const tromso = FIXTURES.find((f) => f.id === 'exact-tromso').person;
  const birthArg = {
    birthDate: tromso.date,
    birthTime: tromso.time.time,
    place: tromso.place,
    lat: tromso.lat,
    lon: tromso.lon,
    iana: tromso.iana
  };

  const profRes = await executeTool('get_profile', { person: birthArg, detail: 'summary' }, ctx);
  const chordRes = await executeTool('get_chord', { person: birthArg, body: 'sun', detail: 'summary' }, ctx);
  assert.ok(!profRes.isError && !chordRes.isError);

  const profText = profRes.content[0].text;
  const chordText = chordRes.content[0].text;
  // Compact serialization (no pretty-printed indentation)
  assert.ok(!profText.includes('\n  '), 'get_profile must serialize compactly');
  assert.ok(!chordText.includes('\n  '), 'get_chord must serialize compactly');

  const totalChars = profText.length + chordText.length;
  const tok4 = Math.ceil(totalChars / 4);
  const tok32 = Math.ceil(totalChars / 3.2);
  assert.ok(tok4 < 1600, `Expected < 1600 tokens @ 4ch/tok, got ${tok4} (${totalChars} chars)`);
  assert.ok(tok32 < 1900, `Expected < 1900 tokens @ 3.2ch/tok, got ${tok32} (${totalChars} chars)`);

  const profJson = JSON.parse(profText);
  const chordJson = JSON.parse(chordText);
  assert.equal(profJson.links, undefined);
  assert.equal(profJson.editorialStatus, 'staging-reviewed');
  assert.ok(profJson.uncertainty?.notes?.length > 0);
  assert.ok(profJson.data.rightNow.editorial?.headline);
  assert.ok(profJson.data.rules.length > 0);

  assert.equal(chordJson.profileId, profJson.id);
  assert.equal(chordJson.links, undefined);
  assert.equal(chordJson.frames, undefined);
  assert.equal(chordJson.data.notations.length, 5);
  assertNeutral(profJson);
  assertNeutral(chordJson);

  // Unknown tool error suggests ONLY permitted tools for caller's scopes
  const unknownRes = await executeTool('list_notes', {}, ctx);
  assert.equal(unknownRes.isError, true);
  assert.match(unknownRes.content[0].text, /get_profile/);
  assert.doesNotMatch(unknownRes.content[0].text, /read_notes|save_note|save_person/);
});

// ---------------------------------------------------------------------------
// 4. Backward-Compatible /api/sync obc_person_meta, Keyset Notes Paging (210 same-timestamp), UTF-8 bytes
// ---------------------------------------------------------------------------

test('/api/sync persists obc_person_meta, preserves it on legacy writes, enforces single is_self, and tombstones meta', async () => {
  const db = makeLocalD1();
  const env = { DB: db };
  const session = { user: { id: 'u-1', email: 'ingrid@example.test' } };
  const postSync = (payload) => handleSync(env, session, new Request('https://natal.unforced.dev/api/sync', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload)
  }));

  // 1. Sync self + approximate cofounder
  const t1 = '2026-12-16T10:00:00.000Z';
  const r1 = await (await postSync({
    since: '',
    changes: [
      {
        id: 'p-self-1', name: 'Ingrid', birthDate: '1985-12-21', birthTime: '10:15',
        time: { certainty: 'exact' }, relationship: 'self', isSelf: true, aiAccess: true, updatedAt: t1
      },
      {
        id: 'p-kit', name: 'Kit', birthDate: '1992-10-10', birthTime: '10:30',
        time: { certainty: 'approximate', windowStart: '09:00', windowEnd: '12:00' },
        relationship: 'cofounder', isSelf: false, aiAccess: true, updatedAt: t1
      }
    ]
  })).json();

  const kitWire = r1.changes.find((c) => c.id === 'p-kit');
  assert.equal(kitWire.timeUnknown, false, 'approximate must set people.time_unknown = 0');
  assert.deepEqual(kitWire.time, { certainty: 'approximate', windowStart: '09:00', windowEnd: '12:00' });
  assert.equal(kitWire.relationship, 'cofounder');
  assert.equal(kitWire.isSelf, false);

  const selfWire = r1.changes.find((c) => c.id === 'p-self-1');
  assert.equal(selfWire.isSelf, true);

  // 2. Legacy Open HD client omits time/relationship/isSelf while editing Kit's name:
  //    existing obc_person_meta window & relationship MUST NOT be wiped!
  const t2 = new Date(Date.now() + 10_000).toISOString();
  const r2 = await (await postSync({
    since: '',
    changes: [{
      id: 'p-kit', name: 'Kit Marlowe', birthDate: '1992-10-10', birthTime: '10:30',
      timeUnknown: false, aiAccess: true, updatedAt: t2
    }]
  })).json();
  const kitAfterLegacy = r2.changes.find((c) => c.id === 'p-kit');
  assert.equal(kitAfterLegacy.name, 'Kit Marlowe');
  assert.deepEqual(kitAfterLegacy.time, { certainty: 'approximate', windowStart: '09:00', windowEnd: '12:00' });
  assert.equal(kitAfterLegacy.relationship, 'cofounder');

  // 3. Enforce single is_self = 1 per user when a newer record sets isSelf: true
  const t3 = new Date(Date.now() + 20_000).toISOString();
  await postSync({
    since: '',
    changes: [{
      id: 'p-self-2', name: 'Ingrid Alt', birthDate: '1985-12-21', birthTime: '10:15',
      time: { certainty: 'exact' }, isSelf: true, updatedAt: t3
    }]
  });
  const selfRows = db.raw.prepare("SELECT person_id FROM obc_person_meta WHERE user_id = 'u-1' AND is_self = 1 AND deleted_at IS NULL").all();
  assert.deepEqual(selfRows.map((r) => r.person_id), ['p-self-2']);

  // 4. Tombstoning p-kit tombstones obc_person_meta too
  const t4 = new Date(Date.now() + 30_000).toISOString();
  await postSync({
    since: '',
    changes: [{ id: 'p-kit', deletedAt: t4, updatedAt: t4 }]
  });
  const kitMeta = db.raw.prepare("SELECT time_window_start, relationship, is_self, deleted_at FROM obc_person_meta WHERE user_id = 'u-1' AND person_id = 'p-kit'").get();
  assert.ok(kitMeta.deleted_at);
  assert.equal(kitMeta.time_window_start, null);
  assert.equal(kitMeta.relationship, null);
  assert.equal(kitMeta.is_self, 0);

  db.raw.close();
});

test('GET /api/notes composite keyset pagination pages all 210 same-timestamp notes with 0 duplicates and 0 drops', async () => {
  const db = makeLocalD1();
  const env = { DB: db, PERSONAL_OPEN_BETA: 'true', NOW: FIXED_NOW };
  const session = { user: { id: 'u-1' } };

  const sameTs = '2026-12-16T12:00:00.000Z';
  const ins = db.raw.prepare(`
    INSERT INTO obc_notes (user_id, id, body, author, ai_access, created_at, updated_at)
    VALUES ('u-1', ?, ?, 'person', 0, ?, ?)
  `);
  for (let i = 0; i < 210; i++) {
    ins.run(`note-${String(i).padStart(3, '0')}`, `Body ${i}`, sameTs, sameTs);
  }

  const collected = [];
  let cursor = null;
  let pages = 0;
  do {
    const qs = new URLSearchParams({ limit: '50' });
    if (cursor) qs.set('cursor', cursor);
    const res = await handleNotes(env, session, new Request(`https://natal.unforced.dev/api/v1/notes?${qs.toString()}`));
    assert.equal(res.status, 200);
    const data = await res.json();
    collected.push(...data.notes);
    pages++;
    if (data.hasMore) {
      assert.ok(data.nextCursor);
      cursor = data.nextCursor;
    } else {
      assert.equal(data.nextCursor, null);
      cursor = null;
    }
  } while (cursor);

  assert.equal(pages, 5);
  assert.equal(collected.length, 210);
  assert.equal(new Set(collected.map((n) => n.id)).size, 210);

  // Invalid cursor returns 400
  const badCursor = await handleNotes(env, session, new Request('https://natal.unforced.dev/api/notes?cursor=!!!bad!!!'));
  assert.equal(badCursor.status, 400);

  // UTF-8 byte length check in readJsonBody: 4000 4-byte emoji chars = 16,000 bytes > MAX_PREFS_BYTES*2 (8,192 bytes)
  const bigEmojiRes = await defaultHandler.fetch(
    new Request('https://natal.unforced.dev/api/v1/chart', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ person: { birthDate: '1990-06-15', name: '😀'.repeat(70_000) } })
    }),
    env
  );
  assert.equal(bigEmojiRes.status, 413);

  db.raw.close();
});

// ---------------------------------------------------------------------------
// 5. Privacy Link Header, includeSpectrum 400, Strict RFC 8707 & Offline Places
// ---------------------------------------------------------------------------

test('?private=1 HTTP Link header & HTML <link> omit broken .json/.md alternates and never echo raw birth params; includeSpectrum=true returns 400', async () => {
  const env = { STAGING: 'true', NOW: FIXED_NOW };
  const rawBirthQs = 'd=1992-10-10&n=Kit%20Marlowe&place=Denver&lat=39.7392&lon=-104.9903&iana=America/Denver&tc=approx&tw=09:00-12:00&private=1';

  for (const path of ['/chart', '/chart.json', '/chart.md']) {
    const res = await defaultHandler.fetch(new Request(`https://natal.unforced.dev${path}?${rawBirthQs}`), env);
    assert.equal(res.status, 200, path);
    const linkHeader = res.headers.get('link') || '';
    assert.doesNotMatch(linkHeader, /rel="alternate"/);
    assert.match(linkHeader, /\/llms\.txt>; rel="describedby"/);
    assert.doesNotMatch(linkHeader, /1992-10-10|Marlowe|Denver|39\.7392|-104\.9903|09:00/);
    if (path === '/chart') {
      const html = await res.text();
      assert.doesNotMatch(html, /rel="alternate"/);
      assert.doesNotMatch(html, /1992-10-10|Marlowe|Denver|39\.7392|-104\.9903/);
    }
  }

  // includeSpectrum=true rejected with HTTP 400 across exports, API, and places
  for (const url of [
    'https://natal.unforced.dev/chart.json?d=1990-06-15&includeSpectrum=true',
    'https://natal.unforced.dev/api/v1/chart?d=1990-06-15&includeSpectrum=true',
    'https://natal.unforced.dev/api/v1/places?q=Boulder&includeSpectrum=true'
  ]) {
    const res = await defaultHandler.fetch(new Request(url), env);
    assert.equal(res.status, 400, url);
    assert.equal((await res.json()).error, 'labels_not_supported');
  }
  const postSpec = await defaultHandler.fetch(new Request('https://natal.unforced.dev/api/v1/chart', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ person: { birthDate: '1990-06-15' }, includeSpectrum: true })
  }), env);
  assert.equal(postSpec.status, 400);
  assert.equal((await postSpec.json()).error, 'labels_not_supported');
});

test('Strict RFC 8707: validateMcpAudience rejects unbound tokens (401 + WWW-Authenticate) while bound /mcp passes', async () => {
  const req = new Request('https://natal.unforced.dev/mcp', { method: 'POST' });

  // Unbound token (no audience on token or props) -> MUST reject 401 + WWW-Authenticate
  const missingAud = validateMcpAudience(req, { userId: 'u-1', scope: ['charts:read'] }, null);
  assert.ok(missingAud);
  assert.equal(missingAud.status, 401);
  assert.match(missingAud.headers.get('www-authenticate') || '', /Bearer resource_metadata="https:\/\/natal\.unforced\.dev\/\.well-known\/oauth-protected-resource\/mcp"/);

  // Wrong audience -> 401
  const wrongAud = validateMcpAudience(req, { audience: 'https://other.example/mcp' }, null);
  assert.equal(wrongAud.status, 401);

  // Canonical bound audience -> allowed (null)
  const okAud = validateMcpAudience(req, { audience: 'https://natal.unforced.dev/mcp' }, 'https://natal.unforced.dev/mcp');
  assert.equal(okAud, null);
});

test('Offline Places table covers >= 300 cities with valid IANA zones and resolves regional disambiguation cities', async () => {
  assert.ok(OFFLINE_CITY_COUNT >= 300, `Expected >= 300 offline cities, got ${OFFLINE_CITY_COUNT}`);

  // Every single offline city must have a valid IANA timezone accepted by utcOffsetFor
  for (const city of getOfflineCities()) {
    const off = utcOffsetFor('2000-07-01', '12:00', city.iana);
    assert.ok(Number.isFinite(off), `Invalid IANA timezone ${city.iana} for ${city.label}`);
  }

  const cases = [
    ['London, Ontario', '1992-07-04', 'America/Toronto', -4],
    ['London ON', '1992-07-04', 'America/Toronto', -4],
    ['Cambridge, MA', '1990-06-15', 'America/New_York', -4],
    ['Paris, Texas', '1990-06-15', 'America/Chicago', -5],
    ['Portland, Maine', '1990-06-15', 'America/New_York', -4],
    ['Portland, Oregon', '1990-06-15', 'America/Los_Angeles', -7],
    ['Victoria, BC', '1990-06-15', 'America/Vancouver', -7],
    ['Hamilton, Ontario', '1990-06-15', 'America/Toronto', -4],
    ['Kingston, Ontario', '1990-06-15', 'America/Toronto', -4],
    ['San Jose, Costa Rica', '1990-06-15', 'America/Costa_Rica', -6],
    ['Springfield, Illinois', '1990-06-15', 'America/Chicago', -5],
    ['Aberdeen, South Dakota', '1990-06-15', 'America/Chicago', -5],
    ['Birmingham, Alabama', '1990-06-15', 'America/Chicago', -5],
    ['Athens, Georgia', '1990-06-15', 'America/New_York', -4],
    ['Alexandria, Virginia', '1990-06-15', 'America/New_York', -4],
    ['Rome, Georgia', '1990-06-15', 'America/New_York', -4],
    ['Melbourne, Florida', '1990-06-15', 'America/New_York', -4],
    ['Perth, Ontario', '1990-06-15', 'America/Toronto', -4],
    ['Fort Collins, Colorado', '1990-06-15', 'America/Denver', -6],
    ['Bozeman, Montana', '1990-06-15', 'America/Denver', -6],
    ['Sedona, Arizona', '1990-06-15', 'America/Phoenix', -7]
  ];
  for (const [query, date, expectedIana, expectedOffset] of cases) {
    const res = await resolvePlace(query, { date, time: '12:00' });
    assert.ok(res.candidates.length >= 1, `Expected candidate for "${query}"`);
    assert.equal(res.candidates[0].iana, expectedIana, `Wrong IANA for "${query}": ${res.candidates[0].label}`);
    assert.equal(res.candidates[0].utcOffset, expectedOffset, `Wrong offset for "${query}"`);
  }
});

// ---------------------------------------------------------------------------
// Additional backend contract regression checks
// ---------------------------------------------------------------------------

test('a grant made before /authorize bound an audience gets /mcp at /token (refresh), and then passes the strict guard', async () => {
  const { scopeTokenProps, mcpResource } = await import('../worker/security.js');
  const req = new Request('https://natal.unforced.dev/mcp', { method: 'POST' });
  const legacy = scopeTokenProps({ props: { userId: 'u-1', scope: ['charts:read'] }, requestedScope: ['charts:read'] });
  assert.equal(legacy.accessTokenProps.audience, mcpResource());
  assert.equal(validateMcpAudience(req, legacy.accessTokenProps, null), null);
  // An audience already on the grant is kept, so a wrong one is still caught.
  const wrong = scopeTokenProps({ props: { audience: 'https://natal.unforced.dev/' }, requestedScope: [] });
  assert.equal(wrong.accessTokenProps.audience, 'https://natal.unforced.dev/');
  assert.equal(validateMcpAudience(req, wrong.accessTokenProps, null).status, 401);
});

test('a conditional request for SPA HTML still gets the rewritten page with runtime meta, never a 500', async () => {
  const shell = '<!doctype html><html><head><title>Natal</title></head><body>SPA</body></html>';
  const assets = {
    async fetch(req) {
      // Like Workers Static Assets: a matching If-None-Match gets a bodiless 304.
      if (req.headers.get('if-none-match')) return new Response(null, { status: 304, headers: { 'content-type': 'text/html', etag: '"x"' } });
      return new Response(shell, { headers: { 'content-type': 'text/html; charset=utf-8', etag: '"x"' } });
    }
  };
  for (const path of ['/folio', '/chart?d=1990-06-15']) {
    const res = await defaultHandler.fetch(new Request(`https://natal.unforced.dev${path}`, {
      headers: { accept: 'text/html', 'if-none-match': '"x"', 'sec-fetch-mode': 'navigate' }
    }), { ASSETS: assets, STAGING: 'true' });
    assert.equal(res.status, 200, path);
    assert.match(await res.text(), /<meta name="natal-staging" content="true">/);
  }
});

test('/api/sync: an approximate time without a window is stored as unknown; an odd meta field never drops the edit', async () => {
  const db = makeLocalD1();
  const env = { DB: db };
  const session = { user: { id: 'u-1', email: 'ingrid@example.test' } };
  const postSync = async (changes) => (await handleSync(env, session, new Request('https://natal.unforced.dev/api/sync', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ since: '', changes })
  }))).json();

  const r1 = await postSync([{
    id: 'p-a', name: 'Ada', birthDate: '1990-01-01', birthTime: '12:00', timeUnknown: false,
    time: { certainty: 'approximate', windowStart: null, windowEnd: null }, updatedAt: FIXED_NOW
  }]);
  const ada = r1.changes.find((c) => c.id === 'p-a');
  assert.equal(ada.timeUnknown, true, 'people.time_unknown must be 1 so Open HD never shows a noon chart');
  assert.deepEqual(ada.time, { certainty: 'unknown' });

  const r2 = await postSync([{
    id: 'p-b', name: 'Bo', birthDate: '1991-02-02', birthTime: '08:00',
    time: { certainty: 'exact' }, relationship: 'colleague', isSelf: 'yes', updatedAt: FIXED_NOW
  }]);
  const bo = r2.changes.find((c) => c.id === 'p-b');
  assert.ok(bo, 'the person is saved even though relationship/isSelf are not valid');
  assert.equal(bo.name, 'Bo');
  assert.equal(bo.relationship, null);
  assert.equal(bo.isSelf, false);

  // Windows with seconds are read as HH:MM.
  const r3 = await postSync([{
    id: 'p-c', name: 'Cy', birthDate: '1992-03-03', birthTime: '10:30', timeUnknown: false,
    time: { certainty: 'approximate', windowStart: '09:00:00', windowEnd: '12:00:00.000' }, isSelf: false, updatedAt: FIXED_NOW
  }]);
  assert.deepEqual(r3.changes.find((c) => c.id === 'p-c').time, { certainty: 'approximate', windowStart: '09:00', windowEnd: '12:00' });

  // An unreadable `time` never writes meta: the stored window survives, with or without other
  // meta fields and even when the nominal time changes, and people.time_unknown agrees with it.
  const metaRow = (id) => db.raw.prepare("SELECT p.time_unknown, m.time_certainty, m.time_window_start FROM people p LEFT JOIN obc_person_meta m ON m.user_id = p.user_id AND m.person_id = p.id WHERE p.id = ?").get(id);
  let step = 0;
  for (const extra of [{ isSelf: false }, {}]) {
    const later = new Date(Date.now() + 3_600_000 * ++step).toISOString(); // newer than the server's stamp
    const r = await postSync([{
      id: 'p-c', name: `Cy ${step}`, birthDate: '1992-03-03', birthTime: step === 1 ? '10:30' : '11:00', timeUnknown: false,
      time: { certainty: 'approximate', windowStart: '9am', windowEnd: 'noon' }, ...extra, updatedAt: later
    }]);
    const cy = r.changes.find((c) => c.id === 'p-c');
    assert.equal(cy.name, `Cy ${step}`, 'the edit itself was applied');
    assert.deepEqual(cy.time, { certainty: 'approximate', windowStart: '09:00', windowEnd: '12:00' }, JSON.stringify(extra));
    assert.deepEqual({ ...metaRow('p-c') }, { time_unknown: 0, time_certainty: 'approximate', time_window_start: '09:00' });
  }

  // A stored unknown stays unknown in both tables when the time cannot be read.
  const unknownLater = new Date(Date.now() + 3_600_000 * 5).toISOString();
  await postSync([{ id: 'p-a', name: 'Ada 2', birthDate: '1990-01-01', birthTime: '12:00', timeUnknown: false,
    time: { certainty: 'approximate', windowStart: 'x', windowEnd: 'y' }, isSelf: false, updatedAt: unknownLater }]);
  assert.deepEqual({ ...metaRow('p-a') }, { time_unknown: 1, time_certainty: 'unknown', time_window_start: null });

  // A new person claimed approximate with an unreadable window is unknown, never a known time.
  const r4 = await postSync([{
    id: 'p-d', name: 'Di', birthDate: '1993-04-04', birthTime: '10:30', timeUnknown: false,
    time: { certainty: 'approximate', windowStart: '9am', windowEnd: 'noon' }, isSelf: false, updatedAt: FIXED_NOW
  }]);
  const di = r4.changes.find((c) => c.id === 'p-d');
  assert.equal(di.timeUnknown, true);
  assert.deepEqual(di.time, { certainty: 'unknown' });

  // An exact time sent with an unfamiliar certainty label is kept as exact.
  const r5 = await postSync([{
    id: 'p-e', name: 'Ed', birthDate: '1994-05-05', birthTime: '07:15', timeUnknown: false,
    time: { certainty: 'rectified' }, isSelf: false, updatedAt: FIXED_NOW
  }]);
  const ed = r5.changes.find((c) => c.id === 'p-e');
  assert.equal(ed.timeUnknown, false);
  assert.deepEqual(ed.time, { certainty: 'exact' });
  db.raw.close();
});
