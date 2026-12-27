// Deterministic Markdown for `.md` exports and prompt cards. Both are rendered
// from the envelope alone, so a card, the `.md` and the `.json` never disagree.
//
// `.md` order: uncertainty notes first, then facts as short tables, then editorial text marked by
// tradition, then the never-double-count rules. A fact that was omitted is not in the envelope and so cannot
// appear here; the notes name it.

import { assertNeutral } from './assert-neutral.js';
import { GK_SPHERE_NAME_BY_ID } from './facts.js';
import { GK_CREDIT_SHORT } from './engine.js';
import { EDITORIAL_ATTRIBUTION } from './envelope.js';
import { sensitivityWords } from './uncertainty.js';
import { ORIGIN } from './share-url.js';

const TRADITION = Object.freeze({
  western: 'Western astrology', vedic: 'Jyotish', 'human-design': 'Human Design', 'i-ching': 'I Ching', 'natal-own': 'natal'
});
const SYSTEM_TITLE = Object.freeze({
  hd: 'Human Design', gk: 'Gene Keys', tropical: 'Tropical astrology', vedic: 'Vedic astrology (Jyotish)', places: 'Places (astrocartography)'
});
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const cell = (s) => String(s).replace(/\|/g, '\\|').replace(/\n/g, ' ');
const monthOf = (date) => `${MONTHS[+date.slice(5, 7) - 1]} ${date.slice(0, 4)}`;
const ordinal = (n) => {
  const k = n % 100;
  if (k >= 11 && k <= 13) return `${n}th`;
  return `${n}${({ 1: 'st', 2: 'nd', 3: 'rd' })[n % 10] ?? 'th'}`;
};

const cap = (s) => String(s).charAt(0).toUpperCase() + String(s).slice(1).replace(/-/g, ' ');

const CERTAINTY_RANK = Object.freeze({ exact: 0, approximate: 1, unknown: 2 });
/** The birth-time certainty a block of facts is read with; for a Bond, the less certain of the two. */
function certaintyOf(uncertainty) {
  const list = Array.isArray(uncertainty) ? uncertainty : [uncertainty];
  return list.map((u) => u?.birthTime?.certainty ?? 'exact')
    .reduce((a, b) => ((CERTAINTY_RANK[b] ?? 0) > (CERTAINTY_RANK[a] ?? 0) ? b : a), 'exact');
}

// ---------------------------------------------------------------------------------------------
// The AI reading guide and notation key: near the top of every AI-facing document, so a
// receiving AI reads meanings from the notes included here instead of its training data.

const GUIDE_REFERENCE = '/api/guide-context.txt';

/** The link with detail=full&interpretations=1 in place of any detail or interpretations it had. */
function groundedLink(md) {
  const href = String(md ?? '');
  if (!href) return null;
  const hashAt = href.indexOf('#');
  const hash = hashAt >= 0 ? href.slice(hashAt) : '';
  const noHash = hashAt >= 0 ? href.slice(0, hashAt) : href;
  const queryAt = noHash.indexOf('?');
  const path = queryAt >= 0 ? noHash.slice(0, queryAt) : noHash;
  const kept = (queryAt >= 0 ? noHash.slice(queryAt + 1) : '').split('&')
    .filter((pair) => pair && !/^(?:detail|interpretations)(?:=|$)/.test(pair));
  return `${path}?${[...kept, 'detail=full', 'interpretations=1'].join('&')}${hash}`;
}

/** The site address in the envelope's own links, or '' when they are paths. */
const originOf = (e) => /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i.exec(e.links?.md ?? '')?.[0] ?? '';

/**
 * @param {object} e  the envelope
 * @param {boolean} withNotes  this document carries the grounded tradition notes
 */
function readingGuideLines(e, withNotes) {
  const origin = originOf(e);
  // The same link with full detail and the notes: any detail or interpretations it carries is replaced.
  const grounded = groundedLink(e.links?.md);
  const reference = origin ? `${origin}${GUIDE_REFERENCE}` : null;
  const fuller = grounded && !/[?&]private=1\b/.test(grounded)
    ? ` fetch ${grounded} (the same chart with a note for every placement)${reference ? ` or ${reference}` : ''}`
    : reference ? ` read ${reference}` : ' ask for the version with tradition notes (detail=full&interpretations=1)';
  return [
    '## How to read this (for an AI)',
    '',
    withNotes
      ? '- Meanings: use the grounded tradition notes in this document ("Grounded Tradition Notes" below; each says which placements it applies to). Where a placement has no note, say so; do not fill in a meaning from memory.'
      : `- Meanings: this copy has short notes only. Before you interpret,${fuller}. Do not fill in a meaning from memory.`,
    '- Keep three things apart: astronomy facts (the tables), tradition meanings (the notes, each named by tradition), and your own reflection (say when it is yours).',
    '- One planet shown in several systems is one sky position in several notations: never count it as separate evidence.',
    '- Never invent a compatibility score or a rating of the person (chapter scores only rank how close a sky event is).',
    '- Birth time: read "What is certain and what is not" first.',
    ''
  ];
}

/** Plain words for the notation each system uses, only for the systems present. */
const NOTATION_KEY = Object.freeze({
  tropical: [
    'Tropical sign + degree: where a planet sits in the zodiac measured from the March equinox; "house N" is the life area it falls in (whole-sign houses unless stated).',
    'ASC / Ascendant = the rising sign; MC = Midheaven (top of the chart); orb = degrees from an exact aspect; applying = closing in, separating = widening.'
  ],
  vedic: [
    'Jyotish signs are sidereal (Lahiri unless stated), about 23–24° behind tropical, so the sign can differ from the tropical one: both are correct in their own frame.',
    'Nakshatra = one of 27 lunar mansions; pada = its quarter (1–4). D9 (Navamsha) = the ninth-harmonic chart; vargottama = same sign in D1 and D9. Mahadasha / Antardasha = the Vimshottari major / sub period.'
  ],
  hd: [
    'Human Design gate.line (e.g. 10.2) = the I Ching hexagram (gate) and line a planet falls in. Personality = the birth moment; Design = the moment the Sun was 88° of solar arc earlier (about 3 months before birth).',
    'A center is defined when an active channel links it, open when not; a channel is defined when both of its gates are active. Type, Authority, Profile and Definition follow from these.'
  ],
  gk: [
    'Gene Keys key.line uses the same 64 numbers and lines as the gates; Shadow · Gift · Siddhi are the three labels of a key (labels only, credited to genekeys.com).'
  ],
  places: [
    'Places lines: where on Earth a planet was rising (AC/ASC line), setting (DSC line), overhead (MC line) or underfoot (IC line) at birth.'
  ]
});

function notationKeyLines(systems, certainty) {
  // Without a birth time there is no rising sign, Midheaven, house or Places line to explain.
  const rows = [...new Set(systems)].filter((s) => !(certainty === 'unknown' && s === 'places'))
    .flatMap((s) => (NOTATION_KEY[s] ?? []).filter((r) => !(certainty === 'unknown' && /^ASC /.test(r))))
    .map((r) => (certainty === 'unknown' ? r.replace(/; "house N" is the life area it falls in \(whole-sign houses unless stated\)/, '') : r));
  return rows.length ? ['## Notation key', '', ...rows.map((r) => `- ${r}`), ''] : [];
}

