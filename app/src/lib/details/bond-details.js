/**
 * 1:1 Bond Slide-In Detail Panel Renderer.
 *
 * Registers `registerDetailRenderer('bond', renderBondDetail)` covering:
 * - `gate:<1..64>`              — Composite HD gate: who carries it, channels, center
 * - `channel:<a-b>`             — Composite HD channel: dynamic, who brings each gate, context note
 * - `center:<key>`              — Composite HD center: conditioning dynamic, each chart's status
 * - `conntype:<type>`           — Electromagnetic / Companionship / Compromise / Dominance
 * - `person:<a|b>`              — Individual HD snapshot inside the pair
 * - `definition:self`           — Combined definition (N of 9 centers) + context note
 * - `synastry:<a>|<asp>|<b>`    — Tropical synastry aspect + orb + context note
 * - `hexagram:<1..64>`          — Gene Keys key: Shadow · Gift · Siddhi labels, Programming Partner, Codon Ring
 * - `codon:<ringId>`            — Gene Keys Codon Ring (name + amino acid)
 * - `vedic-moons:self`          — Jyotish Moons (Lahiri Sidereal; ZERO Ashtakoota/compatibility scores)
 * - `overlap:<idx>`             — Relational Timing overlap window
 *
 * Strictly pure DOM construction (ZERO innerHTML, ZERO inline [style] attributes).
 * CSS-import-free so Node tests import directly.
 */

import {
  GATES,
  CHANNELS,
  CENTERS,
  GATE_DESCRIPTIONS,
  CHANNEL_DESCRIPTIONS,
  CIRCUIT_GROUPS,
  NAKSHATRAS
} from 'natalengine';
import { BODY_NAME, GK_SPHERE_NAME_BY_ID } from '@natal/contract';
import { el, clear, formatIsoDateShort } from '../dom.js';
import { isCorpusLoaded, loadCorpus, resolveWithContext, traditionName } from '../corpus.js';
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
  dpBadge
} from '../detail-panel.js';
import { bondChannelNoteIds, bondChapterLabel, humanRange, titleCase } from '../human.js';
import {
  CONNECTION_TYPES,
  CIRCUIT_DESC,
  PLANET_ORDER,
  PLANET_NAMES,
  planetGlyph
} from '../hd-glossary.js';
import { hexagramUnicode, hexagramTrigrams } from './genekeys-details.js';
import { gkCredit, partnerOfKey, ringOfKey, ringById, ringLabel, spectrumOfKey, spectrumStrip, triadText } from '../gk-labels.js';

const CONTEXT_LABELS = Object.freeze({
  romantic: 'Romantic',
  friend: 'Friend',
  family: 'Family',
  cofounder: 'Co-founder'
});

const CENTER_ORDER = Object.freeze(['head', 'ajna', 'throat', 'g', 'heart', 'spleen', 'solar', 'sacral', 'root']);

const CENTER_DISPLAY = Object.freeze({
  head: 'Head',
  ajna: 'Ajna',
  throat: 'Throat',
  g: 'G',
  heart: 'Heart (Ego)',
  spleen: 'Spleen',
  solar: 'Solar Plexus',
  sacral: 'Sacral',
  root: 'Root'
});

const ASPECT_INFO = Object.freeze({
  conjunction: { glyph: '☌', angle: '0°', flow: 'Merged focus — the two planetary themes operate from the same degree and reinforce each other directly.' },
  sextile: { glyph: '⚹', angle: '60°', flow: 'Cooperative opening — an easy channel of exchange that grows stronger when acted on deliberately.' },
  square: { glyph: '□', angle: '90°', flow: 'Creative friction — two distinct priorities meet at a right angle, asking for honest negotiation and movement.' },
  trine: { glyph: '△', angle: '120°', flow: 'Natural ease — shared elemental cadence where understanding tends to arrive with little effort.' },
  opposition: { glyph: '☍', angle: '180°', flow: 'Mirror polarity — two complementary vantage points facing each other across the wheel, balancing extremes.' }
});

const CHANNEL_BY_KEY = Object.fromEntries(
  CHANNELS.map((ch) => [[...ch.gates].sort((a, b) => a - b).join('-'), ch])
);

const GATE_CHANNELS = {};
for (const ch of CHANNELS) {
  for (const g of ch.gates) {
    (GATE_CHANNELS[g] = GATE_CHANNELS[g] || []).push(ch);
  }
}

const NAKSHATRA_BY_NAME = new Map(
  (NAKSHATRAS || []).map((n) => [String(n.name || '').toLowerCase(), n])
);

