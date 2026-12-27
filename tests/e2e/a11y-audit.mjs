#!/usr/bin/env node
/**
 * Programmatic WCAG 2.1 AA Computed-Contrast, Keyboard Navigation,
 * Reduced-Motion, Touch-Target & Legacy OHD `bodygraph-theme` Audit
 * (`tests/e2e/a11y-audit.mjs`)
 *
 * Runs against built `app/dist/` + local `wrangler dev --local` (`LOCAL_TEST_MODE=true`)
 * in headless Chromium across ALL 5 systems (`/human-design`, `/astrology`, `/vedic`,
 * `/astrocartography`, `/gene-keys`) + `/timing` + `/bond` + signed-in `/folio`
 * in BOTH Light and Dark themes.
 */

import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const APP_DIST = join(ROOT, 'app', 'dist');

// Gene Keys terms and labels may show, credited; assertNeutralText checks the credit and
// copied prose. These programme names stay out.
const RUDD_FORBIDDEN_RE = /\b(Golden Path|Hologenetic)\b/;

let passed = 0;
let failures = 0;
const spotlightMetrics = [];

function check(name, cond, detail = '') {
  if (cond) {
    passed++;
    console.log(`✔ ${name}${detail ? ` (${detail})` : ''}`);
  } else {
    failures++;
    console.error(`✖ ${name}${detail ? `\n  ${detail}` : ''}`);
  }
}

function getFreePort() {
  return new Promise((res, rej) => {
    const srv = createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => res(port));
    });
    srv.on('error', rej);
  });
}

function findChromePath() {
  if (process.env.CHROME_PATH && existsSync(process.env.CHROME_PATH)) return process.env.CHROME_PATH;
  for (const candidate of ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome']) {
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

async function waitForHealth(baseUrl, child, logChunks) {
  for (let i = 0; i < 960; i++) {
    if (child.exitCode !== null) {
      throw new Error(`wrangler dev exited early (${child.exitCode}):\n${logChunks.join('')}`);
    }
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) return await res.json();
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`wrangler dev did not become ready at ${baseUrl}:\n${logChunks.join('')}`);
}

async function setTheme(page, targetTheme) {
  const cur = await page.evaluate(() => document.documentElement.getAttribute('data-theme') || 'light');
  if (cur !== targetTheme) {
    await page.click('[data-action="theme-toggle"]');
    await page.waitForFunction((t) => document.documentElement.getAttribute('data-theme') === t, targetTheme);
    await page.waitForTimeout(120);
  }
}

async function closeDetailIfOpen(page) {
  const isOpen = await page.evaluate(() => {
    const dp = document.getElementById('detail-panel');
    return Boolean(dp && !dp.hidden);
  });
  if (isOpen) {
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => Boolean(document.getElementById('detail-panel')?.hidden), null, { timeout: 3000 }).catch(async () => {
      await page.click('#detail-panel .dp-close').catch(() => {});
    });
    await page.waitForTimeout(80);
  }
}

/**
 * In-page WCAG 2.1 AA contrast scanner with full RGBA & `color(srgb ...)` compositing.
 * Walks all visible text nodes (HTML and SVG) in `rootSelector`.
 */
