/**
 * Gene Keys detail panel (`app/src/lib/details/genekeys-details.js`).
 *
 * Registers `registerDetailRenderer('gk', renderGeneKeysDetail)` covering:
 * - `sphere:<slug>` (all 11 spheres): sphere name, sequence badge, planet source, Key.Line,
 *   Shadow → Gift → Siddhi pills, Programming Partner and Codon Ring chips, our own framing
 * - `pathway:<aSlug>--<bSlug>` (pathways and spokes)
 * - `codon:<ringId>` (the 21 Codon Rings, by name and amino acid)
 * - `hexagram:<1..64>` (any of the 64 keys)
 *
 * Gene Keys terms and spectrum labels show as labels, with the genekeys.com credit on every panel.
 * Every sentence here is our own; label words are never woven into one. GENE_KEY_DESCRIPTIONS is
 * never imported. `editorialIds: ['hexagram.' + key]` hydrates our own I Ching notes lazily.
 */

import { LINE_NAMES } from 'natalengine';
import { GK_SOURCES, GK_SEQUENCES, seg } from '@natal/contract';
import { el } from '../dom.js';
import { registerDetailRenderer } from '../detail-renderers.js';
import {
  dpSection,
  dpText,
  dpKeynote,
  dpCallout,
  dpFacts,
  dpChips,
  dpRow,
  dpLink,
  dpCard,
  dpTags,
  dpBadge,
  threadSection
} from '../detail-panel.js';
import {
  sphereLabels, sphereName, sequenceOf, sourceLabel, spectrumOfKey, partnerOfKey, ringOfKey, ringById,
  ringLabel, triadText, spectrumStrip, gkCredit, keyOfFact
} from '../gk-labels.js';

// Concise structural Line 1–6 keynotes (lightweight, IP-clean, < 1 KB — keeps cold bundle lean).
const LINE_STRUCTURE = Object.freeze({
  1: {
    keynote: 'Foundation & inquiry',
    summary: 'Builds stability from the ground up through direct study, careful observation, and a solid private footing before acting.'
  },
  2: {
    keynote: 'Natural ease & solitude',
    summary: 'Carries an innate rhythm that surfaces most clearly in unhurried space and responds best when called out rather than forced.'
  },
  3: {
    keynote: 'Trial, adaptation & discovery',
    summary: 'Learns through hands-on experiment, bumps, and course corrections; what endures has been tested in lived reality.'
  },
  4: {
    keynote: 'Connection & trusted circle',
    summary: 'Moves outward through established relationships, steady friendship, and shared context rather than cold outreach.'
  },
  5: {
    keynote: 'Practical reach & projection',
    summary: 'Often looked to for workable answers in wider circles; clarity about what you can and cannot carry keeps expectations honest.'
  },
  6: {
    keynote: 'Long arc & lived example',
    summary: 'Matures across distinct life stages from early testing into seasoned perspective that teaches quietly through example.'
  }
});

// ---------------------------------------------------------------------------
// Classical I Ching 8 Trigrams & Verified King Wen 1..64 Binary Structure
// ---------------------------------------------------------------------------

const TRIGRAMS = Object.freeze({
  7: { name: 'Heaven', symbol: '☰', image: 'sky · creative movement' },
  0: { name: 'Earth', symbol: '☷', image: 'earth · open receptivity' },
  1: { name: 'Thunder', symbol: '☳', image: 'thunder · initiating impulse' },
  2: { name: 'Water', symbol: '☵', image: 'water · depth and flow' },
  4: { name: 'Mountain', symbol: '☶', image: 'mountain · stillness and boundary' },
  6: { name: 'Wind', symbol: '☴', image: 'wind · steady permeation' },
  5: { name: 'Fire', symbol: '☲', image: 'fire · light and clarity' },
  3: { name: 'Lake', symbol: '☱', image: 'lake · openness and exchange' }
});

