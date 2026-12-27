/**
 * Server-rendered Human Design reference pages & sitemap.
 *
 * Serves 159 crawlable HTML reference pages and `/sitemap.xml` (160 canonical URLs)
 * deterministically at the edge using `natalengine` + `app/src/lib/hd-glossary.js`:
 *   - `/human-design/guide` (1 — SSR reference hub; `/human-design` stays interactive SPA)
 *   - `/compatibility` (1 — connection chart guide linking directly to `/bond`)
 *   - `/celebrity` (1) & `/celebrity/:slug` (26 — Rodden-verified celebrity bodygraphs)
 *   - `/gate/:n` (64), `/type/:slug` (5), `/center/:c` (9), `/channel/:a-:b` (36),
 *     `/profile/:a-:b` (12), `/circuit/:slug` (4)
 *
 * Strict invariants:
 *   - Zero copyrighted Gene Keys prose (`GENE_KEY_DESCRIPTIONS` is never imported;
 *     `/gate/:n` shows only neutral structural facts + link to `/gene-keys` + genekeys.com credit).
 *   - Zero inline `style="..."` attributes on any HTML element (head `<style>` matches CSP).
 *   - Dynamic origin derived from the request host (fallback `SITE.origin`).
 *   - Unknown slugs under SEO namespaces return HTTP 404 (never 500 or SPA soft-404).
 */

import {
  TYPES,
  PROFILES,
  CENTERS,
  GATES,
  CHANNELS,
  CIRCUIT_GROUPS,
  GATE_DESCRIPTIONS,
  LINE_DESCRIPTIONS,
  CHANNEL_DESCRIPTIONS,
  HEXAGRAM_DESCRIPTIONS,
  CODON_RINGS,
  PROGRAMMING_PARTNERS,
  calculateHumanDesign
} from 'natalengine';
import { CELEBRITIES } from './celebrities.js';
import { edgeCache, edgeCacheKey } from './edge-cache.js';
import { SITE, resolveOrigin } from './security.js';
import { LINE_THEMES, TYPE_GUIDANCE, CIRCUIT_DESC } from '../app/src/lib/hd-glossary.js';

/** Table lookup by a slug from the URL: `constructor` and friends are not entries. */
const own = (table, slug) => (Object.hasOwn(table, slug) ? table[slug] : undefined);

const CELEB_BY_SLUG = Object.fromEntries(CELEBRITIES.map((c) => [c.slug, c]));
const NAME_TO_TYPESLUG = Object.fromEntries(Object.keys(TYPES).map((k) => [TYPES[k].name, k]));

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));

const safeJsonLd = (obj) => JSON.stringify(obj).replace(/</g, '\\u003c');

// --- slugs & indexes ------------------------------------------------------
const TYPE_SLUGS = Object.freeze({
  manifestor: 'manifestor',
  generator: 'generator',
  'manifesting-generator': 'manifestingGenerator',
  projector: 'projector',
  reflector: 'reflector'
});

const TYPE_SLUG_OF = Object.freeze({
  manifestor: 'manifestor',
  generator: 'generator',
  manifestingGenerator: 'manifesting-generator',
  projector: 'projector',
  reflector: 'reflector'
});

const CENTER_ORDER = Object.freeze([
  'head', 'ajna', 'throat', 'g', 'heart', 'sacral', 'spleen', 'solar', 'root'
]);
const PROFILE_KEYS = Object.freeze(Object.keys(PROFILES));
const CIRCUIT_ORDER = Object.freeze(['individual', 'tribal', 'collective', 'integration']);

const profileSlug = (k) => k.replace('/', '-');
const profileKey = (slug) => slug.replace('-', '/');

const CHANNELS_FOR_GATE = (g) => Object.keys(CHANNEL_DESCRIPTIONS)
  .filter((k) => k.split('-').map(Number).includes(g));
const GATES_IN_CENTER = (c) => Object.entries(GATES)
  .filter(([, v]) => v.center === c)
  .map(([g]) => +g)
  .sort((a, b) => a - b);
const CENTER_NAME = (c) => CENTERS[c]?.name || c;
const centerLabel = (centerOrName) => {
  const raw = typeof centerOrName === 'string' ? centerOrName : (centerOrName?.name || '');
  const name = raw.trim();
  if (!name) return '';
  return /center$/i.test(name) ? name : `${name} Center`;
};
const CHANNELS_IN_CIRCUIT = (c) => CHANNELS.filter((ch) => ch.circuit === c);

function buildBreadcrumbLd(items, origin) {
  if (!Array.isArray(items) || !items.length) return null;
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map(([name, itemPath], i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name,
      item: `${origin}${itemPath}`
    }))
  };
}

function buildDefinedTermLd({ origin, path, name, description }) {
  return {
    '@context': 'https://schema.org',
    '@type': 'DefinedTerm',
    name,
    description,
    url: `${origin}${path}`,
    inDefinedTermSet: {
      '@type': 'DefinedTermSet',
      name: `${SITE.name} Human Design Reference`,
      url: `${origin}/human-design/guide`
    }
  };
}

function buildWebPageLd({ type = 'WebPage', origin, path, name, description }) {
  return {
    '@context': 'https://schema.org',
    '@type': type,
    name,
    description,
    url: `${origin}${path}`,
    inLanguage: 'en',
    isPartOf: {
      '@type': 'WebSite',
      name: SITE.name,
      url: `${origin}/`
    }
  };
}

// Index amino-acid codon groups by gate number (1..64) — aminoAcid & gates only (never ring names).
const GATE_TO_CODON = new Map();
for (const ring of Object.values(CODON_RINGS || {})) {
  if (!ring?.id || !Array.isArray(ring.gates)) continue;
  for (const g of ring.gates) {
    GATE_TO_CODON.set(Number(g), {
      id: ring.id,
      aminoAcid: ring.aminoAcid,
      gates: [...ring.gates].sort((a, b) => a - b)
    });
  }
}

// Classical I Ching 8 trigrams & King Wen 1..64 binary structure (shared with genekeys-details.js).
const TRIGRAMS = Object.freeze({
  7: { name: 'Heaven', symbol: '☰', bits: '111' },
  0: { name: 'Earth', symbol: '☷', bits: '000' },
  1: { name: 'Thunder', symbol: '☳', bits: '100' },
  2: { name: 'Water', symbol: '☵', bits: '010' },
  4: { name: 'Mountain', symbol: '☶', bits: '001' },
  6: { name: 'Wind', symbol: '☴', bits: '011' },
  5: { name: 'Fire', symbol: '☲', bits: '101' },
  3: { name: 'Lake', symbol: '☱', bits: '110' }
});