async function scanContrast(page, { rootSelector = 'body', ignoreClosedPanel = true } = {}) {
  return page.evaluate(({ rootSelector, ignoreClosedPanel }) => {
    function parseCssColor(str) {
      if (!str || str === 'none' || str === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
      const s = String(str).trim();
      let m = /^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i.exec(s);
      if (m) {
        let a = 1;
        if (m[4] !== undefined) {
          a = m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
        }
        return { r: parseFloat(m[1]), g: parseFloat(m[2]), b: parseFloat(m[3]), a: Math.max(0, Math.min(1, a)) };
      }
      m = /^color\(\s*srgb\s+([\d.eE+-]+)\s+([\d.eE+-]+)\s+([\d.eE+-]+)(?:\s*\/\s*([\d.eE+-]+%?))?\s*\)$/i.exec(s);
      if (m) {
        let a = 1;
        if (m[4] !== undefined) {
          a = m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
        }
        return {
          r: Math.max(0, Math.min(255, parseFloat(m[1]) * 255)),
          g: Math.max(0, Math.min(255, parseFloat(m[2]) * 255)),
          b: Math.max(0, Math.min(255, parseFloat(m[3]) * 255)),
          a: Math.max(0, Math.min(1, a))
        };
      }
      return null;
    }

    function composite(fg, bg) {
      const a = fg.a;
      return {
        r: fg.r * a + bg.r * (1 - a),
        g: fg.g * a + bg.g * (1 - a),
        b: fg.b * a + bg.b * (1 - a),
        a: 1
      };
    }

    function toHex(c) {
      const h = (v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0');
      return `#${h(c.r)}${h(c.g)}${h(c.b)}`;
    }

    function relLum(c) {
      const ch = [c.r, c.g, c.b].map((v) => {
        const x = v / 255;
        return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
      });
      return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
    }

    function contrast(a, b) {
      const l1 = relLum(a);
      const l2 = relLum(b);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    }

    function describeEl(el) {
      const tag = el.tagName.toLowerCase();
      const id = el.id ? `#${el.id}` : '';
      const clsStr = typeof el.className === 'string' ? el.className : (el.className?.baseVal || '');
      const cls = clsStr.trim().split(/\s+/).filter(Boolean).slice(0, 3).map((c) => `.${c}`).join('');
      const role = el.getAttribute('data-role') ? `[data-role="${el.getAttribute('data-role')}"]` : '';
      return `${tag}${id}${cls}${role}`;
    }

    function isVisuallyHidden(el) {
      let cur = el;
      while (cur && cur.nodeType === 1) {
        if (cur.hasAttribute('hidden')) return true;
        if (ignoreClosedPanel && cur.id === 'detail-panel' && !cur.classList.contains('open')) return true;
        const cs = getComputedStyle(cur);
        if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) <= 0.001) return true;
        if (cur.classList?.contains('sr-only') || cur.classList?.contains('visually-hidden')) return true;
        if (cs.clip === 'rect(0px, 0px, 0px, 0px)' || cs.clipPath === 'inset(50%)') return true;
        cur = cur.parentElement;
      }
      return false;
    }

    function computeHtmlBg(el) {
      const chain = [];
      let cur = el;
      while (cur && cur.nodeType === 1) {
        chain.push(cur);
        cur = cur.parentElement;
      }
      chain.reverse();
      let bg = { r: 255, g: 255, b: 255, a: 1 };
      for (const node of chain) {
        const cs = getComputedStyle(node);
        const c = parseCssColor(cs.backgroundColor);
        if (c && c.a > 0) {
          bg = composite(c, bg);
        }
      }
      return bg;
    }

    function computeEffectiveOpacity(el) {
      let op = 1;
      let cur = el;
      while (cur && cur.nodeType === 1) {
        const cs = getComputedStyle(cur);
        const o = parseFloat(cs.opacity);
        if (!Number.isNaN(o)) op *= o;
        cur = cur.parentElement;
      }
      return Math.max(0, Math.min(1, op));
    }

    function resolveSvgPaintColors(fillStr, svgRoot) {
      if (!fillStr || fillStr === 'none') return [];
      const urlMatch = /^url\(["']?#([^"')]+)["']?\)/i.exec(fillStr.trim());
      if (urlMatch && svgRoot) {
        const ref = svgRoot.querySelector(`[id="${CSS.escape(urlMatch[1])}"]`);
        if (!ref) return [];
        const tag = ref.tagName.toLowerCase();
        if (tag === 'pattern') {
          const cols = [];
          for (const r of ref.querySelectorAll('rect, path, circle')) {
            const c = parseCssColor(getComputedStyle(r).fill || r.getAttribute('fill'));
            if (c && c.a > 0) cols.push(c);
          }
          return cols;
        }
        if (tag === 'lineargradient' || tag === 'radialgradient') {
          const cols = [];
          for (const s of ref.querySelectorAll('stop')) {
            const c = parseCssColor(getComputedStyle(s).stopColor || s.getAttribute('stop-color'));
            if (c && c.a > 0) cols.push(c);
          }
          return cols;
        }
        return [];
      }
      const c = parseCssColor(fillStr);
      return c && c.a > 0 ? [c] : [];
    }

    function computeSvgBgCandidates(textEl, rect, htmlBg) {
      const svgRoot = textEl.closest('svg');
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const shapes = [];

      // 1. Check immediate preceding sibling shapes in same parent <g> whose bbox contains text center
      //    (works reliably even when SVG is scrolled below the viewport, e.g. Folio pages 2–7)
      let prev = textEl.previousElementSibling;
      while (prev) {
        if (prev instanceof SVGElement && /^(rect|circle|ellipse|polygon|path)$/i.test(prev.tagName)) {
          const pFill = getComputedStyle(prev).fill;
          const hasVisibleFill = Boolean(pFill && pFill !== 'none' && pFill !== 'rgba(0, 0, 0, 0)' && pFill !== 'transparent');
          if (hasVisibleFill) {
            const sr = prev.getBoundingClientRect();
            if (sr.width > 0 && sr.height > 0 && cx >= sr.left - 1 && cx <= sr.right + 1 && cy >= sr.top - 1 && cy <= sr.bottom + 1) {
              shapes.unshift(prev);
              // Stop at an enclosing painted shape directly paired with this text (e.g. gate circle)
              if (/^(circle|rect)$/i.test(prev.tagName) && !prev.classList.contains('bg-gate-hit')) break;
            }
          }
        }
        prev = prev.previousElementSibling;
      }

      // 2. If nothing found in immediate siblings and inside viewport, fall back to elementsFromPoint
      if (!shapes.length && cx >= 0 && cy >= 0 && cx <= window.innerWidth && cy <= window.innerHeight) {
        const stack = document.elementsFromPoint(cx, cy);
        const idx = stack.indexOf(textEl);
        const behind = (idx >= 0 ? stack.slice(idx + 1) : stack)
          .filter((n) => n instanceof SVGElement && /^(rect|circle|ellipse|polygon|path)$/i.test(n.tagName))
          .reverse();
        shapes.push(...behind);
      }

      // Build candidate backgrounds (for pattern/gradient fills, evaluate each constituent color)
      let candidates = [htmlBg];
      for (const shape of shapes) {
        const cs = getComputedStyle(shape);
        const cols = resolveSvgPaintColors(cs.fill, svgRoot);
        if (!cols.length) continue;
        const fo = parseFloat(cs.fillOpacity);
        const op = parseFloat(cs.opacity);
        const mult = (Number.isNaN(fo) ? 1 : fo) * (Number.isNaN(op) ? 1 : op);
        const next = [];
        for (const base of candidates) {
          for (const c of cols) {
            const effA = c.a * mult;
            next.push(effA > 0 ? composite({ r: c.r, g: c.g, b: c.b, a: effA }, base) : base);
          }
        }
        candidates = next.slice(0, 6);
      }
      return candidates;
    }

    const root = document.querySelector(rootSelector) || document.body;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const violations = [];
    const samples = [];
    let scanned = 0;

    let node;
    while ((node = walker.nextNode())) {
      const text = (node.nodeValue || '').replace(/\s+/g, ' ').trim();
      if (!text) continue;
      const el = node.parentElement;
      if (!el) continue;
      const tag = el.tagName.toLowerCase();
      if (tag === 'script' || tag === 'style' || tag === 'noscript' || tag === 'title' || tag === 'desc' || tag === 'option') continue;
      if (isVisuallyHidden(el)) continue;

      const isSvg = el instanceof SVGElement;
      let rect;
      if (isSvg) {
        rect = el.getBoundingClientRect();
      } else {
        const range = document.createRange();
        range.selectNodeContents(node);
        rect = range.getBoundingClientRect();
      }
      if (!rect || rect.width < 1 || rect.height < 1) continue;

      const cs = getComputedStyle(el);
      const fontSize = parseFloat(cs.fontSize) || 14;
      const fontWeight = parseInt(cs.fontWeight, 10) || 400;
      const isLarge = fontSize >= 24 || (fontSize >= 18.66 && fontWeight >= 700);
      const isDisabled = Boolean(el.closest('[disabled], [aria-disabled="true"]'));
      const isDecorativePunct = Boolean(el.closest('[aria-hidden="true"]')) && /^[\s·•›‹—–|\/]+$/.test(text);
      if (isDecorativePunct) continue;

      // Check SVG halo stroke: if an SVG text has an explicit paint-order stroke halo (e.g. .bg-gate-num-halo),
      // its immediate backdrop is the stroke halo color.
      const htmlBg = computeHtmlBg(el);
      let bgCandidates = isSvg ? computeSvgBgCandidates(el, rect, htmlBg) : [htmlBg];
      if (isSvg && cs.paintOrder && cs.paintOrder.includes('stroke') && cs.stroke && cs.stroke !== 'none' && parseFloat(cs.strokeWidth) >= 2) {
        const halo = parseCssColor(cs.stroke);
        if (halo && halo.a > 0) bgCandidates = [composite(halo, htmlBg)];
      }

      const rawFg = parseCssColor(isSvg ? cs.fill : cs.color);
      if (!rawFg) continue;
      const op = computeEffectiveOpacity(el);
      let bg = bgCandidates[0];
      let effFg = composite({ r: rawFg.r, g: rawFg.g, b: rawFg.b, a: rawFg.a * op }, bg);
      let ratio = contrast(effFg, bg);
      for (const cand of bgCandidates.slice(1)) {
        const fgCand = composite({ r: rawFg.r, g: rawFg.g, b: rawFg.b, a: rawFg.a * op }, cand);
        const rCand = contrast(fgCand, cand);
        if (rCand < ratio) {
          ratio = rCand;
          bg = cand;
          effFg = fgCand;
        }
      }

      // Decorative/disabled exemptions vs WCAG 2.1 AA thresholds:
      // - Normal readable HTML UI text: >= 4.5:1
      // - Large HTML text (>= 18pt / >= 14pt bold): >= 3.0:1
      // - SVG chart numerals / diagram labels / decorative badges: >= 3.0:1
      const isBadge = !isSvg && Boolean(el.closest('.dp-badge, .badge, .pill-badge'));
      const minRequired = isDisabled ? 0 : (isSvg ? 3.0 : (isLarge ? 3.0 : 4.5));

      scanned++;
      const entry = {
        selector: describeEl(el),
        parentSelector: el.parentElement ? describeEl(el.parentElement) : '',
        text: text.slice(0, 60),
        isSvg,
        isBadge,
        fontSize: Math.round(fontSize * 10) / 10,
        fontWeight,
        opacity: Math.round(op * 100) / 100,
        fg: toHex(effFg),
        bg: toHex(bg),
        ratio: Math.round(ratio * 100) / 100,
        minRequired
      };

      if (minRequired > 0 && ratio < minRequired) {
        violations.push(entry);
      }
      if (samples.length < 20) samples.push(entry);
    }

    // Deduplicate identical selector+fg+bg violations to keep output readable
    const seen = new Set();
    const deduped = [];
    for (const v of violations) {
      const k = `${v.selector}|${v.fg}|${v.bg}|${v.minRequired}`;
      if (seen.has(k)) continue;
      seen.add(k);
      deduped.push(v);
    }

    return { scanned, totalViolations: violations.length, violations: deduped };
  }, { rootSelector, ignoreClosedPanel });
}