function canonChannelKey(raw) {
  const parts = String(raw || '').split(/[-–]/).map(Number).filter(Number.isInteger);
  if (parts.length !== 2) return String(raw || '');
  return parts.sort((a, b) => a - b).join('-');
}

function whoName(ctx, owner) {
  if (owner === 'both') return `${ctx.nameA} + ${ctx.nameB}`;
  if (owner === 'a') return ctx.nameA;
  if (owner === 'b') return ctx.nameB;
  return 'Neither of you';
}

function activationsOf(model, gateNum) {
  const out = [];
  if (!model?.gates) return out;
  for (const side of ['design', 'personality']) {
    for (const planet of PLANET_ORDER) {
      const act = model.gates[side]?.[planet];
      if (act && act.gate === gateNum) {
        out.push({ side, planet, gate: act.gate, line: act.line, timeSensitive: Boolean(act.timeSensitive) });
      }
    }
  }
  return out;
}

function centerStatusOf(model, centerKey) {
  if (!model?.centers) return 'unknown';
  if (model.centers.uncertainNames?.includes(centerKey)) return 'varies by birth time';
  if (model.centers.definedNames?.includes(centerKey)) return 'defined';
  if (model.centers.openNames?.includes(centerKey)) return 'open';
  return 'undefined';
}

function populateContextNote(slot, raw, ctx, heading) {
  const question = raw.byContext?.[ctx.context] || raw.question || null;
  const tension = raw.tension || null;
  if (!tension && !question) {
    slot.hidden = true;
    return false;
  }
  const ctxLabel = CONTEXT_LABELS[ctx.context] || titleCase(ctx.context);
  slot.hidden = false;
  slot.append(
    el('div', { className: 'dp-section-label' }, heading || `For this ${ctxLabel.toLowerCase()} bond`),
    dpCard(
      raw.headline || `${ctxLabel} note`,
      [
        tension ? dpText(tension) : null,
        question ? el('p', { className: 'dp-editorial-question', dataset: { role: 'dp-context-question' } }, question) : null
      ].filter(Boolean),
      { meta: raw.tradition ? traditionName(raw.tradition) : ctxLabel }
    )
  );
  return true;
}

/**
 * The first of `editorialIds` (one id, or several in order) whose note can be shown. Before the
 * corpus loads, the envelope's note shows only if it is the first choice: a later one would be
 * swapped out under the reader when the corpus brings the first (a held channel's own note).
 */
function contextNoteSection(editorialIds, ctx, heading = null) {
  const ids = [].concat(editorialIds).filter(Boolean);
  if (!ids.length) return null;
  const fromEnv = (id) => ctx.bondEnv?.editorial?.[id] || null;
  const fromCorpus = (id) => resolveWithContext(id, ctx.context)?.entry || null;
  const slot = el('section', { className: 'dp-section' });
  // Fill the slot with the first of the notes that renders; hide it when none does.
  const fill = (notes) => {
    clear(slot);
    for (const raw of notes) {
      if (raw && populateContextNote(slot, raw, ctx, heading)) return true;
      clear(slot);
    }
    slot.hidden = true;
    return false;
  };
  if (isCorpusLoaded()) {
    return fill(ids.flatMap((id) => [fromCorpus(id), fromEnv(id)])) ? slot : null;
  }

  slot.classList.add('dp-editorial-slot');
  slot.dataset.role = 'dp-editorial-slot';
  if (!fill([fromEnv(ids[0])])) {
    slot.hidden = false;
    slot.append(el('p', { className: 'dp-soft' }, 'Loading notes…'));
  }
  loadCorpus()
    .then(() => {
      if (slot.isConnected) fill(ids.flatMap((id) => [fromCorpus(id), fromEnv(id)]));
    })
    .catch(() => {
      if (slot.isConnected) fill(ids.map(fromEnv));
    });
  return slot;
}

// ===========================================================================
// Human Design Composite Details
// ===========================================================================