/** The systems a document shows, for its notation key. */
function systemsShown(e) {
  const d = e.data ?? {};
  if (e.kind === 'profile' || e.kind === 'chord') return ['tropical', 'vedic', 'hd', 'gk', 'places'];
  if (e.kind === 'chart') return [d.system];
  if (e.kind === 'timing') return ['tropical', 'vedic', 'hd', 'gk'];
  return ['hd', 'tropical', 'gk', 'vedic'];
}

/** Fact and chapter ids to a short readable label, for a note's "Applies to" line. */
function ownerLabels(e) {
  const out = new Map();
  const sys = (s) => (SYSTEM_TITLE[s] ?? s ?? '').split(' (')[0];
  const walk = (v) => {
    if (Array.isArray(v)) { for (const x of v) walk(x); return; }
    if (!v || typeof v !== 'object') return;
    if (typeof v.id === 'string' && !out.has(v.id)) {
      if (v.layer === 'fact' && v.label) out.set(v.id, `${sys(v.system)}: ${factLabel(v)}`);
      else if (Array.isArray(v.resolved) && v.lenses?.[0]?.label) out.set(v.id, `timing: ${v.lenses[0].label}`);
    }
    for (const x of Object.values(v)) if (x && typeof x === 'object') walk(x);
  };
  walk(e.data);
  return out;
}

const APPLIES_MAX = 8;

function profectionLines(p, full = false) {
  if (!p) return [];
  const lines = ['## Annual Profection', ''];
  const parts = [];
  if (p.age != null) parts.push(`Age ${p.age}`);
  if (p.house != null && p.sign) parts.push(`${ordinal(p.house)} house (${p.sign})`);
  else if (p.house != null) parts.push(`${ordinal(p.house)} house`);
  else if (p.sign) parts.push(p.sign);
  if (parts.length) lines.push(`- Active year: ${parts.join(' · ')}`);
  if (p.timeLord) {
    const nat = p.natalPlacement;
    const natParts = [];
    if (nat?.sign) natParts.push(nat.sign);
    if (nat?.house != null) natParts.push(`${ordinal(nat.house)} house`);
    const loc = natParts.length ? ` (natal: ${natParts.join(', ')})` : '';
    lines.push(`- Time lord: ${p.timeLord}${loc}`);
  }
  if (full && p.natalPlacement?.aspects?.length) {
    lines.push(`- Time lord's natal aspects: ${p.natalPlacement.aspects.map((a) => `${a.aspect} ${cap(a.with)} (${a.orbDeg}°)`).join(', ')}`);
  }
  if (p.periodStart && p.periodEnd) lines.push(`- Period: ${p.periodStart} to ${p.periodEnd}`);
  lines.push('');
  return lines;
}

function dailySkyNoteLines(note, editorial = {}) {
  if (!note || (!note.sun && !note.moon)) return [];
  const lines = ["## Today's sky note", ''];
  for (const [label, slot] of [['Sun', note.sun], ['Moon', note.moon]]) {
    if (!slot || slot.gate == null) continue;
    const gl = slot.line != null ? `gate ${slot.gate}.${slot.line}` : `gate ${slot.gate}`;
    const head = slot.headline ? ` — ${slot.headline}` : '';
    const body = slot.note ? `: ${slot.note}` : '';
    // The note's question too: with interpretations the note is not repeated under the notes.
    const question = slot.question ?? (slot.note ? editorial?.[slot.editorialId ?? `daily.gate.${slot.gate}`]?.question : null);
    lines.push(`- ${label}: ${gl}${head}${body}${question ? ` _${question}_` : ''}`);
  }
  lines.push('');
  return lines.length > 2 ? lines : [];
}

function vedicD9Lines(vedicFacts) {
  if (!Array.isArray(vedicFacts) || !vedicFacts.length) return [];
  const rows = [];
  for (const f of vedicFacts) {
    const nav = f.value?.navamsha || f.d9Uncertainty?.navamsha || null;
    const alts = f.d9Uncertainty?.alternatives;
    if (!nav && !(Array.isArray(alts) && alts.length)) continue;
    const signCell = nav
      ? `${nav.sign}${nav.westernName ? ` (${nav.westernName})` : ''}${Array.isArray(alts) && alts.length ? ` (or: ${alts.join(', ')})` : ''}`
      : `one of: ${alts.join(', ')}`;
    const houseCell = nav?.house != null ? String(nav.house) : '—';
    const vargCell = nav?.vargottama ? 'yes' : 'no';
    rows.push(`| ${cell(f.label)} | ${cell(signCell)} | ${houseCell} | ${vargCell} |`);
  }
  if (!rows.length) return [];
  return [
    '## Vedic D9 (Navamsha)',
    '',
    '| Body | D9 Sign | House | Vargottama |',
    '|---|---|---|---|',
    ...rows,
    ''
  ];
}

function hdSkyLines(hdSky) {
  if (!hdSky) return [];
  const lines = ['### Human Design transit activations', ''];
  const em = hdSky.completedChannels?.electromagnetic || [];
  const sky = hdSky.completedChannels?.sky || [];
  const temp = hdSky.temporarilyDefinedCenters || [];
  if (em.length) {
    lines.push(`- Electromagnetic channels (sky + chart): ${em.map((c) => `${c.gates.join('-')} ${c.name} (${(c.bodies || []).join('+')})`).join(' · ')}`);
  }
  if (sky.length) {
    lines.push(`- Sky-only channels: ${sky.map((c) => `${c.gates.join('-')} ${c.name} (${(c.bodies || []).join('+')})`).join(' · ')}`);
  }
  if (!em.length && !sky.length) {
    lines.push('- Completed channels: none today');
  }
  lines.push(`- Temporarily defined centers: ${temp.length ? temp.join(', ') : 'none'}`);
  if (hdSky.upcomingShifts?.length) {
    lines.push(`- Upcoming gate shifts: ${hdSky.upcomingShifts.slice(0, 6).map((s) => `${s.date} ${cap(s.body)} ${s.from}→${s.to}`).join('; ')}`);
  }
  lines.push('');
  return lines;
}