/**
 * Measure exact contrast for a targeted CSS selector (returns min/avg/details across matched elements).
 */
async function measureTarget(page, label, selector, { isSvg = false, minRequired = 4.5 } = {}) {
  const res = await page.evaluate(({ selector, isSvg }) => {
    function parseCssColor(str) {
      if (!str || str === 'none' || str === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
      const s = String(str).trim();
      let m = /^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i.exec(s);
      if (m) {
        let a = 1;
        if (m[4] !== undefined) a = m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
        return { r: parseFloat(m[1]), g: parseFloat(m[2]), b: parseFloat(m[3]), a: Math.max(0, Math.min(1, a)) };
      }
      m = /^color\(\s*srgb\s+([\d.eE+-]+)\s+([\d.eE+-]+)\s+([\d.eE+-]+)(?:\s*\/\s*([\d.eE+-]+%?))?\s*\)$/i.exec(s);
      if (m) {
        let a = 1;
        if (m[4] !== undefined) a = m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
        return {
          r: Math.max(0, Math.min(255, parseFloat(m[1]) * 255)),
          g: Math.max(0, Math.min(255, parseFloat(m[2]) * 255)),
          b: Math.max(0, Math.min(255, parseFloat(m[3]) * 255)),
          a: Math.max(0, Math.min(1, a))
        };
      }
      return null;
    }
    function composite(fg, bg) {
      const a = fg.a;
      return { r: fg.r * a + bg.r * (1 - a), g: fg.g * a + bg.g * (1 - a), b: fg.b * a + bg.b * (1 - a), a: 1 };
    }
    function toHex(c) {
      const h = (v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0');
      return `#${h(c.r)}${h(c.g)}${h(c.b)}`;
    }
    function relLum(c) {
      const ch = [c.r, c.g, c.b].map((v) => {
        const x = v / 255;
        return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
      });
      return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
    }
    function contrast(a, b) {
      const l1 = relLum(a);
      const l2 = relLum(b);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    }
    function computeHtmlBg(el) {
      const chain = [];
      let cur = el;
      while (cur && cur.nodeType === 1) { chain.push(cur); cur = cur.parentElement; }
      chain.reverse();
      let bg = { r: 255, g: 255, b: 255, a: 1 };
      for (const n of chain) {
        const c = parseCssColor(getComputedStyle(n).backgroundColor);
        if (c && c.a > 0) bg = composite(c, bg);
      }
      return bg;
    }
    function computeOp(el) {
      let op = 1;
      let cur = el;
      while (cur && cur.nodeType === 1) {
        const o = parseFloat(getComputedStyle(cur).opacity);
        if (!Number.isNaN(o)) op *= o;
        cur = cur.parentElement;
      }
      return Math.max(0, Math.min(1, op));
    }

    const els = [...document.querySelectorAll(selector)].filter((e) => {
      const r = e.getBoundingClientRect();
      const cs = getComputedStyle(e);
      return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && !e.closest('[hidden]');
    });
    if (!els.length) return { count: 0 };

    const items = [];
    for (const el of els) {
      const cs = getComputedStyle(el);
      const bg = computeHtmlBg(el);
      const rawFg = parseCssColor(isSvg ? cs.fill : cs.color);
      if (!rawFg) continue;
      const op = computeOp(el);
      const effFg = composite({ r: rawFg.r, g: rawFg.g, b: rawFg.b, a: rawFg.a * op }, bg);
      const ratio = Math.round(contrast(effFg, bg) * 100) / 100;
      items.push({
        text: (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 48),
        fg: toHex(effFg),
        bg: toHex(bg),
        ratio,
        fontSize: Math.round(parseFloat(cs.fontSize) * 10) / 10
      });
    }
    items.sort((a, b) => a.ratio - b.ratio);
    return { count: items.length, worst: items[0], best: items[items.length - 1] };
  }, { selector, isSvg });

  if (!res.count) {
    check(`[Spotlight] ${label}: element found (${selector})`, false, '0 visible matches');
    return null;
  }
  const metric = { label, selector, minRequired, ...res.worst };
  spotlightMetrics.push(metric);
  check(
    `[Spotlight] ${label}: ${res.worst.ratio}:1 >= ${minRequired}:1`,
    res.worst.ratio >= minRequired,
    `fg=${res.worst.fg} bg=${res.worst.bg} fs=${res.worst.fontSize}px text="${res.worst.text}"`
  );
  return metric;
}

/**
 * Keyboard-only SVG trigger -> Detail Panel -> Escape focus-return audit.
 */
async function auditKeyboardSvgFlow(page, routeLabel, svgTriggerSelector, { key = 'Enter', testTabFirst = false } = {}) {
  await closeDetailIfOpen(page);

  const prep = await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return { found: false };
    el.setAttribute('data-a11y-kb-origin', '1');
    return {
      found: true,
      tag: el.tagName.toLowerCase(),
      detail: el.getAttribute('data-detail') || '',
      tabindex: el.getAttribute('tabindex'),
      role: el.getAttribute('role'),
      ariaLabel: el.getAttribute('aria-label') || ''
    };
  }, svgTriggerSelector);

  check(`[KB] ${routeLabel}: interactive SVG trigger present (${svgTriggerSelector})`,
    prep.found && prep.tabindex === '0',
    JSON.stringify(prep));
  if (!prep.found) return;

  if (testTabFirst) {
    // Focus an element right before the SVG or verify Tab can land inside the SVG
    const tabReached = await page.evaluate(() => {
      const target = document.querySelector('[data-a11y-kb-origin="1"]');
      const svg = target?.closest('svg');
      if (!svg) return false;
      const focusables = [...document.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex="0"]')]
        .filter((n) => !n.closest('[hidden]') && n.getBoundingClientRect().width > 0);
      const idx = focusables.indexOf(target);
      if (idx > 0) {
        focusables[idx - 1].focus();
        return true;
      }
      return false;
    });
    if (tabReached) {
      await page.keyboard.press('Tab');
      const focusedByTab = await page.evaluate(() => {
        const ae = document.activeElement;
        return Boolean(ae && (ae.getAttribute('data-a11y-kb-origin') === '1' || ae.closest('svg')?.contains(ae)));
      });
      check(`[KB] ${routeLabel}: Tab reaches interactive SVG trigger`, focusedByTab);
    }
  }

  // Focus the exact originating SVG trigger and activate via Enter or Space
  await page.evaluate(() => {
    document.querySelector('[data-a11y-kb-origin="1"]')?.focus();
  });
  const preActive = await page.evaluate(() => document.activeElement?.getAttribute('data-a11y-kb-origin') === '1');
  check(`[KB] ${routeLabel}: SVG trigger receives keyboard focus`, preActive);

  await page.keyboard.press(key);
  await page.waitForFunction(() => {
    const dp = document.getElementById('detail-panel');
    return Boolean(dp && !dp.hidden && dp.classList.contains('open'));
  }, null, { timeout: 4000 }).catch(() => {});
  await page.waitForTimeout(120);

  const openState = await page.evaluate(() => {
    const dp = document.getElementById('detail-panel');
    const open = Boolean(dp && !dp.hidden);
    const role = dp?.getAttribute('role') || '';
    const ariaLabel = dp?.getAttribute('aria-label') || '';
    const labelledBy = dp?.getAttribute('aria-labelledby') || '';
    const titleEl = labelledBy ? document.getElementById(labelledBy) : null;
    const titleText = titleEl?.textContent?.trim() || '';
    const focusInPanel = Boolean(dp && dp.contains(document.activeElement));
    const activeTag = document.activeElement?.tagName?.toLowerCase() || '';
    const activeId = document.activeElement?.id || '';
    const closeBtn = dp?.querySelector('.dp-close');
    const closeAccessible = Boolean(closeBtn && !closeBtn.hidden && !closeBtn.disabled && closeBtn.getAttribute('aria-label'));
    const hasDlink = Boolean(dp?.querySelector('.dlink[data-detail]'));
    return { open, role, ariaLabel, labelledBy, titleText, focusInPanel, activeTag, activeId, closeAccessible, hasDlink };
  });

  check(
    `[KB] ${routeLabel} (${key}): Detail Panel opens with dialog/region role, accessible name, focus inside, reachable Close`,
    openState.open &&
      (openState.role === 'dialog' || openState.role === 'region') &&
      Boolean(openState.ariaLabel || openState.titleText) &&
      openState.focusInPanel &&
      openState.closeAccessible,
    JSON.stringify(openState)
  );

  // If panel has an internal relationship chip (.dlink), activate it via keyboard to verify Back button becomes reachable
  if (openState.open && openState.hasDlink) {
    await page.evaluate(() => {
      document.querySelector('#detail-panel .dlink[data-detail]')?.focus();
    });
    await page.keyboard.press('Enter');
    await page.waitForTimeout(100);
    const backState = await page.evaluate(() => {
      const backBtn = document.querySelector('#detail-panel .dp-back');
      return {
        visible: Boolean(backBtn && !backBtn.hidden && !backBtn.disabled),
        text: backBtn?.textContent?.trim() || ''
      };
    });
    check(`[KB] ${routeLabel}: internal chip Enter pushes stack & reveals reachable Back button`,
      backState.visible, JSON.stringify(backState));
    if (backState.visible) {
      await page.evaluate(() => document.querySelector('#detail-panel .dp-back')?.focus());
      await page.keyboard.press('Enter');
      await page.waitForTimeout(80);
    }
  }

  // Press Escape -> panel closes and focus returns to originating SVG trigger (NEVER document.body!)
  // Wait 200ms after close so any ResizeObserver SVG redraw (e.g. /timing) settles before asserting focus!
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => Boolean(document.getElementById('detail-panel')?.hidden), null, { timeout: 3000 }).catch(() => {});
  await page.waitForTimeout(200);

  const afterEsc = await page.evaluate((originDetail) => {
    const dp = document.getElementById('detail-panel');
    const origin = document.querySelector('[data-a11y-kb-origin="1"]');
    const ae = document.activeElement;
    const closed = Boolean(dp && dp.hidden);
    const returnedToOrigin = Boolean(
      (origin && ae === origin) ||
      (originDetail && ae && ae.getAttribute('data-detail') === originDetail && ae.closest('svg'))
    );
    const lostToBody = !ae || ae === document.body || ae === document.documentElement;
    const activeDesc = ae ? `${ae.tagName.toLowerCase()}${ae.id ? '#' + ae.id : ''}[data-detail="${ae.getAttribute('data-detail') || ''}"]` : 'null';
    origin?.removeAttribute('data-a11y-kb-origin');
    return { closed, returnedToOrigin, lostToBody, activeDesc };
  }, prep.detail);

  check(
    `[KB] ${routeLabel} (${key}): Escape closes Detail Panel & restores focus to originating SVG trigger`,
    afterEsc.closed && afterEsc.returnedToOrigin && !afterEsc.lostToBody,
    JSON.stringify(afterEsc)
  );
}