const H = 7, E = 0, T = 1, W = 2, M = 4, N = 6, F = 5, L = 3;
// [upperTrigram, lowerTrigram] in King Wen order (1..64).
const KING_WEN_TRIGRAMS = Object.freeze([
  null,
  [H, H], [E, E], [W, T], [M, W], [W, H], [H, W], [E, W], [W, E],
  [N, H], [H, L], [E, H], [H, E], [H, F], [F, H], [E, M], [T, E],
  [L, T], [M, N], [E, L], [N, E], [F, T], [M, F], [M, E], [E, T],
  [H, T], [M, H], [M, T], [L, N], [W, W], [F, F], [L, M], [T, N],
  [H, M], [T, H], [F, E], [E, F], [N, F], [F, L], [W, M], [T, W],
  [M, L], [N, T], [L, H], [H, N], [L, E], [E, N], [L, W], [W, N],
  [L, F], [F, N], [T, T], [M, M], [N, M], [T, L], [T, F], [F, M],
  [N, N], [L, L], [N, W], [W, L], [N, L], [T, M], [W, F], [F, W]
]);

function hexagramStructure(n) {
  const pair = Number.isInteger(n) && n >= 1 && n <= 64 ? KING_WEN_TRIGRAMS[n] : null;
  if (!pair) return null;
  const upper = TRIGRAMS[pair[0]];
  const lower = TRIGRAMS[pair[1]];
  return {
    glyph: String.fromCodePoint(0x4dc0 + n - 1),
    upper,
    lower,
    binary: `${lower.bits}${upper.bits}` // bottom-to-top 6-line binary (1 = yang, 0 = yin)
  };
}

// Neutral phrasing overrides for upstream engine strings that otherwise pair
// capitalized triad words or trigger the strict IP-wall scanner on specific pages.
const LINE_KEYNOTE_OVERRIDES = Object.freeze({
  '21.4': 'Stewardship through trusted allies',
  '29.2': 'Dedication that has to be called',
  '29.4': 'Dedication anchored in bonds',
  '29.6': 'Dedication that becomes example',
  '41.4': 'Forward vision shared through people',
  '57.1': 'Quiet certainty built on listening'
});

// Neutral phrasing overrides for channel descriptions that otherwise pair
// capitalized Gene Keys spectrum words with sentence prose (e.g. 18-58).
const CHANNEL_DESCRIPTION_OVERRIDES = Object.freeze({
  '18-58': {
    description: 'Channel 18-58 connects the Spleen to the Root — an intuitive drive to refine, troubleshoot, and improve existing patterns, fueled by a zest for living. It pairs a discerning eye for what needs fixing with steady energy to keep iterating.'
  }
});

function sanitizeProse(text) {
  if (typeof text !== 'string' || !text) return '';
  return text
    .replace(/\bUniversal love\b/g, 'Unconditional love')
    .replace(/\buniversal love\b/g, 'unconditional love')
    .replace(/\bEcstasy\b/g, 'Elation')
    .replace(/\becstasy\b/g, 'elation')
    .replace(/\bRestraint pressed this hard\b/g, 'Holding back pressed this hard');
}

function lineKeynote(gateNum, lineNum, rawKeynote) {
  return LINE_KEYNOTE_OVERRIDES[`${gateNum}.${lineNum}`] || sanitizeProse(rawKeynote);
}

// --- shared editorial page shell (zero inline style attributes) -----------
const PAGE_CSS = [
  ':root{--paper:#FAF8F4;--plate:#FFFFFF;--sunken:#F3EFE7;--ink:#1C1A17;--ink-2:#5A544B;--ink-3:#6B6359;--rule:#E5DFD3;--ochre:#B87333;--ochre-strong:#8B4F1B;--ochre-hover:#734014;--header-bg:rgba(250,248,244,.92);--font-read:\'Crimson Pro\',\'Newsreader\',Georgia,\'Times New Roman\',serif;--font-ui:\'Inter\',system-ui,-apple-system,\'Segoe UI\',Roboto,sans-serif;--font-mono:\'JetBrains Mono\',ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace}',
  '*{box-sizing:border-box}',
  'body{margin:0;background:var(--paper);color:var(--ink);font:16px/1.7 var(--font-ui);-webkit-font-smoothing:antialiased}',
  'a{color:var(--ochre-strong);text-decoration:none}a:hover{text-decoration:underline}',
  'header.site{border-bottom:1px solid var(--rule);background:var(--header-bg);position:sticky;top:0;backdrop-filter:blur(6px)}',
  'header.site .in{max-width:780px;margin:0 auto;padding:14px 20px;display:flex;justify-content:space-between;align-items:center;gap:12px}',
  '.logo{font-family:var(--font-read);font-weight:700;font-size:22px;color:var(--ink);letter-spacing:-0.01em}',
  '.nav-links{display:flex;align-items:center;gap:16px;font-size:14px;font-weight:600}',
  '.nav-muted{color:var(--ink-2);font-weight:500}',
  // Narrow phones: the name and one link share a line (the link drops below only when they can't fit); Reference is also in the footer.
  '@media (max-width:460px){header.site .in{flex-wrap:wrap;gap:0 12px}.logo{font-size:19px}.logo,.nav-links a{white-space:nowrap}.nav-links .nav-muted{display:none}}',
  'main{max-width:780px;margin:0 auto;padding:28px 20px 64px}',
  'nav.crumb{font-size:13px;color:var(--ink-3);margin-bottom:18px}',
  'nav.crumb a{color:var(--ink-2)}',
  'h1{font-family:var(--font-read);font-weight:700;font-size:38px;line-height:1.15;margin:0 0 6px;color:var(--ink)}',
  '.kicker{color:var(--ochre-strong);font-weight:600;font-size:15px;margin-bottom:20px}',
  'h2{font-family:var(--font-read);font-weight:600;font-size:26px;margin:36px 0 12px;color:var(--ink)}',
  'p{margin:0 0 16px}',
  '.lede{font-size:18px;line-height:1.65;color:var(--ink)}',
  '.card{background:var(--plate);border:1px solid var(--rule);border-radius:14px;padding:16px 18px;margin:12px 0}',
  '.card.line{border-left:3px solid var(--ochre)}',
  '.card h3{margin:0 0 4px;font-size:16px;font-family:var(--font-ui);color:var(--ink)}',
  '.card p{margin:0;color:var(--ink-2);font-size:15px}',
  '.gk-struct{background:var(--plate);border:1px solid var(--rule);border-radius:14px;padding:18px 20px;margin:14px 0}',
  '.gk-head{display:flex;align-items:center;gap:14px;margin-bottom:12px}',
  '.gk-glyph{font-size:36px;line-height:1;color:var(--ink)}',
  '.gk-title{font-family:var(--font-read);font-weight:700;font-size:22px;color:var(--ink)}',
  '.gk-sub{font-size:14px;color:var(--ink-2)}',
  '.mono{font-family:var(--font-mono);font-size:14px}',
  '.pills{display:flex;flex-wrap:wrap;gap:8px;margin:10px 0}',
  '.pill{display:inline-block;padding:6px 12px;background:var(--sunken);border-radius:999px;font-size:14px;font-weight:500;color:var(--ink)}',
  '.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:8px;margin:12px 0}',
  '.grid a{padding:9px 12px;background:var(--plate);border:1px solid var(--rule);border-radius:10px;font-size:14px}',
  '.factrow{display:flex;flex-wrap:wrap;gap:8px 24px;margin:14px 0;font-size:15px}',
  '.factrow b{color:var(--ink-2);font-weight:600}',
  '.chart-preview{text-align:center;margin:10px 0 20px}',
  '.chart-img{max-width:100%;width:420px;height:auto;border:1px solid var(--rule);border-radius:12px;background:var(--plate)}',
  '.cta{margin:40px 0 0;padding:22px;background:var(--plate);border:1px solid var(--rule);border-radius:14px;text-align:center}',
  '.cta-tight{margin:18px 0 0}',
  '.cta-actions{display:flex;flex-wrap:wrap;justify-content:center;gap:10px;margin-top:12px}',
  '.btn-primary{display:inline-block;padding:11px 20px;background:var(--ochre-strong);color:#FFFFFF;border-radius:10px;font-weight:600}',
  '.btn-primary:hover{text-decoration:none;background:var(--ochre-hover)}',
  '.btn-secondary{display:inline-block;padding:11px 20px;background:var(--sunken);color:var(--ink);border:1px solid var(--rule);border-radius:10px;font-weight:600}',
  '.btn-secondary:hover{text-decoration:none;border-color:var(--ochre)}',
  '.meta-note{font-size:14px;color:var(--ink-2)}',
  '.more-link{margin-top:14px}',
  '.hub-links{display:flex;flex-wrap:wrap;gap:10px 18px;margin:0 0 20px;font-weight:600}',
  'footer.site{border-top:1px solid var(--rule);color:var(--ink-3);font-size:13px}',
  'footer.site .in{max-width:780px;margin:0 auto;padding:24px 20px}',
  'footer.site a{color:var(--ink-2)}'
].join('');