function renderBondGate(id, ctx) {
  const g = Number(id);
  const gate = GATES[g];
  if (!Number.isInteger(g) || !gate) return null;

  const { pair, hdModelA, hdModelB, nameA, nameB } = ctx;
  const owner = pair.gateOwner(g);
  const desc = GATE_DESCRIPTIONS?.[g] || null;
  const isUncertain = Boolean(ctx.uncertainGates?.has(g));

  const carrierRows = [
    { model: hdModelA, name: nameA, who: 'a' },
    { model: hdModelB, name: nameB, who: 'b' }
  ].map(({ model, name, who }) => {
    const acts = activationsOf(model, g);
    const note = acts.length
      ? acts.map((x) => `${planetGlyph(x.planet)} ${x.side === 'design' ? 'Design' : 'Personality'} ${PLANET_NAMES[x.planet] || x.planet} ${x.gate}.${x.line ?? '?'}${x.timeSensitive ? '*' : ''}`).join(' · ')
      : 'does not carry it';
    return dpRow(
      el('span', { className: 'bond-dp-who' },
        el('span', { className: `who-dot who-${who}`, 'aria-hidden': 'true' }),
        dpLink('person', who, name)
      ),
      note
    );
  });

  const channelRows = (GATE_CHANNELS[g] || []).map((ch) => {
    const key = [...ch.gates].sort((a, b) => a - b).join('-');
    const dyn = pair.channelDynamic(ch);
    return dpRow(
      dpLink('channel', key, `${ch.name}`, { sub: ch.gates.join('–'), className: dyn ? `dyn-${dyn}` : '' }),
      dyn ? CONNECTION_TYPES[dyn].label : 'not formed between you'
    );
  });

  const sections = [
    dpCallout(`Carried by ${whoName(ctx, owner)}`, { active: Boolean(owner) }),
    isUncertain
      ? dpCallout('At least one person’s birth-time window crosses this gate boundary, so this placement is time-sensitive.', { uncertain: true })
      : null,
    dpSection('Who brings this gate', ...carrierRows),
    desc?.keynote ? dpKeynote(desc.keynote) : null,
    desc?.description ? dpText(desc.description) : null,
    channelRows.length ? dpSection('Channels', ...channelRows) : null,
    dpSection(
      'Connected links',
      dpChips(
        gate.center ? dpLink('center', gate.center, `${CENTER_DISPLAY[gate.center] || gate.center} Center`) : null,
        dpLink('hexagram', String(g), `Gene Keys · Key ${g}`)
      )
    )
  ].filter(Boolean);

  return {
    label: `Composite Bodygraph · Gate ${g}`,
    title: gate.name || `Gate ${g}`,
    pin: { kind: 'gate', id: g },
    sections
  };
}

function renderBondChannel(id, ctx) {
  const key = canonChannelKey(id);
  const ch = CHANNEL_BY_KEY[key];
  if (!ch) return null;

  const { pair, bondEnv, nameA, nameB } = ctx;
  const structCh = (bondEnv?.data?.structure?.channels || [])
    .find((c) => canonChannelKey(c.gates.join('-')) === key) || null;
  const dyn = structCh?.type || pair.channelDynamic(ch);
  const desc = CHANNEL_DESCRIPTIONS?.[key] || null;
  const circuitMeta = CIRCUIT_GROUPS?.[ch.circuit];

  const gateRows = ch.gates.map((g) => {
    const o = pair.gateOwner(g);
    const note = o ? `${whoName(ctx, o)} ${o === 'both' ? 'both bring it' : 'brings it'}` : 'neither carries it';
    return dpRow(
      dpLink('gate', String(g), `Gate ${g}`, { sub: GATES[g]?.name || '', className: o ? `who-${o}` : '' }),
      note
    );
  });

  const sections = [
    ch.theme ? dpKeynote(ch.theme) : null,
    dyn
      ? dpCard(
          CONNECTION_TYPES[dyn].label,
          [dpText(CONNECTION_TYPES[dyn].text)],
          { detail: `conntype:${dyn}`, className: `dyn-card dyn-${dyn}`, meta: 'Channel dynamic' }
        )
      : dpText(`This channel does not form between ${nameA} and ${nameB}.`, 'dp-muted'),
    structCh?.sensitivity === 'timeSensitive'
      ? dpCallout(
          `Time-sensitive link: across the birth-time window this channel could also be ${(structCh.alternatives || ['open']).map(titleCase).join(' or ')}.`,
          { uncertain: true }
        )
      : null,
    dpSection('Who brings each gate', ...gateRows),
    desc?.description ? dpText(desc.description) : null,
    // A channel only the other person holds never gets the reader's own "you" note.
    contextNoteSection(structCh ? bondChannelNoteIds(structCh) : (dyn ? `bond.hd.${dyn}` : null), ctx),
    dpSection(
      'Connects centers',
      dpChips(...(ch.centers || []).map((c) => dpLink('center', c, `${CENTER_DISPLAY[c] || c} Center`)))
    ),
    ch.circuit
      ? dpSection(
          'Circuit',
          dpTags(dpBadge(circuitMeta?.name || titleCase(ch.circuit), `circuit-${ch.circuit}`)),
          CIRCUIT_DESC[ch.circuit] ? dpText(CIRCUIT_DESC[ch.circuit], 'dp-soft') : null
        )
      : null
  ].filter(Boolean);

  return {
    label: `Channel ${ch.gates.join('–')}${dyn ? ` · ${CONNECTION_TYPES[dyn].label}` : ''}`,
    title: `Channel of ${ch.name}`,
    pin: { kind: 'channel', id: key },
    sections
  };
}