const H = 7, E = 0, T = 1, W = 2, M = 4, N = 6, F = 5, L = 3;
// [upperTrigram, lowerTrigram] in classical King Wen order (1..64).
const KING_WEN_TRIGRAMS = Object.freeze([
  null,
  [H, H], [E, E], [W, T], [M, W], [W, H], [H, W], [E, W], [W, E],
  [N, H], [H, L], [E, H], [H, E], [H, F], [F, H], [E, M], [T, E],
  [L, T], [M, N], [E, L], [N, E], [F, T], [M, F], [M, E], [E, T],
  [H, T], [M, H], [M, T], [L, N], [W, W], [F, F], [L, M], [T, N],
  [H, M], [T, H], [F, E], [E, F], [N, F], [F, L], [W, M], [T, W],
  [M, L], [N, T], [L, H], [H, N], [L, E], [E, N], [L, W], [W, N],
  [L, F], [F, N], [T, T], [M, M], [N, M], [T, L], [T, F], [F, M],
  [N, N], [L, L], [N, W], [W, L], [N, L], [T, M], [W, F], [F, W]
]);

export function hexagramUnicode(key) {
  const n = Number(key);
  if (!Number.isInteger(n) || n < 1 || n > 64) return '';
  return String.fromCodePoint(0x4dc0 + n - 1);
}

export function hexagramTrigrams(key) {
  const n = Number(key);
  const pair = Number.isInteger(n) && n >= 1 && n <= 64 ? KING_WEN_TRIGRAMS[n] : null;
  if (!pair) return null;
  return {
    upper: TRIGRAMS[pair[0]],
    lower: TRIGRAMS[pair[1]]
  };
}

// ---------------------------------------------------------------------------
// 11-Sphere Structural Geometry & Neutral Role Descriptions
// ---------------------------------------------------------------------------

const SPHERE_ORDER = Object.freeze(GK_SEQUENCES.flatMap((q) => q.spheres));

const SLUG_TO_CAMEL = Object.freeze(
  Object.fromEntries(SPHERE_ORDER.map((s) => [seg(s), s]))
);

// Where each sphere sits and what it is read from, in our own words. `framing` is a short prompt
// for reflection, also ours; no Gene Keys text is quoted or paraphrased.
const SPHERE_META = Object.freeze({
  lifeWork: {
    positionNote: 'Top of the figure, read from the Personality Sun at the birth moment.',
    roleSummary: 'Where your outward work and the theme others notice first come into view.',
    framing: 'Where does your effort feel most like you, and where does it feel borrowed?'
  },
  evolution: {
    positionNote: 'Right of the figure, read from the Personality Earth, opposite the Sun.',
    roleSummary: 'The steady counterweight to your outward work: the friction that keeps it grounded.',
    framing: 'Which recurring difficulty has taught you the most about yourself?'
  },
  radiance: {
    positionNote: 'Left of the figure, read from the Design Sun, about 88° of solar arc before birth.',
    roleSummary: 'Your physical vitality and presence, and what keeps your energy clear.',
    framing: 'What restores your energy, and what quietly drains it?'
  },
  purpose: {
    positionNote: 'Bottom of the figure, read from the Design Earth. It closes the first group and opens the second.',
    roleSummary: 'How your inner stability settles into daily rhythm and links your work to your relationships.',
    framing: 'What steadies you on an ordinary day?'
  },
  attraction: {
    positionNote: 'Lower centre, read from the Design Moon, about 88° of solar arc before birth.',
    roleSummary: 'The tone you draw into close relationships and the patterns that repeat there. The Moon moves fast, so this position depends on an accurate birth time.',
    framing: 'What kind of person or situation keeps finding its way to you?'
  },
  iq: {
    positionNote: 'Lower left of the inner circuit, read from Personality Venus.',
    roleSummary: 'How your mind frames values and relationship habits, often formed in adolescence.',
    framing: 'Which belief about relationships did you pick up early and never check?'
  },
  eq: {
    positionNote: 'Lower right of the inner circuit, read from Personality Mars.',
    roleSummary: 'How feeling moves through you in close contact: reactions, defences and repair.',
    framing: 'When you feel cornered, what do you do first?'
  },
  sq: {
    positionNote: 'Centre of the figure, read from Design Venus.',
    roleSummary: 'The heart of the inner circuit: early imprints of warmth and openness.',
    framing: 'When do you feel most at ease letting someone in?'
  },
  vocation: {
    positionNote: 'Upper left, read from Design Mars. It ends the second group and starts the third.',
    roleSummary: 'Links your instinctive drive and skill to the effort you give a wider circle.',
    framing: 'What would you keep doing even if no one paid you for it?'
  },
  culture: {
    positionNote: 'Upper right, read from Design Jupiter.',
    roleSummary: 'The kind of group, scale and setting where your work flows best.',
    framing: 'In which groups do you do your best work, and why there?'
  },
  pearl: {
    positionNote: 'Upper centre, joined by spokes to the Personality Sun, Design Mars and Design Jupiter; read from Personality Jupiter.',
    roleSummary: 'How generosity, simplicity and wider service come back into daily life.',
    framing: 'What does enough look like for you?'
  }
});