function gkPulseLines(pulse, hasFooterCredit) {
  if (!pulse) return [];
  const fmtSlot = (slot) => {
    if (!slot) return null;
    const sp = slot.spectrum ? `${slot.spectrum.shadow} · ${slot.spectrum.gift} · ${slot.spectrum.siddhi}` : '';
    const extra = [sp, slot.partner != null ? `Programming Partner ${slot.partner}` : null, slot.ring || null].filter(Boolean).join(' · ');
    return `Key ${slot.keyLine}${extra ? ` · ${extra}` : ''}`;
  };
  const lines = ['## Gene Keys transit pulse', ''];
  if (pulse.startUtc && pulse.endUtc) lines.push(`- Window: ${pulse.startUtc} to ${pulse.endUtc}${pulse.days != null ? ` (${pulse.days} days)` : ''}`);
  if (pulse.sun) lines.push(`- Sun: ${fmtSlot(pulse.sun)}`);
  if (pulse.earth) lines.push(`- Earth: ${fmtSlot(pulse.earth)}`);
  if (pulse.resonances?.length) {
    lines.push(`- Natal sphere resonances: ${pulse.resonances.map((r) => `${cap(r.body)} ${r.key}.${r.line} (${r.kind === 'partner' ? 'partner of ' : ''}${r.sphere} ${r.sphereKey})`).join('; ')}`);
  } else {
    lines.push('- Natal sphere resonances: none today');
  }
  if (pulse.upcomingSunShifts?.length) {
    lines.push(`- Upcoming Sun shifts: ${pulse.upcomingSunShifts.slice(0, 5).map((s) => `${String(s.startUtc).slice(0, 10)} Key ${s.sunKey}/${s.earthKey}`).join('; ')}`);
  }
  if (!hasFooterCredit) lines.push(`- ${GK_CREDIT_SHORT}`);
  lines.push('');
  return lines;
}

const navamshaText = (n) => `D9 ${n.sign}${n.westernName ? ` (${n.westernName})` : ''}${n.house != null ? ` house ${n.house}` : ''}${n.vargottama ? ', vargottama' : ''}`;
const variablePart = (name, x) => (x ? `${name} ${x.arrow} color ${x.color} tone ${x.tone}` : null);

/**
 * One fact value (or one candidate) as plain text. Total: every shape the contract emits.
 * `{ full: true }` (the `detail=full` export) also writes what the short form leaves out: all
 * twelve houses, D9, nakshatra lord, retrograde, gate centers, Variable arrows, Gene Keys sequence.
 */
export function formatValue(v, o) {
  const full = o?.full === true;
  if (v === null || v === undefined) return '';
  if (typeof v !== 'object') return String(v);
  if (Array.isArray(v)) return v.map((x) => formatValue(x, o)).join(', ');
  if ('state' in v) return full && v.gates ? `${v.state} · gates ${v.gates.join('-')}${v.centers ? ` · ${v.centers.join(' to ')}` : ''}` : v.state;
  if ('notation' in v) {
    if (!full) return v.notation;
    const parts = [variablePart('determination', v.determination), variablePart('environment', v.environment), variablePart('motivation', v.motivation), variablePart('perspective', v.perspective)].filter(Boolean);
    return [v.notation, ...parts].join(' · ');
  }
  if ('angle' in v && 'gates' in v) return `${v.angle} angle · gates ${v.gates.join('/')}`;
  if ('system' in v && 'signs' in v) {
    if (!full) return `${v.system} · 1st house ${v.signs[0]}`;
    return `${v.system} · ${v.signs.map((sg, i) => `${ordinal(i + 1)} ${sg}${v.cusps?.[i] != null ? ` (${v.cusps[i]}°)` : ''}`).join(', ')}`;
  }
  if ('gate' in v && !('natalGate' in v)) {
    let s = v.line != null ? `${v.gate}.${v.line}` : `gate ${v.gate}`;
    if (full && v.center) s += ` · ${v.center} center`;
    if (full && v.longitude != null) s += ` · ${v.longitude}°`;
    return s;
  }
  if ('key' in v) {
    let s = v.line != null ? `${v.key}.${v.line}` : `key ${v.key}`;
    if (v.spectrum) s += ` · ${v.spectrum.shadow} · ${v.spectrum.gift} · ${v.spectrum.siddhi}`;
    if (full && v.sequence) s += ` · ${v.sequence}`;
    if (v.programmingPartner != null) s += ` · Programming Partner ${v.programmingPartner}`;
    if (v.codonRing?.name) s += ` · ${v.codonRing.name} (${v.codonRing.aminoAcid})`;
    return s;
  }
  if ('nakshatra' in v) {
    let s = `${v.sign}${v.westernName ? ` (${v.westernName})` : ''}`;
    if (full && v.degree != null) s += ` ${v.degree}°`;
    s += ` · ${v.nakshatra}`;
    if (v.pada != null) s += ` pada ${v.pada}`;
    if (full && v.nakshatraLord) s += ` (lord ${v.nakshatraLord})`;
    if (v.house != null) s += ` · house ${v.house}`;
    if (full && v.retrograde) s += ' · retrograde';
    if (full && v.navamsha) s += ` · ${navamshaText(v.navamsha)}`;
    return s;
  }
  if ('sign' in v) {
    let s = v.westernName ? `${v.sign} (${v.westernName})` : v.sign;
    if (v.degree != null) s += ` ${v.degree}°`;
    if (v.house != null) s += ` · house ${v.house}`;
    if (full && v.retrograde) s += ' · retrograde';
    if (full && v.navamsha) s += ` · ${navamshaText(v.navamsha)}`;
    return s;
  }
  if ('type' in v && (v.type === 'meridian' || v.type === 'curve')) {
    let s = v.type === 'meridian' ? `meridian at ${v.longitude}°` : 'curve';
    if (v.distanceDeg != null) s += ` · ${v.distanceDeg}° from the birth place`;
    if (v.bandDeg) s += ` · band ${v.bandDeg[0]}° to ${v.bandDeg[1]}°`;
    return s;
  }
  if ('transitGate' in v) return `gates ${v.gates.join('-')} · birth gate ${v.natalGate} + ${v.transitBody} in gate ${v.transitGate}`;
  return Object.entries(v).map(([k, x]) => `${k} ${formatValue(x, o)}`).join(' · ');
}

/** A fact's value cell, honest about uncertainty. */
export function formatFact(fact, o) {
  let s;
  const fv = (x) => formatValue(x, o);
  if (fact.value === null) {
    s = fact.alternatives?.length ? `one of: ${fact.alternatives.map(fv).join(' · ')}` : 'needs birth time';
  } else {
    s = fv(fact.value);
    if (fact.lord) s = `${fact.lord}${fact.start ? ` · ${fact.start} until ${fact.end}` : ' · dates need a closer birth time'}`;
    if (fact.alternatives?.length) s += ` (or: ${fact.alternatives.map(fv).join(' · ')})`;
    if (o?.full === true && fact.d9Uncertainty?.alternatives?.length) s += ` (D9 could also be: ${fact.d9Uncertainty.alternatives.join(', ')})`;
  }
  return s;
}

/** A Gene Keys position leads with its sphere name: "Life's Work · Personality Sun". */
export function factLabel(f) {
  const sphere = f.system === 'gk' ? GK_SPHERE_NAME_BY_ID[f.id] : null;
  return sphere ? `${sphere} · ${f.label}` : f.label;
}