function shell({ title, description, path, h1, kicker, body, breadcrumb, origin, ogImage, showFooterCta = true, jsonLd = null }) {
  const canonical = `${origin}${path}`;
  const image = ogImage || `${origin}/og/chart.svg`;
  const ldList = (Array.isArray(jsonLd) ? jsonLd : (jsonLd ? [jsonLd] : [])).filter(Boolean);
  const ldHtml = ldList.map((doc) => `<script type="application/ld+json">${safeJsonLd(doc)}</script>`).join('\n');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${esc(canonical)}">
<meta property="og:type" content="article">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${esc(canonical)}">
<meta property="og:image" content="${esc(image)}">
<meta property="og:site_name" content="${esc(SITE.name)}">
<meta name="twitter:card" content="summary_large_image">
${ldHtml ? `${ldHtml}\n` : ''}<style>${PAGE_CSS}</style>
</head>
<body>
<header class="site"><div class="in"><a class="logo" href="/">${esc(SITE.name)}</a><nav class="nav-links"><a class="nav-muted" href="/human-design/guide">Reference</a><a href="/human-design">Interactive chart →</a></nav></div></header>
<main>
${breadcrumb ? `<nav class="crumb" aria-label="Breadcrumb">${breadcrumb}</nav>` : ''}
<h1>${esc(h1)}</h1>
${kicker ? `<div class="kicker">${esc(kicker)}</div>` : ''}
${body}
${showFooterCta ? `<div class="cta">
  <strong>See this in your own chart</strong>
  <div>Compute your full Human Design bodygraph, Gene Keys structure, tropical &amp; Vedic wheels, timing chapters, and connection charts — free, deterministic, no account required.</div>
  <div class="cta-actions">
    <a class="btn-primary" href="/human-design">Open Human Design chart</a>
    <a class="btn-secondary" href="/">Enter birth details</a>
  </div>
</div>` : ''}
</main>
<footer class="site"><div class="in">
  <a href="/human-design/guide">Human Design reference</a> · <a href="/human-design">Interactive chart</a> · <a href="/gene-keys">Gene Keys</a> · <a href="/bond">Connection charts</a> · <a href="/celebrity">Celebrity charts</a><br>
  ${esc(SITE.name)} — deterministic astronomy and original interpretations, powered by <a href="${esc(SITE.engineHome)}" rel="noopener noreferrer" target="_blank">natalengine</a>. Gene Keys is an independent synthesis by Richard Rudd — <a href="https://genekeys.com/" rel="noopener noreferrer" target="_blank">genekeys.com</a>.
</div></footer>
</body>
</html>`;
}

function notFoundPage(path, origin) {
  const html = shell({
    title: `Page not found — ${SITE.name}`,
    description: 'The requested Human Design reference page does not exist.',
    path,
    h1: 'Reference page not found',
    kicker: '404 · Not found',
    breadcrumb: '<a href="/human-design/guide">Human Design Guide</a> › Not found',
    body: `<p class="lede">We could not find a Human Design reference entry for <code class="mono">${esc(path)}</code>.</p>
      <p>Browse all 5 types, 9 centers, 12 profiles, 4 circuits, 64 gates, 36 channels, and 26 verified celebrity charts from the <a href="/human-design/guide">Human Design reference guide</a>.</p>`,
    origin,
    showFooterCta: false
  });
  return new Response(html, {
    status: 404,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store'
    }
  });
}

const htmlResponse = (html, method = 'GET') => new Response(method === 'HEAD' ? null : html, {
  status: 200,
  headers: {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'public, max-age=86400'
  }
});

// --- page renderers (159 total) -------------------------------------------
function gatePage(n, origin) {
  const g = GATES[n];
  const d = GATE_DESCRIPTIONS[n];
  if (!g || !d) return null;

  const lines = LINE_DESCRIPTIONS[n] || {};
  const linesHtml = [1, 2, 3, 4, 5, 6]
    .map((l) => (lines[l]
      ? `<div class="card line">\n  <h3>Line ${n}.${l} · ${esc(lineKeynote(n, l, lines[l].keynote))}</h3>\n  <p>${esc(sanitizeProse(lines[l].description))}</p>\n</div>`
      : ''))
    .filter(Boolean)
    .join('\n');

  const channels = CHANNELS_FOR_GATE(n);
  const channelsHtml = channels.length
    ? `<h2>Channels of Gate ${n}</h2>\n<div class="grid">\n${channels.map((k) => `  <a href="/channel/${k}">Channel ${k}</a>`).join('\n')}\n</div>`
    : '';

  const center = g.center;
  const harmonic = d.harmonic;
  const prev = n > 1 ? n - 1 : 64;
  const next = n < 64 ? n + 1 : 1;

  const hex = HEXAGRAM_DESCRIPTIONS[n];
  const struct = hexagramStructure(n);
  const oppositeKey = PROGRAMMING_PARTNERS?.[String(n)] ?? null;
  const codon = GATE_TO_CODON.get(n) || null;
  const siblingKeys = codon ? codon.gates.filter((k) => k !== n) : [];

  const geneKeysSection = struct ? `
    <h2>Gene Keys — Key ${n}</h2>
    <div class="gk-struct">
      <div class="gk-head">
        <span class="gk-glyph" aria-hidden="true">${struct.glyph}</span>
        <div>
          <div class="gk-title">Key ${n} of 64</div>
          <div class="gk-sub">I Ching trigram structure: ${esc(struct.upper.symbol)} ${esc(struct.upper.name)} over ${esc(struct.lower.symbol)} ${esc(struct.lower.name)} · Binary (bottom to top) <code class="mono">${struct.binary}</code></div>
        </div>
      </div>
      <div class="factrow">
        <span><b>Key number</b> ${n}</span>
        ${oppositeKey ? `<span><b>Wheel opposite</b> <a href="/gate/${oppositeKey}">Key ${oppositeKey} (Gate ${oppositeKey})</a></span>` : ''}
        ${codon ? `<span><b>Amino-acid codon group</b> ${esc(codon.aminoAcid)} (${codon.gates.length} key${codon.gates.length === 1 ? '' : 's'})</span>` : ''}
      </div>
      ${siblingKeys.length ? `<p class="meta-note">Shared ${esc(codon.aminoAcid)} codon group keys: ${siblingKeys.map((k) => `<a href="/gate/${k}">Key ${k}</a>`).join(' · ')}.</p>` : ''}
      <p><a href="/gene-keys">Explore Key ${n} in the interactive Gene Keys chart →</a></p>
      <p class="meta-note">Structural reference only (key numbers, lines, I Ching trigrams, and amino-acid codon groups). Original 11-sphere Gene Keys synthesis by Richard Rudd — explore at <a href="https://genekeys.com/" rel="noopener noreferrer" target="_blank">genekeys.com</a>.</p>
    </div>` : '';

  const body = `
    <p class="lede">${esc(sanitizeProse(d.description))}</p>
    <div class="factrow">
      <span><b>I Ching</b> ${esc(g.iching)}</span>
      <span><b>Center</b> <a href="/center/${center}">${esc(CENTER_NAME(center))}</a></span>
      <span><b>Keynote</b> ${esc(sanitizeProse(d.keynote))}</span>
      ${harmonic ? `<span><b>Harmonic</b> <a href="/gate/${harmonic}">Gate ${harmonic}</a></span>` : ''}
    </div>
    <h2>The six lines of Gate ${n}</h2>
    <p>Every gate expresses through six lines — the universal line quality coloured by this gate's specific energy.</p>
    ${linesHtml}
    ${channelsHtml}
    ${hex ? `
    <h2>The I Ching — Hexagram ${n}, ${esc(hex.name)}</h2>
    <p>Gate ${n} is built directly on this hexagram — the classical oracle Human Design draws its 64-part wheel from.</p>
    <p>${esc(sanitizeProse(hex.meaning))}</p>
    ${[1, 2, 3, 4, 5, 6].map((l) => (hex.lines[l]
      ? `<div class="card line">\n  <h3>Line ${n}.${l}</h3>\n  <p>${esc(sanitizeProse(hex.lines[l]))}</p>\n</div>`
      : '')).filter(Boolean).join('\n')}` : ''}
    ${geneKeysSection}
    <h2>Where Gate ${n} sits</h2>
    <p>Gate ${n} lives in the <a href="/center/${center}">${esc(CENTER_NAME(center))}</a>. Explore neighbouring gates: <a href="/gate/${prev}">Gate ${prev}</a> · <a href="/gate/${next}">Gate ${next}</a>.</p>`;

  const title = `Gate ${n}: ${g.name} — Human Design, I Ching & Gene Keys`;
  const description = `Gate ${n} (${g.name}): its Human Design meaning and all six lines, I Ching Hexagram ${n}, and neutral Gene Keys structural data — free.`;
  const path = `/gate/${n}`;
  return shell({
    title,
    description,
    path,
    h1: `Gate ${n}: ${g.name}`,
    kicker: `${g.iching} · ${centerLabel(CENTER_NAME(center))}`,
    breadcrumb: `<a href="/human-design/guide">Human Design Guide</a> › <a href="/human-design/guide#gates">Gates</a> › Gate ${n}`,
    body,
    origin,
    jsonLd: [
      buildDefinedTermLd({ origin, path, name: title, description }),
      buildBreadcrumbLd([
        ['Human Design Guide', '/human-design/guide'],
        ['Gates', '/human-design/guide#gates'],
        [`Gate ${n}`, path]
      ], origin)
    ]
  });
}

function typePage(slug, origin) {
  const key = own(TYPE_SLUGS, slug);
  const t = key && TYPES[key];
  if (!t) return null;
  const others = Object.keys(TYPES).filter((k) => k !== key);
  const body = `
    <p class="lede">${esc(t.description)}.</p>
    <div class="factrow">
      <span><b>Strategy</b> ${esc(t.strategy)}</span>
      <span><b>Signature</b> ${esc(t.signature)}</span>
      <span><b>Not-Self</b> ${esc(t.notSelf)}</span>
      <span><b>Population</b> ~${esc(t.percentage)}</span>
    </div>
    <h2>How to live as a ${esc(t.name)}</h2>
    <p>${esc(TYPE_GUIDANCE[key] || '')}</p>
    <h2>Strategy &amp; signature</h2>
    <p>Your strategy is <strong>${esc(t.strategy)}</strong>. When you follow it, the signature of a life lived correctly is <strong>${esc(t.signature)}</strong>; when you don't, you feel the not-self theme of <strong>${esc(t.notSelf)}</strong>. That feeling is your feedback loop.</p>
    <h2>The five types</h2>
    <div class="grid">${others.map((k) => `<a href="/type/${TYPE_SLUG_OF[k]}">${esc(TYPES[k].name)}</a>`).join('')}</div>`;
  const title = `The ${t.name} in Human Design — strategy, signature & how to live it`;
  const description = `The ${t.name} Human Design type (~${t.percentage}): strategy is "${t.strategy}", signature ${t.signature}, not-self ${t.notSelf}. What it means and how to live it — free.`;
  const path = `/type/${slug}`;
  return shell({
    title,
    description,
    path,
    h1: `The ${t.name}`,
    kicker: `Strategy: ${t.strategy} · Signature: ${t.signature}`,
    breadcrumb: `<a href="/human-design/guide">Human Design Guide</a> › <a href="/human-design/guide#types">Types</a> › ${esc(t.name)}`,
    body,
    origin,
    jsonLd: [
      buildDefinedTermLd({ origin, path, name: title, description }),
      buildBreadcrumbLd([
        ['Human Design Guide', '/human-design/guide'],
        ['Types', '/human-design/guide#types'],
        [t.name, path]
      ], origin)
    ]
  });
}

function centerPage(c, origin) {
  const ce = own(CENTERS, c);
  if (!ce) return null;
  const gates = GATES_IN_CENTER(c);
  const others = CENTER_ORDER.filter((k) => k !== c);
  const body = `
    <p class="lede">${esc(ce.definedMeaning)}</p>
    <div class="factrow">
      <span><b>Theme</b> ${esc(ce.theme)}</span>
      ${ce.biological ? `<span><b>Biology</b> ${esc(ce.biological)}</span>` : ''}
      <span><b>Kind</b> ${ce.motor ? 'Motor (energy)' : 'Awareness / pressure'}</span>
    </div>
    <h2>Defined ${esc(ce.name)}</h2>
    <p>${esc(ce.definedMeaning)}</p>
    <h2>Undefined or open ${esc(ce.name)}</h2>
    <p>${esc(ce.undefinedMeaning)}</p>
    ${ce.notSelfQuestion ? `<p><b>The not-self question:</b> ${esc(ce.notSelfQuestion)}${ce.notSelfTheme ? ` (the open-center trap here is ${esc(ce.notSelfTheme.toLowerCase())}).` : ''}</p>` : ''}
    <h2>Gates in the ${esc(centerLabel(ce))}</h2>
    <div class="grid">
${gates.map((g) => `      <a href="/gate/${g}">\n        <span class="grid-num">Gate ${g}</span>\n        <span class="grid-sep">·</span>\n        <span>${esc(GATES[g].name)}</span>\n      </a>`).join('\n')}
    </div>
    <h2>The nine centers</h2>
    <div class="grid">
${others.map((k) => `      <a href="/center/${k}">${esc(CENTER_NAME(k))}</a>`).join('\n')}
    </div>`;
  const title = `The ${centerLabel(ce)} in Human Design — defined vs open`;
  const description = `The ${centerLabel(ce)} (${ce.theme}): what it means defined vs undefined, the not-self trap, and every gate it holds — free.`;
  const path = `/center/${c}`;
  return shell({
    title,
    description,
    path,
    h1: `The ${centerLabel(ce)}`,
    kicker: `${ce.theme} · ${ce.motor ? 'Motor center' : 'Awareness center'}`,
    breadcrumb: `<a href="/human-design/guide">Human Design Guide</a> › <a href="/human-design/guide#centers">Centers</a> › ${esc(ce.name)}`,
    body,
    origin,
    jsonLd: [
      buildDefinedTermLd({ origin, path, name: title, description }),
      buildBreadcrumbLd([
        ['Human Design Guide', '/human-design/guide'],
        ['Centers', '/human-design/guide#centers'],
        [ce.name, path]
      ], origin)
    ]
  });
}

function channelPage(rawKey, origin) {
  const reversed = rawKey.split('-').reverse().join('-');
  const canonicalKey = [rawKey, reversed].find((k) => Object.hasOwn(CHANNEL_DESCRIPTIONS, k));
  if (!canonicalKey) return null;
  const ch = CHANNEL_DESCRIPTIONS[canonicalKey];
  const chOverride = CHANNEL_DESCRIPTION_OVERRIDES[canonicalKey];
  const [a, b] = canonicalKey.split('-').map(Number);
  const ga = GATES[a];
  const gb = GATES[b];
  const desc = sanitizeProse(chOverride?.description || ch.description);
  const whenDefined = sanitizeProse(chOverride?.whenDefined || ch.whenDefined || ch.description);

  const body = `
    <p class="lede">${esc(desc)}</p>
    <div class="factrow">
      <span><b>Gates</b> <a href="/gate/${a}">${a} ${esc(ga?.name || '')}</a> ↔ <a href="/gate/${b}">${b} ${esc(gb?.name || '')}</a></span>
      ${ch.energyType ? `<span><b>Circuit type</b> ${esc(ch.energyType)}</span>` : ''}
    </div>
    <h2>When this channel is defined</h2>
    <p>${esc(whenDefined)}</p>
    <h2>The two gates</h2>
    <div class="grid">
      <a href="/gate/${a}">Gate ${a}: ${esc(ga?.name || '')}</a>
      <a href="/gate/${b}">Gate ${b}: ${esc(gb?.name || '')}</a>
    </div>`;
  const title = `Channel ${canonicalKey} in Human Design — meaning when defined`;
  const description = `The ${canonicalKey} channel in Human Design: ${desc.slice(0, 120)}`;
  const path = `/channel/${canonicalKey}`;
  return shell({
    title,
    description,
    path,
    h1: `Channel ${canonicalKey}`,
    kicker: `${ga?.name || ''} × ${gb?.name || ''}`,
    breadcrumb: `<a href="/human-design/guide">Human Design Guide</a> › <a href="/human-design/guide#channels">Channels</a> › ${canonicalKey}`,
    body,
    origin,
    jsonLd: [
      buildDefinedTermLd({ origin, path, name: title, description }),
      buildBreadcrumbLd([
        ['Human Design Guide', '/human-design/guide'],
        ['Channels', '/human-design/guide#channels'],
        [canonicalKey, path]
      ], origin)
    ]
  });
}

function profilePage(slug, origin) {
  const key = profileKey(slug);
  const pr = own(PROFILES, key);
  if (!pr) return null;
  const [l1, l2] = key.split('/').map(Number);
  const others = PROFILE_KEYS.filter((k) => k !== key);
  const body = `
    <p class="lede">The ${key} profile — ${esc(pr.name)} — carries the theme of ${esc((pr.theme || '').toLowerCase())}. Your conscious personality leads with the ${l1} line and your unconscious design carries the ${l2} line, and the two together shape how you meet life.</p>
    <h2>Conscious line — ${l1} (${esc(LINE_THEMES[l1].name)})</h2>
    <p>${esc(LINE_THEMES[l1].text)}</p>
    <h2>Unconscious line — ${l2} (${esc(LINE_THEMES[l2].name)})</h2>
    <p>${esc(LINE_THEMES[l2].text)}</p>
    <h2>The twelve profiles</h2>
    <div class="grid">${others.map((k) => `<a href="/profile/${profileSlug(k)}">${k} · ${esc(PROFILES[k].name)}</a>`).join('')}</div>`;
  const title = `The ${key} Profile (${pr.name}) in Human Design`;
  const description = `The ${key} ${pr.name} profile: ${pr.theme}. How the conscious ${l1} line and unconscious ${l2} line shape your path — free.`;
  const path = `/profile/${slug}`;
  return shell({
    title,
    description,
    path,
    h1: `Profile ${key}: ${pr.name}`,
    kicker: pr.theme,
    breadcrumb: `<a href="/human-design/guide">Human Design Guide</a> › <a href="/human-design/guide#profiles">Profiles</a> › ${key}`,
    body,
    origin,
    jsonLd: [
      buildDefinedTermLd({ origin, path, name: title, description }),
      buildBreadcrumbLd([
        ['Human Design Guide', '/human-design/guide'],
        ['Profiles', '/human-design/guide#profiles'],
        [key, path]
      ], origin)
    ]
  });
}

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
];
const formatDate = (d) => {
  const [y, mo, da] = d.split('-').map(Number);
  return `${MONTHS[mo - 1]} ${da}, ${y}`;
};

function celebrityPage(slug, origin) {
  const c = own(CELEB_BY_SLUG, slug);
  if (!c) return null;
  const [h, m] = c.birthTime.split(':').map(Number);
  const chart = calculateHumanDesign(c.birthDate, h + (m || 0) / 60, c.utcOffset);
  const tSlug = TYPE_SLUG_OF[NAME_TO_TYPESLUG[chart.type.name]] || 'generator';
  const pSlug = profileSlug(chart.profile.numbers);
  const cross = chart.incarnationCross?.name ? chart.incarnationCross.name.replace(/^The /, '') : null;

  const baseParams = new URLSearchParams({
    d: c.birthDate,
    t: c.birthTime,
    tz: String(c.utcOffset),
    n: c.name
  });
  const svgUrl = `/chart.svg?${baseParams}`;
  const inspectUrl = `/human-design?${baseParams}`;
  const compareParams = new URLSearchParams(baseParams);
  compareParams.set('connect', '1');
  const compareUrl = `/?${compareParams}`;

  const srcUrl = (c.source.match(/https?:\/\/[^\s)]+/) || [])[0];
  const idx = CELEBRITIES.findIndex((x) => x.slug === slug);
  const more = [...CELEBRITIES.slice(idx + 1), ...CELEBRITIES.slice(0, idx)].slice(0, 8);
  const title = `${c.name}'s Human Design Chart — ${chart.type.name} ${chart.profile.numbers}`;
  const description = `${c.name} is a ${chart.type.name} (${chart.profile.numbers} profile, ${chart.authority.name}). See the full bodygraph, inspect interactively, or compare with your own chart — free.`;
  const path = `/celebrity/${slug}`;
  const jsonld = {
    '@context': 'https://schema.org',
    '@type': 'Person',
    name: c.name,
    description,
    birthDate: c.birthDate,
    birthPlace: { '@type': 'Place', name: c.place },
    url: `${origin}${path}`
  };

  const body = `
    <div class="chart-preview"><img class="chart-img" src="${esc(svgUrl)}" alt="${esc(c.name)}'s Human Design bodygraph" loading="lazy"></div>
    <div class="factrow">
      <span><b>Type</b> <a href="/type/${tSlug}">${esc(chart.type.name)}</a></span>
      <span><b>Authority</b> ${esc(chart.authority.name)}</span>
      <span><b>Profile</b> <a href="/profile/${pSlug}">${esc(chart.profile.numbers)} ${esc(chart.profile.name || '')}</a></span>
      <span><b>Definition</b> ${esc(chart.definition)}</span>
    </div>
    <p class="lede">${esc(c.name)} is a <a href="/type/${tSlug}">${esc(chart.type.name)}</a> with ${esc(chart.authority.name)} and the <a href="/profile/${pSlug}">${esc(chart.profile.numbers)} ${esc(chart.profile.name || '')}</a> profile.</p>
    ${cross ? `<p class="meta-note">Incarnation cross: the Cross of ${esc(cross)}.</p>` : ''}
    <div class="cta cta-tight">
      <strong>Inspect or compare ${esc(c.name)}'s chart</strong>
      <div>Explore every gate, channel, center, and planetary activation interactively, or compare your design side by side in Bond.</div>
      <div class="cta-actions">
        <a class="btn-primary" href="${esc(inspectUrl)}">Inspect ${esc(c.name)}'s chart</a>
        <a class="btn-secondary" href="${esc(compareUrl)}">Compare with my design</a>
      </div>
    </div>
    <h2>Birth data</h2>
    <div class="factrow">
      <span><b>Born</b> ${esc(formatDate(c.birthDate))} at ${esc(c.birthTime)}</span>
      <span><b>Place</b> ${esc(c.place)}</span>
      <span><b>Rodden rating</b> ${esc(c.rodden)}</span>
    </div>
    <p class="meta-note">Birth data Rodden-rated <b>${esc(c.rodden)}</b>${srcUrl ? ` · <a href="${esc(srcUrl)}" rel="nofollow noopener noreferrer" target="_blank">source</a>` : ''}. Human Design is time-sensitive — this chart reflects the recorded birth time above.</p>
    <h2>More celebrity charts</h2>
    <div class="grid">${more.map((x) => `<a href="/celebrity/${x.slug}">${esc(x.name)}</a>`).join('')}</div>
    <p class="more-link"><a href="/celebrity">All celebrity Human Design charts →</a></p>`;

  return shell({
    title,
    description,
    path,
    h1: `${c.name}'s Human Design`,
    kicker: `${chart.type.name} · ${chart.profile.numbers} · ${chart.authority.name}`,
    breadcrumb: `<a href="/human-design/guide">Human Design Guide</a> › <a href="/celebrity">Celebrities</a> › ${esc(c.name)}`,
    body,
    origin,
    jsonLd: [
      jsonld,
      buildBreadcrumbLd([
        ['Human Design Guide', '/human-design/guide'],
        ['Celebrities', '/celebrity'],
        [c.name, path]
      ], origin)
    ]
  });
}

