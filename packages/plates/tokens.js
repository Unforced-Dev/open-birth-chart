// Design tokens for the plates. `app/src/styles/tokens.css` holds the same values under
// the same names. Plates use presentation attributes only (no <style>, no style=""), so they pass a
// strict CSP and render the same when rasterised to PNG.
//
// Ochre means exactly one thing: lit by the Chord. Nothing else in a plate is ochre.

export const COLOR = Object.freeze({
  paper: '#faf8f5', plate: '#ffffff', sunken: '#f0ede8', rule: '#e5e0da', ruleSoft: '#ede9e3',
  ink: '#1a1714', ink2: '#6b6560', ink3: '#6f675f',
  ochre: '#c47a2a', ochreStrong: '#9a5e1c', ochreSoft: '#f5e6d0',
  personality: '#2d2d2d', design: '#c0392b', undefined: '#c8c0b8',
  transit: '#19767b', transitSoft: '#e4f1ef',
  uncertain: '#8a8378'
});

export const DARK_COLOR = Object.freeze({
  paper: '#141210', plate: '#1e1c18', sunken: '#0c0b09', rule: '#2a2620', ruleSoft: '#221f1a',
  ink: '#e8e4de', ink2: '#ada69c', ink3: '#9e968a',
  ochre: '#d4943a', ochreStrong: '#e2a54d', ochreSoft: '#2a2115',
  personality: '#e8e4de', design: '#f06050', undefined: '#454038',
  transit: '#66c7cc', transitSoft: '#1a2726',
  uncertain: '#9e968a'
});

export function themeColors(theme = 'light') {
  return theme === 'dark' ? DARK_COLOR : COLOR;
}

// Muted editorial accents for the four elements on the wheel and the sign cells. Quiet tints, never
// ochre, never the HD personality/design pair.
export const ELEMENT = Object.freeze({
  fire: { tint: '#f6eae3', ink: '#8c4a36' },
  earth: { tint: '#ebf0e4', ink: '#55693f' },
  air: { tint: '#f5f0dc', ink: '#6e5e2e' },
  water: { tint: '#e1eff2', ink: '#296378' }
});

export const DARK_ELEMENT = Object.freeze({
  fire: { tint: '#2b1e1a', ink: '#e59b7e' },
  earth: { tint: '#1e261b', ink: '#a8be8c' },
  air: { tint: '#29261b', ink: '#d6c68a' },
  water: { tint: '#16262c', ink: '#7fc4d6' }
});

export function themeElements(theme = 'light') {
  return theme === 'dark' ? DARK_ELEMENT : ELEMENT;
}

// Traditional HD center tints, softened for paper.
export const CENTER_FILL = Object.freeze({
  head: '#ecdc8c', ajna: '#b9cf8e', throat: '#cdb48a', g: '#ecdc8c', heart: '#e08b80',
  spleen: '#cdb48a', solar: '#cdb48a', sacral: '#e08b80', root: '#cdb48a'
});

export const FONT = Object.freeze({
  ui: "Inter, system-ui, -apple-system, 'Segoe UI', sans-serif",
  read: "'Crimson Pro', Georgia, 'Times New Roman', serif",
  // Astrological glyphs: fonts that carry U+2609–U+2647 as text, before the UI font.
  glyph: "'Noto Sans Symbols', 'Noto Sans Symbols 2', 'DejaVu Sans', 'Segoe UI Symbol', 'Apple Symbols', sans-serif"
});

// Sizes in user units. A plate is 400 units wide and drawn at about 0.9× on a 390 px phone, so the
// smallest label (12.5) stays at or above 11 px there.
export const TYPE = Object.freeze({ plate: 12.5, label: 13, small: 12.5, body: 14, head: 20, glyph: 16 });

// `lit` is the Chord stroke; `litRing` is the wider ochre ring a lit gate or center wears on the
// bodygraph, so the eye finds it across the whole plate (one thin stroke was easy to miss).
export const STROKE = Object.freeze({ hair: 0.75, base: 1.25, strong: 1.75, lit: 2.5, litRing: 5 });

// Time-sensitive elements are dashed; the hatch fills a slot whose value is one of a few.
// `structural` is a path the geometry itself draws dashed; it must never read as uncertainty.
export const DASH = Object.freeze({ uncertain: '4 3', fine: '2 2', transit: '5 3', spoke: '3 4', structural: '0.5 4' });

// One plate width in user units. At 390 px a plate is drawn at about 0.9×, so a 12-unit label stays
// at or above 11 px on a phone.
export const PLATE_WIDTH = 400;

// The frame badge (never switch frames silently).
export const FRAME_BADGE = Object.freeze({
  tropical: { fill: COLOR.sunken, ink: COLOR.ink2, stroke: COLOR.rule },
  sidereal: { fill: '#eef0f6', ink: '#33406b', stroke: '#c9cfe2' }
});

export const DARK_FRAME_BADGE = Object.freeze({
  tropical: { fill: DARK_COLOR.sunken, ink: DARK_COLOR.ink2, stroke: DARK_COLOR.rule },
  sidereal: { fill: '#1b2030', ink: '#a8b7e0', stroke: '#2e3752' }
});

export function themeFrameBadge(theme = 'light') {
  return theme === 'dark' ? DARK_FRAME_BADGE : FRAME_BADGE;
}

// The soft ochre halo around a lit element (a CSS drop-shadow; plates themselves stay filter-free).
export const LIT_GLOW = 'rgba(196, 122, 42, 0.75)';

// CSS the app adds once for the Chord lighting: `is-lit` is ochre at 2.5 px with a soft
// halo and a 160 ms fade, no fade under reduced motion. On the bodygraph a lit gate or center wears
// a wider ring. Plates also bake the lit look (ochre stroke, the wider ring on the bodygraph) into
// attributes when a `highlight` is passed, so a static export or PNG shows it without this CSS.
export const LIT_CSS = `:is(path,line,circle,rect)[data-calc-id]{transition:stroke 160ms ease,stroke-width 160ms ease}
:is(path,line,circle,rect)[data-calc-id].is-lit{stroke:${COLOR.ochre};stroke-width:${STROKE.lit}px;filter:drop-shadow(0 0 3px ${LIT_GLOW})}
svg[data-plate="hd"] :is(path,circle)[data-calc-id][vector-effect].is-lit{stroke-width:${STROKE.litRing}px;filter:drop-shadow(0 0 3px ${LIT_GLOW}) drop-shadow(0 0 8px ${LIT_GLOW})}
text[data-calc-id].is-lit,[data-calc-id].is-lit>text{fill:${COLOR.ochreStrong}}
@media (prefers-reduced-motion:reduce){[data-calc-id]{transition:none}}`;

const XML_INVALID = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g;
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/**
 * Escape any value for SVG/XML text or a double- or single-quoted attribute. Drops characters XML
 * cannot hold (control characters, lone surrogates), so the output is always well-formed.
 */
export function escSvg(value) {
  return String(value ?? '')
    .replace(XML_INVALID, '')
    .replace(LONE_SURROGATE, '�')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** A number for an attribute: finite, at most two decimals, no trailing zeros. */
export function num(n) {
  if (!Number.isFinite(n)) return '0';
  return String(Math.round(n * 100) / 100);
}
