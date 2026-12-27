/**
 * 1:1 Bonds & Relational Timing (`/bond`).
 *
 * Upgrades `/bond` with:
 * - Hero interactive **Composite Connection Bodygraph** reusing the
 *   `renderInteractiveBodygraph` + `pairModel` (--who-a teal, --who-b coral,
 *   diagonal stripe for Both, --who-bridged gold), with CSS-class legend swatches
 *   (ZERO inline `[style]` attributes) and honest birth-time uncertainty dashes.
 * - Collapsible "See each chart on its own" individual mini bodygraphs (lazy on open).
 * - Unified Slide-In Bond Detail Panel (`bond-details.js`) triggered by any gate,
 *   center, channel, legend pill, synastry row, Gene Keys chip, Jyotish Moons card,
 *   or Relational Timing overlap row — with context-matched reflection questions
 *   for the active Context Tab (`Romantic | Friend | Family | Co-founder`).
 * - Preserves strict invariants: ZERO compatibility scores/percentages,
 *   Gene Keys labels only with the genekeys.com credit, explicit per-person uncertainty attribution.
 */

import '../styles/hd-interactive.css';
import '../styles/timing-bond.css';
import '../styles/places-genekeys.css';
import '../lib/details/bond-details.js';
import { signInHref } from '../components/sign-in-form.js';
import { gkCredit, spectrumOfKey, triadText } from '../lib/gk-labels.js';

import {
  buildEnvelope,
  buildBondEnvelope,
  BOND_CONTEXTS,
  BODY_NAME
} from '@natal/contract';
import { el, clear, formatBirthTimeBadge, formatIsoDateShort, showToast } from '../lib/dom.js';
import {
  isCorpusLoaded,
  loadCorpus,
  getContractCorpus,
  resolveWithContext,
  traditionName
} from '../lib/corpus.js';
import { bondChannelNoteIds, bondChapterLabel, channelNameFor, joinHeadline, titleCase } from '../lib/human.js';
import {
  getState,
  getLivePeople,
  getActivePerson,
  savePerson,
  setBondPair,
  setBondEphemeral,
  toContractPerson,
  getNow,
  getTodayIso,
  savedBondContext,
  SAMPLE_CHARTS
} from '../lib/store.js';
import { hashParam, navigate, onRouteChange } from '../lib/router.js';
import { buildQuickPersonForm } from '../components/quick-person-form.js';
import { accountOutageNotice } from '../components/account-outage.js';
import { getResolvedTheme, onThemeChange } from '../lib/theme.js';
import {
  openDetail,
  registerScope,
  unregisterScope,
  refreshDetail
} from '../lib/detail-panel.js';
import { hideTooltip } from '../lib/tooltip.js';
import { renderInteractiveBodygraph, envelopeToHdModel } from '../components/hd-bodygraph.js';
import { pairModel } from '../lib/hd-pair.js';
import { openBirthDrawer } from './entry.js';
import { openNoteModal } from './note-modal.js';
import { openPromptCardSheet } from './prompt-cards.js';
import { openShareSheet } from './share-sheet.js';
import { openAskDrawer, openReadingSheet } from './readings.js';
import { buildConnectionsHeader } from './connections-header.js';

const CONTEXT_LABELS = Object.freeze({
  romantic: 'Romantic',
  friend: 'Friend',
  family: 'Family',
  cofounder: 'Co-founder'
});

const SNAPSHOT_STATE_LABELS = Object.freeze({
  'both-active': 'Both charts have an active slow-planet chapter today',
  'one-active': 'One chart has an active slow-planet chapter today',
  'both-quiet': 'Both charts are in a Quiet Sky today'
});

// Lightweight built-in reflection prompts matching `bond.timing.*` so `/bond`
// renders and switches `[data-role="context-question"]` synchronously without
// fetching `editorial-corpus` on cold mount.
const CONTEXT_REFLECTION_PROMPTS = Object.freeze({
  'both-active': Object.freeze({
    romantic: "Which part of this month's workload belongs to each person's own schedule?",
    friend: 'What low-effort check-in works well while both of you are busy?',
    family: 'Which topic is easier to cover once both sides state their current load?',
    cofounder: 'How do you keep personal bandwidth visible during busy product sprints?'
  }),
  'one-active': Object.freeze({
    romantic: 'What practical support helps the partner carrying the busier stretch?',
    friend: 'When one of you is in a busy stretch, what kind of company helps most?',
    family: 'How can the calmer side offer steady support without taking over?',
    cofounder: 'Which tasks can shift cleanly while one founder handles extra load?'
  }),
  'both-quiet': Object.freeze({
    romantic: 'What steady routine or shared plan fits a calmer stretch like this?',
    friend: 'What simple outing works well when neither of you is rushing?',
    family: 'Which practical family topic is easiest to settle while schedules are calm?',
    cofounder: 'Which foundational tasks can you finish while outside pressure is low?'
  })
});

// The contract names limited fields by key (structure.channels); say them in words.
const LIMIT_FIELD_LABELS = Object.freeze({
  'structure.channels': 'Human Design channel links',
  'structure.definition': 'combined Human Design definition',
  'structure.synastry': 'astrology aspects between the charts',
  'structure.geneKeys': 'Gene Keys pairings',
  'structure.vedic': 'Vedic matching',
  timeline: 'the shared timeline'
});

/**
 * The one plain sentence that opens the bond, before any count or practitioner term. It says how
 * the two charts meet, never how well: no number, no rating. When either birth time is not exact it
 * speaks only of links that hold across that person's window (the whole day for an unknown time),
 * and says so.
 * @param {{ nameA: string, nameB: string, channels?: Array, inexact?: Array<{ name: string, certainty: string }> }} o
 */
export function bondPlainLead({ nameA, nameB, channels = [], inexact = [] }) {
  const pair = `${nameA} and ${nameB}`;
  const held = inexact.length ? channels.filter((ch) => ch.sensitivity === 'invariant') : channels;
  const has = (...types) => held.some((ch) => types.includes(ch.type));
  const together = has('electromagnetic');
  const shared = has('companionship');
  const oneLeads = has('compromise', 'dominance');

  if (!together && !shared && !oneLeads) {
    return inexact.length
      ? `How ${pair} link up here depends on ${inexact.map((p) => `${p.name}’s`).join(' and ')} exact birth time${inexact.length > 1 ? 's' : ''}.`
      : `${pair} each keep to their own patterns here; no Human Design channel links them.`;
  }
  let lead;
  if (!together && !shared) {
    lead = `Where ${pair} meet here, one of them brings the whole pattern and sets the tone.`;
  } else {
    const parts = [];
    if (together) parts.push('complete some patterns together that neither carries alone');
    if (shared) parts.push(together ? 'share some they both already have' : 'share some patterns they both already have');
    if (oneLeads) parts.push('in others one of them sets the tone');
    lead = `${pair} ${parts.length > 1 ? `${parts.slice(0, -1).join(', ')}, and ${parts.at(-1)}` : parts[0]}.`;
  }
  if (!inexact.length) return lead;
  const span = inexact.map((p) => (p.certainty === 'unknown'
    ? `at any time on ${p.name}’s birth day`
    : `anywhere in the birth-time window given for ${p.name}`));
  return `${lead} This much holds ${span.join(' and ')}.`;
}

let activeBondCleanup = null;

function teardownBondView() {
  if (activeBondCleanup) {
    try { activeBondCleanup(); } catch {}
    activeBondCleanup = null;
  }
}