function renderBondCenter(key, ctx) {
  const c = CENTERS[key];
  if (!c) return null;
  const { pair, hdModelA, hdModelB, nameA, nameB } = ctx;
  const owner = pair.centerOwner(key);
  const dn = CENTER_DISPLAY[key] || c.name || key;
  const isUncertain = Boolean(ctx.uncertainCenters?.has(key));

  const tag = isUncertain
    ? 'Varies by birth time'
    : owner === 'both'
      ? 'Both define'
      : owner === 'a'
        ? `${nameA} defines`
        : owner === 'b'
          ? `${nameB} defines`
          : owner === 'bridged'
            ? 'Made together'
            : 'Open between you';

  const summary = owner === 'both'
    ? `You both define the ${dn} Center — steady, fixed common ground between you.`
    : owner === 'a'
      ? `${nameA} defines the ${dn} Center; ${nameB} takes it in. ${nameA} steadily conditions ${nameB} here — a consistent, often unspoken influence.`
      : owner === 'b'
        ? `${nameB} defines the ${dn} Center; ${nameA} takes it in. ${nameB} steadily conditions ${nameA} here — a consistent, often unspoken influence.`
        : owner === 'bridged'
          ? `Neither of you defines the ${dn} Center alone — together your gates bridge a channel into it, generating this energy only as a pair.`
          : `The ${dn} Center stays open between you — you both amplify whatever is in the room here.`;

  const eachRows = [
    { model: hdModelA, name: nameA, who: 'a' },
    { model: hdModelB, name: nameB, who: 'b' }
  ].map(({ model, name, who }) => dpRow(
    el('span', { className: 'bond-dp-who' },
      el('span', { className: `who-dot who-${who}`, 'aria-hidden': 'true' }),
      dpLink('person', who, name)
    ),
    titleCase(centerStatusOf(model, key))
  ));

  const centerGates = Object.keys(GATES)
    .map(Number)
    .filter((g) => GATES[g].center === key && pair.gateOwner(g))
    .sort((a, b) => a - b);

  const touchingChannels = CHANNELS
    .filter((ch) => ch.centers.includes(key) && pair.channelDynamic(ch));

  const sections = [
    dpTags(dpBadge(tag, owner ? `who-${owner}` : 'open')),
    dpText(summary),
    isUncertain
      ? dpCallout('This center’s definition depends on an approximate or unknown birth time.', { uncertain: true })
      : null,
    dpSection('Each chart on its own', ...eachRows),
    c.definedMeaning ? dpSection('What this center does', dpText(c.definedMeaning, 'dp-text dp-soft')) : null,
    centerGates.length
      ? dpSection(
          'Gates you bring here',
          dpChips(...centerGates.map((g) => dpLink('gate', String(g), `Gate ${g}`, {
            sub: whoName(ctx, pair.gateOwner(g)),
            className: `who-${pair.gateOwner(g)}`
          })))
        )
      : null,
    touchingChannels.length
      ? dpSection(
          'Active channels into this center',
          ...touchingChannels.map((ch) => {
            const cKey = [...ch.gates].sort((a, b) => a - b).join('-');
            const dyn = pair.channelDynamic(ch);
            return dpRow(dpLink('channel', cKey, `${ch.gates.join('–')} ${ch.name}`), CONNECTION_TYPES[dyn]?.label || '');
          })
        )
      : null
  ].filter(Boolean);

  return {
    label: `Composite Bodygraph · ${dn} Center`,
    title: c.theme || `${dn} Center`,
    pin: { kind: 'center', id: key },
    sections
  };
}

