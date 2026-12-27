/**
 * The Timing lens switcher and the Human Design, Gene Keys and Vedic lens sections.
 *
 * CSS-free (styles in `timing-bond.css`, loaded by `timing.js`) so Node tests can render it.
 * Pure DOM construction, zero inline `style`. Gene Keys spectrum labels and ring names appear
 * only as label strips, always next to the GK_CREDIT_SHORT link; our own sentences never use them.
 */

import { triadNode, gkCredit } from '../lib/gk-labels.js';
import { GATES } from 'natalengine';
import { el, formatIsoDateShort } from '../lib/dom.js';
import { periodTitle, periodDates, titleCase } from '../lib/human.js';
import { PLANET_NAMES, planetGlyph } from '../lib/hd-glossary.js';
import { CENTER_DISPLAY } from '../lib/details/timing-details.js';
import { TIMING_LENSES } from '../lib/timing-lenses.js';

const bodyName = (b) => PLANET_NAMES[b] || titleCase(b);
const bodyTag = (b) => `${planetGlyph(b)} ${bodyName(b)}`.trim();

function ordinalHouse(n) {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return `${n}${s[(v - 20) % 10] || s[v] || s[0]} House`;
}

/**
 * True when an Ascendant fact exists but spans multiple signs across the birth-time window.
 */
export function isRisingCuspUncertain(tropicalFacts) {
  if (!Array.isArray(tropicalFacts)) return false;
  const asc = tropicalFacts.find((f) => f?.id === 'natal.tropical.ascendant');
  if (!asc) return false;
  const sign = asc.value?.sign || asc.stable?.sign || null;
  const distinct = new Set([sign, ...(asc.alternatives || []).map((a) => a?.sign)].filter(Boolean));
  return distinct.size > 1;
}

/**
 * Compact Hellenistic Annual Profection card, shared by the Astrology chart view
 * and the Timing -> Astrology lens. Honestly explains omission when Rising sign is unpinned.
 */
export function buildProfectionCard(profection, { interactivePlanet = false, asOf = null, birthDate = null, omittedReason = null } = {}) {
  if (!profection) {
    const isBeforeBirth = Boolean(birthDate && asOf && String(asOf) < String(birthDate));
    const reason = isBeforeBirth
      ? 'before-birth'
      : (omittedReason === 'cusp-uncertain' ? 'cusp-uncertain' : null);
    const badgeText = reason === 'before-birth'
      ? 'Before birth'
      : reason === 'cusp-uncertain'
        ? 'Rising near sign cusp'
        : 'Needs birth time & place';
    const bodyText = reason === 'before-birth'
      ? 'Annual Profections begin on the date of birth (Age 0 starts the 1st-house year). Move the date on or after birth to view a profection year.'
      : reason === 'cusp-uncertain'
        ? 'Omitted because the Rising sign sits near a sign boundary within the ±15 min sensitivity window, so Whole Sign houses cannot be pinned.'
        : 'Omitted because Annual Profections count Whole Sign houses from a pinned Rising sign.';
    return el('section', {
      className: 'card-uncertain profection-card',
      dataset: {
        role: 'annual-profection',
        omitted: 'true',
        ...(reason ? { omittedReason: reason } : {})
      }
    },
      el('div', { className: 'profection-head' },
        el('div', { className: 'kicker' }, 'Annual Profection · Hellenistic'),
        el('span', { className: 'badge badge-uncertain' }, badgeText)
      ),
      el('p', { className: 'small muted' }, bodyText)
    );
  }

  const np = profection.natalPlacement || {};
  const natalParts = [
    np.sign ? `${np.sign}` : null,
    np.house != null ? `House ${np.house}` : null
  ].filter(Boolean);
  const aspectsSummary = Array.isArray(np.aspects) && np.aspects.length
    ? np.aspects.slice(0, 2).map((a) => `${a.aspect} ${titleCase(String(a.with || '').replace(/-/g, ' '))}${a.orbDeg != null ? ` (${a.orbDeg}°)` : ''}`).join(', ')
    : null;

  const lordNode = interactivePlanet && profection.timeLordSlug
    ? el('button', {
        type: 'button',
        className: 'profection-lord-btn',
        dataset: { detail: `planet:${profection.timeLordSlug}`, bodyId: profection.timeLordSlug }
      }, `Time Lord: ${profection.timeLord}`)
    : el('span', { className: 'badge' }, `Time Lord: ${profection.timeLord}`);

  return el('section', {
    className: 'profection-card',
    dataset: {
      role: 'annual-profection',
      profectionHouse: String(profection.house),
      profectionLord: profection.timeLordSlug || ''
    }
  },
    el('div', { className: 'profection-head' },
      el('div', { className: 'kicker' }, `Annual Profection · Whole Sign${asOf ? ` (${formatIsoDateShort(asOf)})` : ''}`),
      el('span', { className: 'badge tabular' }, `Age ${profection.age} · ${ordinalHouse(profection.house)}`)
    ),
    el('div', { className: 'profection-main' },
      el('strong', { className: 'serif' }, `${ordinalHouse(profection.house)} · ${profection.sign}`),
      lordNode
    ),
    el('div', { className: 'small muted tabular' },
      `Natal ${profection.timeLord}: ${natalParts.join(', ') || '—'}${aspectsSummary ? ` · ${aspectsSummary}` : ''}`
    ),
    el('div', { className: 'small muted tabular' },
      `Profection year: ${formatIsoDateShort(profection.periodStart)} until ${formatIsoDateShort(profection.periodEnd)}`
    )
  );
}
const dateTime = (ms) => {
  const d = new Date(ms);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${formatIsoDateShort(d.toISOString().slice(0, 10))}, ${hh}:${mm} UTC`;
};

/** 'Dec 14 14:54' (UTC), for the pulse window. */
const shortDateTime = (ms) => {
  const d = new Date(ms);
  const md = formatIsoDateShort(d.toISOString().slice(0, 10)).replace(/,? \d{4}$/, '');
  return `${md} ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
};

