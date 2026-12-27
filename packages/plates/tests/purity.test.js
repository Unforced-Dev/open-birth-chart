// The plates run unchanged in the browser, the Worker and Node: the SVG builders never
// name a DOM, network or clock global, import cleanly with no window or document, and render the
// same bytes in a bare V8 context (no host globals, fake clock) as in Node.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { renderAllPlates } from '../index.js';
import { BIRTHS, envelopesFor, transitChapter } from './helpers/envelopes.js';

const dir = fileURLToPath(new URL('..', import.meta.url));
const BUILDERS = ['bodygraph.js', 'chord.js', 'common.js', 'genekeys.js', 'index.js', 'places.js', 'tokens.js', 'vedic.js', 'wheel.js', 'world-110m.js'];

function codeOf(file) {
  return readFileSync(dir + file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1')
    .replace(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"/g, "''")
    .replace(/`(?:[^`\\$]|\\.|\$(?!\{))*`/g, '``');   // template text without ${…}
}

test('source: the SVG builders name no DOM, network, Node or clock global', () => {
  const files = readdirSync(dir).filter((f) => f.endsWith('.js')).sort();
  assert.deepEqual(files, [...BUILDERS, 'png.js'].sort(), 'a new source file needs a purity decision here');
  const banned = {
    'Date.now': /\bDate\s*\.\s*now\b/, 'new Date()': /\bnew\s+Date\s*\(\s*\)/, 'Date()': /(?<!new\s+)(?<![\w.])Date\s*\(/,
    performance: /\bperformance\b/, 'Math.random': /\bMath\s*\.\s*random\b/,
    document: /\bdocument\b/, window: /\bwindow\b/, navigator: /\bnavigator\b/, globalThis: /\bglobalThis\b/,
    fetch: /\bfetch\s*\(/, XMLHttpRequest: /\bXMLHttpRequest\b/, Image: /\bnew\s+Image\b/, canvas: /\bcanvas\b/i,
    process: /\bprocess\s*\./, require: /\brequire\s*\(/, timers: /\bset(Timeout|Interval|Immediate)\b/, 'dynamic import': /\bimport\s*\(/, console: /\bconsole\s*\./
  };
  for (const file of BUILDERS) {
    const code = codeOf(file);
    for (const [what, re] of Object.entries(banned)) assert.ok(!re.test(code), `${file} uses ${what}: ${code.match(re)?.[0]}`);
  }
  // png.js reaches the browser only inside its functions, through globalThis.
  const png = codeOf('png.js');
  assert.ok(!/^(?:export\s+)?(?:const|let|var)\s+\w+\s*=\s*(?:document|window|globalThis)/m.test(png), 'png.js touches a global at import');
});

test('bare V8 context: every plate renders with no host global touched, byte-equal to Node', async () => {
  const cases = BIRTHS.map((b) => {
    const env = envelopesFor(b);
    return { id: b.id, source: { ...env, profile: undefined }, options: { activeChapter: transitChapter(env.timing), vedic: { style: 'north' }, gk: { codonRings: true } } };
  });
  cases.push(...BIRTHS.slice(0, 3).map((b) => ({ id: b.id + '-profile', source: envelopesFor(b).profile, options: { highlight: 'moon' } })));
  const runner = fileURLToPath(new URL('./helpers/vm-runner.mjs', import.meta.url));
  const stdout = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--experimental-vm-modules', '--no-warnings', runner], { env: { ...process.env, TZ: 'Pacific/Chatham' } });
    let out = '', err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(err))));
    child.stdin.end(JSON.stringify(cases));
  });
  const result = JSON.parse(stdout);
  assert.deepEqual(result.touched, [], 'host globals touched in the bare context');
  let n = 0;
  for (const c of cases) {
    for (const [k, v] of Object.entries(renderAllPlates(c.source, c.options))) {
      assert.equal(result.hashes[`${c.id}/${k}`], createHash('sha256').update(v ?? '').digest('hex'), `${c.id}/${k} differs between Node and the bare context`);
      n++;
    }
  }
  assert.equal(n, cases.length * 6);
});

test('a Worker with no window or document imports the package and renders a plate', async () => {
  const env = envelopesFor(BIRTHS[0]).profile;
  const url = new URL('../index.js', import.meta.url).href;
  const code = `
    import { parentPort, workerData } from 'node:worker_threads';
    if (typeof window !== 'undefined' || typeof document !== 'undefined') throw new Error('not bare');
    const m = await import(${JSON.stringify(url)});
    const out = m.renderAllPlates(workerData);
    parentPort.postMessage(Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.length])));`;
  const lengths = await new Promise((resolve, reject) => {
    const w = new Worker(code, { eval: true, workerData: env, type: 'module' });
    w.once('message', resolve);
    w.once('error', reject);
  });
  for (const k of ['hd', 'gk', 'tropical', 'vedic', 'places', 'chord']) assert.ok(lengths[k] > 1000, k);
});

test('png.js: importing is inert; calling it outside a browser says why', async () => {
  const png = await import('../png.js');
  assert.deepEqual(png.svgSize('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 812" width="400" height="812">'), { width: 400, height: 812 });
  assert.deepEqual(png.svgSize('<svg viewBox="0 0 10 20">'), { width: 10, height: 20 });
  await assert.rejects(png.svgToPngBlob('<svg/>'), /runs in a browser: Image is not available/);
});

test('png.js: takes markup or an <svg> element and always draws a namespaced root', async () => {
  const png = await import('../png.js');
  // Markup without a namespace cannot be decoded by <img>; it gets one.
  assert.match(png.svgMarkup('<svg viewBox="0 0 1 1"></svg>'), /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox/);
  const withNs = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"/>';
  assert.equal(png.svgMarkup(withNs), withNs);
  // A DOM element goes through XMLSerializer, never String(element) ("[object SVGSVGElement]").
  const prev = globalThis.XMLSerializer;
  globalThis.XMLSerializer = class { serializeToString(n) { return `<svg viewBox="${n.viewBox}"></svg>`; } };
  try {
    const fakeEl = { nodeType: 1, viewBox: '0 0 5 5', toString: () => '[object SVGSVGElement]' };
    assert.equal(png.svgMarkup(fakeEl), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 5 5"></svg>');
  } finally {
    if (prev === undefined) delete globalThis.XMLSerializer; else globalThis.XMLSerializer = prev;
  }
  assert.throws(() => png.svgMarkup(42), /SVG markup or an <svg> element/);
});

test('png.js: a single-quoted namespace is kept, never doubled', async () => {
  const png = await import('../png.js');
  const single = "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1 1'/>";
  assert.equal(png.svgMarkup(single), single);
});