function renderConnType(dyn, ctx) {
  const meta = CONNECTION_TYPES[dyn];
  if (!meta) return null;
  const matching = (ctx.bondEnv?.data?.structure?.channels || []).filter((c) => c.type === dyn);

  const sections = [
    dpText(meta.text),
    contextNoteSection(`bond.hd.${dyn}`, ctx),
    dpSection(
      `Between you (${matching.length})`,
      matching.length
        ? el('div', { className: 'stack-2' }, ...matching.map((c) => {
            const key = canonChannelKey(c.gates.join('-'));
            const ch = CHANNEL_BY_KEY[key];
            return dpRow(
              dpLink('channel', key, `${c.gates.join('–')}${ch?.name ? ` ${ch.name}` : ''}`),
              c.held === 'both' ? 'Both' : c.held === 'a' ? ctx.nameA : ctx.nameB
            );
          }))
        : dpText(`No ${meta.label.toLowerCase()} channels form between ${ctx.nameA} and ${ctx.nameB}.`, 'dp-muted')
    ),
    dpSection(
      'The other three channel dynamics',
      dpChips(...Object.keys(CONNECTION_TYPES)
        .filter((k) => k !== dyn)
        .map((k) => dpLink('conntype', k, CONNECTION_TYPES[k].label)))
    )
  ].filter(Boolean);

  return {
    label: 'Human Design Channel Dynamic',
    title: meta.label,
    pin: null,
    sections
  };
}

function renderBondPerson(who, ctx) {
  const isA = who === 'a';
  const model = isA ? ctx.hdModelA : ctx.hdModelB;
  const name = isA ? ctx.nameA : ctx.nameB;
  const otherWho = isA ? 'b' : 'a';
  const otherName = isA ? ctx.nameB : ctx.nameA;
  if (!model) return null;

  const facts = [
    { label: 'Type', value: model.type?.name || (model.type?.alternatives?.length ? model.type.alternatives.join(' / ') : 'Varies by birth time') },
    { label: 'Authority', value: model.authority?.name || (model.authority?.alternatives?.length ? model.authority.alternatives.join(' / ') : 'Varies by birth time') },
    { label: 'Profile', value: model.profile?.numbers || 'Varies by birth time', tabular: true },
    { label: 'Definition', value: model.definition || 'Varies by birth time' },
    { label: 'Birth time', value: titleCase(model.certainty || 'exact') }
  ];

  const sections = [
    dpTags(dpBadge(isA ? 'Person A (teal)' : 'Person B (coral)', isA ? 'who-a' : 'who-b')),
    dpFacts(facts),
    model.centers?.definedNames?.length
      ? dpSection(
          'Defined centers',
          dpChips(...model.centers.definedNames.map((k) => dpLink('center', k, CENTER_DISPLAY[k] || k)))
        )
      : dpText('No invariant defined centers.', 'dp-muted'),
    model.channels?.length
      ? dpSection(
          'Personal channels',
          dpChips(...model.channels.map((ch) => {
            const key = [...ch.gates].sort((a, b) => a - b).join('-');
            return dpLink('channel', key, `${ch.gates.join('–')} ${ch.name}`);
          }))
        )
      : null,
    dpSection(
      'Compare with',
      dpChips(
        dpLink('person', otherWho, otherName),
        dpLink('definition', 'self', 'Combined definition')
      )
    )
  ].filter(Boolean);

  return {
    label: isA ? 'Person A' : 'Person B',
    title: name,
    pin: null,
    sections
  };
}

function renderBondDefinition(_id, ctx) {
  const def = ctx.bondEnv?.data?.structure?.definition;
  if (!def) return null;
  const title = def.definedTogether != null
    ? `${def.definedTogether} of 9 centers defined together`
    : `${def.range[0]}–${def.range[1]} of 9 centers defined (varies by birth time)`;

  const definedList = CENTER_ORDER.filter((k) => ctx.pair.centerOwner(k));
  const openList = CENTER_ORDER.filter((k) => !ctx.pair.centerOwner(k));

  const sections = [
    dpCallout(
      def.definedTogether != null
        ? `Together, ${ctx.nameA} and ${ctx.nameB} define ${def.definedTogether} of the 9 centers (${def.open} remain open).`
        : `Because birth time is uncertain, combined definition spans ${def.range[0]}–${def.range[1]} centers across the day.`,
      { active: def.definedTogether != null, uncertain: def.sensitivity === 'timeSensitive' }
    ),
    contextNoteSection(def.id, ctx),
    definedList.length
      ? dpSection(
          `Defined together (${definedList.length})`,
          dpChips(...definedList.map((k) => dpLink('center', k, CENTER_DISPLAY[k] || k, {
            className: `who-${ctx.pair.centerOwner(k)}`
          })))
        )
      : null,
    openList.length
      ? dpSection(
          `Open between you (${openList.length})`,
          dpChips(...openList.map((k) => dpLink('center', k, CENTER_DISPLAY[k] || k)))
        )
      : null,
    dpSection(
      'Channel dynamics',
      dpChips(...Object.keys(CONNECTION_TYPES).map((k) => dpLink('conntype', k, CONNECTION_TYPES[k].label)))
    )
  ].filter(Boolean);

  return {
    label: 'Human Design Combined Definition',
    title,
    pin: null,
    sections
  };
}