// ---------------------------------------------------------------------------
// Lens switcher (tabs: arrow keys, Home and End move and select)

export function renderLensSwitcher({ lens, onChange }) {
  const buttons = TIMING_LENSES.map((l) => el('button', {
    type: 'button',
    role: 'tab',
    id: `timing-lens-tab-${l.id}`,
    className: 'lens-tab',
    'aria-controls': 'timing-lens-panel',
    dataset: { timingLensTab: l.id },
    onClick: () => onChange(l.id)
  }, l.label));
  const root = el('div', {
    className: 'lens-switcher',
    role: 'tablist',
    'aria-label': 'Timing lens',
    dataset: { role: 'timing-lens-switcher' },
    onKeydown: (e) => {
      const i = buttons.indexOf(e.target);
      if (i < 0) return;
      let next = null;
      if (e.key === 'ArrowRight') next = (i + 1) % buttons.length;
      else if (e.key === 'ArrowLeft') next = (i - 1 + buttons.length) % buttons.length;
      else if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = buttons.length - 1;
      if (next == null) return;
      e.preventDefault();
      buttons[next].focus();
      onChange(TIMING_LENSES[next].id);
    }
  }, ...buttons);
  function setLens(id) {
    for (const b of buttons) {
      const on = b.dataset.timingLensTab === id;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-selected', String(on));
      b.setAttribute('tabindex', on ? '0' : '-1');
    }
  }
  setLens(lens);
  return { root, setLens };
}

// ---------------------------------------------------------------------------
// Gene Keys label pieces

/** The triad as an inline label strip (never a sentence): the one triad node the app uses. */
const triadStrip = (spectrum, { compact = false } = {}) =>
  (spectrum ? triadNode(spectrum, compact ? 'gk-triad-inline gk-triad-compact' : 'gk-triad-inline') : null);
const gkCreditLink = () => gkCredit('gk-credit tg-credit small');

function keyButton(key, text, extra = {}) {
  return el('button', {
    type: 'button',
    className: 'tg-key-btn tabular',
    dataset: { detail: `hexagram:${key}`, ...extra },
    'aria-label': `Open Gene Key ${key}`
  }, text);
}

// ---------------------------------------------------------------------------
// All lens: today's Human Design & Gene Keys sky, one compact bar

