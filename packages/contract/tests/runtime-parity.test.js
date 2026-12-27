// One contract, three runtimes (browser, Worker, Node). This proves what they share:
//   1. the contract's own source never names a DOM, network, Node or clock global;
//   2. inside a bare V8 context (JavaScript built-ins and Intl only) it builds every fixture;
//   3. two such contexts with different fake clocks and different host time zones, and this Node
//      process, produce byte-equal envelopes, Markdown and cards for all ten fixtures.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import * as contract from '../index.js';
import { buildAll } from './helpers/parity-cases.js';
import { BIRTHS } from './helpers/fixtures.js';

const dir = fileURLToPath(new URL('..', import.meta.url));
const runner = fileURLToPath(new URL('./helpers/vm-runner.mjs', import.meta.url));
const sources = readdirSync(dir).filter((f) => f.endsWith('.js')).sort();

const run = promisify(execFile);
async function isolated(clockIso, tz) {
  const { stdout } = await run(process.execPath, ['--experimental-vm-modules', '--no-warnings', runner, String(Date.parse(clockIso))],
    { env: { ...process.env, TZ: tz }, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return JSON.parse(stdout);
}
/** Source with comments and string contents removed, so only code is scanned. */
function codeOf(file) {
  return readFileSync(dir + file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1')
    .replace(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"/g, "''");
}

test('source: no DOM, network, Node or clock global anywhere in the contract', () => {
  assert.deepEqual(sources, ['assert-neutral.js', 'bond.js', 'chapters.js', 'engine.js', 'entitlements.js', 'envelope.js', 'facts.js', 'hash.js', 'ids.js', 'index.js', 'limits.js', 'places-distance.js', 'profections.js', 'render-md.js', 'share-url.js', 'sky-transits.js', 'timing-sky.js', 'uncertainty.js']);
  const banned = {
    'Date.now': /\bDate\s*\.\s*now\b/, 'new Date()': /\bnew\s+Date\s*\(\s*\)/, 'Date() as a function': /(?<![\w.])Date\s*\(\s*\)/,
    'performance': /\bperformance\b/, 'Math.random': /\bMath\s*\.\s*random\b/,
    'document': /\bdocument\b/, 'window': /(?<![.\w-])window\s*[.[]|\btypeof\s+window\b/, 'navigator': /\bnavigator\b/, 'localStorage': /\b(local|session)Storage\b/,
    'fetch': /\bfetch\s*\(/, 'XMLHttpRequest': /\bXMLHttpRequest\b/, 'WebSocket': /\bWebSocket\b/,
    'process': /\bprocess\s*\./, 'require': /\brequire\s*\(/, 'Buffer': /\bBuffer\b/, 'globalThis': /\bglobalThis\b/,
    'timers': /\bset(Timeout|Interval|Immediate)\b/, 'dynamic import': /\bimport\s*\(/, 'console': /\bconsole\s*\./, 'crypto': /\bcrypto\s*\./,
    'TextEncoder': /\bText(En|De)coder\b/, 'URL': /\bnew\s+URL(SearchParams)?\b/
  };
  for (const file of sources) {
    const code = codeOf(file);
    for (const [what, re] of Object.entries(banned)) assert.ok(!re.test(code), `${file} uses ${what}: ${code.match(re)?.[0]}`);
  }
});

test('source: only engine.js imports the engine; everything else imports relative files', () => {
  for (const file of sources) {
    const specifiers = [...readFileSync(dir + file, 'utf8').matchAll(/^\s*(?:import|export)\b[^'"]*?from\s+['"]([^'"]+)['"]/gm)].map((m) => m[1]);
    for (const s of specifiers) {
      if (s.startsWith('./')) continue;
      assert.equal(file, 'engine.js', `${file} imports ${s}`);
      assert.match(s, /^natalengine(\/astronomy)?$/);
    }
  }
});

test('bare contexts with different clocks and time zones match this Node process byte for byte, for all ten fixtures', async (t) => {
  const [a, b] = await Promise.all([
    isolated('2001-01-01T00:00:00Z', 'Pacific/Kiritimati'),   // UTC+14, a clock 25 years behind
    isolated('2040-06-15T12:34:56Z', 'America/Los_Angeles')   // UTC−8/−7, a clock 14 years ahead
  ]);
  const here = buildAll(contract, BIRTHS);
  const hashes = Object.fromEntries(Object.entries(here).map(([k, v]) => [k, createHash('sha256').update(v).digest('hex')]));

  const keys = Object.keys(hashes);
  assert.equal(keys.length, BIRTHS.length * 13, '13 outputs for each of the 10 fixtures');
  for (const id of BIRTHS.map((x) => x.id)) assert.ok(keys.some((k) => k.startsWith(id + '/')), id);
  assert.deepEqual(Object.keys(a.hashes), keys);
  for (const k of keys) {
    assert.equal(a.hashes[k], hashes[k], `${k}: bare context A differs from Node`);
    assert.equal(b.hashes[k], hashes[k], `${k}: bare context B differs from Node`);
  }
  const bytes = Object.values(here).reduce((n, v) => n + Buffer.byteLength(v), 0);
  assert.equal(a.bytes, bytes); assert.equal(b.bytes, bytes);
  assert.notEqual(a.clock, b.clock); assert.notEqual(a.tz, b.tz);

  // What the code reached for while it ran.
  for (const run of [a, b]) {
    const names = [...new Set(run.touched.map((x) => x.name))];
    assert.deepEqual(names.filter((n) => n !== 'new Date()'), [], 'no DOM, fetch, process, console, timer or random global was touched by the contract or the engine');
    const fromContract = run.touched.filter((x) => !x.file.includes('/node_modules/'));
    assert.deepEqual(fromContract, [], 'the contract itself never read the clock');
    // The one known reach: natalengine's calculateVedic fills `dasha.current` from the clock.
    // The contract never copies that field (see engine-conformance), which is why the bytes match.
    assert.deepEqual([...new Set(run.touched.map((x) => x.file.replace(/^.*\/node_modules\//, '')))], ['natalengine/src/calculators/vedic.js']);
  }
  t.diagnostic(`${keys.length} outputs, ${bytes} bytes, identical in Node and in two bare contexts (${a.globals} globals, ${a.modules} modules each; clocks 2001 and 2040; TZ ${a.tz} and ${b.tz})`);
});

test('the parity check can fail: a different clock-free input gives different bytes', () => {
  const one = buildAll(contract, BIRTHS.slice(0, 1));
  const moved = buildAll(contract, [{ ...BIRTHS[0], now: '2026-12-17T09:00:00Z' }]);
  assert.notEqual(one['exact-nyc/profile'], moved['exact-nyc/profile']);
});