function factTable(facts, o, certainty = 'exact') {
  if (!facts.length) return ['_Nothing can be stated here; see the notes above._', ''];
  const lines = ['| Fact | Value | Birth time | id |', '|---|---|---|---|'];
  for (const f of facts) lines.push(`| ${cell(factLabel(f))} | ${cell(formatFact(f, o))} | ${sensitivityWords(f.sensitivity, certainty)} | \`${f.id}\` |`);
  lines.push('');
  return lines;
}

/** Tropical aspects from `geometry.tropical.aspects` (detail=full), tightest first. */
function aspectLines(aspects) {
  if (!aspects?.length) return [];
  const lines = ['## Aspects (tropical)', '', '| Aspect | Orb | Phase |', '|---|---|---|'];
  for (const a of [...aspects].sort((x, y) => x.orbDeg - y.orbDeg)) {
    lines.push(`| ${cap(a.a)} ${a.aspect} ${cap(a.b)} | ${Number.isFinite(a.orbDeg) ? Math.round(a.orbDeg * 100) / 100 : a.orbDeg}° | ${typeof a.applying === 'boolean' ? (a.applying ? 'applying' : 'separating') : '—'} |`);
  }
  lines.push('');
  return lines;
}

/** Chapter dates at the chapter's own precision. */
export function formatChapterDates(c) {
  if (c.datePrecision === 'month') return `about ${monthOf(c.start)}${c.startOpen ? ' or earlier' : ''} to ${monthOf(c.end)}`;
  const peaks = c.peaks.length ? ` · ${c.peaks.length === 1 ? 'peak' : 'peaks'} ${c.peaks.join(', ')}` : '';
  const start = c.startOpen ? `on or before ${c.start}` : c.start;
  if (c.datePrecision === 'approx') return `${start} to ${c.end}${peaks} (give or take ${c.dateSpreadDays} days: the birth time is not exact)`;
  return `${start} to ${c.end}${peaks}`;
}

function chapterLines(c, editorial, heading = '###') {
  const entry = c.resolved.map((id) => editorial[id]).find((e) => e?.headline);
  const lead = c.lenses[0];
  const lines = [`${heading} ${entry ? entry.headline : lead.label}`, ''];
  let fact = lead.label;
  if (lead.orbDeg != null) fact += ` · ${lead.orbDeg}° from exact on ${lead.date}, ${lead.applying ? 'closing' : 'widening'}`;
  lines.push(`- Fact: ${fact}`);
  lines.push(`- Dates: ${formatChapterDates(c)}`);
  lines.push(`- Phase on the as-of date: ${c.phase} · score ${c.score} · cause \`${c.cause}\``);
  for (const l of c.lenses.slice(1)) lines.push(`- Same event in ${l.system === 'hd' ? 'Human Design' : l.system === 'vedic' ? 'Jyotish' : 'tropical'} notation (${l.date}): ${l.label}`);
  if (c.related.length) lines.push(`- Also from the same cause, as separate events: ${c.related.map((r) => `\`${r}\``).join(', ')}`);
  lines.push(`- id: \`${c.id}\``);
  if (!c.resolved.length) lines.push("- We haven't written about this yet.");
  lines.push('');
  return lines;
}

function rightNowLines(data, editorial) {
  const lines = ['## Right now', ''];
  const rn = data.rightNow;
  if (rn.chapterId) {
    const c = data.chapters.find((x) => x.id === rn.chapterId) ?? data.lead;
    if (c) lines.push(...chapterLines(c, editorial));
    else lines.push(`The lead chapter is \`${rn.chapterId}\` (on another page of this list).`, '');
  } else {
    lines.push('**Quiet Sky.** No slow planet is close to this chart on the as-of date.');
    lines.push(rn.next ? `Next: \`${rn.next.chapterId}\`, from ${rn.next.start}.` : `No next chapter starts by ${rn.scannedTo ?? 'the end of the scanned range'}, as far as this scan looked.`);
    if (rn.natalInsight) lines.push(`Lead natal insight: \`${rn.natalInsight}\`.`);
    lines.push('');
  }
  return lines;
}

/** `interpretations: true`: every hydrated entry, as original CC BY 4.0 reference notes. */
function interpretationLines(editorial, { labels = new Map(), skip = new Set() } = {}) {
  const entries = Object.values(editorial ?? {}).filter((e) => e.headline && !skip.has(e.id)).sort((a, b) => (a.id < b.id ? -1 : 1));
  const lines = ['## Grounded Tradition Notes & Interpretations', '', EDITORIAL_ATTRIBUTION.text, ''];
  if (!entries.length) return [...lines, '_No reference notes are published yet for these placements._', ''];
  for (const e of entries) {
    // Today's-sky notes share a hexagram's name; the heading says which kind of note it is.
    const head = /^daily\.gate\./.test(e.id) ? `Today's sky: ${e.headline}` : e.headline;
    lines.push(`### ${head}`, '', `_${TRADITION[e.tradition] ?? e.tradition} · \`${e.id}\` · ${e.license}_`, '');
    const applies = [...new Set((e.appliesTo ?? []).map((id) => labels.get(id)).filter(Boolean))];
    if (applies.length) {
      const more = applies.length - APPLIES_MAX;
      lines.push(`Applies to: ${applies.slice(0, APPLIES_MAX).join('; ')}${more > 0 ? `; and ${more} more` : ''}.`, '');
    }
    lines.push(e.tension, '');
    if (e.question) lines.push(`_${e.question}_`, '');
  }
  return lines;
}

function editorialLines(editorial) {
  const entries = Object.values(editorial).filter((e) => e.headline).sort((a, b) => (a.id < b.id ? -1 : 1));
  if (!entries.length) return [];
  const lines = ['## What the traditions say', ''];
  for (const e of entries) {
    lines.push(`**${e.headline}** (${TRADITION[e.tradition] ?? e.tradition} · \`${e.id}\` · ${e.license})`, '', e.tension, '');
    if (e.question) lines.push(`_${e.question}_`, '');
  }
  return lines;
}

function subjectLabel(subject, fallback) {
  return subject.name ?? fallback;
}

function birthLine(subject) {
  if (!subject.birth) return null;
  const b = subject.birth;
  const parts = [b.date, b.time ?? 'time not exact (see below)', `UTC${b.utcOffset >= 0 ? '+' : ''}${b.utcOffset}`];
  if (b.place) parts.push(b.place);
  if (b.lat != null) parts.push(`${b.lat}, ${b.lon}`);
  return `Born: ${parts.join(' · ')}`;
}

function uncertaintyLines(u, who) {
  const lines = [`## What is certain and what is not${who ? `: ${who}` : ''}`, ''];
  for (const n of u.notes) lines.push(`- ${n}`);
  const c = u.counts, certainty = certaintyOf(u);
  const left = `${c.omitted} ${c.omitted === 1 ? 'is' : 'are'} left out`;
  lines.push(certainty === 'exact'
    ? `- Facts: ${c.invariant} hold firmly, ${c.timeSensitive} ${c.timeSensitive === 1 ? 'sits' : 'sit'} near a boundary (±15m), ${left}.`
    : certainty === 'approximate'
      ? `- Facts: ${c.invariant} hold across the birth window, ${c.timeSensitive} ${c.timeSensitive === 1 ? 'varies' : 'vary'} within it (the other candidates are listed), ${left}.`
      : `- Facts: ${c.invariant} hold for the whole day, ${c.timeSensitive} ${c.timeSensitive === 1 ? 'varies' : 'vary'} with the time of day (every candidate is listed), ${left}.`, '');
  return lines;
}