const DEFAULT_PATHWAYS = Object.freeze([
  ['lifeWork', 'evolution', 'Activation Sequence', 'Bridges Personality Sun and Personality Earth — the 180° solar polarity between outward expression and grounding counterbalance.'],
  ['evolution', 'radiance', 'Activation Sequence', 'Bridges Personality Earth to Design Sun — linking conscious challenge with unconscious vitality.'],
  ['radiance', 'purpose', 'Activation Sequence', 'Bridges Design Sun and Design Earth — the unconscious 180° solar polarity anchoring physical stability.'],
  ['purpose', 'attraction', 'Venus Sequence', 'Connects Design Earth to Design Moon — moving from foundational stability into relational magnetism.'],
  ['attraction', 'iq', 'Venus Sequence', 'Connects Design Moon to Personality Venus — linking relational pull with mental patterns and values.'],
  ['iq', 'eq', 'Venus Sequence', 'Connects Personality Venus and Personality Mars — balancing mental framing with emotional motion.'],
  ['eq', 'sq', 'Venus Sequence', 'Connects Personality Mars to Design Venus — softening reactive momentum toward open emotional steadiness.'],
  ['sq', 'vocation', 'Venus Sequence', 'Connects Design Venus to Design Mars — turning inner openness into practical drive and contribution.'],
  ['vocation', 'culture', 'Pearl Sequence', 'Connects Design Mars to Design Jupiter — expanding individual effort into shared group work.'],
  ['culture', 'lifeWork', 'Pearl Sequence', 'Connects Design Jupiter back to Personality Sun — aligning group context with outward expression.'],
  ['lifeWork', 'vocation', 'Pearl Sequence', 'Connects Personality Sun and Design Mars — pairing visible expression with instinctive drive.']
]);

const DEFAULT_SPOKES = Object.freeze([
  ['pearl', 'lifeWork', 'Pearl spoke', 'Links Personality Jupiter to Personality Sun — bringing broad perspective into your primary outward expression.'],
  ['pearl', 'vocation', 'Pearl spoke', 'Links Personality Jupiter to Design Mars — aligning practical contribution with wider service.'],
  ['pearl', 'culture', 'Pearl spoke', 'Links Personality Jupiter to Design Jupiter — pairing conscious and unconscious expansion in shared work.']
]);

const ALL_EDGES = Object.freeze([...DEFAULT_PATHWAYS, ...DEFAULT_SPOKES]);

function resolveSphereCamel(raw) {
  const s = String(raw || '').trim();
  if (SPHERE_META[s]) return s;
  const slug = s.toLowerCase();
  return SLUG_TO_CAMEL[slug] || null;
}

function factForSphere(chartEnv, camel) {
  const id = `natal.gk.${seg(camel)}`;
  return (chartEnv?.data?.facts || []).find((f) => f.id === id) || null;
}

function formatKeyLine(fact) {
  if (!fact) return '—';
  if (fact.value?.key != null) {
    return fact.value.line != null ? `${fact.value.key}.${fact.value.line}` : `${fact.value.key}`;
  }
  if (fact.stable?.key != null) return `${fact.stable.key}*`;
  return 'Needs birth time';
}