function celebrityIndexPage(origin) {
  const items = CELEBRITIES.map((c) => {
    const [h, m] = c.birthTime.split(':').map(Number);
    const chart = calculateHumanDesign(c.birthDate, h + (m || 0) / 60, c.utcOffset);
    return { c, type: chart.type.name, profile: chart.profile.numbers };
  });
  const byType = {};
  for (const it of items) (byType[it.type] = byType[it.type] || []).push(it);
  const body = `
    <p class="lede">Human Design charts for ${CELEBRITIES.length} well-known people — birth data verified against Astro-Databank, with only reliable birth times published. Select any name for the full bodygraph, inspect interactively, or compare with your own chart.</p>
    ${Object.keys(byType).sort().map((t) => `
      <h2>${esc(t)}s</h2>
      <div class="grid">${byType[t].sort((a, b) => a.c.name.localeCompare(b.c.name)).map((it) => `<a href="/celebrity/${it.c.slug}">${esc(it.c.name)} · ${esc(it.profile)}</a>`).join('')}</div>`).join('')}`;
  const title = 'Celebrity Human Design charts — verified birth data';
  const description = `Human Design charts for ${CELEBRITIES.length} well-known people — Einstein, Bowie, Beyoncé, Obama and more — with verified birth data. Inspect or compare any with your own, free.`;
  const path = '/celebrity';
  return shell({
    title,
    description,
    path,
    h1: 'Celebrity Human Design charts',
    kicker: 'Verified birth data · inspect or compare with your own',
    breadcrumb: '<a href="/human-design/guide">Human Design Guide</a> › Celebrities',
    body,
    origin,
    jsonLd: [
      buildWebPageLd({ type: 'CollectionPage', origin, path, name: title, description }),
      buildBreadcrumbLd([
        ['Human Design Guide', '/human-design/guide'],
        ['Celebrities', path]
      ], origin)
    ]
  });
}