function frameLine(frames) {
  const f = Array.isArray(frames) ? frames[0] : frames;
  return `Frames: Human Design and Gene Keys positions ${f.hd.label}; astrology ${f.tropical.label}; Jyotish ${f.vedic.label}, ${f.vedic.offsetDeg}° from tropical at birth.`;
}

function footer(e) {
  const p = e.provenance;
  return [
    '## Rules for reading this', '', ...(e.data.rules ?? []).map((r) => `- ${r}`), ...(e.data.rules ? [''] : []),
    '## How this was computed', '',
    `- ${p.engine} · ${p.ephemeris} · contract ${p.contract} · corpus ${p.corpus}`,
    `- Node: ${p.nodeType} · Design: ${p.designSolarArc}° of solar arc before birth · Houses: ${p.houseSystem ?? 'none (no birth place or time)'}`,
    `- ${frameLine(e.frames)}`,
    ...(e.attribution?.geneKeys ? [`- Gene Keys labels: ${e.attribution.geneKeys.text}`] : []),
    `- Envelope \`${e.id}\` · as of ${e.asOf} · generated ${e.generatedAt}`,
    `- JSON: ${e.links.json}`,
    ''
  ];
}

/**
 * Render an envelope as Markdown. Throws NeutralityError rather than render a leaking envelope.
 * @param {object} envelope  any kind
 * @param {object} [opts]
 *   detail           'full' writes every field of each fact (all houses, D9, aspects, Variable…)
 *   interpretations  true: end with `## Grounded Tradition Notes & Interpretations` from the
 *                    envelope's hydrated `editorial` (see withInterpretations) instead of the short notes
 */