// ===========================================================================
// Tropical Synastry Details
// ===========================================================================

function renderBondSynastry(id, ctx) {
  const list = ctx.bondEnv?.data?.structure?.synastry || [];
  const asp = list.find((item) => `${item.a}|${item.aspect}|${item.b}` === id || item.id === id)
    || list[Number(id)]
    || null;
  if (!asp) return null;

  const meta = ASPECT_INFO[asp.aspect] || { glyph: '', angle: '', flow: '' };
  const bodyA = BODY_NAME[asp.a] || titleCase(asp.a);
  const bodyB = BODY_NAME[asp.b] || titleCase(asp.b);
  const title = `${ctx.nameA}’s ${bodyA} ${meta.glyph ? `${meta.glyph} ` : ''}${asp.aspect} ${ctx.nameB}’s ${bodyB}`;

  const sections = [
    dpFacts([
      { label: 'Aspect', value: `${titleCase(asp.aspect)}${meta.angle ? ` (${meta.angle})` : ''}` },
      { label: 'Orb', value: `${asp.orbDeg}°${asp.orbIs ? ` (${asp.orbIs})` : ''}`, tabular: true },
      { label: ctx.nameA, value: bodyA },
      { label: ctx.nameB, value: bodyB }
    ]),
    meta.flow ? dpText(meta.flow) : null,
    asp.sensitivity === 'timeSensitive'
      ? dpCallout('One of these placements moves across the birth-time window, so the exact orb varies.', { uncertain: true })
      : null,
    contextNoteSection(asp.id, ctx),
    list.length > 1
      ? dpSection(
          'Other close synastry aspects',
          dpChips(...list
            .filter((o) => o !== asp)
            .map((o) => dpLink(
              'synastry',
              `${o.a}|${o.aspect}|${o.b}`,
              `${BODY_NAME[o.a] || o.a} ${o.aspect} ${BODY_NAME[o.b] || o.b}`,
              { sub: `${o.orbDeg}°` }
            )))
        )
      : null
  ].filter(Boolean);

  return {
    label: 'Tropical Synastry · Western Astrology',
    title,
    pin: null,
    sections
  };
}

// ===========================================================================
// Gene Keys (labels with the genekeys.com credit; all sentences our own)
// ===========================================================================

function renderBondGeneKey(id, ctx) {
  const key = Number(id);
  if (!Number.isInteger(key) || key < 1 || key > 64) return null;

  const gk = ctx.bondEnv?.data?.structure?.geneKeys || { sharedKeys: [], partners: [], sharedRings: [] };
  const unicode = hexagramUnicode(key);
  const trigrams = hexagramTrigrams(key);
  const partner = partnerOfKey(key);
  const ring = ringOfKey(key);

  const shared = gk.sharedKeys.find((k) => k.key === key) || null;
  const spectrum = shared?.spectrum || spectrumOfKey(key);
  const pairMatch = gk.partners.find((p) => p.keyA === key || p.keyB === key) || null;

  const formatSpheres = (ids) => (ids || []).map((sid) => GK_SPHERE_NAME_BY_ID[sid] || sid.split('.').pop()).join(', ');

  const facts = [
    { label: 'Key number', value: `${unicode ? `${unicode} ` : ''}Key ${key}`, tabular: true },
    ...(trigrams ? [{ label: 'Trigrams', value: `${trigrams.upper.symbol} ${trigrams.upper.name} over ${trigrams.lower.symbol} ${trigrams.lower.name}` }] : []),
    ...(partner ? [{ label: 'Programming Partner', value: `Key ${partner}`, sub: triadText(spectrumOfKey(partner)) || null, detail: `hexagram:${partner}` }] : []),
    ...(ring ? [{ label: 'Codon Ring', value: ring.name || ring.aminoAcid, sub: ring.aminoAcid, detail: `codon:${ring.id}` }] : [])
  ];

  const sections = [
    shared
      ? dpCallout(`Both ${ctx.nameA} (${formatSpheres(shared.a)}) and ${ctx.nameB} (${formatSpheres(shared.b)}) hold Key ${key}.`, { active: true })
      : pairMatch
        ? dpCallout(`Programming Partners across the 64-key wheel: Key ${pairMatch.keyA} (${ctx.nameA}) ↔ Key ${pairMatch.keyB} (${ctx.nameB}).`, { active: true })
        : dpText(`Key ${key} of the 64-key wheel.`, 'dp-soft'),
    spectrumStrip(spectrum),
    dpFacts(facts),
    dpSection(
      'Explore connected links',
      dpChips(
        partner ? dpLink('hexagram', String(partner), `Programming Partner · Key ${partner}`) : null,
        ring ? dpLink('codon', ring.id, ringLabel(ring)) : null,
        dpLink('gate', String(key), `Composite Gate ${key}`)
      )
    ),
    gkCredit('dp-note gk-dp-credit')
  ].filter(Boolean);

  return {
    label: `Gene Keys · Key ${key}`,
    title: `${unicode ? `${unicode} ` : ''}Key ${key}${trigrams ? ` · ${trigrams.upper.name} over ${trigrams.lower.name}` : ''}`,
    pin: { kind: 'gate', id: key },
    editorialIds: [`hexagram.${key}`],
    sections
  };
}

