// "Save PNG" for a plate, drawn in the browser from the SVG (no server route).
// Importing this module touches nothing: `window`, `document`, `Image` and the canvas are looked up
// only when a function is called, so the package imports cleanly in Node and in a Worker.
//
//   await svgToPngBlob(svg, { scale?: 2, background?: '#ffffff' }) → Blob (image/png)
//   await downloadPlatePng(svg, 'natal-hd.png', options)
//
// `svg` is either SVG markup or a mounted SVGSVGElement; an element is
// serialised with XMLSerializer and given the SVG namespace if it lacks one.
//
// The SVG is drawn through an <img>, which cannot reach the page's web fonts: text falls back to
// the system's Inter/Georgia stand-ins. Geometry, colors and hatching are exact.

/** Width and height in user units from the root <svg>'s width/height or viewBox. */
export function svgSize(svg) {
  const root = /<svg\b[^>]*>/i.exec(String(svg))?.[0] ?? '';
  const w = parseFloat(/\swidth="([\d.]+)"/.exec(root)?.[1]);
  const h = parseFloat(/\sheight="([\d.]+)"/.exec(root)?.[1]);
  if (w > 0 && h > 0) return { width: w, height: h };
  const vb = /viewBox="([^"]+)"/.exec(root)?.[1]?.trim().split(/[\s,]+/).map(Number);
  if (vb && vb.length === 4 && vb[2] > 0 && vb[3] > 0) return { width: vb[2], height: vb[3] };
  return { width: 400, height: 400 };
}

const SVG_NS = 'http://www.w3.org/2000/svg';

/** SVG markup from a string or an SVG element, always with the SVG namespace on the root. */
export function svgMarkup(svgOrElement) {
  let markup;
  if (typeof svgOrElement === 'string') markup = svgOrElement;
  else if (svgOrElement && typeof svgOrElement === 'object' && svgOrElement.nodeType === 1) {
    markup = new (need('XMLSerializer'))().serializeToString(svgOrElement);
  } else {
    throw new TypeError('Expected SVG markup or an <svg> element');
  }
  if (!/<svg\b[^>]*\sxmlns\s*=\s*["']/i.test(markup)) markup = markup.replace(/<svg\b/i, `<svg xmlns="${SVG_NS}"`);
  return markup;
}

function need(name) {
  const v = globalThis[name];
  if (typeof v === 'undefined') throw new Error(`svgToPngBlob runs in a browser: ${name} is not available here`);
  return v;
}

/** Rasterise SVG markup or an SVG element to a PNG Blob. */
export async function svgToPngBlob(svgOrElement, { scale = 2, background = '#ffffff' } = {}) {
  const svg = svgMarkup(svgOrElement);
  const BlobCtor = need('Blob');
  const URLApi = need('URL');
  const ImageCtor = need('Image');
  const { width, height } = svgSize(svg);
  const w = Math.max(1, Math.round(width * scale)), h = Math.max(1, Math.round(height * scale));
  const url = URLApi.createObjectURL(new BlobCtor([svg], { type: 'image/svg+xml;charset=utf-8' }));
  try {
    const img = new ImageCtor();
    img.decoding = 'async';
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = () => reject(new Error('The SVG could not be drawn as an image'));
      img.src = url;
    });
    let canvas;
    if (typeof globalThis.OffscreenCanvas === 'function') canvas = new globalThis.OffscreenCanvas(w, h);
    else { canvas = need('document').createElement('canvas'); canvas.width = w; canvas.height = h; }
    const g = canvas.getContext('2d');
    if (background) { g.fillStyle = background; g.fillRect(0, 0, w, h); }
    g.drawImage(img, 0, 0, w, h);
    if (typeof canvas.convertToBlob === 'function') return await canvas.convertToBlob({ type: 'image/png' });
    return await new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG encoding failed'))), 'image/png'));
  } finally {
    URLApi.revokeObjectURL(url);
  }
}

/** Rasterise and hand the PNG to the browser as a download. */
export async function downloadPlatePng(svgOrElement, filename = 'plate.png', options = {}) {
  const blob = await svgToPngBlob(svgOrElement, options);
  const doc = need('document');
  const URLApi = need('URL');
  const a = doc.createElement('a');
  a.href = URLApi.createObjectURL(blob);
  a.download = String(filename).replace(/[^\w.-]+/g, '-');
  doc.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URLApi.revokeObjectURL(a.href), 0);
  return blob;
}
