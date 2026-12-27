// SVG craft, collision, legend and footnote regressions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildEnvelope } from '@natal/contract';
import {
  renderVedicPlate, renderPlacesPlate, renderGeneKeysPlate, renderTropicalWheelPlate, renderBodygraphPlate
} from '../index.js';
import { textWidth, TYPE } from '../common.js';
import { BIRTHS, envelopesFor } from './helpers/envelopes.js';
import { parseSvg, textOf } from './helpers/svg.js';

const tromso = BIRTHS.find((b) => b.id === 'exact-tromso');

function textOfEl(parsed, el) {
  return parsed.texts.filter((t) => t.parent === el).map((t) => t.text).join('');
}

test('vedic South Indian: Lagna Rashi label stays >= 6 px clear of Lagna diagonal, cell border and house number (Vrishabha & Vrishchika)', () => {
  const baseEnv = envelopesFor(tromso).vedic;
  // Test both Vrishabha (Tromsø actual Lagna) and Vrishchika (longest Sanskrit Rashi name).
  const cases = [
    { sign: 'Vrishabha', env: baseEnv },
    {
      sign: 'Vrishchika',
      env: {
        ...baseEnv,
        data: {
          ...baseEnv.data,
          facts: baseEnv.data.facts.map((f) => (f.id === 'natal.vedic.ascendant'
            ? { ...f, value: { ...f.value, sign: 'Vrishchika', westernName: 'Scorpio', degree: 14.2 } }
            : f))
        }
      }
    }
  ];

  for (const { sign, env } of cases) {
    const parsed = parseSvg(renderVedicPlate(env, { style: 'south' }));
    const cellRect = parsed.elements.find((el) => el.name === 'rect' && el.attrs['data-sign'] === sign.toLowerCase());
    assert.ok(cellRect, `${sign}: cell rect`);
    const cx = +cellRect.attrs.x, cy = +cellRect.attrs.y, cell = +cellRect.attrs.width;

    const rashiEl = parsed.elements.find((el) => el.name === 'text' && el.attrs['data-cell-rashi'] === sign.toLowerCase());
    const houseEl = parsed.elements.find((el) => el.name === 'text' && el.attrs['data-cell-house'] === '1');
    const diagEl = parsed.elements.find((el) => el.name === 'line' && el.attrs['data-lagna-mark'] === 'true');
    assert.ok(rashiEl && houseEl && diagEl, `${sign}: rashi, house number, and Lagna diagonal exist`);

    const rx = +rashiEl.attrs.x, ry = +rashiEl.attrs.y;
    const hx = +houseEl.attrs.x, hy = +houseEl.attrs.y;
    const rw = textWidth(sign, +rashiEl.attrs['font-size']);

    // House number is on a separate row (bottom-left), cleanly separated from the top Rashi label.
    assert.ok(hy - ry >= 40, `${sign}: house number y (${hy}) well below Rashi y (${ry})`);
    assert.ok(hx >= cx && hx < cx + cell / 2, `${sign}: house number sits at bottom-left`);

    // Rashi label stays >= 6 px clear of the Lagna diagonal (x + y = cx + cy + d) at its top-left cap corner.
    const d = +diagEl.attrs.x2 - cx;
    const capTopY = ry - (+rashiEl.attrs['font-size']) * 0.72;
    const diagXAtTop = cx + d - (capTopY - cy);
    assert.ok(rx - diagXAtTop >= 6, `${sign}: horizontal gap from Lagna diagonal (${(rx - diagXAtTop).toFixed(1)} px) < 6 px`);

    // Rashi label stays >= 6 px inside the right border of the cell.
    assert.ok((cx + cell) - (rx + rw) >= 6, `${sign}: right margin (${((cx + cell) - (rx + rw)).toFixed(1)} px) < 6 px`);
  }
});

