/**
 * The words for a traced planet on All Systems: one short placement per system for the
 * readout strip and the plate pills, and the "where" line. Pure, so node tests can load it.
 * An inexact birth time keeps the system's own wording and adds "(or: …)" for the other candidates.
 */

import { formatFact, formatValue } from '@natal/contract';
import { formatDegree } from '@natal/plates';

/** 22.58 → "22°35′" */
export function formatFullLon(lon) {
  if (typeof lon !== 'number' || !Number.isFinite(lon)) return '';
  const norm = ((lon % 360) + 360) % 360;
  const d = Math.floor(norm);
  const m = Math.min(59, Math.round((norm - d) * 60));
  return `${d}°${String(m).padStart(2, '0')}′`;
}

/** A placement with sign and degree, else the general fact formatter. */
export function formatChordFact(f) {
  const v = f?.value;
  if (v && typeof v === 'object' && v.sign && typeof v.degree === 'number') {
    const extras = [
      v.nakshatra ? `${v.nakshatra}${v.pada ? ` P${v.pada}` : ''}` : null,
      v.house != null ? `House ${v.house}` : null
    ].filter(Boolean);
    return `${v.sign} ${formatDegree(v.degree)}${extras.length ? ` · ${extras.join(' · ')}` : ''}${orAlternatives(f)}`;
  }
  return formatFact(f);
}

function formatAltDiff(f, alt, system) {
  const v = f?.value;
  if (v && typeof v === 'object' && alt && typeof alt === 'object') {
    if (system === 'vedic') {
      const sameSign = !alt.sign || alt.sign === v.sign;
      const sameNak = !alt.nakshatra || alt.nakshatra === v.nakshatra;
      const houseDiff = alt.house != null && alt.house !== v.house;
      if (sameSign && sameNak) {
        return houseDiff ? `House ${alt.house}` : '';
      }
      if (sameSign && !sameNak) {
        return `${alt.nakshatra}${houseDiff ? ` · House ${alt.house}` : ''}`;
      }
      return `${alt.sign}${alt.nakshatra ? ` · ${alt.nakshatra}` : ''}${houseDiff ? ` · House ${alt.house}` : ''}`;
    }
    if (system === 'tropical') {
      if ((!alt.sign || alt.sign === v.sign) && alt.house != null && alt.house !== v.house) {
        return `House ${alt.house}`;
      }
      if (alt.sign && alt.sign !== v.sign && alt.house != null && alt.house !== v.house) {
        return `${alt.sign} · House ${alt.house}`;
      }
    }
  }
  return formatValue(alt);
}

function orAlternatives(f, system = f?.system) {
  if (!f?.alternatives?.length) return '';
  const items = [...new Set(f.alternatives.map((alt) => formatAltDiff(f, alt, system)).filter(Boolean))];
  return items.length ? ` (or: ${items.join(' · ')})` : '';
}

const gateLine = (x) => `${x.gate}${x.line != null ? `.${x.line}` : ''}`;

/** "a", "a or b", "a, b or c": the candidates once each, in order. */
export function orList(items) {
  const list = [...new Set(items.filter(Boolean))];
  if (list.length <= 1) return list[0] || '';
  return `${list.slice(0, -1).join(', ')} or ${list.at(-1)}`;
}

/**
 * Every candidate of a fact whose value is open (null), in the system's own words, without
 * repeating the unit: "Gate 28, 44 or 1", "Key 35.3 or 35.4", "Vrishchika · Anuradha or Jyeshtha".
 */
export function candidatesText(f, system = f?.system) {
  const alts = (f?.alternatives || []).filter((a) => a != null);
  if (!alts.length) return formatFact(f);
  if (system === 'hd' && alts.every((a) => a?.gate != null)) return `Gate ${orList(alts.map(gateLine))}`;
  if (system === 'gk' && alts.every((a) => a?.key != null)) {
    return `Key ${orList(alts.map((a) => `${a.key}${a.line != null ? `.${a.line}` : ''}`))}`;
  }
  if (system === 'vedic' && alts.every((a) => a?.sign)) {
    const bySign = new Map();
    for (const a of alts) {
      if (!bySign.has(a.sign)) bySign.set(a.sign, []);
      if (a.nakshatra) bySign.get(a.sign).push(a.nakshatra);
    }
    return orList([...bySign].map(([sign, naks]) => (naks.length ? `${sign} · ${orList(naks)}` : sign)));
  }
  if (system === 'tropical' && alts.every((a) => a?.sign)) return orList(alts.map((a) => a.sign));
  return formatFact(f);
}

