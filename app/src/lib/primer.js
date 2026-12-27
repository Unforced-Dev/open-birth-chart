/**
 * The plain-English guide: what the five lenses are, why the birth time matters, and how to use the
 * page. Open the first time someone lands on All Systems; after that it stays folded to one quiet line
 * ("Plain-English guide") unless they open it again. The choice is kept in localStorage
 * (`natal_primer_v1`: 'open' | 'closed' | 'seen'). A native <details>, so it works without script
 * tricks and reads well to screen readers. Strict CSP: zero inline `[style]` attributes.
 */

import { el } from './dom.js';
import { normalizeBirthTime } from '@natal/contract';

const KEY = 'natal_primer_v1';
let firstShownThisLoad = false; // the first-visit guide stays open across redraws of the same page load

function read() {
  try { return globalThis.localStorage?.getItem(KEY) || null; } catch { return null; }
}
function write(v) {
  try { globalThis.localStorage?.setItem(KEY, v); } catch {}
}

/**
 * How the guide starts. `fresh`: a first visit where a new birth lands (All Systems), which opens it,
 * except on a phone, where the open guide would push the charts a whole screen down: there it starts
 * as one clear "New to charts? Start here" line. After that it is folded unless the reader opened it.
 */
export function primerStart({ welcome = false } = {}) {
  const v = read();
  if (v === 'open') return { open: true, fresh: false };
  const fresh = welcome && (v === null || (v === 'seen' && firstShownThisLoad));
  if (fresh) {
    if (v === null) write('seen');
    firstShownThisLoad = true;
  }
  const narrow = Boolean(globalThis.matchMedia?.('(max-width: 640px)')?.matches);
  return { open: fresh && !narrow, fresh };
}

const LENSES = Object.freeze([
  ['Astrology', 'the planets and signs at your birth, and the houses they fall in: a language for temperament.'],
  ['Human Design', 'how your energy works, and how you tend to decide best.'],
  ['Gene Keys', 'the same birth points, read as patterns to work with over time.'],
  ['Astrocartography', 'where on Earth each theme comes up more strongly.'],
  ['Vedic', 'the sidereal sky used in India, and the long chapters of life (dashas).']
]);

/**
 * What an exact time means for this chart: everything is worked out for that minute, and when a
 * placement sits right on a boundary (a rising sign at 29.5°), the chart notes both sides, so the
 * guide says so instead of "all of it holds" above "Taurus or Gemini rising".
 */
function exactLine(envelope) {
  const facts = [
    ...(envelope?.data?.systems?.tropical ?? []),
    ...(envelope?.data?.system === 'tropical' ? envelope.data.facts ?? [] : [])
  ];
  const asc = facts.find((f) => f.id === 'natal.tropical.ascendant');
  const ascSigns = asc?.sensitivity === 'timeSensitive'
    ? [...new Set([asc.value?.sign, ...(asc.alternatives ?? []).map((a) => a?.sign)].filter(Boolean))]
    : [];
  if (ascSigns.length > 1) {
    return `Your chart has an exact time. Your rising sign sits right on a boundary (${ascSigns.join(' or ')}), so we note both sides.`;
  }
  const near = envelope?.uncertainty?.counts?.timeSensitive ?? 0;
  if (near > 0) return 'Your chart has an exact time, so everything is worked out for that minute. A few placements sit right on a boundary; there we note both sides.';
  return 'Your chart has an exact time, so everything is worked out for that minute.';
}

function timeLine(certainty, envelope) {
  if (certainty === 'exact') return exactLine(envelope);
  if (certainty === 'approximate') return 'Your chart has a rough time: where something could shift, it shows both options.';
  if (certainty === 'unknown') return 'Your chart has no time yet: rising sign, houses and map lines are left out. Add a time to see them.';
  return null;
}

/**
 * @param {{ person?: object, welcome?: boolean }} o
 *   person   the contract person on screen, to say what their birth time means for them
 *   welcome  this is the page a new birth lands on (All Systems): open it the first time
 *   envelope the chart's envelope, so an exact time can say when a placement sits on a boundary
 */
export function renderPrimer({ person = null, welcome = false, envelope = null } = {}) {
  let certainty = null;
  try { certainty = person ? normalizeBirthTime(person.time).certainty : null; } catch { certainty = null; }
  const mine = timeLine(certainty, envelope);

  const summary = el('summary', { className: 'primer-summary', dataset: { action: 'primer-toggle' } },
    el('span', { className: 'primer-summary-open' }, 'New to charts? Start here'),
    el('span', { className: 'primer-summary-closed' }, 'Plain-English guide'),
    el('span', { className: 'primer-summary-hint small muted' }, 'Hide')
  );
  const start = primerStart({ welcome });
  const details = el('details', {
    className: start.fresh ? 'primer is-welcome' : 'primer',
    dataset: { role: 'primer' },
    open: start.open
  },
    summary,
    el('div', { className: 'primer-body' },
      el('section', { className: 'primer-col', 'aria-label': 'The five lenses' },
        el('h3', { className: 'primer-head' }, 'Five ways to read one birth'),
        el('ul', { className: 'primer-list' },
          ...LENSES.map(([name, what]) => el('li', {}, el('strong', {}, name), ': ', what))
        )
      ),
      el('section', { className: 'primer-col', 'aria-label': 'Why birth time matters' },
        el('h3', { className: 'primer-head' }, 'Why the birth time matters'),
        el('ul', { className: 'primer-list' },
          el('li', {}, el('strong', {}, 'Exact time'), ': everything is worked out for that minute, including your rising sign, houses and map lines. A placement right on a boundary shows both sides.'),
          el('li', {}, el('strong', {}, 'Rough time'), ': planets and signs hold. The rising sign, houses and some lines can shift.'),
          el('li', {}, el('strong', {}, 'No time'), ': most planets hold (the Moon moves fast, so it may show two options). Rising sign, houses and map lines are left out.')
        ),
        mine ? el('p', { className: 'primer-mine small', dataset: { role: 'primer-mine' } }, mine) : null
      ),
      el('section', { className: 'primer-col', 'aria-label': 'How to use it' },
        el('h3', { className: 'primer-head' }, 'How to use it'),
        el('ul', { className: 'primer-list' },
          el('li', {}, 'Tap any planet, gate, center or city to read what it means.'),
          el('li', {}, 'Tap ', el('strong', {}, 'Ask AI'), ' to ask a question in plain English.'),
          el('li', {}, el('strong', {}, 'Now'), ' shows what is active for you today.'),
          el('li', {}, el('strong', {}, 'Notes'), ' (beside Ask AI) keeps what mattered to you.')
        )
      )
    )
  );
  // Only the reader's own click is remembered (setting `open` on first paint fires `toggle` too).
  summary.addEventListener('click', () => write(details.open ? 'closed' : 'open'));
  return details;
}