test('vedic Nakshatra table: adjacent headers have clear horizontal breathing room', () => {
  const parsed = parseSvg(renderVedicPlate(envelopesFor(tromso).vedic, { style: 'south' }));
  const headers = ['GRAHA', 'RĀŚI', 'NAKSHATRA · PADA', 'LORD'].map((h) => {
    const el = parsed.elements.find((e) => e.name === 'text' && textOfEl(parsed, e) === h);
    assert.ok(el, `header ${h}`);
    const w = textWidth(h, +el.attrs['font-size']) + h.length * 0.5;
    const x = +el.attrs.x;
    const rightAligned = el.attrs['text-anchor'] === 'end';
    return { h, left: rightAligned ? x - w : x, right: rightAligned ? x : x + w };
  });
  for (let i = 0; i < headers.length - 1; i++) {
    const gap = headers[i + 1].left - headers[i].right;
    assert.ok(gap >= 8, `gap between ${headers[i].h} and ${headers[i + 1].h} is ${gap.toFixed(1)} px (< 8 px)`);
  }
});

test('places: high-latitude pin (Tromsø 69.65°N) stays inside map bounds, x-clamps extreme longitudes, legend clears MC glyphs and draws curved AC/DC + crossing key', () => {
  const env = envelopesFor(tromso).places;
  // Standard 400px plate (mobile / PDF width) with Jupiter focus so crossing dots are drawn, plus extreme E/W cities.
  const svg = renderPlacesPlate(env, {
    planet: 'jupiter',
    cities: [
      { name: 'Longyearbyen', lat: 78.22, lon: 15.65 },
      { name: 'Chukotka Peninsula', lat: 66.0, lon: 179.0 },
      { name: 'Attu Island Station', lat: 52.85, lon: -179.0 }
    ]
  });
  const parsed = parseSvg(svg);
  const clipRect = parsed.elements.find((el) => el.name === 'rect' && el.parent?.name === 'clipPath');
  assert.ok(clipRect, 'map clip rect');
  const mx = +clipRect.attrs.x, my = +clipRect.attrs.y, mapW = +clipRect.attrs.width, mapH = +clipRect.attrs.height;

  // Birth pin (Tromsø 69.65°N) and high-lat city pin flip below their dot so text top stays inside map (y > my).
  const pinLabels = parsed.elements.filter((el) => el.name === 'text' && el.attrs['data-pin-label']);
  assert.equal(pinLabels.length, 4, 'birth + 3 city pin labels');
  for (const pl of pinLabels) {
    const text = textOfEl(parsed, pl);
    const x = +pl.attrs.x, y = +pl.attrs.y, fs = +pl.attrs['font-size'];
    const tw = textWidth(text, fs);
    const left = pl.attrs['text-anchor'] === 'end' ? x - tw : x;
    const right = pl.attrs['text-anchor'] === 'end' ? x : x + tw;
    assert.ok(y - fs * 0.72 > my, `${text}: top of label (${(y - fs * 0.72).toFixed(1)}) clipped top map border (${my})`);
    assert.ok(y < my + mapH, `${text}: baseline (${y}) below bottom map border (${my + mapH})`);
    assert.ok(left >= mx, `${text}: left (${left.toFixed(1)}) clipped west map border (${mx})`);
    assert.ok(right <= mx + mapW, `${text}: right (${right.toFixed(1)}) clipped east map border (${mx + mapW})`);
  }

  // Legend sits cleanly below MC planet glyphs (>= 10 px separation between glyph baseline and legend top).
  const mcGlyphs = parsed.elements.filter((el) => el.name === 'text' && el.parent?.attrs?.['data-role'] === 'labels');
  assert.ok(mcGlyphs.length >= 1, 'MC glyph drawn');
  const maxGlyphY = Math.max(...mcGlyphs.map((g) => +g.attrs.y));
  const legendGroup = parsed.elements.find((el) => el.attrs['data-role'] === 'legend');
  assert.ok(legendGroup, 'legend group');
  const legendTexts = parsed.elements.filter((el) => el.name === 'text' && el.parent === legendGroup);
  const minLegendTextY = Math.min(...legendTexts.map((t) => +t.attrs.y));
  const legendTopY = minLegendTextY - TYPE.small * 0.75;
  assert.ok(legendTopY - maxGlyphY >= 10, `legend top (${legendTopY.toFixed(1)}) too close to MC glyph baseline (${maxGlyphY})`);

  // MC/IC use straight meridian <line>, AC/DC use curved horizon <path> with Q curve.
  const mcIcon = parsed.elements.find((el) => el.attrs['data-legend-angle'] === 'mc');
  const icIcon = parsed.elements.find((el) => el.attrs['data-legend-angle'] === 'ic');
  const ascIcon = parsed.elements.find((el) => el.attrs['data-legend-angle'] === 'asc');
  const dscIcon = parsed.elements.find((el) => el.attrs['data-legend-angle'] === 'dsc');
  assert.equal(mcIcon?.name, 'line');
  assert.equal(icIcon?.name, 'line');
  assert.equal(ascIcon?.name, 'path');
  assert.equal(dscIcon?.name, 'path');
  assert.match(ascIcon.attrs.d, /Q/, 'AC legend icon is a curved arc');
  assert.match(dscIcon.attrs.d, /Q/, 'DC legend icon is a curved arc');

  // Crossing legend key appears when crossing dots are drawn, and is omitted when no planet is focused.
  assert.ok(parsed.elements.some((el) => el.attrs['data-legend'] === 'crossing'), 'crossing circle in legend');
  assert.ok(legendTexts.some((t) => textOfEl(parsed, t) === 'crossing'), 'crossing label in legend');
  const unfocused = parseSvg(renderPlacesPlate(env, {}));
  assert.ok(!unfocused.elements.some((el) => el.attrs['data-legend'] === 'crossing'), 'no crossing key when no crossings drawn');
});