export function buildSkySummary({ pulse, report, isToday, dateIso, onOpenLens }) {
  const channels = [...report.personal, ...report.sky];
  const when = isToday ? 'Today’s' : `${formatIsoDateShort(dateIso)}:`;
  return el('section', { className: 'card tg-sky-bar', dataset: { role: 'timing-sky-summary' } },
    el('div', { className: 'tg-sky-head' },
      el('h2', { className: 'timing-section-title' }, `${when} Human Design & Gene Keys Sky`),
      el('div', { className: 'row-wrap' },
        el('button', { type: 'button', className: 'btn btn-subtle btn-sm', dataset: { openLens: 'hd' }, onClick: () => onOpenLens('hd') }, 'Human Design lens →'),
        el('button', { type: 'button', className: 'btn btn-subtle btn-sm', dataset: { openLens: 'gene-keys' }, onClick: () => onOpenLens('gene-keys') }, 'Gene Keys lens →')
      )
    ),
    el('div', { className: 'tg-sky-grid' },
      ...[['sun', pulse.sun], ['earth', pulse.earth]].map(([body, k]) => el('div', { className: 'tg-sky-key', dataset: { skyBody: body } },
        el('span', { className: 'tg-sky-label' }, `${bodyTag(body)} · Key ${k.keyLine}`),
        triadStrip(k.spectrum, { compact: true })
      )),
      el('div', { className: 'tg-sky-key', dataset: { role: 'sky-summary-channels' } },
        el('span', { className: 'tg-sky-label' }, 'Human Design channels'),
        el('span', { className: 'small' }, channels.length
          ? channels.map((c) => `${c.gates.join('–')} ${c.name}${c.kind === 'personal' ? ' (yours)' : ''}`).join(' · ')
          : 'None completed by the sky on this date')
      )
    ),
    gkCreditLink()
  );
}

// ---------------------------------------------------------------------------
// Human Design lens

/** A dated row's button: jumps the scrubber there. Past the window's last day it is aria-disabled (still focusable, click ignored) and its name says why. */
function jumpButton(iso, maxDate, onJump, attrs, label) {
  const outside = Boolean(maxDate) && iso > maxDate;
  return el('button', {
    type: 'button',
    className: 'tg-date-btn tabular',
    dataset: { jumpDate: iso },
    ...attrs,
    // aria-disabled, not disabled: the row stays in the tab order and says why it can't be opened.
    'aria-disabled': outside ? 'true' : null,
    'aria-label': outside ? `${label}: past the last day you can view` : null,
    // The same words on hover, so a sighted user learns why too (name and description match, read once).
    title: outside ? `${label}: past the last day you can view` : attrs.title,
    onClick: () => { if (!outside) onJump(iso); }
  }, label);
}

