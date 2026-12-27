/**
 * Plain-English text for the screens: human dates, the Why sheet's lead sentence, short labels
 * for citation ids, the Human Design sky pills and the birth-time summary. Never raw ISO dates.
 * Pure functions (no DOM), so the views and their tests share one wording.
 */

import { BODY_NAME, engineKey, formatFact, isCalcId, parseId } from '@natal/contract';
import { CHANNELS } from 'natalengine';
import { formatIsoDateShort } from './dom.js';

const CHANNEL_NAMES = new Map((CHANNELS || []).map((c) => {
  const [a, b] = [...c.gates].sort((x, y) => x - y);
  return [`${a}-${b}`, c.name];
}));

/** Standard channel name for a gate pair in either order: [59, 6] → 'Intimacy'; '' when unknown. */
export function channelNameFor(gates) {
  if (!Array.isArray(gates) || gates.length < 2) return '';
  const [a, b] = [...gates].sort((x, y) => x - y);
  return CHANNEL_NAMES.get(`${a}-${b}`) || '';
}

/** 'mercury' → 'Mercury', 'north-node' → 'North Node'. */
export function titleCase(s) {
  return String(s ?? '')
    .split(/[-\s]+/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(' ');
}

const HOUSE_SYSTEM_LABELS = Object.freeze({
  'whole-sign': 'Whole Sign',
  placidus: 'Placidus'
});

/** 'whole-sign' → 'Whole Sign', 'placidus' → 'Placidus'. */
export function formatHouseSystem(system) {
  if (!system) return '';
  return HOUSE_SYSTEM_LABELS[system] || titleCase(system);
}

/**
 * Join a factual label and an editorial headline without stuttering duplicates like
 * "Moon Mahadasha — Moon Mahadasha", "Type: Generator — Generator", or
 * "Profile: 2/4 — Profile 2/4".
 */
export function joinHeadline(label, headline) {
  const a = String(label || '').trim();
  const b = String(headline || '').trim();
  if (!b) return a;
  if (!a) return b;
  const norm = (s) => s.toLowerCase().replace(/[:\-—–]/g, ' ').replace(/\s+/g, ' ').trim();
  const na = norm(a);
  const nb = norm(b);
  // Compare whole words, so "Turn" is not swallowed by "Saturn Mahadasha".
  const within = (outer, inner) => ` ${outer} `.includes(` ${inner} `);
  if (!nb || na === nb || within(na, nb)) return a;
  if (within(nb, na)) return b;
  return `${a} — ${b}`;
}

/**
 * Prefix a tension sentence with its tradition only when the sentence does not
 * already begin with that tradition (avoids "Western astrology — In Western astrology, ...").
 */
export function formatTraditionTension(traditionLabel, tension) {
  const t = String(tension || '').trim();
  const tr = String(traditionLabel || '').trim();
  if (!t) return '';
  if (!tr) return t;
  const lt = t.toLowerCase();
  const ltr = tr.toLowerCase();
  if (lt.startsWith(`in ${ltr}`) || lt.startsWith(ltr)) return t;
  return `${tr} — ${t}`;
}

/** A body or point id segment in words: 'north-node' → 'North Node', 'midheaven' → 'Midheaven'. */
export function bodyWord(segment) {
  return BODY_NAME[engineKey(segment)] || titleCase(segment);
}

/** 'Feb 19, 2019 — Feb 19, 2036'. */
export function humanRange(start, end) {
  if (!start && !end) return '';
  if (!end) return `from ${formatIsoDateShort(start)}`;
  return `${formatIsoDateShort(start)} — ${formatIsoDateShort(end)}`;
}

/**
 * A Vimshottari period fact as words: 'Mercury Mahadasha', or 'Mercury or Venus Mahadasha' when the
 * birth-time window spans a period change (the other lords are in `alternatives`).
 */
export function periodTitle(period, kind = 'Mahadasha') {
  const lords = [period?.lord || period?.value, ...(period?.alternatives || [])].filter(Boolean).map(titleCase);
  const said = lords.length > 2 ? `${lords.slice(0, -1).join(', ')} or ${lords.at(-1)}` : lords.join(' or ');
  return `${said} ${kind}`.trim();
}

const dayBeforeIso = (iso) => new Date(Date.parse(`${iso}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);

/**
 * A period's dates in words, first to last day held, or why they are not given ('Feb 19, 2019 — Feb 18, 2036').
 * An era's `end` is the next period's first day, so the last day shown is the day before; a ruler span
 * marked `endInclusive` already ends on its last day; one marked `open` has no known end yet ('From Mar 5, 2027').
 */
export function periodDates(period) {
  if (period?.start && period?.open) return `From ${formatIsoDateShort(period.start)}`;
  if (period?.start && period?.end) return humanRange(period.start, period.endInclusive ? period.end : dayBeforeIso(period.end));
  return 'Dates need a closer birth time.';
}

const ASPECT_PHRASE = Object.freeze({
  conjunction: (b, p) => `${b} is crossing your birth ${p}`,
  opposition: (b, p) => `${b} is opposite your birth ${p}`,
  square: (b, p) => `${b} is at a square (90°) to your birth ${p}`,
  trine: (b, p) => `${b} is at a trine (120°) to your birth ${p}`,
  sextile: (b, p) => `${b} is at a sextile (60°) to your birth ${p}`
});

/** The peak a person cares about on `asOf`: the next one to come, else the last one that passed. */
function peakWords(peaks, asOf, precision) {
  if (!peaks?.length) return '';
  if (precision === 'month') return '';
  const about = precision === 'approx' ? 'about ' : '';
  const next = peaks.find((p) => p >= asOf);
  if (next) return next === asOf && !about ? 'exact today' : `peaking ${about}${formatIsoDateShort(next)}`;
  return `last exact ${about}${formatIsoDateShort(peaks.at(-1))}`;
}

/**
 * One calm sentence that says what the active chapter is, for a person:
 * "Neptune is at a square (90°) to your birth Neptune, 1.56° from exact and closing — peaking Feb 28, 2027."
 * Falls back to the lead lens's own label when the id is not a transit or a period.
 */
export function chapterLeadSentence(chapter, asOf) {
  if (!chapter) return '';
  const lead = chapter.lenses?.[0] || null;
  let p = null;
  try {
    p = parseId(chapter.id);
  } catch {
    p = null;
  }
  if (p?.family === 'transit' && ASPECT_PHRASE[p.aspect]) {
    let s = ASPECT_PHRASE[p.aspect](bodyWord(p.body), bodyWord(p.point));
    if (lead?.orbDeg != null) s += `, ${lead.orbDeg}° from exact and ${lead.applying ? 'closing' : 'easing'}`;
    const peak = peakWords(chapter.peaks, asOf, chapter.datePrecision);
    return `${s}${peak ? ` — ${peak}` : ''}.`;
  }
  if (p?.family === 'dasha' && p.lord) {
    const when = chapter.start > asOf ? 'begins' : 'began';
    // Day only when the dates are day-precise; otherwise the month, as the dates line says.
    const day = chapter.datePrecision === 'month'
      ? `around ${formatIsoDateShort(chapter.start).replace(/ \d+,/, '')}`
      : `${chapter.datePrecision === 'approx' ? 'about ' : ''}${formatIsoDateShort(chapter.start)}`;
    return p.sublord
      ? `Your ${bodyWord(p.sublord)} sub-period inside the ${bodyWord(p.lord)} Mahadasha ${when} ${day}.`
      : `Your ${bodyWord(p.lord)} Mahadasha ${when} ${day}.`;
  }
  return lead?.label || '';
}

/** `id → fact` over every fact list an envelope carries (profile, chart or timing). */
export function factIndex(envelope) {
  const d = envelope?.data || {};
  const lists = [d.facts, ...Object.values(d.systems || {}), d.weather].filter(Array.isArray);
  const map = new Map();
  for (const f of lists.flat()) if (f?.id && !map.has(f.id)) map.set(f.id, f);
  for (const c of d.chapters || []) if (c?.id) map.set(c.id, c);
  return map;
}

const ASPECT_GLYPH = Object.freeze({ conjunction: '☌', opposition: '☍', square: '□', trine: '△', sextile: '⚹' });
const SYSTEM_SHORT = Object.freeze({ hd: 'HD', tropical: '', vedic: 'Jyotish', gk: 'Gene Keys', places: '' });

/**
 * A short human label for a citation id: 'Neptune □ Neptune', 'HD Gate 10.2', 'Sun in Sagittarius',
 * 'Moon Mahadasha'. Uses the envelope's own fact values when it has them.
 */
export function citeLabel(cid, facts = new Map()) {
  const id = String(cid || '');
  if (!isCalcId(id)) return id;
  if (id.startsWith('ov:')) return 'Shared chapter';
  let p;
  try {
    p = parseId(id);
  } catch {
    return id;
  }
  const f = facts.get(id) || facts.get(p.base) || null;
  const v = f?.value;
  const parts = p.parts;
  if (p.family === 'transit' && p.aspect) return `${bodyWord(p.body)} ${ASPECT_GLYPH[p.aspect] || p.aspect} ${bodyWord(p.point)}`;
  if (p.family === 'dasha') return p.sublord ? `${bodyWord(p.lord)}–${bodyWord(p.sublord)} period` : `${bodyWord(p.lord)} Mahadasha`;
  if (p.family === 'sky') return `${bodyWord(p.body)} today`;
  if (p.family === 'hexagram') return `Hexagram ${p.number}`;
  if (p.family === 'cycle') {
    // 'Saturn return', 'Nodal reversal', 'Neptune square cycle' (the life cycle, not today's transit)
    const kind = parts.slice(2).join(' ');
    return `${titleCase(parts[1])} ${kind}${/^(return|reversal)$/.test(kind) ? '' : ' cycle'}`;
  }
  if (p.family === 'hd' && parts[1] === 'channel') return `Channel ${parts[2].replace('-', '–')} with the sky`;
  if (p.family === 'natal') {
    const sys = p.system;
    const rest = p.rest || [];
    if (sys === 'hd') {
      if (rest[0] === 'channel') return `HD Channel ${String(rest[1] || '').replace('-', '–')}`;
      if (rest[0] === 'center') return `HD ${bodyWord(rest[1] === 'g' ? 'G' : rest[1])} Center`;
      if (rest[0] === 'personality' || rest[0] === 'design') {
        if (v?.gate) return `HD Gate ${v.gate}${v.line ? `.${v.line}` : ''}`;
        return `HD ${titleCase(rest[0])} ${bodyWord(rest[1])}`;
      }
      if (typeof v === 'string' && rest[0] === 'profile') return `HD Profile ${v}`;
      if (typeof v === 'string') return `HD ${v}`;
      return `HD ${titleCase(rest.join(' '))}`;
    }
    if (sys === 'gk') return v?.keyLine ? `Gene Keys · Key ${v.keyLine}` : `Gene Keys · ${f?.label || titleCase(rest.join(' '))}`;
    if (sys === 'places') return f?.label || `${bodyWord(rest[0])} ${String(rest[1] || '').toUpperCase()} line`;
    const body = bodyWord(rest[0]);
    if (sys === 'tropical' || sys === 'vedic') {
      const prefix = SYSTEM_SHORT[sys] ? `${SYSTEM_SHORT[sys]} ` : '';
      if (v?.sign) return `${prefix}${body} in ${v.sign}`;
      return `${prefix}${body}`;
    }
    return `${body}`;
  }
  if (p.family === 'bond') return titleCase(parts.slice(1).join(' '));
  return f?.label || titleCase(parts.join(' '));
}

// Aspect words, not glyphs, for UI text: □ and ☌ fall back to boxy squares in many UI fonts.
const ASPECT_GLYPH_WORDS = Object.freeze({ '☌': 'conjunct', '☍': 'opposite', '□': 'square', '△': 'trine', '⚹': 'sextile' });

/** A bond chapter's label: its editorial headline, else the plain calc label with aspect words. */
export function bondChapterLabel(id, bondEnv) {
  if (!id) return 'Quiet Sky';
  const entry = bondEnv?.editorial?.[id];
  if (entry?.headline) return entry.headline;
  return citeLabel(id).replace(/[☌☍□△⚹]/g, (g) => ASPECT_GLYPH_WORDS[g]);
}

/**
 * The note ids to try, in order, for a Connections channel (`structure.channels` item). A
 * completed-channel note (`natal.hd.channel.…`) speaks to "you", the person holding the channel,
 * and Person A is the reader's side; so it is tried only when A holds it (`held` 'a' or 'both').
 * A channel only Person B holds gets the bond-type note alone. Electromagnetic ids are bond notes.
 */
export function bondChannelNoteIds(ch) {
  if (!ch) return [];
  const bondNote = ch.editorialId || (ch.type ? `bond.hd.${ch.type}` : null);
  const ownNote = ch.type === 'electromagnetic' || ch.held === 'a' || ch.held === 'both' ? ch.id : null;
  return [...new Set([ownNote, bondNote].filter(Boolean))];
}

/**
 * One Human Design sky pill: 'Sun · gate 11.3', 'Channel 10–20 · completed by Uranus'.
 */
export function weatherPillText(f) {
  const label = String(f?.label || '');
  const body = /^(.+?) today \(gate\.line/.exec(label);
  if (body && f.value?.gate) return `${body[1]} · gate ${f.value.gate}.${f.value.line}`;
  const ch = /^Channel (\d+)-(\d+) completed by (.+?) today/.exec(label);
  if (ch) return `Channel ${ch[1]}–${ch[2]} · completed by ${ch[3]}`;
  return `${label}: ${formatFact(f)}`;
}

/**
 * The birth-time banner in two plain lines: what the time is, and what is left out.
 * The full notes go in the banner's disclosure.
 */
export function uncertaintySummary(u) {
  const bt = u?.birthTime || {};
  const omittedCount = u?.counts?.omitted ?? (u?.notes || []).filter((n) => /left out:/i.test(n)).length;
  let first;
  if (bt.certainty === 'unknown') {
    first = 'The birth time is unknown, so nothing here assumes noon.';
  } else if (bt.certainty === 'approximate') {
    first = bt.window
      ? `The birth time is known to a window, ${bt.window.start}–${bt.window.end}. Values are drawn for the middle of it.`
      : 'The birth time is approximate. Values are drawn for the middle of its window.';
  } else {
    first = 'The birth time is exact.';
  }
  // A daylight-saving fold is said up front whatever the certainty, never only in the disclosure.
  if (u?.timezone?.ambiguous) first += ' The clock time falls in a daylight-saving change, so two moments are possible.';
  const second = omittedCount
    ? `Facts that hold all day are shown; facts that change are marked dashed; ${omittedCount} ${omittedCount === 1 ? 'detail that needs' : 'details that need'} a closer time ${omittedCount === 1 ? 'is' : 'are'} left out.`
    : 'Facts that hold all day are shown; facts that change are marked dashed.';
  return [first, second];
}