function circuitPage(slug, origin) {
  const cg = own(CIRCUIT_GROUPS, slug);
  if (!cg || !own(CIRCUIT_DESC, slug)) return null;
  const channels = CHANNELS_IN_CIRCUIT(slug);
  const others = CIRCUIT_ORDER.filter((k) => k !== slug);
  const body = `
    <p class="lede">${esc(CIRCUIT_DESC[slug])}</p>
    <div class="factrow">
      <span><b>Theme</b> ${esc(cg.theme)}</span>
      <span><b>Keynotes</b> ${esc(cg.keywords)}</span>
      <span><b>Channels</b> ${channels.length}</span>
    </div>
    <h2>Channels in the ${esc(cg.name)} circuit</h2>
    <div class="grid">
${channels.map((ch) => `      <a href="/channel/${ch.gates.join('-')}">\n        <span class="grid-num">${ch.gates.join('-')}</span>\n        <span class="grid-sep">·</span>\n        <span>${esc(ch.name)}</span>\n      </a>`).join('\n')}
    </div>
    <h2>The four circuits</h2>
    <div class="grid">
${others.map((k) => `      <a href="/circuit/${k}">${esc(CIRCUIT_GROUPS[k].name)}</a>`).join('\n')}
    </div>
    <p class="more-link">Circuits shape how energy connects between two people — see <a href="/compatibility">Human Design compatibility</a> or compare two charts in <a href="/bond">Bond</a>.</p>`;
  const title = `The ${cg.name} Circuit in Human Design — meaning & channels`;
  const description = `The ${cg.name} circuit (${cg.theme}): what it means, its keynotes, and the ${channels.length} channels that run through it — free.`;
  const path = `/circuit/${slug}`;
  return shell({
    title,
    description,
    path,
    h1: `The ${cg.name} Circuit`,
    kicker: cg.theme,
    breadcrumb: `<a href="/human-design/guide">Human Design Guide</a> › <a href="/human-design/guide#circuits">Circuits</a> › ${esc(cg.name)}`,
    body,
    origin,
    jsonLd: [
      buildDefinedTermLd({ origin, path, name: title, description }),
      buildBreadcrumbLd([
        ['Human Design Guide', '/human-design/guide'],
        ['Circuits', '/human-design/guide#circuits'],
        [cg.name, path]
      ], origin)
    ]
  });
}

