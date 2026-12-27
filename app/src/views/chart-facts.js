/**
 * Opt-in editorial notes (built only when the user opens "Interpretation ▸") and the subtle
 * timing line. The per-system facts live in each system's detail panels, and the
 * Gene Keys positions table in systems/genekeys-facts.js.
 */

import { formatFact } from '@natal/contract';
import { el, formatIsoDateShort } from '../lib/dom.js';
import { joinHeadline, periodTitle, titleCase } from '../lib/human.js';
import { resolveEntry, traditionName } from '../lib/corpus.js';

// ---------------------------------------------------------------------------
// Opt-in Interpretation Notes (rendered ONLY when "Interpretation ▸" is opened)
// ---------------------------------------------------------------------------

const PRIMARY_TRADITION = Object.freeze({
  hd: 'human-design',
  tropical: 'western',
  vedic: 'vedic',
  places: 'western'
});

export function buildInterpretationNotes(system, env, { era = null } = {}) {
  const items = [];
  const facts = env.data?.facts || [];
  const seenEditorial = new Set();
  const primaryTradition = PRIMARY_TRADITION[system] || null;
  let usedPrimaryTradition = false;

  function makeInterpItem(label, editorialId) {
    if (!editorialId || seenEditorial.has(editorialId)) return null;
    seenEditorial.add(editorialId);
    const entry = env.editorial?.[editorialId]?.headline
      ? env.editorial[editorialId]
      : resolveEntry(editorialId).entry;
    if (!entry?.headline) return null;
    const isPrimary = Boolean(primaryTradition && entry.tradition === primaryTradition);
    if (isPrimary) usedPrimaryTradition = true;
    const showTradition = Boolean(entry.tradition && !isPrimary);
    const titleEl = el('strong', { className: 'serif' }, joinHeadline(label, entry.headline));
    return el('article', { className: 'interp-item' },
      el('div', { className: 'interp-head' },
        titleEl,
        showTradition ? el('span', { className: 'small muted hex-tradition' }, traditionName(entry.tradition)) : null
      ),
      el('p', { className: 'small' }, entry.tension),
      entry.question ? el('p', { className: 'interp-question' }, entry.question) : null
    );
  }

  function pushEntry(label, editorialId) {
    const node = makeInterpItem(label, editorialId);
    if (node) items.push(node);
  }

  // Strategy, Definition, channels, centers, the Midheaven, planets, the Lagna and grahas have
  // their notes in their own panels; the list keeps the notes read straight through.
  if (system === 'hd') {
    for (const id of ['natal.hd.type', 'natal.hd.authority', 'natal.hd.profile']) {
      const f = facts.find((x) => x.id === id);
      if (f?.editorialId) pushEntry(`${f.label}: ${formatFact(f)}`, f.editorialId);
    }
  } else if (system === 'tropical') {
    for (const id of ['natal.tropical.sun', 'natal.tropical.moon', 'natal.tropical.ascendant']) {
      const f = facts.find((x) => x.id === id);
      if (!f?.editorialId) continue;
      const sign = f.value?.sign;
      const label = sign
        ? (id === 'natal.tropical.ascendant' ? `${sign} ${f.label}` : `${f.label} in ${sign}`)
        : f.label;
      pushEntry(label, f.editorialId);
    }
  } else if (system === 'vedic') {
    const moon = facts.find((x) => x.id === 'natal.vedic.moon');
    if (moon?.editorialId) {
      pushEntry(moon.value?.nakshatra ? `Moon in ${moon.value.nakshatra}` : 'Moon Nakshatra', moon.editorialId);
    }
    if (era?.mahadasha?.id) pushEntry(periodTitle(era.mahadasha, 'Mahadasha'), era.mahadasha.id);
    if (era?.antardasha?.lord) pushEntry(periodTitle(era.antardasha, 'Antardasha'), `antardasha.${era.antardasha.lord}`);
  } else if (system === 'places') {
    const closest = [...facts]
      .filter((f) => f.editorialId)
      .sort((a, b) => (a.value?.distanceDeg ?? Infinity) - (b.value?.distanceDeg ?? Infinity))
      .slice(0, 5);
    for (const f of closest) {
      // AC and DC, as the map and its legend write them.
      pushEntry(String(f.label).replace(/\bASC\b/, 'AC').replace(/\bDSC\b/, 'DC'), f.editorialId);
    }
  } else if (system === 'gk') {
    const seenKeys = new Set();
    for (const f of facts) {
      const k = f.value?.key;
      if (k == null || seenKeys.has(k)) continue;
      seenKeys.add(k);
      const entry = resolveEntry(`hexagram.${k}`).entry;
      items.push(
        el('details', { className: 'hexagram-details' },
          el('summary', {},
            el('span', {}, `${f.value.sphereName || f.label} · Key ${f.value.key}${f.value.line != null ? `.${f.value.line}` : ''}${entry ? ` — ${entry.headline}` : ''}`),
            el('span', { className: 'small muted hex-tradition' }, 'I Ching')
          ),
          el('div', { className: 'hexagram-body' },
            entry
              ? [
                  entry.tension ? el('p', { className: 'serif' }, entry.tension) : null,
                  entry.question ? el('p', { className: 'hero-question' }, entry.question) : null
                ]
              : el('p', { className: 'small muted' }, `Hexagram ${k} structural position.`)
          )
        )
      );
    }
  }

  if (!items.length) {
    return el('p', { className: 'small muted' }, 'No optional editorial notes available for this chart yet.');
  }
  const sourceNote = usedPrimaryTradition
    ? el('p', { className: 'small muted interp-source-note' }, `Source tradition: ${traditionName(primaryTradition)} (CC BY 4.0)`)
    : null;
  return el('div', { className: 'interp-list' }, sourceNote, ...items);
}

/**
 * Format one subtle, factual timing line for the bottom opt-in strip.
 */
export function formatSubtleTimingLine(timingEnv, { system = 'hd', asOf, fullScan = false } = {}) {
  const era = timingEnv?.data?.era;
  if (system === 'vedic' && era?.mahadasha) {
    const mLord = titleCase(era.mahadasha.lord);
    const aLord = era.antardasha?.lord ? ` / ${titleCase(era.antardasha.lord)}` : '';
    const until = era.antardasha?.end
      ? ` until ${formatIsoDateShort(era.antardasha.end)}`
      : (era.mahadasha.end ? ` until ${formatIsoDateShort(era.mahadasha.end)}` : '');
    return `Dasha: ${mLord}${aLord}${until}`;
  }

  const rn = timingEnv?.data?.rightNow;
  const ch = rn?.chapterId ? (timingEnv.data.chapters || []).find((c) => c.id === rn.chapterId) : null;
  if (ch) {
    const lead = ch.lenses?.[0]?.label || ch.editorialId;
    const nextPeak = (ch.peaks || []).find((p) => p >= asOf) || ch.peaks?.[0];
    const peakTxt = nextPeak && ch.datePrecision !== 'month' ? ` · exact ${formatIsoDateShort(nextPeak)}` : '';
    return `Active transit: ${lead}${peakTxt}`;
  }

  if (rn?.next?.start) {
    return `Quiet sky today · next chapter ${formatIsoDateShort(rn.next.start)}`;
  }
  // A full scan that found nothing says how far it looked; a quick scan just says quiet.
  if (fullScan && rn?.scannedTo) {
    return `Quiet sky today · no slow-planet chapter before ${formatIsoDateShort(rn.scannedTo)}`;
  }
  return 'Quiet sky today';
}