test('genekeys: omits genekeys.com attribution when bare=true and keeps it when bare=false/omitted; Codon Ring labels stay clear of all spheres', () => {
  const env = envelopesFor(tromso).gk;
  const bareSvg = renderGeneKeysPlate(env, { bare: true, codonRings: true });
  const fullSvg = renderGeneKeysPlate(env, { bare: false, codonRings: true });
  const defaultSvg = renderGeneKeysPlate(env, { codonRings: true });

  assert.ok(!bareSvg.includes('genekeys.com'), 'bare=true omits SVG genekeys.com footer');
  assert.ok(fullSvg.includes('genekeys.com'), 'bare=false keeps SVG genekeys.com footer');
  assert.ok(defaultSvg.includes('genekeys.com'), 'default keeps SVG genekeys.com footer');

  // Check Codon Ring label clearance from every sphere across all 10 fixtures.
  for (const b of BIRTHS) {
    const parsed = parseSvg(renderGeneKeysPlate(envelopesFor(b).gk, { codonRings: true }));
    const spheres = parsed.elements.filter((el) => el.name === 'circle' && el.parent?.attrs?.['data-sphere']);
    const labels = parsed.elements.filter((el) => el.name === 'text' && el.attrs['data-codon-label']);
    assert.ok(spheres.length === 11, `${b.id}: 11 spheres`);
    assert.ok(labels.length > 0, `${b.id}: codon labels drawn`);
    for (const lbl of labels) {
      const lx = +lbl.attrs.x, ly = +lbl.attrs.y - 4; // label center
      for (const sp of spheres) {
        const sx = +sp.attrs.cx, sy = +sp.attrs.cy, sr = +sp.attrs.r;
        const dist = Math.hypot(lx - sx, ly - sy);
        assert.ok(dist >= sr + 20, `${b.id}: codon label ${lbl.attrs['data-codon-label']} too close to sphere (${dist.toFixed(1)} px < ${sr + 20} px)`);
      }
    }
  }
});