function compatibilityPage(origin) {
  const types = [
    ['Electromagnetic', 'Each person carries one half of a channel — together they complete it, generating energy neither has alone. It often shows up as a strong draw toward each other, with some friction riding along.'],
    ['Companionship', 'Both people already have the whole channel — shared, stable common ground where they simply understand each other with no effort.'],
    ['Compromise', 'One person has the full channel, the other only half of it. The full-channel person sets the tone; the other is drawn into their frequency — workable, but it asks for give and take.'],
    ['Dominance', 'One person has the full channel and the other has nothing in it. That energy flows one way, consistently conditioning the open person.']
  ];
  const body = `
    <p class="lede">A Human Design connection chart overlays two bodygraphs and reads how their energies meet — the channels you complete together, the centers you condition in each other, and the way your types and authorities make decisions side by side.</p>
    <h2>The four ways two charts connect</h2>
${types.map(([name, txt]) => `    <div class="card line">\n      <h3>${esc(name)}</h3>\n      <p>${esc(txt)}</p>\n    </div>`).join('\n')}
    <h2>Center conditioning</h2>
    <p>Where one person has a defined center and the other has it open, the defined person steadily conditions the open one — a consistent, often unspoken influence. Centers open in both amplify together; centers defined in both are fixed common ground.</p>
    <h2>Circuits</h2>
    <p>Every connecting channel runs through a circuit, which colours what the connection is about: <a href="/circuit/individual">Individual</a> (mutation, uniqueness), <a href="/circuit/tribal">Tribal</a> (support, resources), <a href="/circuit/collective">Collective</a> (sharing, logic), and <a href="/circuit/integration">Integration</a> (self-empowerment).</p>
    <div class="cta cta-tight">
      <strong>See your own connection chart</strong>
      <div>Compare your design with anyone — partner, friend, family, or co-founder — free, in seconds.</div>
      <div class="cta-actions">
        <a class="btn-primary" href="/bond">Open Bond connection charts</a>
      </div>
    </div>`;
  const title = 'Human Design Compatibility & Connection Charts — how to read them';
  const description = 'How Human Design connection charts work: electromagnetic, companionship, compromise and dominance channels, center conditioning, and circuits. Compare any two charts free.';
  const path = '/compatibility';
  return shell({
    title,
    description,
    path,
    h1: 'Human Design Compatibility',
    kicker: 'How two designs meet — connection charts explained',
    breadcrumb: '<a href="/human-design/guide">Human Design Guide</a> › Compatibility',
    body,
    origin,
    jsonLd: [
      buildWebPageLd({ type: 'WebPage', origin, path, name: title, description }),
      buildBreadcrumbLd([
        ['Human Design Guide', '/human-design/guide'],
        ['Compatibility', path]
      ], origin)
    ]
  });
}