/** " · Design 61.5" (with candidates), or " · Design 22.1 or 63.6" when its value is open. */
function designText(n) {
  const d = (n.also || []).find((x) => String(x?.id || '').includes('.design.'));
  if (!d) return '';
  if (d.value?.gate != null) return ` · Design ${gateLine(d.value)}${orAlternatives(d)}`;
  const text = d.value == null && d.alternatives?.length
    ? orList(d.alternatives.map((a) => (a?.gate != null ? gateLine(a) : null)))
    : formatFact(d);
  return text ? ` · Design ${text}` : '';
}

/**
 * One chord notation `{ system, fact, also }` as a short placement, or null when the system has none.
 * `design: false` leaves out the HD Design part, for callers that show the Design moment apart.
 */
export function tracedText(n, { design = true } = {}) {
  const f = n?.fact;
  if (!f) return null;
  const v = f.value;
  const withDesign = (text) => (design && n.system === 'hd' ? `${text}${designText(n)}` : text);
  if (!v || typeof v !== 'object') {
    // A null value (unknown time) carries only candidates, each named once, in the system's own words.
    const text = v == null ? candidatesText(f, n.system) : formatFact(f);
    if (!text) return null;
    const unit = n.system === 'hd' ? 'Gate ' : n.system === 'gk' ? 'Key ' : '';
    return withDesign(unit && !text.startsWith(unit) ? `${unit}${text}` : text);
  }
  const or = orAlternatives(f);
  const deg = Number.isFinite(v.degree) ? `${formatFullLon(v.degree)} ` : '';
  switch (n.system) {
    case 'tropical':
      return v.sign ? `${deg}${v.sign}${v.house != null ? ` · House ${v.house}` : ''}${or}` : formatChordFact(f);
    case 'vedic':
      return v.sign ? `${deg}${v.sign}${v.westernName ? ` (${v.westernName})` : ''}${v.nakshatra ? ` · ${v.nakshatra}` : ''}${v.house != null ? ` · House ${v.house}` : ''}${or}` : formatChordFact(f);
    case 'hd':
      if (v.gate == null) return formatChordFact(f);
      return withDesign(`Gate ${gateLine(v)}${or}`);
    case 'gk': {
      if (v.key == null) return formatChordFact(f);
      const kl = v.keyLine || `${v.key}${v.line != null ? `.${v.line}` : ''}`;
      return `Key ${kl}${v.sphereName ? ` · ${v.sphereName}` : ''}${or}`;
    }
    case 'places': {
      const kinds = [f, ...(n.also || [])].map((x) => (String(x.label || '').match(/\b(MC|IC|ASC|DSC)\b/) || [])[1]).filter(Boolean);
      return kinds.length ? `${kinds.map((k) => ({ ASC: 'AC', DSC: 'DC' })[k] || k).join(' / ')} lines` : null;
    }
    default:
      return formatChordFact(f);
  }
}

/** "22°35′ Aries (Tropical)" for the Tracing title, with candidates when the time is inexact. */
export function tracingWhere(chordEnv) {
  const n = (chordEnv?.data?.notations || []).find((x) => x.system === 'tropical');
  const f = n?.fact;
  const v = f?.value;
  if (v?.sign) return `${Number.isFinite(v.degree) ? `${formatFullLon(v.degree)} ` : ''}${v.sign}${orAlternatives(f)} (Tropical)`;
  if (f) return `${formatFact(f)} (Tropical)`;
  const lon = chordEnv?.data?.tropicalLongitude;
  return lon != null ? `${formatFullLon(lon)} (Tropical longitude)` : '';
}