function plainLimitNote(note) {
  return String(note || '').replace(/It limits: (.+)\.$/, (_, list) =>
    `This limits ${list.split(/,\s*/).map((k) => LIMIT_FIELD_LABELS[k] || k.split('.').pop()).join(', ')}.`);
}

function buildNoteBlocks(entries, excludeQuestions = []) {
  const seenQuestions = new Set(
    excludeQuestions.map((q) => String(q || '').trim().toLowerCase()).filter(Boolean)
  );
  const blocks = [];
  for (const item of entries) {
    if (!item) continue;
    const { heading, tension, question, tradition } = item;
    if (!tension && !question) continue;
    const qNorm = question ? question.trim().toLowerCase() : '';
    const showQ = Boolean(question && !seenQuestions.has(qNorm));
    if (showQ) seenQuestions.add(qNorm);
    blocks.push(
      el('article', { className: 'interp-item' },
        heading
          ? el('div', { className: 'interp-head' },
              el('strong', { className: 'serif' }, heading),
              tradition ? el('span', { className: 'small muted' }, traditionName(tradition)) : null
            )
          : null,
        tension ? el('p', { className: 'small' }, tension) : null,
        showQ ? el('p', { className: 'interp-question', dataset: { role: 'context-question' } }, question) : null
      )
    );
  }
  return blocks;
}

/**
 * Build an opt-in "Notes & questions" disclosure with deduplicated reflection questions.
 */
function buildNotesDisclosure(entries, summaryLabel = 'Notes & questions', excludeQuestions = []) {
  const blocks = buildNoteBlocks(entries, excludeQuestions);
  if (!blocks.length) return null;
  return el('details', { className: 'interpretation-disclosure', dataset: { role: 'bond-notes-disclosure' } },
    el('summary', { className: 'interpretation-summary' }, summaryLabel),
    el('div', { className: 'interp-body interp-list' }, ...blocks)
  );
}

/**
 * Lazy wrapper for "Notes & questions" so cold `/bond` mount renders synchronously with
 * zero `editorial-corpus` fetch and hydrates notes only when the user opens a disclosure.
 */
function buildLazyNotesDisclosure({ entries, loadEntries, canLoad = false, summaryLabel = 'Notes & questions', excludeQuestions = [] }) {
  if (isCorpusLoaded()) {
    return buildNotesDisclosure(entries, summaryLabel, excludeQuestions);
  }
  if (!canLoad) return null;
  const body = el('div', { className: 'interp-body interp-list' });
  let loaded = false;
  const details = el('details', { className: 'interpretation-disclosure', dataset: { role: 'bond-notes-disclosure' } },
    el('summary', { className: 'interpretation-summary' }, summaryLabel),
    body
  );
  details.addEventListener('toggle', async () => {
    if (!details.open || loaded) return;
    if (!isCorpusLoaded()) {
      clear(body);
      body.append(el('p', { className: 'small muted' }, 'Loading notes…'));
      try { await loadCorpus(); } catch {}
    }
    if (!body.isConnected) return;
    loaded = isCorpusLoaded();
    clear(body);
    const blocks = buildNoteBlocks(loadEntries(), excludeQuestions);
    if (blocks.length) {
      body.append(...blocks);
    } else {
      body.append(el('p', { className: 'small muted' }, 'No notes available for this section.'));
    }
  });
  return details;
}

function collectCompositeUncertainty(hdModelA, hdModelB, bondEnv, pair) {
  const uncertainGates = new Set();
  const uncertainCenters = new Set();

  for (const model of [hdModelA, hdModelB]) {
    if (model?.uncertainGates instanceof Map) {
      for (const [g, info] of model.uncertainGates.entries()) {
        if (info?.timeSensitive) uncertainGates.add(Number(g));
      }
    }
    for (const ck of (model?.centers?.uncertainNames || [])) {
      // If neither person invariantly defines it together, mark uncertain on composite
      const aDef = hdModelA?.centers?.definedNames?.includes(ck);
      const bDef = hdModelB?.centers?.definedNames?.includes(ck);
      if (!aDef && !bDef && !pair.centerOwner(ck)) {
        uncertainCenters.add(ck);
      }
    }
  }
  for (const ch of (bondEnv?.data?.structure?.channels || [])) {
    if (ch.sensitivity === 'timeSensitive') {
      for (const g of (ch.gates || [])) uncertainGates.add(Number(g));
    }
  }
  return { uncertainGates, uncertainCenters };
}

// The `#overlap=` link last handled, so a redraw of the same page doesn't open it again. Any
// navigation forgets it: following the same link again, even from the Connections page itself,
// or coming back with Back, opens the window again. (This listener is registered at import, before
// the app's render listener, so the reset lands before the page redraws.)
let handledOverlapLink = null;
onRouteChange(() => {
  handledOverlapLink = null;
});

/**
 * `#overlap=<id>` (a shared-peak email's deep link): mark that window's row and open its detail.
 * Only the first 12 windows have rows; any other still opens its detail.
 */
export function focusOverlapFromHash(viewRoot, bondEnv) {
  const id = hashParam(window.location.hash, 'overlap');
  const link = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  if (!id || link === handledOverlapLink) return null;
  const timeline = bondEnv?.data?.timeline;
  if (!timeline) return null; // the timeline block says why it isn't shown (sign in, support, outage)
  handledOverlapLink = link;
  const idx = (timeline.overlaps || []).findIndex((ov) => ov.id === id);
  if (idx < 0) {
    showToast('That shared window is outside the \u00b1366-day window shown here.', 5000);
    return null;
  }
  const row = [...viewRoot.querySelectorAll('[data-overlap-id]')].find((n) => n.dataset.overlapId === id) || null;
  openDetail('bond', 'overlap', String(idx), { trigger: row });
  if (row) {
    row.classList.add('row-lit'); // after the panel opens, which clears the lit rows
    row.scrollIntoView?.({ behavior: 'auto', block: 'center' }); // a landing jump, not an animation
  }
  return idx;
}

export function renderBondView(container, opts = {}) {
  teardownBondView();
  clear(container);

  renderBondViewReady(container, opts);
}