function spheresHoldingKey(chartEnv, keyNum) {
  const target = Number(keyNum);
  const out = [];
  for (const camel of SPHERE_ORDER) {
    const f = factForSphere(chartEnv, camel);
    if (Number(keyOfFact(f)) === target) {
      out.push({ camel, slug: seg(camel), label: sphereName(camel), fact: f });
    }
  }
  return out;
}

function spheresInCodonRing(chartEnv, ring) {
  const gateSet = new Set((ring?.gates || []).map(Number));
  const out = [];
  for (const camel of SPHERE_ORDER) {
    const f = factForSphere(chartEnv, camel);
    const k = keyOfFact(f);
    if (k != null && gateSet.has(Number(k))) {
      out.push({ camel, slug: seg(camel), label: sphereName(camel), key: Number(k), line: f?.value?.line ?? null, fact: f });
    }
  }
  return out;
}

function attributionNote() {
  return gkCredit('dp-note gk-dp-credit');
}

/** Programming Partner and Codon Ring as clickable chips (open that key / that ring). */
function partnerAndRingFacts(partner, ring, { partnerSub = null } = {}) {
  const items = [];
  if (partner != null) {
    items.push({
      label: 'Programming Partner',
      value: `${hexagramUnicode(partner)} Key ${partner}`,
      sub: partnerSub || triadText(spectrumOfKey(partner)) || null,
      detail: `hexagram:${partner}`
    });
  }
  if (ring) {
    items.push({
      label: 'Codon Ring',
      value: ring.name || ring.aminoAcid,
      sub: ring.name ? ring.aminoAcid : `${ring.gates.length} keys`,
      detail: `codon:${ring.id}`
    });
  }
  return items.length ? dpFacts(items) : null;
}

/** How to read the three labels: our own words, no label word inside a sentence. */
const SPECTRUM_READING = 'Read the three words left to right as one range: how this theme can tighten under pressure, how it opens with care and attention, and how it looks at its widest. They are labels to sit with, not a verdict.';

function buildHexagramHero(key) {
  const glyphChar = hexagramUnicode(key);
  const tri = hexagramTrigrams(key);
  if (!glyphChar || !tri) return null;
  return el('div', { className: 'dp-hex-hero' },
    el('div', { className: 'dp-hex-glyph', 'aria-hidden': 'true' }, glyphChar),
    el('div', { className: 'dp-hex-meta' },
      el('div', { className: 'dp-hex-title' }, `Gene Keys · Key ${key}`),
      el('div', { className: 'dp-trigram-row' },
        `I Ching · ${tri.upper.name} over ${tri.lower.name}`
      ),
      el('div', { className: 'dp-trigram-row' },
        `${tri.upper.symbol} ${tri.upper.name} (${tri.upper.image}) · ${tri.lower.symbol} ${tri.lower.name} (${tri.lower.image})`
      )
    )
  );
}