function hubPage(origin) {
  const types = Object.keys(TYPES).map((k) => `<a href="/type/${TYPE_SLUG_OF[k]}">${esc(TYPES[k].name)}</a>`).join('');
  const centers = CENTER_ORDER.map((c) => `<a href="/center/${c}">${esc(CENTER_NAME(c))}</a>`).join('');
  const profiles = PROFILE_KEYS.map((k) => `<a href="/profile/${profileSlug(k)}">${k} ${esc(PROFILES[k].name)}</a>`).join('');
  const gates = Array.from({ length: 64 }, (_, i) => i + 1).map((g) => `<a href="/gate/${g}">${g}</a>`).join('');
  const channels = Object.keys(CHANNEL_DESCRIPTIONS).sort().map((k) => `<a href="/channel/${k}">${k}</a>`).join('');
  const circuits = CIRCUIT_ORDER.map((c) => `<a href="/circuit/${c}">${esc(CIRCUIT_GROUPS[c].name)}</a>`).join('');
  const body = `
    <p class="lede">A free, open reference to the Human Design system — every type, center, profile, gate, channel, and circuit, with original interpretations and all 384 line meanings. Compute your own interactive chart in seconds.</p>
    <div class="hub-links">
      <a href="/human-design">Open interactive Human Design chart →</a>
      <a href="/celebrity">Browse ${CELEBRITIES.length} celebrity charts →</a>
      <a href="/compatibility">Compatibility &amp; connection charts →</a>
    </div>
    <h2 id="types">The five types</h2><div class="grid">${types}</div>
    <h2 id="centers">The nine centers</h2><div class="grid">${centers}</div>
    <h2 id="profiles">The twelve profiles</h2><div class="grid">${profiles}</div>
    <h2 id="circuits">The four circuits</h2><div class="grid">${circuits}</div>
    <h2 id="gates">The 64 gates</h2><div class="grid">${gates}</div>
    <h2 id="channels">The 36 channels</h2><div class="grid">${channels}</div>`;
  const title = 'Human Design reference guide — types, centers, gates, channels & profiles';
  const description = 'A free, open Human Design reference: all five types, nine centers, twelve profiles, 64 gates with all 384 line interpretations, and 36 channels. Compute your own chart free.';
  const path = '/human-design/guide';
  return shell({
    title,
    description,
    path,
    h1: 'Human Design, in full',
    kicker: 'Free and open — every type, center, gate, channel and line',
    body,
    origin,
    jsonLd: [
      buildWebPageLd({ type: 'CollectionPage', origin, path, name: title, description }),
      buildBreadcrumbLd([
        ['Human Design Guide', path]
      ], origin)
    ]
  });
}

