# @natal/plates

The five plates and the Planetary Chord as SVG strings, drawn straight from a `natal.calc/1`
envelope. No DOM, no `fetch`, no clock: the same code runs in the browser, the Worker and
Node. Only `png.js` touches the browser, and only when called.

```js
import { renderAllPlates, renderBodygraphPlate, renderGeneKeysPlate, renderTropicalWheelPlate,
         renderVedicPlate, renderPlacesPlate, renderChordStripSVG,
         chordTargets, getHighlightedCalcIds, describeGaps, LIT_CSS } from '@natal/plates';
import { svgToPngBlob, downloadPlatePng } from '@natal/plates/png';
```

## What each plate reads

| Plate | Function | Envelope | Adds with detail `full` |
|---|---|---|---|
| Human Design | `renderBodygraphPlate(env, { frame?: 'compare' })` | profile, or chart `system: 'hd'` (`compare` for a sidereal frame) | — |
| Gene Keys | `renderGeneKeysPlate(env, { frame?, codonRings?, theme? })` (titled "Gene Keys"; numbers, lines and paths only) | profile, or chart `system: 'gk'` | the engine's pathways |
| Tropical wheel | `renderTropicalWheelPlate(env, { activeChapter?, transits? })` | profile, or chart `system: 'tropical'` (`houseSystem` picks whole-sign or Placidus) | the engine's aspects |
| Vedic | `renderVedicPlate(env, { style?: 'north', era?, timing? })` | profile, or chart `system: 'vedic'`; the period strip needs `timing.data.era` | — |
| Places | `renderPlacesPlate(env, { planet?, cities? })` | profile (meridians only), or chart `system: 'places'` | AC/DC curves and crossings |
| Chord strip | `renderChordStripSVG(env, { selected?, columns? })` | any; a `chord` envelope adds the five notations | — |

`renderAllPlates(source, options)` takes a profile envelope or `{ profile?, hd?, gk?, tropical?, vedic?,
places?, timing?, chord? }` and returns `{ hd, gk, tropical, vedic, places, chord }` (null for a
plate the source cannot draw). Per-plate options go under the system key:
`{ vedic: { style: 'north' }, hd: { frame: 'compare' } }`. Shared options: `highlight` (a body, a
calc id or a chapter id; bakes the lit look in), `activeChapter` (a chapter object from a timing
envelope), `name`, `showName: false`, `idPrefix`.
`showHeader: false` drops the plate's heading (title, subtitle, frame badge) when the page already
shows them; `bare: true` also drops the in-plate tables (HD type block and columns, wheel table,
nakshatra table and dasha strip, Gene Keys table, Places nearest list) for a page that sets the plate
beside its own facts table. The Places plate takes `width` (≥ 400): the map grows, text keeps its size.
`frameless: true` (with `bare`) drops the outer card rect, for a page that draws its own card.
`theme: 'dark'` draws the frame, header and footer from `themeColors('dark')` and marks the `<svg>`
with `data-theme="dark"`; the app's CSS maps the remaining light plate colours until each plate
draws dark natively (`data-dark-native="true"`). PNG and print stay light (the default).
Subpath imports: `@natal/plates/{bodygraph,wheel,vedic,places,genekeys,png,tokens}`.

## The wiring contract (Folio sheet and print Folio)

- Every drawn element that shows a fact carries `data-calc-id` with the fact ids it shows,
  **space-separated** (a gate path lists every activation and channel through it). Select with
  `[data-calc-id~="natal.tropical.sun"]`.
- Bodies carry `data-planet` in id form (`sun`, `north-node`). Rahu and Ketu answer to
  `north-node` and `south-node`.
- Transit markers carry `data-transit="<body>"` and `data-calc-id="sky.<body> ch:…"`, never
  `data-planet`, so lighting a natal body does not light the sky.
- Dasha segments carry `dasha.<lord>` and `dasha.<lord>.<sub>`.
- Time-sensitive elements carry `data-time-sensitive="true"` and are dashed or hatched; the other
  candidates of an approximate-time fact are listed in the plate's notes ("Also possible inside the
  birth-time window: …"). Omitted
  slots carry `data-omitted="true"` and read "needs birth time".
- `chordTargets(envelope, target)` → `{ hd, gk, tropical, vedic, places }` selector lists for a
  body, a calc id or a chapter id. Add the class `is-lit` to every match; `LIT_CSS` (add once to the
  page) draws it ochre at 2.5 px with a soft halo and a 160 ms fade, none under reduced motion; a lit
  bodygraph gate or center wears a 5 px ring. The halo is screen-only: drop it in print so plates stay vector. An empty list means
  that plate has nothing to light: show `describeGaps(targets)` in the Why drawer.
- The frame badge carries `data-frame="tropical|sidereal"` and `data-ayanamsa`.
- Plates use presentation attributes only (no `<style>`, no `style=""`, no scripts, no links), so
  they pass `default-src 'self'` and print as drawn. Each plate is 400 units wide; scale it with
  CSS `width: 100%; height: auto`. Labels are at least 12.5 units (11 px on a 390 px phone). One
  exception: gate numbers inside the bodygraph are drawn at the figure's scale (about 8 px on a
  phone, as large as the gate circles allow); the columns below repeat every activation at full size.
- `<defs>` ids are prefixed per plate and envelope; pass `idPrefix` when the same plate for the
  same envelope appears twice on one page.

## Tests

`npm --workspace=packages/plates test` (ten fixtures, XML well-formedness, hostile names,
the neutrality wall, birth-time uncertainty, a bare V8 context and a Worker).
`node packages/plates/tests/visual-smoke.mjs` renders a gallery in headless Chromium at 1280×900
and 390×844, checks errors, overflow, sizes and the Chord, and writes screenshots to
`$TMPDIR/plates-screenshots/`.