export function renderMarkdown(envelope, opts = {}) {
  assertNeutral(envelope);
  const e = envelope, d = e.data;
  const full = opts?.detail === 'full';
  const fo = full ? { full: true } : undefined;
  const certainty = certaintyOf(e.uncertainty);
  const sens = (x) => sensitivityWords(x, certainty);
  const table = (facts) => factTable(facts, fo, certainty);
  const withNotes = Boolean(opts?.interpretations);
  const guide = [...readingGuideLines(e, withNotes), ...notationKeyLines(systemsShown(e), certainty)];
  const lines = [];
  if (e.kind === 'bond') {
    const [a, b] = e.subject;
    const na = subjectLabel(a, 'Person A'), nb = subjectLabel(b, 'Person B');
    lines.push(`# Bond: ${na} and ${nb} (${d.context})`, '', `As of ${e.asOf}.`, '');
    for (const [s, n] of [[a, na], [b, nb]]) { const bl = birthLine(s); if (bl) lines.push(`${n}. ${bl}`, ''); }
    lines.push(...guide);
    lines.push(...uncertaintyLines(e.uncertainty[0], na), ...uncertaintyLines(e.uncertainty[1], nb));
    lines.push('## Whose birth time limits what', '', ...d.limits.map((l) => `- ${l.note}`), '');
    const def = d.structure.definition;
    lines.push('## Structure', '');
    lines.push(def.id
      ? `- Centers defined together: ${def.definedTogether} of 9, ${def.open} open (\`${def.id}\`, ${sens(def.sensitivity)})${def.range ? `; ${def.range[0]} to ${def.range[1]} inside the birth-time window` : ''}`
      : `- Centers defined together: between ${def.range[0]} and ${def.range[1]} of 9; a birth time is needed to say which`);
    lines.push('');
    if (d.structure.channels.length) {
      lines.push('| Channel | Type | Held by | Birth time | id |', '|---|---|---|---|---|');
      for (const c of d.structure.channels) {
        const held = c.held === 'both' ? 'both' : c.held === 'a' ? na : nb;
        lines.push(`| ${c.gates.join('-')} | ${c.type}${c.alternatives ? ` (or: ${c.alternatives.join(', ')})` : ''} | ${cell(held)} | ${sens(c.sensitivity)} | \`${c.id}\` |`);
      }
      lines.push('');
    }
    if (d.structure.synastry.length) {
      lines.push('| Closest aspects between the two charts | Orb | Birth time | id |', '|---|---|---|---|');
      for (const s of d.structure.synastry) lines.push(`| ${cell(na)}'s ${s.a} ${s.aspect} ${cell(nb)}'s ${s.b} | ${s.orbDeg}°${s.orbIs ? ` (${s.orbIs})` : ''} | ${sens(s.sensitivity)} | \`${s.id}\` |`);
      lines.push('');
    }
    const gk = d.structure.geneKeys;
    lines.push(`- Gene Keys numbers in common: ${gk.sharedKeys.length ? gk.sharedKeys.map((k) => k.key).join(', ') : 'none'}`);
    lines.push(`- Programming Partner pairs: ${gk.partners.length ? gk.partners.map((p) => `${p.keyA}–${p.keyB}`).join(', ') : 'none'}`);
    lines.push(`- Shared Codon Rings: ${gk.sharedRings.length ? gk.sharedRings.map((r) => (r.name ? `${r.name} (${r.aminoAcid})` : r.aminoAcid)).join(', ') : 'none'}`);
    if (d.structure.vedic) {
      const v = d.structure.vedic;
      lines.push(`- Jyotish Moons: ${v.a.sign} (${v.a.nakshatra}) and ${v.b.sign} (${v.b.nakshatra}), ${v.signDistance} signs apart (${sens(v.sensitivity)})`);
    }
    lines.push('');
    if (d.snapshot) {
      lines.push('## Today', '', `- State: ${d.snapshot.state}`, `- ${na}: ${d.snapshot.a ? `\`${d.snapshot.a}\`` : 'Quiet Sky'}`, `- ${nb}: ${d.snapshot.b ? `\`${d.snapshot.b}\`` : 'Quiet Sky'}`, '');
    }
    if (d.timeline) {
      lines.push('## Overlaps', '');
      if (!d.timeline.overlaps.length) lines.push('_No two chapters overlap in this range._', '');
      else {
        lines.push('| From | To | Peak | Separate causes | Chapters |', '|---|---|---|---|---|');
        for (const o of d.timeline.overlaps) lines.push(`| ${o.start} | ${o.end} | ${o.peak} | ${o.distinctCauses} | \`${o.a}\` + \`${o.b}\` |`);
        lines.push('');
      }
    }
  } else {
    const name = subjectLabel(e.subject, 'This chart');
    const title = { profile: 'Birth chart', chart: SYSTEM_TITLE[d.system], chord: `One position, five notations: ${d.body}`, timing: 'Timing' }[e.kind];
    lines.push(`# ${title}: ${name}`, '', `As of ${e.asOf}.`, '');
    const bl = birthLine(e.subject);
    if (bl) lines.push(bl, '');
    lines.push(...guide);
    lines.push(...uncertaintyLines(e.uncertainty));

    if (e.kind === 'profile') {
      lines.push(...rightNowLines(d, e.editorial));
      if (d.profection) lines.push(...profectionLines(d.profection, full));
      if (d.dailySkyNote) lines.push(...dailySkyNoteLines(d.dailySkyNote, e.editorial));
      const rest = d.chapters.filter((c) => c.id !== d.rightNow.chapterId);
      if (rest.length) { lines.push('## Other chapters, by score', ''); for (const c of rest) lines.push(...chapterLines(c, e.editorial)); }
      for (const [system, facts] of Object.entries(d.systems)) {
        lines.push(`## ${SYSTEM_TITLE[system]}`, '', ...table(facts));
        if (system === 'tropical' && full) lines.push(...aspectLines(d.geometry?.tropical?.aspects));
        if (system === 'vedic') lines.push(...vedicD9Lines(facts));
      }
      if (full && d.era) lines.push('## Era (Vimshottari periods)', '', ...table([d.era.mahadasha, ...(d.era.antardasha ? [d.era.antardasha] : [])]));
      if (d.compare) {
        const cmpHd = d.compare.facts?.hd ?? d.compare.hd ?? [];
        const cmpGk = d.compare.facts?.gk ?? d.compare.gk ?? [];
        lines.push(
          `## Sidereal HD Comparison — Comparison frame: ${d.compare.frame.label} (sidereal, ${d.compare.frame.offsetDeg}° from tropical at birth)`,
          '',
          'This is a labelled sidereal comparison. The Human Design and Gene Keys sections above stay tropical.',
          '',
          '### Human Design (sidereal comparison)',
          '',
          ...table(cmpHd),
          '### Gene Keys (sidereal comparison)',
          '',
          ...table(cmpGk)
        );
      }
    } else if (e.kind === 'chart') {
      lines.push(`## ${SYSTEM_TITLE[d.system]}`, '', ...table(d.facts));
      if (full && d.system === 'tropical') lines.push(...aspectLines(d.geometry?.aspects));
      if (d.system === 'vedic') lines.push(...vedicD9Lines(d.facts));
      if (d.profection) lines.push(...profectionLines(d.profection, full));
      if (d.compare) lines.push(`## Comparison frame: ${d.compare.frame.label} (sidereal, ${d.compare.frame.offsetDeg}° from tropical at birth)`, '', 'This is a labelled comparison. The chart above stays tropical.', '', ...table(d.compare.facts));
    } else if (e.kind === 'chord') {
      lines.push('## One position, five notations', '');
      if (d.tropicalLongitude != null) lines.push(`Tropical longitude at birth: ${d.tropicalLongitude}°`, '');
      lines.push('| System | Value | Birth time | id |', '|---|---|---|---|');
      for (const n of d.notations) {
        for (const f of [n.fact, ...(n.also ?? [])]) {
          if (f) lines.push(`| ${SYSTEM_TITLE[n.system].split(' (')[0]}: ${cell(factLabel(f))} | ${cell(formatFact(f))} | ${sens(f.sensitivity)} | \`${f.id}\` |`);
        }
        if (!n.fact) lines.push(`| ${SYSTEM_TITLE[n.system].split(' (')[0]} | none: ${cell(n.note ?? 'nothing to show')} | | |`);
      }
      lines.push('', ...d.differs.map((s) => `- ${s}`), ...(d.differs.length ? [''] : []));
    } else {
      lines.push(`Range: ${d.range.from} to ${d.range.to}. Separate causes active on the as-of date: ${d.activeCauses.length ? d.activeCauses.map((c) => `\`${c}\``).join(', ') : 'none'}.`, '');
      lines.push(...rightNowLines(d, e.editorial));
      if (d.profection) lines.push(...profectionLines(d.profection, full));
      lines.push('## Era (Vimshottari periods)', '');
      if (d.era) lines.push(...table([d.era.mahadasha, ...(d.era.antardasha ? [d.era.antardasha] : [])]));
      else lines.push('_Left out; see the notes above._', '');
      lines.push(`## Chapters (${d.chapters.length} of ${e.page.total})`, '');
      for (const c of d.chapters) lines.push(...chapterLines(c, e.editorial));
      if (e.page.cursor) lines.push(`More: add \`cursor=${e.page.cursor}\`.`, '');
      if (d.dailySkyNote) lines.push(...dailySkyNoteLines(d.dailySkyNote, e.editorial));
      lines.push("## Today's Human Design sky (facts only)", '', ...table(d.weather));
      if (d.humanDesignSky) lines.push(...hdSkyLines(d.humanDesignSky));
      if (d.geneKeysPulse) lines.push(...gkPulseLines(d.geneKeysPulse, Boolean(e.attribution?.geneKeys)));
    }
  }
  // Today's-sky notes already print in full under "Today's sky note"; they are not repeated.
  const skyIds = new Set(['sun', 'moon'].map((k) => d.dailySkyNote?.[k]).filter((x) => x?.note && x.gate != null).map((x) => `daily.gate.${x.gate}`));
  lines.push(...(withNotes ? interpretationLines(e.editorial, { labels: ownerLabels(e), skip: skyIds }) : editorialLines(e.editorial)), ...footer(e));
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}

// ---------------------------------------------------------------------------------------------
// Prompt cards

export const CARD_TASKS = Object.freeze(['chapter', 'plate', 'chord', 'bond']);
/** Ceilings in tokens at 4 characters a token. */
export const CARD_TOKEN_LIMIT = Object.freeze({ chapter: 450, chord: 450, plate: 1100, bond: 1100 });
/**
 * Ceilings when the card carries its grounded tradition notes (`meanings`): a Human Design
 * plate points at up to ~20 hexagrams, one short note each. The facts part still fits the ceiling above.
 */
export const CARD_TOKEN_LIMIT_WITH_MEANINGS = Object.freeze({ chapter: 450, chord: 1300, plate: 5000, bond: 2600 });

const PLACES_CARD_LINES = 12;

const cardHead = (host) => [
  `You are helping me reflect on my own birth chart data from ${host}.`,
  'Rules: use only the values below; anything marked omitted is unknown; name the tradition for each',
  'reading; one sky event seen in several systems is one event; Gene Keys: labels only, no quoted text.',
  'This is reflection, not advice.'
].join('\n');
/**
 * A card that carries `meanings` (plate, chord and bond cards from a hydrated envelope) also
 * says not to add meanings from memory; it is held to CARD_TOKEN_LIMIT_WITH_MEANINGS. A chapter
 * card's `reading` is its note, or says "use the fact only", within the chapter budget.
 */