function renderBondCodonGroup(ringId, ctx) {
  const ring = ringById(ringId);
  if (!ring) return null;

  const shared = (ctx.bondEnv?.data?.structure?.geneKeys?.sharedRings || [])
    .find((r) => r.ring === ringId) || null;
  const setA = new Set(shared?.keysA || []);
  const setB = new Set(shared?.keysB || []);

  const sections = [
    dpCallout(
      shared
        ? `${ctx.nameA} and ${ctx.nameB} both hold keys in this ring, whose codons all code for ${ring.aminoAcid}.`
        : `A family of ${ring.gates.length} keys whose codons all code for ${ring.aminoAcid}.`,
      { active: Boolean(shared) }
    ),
    dpFacts([
      { label: 'Codon Ring', value: ring.name || ring.aminoAcid },
      { label: 'Amino acid', value: ring.aminoAcid },
      { label: 'Member keys', value: String(ring.gates.length), tabular: true },
      ...(shared ? [
        { label: ctx.nameA, value: shared.keysA.map((k) => `Key ${k}`).join(', ') || '—', tabular: true },
        { label: ctx.nameB, value: shared.keysB.map((k) => `Key ${k}`).join(', ') || '—', tabular: true }
      ] : [])
    ]),
    dpSection(
      'Keys in this ring',
      dpChips(...ring.gates.map((k) => {
        const inA = setA.has(k);
        const inB = setB.has(k);
        const sub = inA && inB ? 'Both' : inA ? ctx.nameA : inB ? ctx.nameB : '';
        return dpLink('hexagram', String(k), `Key ${k}`, { sub, active: inA || inB });
      }))
    ),
    dpText(
      'Rings follow the standard mapping of the 64 codons to the 20 amino acids (plus stop codons).',
      'dp-soft'
    ),
    gkCredit('dp-note gk-dp-credit')
  ];

  return {
    label: 'Gene Keys · Codon Ring',
    title: ringLabel(ring),
    pin: null,
    sections
  };
}

// ===========================================================================
// Jyotish Moons (Lahiri Sidereal — ZERO Scores / Percentages)
// ===========================================================================

