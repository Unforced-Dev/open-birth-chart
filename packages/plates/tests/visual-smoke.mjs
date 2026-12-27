// Visual smoke for the plates: renders a local gallery of the five plates and the Chord strip in
// headless Chromium at 1280×900 and 390×844, then checks: no console or page errors, no horizontal
// overflow, every plate has a real bounding box, and clicking a body on the Chord lights elements
// on every plate the contract says it should. Screenshots go to $TMPDIR/plates-screenshots/ for review.
//
//   node packages/plates/tests/visual-smoke.mjs
import { chromium } from 'playwright-core';
import { mkdirSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildEnvelope } from '@natal/contract';
import fx from '@natal/contract/fixtures/births.json' with { type: 'json' };
import { renderAllPlates, chordTargets, LIT_CSS, COLOR, FONT } from '../index.js';

const OUT = join(process.env.TMPDIR || '/tmp', 'plates-screenshots');
mkdirSync(OUT, { recursive: true });
const SYSTEMS = ['hd', 'gk', 'tropical', 'vedic', 'places'];

function envelopes(id) {
  const b = fx.births.find((x) => x.id === id);
  const base = { person: b.person, now: b.now };
  const out = { timing: buildEnvelope({ ...base, kind: 'timing', detail: 'standard' }), profile: buildEnvelope({ ...base, kind: 'profile', detail: 'standard' }) };
  for (const s of SYSTEMS) out[s] = buildEnvelope({ ...base, kind: 'chart', system: s, detail: 'full' });
  return out;
}