const cardHeadMeanings = (host) => cardHead(host).replace('This is reflection, not advice.', 'No meanings from memory: only the notes given. This is reflection, not advice.');
/** The credit, short enough for a card: it still names Rudd and genekeys.com. */
const CARD_GK_CREDIT = GK_CREDIT_SHORT;
const cardTip = (origin) => `Tip: connect Open Birth Chart to your AI once and skip the copying: ${origin}/connect`;

function yamlScalar(v) {
  if (v === null || v === undefined) return 'null';
  if (typeof v !== 'string') return String(v);
  return /^[A-Za-z0-9][A-Za-z0-9 ._/()°+-]*$/.test(v) && !/^(true|false|null|yes|no|~)$/i.test(v) && !/^[\d.+-]+$/.test(v) ? v : JSON.stringify(v);
}
/** Compact YAML for the simple trees a card embeds (maps, lists, scalars). */
export function toYaml(value, indent = 0) {
  const pad = '  '.repeat(indent);
  if (Array.isArray(value)) {
    if (!value.length) return `${pad}[]`;
    return value.map((v) => (v !== null && typeof v === 'object'
      ? `${pad}- ${toYaml(v, indent + 1).trimStart()}`
      : `${pad}- ${yamlScalar(v)}`)).join('\n');
  }
  if (value !== null && typeof value === 'object') {
    return Object.entries(value).filter(([, v]) => v !== undefined).map(([k, v]) => {
      if (v !== null && typeof v === 'object' && (Array.isArray(v) ? v.length : Object.keys(v).length)) return `${pad}${k}:\n${toYaml(v, indent + 1)}`;
      return `${pad}${k}: ${Array.isArray(v) ? '[]' : v !== null && typeof v === 'object' ? '{}' : yamlScalar(v)}`;
    }).join('\n');
  }
  return pad + yamlScalar(value);
}

const firstName = (subject, names, fallback) => (names === 'neutral' || !subject.name ? fallback : subject.name.split(/\s+/)[0]);
/** A card's mark for a fact that a birth-time change could move, in this chart's own terms. */
const CARD_MARK = Object.freeze({ exact: ' [near boundary]', approximate: ' [varies in window]', unknown: ' [varies by hour]' });
const cardMark = (sensitivity, certainty) => (sensitivity === 'timeSensitive' ? CARD_MARK[certainty] ?? CARD_MARK.unknown : '');
const factLine = (f, certainty) => `${formatFact(f)}${cardMark(f.sensitivity, certainty)}`;
/** On a card a Gene Keys position is its key, line and spectrum; partner and ring stay in the .md. */
const cardFactLine = (f, certainty) => {
  if (f.system !== 'gk' || !f.value) return factLine(f, certainty);
  const { programmingPartner, codonRing, ...value } = f.value;
  return factLine({ ...f, value }, certainty);
};

/**
 * The grounded notes a card carries: every hydrated tradition note that belongs to a
 * placement on the card (`ids`), once each, with the placements it is for. Empty when the envelope
 * was not hydrated (withInterpretations).
 */
function cardMeanings(e, ids, labelOf) {
  const want = new Set(ids);
  const out = [];
  for (const n of Object.values(e.editorial ?? {}).filter((x) => x?.headline && x.tension).sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const applies = (n.appliesTo ?? []).filter((id) => want.has(id));
    if (!applies.length) continue;
    out.push({
      note: `${n.headline} (${TRADITION[n.tradition] ?? n.tradition})`,
      for: [...new Set(applies.map(labelOf))].join('; '),
      text: n.tension
    });
  }
  return out;
}
const frameMap = (frames) => ({ hd: frames.hd.label, gk: frames.gk.label, tropical: frames.tropical.label, vedic: `${frames.vedic.label}, sidereal` });
function chapterFrames(frames, chapter) {
  const used = chapter ? new Set(chapter.lenses.map((l) => l.system)) : new Set(['tropical', 'vedic']);
  const parts = [];
  if (used.has('tropical') || used.has('hd') || used.has('gk') || !used.size) parts.push('Tropical');
  if (used.has('vedic')) parts.push(`Vedic ${frames.vedic.ayanamsa === 'lahiri' ? 'Lahiri' : frames.vedic.label} sidereal`);
  return parts.join('; ');
}

function chapterCard(e, chapterId) {
  const d = e.data;
  const id = chapterId ?? d.rightNow.chapterId ?? null;
  const out = { asOf: e.asOf };
  if (!id) {
    out.rightNow = 'Quiet Sky: no slow planet is close to this chart today';
    out.next = d.rightNow.next ? `${d.rightNow.next.chapterId} from ${d.rightNow.next.start}` : `none found by ${d.rightNow.scannedTo ?? 'the end of the scan'}`;
    if (d.rightNow.natalInsight) out.natalInsight = d.rightNow.natalInsight;
    return { body: out, chapter: null };
  }
  const c = d.chapters.find((x) => x.id === id) ?? (d.lead?.id === id ? d.lead : null);
  if (!c) throw new RangeError(`Chapter ${id} is not in this envelope`);
  const entry = c.resolved.map((r) => e.editorial[r]).find((x) => x?.headline);
  const lead = c.lenses[0];
  const otherNotations = c.lenses.slice(1).map((l) => l.label);
  out.chapter = {
    id: c.id,
    fact: lead.label + (lead.orbDeg != null ? `, ${lead.orbDeg}° from exact, ${lead.applying ? 'closing' : 'widening'}` : ''),
    dates: `${formatChapterDates(c)} (${c.phase})`
  };
  if (otherNotations.length) out.chapter.sameEvent = otherNotations.join('; ');
  if (c.related.length) out.chapter.separateEvents = c.related;
  out.chapter.reading = entry
    ? { tradition: TRADITION[entry.tradition] ?? entry.tradition, headline: entry.headline, tension: entry.tension, ...(entry.question ? { question: entry.question } : {}) }
    : 'not written yet; use the fact only';
  return { body: out, chapter: c };
}

/**
 * Build a prompt card. The returned text is exactly what is copied (the preview is the payload).
 * @param {object} envelope  chapter: a profile or timing envelope · plate: a chart envelope ·
 *                           chord: a chord envelope · bond: a bond envelope
 * @param {object} o
 *   task          'chapter' | 'plate' | 'chord' | 'bond'
 *   chapterId     chapter task: which chapter (default: Right Now)
 *   names         'first-name' (default) | 'neutral'
 *   includeBirth  default false: the card carries derived placements, not birth data
 */