function renderSphereDetail(id, ctx) {
  const camel = resolveSphereCamel(id);
  if (!camel) return null;
  const chartEnv = ctx?.chartEnv;
  const slug = seg(camel);
  const f = factForSphere(chartEnv, camel);
  const meta = SPHERE_META[camel];
  const [side] = GK_SOURCES[camel] || ['personality'];
  const name = sphereName(camel);
  const { key, line, spectrum, partner, ring } = sphereLabels(f);
  const keyLineStr = key != null ? (line != null ? `Key ${key}.${line}` : `Key ${key}`) : 'Needs birth time';
  const isTs = f?.sensitivity === 'timeSensitive' || (f?.value == null && key != null);

  const badges = [dpBadge(sequenceOf(camel))];
  if (camel === 'vocation') badges.push(dpBadge('Also the Venus Core'));
  badges.push(dpBadge(side === 'design' ? 'Design · ~88° before birth' : 'Personality · birth moment'));
  if (isTs) badges.push(dpBadge(chartEnv?.uncertainty?.birthTime?.certainty === 'exact' ? 'Near a boundary' : 'Time-sensitive', 'uncertain'));

  const sections = [
    dpTags(...badges),
    el('div', { className: 'gk-dp-source', dataset: { role: 'gk-source' } },
      el('span', { className: 'gk-dp-source-label' }, 'Read from'),
      el('strong', {}, sourceLabel(camel))
    )
  ];

  if (spectrum) {
    sections.push(spectrumStrip(spectrum));
  }
  sections.push(dpKeynote(meta.roleSummary));
  sections.push(dpText(meta.positionNote));

  if (isTs) {
    const alts = (f?.alternatives || [])
      .map((a) => (a?.key != null ? (a.line != null ? `${a.key}.${a.line}` : String(a.key)) : null))
      .filter(Boolean);
    const altNote = alts.length
      ? `Varies inside your birth-time window. Other candidates in this window: ${[...new Set(alts)].join(', ')}.`
      : 'This position varies with birth time because its planet moves fast enough to change key or line across the day.';
    sections.push(dpCallout(altNote, { uncertain: true }));
  } else if (key == null) {
    sections.push(dpCallout('Left out because placing the Moon reliably needs an exact or narrow birth time.', { uncertain: true }));
  }

  if (key != null) {
    const partnerSpheres = partner != null ? spheresHoldingKey(chartEnv, partner) : [];
    const facts = partnerAndRingFacts(partner, ring, {
      partnerSub: partnerSpheres.length ? `Also your ${partnerSpheres.map((sp) => sp.label).join(', ')}` : null
    });
    if (facts) sections.push(facts);

    sections.push(dpSection('To reflect on',
      dpText(meta.framing, 'dp-text gk-dp-framing'),
      spectrum ? dpText(SPECTRUM_READING, 'dp-soft') : null
    ));

    const hero = buildHexagramHero(key);
    if (hero) sections.push(hero);

    if (line != null && line >= 1 && line <= 6) {
      const lineName = LINE_NAMES?.[String(line)] || `Line ${line}`;
      const lineInfo = LINE_STRUCTURE[line];
      const bodyNodes = [];
      if (lineInfo?.keynote) bodyNodes.push(dpKeynote(lineInfo.keynote));
      if (lineInfo?.summary) bodyNodes.push(dpText(lineInfo.summary));
      sections.push(
        dpSection(`Line ${line} · ${lineName}`,
          dpCard(`Key ${key}.${line} — ${lineName}`, bodyNodes, { meta: `Line ${line} of 6` })
        )
      );
    }

    if (partnerSpheres.length) {
      sections.push(
        dpSection('Programming Partner in your chart',
          dpChips(...partnerSpheres.map((sp) => dpLink('sphere', sp.slug, sp.label, {
            sub: formatKeyLine(sp.fact),
            active: true
          })))
        )
      );
    }
  }

  const touching = ALL_EDGES.filter(([a, b]) => a === camel || b === camel);
  if (touching.length) {
    sections.push(
      dpSection('Connected pathways',
        dpChips(...touching.map(([a, b]) => {
          const other = a === camel ? b : a;
          const otherFact = factForSphere(chartEnv, other);
          const pid = `${seg(a)}--${seg(b)}`;
          return dpLink('pathway', pid, `↔ ${sphereName(other)}`, { sub: formatKeyLine(otherFact) });
        }))
      )
    );
  }

  sections.push(threadSection(ctx?.thread?.({ scope: 'gk', kind: 'sphere', id: slug })));
  sections.push(attributionNote());

  return {
    label: `Gene Keys · ${sequenceOf(camel)}`,
    title: `${name} · ${keyLineStr}`,
    pin: { kind: 'sphere', id: slug, factId: `natal.gk.${slug}`, key },
    editorialIds: key != null ? [`hexagram.${key}`] : [],
    sections
  };
}

