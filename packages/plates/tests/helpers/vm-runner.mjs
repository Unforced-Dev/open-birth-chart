// Renders every plate inside a bare V8 context: JavaScript built-ins and Intl only. No DOM, no
// window, no fetch, no process, no timers, and a fake clock. Any touch of a host global is
// recorded with the file that touched it. Envelopes come in as JSON on stdin; SVG hashes go out.
//
//   node --experimental-vm-modules vm-runner.mjs < envelopes.json → JSON on stdout
import vm from 'node:vm';
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const platesDir = join(here, '..', '..');
const input = readFileSync(0, 'utf8');

const touched = [];
const context = vm.createContext(vm.constants.DONT_CONTEXTIFY, { name: 'bare' });
const callerOf = () => {
  const frame = (new Error().stack ?? '').split('\n').slice(1).find((l) => l.includes('file://') && !l.includes('vm-runner.mjs'));
  return frame ? frame.replace(/^.*file:\/\//, '').replace(/:\d+:\d+\)?$/, '') : 'unknown';
};
context.__touch = (name) => { touched.push({ name, file: callerOf() }); };
for (const name of ['document', 'window', 'self', 'fetch', 'XMLHttpRequest', 'WebSocket', 'localStorage', 'sessionStorage', 'indexedDB', 'navigator', 'location',
  'Image', 'HTMLCanvasElement', 'OffscreenCanvas', 'Blob', 'URL', 'DOMParser', 'XMLSerializer', 'getComputedStyle', 'requestAnimationFrame',
  'process', 'require', 'module', 'Buffer', '__dirname', 'setTimeout', 'setInterval', 'queueMicrotask', 'performance', 'crypto', 'console', 'caches']) {
  Object.defineProperty(context, name, { get() { context.__touch(name); return undefined; }, configurable: false });
}
vm.runInContext(`(() => {
  const Real = Date, touch = __touch;
  function FakeDate(...a) { if (!a.length) { touch('new Date()'); return new Real(0); } return new Real(...a); }
  FakeDate.prototype = Real.prototype; FakeDate.UTC = Real.UTC; FakeDate.parse = Real.parse;
  FakeDate.now = () => { touch('Date.now'); return 0; };
  Real.prototype.constructor = FakeDate;
  globalThis.Date = FakeDate;
  Math.random = () => { touch('Math.random'); return 0.5; };
})()`, context);

const cache = new Map();
function findPackage(name, fromDir) {
  for (let dir = fromDir; ; dir = dirname(dir)) {
    const p = join(dir, 'node_modules', name);
    if (existsSync(join(p, 'package.json'))) return p;
    if (dirname(dir) === dir) throw new Error(`Cannot find package ${name}`);
  }
}
function resolve(specifier, parentUrl) {
  if (specifier.startsWith('.') || specifier.startsWith('/')) return new URL(specifier, parentUrl).href;
  if (specifier.startsWith('node:')) throw new Error(`${parentUrl} imports ${specifier}: not available outside Node`);
  const parts = specifier.split('/');
  const name = specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
  const sub = '.' + specifier.slice(name.length);
  const root = findPackage(name, dirname(fileURLToPath(parentUrl)));
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  let target = typeof pkg.exports === 'string' ? (sub === '.' ? pkg.exports : null) : pkg.exports?.[sub];
  if (target && typeof target === 'object') target = target.browser ?? target.import ?? target.default;
  if (!target && sub === '.') target = pkg.module ?? pkg.main;
  if (!target) throw new Error(`${specifier} is not exported by ${name}`);
  return pathToFileURL(join(root, target)).href;
}
function load(url) {
  if (!cache.has(url)) {
    const path = fileURLToPath(url);
    const source = readFileSync(path, 'utf8');
    const mod = path.endsWith('.json')
      ? new vm.SyntheticModule(['default'], function () { this.setExport('default', JSON.parse(source)); }, { identifier: url, context })
      : new vm.SourceTextModule(source, {
        identifier: url, context,
        initializeImportMeta(meta) { meta.url = url; },
        importModuleDynamically() { throw new Error(`${url} uses dynamic import`); }
      });
    cache.set(url, mod);
  }
  return cache.get(url);
}
const link = (specifier, parent) => load(resolve(specifier, parent.identifier));

const plates = load(pathToFileURL(join(platesDir, 'index.js')).href);
await plates.link(link);
await plates.evaluate();
context.__plates = plates.namespace;
context.__input = input;
const outputs = vm.runInContext(`(() => {
  const cases = JSON.parse(__input);
  const out = {};
  for (const c of cases) {
    const r = __plates.renderAllPlates(c.source, c.options);
    for (const [k, v] of Object.entries(r)) out[c.id + '/' + k] = v;
  }
  return out;
})()`, context);
const result = { touched, hashes: {} };
for (const [k, v] of Object.entries(outputs)) result.hashes[k] = createHash('sha256').update(v ?? '').digest('hex');
process.stdout.write(JSON.stringify(result));