export function buildHdLens({ dateIso, isToday, sky, report, shifts, mode, onMode, onJump, bodies, maxDate }) {
  const graphHost = el('div', { className: 'tl-transit-graph-host tg-hd-graph', dataset: { role: 'timing-transit-bodygraph' } });
  const modeBtn = (id, label) => el('button', {
    type: 'button',
    className: `seg-btn${mode === id ? ' is-active' : ''}`,
    'aria-pressed': String(mode === id),
    dataset: { transitMode: id },
    onClick: () => onMode(id)
  }, label);

  const channelRow = (c) => el('li', { className: `tg-row tg-ch-${c.kind}`, dataset: { channelKind: c.kind } },
    el('button', { type: 'button', className: 'tg-row-main', dataset: { detail: `gate:${c.kind === 'personal' ? c.transitGate : c.gates[0]}` } },
      el('strong', { className: 'tabular' }, c.gates.join('–')), ` ${c.name}`),
    el('span', { className: 'small muted' }, c.kind === 'personal'
      ? `Your gate ${c.natalGate} + ${c.bodies.map(bodyName).join(', ')} in ${c.transitGate}`
      : c.bodies.map(bodyName).join(' + '))
  );

  const hero = el('section', { className: 'card tg-hd-hero', dataset: { role: 'hd-transit-hero' } },
    el('div', { className: 'tg-hd-figure' },
      el('div', { className: 'row-between' },
        el('h2', { className: 'timing-section-title' }, 'Transit Bodygraph'),
        el('div', { className: 'segmented', role: 'group', 'aria-label': 'Bodygraph view' },
          modeBtn('overlay', 'Your chart + Transit sky'),
          modeBtn('transit-only', 'Transit sky only'))
      ),
      el('div', { className: 'tl-transit-legend small muted' },
        el('span', { className: 'tl-legend-item' }, el('span', { className: 'tl-swatch tl-swatch-natal' }), 'Birth chart'),
        el('span', { className: 'tl-legend-item' }, el('span', { className: 'tl-swatch tl-swatch-transit' }), 'Transit gate'),
        el('span', { className: 'tl-legend-item' }, el('span', { className: 'tl-swatch tl-swatch-both' }), 'Birth + transit')
      ),
      graphHost,
      el('p', { className: 'small muted', dataset: { role: 'transit-graph-caption' } },
        `Sky at 12:00 UTC on ${formatIsoDateShort(dateIso)} (Tropical). Click a gate or center to inspect it.`)
    ),
    el('div', { className: 'tg-hd-side stack-3' },
      el('section', { className: 'stack-2', dataset: { role: 'hd-transit-channels' } },
        el('h3', { className: 'tg-sub' }, 'Active transit channels'),
        report.personal.length
          ? el('div', { className: 'stack-1' },
              el('div', { className: 'kicker' }, 'Yours: the sky completes a hanging gate'),
              el('ul', { className: 'tg-list' }, ...report.personal.map(channelRow)))
          : el('p', { className: 'small muted' }, 'The sky completes none of your hanging gates on this date.'),
        report.sky.length
          ? el('div', { className: 'stack-1' },
              el('div', { className: 'kicker' }, 'Sky channels: everyone feels these'),
              el('ul', { className: 'tg-list' }, ...report.sky.map(channelRow)))
          : null
      ),
      el('section', { className: 'stack-2', dataset: { role: 'hd-conditioning-centers' } },
        el('h3', { className: 'tg-sub' }, 'Centers the sky defines'),
        report.conditioning.length
          ? el('div', { className: 'tg-chips' }, ...report.conditioning.map((c) => el('button', {
              type: 'button',
              className: 'tg-chip',
              dataset: { detail: `center:${c.center}` }
            }, CENTER_DISPLAY[c.center] || titleCase(c.center))))
          : el('p', { className: 'small muted' }, 'No open center of yours is defined by the sky on this date.'),
        el('p', { className: 'small muted' }, 'Open in your chart, defined for now: a passing influence, not a change in you.')
      )
    )
  );

  const gateRows = bodies.filter((b) => sky[b]).map((b) => el('tr', { dataset: { skyBody: b } },
    el('th', { scope: 'row' }, bodyTag(b)),
    el('td', { className: 'tabular num' },
      el('button', { type: 'button', className: 'tg-link-btn', dataset: { detail: `gate:${sky[b].gate}` } }, sky[b].keyLine)),
    el('td', { className: 'small muted' }, GATES[sky[b].gate]?.name || '')
  ));

  const SHIFT_CAP = 10;
  const shiftRow = (r) => el('li', { className: 'tg-row', dataset: { shiftBody: r.body } },
    jumpButton(r.jumpIso, maxDate, onJump, { title: dateTime(r.at) }, formatIsoDateShort(r.jumpIso)),
    el('button', { type: 'button', className: 'tg-row-main', dataset: { detail: `gate:${r.to}` } },
      `${bodyTag(r.body)} → Gate ${r.to}`, r.partner ? el('span', { className: 'muted' }, ` · ${bodyTag('earth')} → ${r.partner}`) : null)
  );

  const lists = el('div', { className: 'tg-two-col' },
    el('section', { className: 'card stack-2', dataset: { role: 'hd-planetary-gates' } },
      el('h3', { className: 'tg-sub' }, `${isToday ? 'Today’s' : formatIsoDateShort(dateIso)} planetary gates`),
      el('table', { className: 'facts-table tg-gates-table' },
        el('thead', {}, el('tr', {}, el('th', { scope: 'col' }, 'Body'), el('th', { scope: 'col', className: 'num' }, 'Gate.Line'), el('th', { scope: 'col' }, 'Gate'))),
        el('tbody', {}, ...gateRows))
    ),
    el('section', { className: 'card stack-2', dataset: { role: 'hd-gate-shifts' } },
      el('h3', { className: 'tg-sub' }, 'Upcoming gate shifts · next 30 days'),
      shifts.length
        ? el('ul', { className: 'tg-list' }, ...shifts.slice(0, SHIFT_CAP).map(shiftRow))
        : el('p', { className: 'small muted' }, 'No planet changes gate in the next 30 days.'),
      shifts.length > SHIFT_CAP
        ? el('details', { className: 'tg-more' },
            el('summary', {}, `${shifts.length - SHIFT_CAP} more`),
            el('ul', { className: 'tg-list' }, ...shifts.slice(SHIFT_CAP).map(shiftRow)))
        : null,
      el('p', { className: 'small muted' }, 'The Moon changes gate about every ten hours, so it is left out. Click a date to travel there.')
    )
  );

  return { root: el('div', { className: 'stack-4', dataset: { timingLens: 'hd' } }, hero, lists), graphHost };
}