test('wheel: uniform ±1 house cusp flip summarizes into <= 2 footer lines instead of a multi-line planet wall', () => {
  for (const id of ['exact-tromso', 'exact-chicago-fallback']) {
    const b = BIRTHS.find((x) => x.id === id);
    const parsed = parseSvg(renderTropicalWheelPlate(envelopesFor(b).tropical));
    const notesGroup = parsed.elements.find((el) => el.attrs['data-role'] === 'notes');
    assert.ok(notesGroup, `${id}: notes footer present`);
    const noteLines = parsed.elements.filter((el) => el.name === 'text' && el.parent === notesGroup);
    assert.ok(noteLines.length <= 2, `${id}: expected <= 2 footer lines, got ${noteLines.length}: ${noteLines.map((l) => textOfEl(parsed, l)).join(' / ')}`);
    const joined = noteLines.map((l) => textOfEl(parsed, l)).join(' ');
    assert.match(joined, /Ascendant in [A-Z][a-z]+ shifts all houses (back|forward) 1/, `${id}: concise house-shift summary`);
    assert.ok(!joined.includes('North Node'), `${id}: should not dump every planet`);
  }
});

test('bodygraph: exact-time footnote scopes strictly to Human Design facts and never cites Variable or cross-system counts', () => {
  for (const id of ['exact-tromso', 'exact-nyc', 'exact-sydney', 'exact-ushuaia', 'exact-chicago-fallback']) {
    const b = BIRTHS.find((x) => x.id === id);
    const env = envelopesFor(b);
    for (const source of [env.hd, env.profile]) {
      const parsed = parseSvg(renderBodygraphPlate(source));
      const allText = textOf(parsed);
      assert.ok(!/\bVariable\b/.test(allText), `${id}: bodygraph footnote should not cite Variable`);
      assert.ok(!/\b17 facts\b|\b16 facts\b/.test(allText), `${id}: bodygraph footnote should not cite cross-system counts`);
    }
  }
  // Tromsø exact has exactly 2 drawn time-sensitive HD facts (Personality Mercury & Personality Jupiter).
  const tromsoHdText = textOf(parseSvg(renderBodygraphPlate(envelopesFor(tromso).hd))).replace(/\s+/g, ' ');
  assert.match(tromsoHdText, /2 Human Design facts sit near a boundary/);
  assert.match(tromsoHdText, /Personality Mercury 9\.4/);
  assert.match(tromsoHdText, /Personality Jupiter 13\.4/);

  // Private mode (includeBirth: false) never leaks the clock time in the exact-time footnote.
  const privEnv = buildEnvelope({ kind: 'chart', system: 'hd', person: tromso.person, now: tromso.now, detail: 'full', includeBirth: false });
  const privText = textOf(parseSvg(renderBodygraphPlate(privEnv)));
  assert.ok(!privText.includes('10:15'), 'private mode does not leak birth clock time');
});

test('vedic South Indian: a stellium of 5+ grahas keeps its "+N" overflow clear of the house number', () => {
  const base = envelopesFor(tromso).vedic;
  const crowd = new Set(['sun', 'mercury', 'venus', 'mars', 'saturn', 'ketu']);
  const env = {
    ...base,
    data: {
      ...base.data,
      facts: base.data.facts.map((f) => (crowd.has(f.id.split('.').pop()) && f.value?.sign
        ? { ...f, value: { ...f.value, sign: 'Vrishchika' } }
        : f))
    }
  };
  const parsed = parseSvg(renderVedicPlate(env, { style: 'south' }));
  const cellRect = parsed.elements.find((el) => el.name === 'rect' && el.attrs['data-sign'] === 'vrishchika');
  const cx = +cellRect.attrs.x, cy = +cellRect.attrs.y, cell = +cellRect.attrs.width;
  const inCell = (el) => +el.attrs.x >= cx && +el.attrs.x < cx + cell && +el.attrs.y > cy && +el.attrs.y <= cy + cell;
  const overflow = parsed.elements.find((el) => el.name === 'text' && inCell(el) && /^\+\d+$/.test(textOfEl(parsed, el)));
  const house = parsed.elements.find((el) => el.name === 'text' && el.attrs['data-cell-house'] && inCell(el));
  assert.ok(overflow, 'overflow marker drawn');
  assert.ok(house, 'house number drawn');
  // House number cap top sits about 0.72 × font size above its baseline; the overflow baseline must clear it by 4 px.
  const houseTop = +house.attrs.y - (+house.attrs['font-size']) * 0.72;
  assert.ok(houseTop - +overflow.attrs.y >= 4, `overflow baseline ${overflow.attrs.y} runs into house number top ${houseTop.toFixed(1)}`);
});

