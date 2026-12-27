/**
 * Dedicated 7-Page Typeset Print Folio (`/folio`).
 *
 * - Page 1: Cover + Right Now / Quiet Sky summary + Colophon (frames, ayanamsa,
 *   house system, birth-time certainty & window, engine/ephemeris/corpus versions)
 * - Pages 2–6: Full-page vector SVG plates (Tropical, HD, Gene Keys, Places, Vedic)
 * - Page 7: Upcoming Timing chapters & pinned Notebook reflections summary
 * - Supports A4 & Letter via `@media print` and selectable vector text.
 */

import { signInHref } from '../components/sign-in-form.js';
import { buildEnvelope } from '@natal/contract';
import {
  renderBodygraphPlate,
  renderGeneKeysPlate,
  renderTropicalWheelPlate,
  renderVedicPlate,
  renderPlacesPlate
} from '@natal/plates';
import { el, clear, mountSvg, formatBirthTimeBadge, formatIsoDateShort } from '../lib/dom.js';
import { renderWhenCorpusReady, getContractCorpus, resolveEntry, traditionName } from '../lib/corpus.js';
import { formatHouseSystem, formatTraditionTension } from '../lib/human.js';
import {
  getState,
  getActivePerson,
  getLiveNotes,
  toContractPerson,
  getNow,
  getTodayIso,
  getHdCompare
} from '../lib/store.js';
import { accountOutageNotice } from '../components/account-outage.js';
import { humanChapterDates } from './folio.js';


export function renderFolioPrintView(container) {
  clear(container);
  const personRecord = getActivePerson();
  if (!personRecord) {
    container.append(
      el('div', { className: 'card stack-3', dataset: { view: 'folio-print' } },
        el('h1', { className: 'page-title' }, 'Print Folio'),
        el('p', { className: 'muted' }, 'Enter or select a birth chart first to prepare the 7-page typeset Print Folio.'),
        el('a', { href: '/', className: 'btn btn-primary' }, 'Enter a birth')
      )
    );
    return;
  }

  const state = getState();
  // The typeset Folio is a Personal feature (entitlements.folioPrint);
  // during the open beta a free sign-in unlocks it.
  if (!state.auth.entitlements?.folioPrint) {
    container.append(
      el('div', { className: 'card stack-3', dataset: { view: 'folio-print', role: 'folio-gate' } },
        el('h1', { className: 'page-title' }, 'Print Folio'),
        state.auth.unreachable
          ? accountOutageNotice({ what: 'The typeset Folio', onBack: () => container.isConnected && renderFolioPrintView(container) })
          : el('p', {}, state.auth.authenticated
            ? 'The 7-page typeset Folio is part of Personal support.'
            : 'Sign in to open the 7-page typeset Folio.'),
        el('p', { className: 'small muted' }, 'Without signing in you can still save each plate as a PNG from any chart view.'),
        el('div', { className: 'row-wrap' },
          state.auth.authenticated || state.auth.unreachable ? null : el('a', { href: signInHref(), className: 'btn btn-primary btn-sm' }, 'Sign in'),
          el('a', { href: '/personal', className: 'btn btn-subtle btn-sm' }, 'About Support'),
          el('a', { href: '/chart', className: 'btn btn-subtle btn-sm' }, 'Back to chart')
        )
      )
    );
    return;
  }

  renderWhenCorpusReady(container, () => renderFolioPrintReady(container, personRecord));
}