// ---------------------------------------------------------------------------
// Gene Keys lens

export function buildGkLens({ dateIso, isToday, pulse, schedule, resonances, spheres, onJump, maxDate }) {
  const tile = (body, k) => el('div', { className: 'tg-pulse-tile', dataset: { pulseBody: body } },
    el('div', { className: 'kicker' }, body === 'sun' ? `${bodyTag('sun')}` : `${bodyTag('earth')} · Programming Partner`),
    el('div', { className: 'tg-pulse-key' },
      keyButton(k.key, `Key ${k.keyLine}`, { gkKey: String(k.key) })),
    triadStrip(k.spectrum),
    k.ring ? el('button', { type: 'button', className: 'tg-link-btn small', dataset: { detail: `codon:${k.ring.id}` } },
      `${k.ring.name || 'Codon Ring'} · ${k.ring.aminoAcid}`) : null
  );

  const hero = el('section', { className: 'card tg-pulse', dataset: { role: 'gk-pulse' } },
    el('div', { className: 'tg-sky-head' },
      el('h2', { className: 'timing-section-title' }, `${isToday ? 'Today’s' : `${formatIsoDateShort(dateIso)}:`} Sun & Earth Transit Pulse`),
      el('span', { className: 'badge tabular', dataset: { role: 'gk-pulse-window' } },
        `${shortDateTime(pulse.start)} → ${shortDateTime(pulse.end)} UTC · ${pulse.days} days`)
    ),
    el('div', { className: 'tg-pulse-grid' }, tile('sun', pulse.sun), tile('earth', pulse.earth)),
    el('p', { className: 'small muted' },
      'The Sun spends about 5.7 days in each key; the Earth sits in the key opposite, its Programming Partner.')
  );

  const withheld = spheres.filter((s) => s.key == null).length;
  const resRow = (r) => el('li', { className: `tg-row tg-res-${r.kind}`, dataset: { resonance: r.kind, body: r.body } },
    el('span', { className: 'tg-res-tag' }, r.kind === 'key' ? 'Same key' : 'Partner'),
    el('span', { className: 'tg-row-main' },
      `Transit ${bodyName(r.body)} in `,
      keyButton(r.key, `Key ${r.key}`),
      r.kind === 'key' ? ' — your ' : ` — partner of your Key ${r.sphereKey}, `,
      el('button', { type: 'button', className: 'tg-link-btn', dataset: { detail: `sphere:${r.slug}` } }, r.sphereName))
  );
  const resonance = el('section', { className: 'card stack-2', dataset: { role: 'gk-resonances' } },
    el('h3', { className: 'tg-sub' }, 'Active resonances with your 11 spheres'),
    resonances.length
      ? el('ul', { className: 'tg-list' }, ...resonances.map(resRow))
      : el('p', { className: 'small muted' }, 'No transiting body sits on one of your sphere keys or their partners on this date.'),
    withheld
      ? el('p', { className: 'small muted', dataset: { role: 'gk-withheld' } },
          `${withheld} of 11 spheres left out: the birth time is not narrow enough to fix their keys.`)
      : null
  );

  const schedRow = (p) => el('li', { className: `tg-row${p.current ? ' is-current' : ''}`, dataset: { pulseStart: p.startIso } },
    jumpButton(p.current ? dateIso : p.jumpIso, maxDate, onJump, {
      title: `${dateTime(p.start)} → ${dateTime(p.end)}`,
      'aria-current': p.current ? 'date' : null
    }, p.current ? 'Now' : formatIsoDateShort(p.jumpIso)),
    el('div', { className: 'tg-row-main tg-stack' },
      el('span', {}, keyButton(p.sun.key, `☉︎ Key ${p.sun.key}`), ' · ', keyButton(p.earth.key, `⊕︎ Key ${p.earth.key}`)),
      triadStrip(p.sun.spectrum, { compact: true }))
  );
  const sched = el('section', { className: 'card stack-2', dataset: { role: 'gk-schedule' } },
    el('h3', { className: 'tg-sub' }, `Upcoming Sun transit schedule · to ${formatIsoDateShort(schedule.at(-1).endIso)}`),
    el('ul', { className: 'tg-list' }, ...schedule.map(schedRow)),
    el('p', { className: 'small muted' }, 'Click a date to travel there, or a key to inspect it.')
  );

  return el('div', { className: 'stack-4', dataset: { timingLens: 'gene-keys', detailScope: 'timing-gk' } },
    hero,
    el('div', { className: 'tg-two-col' }, resonance, sched),
    gkCreditLink());
}