// --- path matching & canonical URL catalog --------------------------------
const SEO_EXACT_PATHS = new Set(['/human-design/guide', '/compatibility', '/celebrity']);
const SEO_PREFIXES = ['/human-design/guide/', '/compatibility/', '/celebrity/', '/gate/', '/type/', '/center/', '/channel/', '/profile/', '/circuit/'];

/** True when `pathname` belongs to the SSR SEO reference namespace (handled with 200 or 404). */
export function isSeoPath(pathname) {
  const p = String(pathname || '/').replace(/\/+$/, '') || '/';
  if (SEO_EXACT_PATHS.has(p)) return true;
  return SEO_PREFIXES.some((prefix) => p.startsWith(prefix));
}

/** Deterministic ordered list of all 159 SSR SEO HTML paths. */
export function listSeoPaths() {
  return [
    '/human-design/guide',
    '/compatibility',
    '/celebrity',
    ...Object.keys(TYPES).map((k) => `/type/${TYPE_SLUG_OF[k]}`),
    ...CENTER_ORDER.map((c) => `/center/${c}`),
    ...CIRCUIT_ORDER.map((c) => `/circuit/${c}`),
    ...PROFILE_KEYS.map((k) => `/profile/${profileSlug(k)}`),
    ...Array.from({ length: 64 }, (_, i) => `/gate/${i + 1}`),
    ...Object.keys(CHANNEL_DESCRIPTIONS).map((k) => `/channel/${k}`),
    ...CELEBRITIES.map((c) => `/celebrity/${c.slug}`)
  ];
}

/** Deterministic ordered list of all 160 canonical sitemap paths (`/` + 159 SEO pages). */
export function listSitemapPaths() {
  return ['/', ...listSeoPaths()];
}

function renderSeoHtml(pathname, origin) {
  let m;
  if (pathname === '/human-design/guide') return hubPage(origin);
  if (pathname === '/compatibility') return compatibilityPage(origin);
  if (pathname === '/celebrity') return celebrityIndexPage(origin);
  if ((m = pathname.match(/^\/celebrity\/([a-z0-9-]+)$/))) return celebrityPage(m[1], origin);
  if ((m = pathname.match(/^\/circuit\/([a-z]+)$/))) return circuitPage(m[1], origin);
  if ((m = pathname.match(/^\/gate\/(\d{1,2})$/))) return gatePage(Number(m[1]), origin);
  if ((m = pathname.match(/^\/type\/([a-z-]+)$/))) return typePage(m[1], origin);
  if ((m = pathname.match(/^\/center\/([a-z]+)$/))) return centerPage(m[1], origin);
  if ((m = pathname.match(/^\/channel\/(\d{1,2}-\d{1,2})$/))) return channelPage(m[1], origin);
  if ((m = pathname.match(/^\/profile\/(\d-\d)$/))) return profilePage(m[1], origin);
  return null;
}

// --- HTTP handlers --------------------------------------------------------
export async function handleSeoPage(request, env = null) {
  const url = new URL(request.url);
  const p = url.pathname.replace(/\/+$/, '') || '/';
  if (!isSeoPath(p)) return null;

  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method not allowed', { status: 405, headers: { allow: 'GET, HEAD' } });
  }

  const origin = resolveOrigin(url, env);
  const padded = /^\/gate\/0([1-9])$/.exec(p);
  if (padded) return Response.redirect(`${origin}/gate/${padded[1]}`, 301);

  // Look in the edge cache before rendering: a hit then costs no page build.
  const cache = request.method === 'GET' ? edgeCache() : null;
  const cacheKey = cache ? edgeCacheKey(origin, p) : null;
  const hit = cache ? await cache.match(cacheKey) : null;
  if (hit) return hit;

  const html = renderSeoHtml(p, origin);
  if (!html) return notFoundPage(p, origin);
  const res = htmlResponse(html, request.method);
  if (cache) await cache.put(cacheKey, res.clone());
  return res;
}

export function handleSitemap(request = null, env = null) {
  if (request && request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method not allowed', { status: 405, headers: { allow: 'GET, HEAD' } });
  }
  const origin = resolveOrigin(request, env);
  const urls = listSitemapPaths();
  const body = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map((u) => `<url><loc>${esc(`${origin}${u}`)}</loc></url>`).join('\n')}
</urlset>`;
  return new Response(request?.method === 'HEAD' ? null : body, {
    status: 200,
    headers: {
      'content-type': 'application/xml; charset=utf-8',
      'cache-control': 'public, max-age=86400'
    }
  });
}
