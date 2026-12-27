/**
 * CSP-Safe, Zero-Inline-Style Pan & Zoom for the Astrocartography SVG (`app/src/components/places-panzoom.js`).
 *
 * Mutates ONLY the `<svg>` `viewBox` attribute (`x y w h`):
 * - ZERO `[style]` attributes anywhere in the DOM (strict CSP + app-smoke.mjs clean)
 * - Vector lines stay crisp at 1x–6x zoom (`vector-effect="non-scaling-stroke"`)
 * - Accessible `+`, `−`, `Reset` buttons (>= 44px on touch/mobile) + live zoom readout
 * - Mouse drag-to-pan (with 6px threshold so clicks on lines/dots never become pans)
 * - Wheel zoom anchored at cursor (without trapping page scroll-out at 1.0x)
 * - Two-finger touch pinch-zoom + pan
 * - Double-click background zoom + keyboard `+`/`-`/`0`/arrow keys
 */

import { el } from '../lib/dom.js';

const DEFAULT_MIN_ZOOM = 1;
const DEFAULT_MAX_ZOOM = 6;
const DRAG_THRESHOLD_PX = 6;

function round2(n) {
  return Math.round(n * 100) / 100;
}

export function parseViewBox(str) {
  const parts = String(str || '').trim().split(/[\s,]+/).map(Number);
  if (parts.length !== 4 || parts.some((v) => !Number.isFinite(v)) || parts[2] <= 0 || parts[3] <= 0) {
    return null;
  }
  return { x: parts[0], y: parts[1], w: parts[2], h: parts[3] };
}

export function formatViewBox(vb) {
  return `${round2(vb.x)} ${round2(vb.y)} ${round2(vb.w)} ${round2(vb.h)}`;
}

/**
 * Clamp a viewBox `{ x, y, w, h }` strictly inside `base` bounds and `[minZoom, maxZoom]`,
 * preserving the base aspect ratio.
 */
export function clampViewBox(vb, base, minZoom = DEFAULT_MIN_ZOOM, maxZoom = DEFAULT_MAX_ZOOM) {
  const minW = base.w / Math.max(1, maxZoom);
  const maxW = base.w / Math.max(0.1, minZoom);
  const w = Math.max(minW, Math.min(maxW, vb.w));
  const h = w * (base.h / base.w);
  const maxX = base.x + Math.max(0, base.w - w);
  const maxY = base.y + Math.max(0, base.h - h);
  const x = Math.max(base.x, Math.min(maxX, vb.x));
  const y = Math.max(base.y, Math.min(maxY, vb.y));
  return { x: round2(x), y: round2(y), w: round2(w), h: round2(h) };
}

/**
 * Zoom `vb` by `factor` (> 1 zooms in, < 1 zooms out) anchored around normalized point `(fx, fy)` in `[0, 1]`.
 */
export function zoomViewBox(vb, base, factor, fx = 0.5, fy = 0.5, minZoom = DEFAULT_MIN_ZOOM, maxZoom = DEFAULT_MAX_ZOOM) {
  const safeFactor = Number.isFinite(factor) && factor > 0 ? factor : 1;
  const nextW = vb.w / safeFactor;
  const nextH = nextW * (base.h / base.w);
  const anchorX = vb.x + vb.w * fx;
  const anchorY = vb.y + vb.h * fy;
  const nextX = anchorX - nextW * fx;
  const nextY = anchorY - nextH * fy;
  return clampViewBox({ x: nextX, y: nextY, w: nextW, h: nextH }, base, minZoom, maxZoom);
}

/**
 * Pan `vb` by delta `(dx, dy)` in SVG user units, clamped to `base`.
 */
export function panViewBox(vb, base, dx, dy, minZoom = DEFAULT_MIN_ZOOM, maxZoom = DEFAULT_MAX_ZOOM) {
  return clampViewBox({ x: vb.x + dx, y: vb.y + dy, w: vb.w, h: vb.h }, base, minZoom, maxZoom);
}

/**
 * Attach CSP-safe pan & zoom controls and pointer/wheel/touch handlers to a Places plate host `<figure>`.
 */