function renderFolioPrintReady(container, personRecord) {
  clear(container);
  const state = getState();
  const prefs = state.prefs;
  const now = getNow();
  const asOf = getTodayIso();
  const corpus = getContractCorpus();
  const contractPerson = toContractPerson(personRecord);
  const origin = window.location.origin;

  const profileEnv = buildEnvelope({
    kind: 'profile',
    person: contractPerson,
    now,
    asOf,
    detail: 'standard',
    houseSystem: prefs.houseSystem,
    corpus,
    origin
  });
  const timingEnv = buildEnvelope({
    kind: 'timing',
    person: contractPerson,
    now,
    asOf,
    detail: 'standard',
    scan: 'full',
    houseSystem: prefs.houseSystem,
    corpus,
    origin
  });
  const hdEnv = buildEnvelope({
    kind: 'chart',
    system: 'hd',
    person: contractPerson,
    now,
    asOf,
    detail: 'full',
    compare: getHdCompare(),
    corpus,
    origin
  });
  const gkEnv = buildEnvelope({ kind: 'chart', system: 'gk', person: contractPerson, now, asOf, detail: 'full', corpus, origin });
  const tropEnv = buildEnvelope({ kind: 'chart', system: 'tropical', person: contractPerson, now, asOf, detail: 'full', houseSystem: prefs.houseSystem, corpus, origin });
  const vedicEnv = buildEnvelope({ kind: 'chart', system: 'vedic', person: contractPerson, now, asOf, detail: 'full', corpus, origin });
  const placesEnv = buildEnvelope({ kind: 'chart', system: 'places', person: contractPerson, now, asOf, detail: 'full', corpus, origin });

  let paperSize = 'a4';
  const pagesHost = el('div', { className: 'folio-pages', dataset: { paperSize, role: 'folio-pages', theme: 'light' } });

  const sizeSelect = el('select', {
    className: 'select',
    'aria-label': 'Paper size',
    dataset: { control: 'folio-paper-size' },
    onChange: (e) => {
      paperSize = e.target.value;
      pagesHost.dataset.paperSize = paperSize;
    }
  },
    el('option', { value: 'a4', selected: true }, 'A4 (210 × 297 mm)'),
    el('option', { value: 'letter' }, 'US Letter (8.5 × 11 in)')
  );

  const toolbar = el('div', { className: 'folio-print-toolbar no-print' },
    el('div', { className: 'row-wrap' },
      el('a', { href: '/chart', className: 'btn btn-subtle btn-sm' }, '← Back to Chart'),
      el('span', { className: 'small muted' }, '7 pages · vector SVG plates · selectable text')
    ),
    el('div', { className: 'row-wrap' },
      sizeSelect,
      el('button', {
        type: 'button',
        className: 'btn btn-primary btn-sm',
        dataset: { action: 'print-folio' },
        onClick: () => window.print()
      }, 'Print / Save as PDF')
    )
  );

  const name = personRecord.name || 'Birth Chart';
  const p = profileEnv.provenance;
  const f = profileEnv.frames;
  const u = profileEnv.uncertainty;
  const activeChapter = profileEnv.data.rightNow.chapterId
    ? profileEnv.data.chapters.find((c) => c.id === profileEnv.data.rightNow.chapterId)
    : null;
  const activeEntry = activeChapter
    ? ((activeChapter.resolved || []).map((id) => profileEnv.editorial?.[id]).find((e) => e?.headline) || resolveEntry(activeChapter.editorialId).entry)
    : null;

  function makePage(pageNum, title, bodyNodes) {
    return el('section', { className: 'folio-page', dataset: { folioPage: String(pageNum) } },
      el('header', { className: 'folio-page-head' },
        el('span', {}, `Open Birth Chart · ${name}`),
        el('span', {}, title)
      ),
      el('div', { className: 'folio-page-body' }, ...bodyNodes),
      el('footer', { className: 'folio-page-foot tabular' },
        el('span', {}, `As of ${formatIsoDateShort(asOf)} · ${p.engine}`),
        el('span', {}, `Page ${pageNum} of 7`)
      )
    );
  }

  // Page 1: Cover + Right Now + Colophon
  const page1 = makePage(1, 'Cover & Colophon', [
    el('div', { className: 'stack-2' },
      el('div', { className: 'kicker' }, 'Typeset Natal Folio'),
      el('h1', { className: 'folio-cover-title' }, name),
      el('p', { className: 'muted tabular' },
        [formatIsoDateShort(personRecord.date), formatBirthTimeBadge(personRecord.time), personRecord.place].filter(Boolean).join(' · ')
      )
    ),
    activeChapter
      ? el('div', { className: 'card-sunken stack-2' },
          el('div', { className: 'kicker kicker-transit' }, 'Right Now'),
          el('h2', { className: 'serif' }, activeEntry?.headline || activeChapter.lenses?.[0]?.label || activeChapter.editorialId),
          el('p', { className: 'small muted tabular' }, humanChapterDates(activeChapter)),
          activeEntry?.tension ? el('p', { className: 'serif' }, activeEntry.tension) : null,
          activeEntry?.question ? el('p', { className: 'hero-question' }, activeEntry.question) : null
        )
      : el('div', { className: 'card-sunken stack-2' },
          el('div', { className: 'kicker' }, 'Quiet Sky'),
          el('h2', { className: 'serif' }, 'No slow planet is close to this chart right now.'),
          el('p', { className: 'small muted' }, 'See Page 7 for upcoming chapters across the next 366 days.')
        ),
    el('div', { className: 'folio-colophon', dataset: { role: 'folio-colophon' } },
      el('div', { className: 'kicker' }, 'Colophon — Frames, Uncertainty & Provenance'),
      el('div', {}, el('strong', {}, 'Zodiac frames: '), `Human Design & Gene Keys: ${f.hd.label}${getHdCompare() && hdEnv.data.compare ? ` (with ${hdEnv.data.compare.frame.label} sidereal comparison, ${hdEnv.data.compare.frame.offsetDeg}°)` : ''} · Western Astrology: ${f.tropical.label} · Jyotish: ${f.vedic.label} (${f.vedic.offsetDeg}° offset)`),
      el('div', {}, el('strong', {}, 'House system: '),
        u.birthTime?.certainty === 'unknown'
          ? 'Not calculated (birth time unknown)'
          : (u.omitted?.includes('natal.tropical.houses')
              ? 'Omitted (no birth place or time)'
              : (formatHouseSystem(p.houseSystem) || 'Omitted (no birth place or time)'))
      ),
      el('div', {}, el('strong', {}, 'Birth-time certainty: '), `${u.birthTime.certainty}${u.birthTime.window ? ` (${u.birthTime.window.start}–${u.birthTime.window.end})` : u.birthTime.nominal ? ` (${u.birthTime.nominal})` : ''} — ${u.brief}`),
      el('div', {}, el('strong', {}, 'Fact counts: '), `${u.counts.invariant} hold all day · ${u.counts.timeSensitive} change with the birth time · ${u.counts.omitted} left out`),
      el('div', { className: 'mono' }, `${p.engine} · ${p.ephemeris} · contract ${p.contract} · corpus ${p.corpus} · ${profileEnv.id}`)
    )
  ]);

  // Pages 2–6: Five Vector SVG Plates, in the system order (Astrology → Human Design → Gene Keys → Places → Vedic)
  const plateSpecs = [
    { num: 2, title: 'Plate I · Tropical Astrology', svg: renderTropicalWheelPlate(tropEnv, { activeChapter: activeChapter || undefined, idPrefix: 'pf-tr', showName: false }) },
    { num: 3, title: 'Plate II · Human Design', svg: renderBodygraphPlate(hdEnv, { frame: getHdCompare() ? 'compare' : undefined, idPrefix: 'pf-hd', showName: false }) },
    { num: 4, title: 'Plate III · Gene Keys', svg: renderGeneKeysPlate(gkEnv, { idPrefix: 'pf-gk', showName: false }) },
    { num: 5, title: 'Plate IV · Places (Astrocartography)', svg: renderPlacesPlate(placesEnv, { idPrefix: 'pf-pl', showName: false }) },
    { num: 6, title: 'Plate V · Sidereal / Vedic (Jyotish)', svg: renderVedicPlate(vedicEnv, { style: prefs.vedicStyle || 'south', timing: timingEnv, idPrefix: 'pf-vd', showName: false }) }
  ];

  const platePages = plateSpecs.map((spec) => {
    const host = el('div', { className: 'folio-page-plate' });
    mountSvg(host, spec.svg);
    const page = makePage(spec.num, spec.title, [host]);
    page.classList.add('is-plate-page');
    return page;
  });

  // Page 7: Upcoming Timing & Notes Summary (skip expired past chapters unless none remain)
  const allChapters = timingEnv.data.chapters || [];
  const activeOrUpcoming = allChapters.filter((c) => c.phase !== 'past');
  const upcomingChapters = (activeOrUpcoming.length ? activeOrUpcoming : allChapters).slice(0, 6);
  const pinnedNotes = getLiveNotes().filter((n) => !n.personId || n.personId === personRecord.id).slice(0, 5);

  const page7 = makePage(7, 'Timing & Notebook Summary', [
    el('div', { className: 'stack-3' },
      el('div', { className: 'kicker' }, 'Active & Upcoming Chapters'),
      upcomingChapters.length
        ? el('ul', { className: 'pass-list' },
            ...upcomingChapters.map((ch) => {
              const e = resolveEntry(ch.editorialId).entry;
              return el('li', { className: 'card-sunken' },
                el('strong', { className: 'serif' }, e?.headline || ch.lenses?.[0]?.label || ch.editorialId),
                ' · ',
                el('span', { className: 'small muted tabular' }, humanChapterDates(ch)),
                e ? el('div', { className: 'small muted' }, formatTraditionTension(traditionName(e.tradition), e.tension)) : null
              );
            })
          )
        : el('p', { className: 'small muted' }, 'No slow-planet chapters recorded in this window.')
    ),
    el('div', { className: 'stack-3' },
      el('div', { className: 'kicker' }, 'Pinned Notebook Reflections'),
      pinnedNotes.length
        ? el('ul', { className: 'pass-list' },
            ...pinnedNotes.map((n) => el('li', { className: 'card-sunken small' },
              el('strong', { className: 'tabular' }, `${formatIsoDateShort(n.anchorDate || n.updatedAt)} · ${n.anchorLabel || n.anchorKind || 'Note'}`),
              el('p', {}, n.body.length > 260 ? `${n.body.slice(0, 260)}…` : n.body)
            ))
          )
        : el('p', { className: 'small muted' }, 'No notes saved yet for this chart.')
    )
  ]);

  pagesHost.append(page1, ...platePages, page7);

  container.append(
    el('div', { className: 'stack-4', dataset: { view: 'folio-print' } },
      toolbar,
      pagesHost
    )
  );
}
