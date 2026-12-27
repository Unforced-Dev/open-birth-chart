/**
 * Export interpretations, context trimming, and editorial polish regression tests:
 * 1. interpretations=0 / false really omits editorial hydration and prose sections on exports,
 *    cache keys never collide across 0/omit/1, and export-options emits interpretations=0 when unchecked.
 * 2. get_my_context stays strictly <= 1,500 text BPE under 5 x 280-char prose notes + 12 saved people
 *    (setting recentNotesTruncated: true), while keeping a normal 220-char note 100% intact.
 * 3. buildInterpretationNotes keeps read-through notes while panel notes show in their own detail panels.
 * 4. Editorial phrasing fixes, 12/12 vedic.lagna.* (lagnesha) consistency,
 *    0 lint errors/warnings across all 117 entries in entries/w10p, plus lookup_reference resolution
 *    for tropical.house.1..12.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { buildEnvelope, computePerson, assertNeutral, assertNeutralText } from '@natal/contract';
import { corpus as rawCorpus } from '@natal/editorial/corpus';
import { selectCorpus } from '@natal/editorial/resolve';
import { lintEntry } from '@natal/editorial/lint';
import { defaultHandler } from '../worker/handler.js';
import {
  handleMcpRequest,
  estimateBpeTokens,
  MCP_CONTEXT_TOKEN_CEILING
} from '../worker/mcp.js';
import { buildExportEnvelope, liveExportUrl } from '../app/src/views/export-options.js';
import { buildInterpretationNotes } from '../app/src/views/chart-facts.js';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const FIXED_NOW = '2026-12-19T19:00:00.000Z';
const ORIGIN = 'https://natal.unforced.dev';
const JORDAN_QS = 'd=1991-05-18&t=04:20&n=Jordan&place=Denver&lat=39.7392&lon=-104.9903&iana=America/Denver';
const JORDAN_PERSON = {
  name: 'Jordan',
  date: '1991-05-18',
  time: { certainty: 'exact', time: '04:20' },
  place: 'Denver, CO',
  lat: 39.7392,
  lon: -104.9903,
  utcOffset: -6
};

function makeLocalD1() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  const migDir = join(ROOT, 'migrations');
  for (const f of readdirSync(migDir).filter((n) => n.endsWith('.sql')).sort()) {
    db.exec(readFileSync(join(migDir, f), 'utf8'));
  }
  db.prepare(
    'INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)'
  ).run('u-1', 'Jordan Test', 'jordan@example.test', FIXED_NOW, FIXED_NOW);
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

async function rpc(env, msg, scopes = ['charts:read', 'charts:write', 'notes:read', 'notes:write']) {
  const req = new Request(`${ORIGIN}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(msg)
  });
  const res = await handleMcpRequest(req, env, {
    props: {
      userId: 'u-1',
      email: 'jordan@example.test',
      clientId: 'claude',
      clientName: 'Claude Desktop',
      scope: scopes,
      resource: `${ORIGIN}/mcp`
    }
  });
  assert.equal(res.status, 200);
  return res.json();
}

function seedTwelvePeople(db) {
  const insertP = db.raw.prepare(`
    INSERT INTO people (user_id, id, name, birth_date, birth_time, time_unknown, loc_lat, loc_lon, loc_timezone, loc_iana, loc_name, ai_access, created_at, updated_at)
    VALUES ('u-1', ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, 1, ?, ?)
  `);
  const insertM = db.raw.prepare(`
    INSERT INTO obc_person_meta (user_id, person_id, time_certainty, time_window_start, time_window_end, relationship, is_self, updated_at)
    VALUES ('u-1', ?, 'exact', NULL, NULL, ?, ?, ?)
  `);
  const people = [
    ['p1', 'Jordan Mercer', '1991-05-18', '04:20', 39.7392, -104.9903, -6, 'America/Denver', 'Denver, CO', null, 1],
    ['p2', 'Elena Vance', '1991-09-14', '11:20', 40.7128, -74.006, -4, 'America/New_York', 'New York, NY', 'romantic', 0],
    ['p3', 'Marcus Chen', '1985-01-30', '08:45', 34.0522, -118.2437, -8, 'America/Los_Angeles', 'Los Angeles, CA', 'cofounder', 0],
    ['p4', 'Priya Nair', '1993-07-08', '17:10', 37.7749, -122.4194, -7, 'America/Los_Angeles', 'San Francisco, CA', 'cofounder', 0],
    ['p5', 'Devon Brooks', '1992-03-11', '09:00', 41.8781, -87.6298, -6, 'America/Chicago', 'Chicago, IL', 'friend', 0],
    ['p6', 'Nadia Okafor', '1989-12-02', '13:15', 51.5074, -0.1278, 0, 'Europe/London', 'London, UK', 'friend', 0],
    ['p7', 'Tomasz Nowak', '1984-06-18', '21:30', 52.2297, 21.0122, 2, 'Europe/Warsaw', 'Warsaw, PL', 'cofounder', 0],
    ['p8', 'Mei-Ling Zhou', '1995-02-27', '04:05', 35.6762, 139.6503, 9, 'Asia/Tokyo', 'Tokyo, JP', 'friend', 0],
    ['p9', 'Mateo Silva', '1990-10-09', '16:40', -23.5505, -46.6333, -3, 'America/Sao_Paulo', 'Sao Paulo, BR', 'family', 0],
    ['p10', 'Hannah Lind', '1987-08-23', '07:50', 59.3293, 18.0686, 2, 'Europe/Stockholm', 'Stockholm, SE', 'friend', 0],
    ['p11', 'Samuel Mensah', '1994-05-04', '19:25', 5.6037, -0.187, 0, 'Africa/Accra', 'Accra, GH', 'cofounder', 0],
    ['p12', 'Claire Moreau', '1991-11-16', '10:10', 48.8566, 2.3522, 1, 'Europe/Paris', 'Paris, FR', 'family', 0]
  ];
  for (const [id, name, d, t, lat, lon, tz, iana, place, rel, isSelf] of people) {
    insertP.run(id, name, d, t, lat, lon, tz, iana, place, FIXED_NOW, FIXED_NOW);
    insertM.run(id, rel, isSelf, FIXED_NOW);
  }
}

function makeFakeDom() {
  class FakeNode {
    constructor(nodeType) {
      this.nodeType = nodeType;
      this.childNodes = [];
      this.parentNode = null;
    }
    get firstChild() { return this.childNodes[0] || null; }
    appendChild(child) {
      child.parentNode = this;
      this.childNodes.push(child);
      return child;
    }
    removeChild(child) {
      const idx = this.childNodes.indexOf(child);
      if (idx >= 0) this.childNodes.splice(idx, 1);
      child.parentNode = null;
      return child;
    }
  }
  class FakeText extends FakeNode {
    constructor(text) {
      super(3);
      this.textContent = text;
    }
  }
  class FakeElement extends FakeNode {
    constructor(tag) {
      super(1);
      this.tagName = tag.toUpperCase();
      this.className = '';
      this.attrs = {};
      this.dataset = {};
      this.listeners = {};
    }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    getAttribute(k) { return this.attrs[k] ?? null; }
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
    get textContent() {
      return this.childNodes.map((c) => c.textContent).join('');
    }
    set textContent(v) {
      this.childNodes = [new FakeText(String(v))];
    }
    findAll(pred, out = []) {
      if (pred(this)) out.push(this);
      for (const c of this.childNodes) {
        if (c instanceof FakeElement) c.findAll(pred, out);
      }
      return out;
    }
  }
  return {
    Node: FakeNode,
    document: {
      createElement: (tag) => new FakeElement(tag),
      createTextNode: (text) => new FakeText(String(text))
    }
  };
}

test('interpretations=0 / false omits editorial hydration and prose sections; omitted sits between 0 and 1', async () => {
  const env = { STAGING: 'true', NOW: FIXED_NOW };

  // /chart.json?detail=full&interpretations=0 -> 0 editorial entries
  const json0Res = await defaultHandler.fetch(new Request(`${ORIGIN}/chart.json?${JORDAN_QS}&detail=full&interpretations=0`), env);
  assert.equal(json0Res.status, 200);
  const json0Text = await json0Res.text();
  const json0 = JSON.parse(json0Text);
  assert.equal(Object.keys(json0.editorial || {}).length, 0);
  assert.equal(json0.editorialStatus, undefined);
  assertNeutral(json0);

  // /chart.json?detail=full&interpretations=false -> 0 editorial entries
  const jsonFalseRes = await defaultHandler.fetch(new Request(`${ORIGIN}/chart.json?${JORDAN_QS}&detail=full&interpretations=false`), env);
  assert.equal(jsonFalseRes.status, 200);
  const jsonFalse = await jsonFalseRes.json();
  assert.equal(Object.keys(jsonFalse.editorial || {}).length, 0);

  // /chart.json?detail=full&interpretations=1 -> hydrated editorial entries & noticeably larger
  const json1Res = await defaultHandler.fetch(new Request(`${ORIGIN}/chart.json?${JORDAN_QS}&detail=full&interpretations=1`), env);
  assert.equal(json1Res.status, 200);
  const json1Text = await json1Res.text();
  const json1 = JSON.parse(json1Text);
  assert.ok(Object.keys(json1.editorial || {}).length >= 70, `expected >= 70 editorial entries, got ${Object.keys(json1.editorial || {}).length}`);
  assert.ok(json0Text.length < json1Text.length - 15_000, `expected raw JSON (${json0Text.length}) to be much smaller than hydrated (${json1Text.length})`);

  // /chart.md?detail=full&interpretations=0 omits prose sections
  const md0Res = await defaultHandler.fetch(new Request(`${ORIGIN}/chart.md?${JORDAN_QS}&detail=full&interpretations=0`), env);
  assert.equal(md0Res.status, 200);
  const md0 = await md0Res.text();
  assert.doesNotMatch(md0, /## What the traditions say/);
  assert.doesNotMatch(md0, /## Grounded Tradition Notes & Interpretations/);
  assertNeutralText(md0, { mask: ['Jordan', 'Denver'] });

  // /chart.md?detail=full&interpretations=1 includes Grounded Tradition Notes & Interpretations
  const md1Res = await defaultHandler.fetch(new Request(`${ORIGIN}/chart.md?${JORDAN_QS}&detail=full&interpretations=1`), env);
  assert.equal(md1Res.status, 200);
  const md1 = await md1Res.text();
  assert.match(md1, /## Grounded Tradition Notes & Interpretations/);
  assert.doesNotMatch(md1, /## What the traditions say/);
  assert.ok(md0.length < md1.length - 5_000, `expected raw MD (${md0.length}) to omit editorial prose vs hydrated (${md1.length})`);

  // /chart.md?detail=summary&interpretations=0 skips hydrateMarkdownEditorial too
  const mdSum0 = await (await defaultHandler.fetch(new Request(`${ORIGIN}/chart.md?${JORDAN_QS}&detail=summary&interpretations=0`), env)).text();
  assert.doesNotMatch(mdSum0, /## What the traditions say/);

  // /timing.json?interpretations=0 omits editorial entries too
  const t0 = await (await defaultHandler.fetch(new Request(`${ORIGIN}/timing.json?${JORDAN_QS}&from=2026-12-19&to=2026-12-26&detail=full&interpretations=0`), env)).json();
  assert.equal(Object.keys(t0.editorial || {}).length, 0);

  // interpretations=0, omitted and interpretations=1 are three different answers
  const r0 = await defaultHandler.fetch(new Request(`${ORIGIN}/chart.json?${JORDAN_QS}&detail=full&interpretations=0`), env);
  const rOmit = await defaultHandler.fetch(new Request(`${ORIGIN}/chart.json?${JORDAN_QS}&detail=full`), env);
  const r1 = await defaultHandler.fetch(new Request(`${ORIGIN}/chart.json?${JORDAN_QS}&detail=full&interpretations=1`), env);
  assert.equal(Object.keys((await r0.json()).editorial || {}).length, 0);
  assert.ok(Object.keys((await rOmit.json()).editorial || {}).length > 0);
  assert.ok(Object.keys((await r1.json()).editorial || {}).length >= 70);

  // export-options.js: unchecked interpretations emits interpretations=0 and omits hydrated editorial entries
  const urlOff = liveExportUrl({ contractPerson: JORDAN_PERSON, ext: 'md', detail: 'full', interpretations: false, origin: ORIGIN });
  const urlOn = liveExportUrl({ contractPerson: JORDAN_PERSON, ext: 'md', detail: 'full', interpretations: true, origin: ORIGIN });
  assert.match(urlOff, /&interpretations=0$/);
  assert.match(urlOn, /&interpretations=1$/);

  const selected = selectCorpus(rawCorpus, { allowReviewed: true });
  const localRaw = buildExportEnvelope({
    contractPerson: JORDAN_PERSON,
    scope: 'all',
    detail: 'full',
    interpretations: false,
    houseSystem: 'whole-sign',
    corpus: selected,
    origin: ORIGIN
  });
  assert.equal(Object.keys(localRaw.editorial || {}).length, 0);
});

test('get_my_context trims strictly <= 1,500 BPE under 5 x 280-char stress notes + 12 people while keeping normal 220-char note intact', async () => {
  const db = makeLocalD1();
  seedTwelvePeople(db);
  const env = { DB: db, STAGING: 'true', PERSONAL_OPEN_BETA: 'true', NOW: FIXED_NOW };

  // 1. Normal context: 1 note of 220 chars -> 100% intact, no ellipsis, no recentNotesTruncated
  const normalNote = 'Met with Elena and Marcus to talk through the Q1 launch plan and pacing across the next two months. We agreed to pause new scope after Friday, keep mornings quiet for deep drafting, and revisit the timeline early Monday.';
  assert.equal(normalNote.length, 220);
  db.raw.prepare(`
    INSERT INTO obc_notes (user_id, id, person_id, anchor_kind, anchor_id, anchor_date, body, author, ai_access, created_at, updated_at)
    VALUES ('u-1', 'n-normal', 'p1', 'calc', 'natal.gk.life-work', '2026-12-19', ?, 'person', 1, '2026-12-19T18:00:00Z', '2026-12-19T18:00:00Z')
  `).run(normalNote);

  const normalRes = await rpc(env, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_my_context', arguments: {} } });
  const normalTxt = normalRes.result.content[0].text;
  const normalData = JSON.parse(normalTxt);
  assert.ok(estimateBpeTokens(normalTxt) <= MCP_CONTEXT_TOKEN_CEILING);
  assert.equal(normalData.recentNotes[0].body, normalNote);
  assert.equal(normalData.recentNotesTruncated, undefined);

  // 2. Stress context: 5 notes x ~280 chars of real multi-word prose + 12 saved people (incl. 4-person team anchor!)
  db.raw.prepare('DELETE FROM obc_notes').run();
  const stressNotes = [
    'Reviewed the full Q1 roadmap with Elena, Marcus, and Priya during our Tuesday morning check-in. We trimmed two speculative tracks so engineering can ship the core workflow cleanly, protect deep-focus mornings, and gather calm feedback from five early users before adding extras.',
    'Checked in after a long travel week and noticed how clearly the split between morning drafting and afternoon calls held up. Keeping commitments written down with explicit end dates helped reduce last-minute churn across design, writing, and customer onboarding conversations now.',
    'Team session with Marcus and Priya focused on how decisions get handed off between product strategy and day-to-day execution. We wrote down who owns final sign-off, set a weekly Friday review note, and agreed to delay hiring talks until after March milestone ships on schedule.',
    'Revisited notes from November alongside the December timing snapshot. Themes around simplifying routines, saying no to rushed partnerships, and spending longer blocks on one durable project stood out clearly across every meeting summary we captured over the past six weeks total.',
    'Spoke with Claire and Mateo about planning a quieter spring stretch with fewer trips back to back. Blocking two recovery days after major launches and keeping family dinners off the work calendar made a noticeable difference in energy and clarity throughout the whole busy autumn.'
  ];
  for (let i = 0; i < stressNotes.length; i++) {
    assert.ok(stressNotes[i].length >= 270 && stressNotes[i].length <= 280, `note ${i} len=${stressNotes[i].length}`);
    db.raw.prepare(`
      INSERT INTO obc_notes (user_id, id, person_id, anchor_kind, anchor_id, anchor_date, body, author, ai_client, ai_access, created_at, updated_at)
      VALUES ('u-1', ?, 'p1', 'team', 'team:p1,p2,p3,p4|q1-leadership-penta', '2026-12-19', ?, 'ai', 'Claude Desktop', 1, ?, ?)
    `).run(`n-stress-${i}`, stressNotes[i], `2026-12-1${9 - i}T18:00:00Z`, `2026-12-1${9 - i}T18:00:00Z`);
  }

  const stressRes = await rpc(env, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_my_context', arguments: {} } });
  assert.ok(!stressRes.result.isError, stressRes.result.content[0].text);
  const stressTxt = stressRes.result.content[0].text;
  const stressBpe = estimateBpeTokens(stressTxt);
  assert.ok(stressBpe <= MCP_CONTEXT_TOKEN_CEILING, `stress get_my_context BPE ${stressBpe} exceeded ${MCP_CONTEXT_TOKEN_CEILING}`);

  const stressData = JSON.parse(stressTxt);
  assert.equal(stressData.recentNotesTruncated, true);
  assert.ok(stressData.recentNotes.length >= 3);
  assert.equal(stressData.people.length > 0, true);

  db.raw.close();
});

test('buildInterpretationNotes keeps the read-through notes and leaves the panel notes to their panels', () => {
  const prevNode = globalThis.Node;
  const prevDoc = globalThis.document;
  const dom = makeFakeDom();
  globalThis.Node = dom.Node;
  globalThis.document = dom.document;
  try {
    const selected = selectCorpus(rawCorpus, { allowReviewed: true });
    const calc = computePerson(JORDAN_PERSON, { asOf: '2026-12-19', timing: 'hero' });
    const groups = (root) => root.findAll((el) => el.dataset?.interpGroup);

    // Human Design: Type, Authority and Profile stay; Strategy, Definition, channels and centers
    // now show in their own panels.
    const hdEnv = buildEnvelope({ kind: 'chart', system: 'hd', person: JORDAN_PERSON, now: FIXED_NOW, detail: 'full', corpus: selected });
    const hdRoot = buildInterpretationNotes('hd', hdEnv);
    const hdText = hdRoot.textContent;
    assert.match(hdText, /Type:/);
    assert.match(hdText, /Profile:/);
    assert.doesNotMatch(hdText, /Strategy:|Definition:|Channel /);
    assert.equal(groups(hdRoot).length, 0);

    // Tropical: Sun, Moon and Ascendant stay; the Midheaven and the planets moved to their panels.
    const tropEnv = buildEnvelope({ kind: 'chart', system: 'tropical', person: JORDAN_PERSON, now: FIXED_NOW, detail: 'full', corpus: selected });
    const tropRoot = buildInterpretationNotes('tropical', tropEnv);
    assert.match(tropRoot.textContent, /Sun in /);
    assert.doesNotMatch(tropRoot.textContent, /Midheaven|Mercury|Saturn/);
    assert.equal(groups(tropRoot).length, 0);

    // Vedic: the Moon's nakshatra and the periods stay; the Lagna and grahas moved to their panels.
    const vedicEnvBase = buildEnvelope({ kind: 'chart', system: 'vedic', person: JORDAN_PERSON, now: FIXED_NOW, detail: 'full', corpus: selected });
    const mahaId = calc.timing?.era?.mahadasha?.id;
    const antarId = calc.timing?.era?.antardasha?.lord ? `antardasha.${calc.timing.era.antardasha.lord}` : null;
    const vedicEnv = {
      ...vedicEnvBase,
      editorial: {
        ...vedicEnvBase.editorial,
        ...(mahaId && selected.entries[mahaId] ? { [mahaId]: selected.entries[mahaId] } : {}),
        ...(antarId && selected.entries[antarId] ? { [antarId]: selected.entries[antarId] } : {})
      }
    };
    const vedicRoot = buildInterpretationNotes('vedic', vedicEnv, { era: calc.timing?.era || null });
    assert.match(vedicRoot.textContent, /Mahadasha/);
    assert.match(vedicRoot.textContent, /Moon in /);
    assert.doesNotMatch(vedicRoot.textContent, /Lagna/);
    assert.equal(groups(vedicRoot).length, 0);
  } finally {
    if (prevNode === undefined) delete globalThis.Node;
    else globalThis.Node = prevNode;
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
  }
});

test('Editorial polish: tone/accuracy fixes, 12/12 lagnesha, 0 lint warnings, and tropical.house.1..12 lookup', async () => {
  const dir = join(ROOT, 'packages/editorial/entries/w10p');
  const byId = new Map();
  let count = 0;

  for (const file of readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) {
    const entries = JSON.parse(readFileSync(join(dir, file), 'utf8'));
    for (const e of entries) {
      count++;
      byId.set(e.id, e);
      const lint = lintEntry(e);
      assert.equal(lint.errors.length, 0, `${e.id} lint errors: ${JSON.stringify(lint.errors)}`);
      assert.equal(lint.warnings.length, 0, `${e.id} lint warnings: ${JSON.stringify(lint.warnings)}`);
    }
  }
  assert.equal(count, 117);

  // Editorial tone/accuracy fixes
  assert.doesNotMatch(byId.get('hd.center.throat.undefined').tension, /invited/i);
  assert.doesNotMatch(byId.get('hd.center.heart.undefined').tension, /prove worth|extra vows/i);
  assert.doesNotMatch(byId.get('hd.strategy.generator').tension, /texts advise/i);
  assert.doesNotMatch(byId.get('hd.definition.split').tension, /feeling whole/i);
  assert.doesNotMatch(byId.get('hd.channel.12-22.natal').tension, /moody timing/i);
  assert.doesNotMatch(byId.get('hd.channel.23-43.natal').tension, /blunt, odd ideas/i);
  assert.doesNotMatch(byId.get('hd.channel.28-38.natal').tension, /worth the fight/i);

  // 12/12 vedic.lagna.* carry (lagnesha)
  const lagnas = [...byId.values()].filter((e) => e.id.startsWith('vedic.lagna.'));
  assert.equal(lagnas.length, 12);
  for (const e of lagnas) {
    assert.match(e.tension, /\(lagnesha\)/, `${e.id} missing (lagnesha)`);
  }

  // tropical.house.1..12 resolve cleanly via MCP lookup_reference
  const db = makeLocalD1();
  const env = { DB: db, STAGING: 'true', PERSONAL_OPEN_BETA: 'true', NOW: FIXED_NOW };
  const houseIds = Array.from({ length: 12 }, (_, i) => `tropical.house.${i + 1}`);
  const lr = JSON.parse((await rpc(env, {
    jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: { name: 'lookup_reference', arguments: { ids: houseIds } }
  })).result.content[0].text);
  assert.deepEqual(lr.unresolved, []);
  for (const id of houseIds) {
    assert.ok(lr.entries[id]?.headline, `lookup_reference missing ${id}`);
  }
  db.raw.close();
});