function renderBondVedicMoons(_id, ctx) {
  const v = ctx.bondEnv?.data?.structure?.vedic;
  if (!v) {
    return {
      label: 'Jyotish Moons · Lahiri Sidereal',
      title: 'Moon Signs & Nakshatras',
      pin: null,
      sections: [
        dpCallout(
          'Omitted because one or both Moon placements vary across the birth-time window.',
          { uncertain: true }
        )
      ]
    };
  }

  const nakA = NAKSHATRA_BY_NAME.get(String(v.a.nakshatra || '').toLowerCase());
  const nakB = NAKSHATRA_BY_NAME.get(String(v.b.nakshatra || '').toLowerCase());

  const sections = [
    dpCallout(
      `${ctx.nameA}’s Moon in ${v.a.sign} (${v.a.nakshatra}) and ${ctx.nameB}’s Moon in ${v.b.sign} (${v.b.nakshatra}) sit ${v.signDistance} signs apart in the Lahiri sidereal zodiac.`,
      { active: true }
    ),
    v.sensitivity === 'timeSensitive'
      ? dpCallout('At least one Moon placement sits near a sign or nakshatra boundary within the birth-time window.', { uncertain: true })
      : null,
    dpSection(
      `${ctx.nameA}’s Moon`,
      dpFacts([
        { label: 'Rāśi (Sign)', value: `${v.a.sign}${v.a.westernName ? ` (${v.a.westernName})` : ''}` },
        { label: 'Nakshatra', value: v.a.nakshatra },
        { label: 'Sign lord', value: v.a.signLord || '—' },
        ...(nakA?.lord ? [{ label: 'Nakshatra lord', value: nakA.lord }] : [])
      ])
    ),
    dpSection(
      `${ctx.nameB}’s Moon`,
      dpFacts([
        { label: 'Rāśi (Sign)', value: `${v.b.sign}${v.b.westernName ? ` (${v.b.westernName})` : ''}` },
        { label: 'Nakshatra', value: v.b.nakshatra },
        { label: 'Sign lord', value: v.b.signLord || '—' },
        ...(nakB?.lord ? [{ label: 'Nakshatra lord', value: nakB.lord }] : [])
      ])
    ),
    dpSection(
      'Structural relationship',
      dpFacts([
        { label: 'Sign separation', value: `${v.signDistance} signs apart`, tabular: true },
        { label: 'Frame', value: 'Lahiri Sidereal' }
      ]),
      dpText(
        'Open Birth Chart presents the two Moons’ signs, nakshatras, and geometric distance directly without point totals or numerical ratings.',
        'dp-soft'
      )
    )
  ].filter(Boolean);

  return {
    label: 'Jyotish Moons · Lahiri Sidereal',
    title: `${v.a.sign} & ${v.b.sign}`,
    pin: null,
    sections
  };
}

// ===========================================================================
// Relational Timing Overlap Details
// ===========================================================================

function renderBondOverlap(id, ctx) {
  const overlaps = ctx.bondEnv?.data?.timeline?.overlaps || [];
  const idx = Number(id);
  const ov = Number.isInteger(idx) ? overlaps[idx] : null;
  if (!ov) return null;

  const labelA = bondChapterLabel(ov.a, ctx.bondEnv);
  const labelB = bondChapterLabel(ov.b, ctx.bondEnv);

  const sections = [
    dpCallout(
      `Both charts have qualifying slow-planet chapters active together from ${formatIsoDateShort(ov.start)} to ${formatIsoDateShort(ov.end)}.`,
      { active: true }
    ),
    dpFacts([
      { label: 'Overlap window', value: humanRange(ov.start, ov.end), tabular: true },
      { label: 'Peak date', value: formatIsoDateShort(ov.peak), tabular: true },
      { label: 'Sky causes', value: ov.distinctCauses >= 2 ? '2 separate planets' : '1 shared planet' }
    ]),
    dpSection(
      'Overlapping chapters',
      dpCard(ctx.nameA, [dpText(labelA)], { meta: 'Person A' }),
      dpCard(ctx.nameB, [dpText(labelB)], { meta: 'Person B' })
    ),
    contextNoteSection('bond.timing.both-active', ctx),
    overlaps.length > 1
      ? dpSection(
          'Other overlap windows',
          dpChips(...overlaps.slice(0, 8)
            .map((other, j) => (j === idx ? null : dpLink(
              'overlap',
              String(j),
              formatIsoDateShort(other.peak),
              { sub: `${other.distinctCauses >= 2 ? '2 separate' : '1 shared'}` }
            )))
            .filter(Boolean))
        )
      : null
  ].filter(Boolean);

  return {
    label: 'Relational Timing Overlap',
    title: `${formatIsoDateShort(ov.start)} – ${formatIsoDateShort(ov.end)}`,
    pin: null,
    sections
  };
}

// ===========================================================================
// Dispatcher & Registration
// ===========================================================================

export function renderBondDetail(kind, id, ctx) {
  if (!ctx) return null;
  switch (kind) {
    case 'gate': return renderBondGate(id, ctx);
    case 'channel': return renderBondChannel(id, ctx);
    case 'center': return renderBondCenter(id, ctx);
    case 'conntype': return renderConnType(id, ctx);
    case 'person': return renderBondPerson(id, ctx);
    case 'definition': return renderBondDefinition(id, ctx);
    case 'synastry': return renderBondSynastry(id, ctx);
    case 'hexagram': return renderBondGeneKey(id, ctx);
    case 'codon': return renderBondCodonGroup(id, ctx);
    case 'vedic-moons': return renderBondVedicMoons(id, ctx);
    case 'overlap': return renderBondOverlap(id, ctx);
    default: return null;
  }
}

registerDetailRenderer('bond', renderBondDetail);