export function attachPlacesPanZoom(hostEl, {
  svgSelector = 'svg[data-plate="places"]',
  minZoom = DEFAULT_MIN_ZOOM,
  maxZoom = DEFAULT_MAX_ZOOM,
  onZoomChange = null
} = {}) {
  if (!hostEl) return null;

  hostEl.classList.add('places-pz-host');

  let svgEl = null;
  let base = null;
  let current = null;
  let destroyed = false;

  // Pointer tracking for drag-to-pan and 2-finger pinch-zoom
  const pointers = new Map();
  let dragPointerId = null;
  let dragStart = null;
  let dragging = false;
  let suppressClickUntil = 0;
  let pinchPrev = null;

  const zoomReadout = el('span', {
    className: 'places-pz-readout tabular',
    dataset: { role: 'pz-zoom' },
    'aria-live': 'polite'
  }, '1.0×');

  const btnIn = el('button', {
    type: 'button',
    className: 'places-pz-btn',
    'aria-label': 'Zoom in map',
    dataset: { pz: 'in' },
    onClick: () => zoomBy(1.45)
  }, '+');

  const btnOut = el('button', {
    type: 'button',
    className: 'places-pz-btn',
    'aria-label': 'Zoom out map',
    dataset: { pz: 'out' },
    disabled: true,
    onClick: () => zoomBy(1 / 1.45)
  }, '−');

  const btnReset = el('button', {
    type: 'button',
    className: 'places-pz-btn places-pz-reset',
    'aria-label': 'Reset map zoom',
    dataset: { pz: 'reset' },
    disabled: true,
    onClick: () => reset()
  }, 'Reset');

  const controls = el('div', {
    className: 'places-pz-controls',
    role: 'group',
    'aria-label': 'Map zoom controls',
    dataset: { role: 'places-panzoom-controls' }
  }, btnOut, zoomReadout, btnIn, btnReset);

  function getZoom() {
    if (!base || !current || current.w <= 0) return 1;
    return base.w / current.w;
  }

  function updateControls() {
    const z = getZoom();
    const atMin = z <= minZoom + 0.02;
    const atMax = z >= maxZoom - 0.02;
    zoomReadout.textContent = `${z.toFixed(1)}×`;
    btnOut.disabled = atMin;
    btnReset.disabled = atMin;
    btnIn.disabled = atMax;
    hostEl.classList.toggle('is-zoomed', !atMin);
    if (typeof onZoomChange === 'function') onZoomChange(z, current ? { ...current } : null);
  }

  function applyViewBox(next) {
    if (!svgEl || !base || !next) return;
    current = clampViewBox(next, base, minZoom, maxZoom);
    svgEl.setAttribute('viewBox', formatViewBox(current));
    updateControls();
  }

  function zoomBy(factor, fx = 0.5, fy = 0.5) {
    if (!base || !current) return;
    applyViewBox(zoomViewBox(current, base, factor, fx, fy, minZoom, maxZoom));
  }

  function reset() {
    if (!base) return;
    applyViewBox({ ...base });
  }

  function normalizedPoint(clientX, clientY) {
    if (!svgEl) return { fx: 0.5, fy: 0.5, rect: { width: 1, height: 1 } };
    const rect = svgEl.getBoundingClientRect();
    const w = rect.width || 1;
    const h = rect.height || 1;
    const fx = Math.max(0, Math.min(1, (clientX - rect.left) / w));
    const fy = Math.max(0, Math.min(1, (clientY - rect.top) / h));
    return { fx, fy, rect };
  }

  function onWheel(e) {
    if (!svgEl || !base || !current) return;
    const zoom = getZoom();
    // Do not trap normal page scroll-out when already at 1.0x and scrolling down/out.
    if (e.deltaY > 0 && zoom <= minZoom + 0.01 && !e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.22 : 1 / 1.22;
    const { fx, fy } = normalizedPoint(e.clientX, e.clientY);
    zoomBy(factor, fx, fy);
  }

  function onPointerDown(e) {
    if (!svgEl || !base || !current) return;
    if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointers.size === 2) {
      // Enter pinch-zoom mode
      const pts = [...pointers.values()];
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      const midX = (pts[0].x + pts[1].x) / 2;
      const midY = (pts[0].y + pts[1].y) / 2;
      pinchPrev = { dist: Math.max(1, dist), midX, midY };
      dragging = false;
      dragPointerId = null;
      hostEl.classList.add('is-panning');
      return;
    }

    if (pointers.size === 1 && getZoom() > minZoom + 0.02) {
      dragPointerId = e.pointerId;
      dragStart = { x: e.clientX, y: e.clientY, vb: { ...current } };
      dragging = false;
    }
  }

  function onPointerMove(e) {
    if (!svgEl || !base || !current || !pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointers.size === 2 && pinchPrev) {
      e.preventDefault();
      const pts = [...pointers.values()];
      const dist = Math.max(1, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y));
      const midX = (pts[0].x + pts[1].x) / 2;
      const midY = (pts[0].y + pts[1].y) / 2;
      const factor = dist / pinchPrev.dist;
      const { fx, fy, rect } = normalizedPoint(midX, midY);
      let next = zoomViewBox(current, base, factor, fx, fy, minZoom, maxZoom);
      const dxPx = midX - pinchPrev.midX;
      const dyPx = midY - pinchPrev.midY;
      if (rect.width > 0 && rect.height > 0) {
        next = panViewBox(next, base, -(dxPx / rect.width) * next.w, -(dyPx / rect.height) * next.h, minZoom, maxZoom);
      }
      applyViewBox(next);
      pinchPrev = { dist, midX, midY };
      suppressClickUntil = Date.now() + 260;
      return;
    }

    if (dragPointerId === e.pointerId && dragStart) {
      const dxPx = e.clientX - dragStart.x;
      const dyPx = e.clientY - dragStart.y;
      if (!dragging && Math.hypot(dxPx, dyPx) < DRAG_THRESHOLD_PX) return;
      if (!dragging) {
        dragging = true;
        hostEl.classList.add('is-panning');
        try { svgEl.setPointerCapture?.(e.pointerId); } catch {}
      }
      e.preventDefault();
      const rect = svgEl.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        const dxSvg = -(dxPx / rect.width) * dragStart.vb.w;
        const dySvg = -(dyPx / rect.height) * dragStart.vb.h;
        applyViewBox(panViewBox(dragStart.vb, base, dxSvg, dySvg, minZoom, maxZoom));
      }
    }
  }

  function endPointer(e) {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinchPrev = null;
    if (dragPointerId === e.pointerId) {
      if (dragging) {
        suppressClickUntil = Date.now() + 240;
        try { svgEl?.releasePointerCapture?.(e.pointerId); } catch {}
      }
      dragPointerId = null;
      dragStart = null;
      dragging = false;
    }
    if (pointers.size === 0) {
      hostEl.classList.remove('is-panning');
    }
  }

  function onClickCapture(e) {
    if (Date.now() < suppressClickUntil) {
      e.stopPropagation();
      e.preventDefault();
    }
  }

  function onDblClick(e) {
    if (!svgEl || !base || !current) return;
    if (e.target?.closest?.('[data-detail]')) return;
    const { fx, fy } = normalizedPoint(e.clientX, e.clientY);
    if (getZoom() >= maxZoom - 0.1) reset();
    else zoomBy(1.75, fx, fy);
  }

  function onKeyDown(e) {
    if (!svgEl || !base || !current) return;
    if (e.target?.closest?.('input, select, textarea')) return;
    if (e.key === '+' || e.key === '=') {
      e.preventDefault();
      zoomBy(1.35);
    } else if (e.key === '-' || e.key === '_') {
      e.preventDefault();
      zoomBy(1 / 1.35);
    } else if (e.key === '0') {
      e.preventDefault();
      reset();
    } else if (getZoom() > minZoom + 0.02 && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
      e.preventDefault();
      const stepX = current.w * 0.14;
      const stepY = current.h * 0.14;
      const dx = e.key === 'ArrowLeft' ? -stepX : e.key === 'ArrowRight' ? stepX : 0;
      const dy = e.key === 'ArrowUp' ? -stepY : e.key === 'ArrowDown' ? stepY : 0;
      applyViewBox(panViewBox(current, base, dx, dy, minZoom, maxZoom));
    }
  }

  function unbindSvg() {
    if (!svgEl) return;
    svgEl.removeEventListener('wheel', onWheel);
    svgEl.removeEventListener('pointerdown', onPointerDown);
    svgEl.removeEventListener('pointermove', onPointerMove);
    svgEl.removeEventListener('pointerup', endPointer);
    svgEl.removeEventListener('pointercancel', endPointer);
    svgEl.removeEventListener('click', onClickCapture, true);
    svgEl.removeEventListener('dblclick', onDblClick);
    svgEl.removeEventListener('keydown', onKeyDown);
    svgEl = null;
  }

  function syncSvg(nextSvg = null, { preserveZoom = false } = {}) {
    if (destroyed) return;
    const prevZoom = preserveZoom ? getZoom() : 1;
    const prevNorm = preserveZoom && base && current
      ? {
          fx: (current.x - base.x) / base.w,
          fy: (current.y - base.y) / base.h
        }
      : null;

    unbindSvg();
    pointers.clear();
    dragPointerId = null;
    dragStart = null;
    dragging = false;
    pinchPrev = null;
    hostEl.classList.remove('is-panning');

    svgEl = nextSvg || hostEl.querySelector(svgSelector);
    if (!svgEl) return;

    const parsed = parseViewBox(svgEl.getAttribute('viewBox'));
    if (!parsed) return;
    base = parsed;
    current = { ...base };

    svgEl.addEventListener('wheel', onWheel, { passive: false });
    svgEl.addEventListener('pointerdown', onPointerDown);
    svgEl.addEventListener('pointermove', onPointerMove, { passive: false });
    svgEl.addEventListener('pointerup', endPointer);
    svgEl.addEventListener('pointercancel', endPointer);
    svgEl.addEventListener('click', onClickCapture, true);
    svgEl.addEventListener('dblclick', onDblClick);
    svgEl.addEventListener('keydown', onKeyDown);

    if (!controls.isConnected) {
      hostEl.append(controls);
    }

    if (preserveZoom && prevZoom > minZoom + 0.02 && prevNorm) {
      const w = base.w / prevZoom;
      const h = base.h / prevZoom;
      applyViewBox({
        x: base.x + prevNorm.fx * base.w,
        y: base.y + prevNorm.fy * base.h,
        w,
        h
      });
    } else {
      updateControls();
    }
  }

  syncSvg();

  return {
    zoomIn: () => zoomBy(1.45),
    zoomOut: () => zoomBy(1 / 1.45),
    zoomBy,
    reset,
    getZoom,
    getViewBox: () => (current ? { ...current } : null),
    getBaseViewBox: () => (base ? { ...base } : null),
    syncSvg,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      unbindSvg();
      pointers.clear();
      controls.remove();
      hostEl.classList.remove('places-pz-host', 'is-zoomed', 'is-panning');
    }
  };
}
