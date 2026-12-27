// Runs the contract inside a bare V8 context: JavaScript built-ins and Intl, nothing else. No
// process, no require, no console, no fetch, no DOM, no timers. Any touch of a host global is
// recorded with the file that touched it. The clock is fake and set by the caller, so two runs
// with different clocks must still print the same bytes.
//
//   node --experimental-vm-modules vm-runner.mjs <fakeClockMs>   → JSON on stdout
import vm from 'node:vm';
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const clock = Number(process.argv[2]);
const here = dirname(fileURLToPath(import.meta.url));
const contractDir = join(here, '..', '..');

const touched = [];
// DONT_CONTEXTIFY gives the context an ordinary global object. (A contextified sandbox routes every
// global lookup, `Math` and `Array` included, through an interceptor: correct, but about 5× slower.)
const context = vm.createContext(vm.constants.DONT_CONTEXTIFY, { name: 'bare' });
const sandbox = context;
const callerOf = () => {
  const frame = (new Error().stack ?? '').split('\n').slice(1).find((l) => l.includes('file://') && !l.includes('vm-runner.mjs'));
  return frame ? frame.replace(/^.*file:\/\//, '').replace(/:\d+:\d+\)?$/, '') : 'unknown';
};
sandbox.__touch = (name) => { touched.push({ name, file: callerOf() }); };
for (const name of ['document', 'window', 'self', 'fetch', 'XMLHttpRequest', 'WebSocket', 'localStorage', 'sessionStorage', 'indexedDB', 'navigator', 'location',
  'process', 'require', 'module', 'Buffer', '__dirname', 'setTimeout', 'setInterval', 'queueMicrotask', 'performance', 'crypto', 'console', 'caches']) {
  Object.defineProperty(sandbox, name, { get() { sandbox.__touch(name); return undefined; }, configurable: false });
}
// A plain function, not `class extends Date`: the engine builds millions of dates and a subclass
// with rest arguments makes the run several times slower. Real dates come back, so instanceof holds.
vm.runInContext(`(() => {
  const Real = Date, fake = ${clock}, touch = __touch;
  function FakeDate(a, b, c, d, e, f, g) {
    switch (arguments.length) {
      case 0: touch('new Date()'); return new Real(fake);
      case 1: return new Real(a);
      case 2: return new Real(a, b);
      case 3: return new Real(a, b, c);
      case 4: return new Real(a, b, c, d);
      case 5: return new Real(a, b, c, d, e);
      case 6: return new Real(a, b, c, d, e, f);
      default: return new Real(a, b, c, d, e, f, g);
    }
  }
  FakeDate.prototype = Real.prototype;
  FakeDate.UTC = Real.UTC;
  FakeDate.parse = Real.parse;
  FakeDate.now = () => { touch('Date.now'); return fake; };
  Real.prototype.constructor = FakeDate;
  globalThis.Date = FakeDate;
  Math.random = () => { touch('Math.random'); return 0.5; };
})()`, context);

// ---- a small ES module loader: files come from disk, evaluation happens in the bare context ----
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
    cache.set(url, new vm.SourceTextModule(readFileSync(fileURLToPath(url), 'utf8'), {
      identifier: url, context,
      initializeImportMeta(meta) { meta.url = url; },
      importModuleDynamically() { throw new Error(`${url} uses dynamic import`); }
    }));
  }
  return cache.get(url);
}
const link = (specifier, parent) => load(resolve(specifier, parent.identifier));

const contract = load(pathToFileURL(join(contractDir, 'index.js')).href);
const cases = load(pathToFileURL(join(here, 'parity-cases.js')).href);
await contract.link(link); await contract.evaluate();
await cases.link(link); await cases.evaluate();

const fixtures = readFileSync(join(contractDir, 'fixtures', 'births.json'), 'utf8');
sandbox.__fixtures = fixtures;
sandbox.__contract = contract.namespace;
sandbox.__cases = cases.namespace;
const outputs = vm.runInContext('__cases.buildAll(__contract, JSON.parse(__fixtures).births)', context);

const result = { clock, tz: process.env.TZ ?? null, globals: vm.runInContext('Object.getOwnPropertyNames(globalThis).length', context), modules: [...cache.keys()].length, touched, hashes: {}, bytes: 0 };
for (const [k, v] of Object.entries(outputs)) {
  result.hashes[k] = createHash('sha256').update(v).digest('hex');
  result.bytes += Buffer.byteLength(v);
}
process.stdout.write(JSON.stringify(result));