test('bodygraph: unknown birth time keeps the Moon\'s line note and leaves out angles, houses and Variable notes', () => {
  const text = textOf(parseSvg(renderBodygraphPlate(envelopesFor(BIRTHS.find((b) => b.id === 'unknown-mumbai')).hd))).replace(/\s+/g, ' ');
  assert.match(text, /Moon's line/);
  assert.doesNotMatch(text, /Rising sign|Midheaven|Houses are left out|Variable/);
});

test('wheel: planet glyphs and degree labels stay clear of MC/AC/DC/IC rays across all fixtures including Tromsø stellium', () => {
  function segDist(px, py, ax, ay, bx, by) {
    const dx = bx - ax, dy = by - ay;
    const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
    return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
  }
  function boxClearOfRay(x, y, w, h, ax, ay, bx, by) {
    const pts = [
      [x - w / 2, y - h / 2], [x, y - h / 2], [x + w / 2, y - h / 2],
      [x - w / 2, y], [x, y], [x + w / 2, y],
      [x - w / 2, y + h / 2], [x, y + h / 2], [x + w / 2, y + h / 2]
    ];
    let minD = Infinity;
    for (const [px, py] of pts) minD = Math.min(minD, segDist(px, py, ax, ay, bx, by));
    for (let i = 0; i <= 40; i++) {
      const t = i / 40;
      const rx = ax + t * (bx - ax), ry = ay + t * (by - ay);
      if (rx >= x - w / 2 && rx <= x + w / 2 && ry >= y - h / 2 && ry <= y + h / 2) return -1;
    }
    return minD;
  }

  for (const b of BIRTHS) {
    const parsed = parseSvg(renderTropicalWheelPlate(envelopesFor(b).tropical));
    const anglesGroup = parsed.elements.find((el) => el.attrs['data-role'] === 'angles');
    const rays = parsed.elements.filter((el) => el.name === 'line' && el.parent === anglesGroup);
    if (!rays.length) continue;

    const planetsGroup = parsed.elements.find((el) => el.attrs['data-role'] === 'planets');
    const planetGroups = parsed.elements.filter((el) => el.name === 'g' && el.parent === planetsGroup);
    assert.ok(planetGroups.length >= 10, `${b.id}: planets drawn`);

    for (const pg of planetGroups) {
      const texts = parsed.elements.filter((el) => el.name === 'text' && el.parent === pg);
      const degEl = texts.find((t) => /^\d+°$/.test(textOfEl(parsed, t)));
      const glyphEl = texts.find((t) => t !== degEl);
      for (const ray of rays) {
        const ax = +ray.attrs.x1, ay = +ray.attrs.y1, bx = +ray.attrs.x2, by = +ray.attrs.y2;
        if (degEl) {
          const lbl = textOfEl(parsed, degEl);
          const fs = +degEl.attrs['font-size'];
          const clr = boxClearOfRay(+degEl.attrs.x, +degEl.attrs.y - 4.5, textWidth(lbl, fs), fs * 0.78, ax, ay, bx, by);
          assert.ok(clr >= 1.5, `${b.id}: ${pg.attrs['data-body']} degree label "${lbl}" collides with angle ray (clearance ${clr.toFixed(1)} px)`);
        }
        if (glyphEl) {
          const gclr = segDist(+glyphEl.attrs.x, +glyphEl.attrs.y - 5.5, ax, ay, bx, by) - 10.5;
          assert.ok(gclr >= 2, `${b.id}: ${pg.attrs['data-body']} glyph collides with angle ray (clearance ${gclr.toFixed(1)} px)`);
        }
      }
    }
  }
});

test('wheel & vedic print subtitles capitalize Whole Sign houses / Placidus houses, never raw lowercase whole-sign houses', () => {
  const env = envelopesFor(tromso);
  const wheelWhole = renderTropicalWheelPlate(env.tropical, { showName: false });
  assert.match(wheelWhole, /Whole Sign houses/);
  assert.ok(!wheelWhole.includes('whole-sign houses'), 'no raw lowercase whole-sign houses');

  const nyc = BIRTHS.find((b) => b.id === 'exact-nyc');
  const placidusEnv = buildEnvelope({ kind: 'chart', system: 'tropical', person: nyc.person, now: nyc.now, detail: 'full', houseSystem: 'placidus' });
  const wheelPlacidus = renderTropicalWheelPlate(placidusEnv, { showName: false });
  assert.match(wheelPlacidus, /Placidus houses/);

  for (const style of ['south', 'north']) {
    const vedicSvg = renderVedicPlate(env.vedic, { style, showName: false });
    assert.match(vedicSvg, /Whole Sign houses/);
    assert.ok(!vedicSvg.includes('whole-sign houses'), `${style}: no raw lowercase whole-sign houses`);
  }
});

test('wheel print table hatches only the House cell when only House is time-sensitive, and full row when Angle/Sign varies', () => {
  const parsed = parseSvg(renderTropicalWheelPlate(envelopesFor(tromso).tropical, { showName: false }));
  const tableGroup = parsed.elements.find((el) => el.attrs['data-role'] === 'table');
  assert.ok(tableGroup, 'wheel table present');
  const rows = parsed.elements.filter((el) => el.name === 'g' && el.parent === tableGroup);

  // Tromsø exact: Sun..North Node have invariant Sign, time-sensitive House -> hatch only House cell.
  const sunRow = rows.find((r) => r.attrs['data-calc-id'] === 'natal.tropical.sun');
  const sunRect = parsed.elements.find((el) => el.name === 'rect' && el.parent === sunRow);
  assert.ok(sunRect, 'sun table row has hatch rect');
  assert.equal(sunRect.attrs['data-ts-scope'], 'house');
  assert.ok(+sunRect.attrs.x >= 300 && +sunRect.attrs.width <= 90, `sun hatch scoped to House cell (x=${sunRect.attrs.x}, w=${sunRect.attrs.width})`);

  // Tromsø exact: Ascendant sign itself varies -> hatch full row.
  const ascRow = rows.find((r) => r.attrs['data-calc-id'] === 'natal.tropical.ascendant');
  const ascRect = parsed.elements.find((el) => el.name === 'rect' && el.parent === ascRow);
  assert.ok(ascRect, 'ascendant table row has hatch rect');
  assert.equal(ascRect.attrs['data-ts-scope'], 'row');
  assert.ok(+ascRect.attrs.x <= 20 && +ascRect.attrs.width >= 350, `ascendant hatch spans full row (x=${ascRect.attrs.x}, w=${ascRect.attrs.width})`);
});

test('places with no lines: a city name under the "needs birth time" box is left out, one clear of it stays', () => {
  const at = (place, lat, lon, iana) => {
    const env = buildEnvelope({ kind: 'chart', system: 'places', now: '2026-12-22T12:00:00Z',
      person: { name: 'x', date: '1990-06-05', time: { certainty: 'unknown' }, place, lat, lon, iana } });
    return renderPlacesPlate(env);
  };
  const ny = at('New York, United States', 40.71, -74.01, 'America/New_York');
  assert.ok(ny.includes('data-role="empty-state"') && ny.includes('data-pin="birth"'), 'the box and the birth dot are drawn');
  assert.ok(!ny.includes('data-pin-label="birth"'), 'New York sits under the box: no label');
  const south = at('Hobart, Australia', -42.88, 147.33, 'Australia/Hobart');
  assert.ok(south.includes('data-pin-label="birth"'), 'Hobart is clear of the box: its label stays');
});