function renderPathwayDetail(id, ctx) {
  const chartEnv = ctx?.chartEnv;
  const raw = String(id || '').trim();
  let parts = raw.split('--');
  if (parts.length !== 2) {
    // Support legacy single-dash pathway ids by matching known edges
    for (const [a, b] of ALL_EDGES) {
      const s1 = `${seg(a)}-${seg(b)}`;
      const s2 = `${seg(b)}-${seg(a)}`;
      const c1 = `${a}-${b}`;
      const c2 = `${b}-${a}`;
      if (raw === s1 || raw === s2 || raw === c1 || raw === c2) {
        parts = [seg(a), seg(b)];
        break;
      }
    }
  }
  if (parts.length !== 2) return null;
  const aCamel = resolveSphereCamel(parts[0]);
  const bCamel = resolveSphereCamel(parts[1]);
  if (!aCamel || !bCamel) return null;

  const edge = ALL_EDGES.find(([x, y]) => (x === aCamel && y === bCamel) || (x === bCamel && y === aCamel));
  const groupLabel = edge ? edge[2] : 'Pathway';
  const meaning = edge
    ? edge[3]
    : `Pathway linking ${sourceLabel(aCamel)} and ${sourceLabel(bCamel)}.`;

  const fa = factForSphere(chartEnv, aCamel);
  const fb = factForSphere(chartEnv, bCamel);
  const aSlug = seg(aCamel);
  const bSlug = seg(bCamel);
  const moonDerived = GK_SOURCES[aCamel]?.[1] === 'moon' || GK_SOURCES[bCamel]?.[1] === 'moon';
  const ts = fa?.sensitivity === 'timeSensitive' || fb?.sensitivity === 'timeSensitive';

  const sections = [
    dpTags(
      dpBadge(groupLabel),
      ...(ts || moonDerived ? [dpBadge('Birth-time sensitive', 'uncertain')] : [])
    ),
    dpKeynote(meaning)
  ];

  if (moonDerived || ts) {
    sections.push(dpCallout(
      'One or both ends of this pathway depend on a fast-moving placement (such as the Design Moon), so its key or line can shift across an approximate or unknown birth-time window.',
      { uncertain: true }
    ));
  }

  sections.push(
    dpSection('Connected spheres',
      dpChips(
        dpLink('sphere', aSlug, sphereName(aCamel), { sub: formatKeyLine(fa), active: true }),
        dpLink('sphere', bSlug, sphereName(bCamel), { sub: formatKeyLine(fb), active: true })
      )
    )
  );

  const aKey = keyOfFact(fa);
  const bKey = keyOfFact(fb);
  if (aKey != null || bKey != null) {
    const keyChips = [];
    if (aKey != null) keyChips.push(dpLink('hexagram', String(aKey), `${hexagramUnicode(aKey)} Key ${aKey}`, { sub: sphereName(aCamel) }));
    if (bKey != null && bKey !== aKey) keyChips.push(dpLink('hexagram', String(bKey), `${hexagramUnicode(bKey)} Key ${bKey}`, { sub: sphereName(bCamel) }));
    sections.push(dpSection('Keys along this pathway', dpChips(...keyChips)));
  }

  sections.push(attributionNote());

  return {
    label: 'Gene Keys · Pathway',
    title: `${sphereName(aCamel)} ↔ ${sphereName(bCamel)}`,
    pin: { kind: 'pathway', id: `${aSlug}--${bSlug}`, spheres: [aSlug, bSlug] },
    sections
  };
}

function renderCodonDetail(id, ctx) {
  const chartEnv = ctx?.chartEnv;
  const ringKey = String(id || '').trim().toLowerCase();
  const ring = ringById(ringKey);
  if (!ring) return null;

  const activeSpheres = spheresInCodonRing(chartEnv, ring);
  const activeKeySet = new Set(activeSpheres.map((s) => s.key));

  const sections = [
    dpTags(
      dpBadge('Codon Ring'),
      dpBadge(ring.aminoAcid),
      dpBadge(`${ring.gates.length} key${ring.gates.length === 1 ? '' : 's'}`),
      ...(activeSpheres.length ? [dpBadge(`${activeSpheres.length} in this chart`, 'defined')] : [])
    ),
    dpKeynote(`In the genetic code, the codons of these ${ring.gates.length} key${ring.gates.length === 1 ? '' : 's'} all code for ${ring.aminoAcid}.`),
    dpText('Keys in one ring form a family across the 64-key wheel. They link spheres even where no pathway joins them, so it can help to read them side by side.')
  ];

  if (activeSpheres.length) {
    sections.push(
      dpSection(`In this chart (${activeSpheres.length})`,
        dpChips(...activeSpheres.map((sp) => dpLink('sphere', sp.slug, sp.label, {
          sub: formatKeyLine(sp.fact),
          active: true
        })))
      )
    );
  } else {
    sections.push(dpCallout('None of the 11 spheres in this chart fall in this ring.'));
  }

  sections.push(
    dpSection('Keys in this ring',
      dpChips(...ring.gates.map((g) => dpLink('hexagram', String(g), `${hexagramUnicode(g)} Key ${g}`, {
        sub: triadText(spectrumOfKey(g)) || null,
        active: activeKeySet.has(Number(g))
      })))
    )
  );

  sections.push(attributionNote());

  return {
    label: 'Gene Keys · Codon Ring',
    title: ringLabel(ring),
    pin: { kind: 'codon', id: ring.id, keys: [...ring.gates], spheres: activeSpheres.map((s) => s.slug) },
    sections
  };
}