async function checkSmallTargets(page, scope = 'body') {
  return page.$$eval(
    `${scope} :is(button, select, summary, a.btn, a.system-tab, input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="range"]))`,
    (els) => els
      .filter((e) => {
        const r = e.getBoundingClientRect();
        const cs = getComputedStyle(e);
        return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && !e.closest('[hidden]') && !e.closest('.hidden') && r.height < 43.5;
      })
      .map((e) => `${e.tagName.toLowerCase()}.${String(e.className || '').trim().split(/\s+/)[0] || ''}:${(e.textContent || e.getAttribute('aria-label') || '').trim().slice(0, 26)}=${Math.round(e.getBoundingClientRect().height)}px`)
  );
}

const persistDir = mkdtempSync(join(tmpdir(), 'natal-a11y-'));
let child = null;
let browser = null;

try {
  if (!existsSync(join(APP_DIST, 'index.html'))) {
    throw new Error('app/dist/index.html is missing — run `npm run build` first.');
  }

  let baseUrl = process.env.SMOKE_BASE_URL || null;
  if (!baseUrl) {
    execFileSync(
      'npx',
      ['wrangler', 'd1', 'migrations', 'apply', 'natal-staging', '--local', '--persist-to', persistDir],
      { cwd: ROOT, env: { ...process.env, CI: 'true', WRANGLER_HIDE_BANNER: 'true' }, stdio: 'pipe' }
    );

    const port = await getFreePort();
    baseUrl = `http://localhost:${port}`;
    const secret = randomBytes(32).toString('hex');
    const logChunks = [];

    child = spawn(
      'npx',
      [
        'wrangler', 'dev',
        '--local',
        '--ip', '127.0.0.1',
        '--port', String(port),
        '--local-upstream', `localhost:${port}`,
        '--persist-to', persistDir,
        '--var', `BETTER_AUTH_SECRET:${secret}`,
        '--var', 'LOCAL_TEST_MODE:true'
      ],
      {
        cwd: ROOT,
        env: { ...process.env, WRANGLER_HIDE_BANNER: 'true', CI: 'true' },
        stdio: ['ignore', 'pipe', 'pipe']
      }
    );
    child.stdout.on('data', (d) => logChunks.push(d.toString()));
    child.stderr.on('data', (d) => logChunks.push(d.toString()));

    await waitForHealth(baseUrl, child, logChunks);
  }

  const executablePath = findChromePath();
  browser = await chromium.launch({
    ...(executablePath ? { executablePath } : {}),
    headless: true
  });

  const consoleErrors = [];
  const pageErrors = [];
  const failedRequests = [];

  function attachListeners(page) {
    page.on('console', (m) => {
      if (m.type() === 'error' || /Content Security Policy/i.test(m.text())) {
        consoleErrors.push(m.text());
      }
    });
    page.on('pageerror', (e) => pageErrors.push(e.message));
    page.on('requestfailed', (r) => {
      const err = r.failure()?.errorText || 'failed';
      if (err === 'net::ERR_ABORTED') return;
      failedRequests.push(`${r.method()} ${r.url()} (${err})`);
    });
    page.on('response', (r) => {
      if (r.status() >= 400 && !r.url().includes('favicon')) {
        failedRequests.push(`HTTP ${r.status()} ${r.url()}`);
      }
    });
  }

  // =========================================================================
  // PART 4: Legacy OHD `bodygraph-theme` Migration Browser Check
  // =========================================================================
  {
    const legacyDarkCtx = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'light' });
    await legacyDarkCtx.addInitScript(() => {
      localStorage.removeItem('obc_theme_v1');
      localStorage.setItem('bodygraph-theme', 'dark');
    });
    const p1 = await legacyDarkCtx.newPage();
    attachListeners(p1);
    await p1.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
    const res1 = await p1.evaluate(() => ({
      theme: document.documentElement.getAttribute('data-theme'),
      legacy: localStorage.getItem('bodygraph-theme'),
      obc: localStorage.getItem('obc_theme_v1')
    }));
    check('[OHD Theme] Legacy bodygraph-theme="dark" resolves dark without deleting legacy key',
      res1.theme === 'dark' && res1.legacy === 'dark' && res1.obc === null, JSON.stringify(res1));
    await legacyDarkCtx.close();

    const legacyLightCtx = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'dark' });
    await legacyLightCtx.addInitScript(() => {
      localStorage.removeItem('obc_theme_v1');
      localStorage.setItem('bodygraph-theme', 'light');
    });
    const p2 = await legacyLightCtx.newPage();
    attachListeners(p2);
    await p2.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
    const res2 = await p2.evaluate(() => ({
      theme: document.documentElement.getAttribute('data-theme'),
      legacy: localStorage.getItem('bodygraph-theme')
    }));
    check('[OHD Theme] Legacy bodygraph-theme="light" overrides prefers-color-scheme:dark & keeps legacy key',
      res2.theme === 'light' && res2.legacy === 'light', JSON.stringify(res2));
    await legacyLightCtx.close();
  }

  // =========================================================================
  // MAIN AUDIT CONTEXT (1280×900): Load Ingrid Solheim + Sign In
  // =========================================================================
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  attachListeners(page);

  await page.goto(`${baseUrl}/?new=1`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-view="entry"]');
  await page.click('[data-role="sample-disclosure"] summary');
  await page.click('[data-sample-id="sample-exact-tromso"]');
  await page.waitForSelector('[data-view="compare"]');   // a sample opens All Systems
  await page.goto(`${baseUrl}/astrology`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-view="chart"][data-system="tropical"]');

  // Sign in via LOCAL_TEST_MODE=true so `/folio` can be audited too
  const email = `a11y-audit-${Date.now()}@example.com`;
  await page.goto(`${baseUrl}/settings`, { waitUntil: 'networkidle' });
  await page.fill('input[type="email"]', email);
  await page.click('[data-role="sign-in-form"] button[type="submit"]');
  await page.click('[data-role="link-sent"] a:has-text("Finish signing in")');
  await Promise.all([
    page.waitForURL((u) => !u.pathname.startsWith('/auth/'), { timeout: 15_000 }),
    page.click('a:has-text("Sign in to Open Birth Chart")')
  ]);
  await page.waitForLoadState('networkidle');
  await page.waitForFunction(
    () => document.querySelector('[data-role="account-pill"]')?.textContent !== 'Sign in',
    null,
    { timeout: 15_000 }
  );
  await page.goto(`${baseUrl}/people`, { waitUntil: 'networkidle' });
  await page.click('[data-person-id="sample-exact-tromso"] >> text=View Chart');
  await page.waitForSelector('[data-view="chart"]');

  const SYSTEM_ROUTES = [
    {
      name: 'Human Design',
      path: '/human-design',
      waitSel: 'svg.bodygraph-svg',
      svgTrigger: 'svg.bodygraph-svg .bg-center[data-detail][tabindex="0"]',
      spaceTrigger: 'svg.bodygraph-svg .bg-gate[data-detail][tabindex="0"]',
      testTab: true
    },
    {
      name: 'Astrology',
      path: '/astrology',
      waitSel: 'svg[data-plate="tropical"]',
      svgTrigger: 'svg[data-plate="tropical"] [data-detail^="planet:"][tabindex="0"]',
      spaceTrigger: 'svg[data-plate="tropical"] [data-detail^="sign:"][tabindex="0"]'
    },
    {
      name: 'Vedic',
      path: '/vedic',
      waitSel: 'svg[data-plate="vedic"]',
      svgTrigger: 'svg[data-plate="vedic"] [data-detail^="graha:"][tabindex="0"]'
    },
    {
      name: 'Astrocartography',
      path: '/astrocartography',
      waitSel: 'svg[data-plate="places"]',
      svgTrigger: 'svg[data-plate="places"] [data-detail^="line:"][tabindex="0"]'
    },
    {
      name: 'Gene Keys',
      path: '/gene-keys',
      waitSel: 'svg[data-plate="gk"]',
      svgTrigger: 'svg[data-plate="gk"] [data-detail^="sphere:"][tabindex="0"]'
    },
    {
      name: 'Timing',
      path: '/timing?system=all',
      waitSel: 'svg.tl-svg',
      svgTrigger: 'svg.tl-svg [data-detail][tabindex="0"]'
    },
    {
      name: 'Bond',
      path: '/bond',
      waitSel: '[data-view="bond"]',
      svgTrigger: '[data-role="bond-composite-graph"] svg.bodygraph-svg .bg-gate[data-detail][tabindex="0"]'
    }
  ];

  // =========================================================================
  // PART 1 & PART 2: Contrast Audit (Light & Dark) + Keyboard Audit across all routes
  // =========================================================================
  for (const theme of ['light', 'dark']) {
    for (const route of SYSTEM_ROUTES) {
      await page.goto(`${baseUrl}${route.path}`, { waitUntil: 'networkidle' });
      await page.waitForSelector(route.waitSel);
      // Wait for signed-in account hydration to settle so background sync redraw finishes before auditing
      await page.waitForFunction(
        () => document.querySelector('[data-role="account-pill"]')?.textContent !== 'Sign in',
        null,
        { timeout: 10_000 }
      ).catch(() => {});
      if (route.path === '/bond') {
        const loadSamples = page.locator('[data-action="load-sample-bond-people"]');
        if (await loadSamples.count() > 0) await loadSamples.click();
        await page.waitForSelector('[data-role="bond-composite-graph"] svg.bodygraph-svg');
      }
      await setTheme(page, theme);
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(180);

      // Invariants check
      const inv = await page.evaluate(() => ({
        styled: document.querySelectorAll('[style]').length,
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        text: document.body.innerText || ''
      }));
      check(`[${theme}] ${route.name}: 0 [style] & 0 overflow & 0 IP leaks`,
        inv.styled === 0 && inv.overflow <= 0 && !RUDD_FORBIDDEN_RE.test(inv.text),
        `styled=${inv.styled} overflow=${inv.overflow}`);

      // Full-page computed WCAG AA contrast scan
      const scan = await scanContrast(page);
      check(
        `[${theme}] ${route.name}: page contrast WCAG AA (${scan.scanned} text nodes)`,
        scan.violations.length === 0,
        scan.violations.length ? JSON.stringify(scan.violations.slice(0, 8), null, 2) : `0 violations`
      );

      // Targeted spotlight checks
      if (route.path === '/human-design') {
        await measureTarget(page, `HD Design column numerals (${theme})`, '.bg-planets-design .bg-planet-act', { minRequired: 4.5 });
        await measureTarget(page, `HD Design column header (${theme})`, '.bg-planets-design .bg-planets-head', { minRequired: 4.5 });
        await measureTarget(page, `HD * birth-time footnote (${theme})`, '[data-role="bg-ts-footnote"]', { minRequired: 4.5 });
        // Also measure hovered/lit Design row (.row-lit) by clicking a Design row so ochre-wash contrast is audited!
        const firstDesignBtn = page.locator('.bg-planets-design .bg-planet-row[data-detail]').first();
        if (await firstDesignBtn.count() > 0) {
          await firstDesignBtn.click();
          await page.waitForFunction(() => !document.getElementById('detail-panel')?.hidden);
          await page.waitForTimeout(150);
          const hasLitDesign = await page.locator('.bg-planets-design .bg-planet-row.row-lit .bg-planet-act').count();
          if (hasLitDesign > 0) {
            await measureTarget(page, `HD Design lit row numerals (${theme})`, '.bg-planets-design .bg-planet-row.row-lit .bg-planet-act', { minRequired: 4.5 });
          }
          await closeDetailIfOpen(page);
        }
        // Also check time-sensitive (*) Design row if present
        const hasTsDesign = await page.locator('.bg-planets-design .bg-planet-row[data-time-sensitive="true"] .bg-planet-act').count();
        if (hasTsDesign > 0) {
          await measureTarget(page, `HD Design * time-sensitive numerals (${theme})`, '.bg-planets-design .bg-planet-row[data-time-sensitive="true"] .bg-planet-act', { minRequired: 4.5 });
        }
      }

      if (route.path === '/bond') {
        // Click channel 6-59 (or first channel row) so it's amber-selected (.row-lit) + Bond Detail Panel open
        const ch659 = page.locator('[data-role="bond-hd"] [data-detail="channel:6-59"]');
        const chRow = (await ch659.count() > 0) ? ch659.first() : page.locator('[data-role="bond-hd"] [data-detail^="channel:"]').first();
        if (await chRow.count() > 0) {
          await chRow.click();
          await page.waitForFunction(() => !document.getElementById('detail-panel')?.hidden);
          await page.waitForTimeout(250);
          await measureTarget(page, `Bond selected row Held by (${theme})`, '.bond-clickable-row.row-lit td', { minRequired: 4.5 });
          await measureTarget(page, `Bond Detail Panel eyebrows (${theme})`, '#detail-panel .dp-section-label, #detail-panel .detail-label', { minRequired: 4.5 });
          const italicSel = await page.evaluate(() => {
            const dp = document.getElementById('detail-panel');
            if (dp?.querySelector('.dp-editorial-question')) return '#detail-panel .dp-editorial-question';
            if (dp?.querySelector('.dp-soft')) return '#detail-panel .dp-soft';
            if (dp?.querySelector('em')) return '#detail-panel em';
            return '#detail-panel .dp-text';
          });
          await measureTarget(page, `Bond Detail Panel italic/prompt (${theme})`, italicSel, { minRequired: 4.5 });
          const dpScan = await scanContrast(page, { rootSelector: '#detail-panel', ignoreClosedPanel: false });
          check(
            `[${theme}] Bond Detail Panel contrast WCAG AA (${dpScan.scanned} text nodes)`,
            dpScan.violations.length === 0,
            dpScan.violations.length ? JSON.stringify(dpScan.violations.slice(0, 8), null, 2) : `0 violations`
          );
          await closeDetailIfOpen(page);
        }
      }

      // Open Detail Panel on every system and scan its contrast in both Light and Dark!
      if (route.path !== '/bond') {
        const focusedInfo = await page.evaluate((sel) => {
          const el = document.querySelector(sel);
          el?.focus();
          return {
            found: Boolean(el),
            focused: document.activeElement === el,
            activeTag: document.activeElement?.tagName?.toLowerCase() || null,
            detail: el?.getAttribute('data-detail') || null
          };
        }, route.svgTrigger);
        await page.keyboard.press('Enter');
        await page.waitForFunction(() => {
          const dp = document.getElementById('detail-panel');
          return Boolean(dp && !dp.hidden && dp.classList.contains('open'));
        }, null, { timeout: 4000 }).catch(() => {});
        await page.waitForTimeout(250);
        const dpScan = await scanContrast(page, { rootSelector: '#detail-panel', ignoreClosedPanel: false });
        check(
          `[${theme}] ${route.name} Detail Panel contrast WCAG AA (${dpScan.scanned} text nodes)`,
          dpScan.scanned > 0 && dpScan.violations.length === 0,
          dpScan.violations.length
            ? JSON.stringify(dpScan.violations.slice(0, 8), null, 2)
            : (dpScan.scanned > 0 ? `${dpScan.scanned} nodes, 0 violations` : `0 nodes; focus=${JSON.stringify(focusedInfo)}`)
        );
        await closeDetailIfOpen(page);
      }

      // Keyboard-only SVG navigation check (run in light mode once + Space test on HD & Astrology; also verify dark on HD)
      if (theme === 'light') {
        await auditKeyboardSvgFlow(page, `${route.name} (${theme})`, route.svgTrigger, {
          key: 'Enter',
          testTabFirst: Boolean(route.testTab)
        });
        if (route.spaceTrigger) {
          await auditKeyboardSvgFlow(page, `${route.name} Space (${theme})`, route.spaceTrigger, { key: ' ' });
        }
      }
    }

    // Signed-in /folio contrast audit in both Light and Dark
    await page.goto(`${baseUrl}/folio`, { waitUntil: 'networkidle' });
    await page.waitForSelector('.folio-page');
    await setTheme(page, theme);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(200);

    const folioInv = await page.evaluate(() => ({
      styled: document.querySelectorAll('[style]').length,
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth
    }));
    check(`[${theme}] Folio: 0 [style] & 0 overflow`, folioInv.styled === 0 && folioInv.overflow <= 0, JSON.stringify(folioInv));

    await measureTarget(page, `Folio toolbar helper text (${theme})`, '.folio-print-toolbar p, .folio-print-toolbar .muted, .folio-print-toolbar .folio-toolbar-note, .folio-print-toolbar span', { minRequired: 4.5 });
    await measureTarget(page, `Folio toolbar buttons (${theme})`, '.folio-print-toolbar button, .folio-print-toolbar a.btn', { minRequired: 4.5 });

    const folioScan = await scanContrast(page);
    check(
      `[${theme}] Folio contrast WCAG AA (${folioScan.scanned} text nodes)`,
      folioScan.violations.length === 0,
      folioScan.violations.length ? JSON.stringify(folioScan.violations.slice(0, 8), null, 2) : `0 violations`
    );
  }

  // =========================================================================
  // PART 3: Reduced-Motion (`prefers-reduced-motion: reduce`) & Mobile Touch Targets
  // =========================================================================
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const rmTargets = [
    { path: '/human-design', waitSel: 'svg.bodygraph-svg', els: ['.detail-panel', '.bg-planet-row', '.btn', '.bodygraph-svg .bg-center'] },
    { path: '/timing?system=all', waitSel: 'svg.tl-svg', els: ['.tl-ch-bar', '.tl-clickable-card', '.tl-chapter-trigger'] },
    { path: '/timing?system=vedic', waitSel: 'svg.tl-svg', els: ['.tl-era-maha-rect', '.tl-era-antara-rect'] },
    { path: '/bond', waitSel: '[data-role="bond-composite-graph"] svg.bodygraph-svg', els: ['.bond-clickable-row', '.conn-legend-btn', '.bond-clickable-card'] }
  ];
  for (const t of rmTargets) {
    await page.goto(`${baseUrl}${t.path}`, { waitUntil: 'networkidle' });
    await page.waitForSelector(t.waitSel);
    const rmResult = await page.evaluate((sels) => {
      const results = [];
      for (const s of sels) {
        const el = document.querySelector(s);
        if (!el) continue;
        const cs = getComputedStyle(el);
        const parseMaxMs = (v) => Math.max(...String(v || '0s').split(',').map((p) => {
          const x = p.trim();
          if (x.endsWith('ms')) return parseFloat(x) || 0;
          if (x.endsWith('s')) return (parseFloat(x) || 0) * 1000;
          return 0;
        }));
        results.push({
          selector: s,
          transitionMs: parseMaxMs(cs.transitionDuration),
          animationMs: parseMaxMs(cs.animationDuration)
        });
      }
      return {
        results,
        styled: document.querySelectorAll('[style]').length
      };
    }, t.els);
    const allCollapsed = rmResult.results.every((r) => r.transitionMs <= 1 && r.animationMs <= 1);
    check(
      `[Reduced Motion] ${t.path}: transitions & animations collapse (<= 1ms) & 0 [style]`,
      rmResult.results.length > 0 && allCollapsed && rmResult.styled === 0,
      JSON.stringify(rmResult)
    );
  }
  await page.emulateMedia({ reducedMotion: 'no-preference' });

  // Mobile 390×844 touch-target + reduced-motion sanity check
  const mobileCtx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    reducedMotion: 'reduce'
  });
  const mPage = await mobileCtx.newPage();
  attachListeners(mPage);
  await mPage.goto(`${baseUrl}/?new=1`, { waitUntil: 'networkidle' });
  await mPage.click('[data-role="sample-disclosure"] summary');
  await mPage.click('[data-sample-id="sample-exact-tromso"]');
  await mPage.waitForSelector('[data-view="compare"] figure[data-system] svg');   // a sample opens All Systems

  for (const r of ['/compare', '/astrology', '/human-design', '/gene-keys', '/astrocartography', '/vedic', '/timing?system=all', '/timing?system=hd', '/timing?system=gene-keys', '/timing?system=vedic', '/bond']) {
    await mPage.goto(`${baseUrl}${r}`, { waitUntil: 'networkidle' });
    if (r === '/bond') {
      const btn = mPage.locator('[data-action="load-sample-bond-people"]');
      if (await btn.count() > 0) await btn.click();
      await mPage.waitForSelector('[data-role="bond-composite-graph"] svg.bodygraph-svg');
    }
    await mPage.waitForTimeout(150);
    const small = await checkSmallTargets(mPage);
    const styled = await mPage.evaluate(() => document.querySelectorAll('[style]').length);
    check(`[Mobile 390/Reduced-Motion] ${r}: touch targets >= 44px & 0 [style]`,
      small.length === 0 && styled === 0,
      `small=[${small.slice(0, 6).join(', ')}] styled=${styled}`);
  }
  await mobileCtx.close();

  // Global error invariants
  check('Zero console / CSP errors across entire audit', consoleErrors.length === 0, consoleErrors.join(' | '));
  check('Zero uncaught page errors across entire audit', pageErrors.length === 0, pageErrors.join(' | '));
  check('Zero failed network requests across entire audit', failedRequests.length === 0, failedRequests.join(' | '));

  console.log('\n--- SPOTLIGHT CONTRAST METRICS ---');
  for (const m of spotlightMetrics) {
    console.log(`  ${m.label}: ${m.ratio}:1 (fg=${m.fg}, bg=${m.bg}, fs=${m.fontSize}px, req>=${m.minRequired}:1)`);
  }

  console.log(`\na11y audit finished: ${passed} passed, ${failures} failed.`);
  if (failures > 0) process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  if (child && child.exitCode === null) {
    child.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 400));
    if (child.exitCode === null) child.kill('SIGKILL');
  }
  rmSync(persistDir, { recursive: true, force: true });
}