// ---------------------------------------------------------------------------
// Vedic lens

/**
 * `era` is the era to fall back on for this date (today's, or null when the date is outside it);
 * `hasEra` says whether the chart has a nameable era at all.
 */
export function buildVedicLens({ dateIso, isToday, now, era, hasEra = Boolean(era), certainty, uncertaintyNotes, changes }) {
  const card = (kind, span, fallback) => {
    const label = kind === 'mahadasha' ? 'Mahadasha' : 'Antardasha';
    const p = span || fallback;
    if (!p) {
      return kind === 'antardasha' && (now.maha || era?.mahadasha)
        ? el('div', { className: 'card-uncertain stack-2', dataset: { eraCard: kind } },
            el('div', { className: 'kicker' }, 'Antardasha sub-period'),
            el('p', { className: 'small' }, 'Not named for this date: it falls before the first sub-period change the ±366-day scan can see.'))
        : null;
    }
    const detail = span ? (span.era ? `era:${span.era}` : `dasha:${span.level}:${span.start}`) : `era:${kind}`;
    return el('div', {
      className: 'card stack-2 tl-clickable-card',
      role: 'button',
      tabindex: '0',
      dataset: { detail, eraCard: kind }
    },
      el('div', { className: 'kicker' }, kind === 'mahadasha' ? 'Vimshottari Mahadasha' : 'Antardasha sub-period'),
      el('strong', { className: 'serif tg-era-title' }, periodTitle(p, label)),
      el('span', { className: 'small muted tabular', dataset: { role: 'period-dates' } },
        periodDates(span || p))
    );
  };
  const hero = el('section', { className: 'stack-3', dataset: { role: 'vedic-dasha-hero' } },
    el('div', { className: 'timing-section-head' },
      el('h2', { className: 'timing-section-title' }, `${isToday ? 'Current' : formatIsoDateShort(dateIso)} Vimshottari periods`)),
    era || now.maha
      ? el('div', { className: 'era-strip', dataset: { role: 'era-strip' } },
          card('mahadasha', now.maha, era?.mahadasha), card('antardasha', now.antar, era?.antardasha))
      : el('div', { className: 'card-uncertain stack-2', dataset: { role: 'era-strip' } },
          el('div', { className: 'kicker' }, 'Vimshottari periods left out'),
          el('p', { className: 'small' }, hasEra
            ? 'This date falls before the first period change the ±366-day scan can see, so its period is not named here.'
            : 'The birth time is not narrow enough to pin the Moon’s Vimshottari lord, so no period is named.'))
  );

  const notes = certainty !== 'exact'
    ? el('section', { className: 'card-uncertain stack-2', dataset: { role: 'vedic-certainty' } },
        el('div', { className: 'kicker' }, 'Birth-time certainty'),
        el('p', { className: 'small' }, certainty === 'unknown'
          ? 'Without a birth time the Moon can sit in more than one nakshatra, and the Dasha count starts from it.'
          : 'An approximate birth time moves the Moon a little, which can shift period dates by days or months. Dates are given only where every time in your window agrees.'),
        uncertaintyNotes?.length
          ? el('ul', { className: 'uncertainty-notes small' }, ...uncertaintyNotes.map((n) => el('li', {}, n)))
          : null)
    : null;

  const list = el('section', { className: 'card stack-2', dataset: { role: 'vedic-changes' } },
    el('h3', { className: 'tg-sub' }, 'Period changes in the ±366-day window'),
    changes.length
      ? el('ul', { className: 'tg-list' }, ...changes.map((c) => el('li', { className: 'tg-row' },
          el('span', { className: 'tg-date-btn tabular' }, formatIsoDateShort(c.date)),
          el('button', { type: 'button', className: 'tg-row-main', dataset: { detail: `chapter:${c.id}` } }, c.title))))
      : el('p', { className: 'small muted' }, 'No Mahadasha or Antardasha change falls inside this window.')
  );

  return el('div', { className: 'stack-4', dataset: { timingLens: 'vedic' } }, hero, notes, list);
}
