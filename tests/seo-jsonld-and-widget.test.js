/**
 * SEO JSON-LD and widget polish regression tests:
 *   1. ALL 159/159 SSR SEO pages emit parseable `<script type="application/ld+json">`
 *      with valid `@context`/`@type`, allowlisted `origin`, matching canonical/title/description,
 *      `0` `assertNeutralText` violations, `0` inline `[style]`, and `0` non-JSON-LD `<script>` tags.
 *   2. `0` occurrences of `/center\s+center/i` across all 159 SEO pages (explicitly checking
 *      `/center/g` and all 8 G Center gates: `/gate/1,2,7,10,13,15,25,46`).
 *   3. `CHART_WIDGET_HTML` clamps `#w svg` to `max-width:440px`, defaults
 *      `aspect=2.79`, computes `ui/notifications/size-changed` height from the clamped render
 *      width, and preserves all security hardening (`0` `innerHTML =`, `0` inline `[style]`,
 *      `0` `.style.` mutations, strict `parentOrigin`).
 *   4. `worker/index.js` PRM endpoints (`/.well-known/oauth-protected-resource` and `/mcp` suffix)
 *      use `resolveOrigin(url, env)` to reject spoofed `Host` / origins.
 *   5. Ask AI drawer close button (`>= 36×36px`, `aria-label`, `>= 4.5:1` text contrast, border/hover/focus),
 *      answer prose (`line-height: 1.6`), and `/team` unchecked roster card/checkbox (`>= 3:1` in
 *      both light and dark themes, zero inline `[style]`).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { findNeutralTextViolations, assertNeutralText } from '@natal/contract';
import { handleSeoPage, listSeoPaths } from '../worker/seo.js';
import { CHART_WIDGET_HTML } from '../worker/mcp.js';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:workers') {
      return { shortCircuit: true, url: 'data:text/javascript,export class WorkerEntrypoint {}' };
    }
    return nextResolve(specifier, context);
  }
});

const { default: worker } = await import('../worker/index.js');

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

function decodeEntities(s) {
  return String(s ?? '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function htmlToPlainText(html) {
  return decodeEntities(
    String(html)
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
  ).replace(/\s+/g, ' ').trim();
}

function makeMemoryKV() {
  const map = new Map();
  return {
    async get(key) { return map.has(key) ? map.get(key) : null; },
    async put(key, value) { map.set(key, String(value)); },
    async delete(key) { map.delete(key); },
    async list({ prefix = '' } = {}) {
      const keys = [...map.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name }));
      return { keys, list_complete: true };
    }
  };
}

function contrastRatio(hexA, hexB) {
  const lum = (hex) => {
    const h = hex.replace('#', '');
    const [r, g, b] = [0, 2, 4]
      .map((i) => parseInt(h.slice(i, i + 2), 16) / 255)
      .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const la = lum(hexA);
  const lb = lum(hexB);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function parseTokenBlock(css, selectorRe) {
  const m = selectorRe.exec(css);
  assert.ok(m, `missing token block ${selectorRe}`);
  const tokens = {};
  for (const [, name, val] of m[1].matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    tokens[name] = val.trim();
  }
  return tokens;
}

// ============================================================================
// 1. ALL 159/159 SEO pages emit valid, neutral JSON-LD matching canonical/title/desc
// ============================================================================

test('all 159/159 SEO pages emit valid neutral JSON-LD, 0 inline styles, and 0 non-JSON-LD scripts', async () => {
  const paths = listSeoPaths();
  assert.equal(paths.length, 159);

  const primaryTypes = new Set(['CollectionPage', 'WebPage', 'DefinedTerm', 'Person']);
  const seenPrimaryTypes = new Set();

  for (const path of paths) {
    const res = await handleSeoPage(new Request(`https://natal.unforced.dev${path}`), { STAGING: 'false' });
    assert.equal(res.status, 200, `${path} must return 200`);
    const html = await res.text();

    assert.doesNotMatch(html, /\sstyle\s*=/i, `inline [style] found on ${path}`);

    const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
    assert.ok(scripts.length >= 1, `expected >= 1 JSON-LD script on ${path}`);

    const canonicalMatch = html.match(/<link rel="canonical" href="([^"]+)">/);
    const titleMatch = html.match(/<title>([^<]+)<\/title>/);
    const descMatch = html.match(/<meta name="description" content="([^"]+)">/);
    assert.ok(canonicalMatch && titleMatch && descMatch, `metadata present on ${path}`);
    const canonical = decodeEntities(canonicalMatch[1]);
    const title = decodeEntities(titleMatch[1]);
    const description = decodeEntities(descMatch[1]);

    const parsedDocs = [];
    for (const [, attrs, rawBody] of scripts) {
      assert.match(attrs, /type="application\/ld\+json"/i, `non-JSON-LD <script> on ${path}`);
      assert.ok(!rawBody.includes('<'), `raw '<' must be escaped as \\u003c in JSON-LD on ${path}`);
      const parsed = JSON.parse(rawBody);
      assert.equal(parsed['@context'], 'https://schema.org', `@context on ${path}`);
      assert.equal(typeof parsed['@type'], 'string', `@type on ${path}`);
      assert.ok(parsed['@type'].length > 0, `non-empty @type on ${path}`);
      assert.deepEqual(findNeutralTextViolations(rawBody), [], `JSON-LD neutrality violation on ${path}`);
      parsedDocs.push(parsed);
    }

    const primary = parsedDocs.find((d) => primaryTypes.has(d['@type']));
    assert.ok(primary, `expected primary schema.org entity on ${path}`);
    seenPrimaryTypes.add(primary['@type']);
    assert.equal(primary.url, canonical, `JSON-LD url matches canonical on ${path}`);
    assert.equal(primary.description, description, `JSON-LD description matches meta description on ${path}`);
    if (primary['@type'] !== 'Person') {
      assert.equal(primary.name, title, `JSON-LD name matches <title> on ${path}`);
    }

    const breadcrumb = parsedDocs.find((d) => d['@type'] === 'BreadcrumbList');
    assert.ok(breadcrumb, `expected BreadcrumbList JSON-LD on ${path}`);
    assert.ok(Array.isArray(breadcrumb.itemListElement) && breadcrumb.itemListElement.length >= 1, `BreadcrumbList items on ${path}`);
    for (const item of breadcrumb.itemListElement) {
      assert.ok(String(item.item).startsWith('https://natal.unforced.dev/'), `breadcrumb origin allowlisted on ${path}`);
    }

    assert.deepEqual(findNeutralTextViolations(html), [], `raw HTML neutrality violation on ${path}`);
    assert.deepEqual(findNeutralTextViolations(htmlToPlainText(html)), [], `plain-text neutrality violation on ${path}`);
  }

  assert.deepEqual([...seenPrimaryTypes].sort(), ['CollectionPage', 'DefinedTerm', 'Person', 'WebPage']);

  // Spoofed Host must never leak into JSON-LD
  const spoofHtml = await (await handleSeoPage(new Request('https://evil.example/gate/1'), { STAGING: 'false' })).text();
  assert.ok(!spoofHtml.includes('evil.example'), 'spoofed host must not appear in HTML or JSON-LD');
  const spoofLd = [...spoofHtml.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/gi)].map((m) => JSON.parse(m[1]));
  assert.equal(spoofLd[0].url, 'https://natal.unforced.dev/gate/1');
});

// ============================================================================
// 2. Zero duplicate "Center Center" copy across all 159 SEO pages
// ============================================================================

test('zero occurrences of /center\\s+center/i across all 159 SEO pages', async () => {
  const paths = listSeoPaths();
  assert.equal(paths.length, 159);

  for (const path of paths) {
    const html = await (await handleSeoPage(new Request(`https://natal.unforced.dev${path}`), { STAGING: 'false' })).text();
    assert.doesNotMatch(html, /center\s+center/i, `duplicate "Center Center" in HTML of ${path}`);
    assert.doesNotMatch(htmlToPlainText(html), /center\s+center/i, `duplicate "Center Center" in text of ${path}`);
  }

  // Explicitly inspect /center/g and all 8 G Center gates
  const gCenter = await (await handleSeoPage(new Request('https://natal.unforced.dev/center/g'), { STAGING: 'false' })).text();
  assert.match(gCenter, /<h1>The G Center<\/h1>/);
  assert.match(gCenter, /<h2>Gates in the G Center<\/h2>/);
  assert.doesNotMatch(gCenter, /center\s+center/i);

  for (const gateNum of [1, 2, 7, 10, 13, 15, 25, 46]) {
    const gHtml = await (await handleSeoPage(new Request(`https://natal.unforced.dev/gate/${gateNum}`), { STAGING: 'false' })).text();
    assert.match(gHtml, /class="kicker">[^<]*· G Center<\/div>/, `/gate/${gateNum} kicker should say "G Center"`);
    assert.doesNotMatch(gHtml, /center\s+center/i, `/gate/${gateNum} must not repeat Center`);
  }
});

// ============================================================================
// 3. Compact, unclipped MCP widget sizing with security hardening intact
// ============================================================================

test('CHART_WIDGET_HTML clamps SVG to max-width:440px, uses aspect=2.79, resizes from clamped width, and keeps security hardening', () => {
  assert.match(
    CHART_WIDGET_HTML,
    /#w svg\{width:100%;max-width:440px;height:auto;display:block;margin:0 auto;border-radius:12px;background:#fff\}/
  );
  assert.match(CHART_WIDGET_HTML, /aspect=2\.79/);
  assert.doesNotMatch(CHART_WIDGET_HTML, /aspect=1\.134/);

  // Security invariants preserved
  assert.doesNotMatch(CHART_WIDGET_HTML, /\binnerHTML\s*=/i);
  assert.doesNotMatch(CHART_WIDGET_HTML, /\.style\./i);
  assert.doesNotMatch(CHART_WIDGET_HTML, /postMessage\([^)]*['"]\*['"]\)/i);
  assert.doesNotMatch(CHART_WIDGET_HTML.replace(/<style>[\s\S]*?<\/style>/i, ''), /\sstyle\s*=/i);
  assert.match(CHART_WIDGET_HTML, /allowedOrigin/);
  assert.match(CHART_WIDGET_HTML, /new DOMParser\(\)\.parseFromString/);
  assertNeutralText(CHART_WIDGET_HTML);

  // Runtime check: ui/notifications/size-changed height uses clamped width [240..440]
  const scriptMatch = CHART_WIDGET_HTML.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(scriptMatch);
  const scriptBody = scriptMatch[1];

  function measureHeight(clientWidth, viewBox = '0 0 400 1115') {
    const posted = [];
    const listeners = {};
    const wEl = {
      clientWidth,
      replaceChildren() {}
    };
    const parentObj = {
      postMessage(msg, targetOrigin) {
        posted.push({ msg, targetOrigin });
      }
    };
    const winObj = {
      innerWidth: clientWidth + 16,
      addEventListener(type, fn) {
        (listeners[type] = listeners[type] || []).push(fn);
      }
    };
    const docObj = {
      referrer: 'https://claude.ai',
      documentElement: { clientWidth },
      getElementById(id) { return id === 'w' ? wEl : null; },
      createElement(tag) { return { tagName: tag, className: '', textContent: '', setAttribute() {} }; },
      createTextNode(t) { return { textContent: t }; },
      importNode(node) { return node; }
    };
    class FakeDOMParser {
      parseFromString() {
        const root = {
          localName: 'svg',
          attributes: [{ name: 'viewBox', value: viewBox }],
          children: [],
          getAttribute(name) {
            const hit = this.attributes.find((a) => a.name === name);
            return hit ? hit.value : null;
          },
          setAttribute(name, value) {
            const hit = this.attributes.find((a) => a.name === name);
            if (hit) hit.value = String(value);
            else this.attributes.push({ name, value: String(value) });
          },
          removeAttribute(name) {
            this.attributes = this.attributes.filter((a) => a.name !== name);
          }
        };
        return { getElementsByTagName: () => [], documentElement: root };
      }
    }

    const fn = new Function(
      'window', 'parent', 'document', 'location', 'DOMParser', 'URL', 'requestAnimationFrame', 'setTimeout',
      scriptBody
    );
    fn(winObj, parentObj, docObj, { origin: 'null' }, FakeDOMParser, URL, (cb) => cb(), () => {});

    for (const l of listeners.message || []) {
      l({
        origin: 'https://claude.ai',
        source: parentObj,
        data: { method: 'ui/notifications/tool-result', params: { svg: `<svg viewBox="${viewBox}"></svg>` } }
      });
    }
    const sizeEvent = posted.find((p) => p.msg.method === 'ui/notifications/size-changed');
    assert.ok(sizeEvent, 'expected ui/notifications/size-changed');
    assert.equal(sizeEvent.targetOrigin, 'https://claude.ai');
    return sizeEvent.msg.params.height;
  }

  // Wide host iframe (920px container -> clamped to 440px): ceil(440 * 1115/400) + 32 = 1259 (not ~2552)
  assert.equal(measureHeight(920), Math.ceil(440 * (1115 / 400)) + 32);
  // Medium iframe (400px -> render width 384): ceil(384 * 1115/400) + 32 = 1103
  assert.equal(measureHeight(400), Math.ceil(384 * (1115 / 400)) + 32);
  // Very narrow iframe (200px -> clamped floor 240): ceil(240 * 1115/400) + 32 = 701
  assert.equal(measureHeight(200), Math.ceil(240 * (1115 / 400)) + 32);
});

// ============================================================================
// 4. OAuth Protected Resource Metadata enforces resolveOrigin allowlist
// ============================================================================

test('PRM endpoints use resolveOrigin(url, env) to block spoofed Host/origins', async () => {
  const env = { OAUTH_KV: makeMemoryKV(), STAGING: 'true', PERSONAL_OPEN_BETA: 'true' };

  for (const path of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp']) {
    // Spoofed origin + Host header fall back safely to https://natal.unforced.dev
    const spoofRes = await worker.fetch(
      new Request(`https://evil.example${path}`, { headers: { host: 'evil.example' } }),
      env,
      { waitUntil() {} }
    );
    assert.equal(spoofRes.status, 200, `spoofed ${path} returns 200`);
    const spoofMeta = await spoofRes.json();
    assert.equal(spoofMeta.resource, 'https://natal.unforced.dev/mcp');
    assert.deepEqual(spoofMeta.authorization_servers, ['https://natal.unforced.dev']);

    // Localhost & 127.0.0.1 preserved
    for (const localOrigin of ['http://localhost:8787', 'http://127.0.0.1:8787']) {
      const localRes = await worker.fetch(new Request(`${localOrigin}${path}`), env, { waitUntil() {} });
      assert.equal(localRes.status, 200);
      const localMeta = await localRes.json();
      assert.equal(localMeta.resource, `${localOrigin}/mcp`);
      assert.deepEqual(localMeta.authorization_servers, [localOrigin]);
    }

    // Allowlisted primary host preserved
    const prodRes = await worker.fetch(new Request(`https://natal.unforced.dev${path}`), env, { waitUntil() {} });
    assert.equal(prodRes.status, 200);
    const prodMeta = await prodRes.json();
    assert.equal(prodMeta.resource, 'https://natal.unforced.dev/mcp');
    assert.deepEqual(prodMeta.authorization_servers, ['https://natal.unforced.dev']);
  }

  // EXTRA_HOSTS allowlist works while unconfigured host still falls back
  const extraEnv = { ...env, EXTRA_HOSTS: 'custom.example.com' };
  const extraMeta = await (await worker.fetch(new Request('https://custom.example.com/.well-known/oauth-protected-resource/mcp'), extraEnv, { waitUntil() {} })).json();
  assert.equal(extraMeta.resource, 'https://custom.example.com/mcp');
  const blockedMeta = await (await worker.fetch(new Request('https://evil.example/.well-known/oauth-protected-resource/mcp'), extraEnv, { waitUntil() {} })).json();
  assert.equal(blockedMeta.resource, 'https://natal.unforced.dev/mcp');
});

// ============================================================================
// 5. Ask AI drawer close button, answer prose, and /team checkbox contrast polish
// ============================================================================

test('Ask AI drawer close button, answer prose, and /team checkboxes meet contrast & accessibility rules with 0 inline styles', () => {
  const readingsSrc = readFileSync(resolve(ROOT, 'app/src/views/readings.js'), 'utf8');
  assert.match(readingsSrc, /className:\s*'btn btn-ghost btn-sm ask-drawer-close'/);
  assert.match(readingsSrc, /'aria-label':\s*'Close Ask AI drawer'/);
  assert.doesNotMatch(readingsSrc, /\bstyle\s*:/);

  const teamSrc = readFileSync(resolve(ROOT, 'app/src/views/team.js'), 'utf8');
  assert.doesNotMatch(teamSrc, /\bstyle\s*:/);

  const css = readFileSync(resolve(ROOT, 'app/src/styles/app.css'), 'utf8');
  const closeRule = /\.ask-drawer-close\s*\{([^}]+)\}/.exec(css);
  assert.ok(closeRule, 'missing .ask-drawer-close rule');
  assert.match(closeRule[1], /min-width:\s*36px/);
  assert.match(closeRule[1], /min-height:\s*36px/);
  assert.match(closeRule[1], /border:\s*1px solid var\(--control-border\)/);
  assert.match(closeRule[1], /color:\s*var\(--ink-2\)/);
  assert.match(css, /\.ask-drawer-close:hover\s*\{/);
  assert.match(css, /\.ask-drawer-close:focus-visible\s*\{/);

  const proseRule = /\[data-role="ask-panel"\] \.card-sunken > p\.serif\s*\{([^}]+)\}/.exec(css);
  assert.ok(proseRule, 'missing Ask AI answer prose rule');
  assert.match(proseRule[1], /line-height:\s*1\.6/);

  const cardRule = /\.team-member-check\s*\{([^}]+)\}/.exec(css);
  assert.ok(cardRule, 'missing .team-member-check rule');
  assert.match(cardRule[1], /border:\s*1\.5px solid var\(--control-border\)/);

  const cbRule = /\.team-member-check input\[type="checkbox"\]\s*\{([^}]+)\}/.exec(css);
  assert.ok(cbRule, 'missing .team-member-check checkbox rule');
  assert.match(cbRule[1], /appearance:\s*none/);
  assert.match(cbRule[1], /border:\s*1\.5px solid var\(--control-border\)/);
  assert.match(cbRule[1], /background:\s*var\(--plate\)/);
  assert.match(cbRule[1], /accent-color:\s*var\(--ochre-strong\)/);

  // Verify real WCAG contrast ratios from tokens.css in both light and dark themes
  const tokensCss = readFileSync(resolve(ROOT, 'app/src/styles/tokens.css'), 'utf8');
  const light = parseTokenBlock(tokensCss, /:root,\s*\[data-theme="light"\]\s*\{([\s\S]*?)\n\}/);
  const dark = parseTokenBlock(tokensCss, /\[data-theme="dark"\]\s*\{([\s\S]*?)\n\s{2}\}/);

  for (const [label, tok] of [['light', light], ['dark', dark]]) {
    const closeTextRatio = contrastRatio(tok['--ink-2'], tok['--plate']);
    assert.ok(closeTextRatio >= 4.5, `${label} close button text contrast ${closeTextRatio.toFixed(2)} < 4.5`);

    const cardBorderRatio = contrastRatio(tok['--control-border'], tok['--sunken']);
    assert.ok(cardBorderRatio >= 3.0, `${label} /team card border contrast ${cardBorderRatio.toFixed(2)} < 3.0`);

    const cbBorderRatio = contrastRatio(tok['--control-border'], tok['--plate']);
    assert.ok(cbBorderRatio >= 3.0, `${label} /team checkbox border contrast ${cbBorderRatio.toFixed(2)} < 3.0`);
  }
});
