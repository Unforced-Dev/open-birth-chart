/**
 * One small, safe Markdown renderer for text written by an AI or a person (Ask answers, notes,
 * readings). It builds DOM nodes one by one: no innerHTML, no HTML pass-through, no inline style.
 * Raw HTML stays visible as plain text. A link that can't be made clickable shows its label as text:
 * with a script-like target only the label, otherwise the label and its target in brackets.
 *
 * Blocks: headings (# to ###; deeper ones read as ###), paragraphs with line breaks, fenced code,
 * ordered and bulleted lists (nested by indent), blockquotes, horizontal rules.
 * Inline: **bold**, *italic*, `code`, [links](https://…) with http(s) or same-site "/" targets only.
 */

import { el } from './dom.js';

// A backtick fence's info string can't hold a backtick ("```npm i```" on one line is inline code).
const FENCE_RE = /^\s{0,3}(?:(`{3,})[^`]*|(~{3,}).*)$/;
const HEADING_RE = /^[ \t]{0,3}(#{1,6})(?:[ \t]+|$)/; // the opener only; the text is trimmed by hand (no backtracking)
const HR_RE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const LIST_RE = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const QUOTE_RE = /^\s{0,3}>\s?(.*)$/;
const ESCAPABLE = '\\`*_{}[]()#+-.!>~|';
const MAX_DEPTH = 6; // quotes and lists nested deeper than this read as text

/** Targets never shown, even as text: they only ever run script or reach another host unseen. */
const UNSAFE_TARGET_RE = /^(?:[\s\u0000-\u001f]*(?:javascript|data|vbscript|file)\s*:|\/\/|\\\\)/i;

/** A link target the renderer will make clickable: http(s) URLs and same-site paths ("/x", not "//x"). */
export function safeHref(raw) {
  const url = String(raw || '').trim();
  if (!url || /[\s\u0000-\u001f\u007f<>"'`\\]/.test(url)) return null;
  if (/^https?:\/\/[^/?#]/i.test(url)) return url;
  if (/^\/(?![/\\])/.test(url)) return url;
  return null;
}

// ---------------------------------------------------------------------------------------------
// Inline

/**
 * Where the closing marker sits for an emphasis run opened at `start`, or -1. Whether a marker can
 * close depends only on its own neighbours, so once a search from some point finds nothing, any later
 * search finds nothing too: `failedFrom` remembers that, which keeps long runs of "*a *a *a" linear.
 */
function closingIndex(src, marker, start, failedFrom) {
  if (start >= src.length || /\s/.test(src[start])) return -1; // "* x" never opens
  if (failedFrom[marker] !== undefined && start >= failedFrom[marker]) return -1;
  let from = start;
  for (;;) {
    const at = src.indexOf(marker, from);
    if (at < 0) {
      failedFrom[marker] = Math.min(failedFrom[marker] ?? Infinity, start);
      return -1;
    }
    const before = src[at - 1];
    const escaped = before === '\\';
    // A single marker that is really half of a double one is skipped (`*a **b** c*`).
    const partOfDouble = marker.length === 1 && (src[at + 1] === marker || before === marker);
    // A double closer inside a longer run (`______`) is the run itself, not the end of bold text.
    const insideRun = marker.length === 2 && before === marker[0];
    const wordAfter = marker[0] === '_' && /[\p{L}\p{N}]/u.test(src[at + marker.length] || '');
    // A closer right at the start would make it empty (`*****` stays as written).
    if (at > start && !/\s/.test(before) && !escaped && !partOfDouble && !insideRun && !wordAfter) {
      // `***x***`: a double closer takes the end of a longer run, leaving the inner `*` for italics.
      let end = at;
      while (marker.length === 2 && src[end + 2] === marker[0]) end++;
      return end;
    }
    from = at + marker.length;
  }
}

function parseInline(src, { links = true } = {}) {
  const out = [];
  let buf = '';
  const flush = () => { if (buf) { out.push(buf); buf = ''; } };
  const failedFrom = {};
  let i = 0;
  while (i < src.length) {
    const c = src[i];

    if (c === '\\' && i + 1 < src.length && ESCAPABLE.includes(src[i + 1])) {
      buf += src[i + 1];
      i += 2;
      continue;
    }

    if (c === '`') {
      let run = 1;
      while (src[i + run] === '`') run++;
      const fence = '`'.repeat(run);
      const end = src.indexOf(fence, i + run);
      if (end > i + run) {
        flush();
        out.push(el('code', { className: 'md-code' }, src.slice(i + run, end).replace(/^ (.+) $/, '$1')));
        i = end + run;
        continue;
      }
      buf += fence;
      i += run;
      continue;
    }

    if (c === '[' && links) {
      const close = src.indexOf(']', i + 1);
      if (close > i + 1 && src[close + 1] === '(') {
        // The target ends at the ')' that balances its '(' (Wikipedia's "Saturn_(planet)" keeps its tail).
        let urlEnd = -1;
        for (let j = close + 2, depth = 0; j < src.length && j < close + 8200; j++) { // a URL past 8 KB stays text
          if (src[j] === '(') depth++;
          else if (src[j] === ')') { if (depth === 0) { urlEnd = j; break; } depth--; }
        }
        if (urlEnd > close + 1) {
          const label = src.slice(i + 1, close);
          // A link title ([a](url "Title")) is not part of the address.
          const target = src.slice(close + 2, urlEnd).trim().replace(/\s+("[^"]*"|'[^']*'|\([^)]*\))$/, '');
          const href = safeHref(target);
          if (href && !label.includes('[')) {
            flush();
            const external = /^https?:/i.test(href);
            out.push(el('a', {
              href,
              className: 'md-link',
              ...(external ? { target: '_blank', rel: 'noopener noreferrer nofollow' } : {})
            }, ...parseInline(label, { links: false })));
            i = urlEnd + 1;
            continue;
          }
          if (!href && label && !label.includes('[')) {
            // Not clickable. A script-like target (javascript:, data:, vbscript:, file:, //host) is
            // dropped and only the label shows, as are empty targets and ones starting with '#', '.' or '/';
            // any other (mailto:, a bare domain) stays readable beside its label, as text, without its title.
            flush();
            out.push(...parseInline(label, { links: false }));
            if (target && !/^[#./]/.test(target) && !UNSAFE_TARGET_RE.test(target)) buf += ` (${target})`;
            i = urlEnd + 1;
            continue;
          }
          // An odd link (a nested '[' in the label) stays exactly as written, as text.
          buf += src.slice(i, urlEnd + 1);
          i = urlEnd + 1;
          continue;
        }
      }
    }

    if (c === '*' || c === '_') {
      const prev = src[i - 1] || '';
      const opensWord = c === '*' || !/[\p{L}\p{N}]/u.test(prev);
      const double = src[i + 1] === c;
      const marker = double ? c + c : c;
      if (opensWord) {
        const end = closingIndex(src, marker, i + marker.length, failedFrom);
        if (end > 0) {
          flush();
          const inner = parseInline(src.slice(i + marker.length, end), { links });
          out.push(double ? el('strong', {}, ...inner) : el('em', {}, ...inner));
          i = end + marker.length;
          continue;
        }
      }
      buf += marker;
      i += marker.length;
      continue;
    }

    buf += c;
    i++;
  }
  flush();
  return out;
}

/** Inline content of several lines, with a line break between them. */
function inlineLines(lines) {
  const out = [];
  lines.forEach((line, idx) => {
    if (idx) out.push(el('br'));
    out.push(...parseInline(line.trim()));
  });
  return out;
}

// ---------------------------------------------------------------------------------------------
// Blocks

const isBlank = (line) => !line.trim();
const startsBlock = (line) => FENCE_RE.test(line) || HEADING_RE.test(line) || HR_RE.test(line) || LIST_RE.test(line) || QUOTE_RE.test(line);
const indentOf = (s) => s.replace(/\t/g, '    ').length;

function renderList(lines, start, depth) {
  // Gather the list: item lines, their indented continuations, and blank lines inside it.
  const items = [];
  let i = start;
  while (i < lines.length) {
    const line = lines[i];
    const m = LIST_RE.exec(line);
    if (m && !HR_RE.test(line)) {
      // A bulleted list followed by a numbered one (or the reverse) at the outer level is two lists.
      if (items.length && indentOf(m[1]) <= items[0].indent && /\d/.test(m[2]) !== items[0].ordered) break;
      items.push({ indent: indentOf(m[1]), ordered: /\d/.test(m[2]), num: parseInt(m[2], 10), lines: [m[3]] });
      i++;
      continue;
    }
    if (isBlank(line)) {
      const next = lines[i + 1];
      if (next !== undefined && (LIST_RE.test(next) || /^\s+\S/.test(next)) && !HR_RE.test(next)) { i++; continue; }
      break;
    }
    if (/^\s+\S/.test(line) && items.length && !startsBlock(line.trim())) {
      items[items.length - 1].lines.push(line.trim());
      i++;
      continue;
    }
    if (!startsBlock(line) && items.length && !isBlank(lines[i - 1] ?? '')) {
      items[items.length - 1].lines.push(line.trim()); // a lazy continuation line
      i++;
      continue;
    }
    break;
  }

  const makeList = (item) => {
    const list = el(item.ordered ? 'ol' : 'ul', { className: 'md-list' });
    if (item.ordered && Number.isFinite(item.num) && item.num !== 1) list.setAttribute('start', String(item.num));
    return list;
  };
  const root = makeList(items[0]);
  const stack = [{ indent: items[0].indent, list: root, ordered: items[0].ordered, lastLi: null }];
  for (const item of items) {
    while (stack.length > 1 && item.indent < stack[stack.length - 1].indent) stack.pop();
    let top = stack[stack.length - 1];
    if (item.indent > top.indent && top.lastLi && stack.length < MAX_DEPTH + depth) {
      const nested = makeList(item);
      top.lastLi.append(nested);
      top = { indent: item.indent, list: nested, ordered: item.ordered, lastLi: null };
      stack.push(top);
    }
    const li = el('li', {}, ...inlineLines(item.lines));
    top.list.append(li);
    top.lastLi = li;
  }
  return { node: root, next: i };
}

function renderBlocks(lines, depth = 0, { paragraphClass } = {}) {
  const nodes = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (isBlank(line)) { i++; continue; }

    const fence = FENCE_RE.exec(line);
    if (fence) {
      const marker = fence[1] || fence[2];
      const closes = (l) => { const t = l.trim(); return t.length >= marker.length && t === marker[0].repeat(t.length); };
      const body = [];
      i++;
      while (i < lines.length && !closes(lines[i])) body.push(lines[i++]);
      i++; // the closing fence (or the end of the text)
      nodes.push(el('pre', { className: 'md-pre' }, el('code', {}, body.join('\n'))));
      continue;
    }

    const heading = HEADING_RE.exec(line);
    if (heading) {
      const level = Math.min(heading[1].length, 3);
      let text = line.slice(heading[0].length).trimEnd();
      const closing = /(?:^|[ \t])#+$/.exec(text); // "## Done ##" closes with #s; "C#" keeps its own
      if (closing) text = text.slice(0, closing.index).trimEnd();
      if (!text) {
        // A line of bare #s (a divider) stays as written.
        nodes.push(el('p', paragraphClass ? { className: paragraphClass } : {}, line.trim()));
        i++;
        continue;
      }
      // In a card, "#" is a section title, not the page's h1.
      nodes.push(el(`h${level + 2}`, { className: `md-h md-h${level}` }, ...parseInline(text)));
      i++;
      continue;
    }

    if (HR_RE.test(line)) {
      nodes.push(el('hr', { className: 'md-hr' }));
      i++;
      continue;
    }

    if (QUOTE_RE.test(line) && depth < MAX_DEPTH) {
      const inner = [];
      while (i < lines.length && !isBlank(lines[i])) {
        const q = QUOTE_RE.exec(lines[i]);
        inner.push(q ? q[1] : lines[i]);
        i++;
      }
      nodes.push(el('blockquote', { className: 'md-quote' }, ...renderBlocks(inner, depth + 1)));
      continue;
    }

    if (LIST_RE.test(line) && depth < MAX_DEPTH) {
      const { node, next } = renderList(lines, i, depth);
      nodes.push(node);
      i = next;
      continue;
    }

    const para = [line];
    i++;
    while (i < lines.length && !isBlank(lines[i]) && !startsBlock(lines[i])) para.push(lines[i++]);
    nodes.push(el('p', paragraphClass ? { className: paragraphClass } : {}, ...inlineLines(para)));
  }
  return nodes;
}

/**
 * Render Markdown text as a `div` of DOM nodes.
 * @param {string} text
 * @param {{ className?: string, paragraphClass?: string }} [opts]
 */
export function renderMarkdown(text, { className = 'md-body', paragraphClass } = {}) {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
  return el('div', { className }, ...renderBlocks(lines, 0, { paragraphClass }));
}