function renderBondViewReady(container, { keepPanel = false, showInlinePersonB = false } = {}) {
  teardownBondView();
  clear(container);

  const state = getState();
  const people = getLivePeople();
  const activePerson = getActivePerson();

  // Support share URL ephemeral pair or saved people
  let personA = state.bondEphemeral?.a || null;
  let personB = state.bondEphemeral?.b || null;
  let context = state.bondEphemeral?.context || state.bondPair.context || 'romantic';
  if (!BOND_CONTEXTS.includes(context)) context = 'romantic';

  // Legacy OHD connect invite (`/?d=...&connect=1`) seeds Person B and pairs with
  // the viewer's saved chart (Person A) automatically once available.
  if (!personA && personB && (people.length || activePerson)) {
    personA = people.find((p) => p.isSelf) || activePerson || people[0];
  }

  if (!personA && !personB) {
    personA = people.find((p) => p.id === state.bondPair.aId) || activePerson || people[0] || null;
    personB = people.find((p) => p.id === state.bondPair.bId && p.id !== personA?.id)
      || people.find((p) => p.id !== personA?.id)
      || null;
    // Nobody has picked a pair or a tab yet: start from how the two are saved as related, not from
    // the store's initial "Romantic". Once a pair is set (a link, a tab, a button), its context stands.
    // The same goes when the stored pair isn't the one on show (someone in it was deleted).
    if (!personB || (state.bondPair.aId ?? null) !== (personA?.id ?? null) || state.bondPair.bId !== personB.id) {
      context = personA && personB ? savedBondContext(personA, personB) : 'friend';
    }
  }

  const hasPair = Boolean(personA && personB);
  // Switching a person: a context that only follows the saved relationship follows the new pair's;
  // any other context stays.
  const contextFor = (a, b) => (hasPair && a && b && context === savedBondContext(personA, personB) ? savedBondContext(a, b) : context);
  const header = buildConnectionsHeader({
    activeMode: 'pair',
    subtitle: 'Shared patterns and timing between two people.',
    cta: hasPair
      ? el('button', {
          type: 'button',
          className: 'btn btn-subtle btn-sm connections-header-cta',
          dataset: { action: 'bond-add-person' },
          onClick: () => renderBondViewReady(container, { keepPanel: false, showInlinePersonB: !showInlinePersonB })
        }, showInlinePersonB ? 'Close Person B form' : '+ Compare with someone new')
      : null
  });

  // When Person A is already loaded (even with only 1 saved or active chart) and Person B is missing:
  // show Person A alongside an inline Person B birth-entry form — NEVER a dead-end wall!
  if (personA && !personB) {
    const inlinePersonBForm = buildQuickPersonForm({
      heading: 'Enter Person B',
      subtitle: 'Add their birth details to compare right away — optionally save them to People.',
      submitLabel: 'Compare charts',
      defaultSave: true,
      onSubmit: ({ person, saveToPeople }) => {
        if (saveToPeople) {
          const savedB = savePerson({ ...person, isSelf: false }, { makeActive: false });
          if (personA.id) {
            setBondPair({ aId: personA.id, bId: savedB.id, context });
          } else {
            setBondEphemeral({ a: personA, b: savedB, context });
          }
          showToast(`Saved ${savedB.name} and comparing charts.`);
        } else {
          setBondEphemeral({ a: personA, b: person, context });
          showToast(`Comparing with ${person.name}.`);
        }
        renderBondView(container);
      }
    });

    container.append(
      el('div', { className: 'stack-5', dataset: { view: 'bond' } },
        header,
        el('div', { className: 'bond-inline-setup', dataset: { role: 'bond-inline-person-b' } },
          el('section', { className: 'card stack-3 bond-person-a-card' },
            el('div', { className: 'kicker' }, 'Person A (Your Active Chart)'),
            el('h2', { className: 'serif' }, personA.name || 'Active Chart'),
            el('div', { className: 'small muted tabular' },
              [formatIsoDateShort(personA.date), formatBirthTimeBadge(personA.time), personA.place].filter(Boolean).join(' · ')
            ),
            people.length > 1
              ? el('div', { className: 'field' },
                  el('label', { className: 'field-label', for: 'bond-inline-a' }, 'Switch Person A'),
                  el('select', {
                    id: 'bond-inline-a',
                    className: 'select',
                    onChange: (e) => {
                      setBondPair({ aId: e.target.value, bId: null, context });
                      renderBondView(container);
                    }
                  }, ...people.map((p) => el('option', { value: p.id, selected: p.id === personA.id }, p.name)))
                )
              : null,
            el('div', { className: 'row-wrap' },
              el('button', {
                type: 'button',
                className: 'btn btn-subtle btn-sm',
                dataset: { action: 'load-sample-bond-people' },
                onClick: () => {
                  const sampleB = savePerson({ ...SAMPLE_CHARTS[2].person, isSelf: false }, { makeActive: false });
                  const withSample = state.bondEphemeral ? context : savedBondContext(personA, sampleB);
                  if (personA.id) {
                    setBondPair({ aId: personA.id, bId: sampleB.id, context: withSample });
                  } else {
                    setBondEphemeral({ a: personA, b: sampleB, context: withSample });
                  }
                  showToast(`Comparing with sample chart (${sampleB.name}).`);
                  renderBondView(container);
                }
              }, 'Or try with a sample (Sam)')
            )
          ),
          el('section', { className: 'card stack-3' }, inlinePersonBForm)
        )
      )
    );
    return;
  }

  // Zero people loaded (or incoming OHD invite before Person A exists)
  if (!personA || !personB) {
    const inviteGuest = !personA && personB ? personB : null;
    container.append(
      el('div', { className: 'stack-5', dataset: { view: 'bond' } },
        header,
        el('section', { className: 'card stack-3 bond-empty', dataset: { role: inviteGuest ? 'bond-connect-invite' : 'bond-empty' } },
          el('h2', { className: 'serif' }, inviteGuest
            ? `Compare charts with ${inviteGuest.name || 'this person'}`
            : 'Choose two people to connect'),
          el('p', { className: 'muted' }, inviteGuest
            ? `${inviteGuest.name || 'Someone'} shared a chart to compare with yours. Enter your birth details to view your connection.`
            : 'Enter your birth chart first — then enter or pick Person B right on this page, or load a sample pair.'),
          el('div', { className: 'row-wrap' },
            el('button', {
              type: 'button',
              className: 'btn btn-primary btn-sm',
              onClick: () => openBirthDrawer({
                title: inviteGuest ? 'Your birth details' : 'Enter Person A',
                showRelationship: !inviteGuest,
                onSaved: (saved) => {
                  if (inviteGuest) {
                    setBondEphemeral({ a: saved, b: inviteGuest, context });
                  }
                  renderBondView(container);
                }
              })
            }, inviteGuest ? 'Enter your birth details' : 'Enter Person A'),
            el('button', {
              type: 'button',
              className: 'btn btn-subtle btn-sm',
              dataset: { action: 'load-sample-bond-people' },
              onClick: () => {
                if (inviteGuest) {
                  const a = savePerson(SAMPLE_CHARTS[0].person, { makeActive: true });
                  setBondEphemeral({ a, b: inviteGuest, context });
                  showToast(`Comparing Ingrid Solheim with ${inviteGuest.name || 'shared chart'}.`);
                } else {
                  const a = savePerson(SAMPLE_CHARTS[0].person, { makeActive: false });
                  const b = savePerson({ ...SAMPLE_CHARTS[2].person, isSelf: false }, { makeActive: false });
                  setBondPair({ aId: a.id, bId: b.id, context: savedBondContext(a, b) });
                  showToast('Loaded sample pair (exact + unknown time).');
                }
                renderBondView(container);
              }
            }, inviteGuest ? 'Try with sample (Ingrid)' : 'Load sample pair (Ingrid & Sam)')
          )
        )
      )
    );
    return;
  }

  // Selector bar for Person A + Person B (with inline "+ Enter someone new" option!)
  const inlineNewForm = showInlinePersonB
    ? el('div', { className: 'bond-inline-drawer', dataset: { role: 'bond-inline-person-b' } },
        buildQuickPersonForm({
          heading: 'Compare with someone new',
          subtitle: `Comparing against ${personA.name || 'Person A'}.`,
          submitLabel: 'Compare charts',
          defaultSave: true,
          showCancel: true,
          onCancel: () => renderBondViewReady(container, { keepPanel: false, showInlinePersonB: false }),
          onSubmit: ({ person, saveToPeople }) => {
            if (saveToPeople) {
              const savedB = savePerson({ ...person, isSelf: false }, { makeActive: false });
              if (personA.id) {
                setBondPair({ aId: personA.id, bId: savedB.id, context: contextFor(personA, savedB) });
              } else {
                setBondEphemeral({ a: personA, b: savedB, context: contextFor(personA, savedB) });
              }
              showToast(`Saved ${savedB.name} and updated comparison.`);
            } else {
              setBondEphemeral({ a: personA, b: person, context: contextFor(personA, person) });
              showToast(`Comparing with ${person.name}.`);
            }
            renderBondView(container);
          }
        })
      )
    : null;

  const selectorCard = !state.bondEphemeral
    ? el('section', { className: 'card stack-3' },
        el('div', { className: 'bond-selectors' },
          el('div', { className: 'field' },
            el('label', { className: 'field-label', for: 'bond-a' }, 'Person A'),
            el('select', {
              id: 'bond-a',
              className: 'select',
              dataset: { control: 'bond-person-a' },
              onChange: (e) => {
                // Picking the person already in the other slot swaps the two; it is the same pair.
                if (e.target.value === personB.id && !personA.id) setBondEphemeral({ a: personB, b: personA, context });
                else if (e.target.value === personB.id) setBondPair({ aId: personB.id, bId: personA.id, context });
                else setBondPair({ aId: e.target.value, bId: personB.id, context: contextFor(people.find((p) => p.id === e.target.value), personB) });
                renderBondView(container);
              }
            }, ...people.map((p) => el('option', { value: p.id, selected: p.id === personA.id }, `${p.name} (${formatBirthTimeBadge(p.time)})`)))
          ),
          el('div', { className: 'field' },
            el('label', { className: 'field-label', for: 'bond-b' }, 'Person B'),
            el('select', {
              id: 'bond-b',
              className: 'select',
              dataset: { control: 'bond-person-b' },
              onChange: (e) => {
                if (e.target.value === '__new__') {
                  renderBondViewReady(container, { keepPanel: false, showInlinePersonB: true });
                  return;
                }
                if (e.target.value === personA.id) setBondPair({ aId: personB.id, bId: personA.id, context });
                else setBondPair({ aId: personA.id, bId: e.target.value, context: contextFor(personA, people.find((p) => p.id === e.target.value)) });
                renderBondView(container);
              }
            },
              ...people.map((p) => el('option', { value: p.id, selected: p.id === personB.id }, `${p.name} (${formatBirthTimeBadge(p.time)})`)),
              el('option', { value: '__new__' }, '+ Enter someone new…')
            )
          )
        ),
        inlineNewForm
      )
    : el('section', { className: 'card stack-3' },
        el('div', { className: 'row-between' },
          el('div', { className: 'small muted' },
            `Comparing ${personA.name || 'Person A'} & ${personB.name || 'Person B'} (unsaved comparison)`
          ),
          el('div', { className: 'row-wrap' },
            !personB.id
              ? el('button', {
                  type: 'button',
                  className: 'btn btn-subtle btn-sm',
                  onClick: () => {
                    const savedB = savePerson({ ...personB, isSelf: false }, { makeActive: false });
                    if (personA.id) setBondPair({ aId: personA.id, bId: savedB.id, context });
                    else setBondEphemeral({ a: personA, b: savedB, context });
                    showToast(`Saved ${savedB.name} to Saved People.`);
                    renderBondView(container);
                  }
                }, `Save ${personB.name || 'Person B'}`)
              : null,
            people.length >= 2
              ? el('button', {
                  type: 'button',
                  className: 'btn btn-ghost btn-sm',
                  onClick: () => {
                    setBondEphemeral(null);
                    renderBondView(container);
                  }
                }, 'Pick from Saved People')
              : null
          )
        ),
        inlineNewForm
      );

  // 4 Context Tabs
  const contextTabs = el('div', {
    className: 'segmented',
    role: 'tablist',
    'aria-label': 'Relationship context',
    dataset: { role: 'bond-context-tabs' }
  },
    ...BOND_CONTEXTS.map((ctx) => el('button', {
      type: 'button',
      role: 'tab',
      'aria-selected': String(ctx === context),
      className: `seg-btn${ctx === context ? ' is-active' : ''}`,
      dataset: { bondContext: ctx },
      onClick: () => {
        if (state.bondEphemeral) {
          state.bondEphemeral = { ...state.bondEphemeral, context: ctx };
        } else {
          setBondPair({ aId: personA.id, bId: personB.id, context: ctx });
        }
        renderBondView(container, { keepPanel: true });
      }
    }, CONTEXT_LABELS[ctx]))
  );

  // Compute Bond Envelope + HD models for Composite Connection Bodygraph
  const now = getNow();
  const asOf = getTodayIso();
  const corpus = getContractCorpus();
  const contractA = toContractPerson(personA);
  const contractB = toContractPerson(personB);
  const ent = state.auth.entitlements;

  const bondEnv = buildBondEnvelope({
    a: contractA,
    b: contractB,
    context,
    now,
    asOf,
    detail: 'standard',
    houseSystem: state.prefs.houseSystem,
    entitlements: ent,
    includeTiming: true,
    corpus,
    origin: window.location.origin
  });

  const hdEnvA = buildEnvelope({
    kind: 'chart',
    system: 'hd',
    person: contractA,
    now,
    asOf,
    detail: 'standard',
    houseSystem: state.prefs.houseSystem,
    origin: window.location.origin
  });
  const hdEnvB = buildEnvelope({
    kind: 'chart',
    system: 'hd',
    person: contractB,
    now,
    asOf,
    detail: 'standard',
    houseSystem: state.prefs.houseSystem,
    origin: window.location.origin
  });

  const hdModelA = envelopeToHdModel(hdEnvA);
  const hdModelB = envelopeToHdModel(hdEnvB);
  const pair = pairModel(hdModelA, hdModelB);
  const { uncertainGates, uncertainCenters } = collectCompositeUncertainty(hdModelA, hdModelB, bondEnv, pair);

  const nameA = bondEnv.subject[0].name || 'Person A';
  const nameB = bondEnv.subject[1].name || 'Person B';
  const uA = bondEnv.uncertainty[0];
  const uB = bondEnv.uncertainty[1];
  const hasAnyUncertainty = uA.birthTime.certainty !== 'exact' || uB.birthTime.certainty !== 'exact';

  // Explicit Uncertainty Banner stating WHOSE approximate/unknown birth time limits this bond.
  // Omit exact-time people and omit the banner completely when both people have exact times.
  const limitNotes = hasAnyUncertainty
    ? (bondEnv.data.limits || [])
        .filter((l) => l.who === 'both' || l.certainty !== 'exact')
        .map((l) => plainLimitNote(l.note))
    : [];
  const uncertaintyBanner = (hasAnyUncertainty && limitNotes.length > 0)
    ? el('section', { className: 'card-uncertain stack-2', dataset: { role: 'bond-uncertainty' } },
        el('div', { className: 'kicker' }, 'Whose Birth-Time Uncertainty Limits This Bond'),
        el('p', { className: 'small muted' }, 'Every bond fact takes the weaker birth-time certainty of the two people.'),
        el('ul', { className: 'uncertainty-notes' }, ...limitNotes.map((n) => el('li', {}, n)))
      )
    : null;

  // Toolbar: Reading, Ask, Note; copying for an AI and the bond link sit under Share.
  const copyForAi = async () => {
    let envForCard = bondEnv;
    if (!isCorpusLoaded()) {
      try { await loadCorpus(); } catch {}
      const loadedCorpus = getContractCorpus();
      if (loadedCorpus) {
        try {
          envForCard = buildBondEnvelope({
            a: contractA,
            b: contractB,
            context,
            now,
            asOf,
            detail: 'standard',
            houseSystem: state.prefs.houseSystem,
            entitlements: ent,
            includeTiming: true,
            corpus: loadedCorpus,
            origin: window.location.origin
          });
        } catch {}
      }
    }
    openPromptCardSheet({ task: 'bond', envelope: envForCard });
  };
  // The other person never agreed to be in this link, so it starts with both people hidden.
  const copyBondLink = () => openShareSheet(
    { route: 'bond', a: contractA, b: contractB, refA: bondEnv.subject[0].ref, refB: bondEnv.subject[1].ref, context },
    { hideDetails: true, hideNames: true }
  );

  const shareItems = [];
  const shareMenu = el('div', { className: 'menu-popover bond-share-popover hidden', role: 'menu', id: 'bond-share-menu', dataset: { role: 'bond-share-menu' } });
  const shareBtn = el('button', {
    type: 'button',
    className: 'btn btn-subtle btn-sm',
    'aria-haspopup': 'menu',
    'aria-expanded': 'false',
    'aria-controls': 'bond-share-menu',
    dataset: { action: 'bond-share-menu' },
    onClick: (e) => {
      e.stopPropagation();
      if (shareMenu.classList.contains('hidden')) openShare();
      else closeShare();
    }
  }, 'Share ▾');
  function openShare({ focusFirst = false } = {}) {
    shareMenu.classList.remove('hidden');
    shareBtn.setAttribute('aria-expanded', 'true');
    if (focusFirst) shareItems[0]?.focus?.();
  }
  function closeShare({ refocus = false } = {}) {
    if (shareMenu.classList.contains('hidden')) return;
    shareMenu.classList.add('hidden');
    shareBtn.setAttribute('aria-expanded', 'false');
    if (refocus) shareBtn.focus?.();
  }
  const shareItem = (action, label, fn, describedBy = null) => {
    const b = el('button', {
      type: 'button',
      role: 'menuitem',
      className: 'menu-popover-item',
      'aria-describedby': describedBy,
      dataset: { action },
      onClick: () => { closeShare(); fn(); }
    }, label);
    shareItems.push(b);
    return b;
  };
  shareMenu.append(
    shareItem('bond-copy-link', 'Copy bond link', copyBondLink, 'bond-link-privacy'),
    // What the link carries, said where it is copied. It matches how the share sheet opens: both hidden.
    el('p', { className: 'bond-share-note', role: 'none', id: 'bond-link-privacy', dataset: { role: 'bond-link-privacy' } },
      'Starts with both people’s names, birth dates, times and places left out, so it opens only where both are saved. ' +
      'It still carries a code made from each birth, and someone determined could work the birth out from it. ' +
      'If you choose to show the details, anyone with the link can read them.'
    ),
    shareItem('bond-prompt-card', 'Copy for AI', copyForAi)
  );
  shareBtn.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); openShare({ focusFirst: true }); }
  });
  shareMenu.addEventListener('keydown', (e) => {
    const i = shareItems.indexOf(document.activeElement);
    if (e.key === 'Escape') { e.preventDefault(); closeShare({ refocus: true }); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); shareItems[(i + 1) % shareItems.length]?.focus?.(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); shareItems[(i - 1 + shareItems.length) % shareItems.length]?.focus?.(); }
    else if (e.key === 'Tab') closeShare();
  });
  const onShareDocClick = (e) => {
    if (!shareMenu.isConnected) return document.removeEventListener('click', onShareDocClick);
    if (!e.target?.closest?.('[data-role="bond-share-wrap"]')) closeShare();
  };
  document.addEventListener('click', onShareDocClick);

  const actionBar = el('div', { className: 'bond-toolbar', role: 'group', 'aria-label': 'Bond actions' },
    el('button', {
      type: 'button',
      className: 'btn btn-primary btn-sm',
      dataset: { action: 'bond-reading' },
      onClick: () => openReadingSheet({
        workflow: 'bond_synthesis',
        person: contractA,
        other: contractB,
        personId: personA.id || null,
        otherPersonId: personB.id || null,
        anchorId: bondEnv.id,
        anchorTitle: `${nameA} & ${nameB} (${CONTEXT_LABELS[context]})`,
        context,
        envelope: bondEnv
      })
    }, 'Reading'),
    el('button', {
      type: 'button',
      className: 'btn btn-subtle btn-sm',
      dataset: { action: 'bond-ask' },
      onClick: () => openAskDrawer({
        envelope: bondEnv,
        targetLabel: `${nameA} & ${nameB}`,
        cardTask: 'bond',
        person: personA,
        other: personB,
        focus: { kind: 'bond', context }
      })
    }, 'Ask'),
    el('button', {
      type: 'button',
      className: 'btn btn-subtle btn-sm',
      dataset: { action: 'bond-pin-note' },
      onClick: () => openNoteModal({
        personId: personA.id || null,
        otherPersonId: personB.id || null,
        anchorKind: 'bond',
        anchorId: bondEnv.id,
        anchorLabel: `${nameA} & ${nameB} · ${CONTEXT_LABELS[context]}`,
        anchorDate: asOf
      })
    }, 'Note'),
    el('div', { className: 'menu-wrap', dataset: { role: 'bond-share-wrap' } }, shareBtn, shareMenu)
  );

  // ---------- Hero Composite Connection Bodygraph ----------
  const compositeGraphHost = el('div', { className: 'bond-composite-graph', dataset: { role: 'bond-composite-graph' } });
  let compositeApi = null;
  let miniApiA = null;
  let miniApiB = null;

  const miniHostA = el('div', { className: 'bond-mini-graph', dataset: { role: 'bond-mini-a' } });
  const miniHostB = el('div', { className: 'bond-mini-graph', dataset: { role: 'bond-mini-b' } });

  function mountCompositeGraph() {
    compositeApi?.destroy?.();
    compositeApi = renderInteractiveBodygraph(compositeGraphHost, hdModelA, {
      composite: {
        chartA: hdModelA,
        chartB: hdModelB,
        labelA: nameA,
        labelB: nameB,
        uncertainGates,
        uncertainCenters
      },
      animate: false,
      theme: getResolvedTheme()
    });
  }

  function mountIndividualMinisIfOpen() {
    if (!individualsDisclosure.open) return;
    const theme = getResolvedTheme();
    miniApiA?.destroy?.();
    miniApiB?.destroy?.();
    miniApiA = renderInteractiveBodygraph(miniHostA, hdModelA, { compact: true, theme });
    miniApiB = renderInteractiveBodygraph(miniHostB, hdModelB, { compact: true, theme });
  }

  const legendRow = el('div', { className: 'composite-legend', role: 'group', 'aria-label': 'Composite bodygraph legend' },
    el('button', { type: 'button', className: 'conn-legend-btn', dataset: { detail: 'person:a' } },
      el('span', { className: 'conn-swatch who-a', 'aria-hidden': 'true' }),
      nameA
    ),
    el('button', { type: 'button', className: 'conn-legend-btn', dataset: { detail: 'person:b' } },
      el('span', { className: 'conn-swatch who-b', 'aria-hidden': 'true' }),
      nameB
    ),
    el('button', { type: 'button', className: 'conn-legend-btn', dataset: { detail: 'conntype:companionship' } },
      el('span', { className: 'conn-swatch who-both', 'aria-hidden': 'true' }),
      'Both carry it'
    ),
    el('button', { type: 'button', className: 'conn-legend-btn', dataset: { detail: 'conntype:electromagnetic' } },
      el('span', { className: 'conn-swatch who-bridged', 'aria-hidden': 'true' }),
      'Made together'
    )
  );

  const individualsDisclosure = el('details', {
    className: 'composite-individuals interpretation-disclosure',
    dataset: { role: 'bond-individuals' }
  },
    el('summary', { className: 'interpretation-summary' }, 'See each chart on its own'),
    el('div', { className: 'interp-body bond-individuals-grid' },
      el('div', { className: 'bond-individual-card' },
        el('button', { type: 'button', className: 'dlink bond-ind-head', dataset: { detail: 'person:a' } },
          el('span', { className: 'conn-swatch who-a', 'aria-hidden': 'true' }),
          el('span', {}, nameA),
          el('span', { className: 'dl-sub' }, hdModelA.type?.name || 'Varies by time')
        ),
        miniHostA
      ),
      el('div', { className: 'bond-individual-card' },
        el('button', { type: 'button', className: 'dlink bond-ind-head', dataset: { detail: 'person:b' } },
          el('span', { className: 'conn-swatch who-b', 'aria-hidden': 'true' }),
          el('span', {}, nameB),
          el('span', { className: 'dl-sub' }, hdModelB.type?.name || 'Varies by time')
        ),
        miniHostB
      )
    )
  );

  individualsDisclosure.addEventListener('toggle', () => {
    if (individualsDisclosure.open) {
      mountIndividualMinisIfOpen();
    } else {
      miniApiA?.destroy?.();
      miniApiB?.destroy?.();
      miniApiA = null;
      miniApiB = null;
      clear(miniHostA);
      clear(miniHostB);
    }
  });

  // ---------- Structural Bond Cards (facts first, interactive click-to-inspect + opt-in notes) ----------
  const s = bondEnv.data.structure;

  // Quick channel-type tally to balance the Composite Hero right column cleanly
  const chCounts = { electromagnetic: 0, compromise: 0, dominance: 0, companionship: 0 };
  for (const ch of (s.channels || [])) {
    if (ch.type in chCounts) chCounts[ch.type]++;
  }
  const centersTogetherLabel = s.definition.id
    ? `${s.definition.definedTogether} of 9`
    : `${s.definition.range[0]}–${s.definition.range[1]} of 9`;
  const plainLead = bondPlainLead({
    nameA,
    nameB,
    channels: s.channels,
    inexact: [[nameA, uA], [nameB, uB]]
      .map(([name, u]) => ({ name, certainty: u.birthTime.certainty }))
      .filter((p) => p.certainty !== 'exact')
  });

  const heroSummaryGrid = el('div', { className: 'bond-hero-stats', dataset: { role: 'bond-hero-stats' } },
    el('button', { type: 'button', className: 'bond-stat-tile', dataset: { detail: 'definition:self' } },
      el('span', { className: 'bond-stat-val tabular' }, centersTogetherLabel),
      el('span', { className: 'bond-stat-label' }, 'Centers defined'),
      el('span', { className: 'bond-stat-plain' }, 'With both charts together')
    ),
    el('button', { type: 'button', className: 'bond-stat-tile', dataset: { detail: 'conntype:electromagnetic' } },
      el('span', { className: 'bond-stat-val tabular' }, String(chCounts.electromagnetic)),
      el('span', { className: 'bond-stat-label' }, 'Electromagnetic'),
      el('span', { className: 'bond-stat-plain' }, 'Completed together')
    ),
    el('button', { type: 'button', className: 'bond-stat-tile', dataset: { detail: 'conntype:companionship' } },
      el('span', { className: 'bond-stat-val tabular' }, String(chCounts.companionship)),
      el('span', { className: 'bond-stat-label' }, 'Companionship'),
      el('span', { className: 'bond-stat-plain' }, 'Both already have it')
    ),
    el('button', { type: 'button', className: 'bond-stat-tile', dataset: { detail: 'conntype:compromise' } },
      el('span', { className: 'bond-stat-val tabular' }, String(chCounts.compromise + chCounts.dominance)),
      el('span', { className: 'bond-stat-label' }, 'Dominance & Compromise'),
      el('span', { className: 'bond-stat-plain' }, 'One sets the tone')
    )
  );

  const compositeHero = el('section', { className: 'card bond-composite-hero', dataset: { role: 'bond-composite-hero' } },
    el('div', { className: 'bond-hero-figure' }, compositeGraphHost),
    el('div', { className: 'bond-hero-info stack-3' },
      el('div', {},
        el('div', { className: 'kicker' }, 'Composite Connection Bodygraph'),
        el('h2', { className: 'serif' }, `${nameA} & ${nameB}`)
      ),
      el('p', { className: 'bond-lead', dataset: { role: 'bond-lead' } }, plainLead),
      el('p', { className: 'small muted' }, 'One body, both charts — each half-channel colored by who brings it. Click any gate, center, channel, or legend item to inspect.'),
      legendRow,
      heroSummaryGrid,
      el('div', { className: 'row-wrap' },
        el('button', {
          type: 'button',
          className: 'btn btn-subtle btn-sm',
          dataset: { detail: 'definition:self' }
        }, 'Combined definition ›')
      ),
      hasAnyUncertainty
        ? el('p', { className: 'small muted bond-composite-unc-note' }, 'Solid placements hold across the whole birth-time window; dashed outlines mark time-sensitive gates or centers noted above.')
        : null,
      individualsDisclosure
    )
  );

  function collectHdNoteEntries() {
    const entries = [];
    const defEntry = s.definition.id ? resolveWithContext(s.definition.id, context).entry : null;
    if (defEntry) {
      entries.push({
        heading: `${s.definition.definedTogether} of 9 centers defined together`,
        tension: defEntry.tension,
        question: defEntry.question,
        tradition: defEntry.tradition
      });
    }
    for (const ch of s.channels.slice(0, 8)) {
      const chRes = bondChannelNoteIds(ch).map((id) => resolveWithContext(id, context).entry).find(Boolean);
      if (!chRes) continue;
      const chName = channelNameFor(ch.gates);
      const chLabel = `${ch.gates.join('–')}${chName ? ` ${chName}` : ''}`;
      const seen = entries.find((n) => n.entryId === chRes.id);
      if (seen) {
        seen.labels.push(chLabel);
        seen.heading = `Channels ${seen.labels.join(', ')} (${seen.type})`;
      } else {
        entries.push({
          entryId: chRes.id,
          labels: [chLabel],
          type: titleCase(ch.type),
          heading: `Channel ${chLabel} (${titleCase(ch.type)})`,
          tension: chRes.tension,
          question: chRes.question,
          tradition: chRes.tradition
        });
      }
    }
    return entries;
  }

  const hdNoteEntries = isCorpusLoaded() ? collectHdNoteEntries() : [];
  const defRes = s.definition.id && isCorpusLoaded() ? resolveWithContext(s.definition.id, context).entry : null;
  const hdHeading = s.definition.id
    ? joinHeadline(`${s.definition.definedTogether} of 9 centers defined together`, defRes?.headline)
    : `${s.definition.range[0]}–${s.definition.range[1]} of 9 centers defined (varies by birth time)`;

  const channelRows = s.channels.slice(0, 8).map((ch) => {
    const chName = channelNameFor(ch.gates);
    const chLabel = `${ch.gates.join('–')}${chName ? ` ${chName}` : ''}`;
    const chKey = [...ch.gates].sort((a, b) => a - b).join('-');
    const heldText = ch.held === 'both' ? 'Both' : ch.held === 'a' ? nameA : nameB;
    const tr = el('tr', {
      className: 'bond-clickable-row',
      role: 'button',
      tabindex: '0',
      dataset: { detail: `channel:${chKey}`, channelKey: chKey }
    },
      el('td', { className: `fact-body-cell tabular${ch.sensitivity === 'timeSensitive' ? ' is-ts' : ''}` }, chLabel),
      el('td', {}, titleCase(ch.type)),
      el('td', { className: 'small muted' }, `${heldText}${ch.sensitivity === 'timeSensitive' ? '*' : ''}`)
    );
    tr.addEventListener('pointerenter', (e) => {
      if (e.pointerType !== 'touch') compositeApi?.highlightChannel?.(chKey);
    });
    tr.addEventListener('pointerleave', (e) => {
      if (e.pointerType !== 'touch') compositeApi?.highlightChannel?.(null);
    });
    return tr;
  });

  const hdCard = el('section', { className: 'card stack-3 bond-card', dataset: { role: 'bond-hd' } },
    el('div', { className: 'bond-card-head' },
      el('div', {},
        el('div', { className: 'kicker' }, 'Human Design Connection'),
        el('h2', {
          className: 'serif bond-clickable-heading',
          role: 'button',
          tabindex: '0',
          dataset: { detail: 'definition:self' }
        }, hdHeading)
      ),
      el('span', { className: 'badge' }, 'Human Design')
    ),
    channelRows.length
      ? el('div', { className: 'table-scroll' },
          el('table', { className: 'facts-table bond-hd-table' },
            el('thead', {},
              el('tr', {},
                el('th', {}, 'Channel'),
                el('th', {}, 'Link'),
                el('th', {}, 'Held by')
              )
            ),
            el('tbody', {}, ...channelRows)
          )
        )
      : el('p', { className: 'small muted' }, 'No invariant channel links found between these two charts.'),
    buildLazyNotesDisclosure({
      entries: hdNoteEntries,
      loadEntries: collectHdNoteEntries,
      canLoad: Boolean(s.definition.id || s.channels.length)
    })
  );

  // 2. Tropical Synastry (Top 3 tightest personal aspects)
  function collectSynNoteEntries() {
    const entries = [];
    for (const asp of s.synastry) {
      const aspRes = resolveWithContext(asp.id, context).entry;
      if (!aspRes) continue;
      const aspectLabel = `${nameA}’s ${BODY_NAME[asp.a] || asp.a} ${asp.aspect} ${nameB}’s ${BODY_NAME[asp.b] || asp.b}`;
      entries.push({
        heading: joinHeadline(aspectLabel, aspRes.headline),
        tension: aspRes.tension,
        question: aspRes.question,
        tradition: aspRes.tradition
      });
    }
    return entries;
  }

  const synNoteEntries = isCorpusLoaded() ? collectSynNoteEntries() : [];
  const synRows = s.synastry.map((asp) => {
    const aspectLabel = `${nameA}’s ${BODY_NAME[asp.a] || asp.a} ${asp.aspect} ${nameB}’s ${BODY_NAME[asp.b] || asp.b}`;
    return el('tr', {
      className: 'bond-clickable-row',
      role: 'button',
      tabindex: '0',
      dataset: { detail: `synastry:${asp.a}|${asp.aspect}|${asp.b}` }
    },
      el('td', { className: asp.sensitivity === 'timeSensitive' ? 'is-ts' : '' }, aspectLabel),
      el('td', { className: 'tabular muted' }, `${asp.orbDeg}°`)
    );
  });

  const synCard = el('section', { className: 'card stack-3 bond-card', dataset: { role: 'bond-synastry' } },
    el('div', { className: 'bond-card-head' },
      el('div', {},
        el('div', { className: 'kicker' }, 'Tropical Synastry (Top 3)'),
        el('h2', { className: 'serif' }, 'Closest Personal Aspects')
      ),
      el('span', { className: 'badge' }, 'Western astrology')
    ),
    synRows.length
      ? el('div', { className: 'table-scroll' },
          el('table', { className: 'facts-table bond-syn-table' },
            el('thead', {},
              el('tr', {},
                el('th', {}, 'Aspect'),
                el('th', {}, 'Orb')
              )
            ),
            el('tbody', {}, ...synRows)
          )
        )
      : el('p', { className: 'small muted' }, 'No personal synastry aspect falls within tight orb (or omitted due to birth-time uncertainty).'),
    buildLazyNotesDisclosure({
      entries: synNoteEntries,
      loadEntries: collectSynNoteEntries,
      canLoad: s.synastry.length > 0
    })
  );

  // 3. Gene Keys: shared keys (with their Shadow · Gift · Siddhi labels on hover and in the detail),
  // Programming Partner pairs and shared Codon Rings, with the genekeys.com credit.
  const gk = s.geneKeys;
  const gkCard = el('section', { className: 'card stack-3 bond-card', dataset: { role: 'bond-gk' } },
    el('div', { className: 'bond-card-head' },
      el('div', {},
        el('div', { className: 'kicker' }, 'Gene Keys'),
        el('h2', { className: 'serif' }, 'Shared Keys, Partners & Codon Rings')
      ),
      el('span', { className: 'badge' }, 'Tropical')
    ),
    el('dl', { className: 'kv-list bond-gk-list' },
      el('dt', {}, 'Shared keys'),
      el('dd', { className: 'tabular' },
        gk.sharedKeys.length
          ? el('div', { className: 'bond-chip-row' },
              ...gk.sharedKeys.map((k) => {
                const spectrum = k.spectrum || spectrumOfKey(k.key);
                return el('button', {
                  type: 'button',
                  className: 'dlink',
                  title: triadText(spectrum) || null,
                  dataset: { detail: `hexagram:${k.key}` }
                }, `Key ${k.key}`);
              })
            )
          : 'None'
      ),
      el('dt', {}, 'Programming Partner pairs'),
      el('dd', { className: 'tabular' },
        gk.partners.length
          ? el('div', { className: 'bond-chip-row' },
              ...gk.partners.map((p) => el('button', {
                type: 'button',
                className: 'dlink',
                title: `Key ${p.keyA} and Key ${p.keyB} are Programming Partners`,
                dataset: { detail: `hexagram:${p.keyA}` }
              }, `${p.keyA} ↔ ${p.keyB}`))
            )
          : 'None'
      ),
      el('dt', {}, 'Shared Codon Rings'),
      el('dd', {},
        gk.sharedRings.length
          ? el('div', { className: 'bond-chip-row' },
              ...gk.sharedRings.map((r) => el('button', {
                type: 'button',
                className: 'dlink',
                title: `${r.name || r.aminoAcid} · ${r.aminoAcid}`,
                dataset: { detail: `codon:${r.ring}` }
              },
                el('span', {}, r.name || r.aminoAcid),
                el('span', { className: 'dl-sub tabular' }, `${(r.keysA || []).join(',')} · ${(r.keysB || []).join(',')}`)
              ))
            )
          : 'None'
      )
    ),
    gkCredit('small muted gk-credit')
  );

  // 4. Jyotish Moon Relationship (ZERO Ashtakoota scores / ZERO compatibility percentages)
  const vedicCard = el('section', {
    className: `card stack-3 bond-card${s.vedic ? ' bond-clickable-card' : ''}`,
    role: s.vedic ? 'button' : null,
    tabindex: s.vedic ? '0' : null,
    dataset: { role: 'bond-vedic', ...(s.vedic ? { detail: 'vedic-moons:self' } : {}) }
  },
    el('div', { className: 'bond-card-head' },
      el('div', {},
        el('div', { className: 'kicker' }, 'Jyotish Moons (Lahiri Sidereal)'),
        el('h2', { className: 'serif' }, 'Moon Signs & Nakshatras')
      ),
      el('span', { className: 'badge badge-sidereal' }, 'Sidereal')
    ),
    s.vedic
      ? el('dl', { className: 'kv-list' },
          el('dt', {}, nameA),
          el('dd', {}, `${s.vedic.a.sign} (${s.vedic.a.nakshatra})`),
          el('dt', {}, nameB),
          el('dd', {}, `${s.vedic.b.sign} (${s.vedic.b.nakshatra})`),
          el('dt', {}, 'Separation'),
          el('dd', { className: 'tabular' }, `${s.vedic.signDistance} signs apart${s.vedic.sensitivity === 'timeSensitive' ? ' · time-sensitive' : ''}`)
        )
      : el('p', { className: 'small muted' }, 'Omitted because one or both Moon placements vary across the birth-time window.')
  );

  // ---------- Relational Timing (Today's Snapshot + ±366-Day Overlap Timeline) ----------
  const snap = bondEnv.data.snapshot;
  function collectTimingNoteEntries() {
    if (!snap) return [];
    const entry = resolveWithContext(`bond.timing.${snap.state}`, context).entry;
    if (!entry) return [];
    return [{
      heading: SNAPSHOT_STATE_LABELS[snap.state] || 'Relational Timing',
      tension: entry.tension,
      question: entry.question,
      tradition: entry.tradition
    }];
  }
  const timingNoteEntries = isCorpusLoaded() ? collectTimingNoteEntries() : [];
  const timingPrompt = snap
    ? (timingNoteEntries[0]?.question
        || CONTEXT_REFLECTION_PROMPTS[snap.state]?.[context]
        || CONTEXT_REFLECTION_PROMPTS['both-quiet'][context]
        || '')
    : '';
  const relationalSection = el('section', { className: 'card stack-4', dataset: { role: 'relational-timing' } },
    el('div', {},
      el('div', { className: 'kicker kicker-transit' }, 'Relational Timing'),
      el('h2', { className: 'serif' }, `Today’s Snapshot (${formatIsoDateShort(asOf)})`)
    ),
    snap
      ? el('div', { className: 'stack-2' },
          el('strong', {}, SNAPSHOT_STATE_LABELS[snap.state] || snap.state),
          el('div', { className: 'row-wrap small muted tabular' },
            el('span', {}, `${nameA}: ${bondChapterLabel(snap.a, bondEnv)}`),
            el('span', {}, '·'),
            el('span', {}, `${nameB}: ${bondChapterLabel(snap.b, bondEnv)}`)
          ),
          timingPrompt
            ? el('p', { className: 'interp-question', dataset: { role: 'context-question' } }, timingPrompt)
            : null,
          buildLazyNotesDisclosure({
            entries: timingNoteEntries,
            loadEntries: collectTimingNoteEntries,
            canLoad: true,
            summaryLabel: 'Notes & questions',
            excludeQuestions: timingPrompt ? [timingPrompt] : []
          })
        )
      : null
  );

  // ±366-Day Overlap Timeline (clickable rows open overlap detail panel)
  const timelineBlock = el('div', { className: 'stack-2' },
    el('h3', { className: 'serif' }, '±366-Day Overlap Timeline')
  );

  if (bondEnv.data.timeline) {
    const overlaps = bondEnv.data.timeline.overlaps || [];
    if (!overlaps.length) {
      timelineBlock.append(el('p', { className: 'small muted' }, 'No two qualifying chapters overlap across the next or previous 366 days.'));
    } else {
      timelineBlock.append(
        el('div', { className: 'table-scroll' },
          el('table', { className: 'facts-table' },
            el('thead', {},
              el('tr', {},
                el('th', {}, 'Window'),
                el('th', {}, 'Chapters'),
                el('th', {}, 'Causes')
              )
            ),
            el('tbody', {},
              ...overlaps.slice(0, 12).map((ov, idx) => el('tr', {
                className: 'bond-clickable-row',
                role: 'button',
                tabindex: '0',
                dataset: { detail: `overlap:${idx}`, overlapId: ov.id }
              },
                el('td', { className: 'tabular' }, `${formatIsoDateShort(ov.start)} – ${formatIsoDateShort(ov.end)} · peak ${formatIsoDateShort(ov.peak)}`),
                el('td', {}, `${bondChapterLabel(ov.a, bondEnv)} + ${bondChapterLabel(ov.b, bondEnv)}`),
                el('td', { className: 'small muted tabular' }, ov.distinctCauses >= 2 ? '2 separate' : '1 shared')
              ))
            )
          )
        )
      );
    }
  } else {
    timelineBlock.append(state.auth.unreachable
      ? accountOutageNotice({
          what: 'The ±366-day overlap windows',
          onBack: () => container.isConnected && renderBondView(container, { keepPanel, showInlinePersonB })
        })
      : el('p', { className: 'small muted' },
        !state.auth.authenticated
          ? [
              'Sign in to view ±366-day overlap windows between both charts. ',
              el('a', { href: signInHref(), className: 'inline-tap' }, 'Sign in')
            ]
          : [
              '±366-day overlap windows are included with optional support. ',
              el('a', { href: '/personal', className: 'inline-tap' }, 'About Support')
            ]
      )
    );
  }
  relationalSection.append(timelineBlock);

  const viewRoot = el('div', {
    className: 'stack-5',
    dataset: { view: 'bond', context, detailScope: 'bond' }
  },
    header,
    el('div', { className: 'stack-3' }, selectorCard, contextTabs),
    el('div', { className: 'stack-3' }, uncertaintyBanner, actionBar),
    compositeHero,
    el('div', { className: 'bond-grid' }, hdCard, synCard, gkCard, vedicCard),
    relationalSection
  );

  registerScope('bond', {
    context: () => ({
      bondEnv,
      context,
      nameA,
      nameB,
      hdModelA,
      hdModelB,
      pair,
      uncertainGates,
      uncertainCenters
    }),
    onShow: (_entry, result) => {
      compositeApi?.setPinned?.(result?.pin || null);
      for (const n of viewRoot.querySelectorAll('.bond-clickable-row.row-lit')) n.classList.remove('row-lit');
      if (result?.pin?.kind === 'channel') {
        viewRoot.querySelector(`[data-channel-key="${result.pin.id}"]`)?.classList.add('row-lit');
      }
    },
    onClose: () => {
      compositeApi?.setPinned?.(null);
      for (const n of viewRoot.querySelectorAll('.bond-clickable-row.row-lit')) n.classList.remove('row-lit');
    }
  });

  container.append(viewRoot);
  mountCompositeGraph();
  focusOverlapFromHash(viewRoot, bondEnv);

  const unsubTheme = onThemeChange(() => {
    if (!viewRoot.isConnected) return;
    mountCompositeGraph();
    mountIndividualMinisIfOpen();
    refreshDetail('bond');
  });

  activeBondCleanup = () => {
    document.removeEventListener('click', onShareDocClick);
    hideTooltip();
    unsubTheme();
    compositeApi?.destroy?.();
    compositeApi = null;
    miniApiA?.destroy?.();
    miniApiB?.destroy?.();
    miniApiA = null;
    miniApiB = null;
    unregisterScope('bond');
  };

  if (keepPanel) {
    refreshDetail('bond');
  }
}