function section(id, title, opts = {}) {
  const env = envelopes(id);
  const chapter = env.timing.data.chapters.find((c) => c.kind === 'transit' && c.phase !== 'past') ?? null;
  const plates = renderAllPlates({ ...env, profile: undefined, chord: env.profile }, { activeChapter: opts.chapter ? chapter : undefined, ...opts.render });
  const targets = {};
  for (const body of ['sun', 'moon', 'mercury', 'venus', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune', 'pluto', 'north-node']) targets[body] = chordTargets(env.profile, body);
  const cards = ['chord', ...SYSTEMS].map((k) => `<figure class="plate" data-system="${k}">${plates[k]}</figure>`).join('');
  return { html: `<section data-fixture="${id}"><h2>${title}</h2><div class="grid">${cards}</div></section>`, targets };
}

const sections = [
  section('exact-nyc', 'Exact birth time', { chapter: true }),
  section('unknown-mumbai', 'Unknown birth time', { render: { vedic: { style: 'north' } } })
];
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>natal plates</title><style>
*{box-sizing:border-box} body{margin:0;background:${COLOR.paper};color:${COLOR.ink};font-family:${FONT.ui}}
main{max-width:1240px;margin:0 auto;padding:16px}
h1{font-family:${FONT.read};font-weight:600;font-size:28px;margin:8px 0 4px} h2{font-size:13px;letter-spacing:.06em;text-transform:uppercase;color:${COLOR.ink2};margin:24px 0 10px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(340px,1fr));gap:16px;align-items:start}
figure{margin:0} figure svg{display:block;width:100%;height:auto}
[data-chord-body]{cursor:pointer}
${LIT_CSS}
</style></head><body><main><h1>Plates</h1>${sections.map((s) => s.html).join('')}</main>
<script>
const TARGETS = ${JSON.stringify(sections.map((s) => s.targets))};
document.querySelectorAll('section').forEach((sec, i) => {
  sec.querySelectorAll('[data-chord-body]').forEach((chip) => chip.addEventListener('click', () => {
    sec.querySelectorAll('.is-lit').forEach((el) => el.classList.remove('is-lit'));
    chip.classList.add('is-lit');
    const t = TARGETS[i][chip.dataset.chordBody];
    for (const [sys, sels] of Object.entries(t)) {
      const fig = sec.querySelector('figure[data-system="' + sys + '"]');
      for (const sel of sels) fig.querySelectorAll(sel).forEach((el) => el.classList.add('is-lit'));
    }
  }));
});
</script></body></html>`;
const galleryPath = join(OUT, 'gallery.html');
writeFileSync(galleryPath, html);

const exe = ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p) => existsSync(p));
const browser = await chromium.launch(exe ? { executablePath: exe } : {});
const failures = [];
const report = [];
try {
  for (const vp of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
    const page = await browser.newPage({ viewport: vp, deviceScaleFactor: 2 });
    const errors = [];
    page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(`${m.type()}: ${m.text()}`); });
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    page.on('requestfailed', (r) => errors.push(`request failed: ${r.url()}`));
    const requests = [];
    page.on('request', (r) => { if (!r.url().startsWith('file:') && !r.url().startsWith('data:')) requests.push(r.url()); });
    await page.goto('file://' + galleryPath);
    await page.waitForLoadState('load');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    if (overflow > 0) failures.push(`${vp.width}: horizontal overflow ${overflow}px`);
    const boxes = await page.$$eval('figure.plate', (figs) => figs.map((f) => {
      const r = f.querySelector('svg').getBoundingClientRect();
      return { system: f.dataset.system, fixture: f.closest('section').dataset.fixture, w: Math.round(r.width), h: Math.round(r.height), right: Math.round(r.right) };
    }));
    for (const b of boxes) {
      if (!(b.w > 200 && b.h > (b.system === 'chord' ? 120 : 200))) failures.push(`${vp.width}: ${b.fixture}/${b.system} bounding box ${b.w}×${b.h}`);
      if (b.right > vp.width) failures.push(`${vp.width}: ${b.fixture}/${b.system} runs past the viewport`);
    }
    // Smallest label as drawn on screen, in CSS px.
    const minFont = await page.$$eval('figure.plate svg text', (ts) => {
      let min = Infinity, at = '';
      for (const t of ts) {
        if (!t.textContent.trim()) continue;
        const svg = t.ownerSVGElement;
        const k = svg.getBoundingClientRect().width / svg.viewBox.baseVal.width;
        const fs = parseFloat(t.getAttribute('font-size') || '0') * k;
        const inGraph = t.closest('[data-role="bodygraph"]');
        if (!inGraph && fs < min) { min = fs; at = t.textContent; }
      }
      return { min: Math.round(min * 10) / 10, at };
    });
    // Click the Saturn chip in the first section and count lit elements per plate.
    await page.click('section[data-fixture="exact-nyc"] [data-chord-body="saturn"]');
    const lit = await page.$$eval('section[data-fixture="exact-nyc"] figure.plate', (figs) => Object.fromEntries(figs.map((f) => [f.dataset.system, f.querySelectorAll('.is-lit').length])));
    for (const s of ['hd', 'tropical', 'vedic', 'places']) if (!lit[s]) failures.push(`${vp.width}: Saturn lit nothing on ${s}`);
    if (lit.gk) failures.push(`${vp.width}: Saturn lit the Gene Keys plate, which has no Saturn position`);
    if (errors.length) failures.push(...errors.map((e) => `${vp.width}: ${e}`));
    if (requests.length) failures.push(...requests.map((u) => `${vp.width}: network request ${u}`));
    await page.screenshot({ path: join(OUT, `${vp.width}-full.png`), fullPage: true });
    for (const f of await page.$$('figure.plate')) {
      const sys = await f.getAttribute('data-system');
      const fixture = await f.evaluate((el) => el.closest('section').dataset.fixture);
      await f.screenshot({ path: join(OUT, `${vp.width}-${fixture}-${sys}.png`) });
    }
    report.push({ viewport: `${vp.width}×${vp.height}`, plates: boxes.length, overflow, errors: errors.length, minLabelPx: minFont, saturnLit: lit });
    await page.close();
  }
} finally {
  await browser.close();
}
console.log(JSON.stringify({ screenshots: OUT, report }, null, 2));
if (failures.length) {
  console.error('FAIL\n' + failures.join('\n'));
  process.exit(1);
}
console.log('visual smoke: pass');