export function renderPromptCard(envelope, { task, chapterId = null, names = 'first-name', includeBirth = false } = {}) {
  if (!CARD_TASKS.includes(task)) throw new RangeError(`task must be one of ${CARD_TASKS.join(', ')}`);
  assertNeutral(envelope);
  const e = envelope;
  const certainty = certaintyOf(e.uncertainty);
  const wantKind = { chapter: ['profile', 'timing'], plate: ['chart'], chord: ['chord'], bond: ['bond'] }[task];
  if (!wantKind.includes(e.kind)) throw new RangeError(`A ${task} card needs a ${wantKind.join(' or ')} envelope, got ${e.kind}`);

  let data, starter;
  if (task === 'bond') {
    const [a, b] = e.subject;
    let na = firstName(a, names, 'Person A'), nb = firstName(b, names, 'Person B');
    if (na === nb) { na = 'Person A'; nb = 'Person B'; }   // two people with one first name would be one key
    const s = e.data.structure;
    data = {
      people: [na, nb], context: e.data.context, asOf: e.asOf,
      centersDefinedTogether: s.definition.id ? `${s.definition.definedTogether} of 9` : `between ${s.definition.range[0]} and ${s.definition.range[1]} of 9`,
      channels: s.channels.map((c) => `${c.gates.join('-')} ${c.type}, held by ${c.held === 'both' ? 'both' : c.held === 'a' ? na : nb}${cardMark(c.sensitivity, certainty)}`),
      closestAspects: s.synastry.map((x) => `${na} ${x.a} ${x.aspect} ${nb} ${x.b}, ${x.orbDeg}°${cardMark(x.sensitivity, certainty)}`),
      keyNumbersInCommon: s.geneKeys.sharedKeys.map((k) => k.key),
      today: e.data.snapshot ? { state: e.data.snapshot.state, [na]: e.data.snapshot.a ?? 'Quiet Sky', [nb]: e.data.snapshot.b ?? 'Quiet Sky' } : 'not computed',
      uncertainty: { [na]: e.uncertainty[0].brief, [nb]: e.uncertainty[1].brief },
      note: 'There is no compatibility score. Do not produce one.'
    };
    // A Bond's notes are already scoped to this pair; each says what in the structure it is for.
    const forId = new Map();
    const tag = (id, label) => { if (id) forId.set(id, [...(forId.get(id) ?? []), label]); };
    for (const c of s.channels) { tag(c.id, `channel ${c.gates.join('-')}`); tag(c.editorialId, `channel ${c.gates.join('-')}`); }
    for (const x of s.synastry) tag(x.id, `${na} ${x.a} ${x.aspect} ${nb} ${x.b}`);
    for (const k of s.geneKeys.sharedKeys) tag(k.editorialId, `key ${k.key}, held by both`);
    tag(s.definition.id, 'centers defined together');
    const bondMeanings = Object.values(e.editorial ?? {}).filter((x) => x?.headline && x.tension).sort((x, y) => (x.id < y.id ? -1 : 1)).map((n) => {
      const what = [...new Set([n.id, ...(n.appliesTo ?? [])].flatMap((id) => forId.get(id) ?? []))];
      return { note: `${n.headline} (${TRADITION[n.tradition] ?? n.tradition})`, ...(what.length ? { for: what.join('; ') } : {}), text: n.tension };
    });
    if (bondMeanings.length) data.meanings = bondMeanings;
    starter = `Help me prepare for a conversation with ${nb}. Ask what's going on first.`;
  } else {
    if (task === 'chapter') {
      const built = chapterCard(e, chapterId);
      data = { ...built.body, frames: chapterFrames(e.frames, built.chapter) };
      starter = 'Help me work with this chapter. Ask me two questions before offering anything.';
    } else if (task === 'plate') {
      // Places has 40 lines; a card carries the nearest twelve and says so (the .md export has them all).
      // Distances from the birth place locate it, so they go only on a card that carries birth data.
      let shown = e.data.facts, note;
      const withPlace = includeBirth && !!e.subject.birth;
      if (e.data.system === 'places') {
        const total = shown.length;
        if (withPlace) shown = [...shown].sort((a, b) => (a.value.distanceDeg ?? Infinity) - (b.value.distanceDeg ?? Infinity) || (a.id < b.id ? -1 : 1));
        else shown = shown.map((f) => { if (!f.value || !('distanceDeg' in f.value)) return f; const { distanceDeg, ...value } = f.value; return { ...f, value }; });
        if (total > PLACES_CARD_LINES) {
          shown = shown.slice(0, PLACES_CARD_LINES);
          note = withPlace ? `the ${PLACES_CARD_LINES} lines nearest the birth place, of ${total}` : `the first ${PLACES_CARD_LINES} of ${total} lines`;
        }
      }
      const facts = {};
      const prefix = `natal.${e.data.system}.`;
      const keyOf = (id) => (id.startsWith(prefix) ? id.slice(prefix.length) : id);
      for (const f of shown) {
        facts[keyOf(f.id)] = f.system === 'gk' ? `${factLabel(f)}: ${cardFactLine(f, certainty)}` : factLine(f, certainty);
      }
      data = { system: SYSTEM_TITLE[e.data.system], frame: e.frames[e.data.system].label ?? 'n/a', facts };
      if (note) data.note = note;
      const meanings = cardMeanings(e, shown.map((f) => f.id), keyOf);
      if (meanings.length) data.meanings = meanings;
      starter = 'Walk me through this chart. Start with what stands out, in plain words.';
    } else {
      const notations = {};
      const shownFacts = [];
      const nameOf = (f) => `${(SYSTEM_TITLE[f.system] ?? f.system).split(' (')[0]} ${f.system === 'gk' ? (GK_SPHERE_NAME_BY_ID[f.id] ?? f.label) : f.label}`;
      for (const n of e.data.notations) {
        const list = n.fact ? [n.fact, ...(n.also ?? [])] : [];
        shownFacts.push(...list);
        notations[n.system] = n.fact ? list.map((f) => `${f.system === 'gk' ? (GK_SPHERE_NAME_BY_ID[f.id] ?? f.label) : f.label}: ${cardFactLine(f, certainty)}`) : `none: ${n.note ?? ''}`;
      }
      data = { body: e.data.body, tropicalLongitude: e.data.tropicalLongitude, notations, differs: e.data.differs, frames: frameMap(e.frames) };
      const byId = new Map(shownFacts.map((f) => [f.id, f]));
      const meanings = cardMeanings(e, [...byId.keys()], (id) => nameOf(byId.get(id)));
      if (meanings.length) data.meanings = meanings;
      starter = 'Show me this planet across the five systems and where they differ.';
    }
    data.uncertainty = e.uncertainty.brief;
    if (includeBirth && e.subject.birth) data.birth = e.subject.birth;
  }
  if (task === 'bond' && includeBirth && e.subject.every((s) => s.birth)) data.births = e.subject.map((s) => s.birth);

  const hasBirth = includeBirth && (Array.isArray(e.subject) ? e.subject.every((s) => s.birth) : !!e.subject.birth);
  // The site the card came from, as its links say.
  const origin = originOf(e) || ORIGIN;
  const host = origin.replace(/^[a-z]+:\/\//i, '');
  const parts = [data.meanings ? cardHeadMeanings(host) : cardHead(host), '', '<data>', toYaml(data), '</data>', '', starter, ''];
  if (hasBirth) parts.push(`Source: ${e.links.md}`);
  if (e.attribution?.geneKeys && /Gene Keys/.test(parts.join('\n'))) parts.push(CARD_GK_CREDIT);
  parts.push(cardTip(origin));
  return parts.join('\n') + '\n';
}