function renderHexagramDetail(id, ctx) {
  const key = Number(id);
  if (!Number.isInteger(key) || key < 1 || key > 64) return null;
  const chartEnv = ctx?.chartEnv;
  const tri = hexagramTrigrams(key);
  const glyphChar = hexagramUnicode(key);
  const partner = partnerOfKey(key);
  const ring = ringOfKey(key);
  const spectrum = spectrumOfKey(key);
  const matchingSpheres = spheresHoldingKey(chartEnv, key);
  const activeLines = new Set(matchingSpheres.map((s) => s.fact?.value?.line).filter(Boolean));

  const sections = [];
  const badges = [dpBadge(`Key ${key} of 64`)];
  if (matchingSpheres.length) badges.push(dpBadge(`In ${matchingSpheres.length} of your spheres`, 'defined'));
  sections.push(dpTags(...badges));

  if (spectrum) sections.push(spectrumStrip(spectrum));

  if (matchingSpheres.length) {
    sections.push(
      dpSection('In your chart',
        dpChips(...matchingSpheres.map((sp) => dpLink('sphere', sp.slug, sp.label, {
          sub: formatKeyLine(sp.fact),
          active: true
        })))
      )
    );
  } else {
    sections.push(dpCallout(`Key ${key} is not one of your 11 spheres; you meet it through transits and other people's charts.`));
  }

  const facts = partnerAndRingFacts(partner, ring);
  if (facts) sections.push(facts);
  if (spectrum) sections.push(dpText(SPECTRUM_READING, 'dp-soft'));

  const hero = buildHexagramHero(key);
  if (hero) sections.push(hero);

  const lineRows = [];
  for (let l = 1; l <= 6; l++) {
    const lName = LINE_NAMES?.[String(l)] || `Line ${l}`;
    const lInfo = LINE_STRUCTURE[l];
    const isAct = activeLines.has(l);
    lineRows.push(
      dpRow(
        el('strong', { className: isAct ? 'gk-line-active' : '' }, `${key}.${l} ${lName}${isAct ? ' (in your chart)' : ''}`),
        lInfo?.keynote || null
      )
    );
  }
  sections.push(dpSection('Lines 1–6', ...lineRows));
  sections.push(attributionNote());

  return {
    label: `Gene Keys · Key ${key}`,
    title: `${glyphChar} Key ${key} · ${tri ? `${tri.upper.name} over ${tri.lower.name}` : `Key ${key}`}`,
    pin: { kind: 'hexagram', id: String(key), spheres: matchingSpheres.map((s) => s.slug) },
    editorialIds: [`hexagram.${key}`],
    sections
  };
}

export function renderGeneKeysDetail(kind, id, ctx) {
  if (!ctx?.chartEnv) return null;
  if (kind === 'sphere') return renderSphereDetail(id, ctx);
  if (kind === 'pathway') return renderPathwayDetail(id, ctx);
  if (kind === 'codon') return renderCodonDetail(id, ctx);
  if (kind === 'hexagram') return renderHexagramDetail(id, ctx);
  return null;
}

registerDetailRenderer('gk', renderGeneKeysDetail);
