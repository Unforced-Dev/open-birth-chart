/**
 * Small, CSP-safe DOM helpers (zero inline style attributes, zero eval/inline scripts).
 */

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  if (attrs) {
    for (const [key, val] of Object.entries(attrs)) {
      if (val === undefined || val === null || val === false) continue;
      if (key === 'className' || key === 'class') {
        node.className = String(val);
      } else if (key === 'text') {
        node.textContent = String(val);
      } else if (key === 'dataset' && typeof val === 'object') {
        for (const [dk, dv] of Object.entries(val)) {
          if (dv !== undefined && dv !== null) node.dataset[dk] = String(dv);
        }
      } else if (key.startsWith('on') && typeof val === 'function') {
        node.addEventListener(key.slice(2).toLowerCase(), val);
      } else if (key === 'checked' || key === 'disabled' || key === 'selected' || key === 'open' || key === 'required') {
        node[key] = Boolean(val);
      } else if (key === 'value') {
        node.value = String(val);
      } else if (key === 'style') {
        // Strict CSP guard: ignore inline style attributes everywhere.
        continue;
      } else {
        node.setAttribute(key, val === true ? '' : String(val));
      }
    }
  }
  appendChildren(node, children);
  return node;
}

export function appendChildren(parent, children) {
  for (const child of children) {
    if (child === undefined || child === null || child === false) continue;
    if (Array.isArray(child)) {
      appendChildren(parent, child);
    } else if (child instanceof Node) {
      parent.appendChild(child);
    } else {
      parent.appendChild(document.createTextNode(String(child)));
    }
  }
}

export function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
  return node;
}

/**
 * Safely parse a DOM-free SVG string returned by `@natal/plates` into a real SVGElement.
 */
export function mountSvg(container, svgString) {
  clear(container);
  if (!svgString) return null;
  const parser = new DOMParser();
  const doc = parser.parseFromString(svgString, 'image/svg+xml');
  const svg = doc.documentElement;
  if (!svg || svg.nodeName.toLowerCase() !== 'svg') return null;
  const imported = document.importNode(svg, true);
  container.appendChild(imported);
  return imported;
}

let toastHost = null;
export function setToastHost(node) {
  toastHost = node;
}

let toastTimer = null;

/**
 * One toast at a time: a new message replaces the one on screen instead of stacking,
 * so on a phone a burst of toasts never piles up over the plates.
 * `action` ({ label, onPress }) puts one button in it, such as Undo.
 */
export function showToast(message, durationMs = 2800, action = null) {
  if (!toastHost) return;
  clearTimeout(toastTimer);
  toastHost.replaceChildren();
  const item = el('div', { className: 'toast', role: 'status' }, message, action
    ? el('button', { type: 'button', className: 'toast-action', dataset: { action: 'toast-action' }, onClick: () => { dismissToast(); action.onPress(); } }, action.label)
    : null);
  toastHost.appendChild(item);
  toastTimer = setTimeout(() => {
    item.remove();
  }, durationMs);
}

/** Clear the toast now (an opening sheet should not sit under a stale message). */
export function dismissToast() {
  clearTimeout(toastTimer);
  toastHost?.replaceChildren();
}

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function formatIsoDateShort(iso) {
  if (!iso || typeof iso !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return String(iso ?? '');
  const y = iso.slice(0, 4);
  const m = Number(iso.slice(5, 7)) - 1;
  const d = Number(iso.slice(8, 10));
  return `${MONTHS_SHORT[m] ?? ''} ${d}, ${y}`;
}

export function formatUtcOffset(offset) {
  if (typeof offset !== 'number' || !Number.isFinite(offset)) return 'UTC';
  const sign = offset >= 0 ? '+' : '−';
  const abs = Math.abs(offset);
  const hours = Math.floor(abs);
  const mins = Math.round((abs - hours) * 60);
  return mins ? `UTC${sign}${hours}:${String(mins).padStart(2, '0')}` : `UTC${sign}${hours}`;
}

export function formatBirthTimeBadge(time) {
  if (!time || time.certainty === 'unknown') return 'Time unknown';
  if (time.certainty === 'approximate' && time.window) {
    return `Approx. ${time.window.start}–${time.window.end}`;
  }
  if (time.certainty === 'exact' && time.time) return time.time;
  return 'Time unknown';
}

export function chapterProgressValue(chapter, asOf) {
  if (!chapter?.start || !chapter?.end || !asOf) return 50;
  const s = Date.parse(`${chapter.start}T00:00:00Z`);
  const e = Date.parse(`${chapter.end}T00:00:00Z`);
  const n = Date.parse(`${asOf}T00:00:00Z`);
  if (!Number.isFinite(s) || !Number.isFinite(e) || !Number.isFinite(n) || e <= s) return 50;
  return Math.max(2, Math.min(100, Math.round(((n - s) / (e - s)) * 100)));
}

export function addDaysIso(isoDate, deltaDays) {
  const ms = Date.parse(`${isoDate}T00:00:00Z`);
  if (!Number.isFinite(ms)) return isoDate;
  return new Date(ms + deltaDays * 86400000).toISOString().slice(0, 10);
}

export function diffDaysIso(fromIso, toIso) {
  const a = Date.parse(`${fromIso}T00:00:00Z`);
  const b = Date.parse(`${toIso}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.round((b - a) / 86400000);
}

export function downloadTextFile(filename, text, mime = 'text/markdown;charset=utf-8') {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function copyToClipboard(text) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback
    }
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.className = 'sr-only';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  ta.remove();
  return ok;
}
