/**
 * Gene Keys labels for the app: sphere and sequence names, the Shadow · Gift · Siddhi spectrum
 * labels, Programming Partner and Codon Ring names, and the credit line that goes with them.
 *
 * Policy: the standard Gene Keys chart terms and Richard Rudd's 3-word spectrum
 * labels may show as labels, always with a link to genekeys.com. Every sentence around them is our
 * own, and label words are never woven into a sentence. GENE_KEY_DESCRIPTIONS is never imported.
 *
 * Facts from the contract carry these fields already; the helpers here fill them in when a fact's
 * value is null (birth time unknown, only a stable key) or when all we have is a key number.
 */

import {
  spectrumOf, ringNameOf, GK_CREDIT_SHORT, GK_SOURCES, GK_SPHERE_NAMES, GK_SEQUENCE_OF, BODY_NAME
} from '@natal/contract';
import { CODON_RINGS, PROGRAMMING_PARTNERS } from 'natalengine';
import { el } from './dom.js';

export const GK_URL = 'https://genekeys.com';

/** Codon ring of a key 1–64: { id, name, aminoAcid, gates } or null. */
const RING_BY_KEY = new Map();
for (const ring of Object.values(CODON_RINGS || {})) {
  if (!ring?.id || !Array.isArray(ring.gates)) continue;
  for (const g of ring.gates) RING_BY_KEY.set(Number(g), ring);
}

export function ringOfKey(key) {
  const ring = RING_BY_KEY.get(Number(key));
  return ring ? { id: ring.id, name: ringNameOf(ring.id), aminoAcid: ring.aminoAcid, gates: [...ring.gates] } : null;
}

/** A codon ring by id: { id, name, aminoAcid, gates } or null. */
export function ringById(ringId) {
  const ring = CODON_RINGS?.[ringId];
  return ring ? { id: ring.id, name: ringNameOf(ring.id), aminoAcid: ring.aminoAcid, gates: [...ring.gates] } : null;
}

/** "Ring of Fire · Lysine" (or just the amino acid when the name is missing). */
export function ringLabel(ring) {
  if (!ring) return '—';
  return ring.name ? `${ring.name} · ${ring.aminoAcid}` : ring.aminoAcid;
}

export function partnerOfKey(key) {
  const p = PROGRAMMING_PARTNERS?.[String(key)] ?? PROGRAMMING_PARTNERS?.[Number(key)];
  return p != null ? Number(p) : null;
}

export function spectrumOfKey(key) {
  return key != null ? spectrumOf(Number(key)) : null;
}

/** "Entropy · Freshness · Beauty" */
export function triadText(spectrum) {
  return spectrum ? `${spectrum.shadow} · ${spectrum.gift} · ${spectrum.siddhi}` : '';
}

export const sphereName = (camel) => GK_SPHERE_NAMES[camel] || camel;
export const sequenceOf = (camel) => GK_SEQUENCE_OF[camel] || '';

/** "Personality Sun" */
export function sourceLabel(camel) {
  const [side, body] = GK_SOURCES[camel] || ['', ''];
  return `${side === 'design' ? 'Design' : 'Personality'} ${BODY_NAME[body] || body}`;
}

/** The key a fact settles on: value.key, else the stable key, else null. */
export const keyOfFact = (f) => f?.value?.key ?? f?.stable?.key ?? null;

/** Labels for one sphere fact, filled in from the key when the fact's value is null. */
export function sphereLabels(f) {
  const key = keyOfFact(f);
  const v = f?.value || null;
  return {
    key,
    line: v?.line ?? null,
    spectrum: v?.spectrum ?? spectrumOfKey(key),
    partner: v?.programmingPartner ?? (key != null ? partnerOfKey(key) : null),
    ring: v?.codonRing ?? (key != null ? ringOfKey(key) : null)
  };
}

/**
 * The three spectrum labels as an inline triad: three spans joined by a middle dot.
 * Text reads "Entropy · Freshness · Beauty".
 */
export function triadNode(spectrum, className = '') {
  if (!spectrum) return el('span', { className: `gk-triad gk-triad-empty ${className}`.trim() }, '—');
  return el('span', {
    className: `gk-triad ${className}`.trim(),
    dataset: { role: 'gk-triad' },
    'aria-label': `Shadow ${spectrum.shadow}, Gift ${spectrum.gift}, Siddhi ${spectrum.siddhi}`
  },
    el('span', { className: 'gk-tri gk-tri-shadow' }, spectrum.shadow),
    el('span', { className: 'gk-tri-sep', 'aria-hidden': 'true' }, ' · '),
    el('span', { className: 'gk-tri gk-tri-gift' }, spectrum.gift),
    el('span', { className: 'gk-tri-sep', 'aria-hidden': 'true' }, ' · '),
    el('span', { className: 'gk-tri gk-tri-siddhi' }, spectrum.siddhi)
  );
}

/** Shadow → Gift → Siddhi as three labelled pills. */
export function spectrumStrip(spectrum) {
  if (!spectrum) return null;
  const pill = (cls, name, word) => el('div', { className: `gk-pill gk-pill-${cls}` },
    el('span', { className: 'gk-pill-name' }, name),
    el('span', { className: 'gk-pill-word' }, word)
  );
  const arrow = () => el('span', { className: 'gk-pill-arrow', 'aria-hidden': 'true' }, '→');
  return el('div', { className: 'gk-spectrum-strip', dataset: { role: 'gk-spectrum' }, role: 'group', 'aria-label': 'Shadow, Gift and Siddhi labels' },
    pill('shadow', 'Shadow', spectrum.shadow), arrow(),
    pill('gift', 'Gift', spectrum.gift), arrow(),
    pill('siddhi', 'Siddhi', spectrum.siddhi)
  );
}

/**
 * The credit line. Its visible link text is GK_CREDIT_SHORT, which names Richard Rudd and
 * genekeys.com, as the IP wall requires wherever labels show.
 */
export function gkCredit(className = 'gk-credit') {
  return el('p', { className, dataset: { role: 'gk-credit' } },
    el('a', { href: GK_URL, target: '_blank', rel: 'noopener noreferrer', dataset: { native: 'true' } }, GK_CREDIT_SHORT),
    ' · All other writing here is our own.'
  );
}
