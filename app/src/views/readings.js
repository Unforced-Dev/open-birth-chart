/**
 * Reusable Ask About This (`AskDrawer` / inline block) and Deep Readings (`ReadingSheet`)
 * components.
 *
 * Cleanly wired to `/api/v1/ask` and `/api/v1/readings` (with fallback to `/api/ask` and
 * `/api/readings`), plus graceful offline/resting states
 * and interactive Planetary Chord citation badges.
 */

import { signInHref } from '../components/sign-in-form.js';
import { limits, subjectRef } from '@natal/contract';
import { el, appendChildren, clear, showToast, formatIsoDateShort } from '../lib/dom.js';
import { accountFetch, getState, getLiveNotes, getLivePeople, getActivePerson, saveNote, getTodayIso, toContractPerson, subscribe } from '../lib/store.js';
import { renderMarkdown } from '../lib/markdown.js';
import { startAsk, getAskExchange, getAskExchanges, getAskContext, whenAskSettles, markAskSeen, markAskSaved, onAskChange } from '../lib/ask-session.js';
import { buildAskPayload, askFocusFor } from '../lib/ask-payload.js';
import { openPromptCardSheet } from './prompt-cards.js';
import { citeLabel, factIndex } from '../lib/human.js';
import { onRouteChange } from '../lib/router.js';
import { accountOutageNotice } from '../components/account-outage.js';
import { attachDialogFocus } from '../lib/dialog-focus.js';

async function postWithFallback(urls, payload) {
  let lastRes = null;
  for (const url of urls) {
    try {
      const res = await accountFetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(payload)
      });
      if (res.status !== 404 && res.status !== 501) return res;
      lastRes = res;
    } catch {
      lastRes = null;
    }
  }
  return lastRes;
}

const CONTINUE_FOOTER_RE = /\s*Continue in your own AI →\s*$/u;

/**
 * Strip the trailing `Continue in your own AI →` footer that `worker/ask.js` appends
 * for external/API callers, so the in-app UI shows a button instead of raw inline text.
 */
export function stripContinueFooter(text) {
  return String(text || '').replace(CONTINUE_FOOTER_RE, '').trimEnd();
}

const NOTE_MAX_CHARS = 8000;

/**
 * The saved person a chart belongs to, by birth data, or null. A reading carries this id so the
 * Notebook can name it and drop it once the person is removed (the server keeps a birth ref otherwise,
 * which the app can't always reproduce: it fills in a place's coordinates itself).
 */
export function savedPersonIdFor(contractPerson) {
  if (!contractPerson) return null;
  let ref;
  try { ref = subjectRef(contractPerson); } catch { return null; }
  for (const p of getLivePeople()) {
    try { if (subjectRef(toContractPerson(p)) === ref) return p.id; } catch { /* incomplete record */ }
  }
  return null;
}

/**
 * The note an Ask answer becomes when it is saved: the question, the answer, and what it was about
 * (a chapter, a bond, or the chart on screen). Only saved people are named on the note; a chart from
 * a link that was never saved is kept as a general note. AI access follows the person's own default
 * for new notes (off unless they turned it on), except an answer about a second person who can't be
 * named on the note: that one stays private, so their own AI switch is never bypassed.
 */
export function askAnswerNote({ question, answer, envelope = null, targetLabel = null, chapterId = null, person = null, other = null, focus = null, asOf = getTodayIso() }) {
  const live = new Set(getLivePeople().map((p) => p.id));
  const record = person || getActivePerson();
  const personId = record?.id && live.has(record.id) ? record.id : null;
  const otherPersonId = other?.id && live.has(other.id) ? other.id : null;
  const f = askFocusFor(envelope, { chapterId, focus });
  let anchorKind = 'calc';
  let anchorId = null;
  if (f.kind === 'chapter' && f.id) {
    anchorKind = 'chapter';
    anchorId = String(f.id);
  } else if (f.kind === 'bond' && personId && otherPersonId) {
    anchorKind = 'bond';
    anchorId = envelope?.id || null;
  } else if (!personId) {
    anchorKind = 'date';
  }
  const keptOther = anchorKind === 'bond' ? otherPersonId : null;
  const head = `Asked: ${String(question).trim()}\n\n`;
  const text = stripContinueFooter(answer).trim();
  const room = NOTE_MAX_CHARS - head.length;
  return {
    personId,
    otherPersonId: keptOther,
    ...(other && !keptOther ? { aiAccess: false } : {}),
    anchorKind,
    anchorId: anchorId && anchorId.length <= limits.maxAnchorIdChars(anchorKind, anchorId) ? anchorId : null,
    // The notebook names the person beside the label; a chapter keeps its own name.
    anchorLabel: anchorKind === 'chapter' && targetLabel ? targetLabel : 'Ask',
    anchorDate: envelope?.asOf || asOf,
    body: head + (text.length > room ? `${text.slice(0, room - 1)}…` : text)
  };
}

/** What a finished Ask request comes back as, for the session list (`ask-session.js`). */
async function runAsk(payload, noteArgs) {
  const res = await postWithFallback(['/api/v1/ask', '/api/ask'], payload);
  let data = null;
  try { data = await res?.json(); } catch {}
  // A 503 is Ask resting, unless it says the account can't be reached: that message shows instead.
  const resting = res?.status === 503 && data?.error !== 'temporarily_unavailable';
  if (!res || res.status === 404 || res.status === 501 || resting) return { status: 'resting' };
  if (res.status === 429) return { status: 'limit', message: data?.message || null };
  if (!res.ok || !data?.answer) return { status: 'failed', message: data?.message || null };
  const answer = stripContinueFooter(data.answer);
  let note = null;
  try { note = askAnswerNote({ ...noteArgs, answer }); } catch { note = null; }
  return {
    status: 'done',
    answer,
    note,
    ...(data.remaining?.day != null ? { remainingDay: data.remaining.day } : {})
  };
}

/** The saved people an Ask is about, so the session list drops it if one of them is removed. */
function askPersonIds(person, other) {
  const live = new Set(getLivePeople().map((p) => p.id));
  const ids = [];
  const record = person || getActivePerson();
  if (record?.id && live.has(record.id)) ids.push(record.id);
  if (other?.id && live.has(other.id)) ids.push(other.id);
  return ids;
}

/**
 * Single-turn "Ask about this" panel.
 * Mounts inline inside the Why drawer, Folio card, or the dedicated Ask drawer. The question runs in
 * the session list, so closing the panel never loses it; `exchangeId` opens straight to one.
 */
export function buildAskPanel({ envelope, targetLabel, chapterId = null, cardTask = 'chapter', person = null, other = null, focus = null, houseSystem = null, compare = null, inDrawer = false, exchangeId = null }) {
  const { auth } = getState();
  const ent = auth.entitlements;
  const canAsk = Boolean(envelope || person);

  const wrap = el('section', { className: 'stack-3', dataset: { role: 'ask-panel' } });
  const remainingEl = el('span', { className: 'badge tabular' }, `${ent.askPerDay} / day`);

  const header = el('div', { className: 'row-between' },
    el('div', {},
      inDrawer ? null : el('div', { className: 'kicker' }, 'Ask about this'),
      el('p', { className: 'small muted' }, 'One grounded question, one concise answer. No chat thread.')
    ),
    remainingEl
  );

  const input = el('input', {
    type: 'text',
    className: 'input',
    maxlength: '360',
    placeholder: targetLabel ? `Ask about ${targetLabel}…` : 'Ask a grounded question about this chart…',
    'aria-label': 'Question about this chart'
  });

  const answerHost = el('div', { className: 'stack-2', 'aria-live': 'polite' });
  const recentHost = el('div', {});

  const submitBtn = el('button', {
    type: 'submit',
    className: 'btn btn-primary btn-sm'
  }, 'Ask');

  let shownId = null;

  const continueBtn = (ctx, className = 'btn btn-subtle btn-sm') => (inDrawer || !ctx?.envelope ? null : el('button', {
    type: 'button',
    className,
    onClick: () => openPromptCardSheet({ task: ctx.cardTask, envelope: ctx.envelope, chapterId: ctx.chapterId })
  }, 'Continue in your own AI →'));

  function renderExchange(x) {
    clear(answerHost);
    if (!x) {
      shownId = null;
      delete answerHost.dataset.askExchange;
      return;
    }
    shownId = x.id;
    answerHost.dataset.askExchange = x.id;
    const ctx = getAskContext(x.id);
    const asked = x.question && inDrawer
      ? el('p', { className: 'small muted ask-asked' }, el('strong', {}, 'You asked: '), x.question)
      : null;

    if (x.status === 'pending') {
      answerHost.append(asked, el('p', { className: 'small muted', dataset: { role: 'ask-pending' } }, 'Checking the chart and editorial library…'));
      whenAskSettles(x.id).then(() => {
        if (shownId !== x.id) return;
        renderExchange(getAskExchange(x.id));
        renderRecent();
      });
      return;
    }
    // Seen once it is on screen: now, or as soon as the panel being built is mounted.
    if (answerHost.isConnected) markAskSeen(x.id);
    else queueMicrotask(() => { if (answerHost.isConnected && shownId === x.id) markAskSeen(x.id); });
    // The allowance badge follows the newest answer, not an older one opened from Recent answers.
    const newest = getAskExchanges().find((e) => e.remainingDay != null);
    if (newest?.id === x.id) remainingEl.textContent = `${x.remainingDay} left today`;

    if (x.status === 'resting') {
      answerHost.append(asked,
        el('div', { className: 'card-sunken stack-2' },
          el('p', { className: 'small' }, inDrawer
            ? 'Ask about this is resting right now. You can continue in your own AI below.'
            : 'Ask about this is resting right now. You can continue in your own AI with the exact data below.'),
          continueBtn(ctx)
        )
      );
      return;
    }
    if (x.status === 'limit' || x.status === 'failed') {
      answerHost.append(asked,
        el('div', { className: 'card-sunken stack-2' },
          el('p', { className: 'small' }, x.message || (x.status === 'limit'
            ? 'Daily Ask allowance reached or gateway is resting until 00:00 UTC.'
            : 'Ask could not complete this request. Try a prompt card instead.')),
          continueBtn(ctx)
        )
      );
      return;
    }

    const saveSlot = el('span', { className: 'row-wrap' });
    const showSaved = () => {
      clear(saveSlot);
      saveSlot.append(
        el('span', { className: 'small', dataset: { role: 'ask-saved' } }, 'Saved to your notebook.'),
        el('a', { href: '/notebook', className: 'btn-link small', dataset: { link: 'ask-open-notebook' } }, 'Open Notebook →')
      );
    };
    if (x.saved) {
      showSaved();
    } else if (x.note) {
      saveSlot.append(el('button', {
        type: 'button',
        className: 'btn btn-subtle btn-sm',
        dataset: { action: 'ask-save-note' },
        onClick: () => {
          try {
            saveNote(x.note);
          } catch {
            showToast('Couldn’t save this answer. Try again.');
            return;
          }
          markAskSaved(x.id);
          showSaved();
        }
      }, 'Save to notebook'));
    }
    answerHost.append(asked,
      el('div', { className: 'card-sunken stack-2', dataset: { role: 'ask-answer' } },
        renderMarkdown(x.answer, { className: 'md-body ask-answer-body', paragraphClass: 'serif' }),
        el('div', { className: 'row-between' },
          el('span', { className: 'small muted' }, 'Grounded in your chart & editorial library'),
          saveSlot
        ),
        continueBtn(ctx, 'btn-link')
      )
    );
  }

  // Earlier answers from this tab, one tap away (drawer only; calm, no thread).
  function renderRecent() {
    clear(recentHost);
    if (!inDrawer) return;
    const others = getAskExchanges().filter((x) => x.id !== shownId);
    if (!others.length) return;
    recentHost.append(
      el('div', { className: 'ask-recent stack-1', dataset: { role: 'ask-recent' } },
        el('div', { className: 'field-label' }, 'Recent answers'),
        el('div', { className: 'row-wrap' },
          ...others.map((x) => el('button', {
            type: 'button',
            className: 'ask-recent-item',
            dataset: { action: 'ask-show-recent', exchange: x.id },
            title: x.question,
            onClick: () => { renderExchange(getAskExchange(x.id)); renderRecent(); }
          }, x.status === 'pending' ? `${x.question} · coming…` : x.question))
        )
      )
    );
  }

  const form = el('form', {
    className: 'row-wrap',
    onSubmit: async (e) => {
      e.preventDefault();
      const question = input.value.trim();
      if (!question) return;

      const payload = buildAskPayload({ question, envelope, person, other, chapterId, focus, houseSystem, compare });
      if (!payload.person) {
        renderExchange(null);
        answerHost.append(el('p', { className: 'small muted' }, 'Open a chart first, then ask about it.'));
        return;
      }
      submitBtn.disabled = true;
      const id = startAsk({
        question,
        targetLabel,
        personIds: askPersonIds(person, other),
        context: { envelope, targetLabel, chapterId, cardTask, person, other, focus, houseSystem, compare }
      }, () => runAsk(payload, { question, envelope, targetLabel, chapterId, person, other, focus }));
      renderExchange(getAskExchange(id));
      renderRecent();
      refreshAskPill();
      await whenAskSettles(id);
      submitBtn.disabled = false;
    }
  }, input, submitBtn);

  wrap.append(header,
    canAsk ? form : el('p', { className: 'small muted' }, 'To ask something new, open a chart and tap Ask.'),
    answerHost,
    recentHost);
  const first = exchangeId ? getAskExchange(exchangeId) : null;
  if (first) renderExchange(first);
  renderRecent();
  return wrap;
}

/**
 * Open the Ask drawer (from the Right Now hero card, a chart, a bond, or the "Answer ready" pill).
 * Clicking outside or Esc only closes the view: a question still running keeps going, and its
 * answer waits in the session list behind the pill.
 */
export function openAskDrawer({ envelope = null, targetLabel = null, chapterId = null, cardTask = 'chapter', person = null, other = null, focus = null, houseSystem = null, compare = null, exchangeId = null } = {}) {
  closeOpenAskDrawer?.();
  const triggerEl = document.activeElement ?? null;
  const backdrop = el('div', {
    className: 'drawer-backdrop',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': 'Ask about this',
    dataset: { drawer: 'ask' }
  });
  const panel = el('div', { className: 'drawer-panel' });
  const closeBtn = el('button', {
    type: 'button',
    className: 'btn btn-ghost btn-sm ask-drawer-close',
    'aria-label': 'Close Ask AI drawer',
    onClick: close
  }, '× Close');

  panel.append(
    el('div', { className: 'sheet-head' },
      el('div', {},
        el('div', { className: 'kicker' }, 'Single-turn reflection'),
        el('h2', { className: 'sheet-title' }, 'Ask about this')
      ),
      closeBtn
    ),
    el('div', { className: 'sheet-body' },
      buildAskPanel({ envelope, targetLabel, chapterId, cardTask, person, other, focus, houseSystem, compare, inDrawer: true, exchangeId }),
      envelope ? el('div', { className: 'ask-elsewhere stack-1' },
        el('p', { className: 'small muted' }, 'Prefer your own assistant? Take the same chart data with you.'),
        el('div', { className: 'row-wrap' },
          el('button', {
            type: 'button',
            className: 'btn btn-subtle btn-sm',
            dataset: { action: 'ask-continue' },
            onClick: () => { close(); openPromptCardSheet({ task: cardTask, envelope, chapterId }); }
          }, 'Continue in your own AI →'),
          el('a', { className: 'btn-link small', href: '/connect-ai', dataset: { link: 'connect-ai' } }, 'Connect Claude or ChatGPT')
        )
      ) : null
    )
  );
  backdrop.append(panel);

  let closed = false;
  let focusTrap = null;
  function close() {
    if (closed) return;
    closed = true;
    if (closeOpenAskDrawer === close) closeOpenAskDrawer = null;
    stopRouteWatch();
    backdrop.remove();
    focusTrap?.detach();
    refreshAskPill();
  }
  // "Open Notebook →" after saving an answer leaves the page; the drawer goes with it (the answer stays).
  const stopRouteWatch = onRouteChange(() => close());
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) close();
  });
  document.body.appendChild(backdrop);
  closeOpenAskDrawer = close;
  refreshAskPill();
  const initialFocusEl = panel.querySelector?.('input[type="text"], input, textarea') || closeBtn;
  focusTrap = attachDialogFocus(backdrop, { triggerEl, initialFocusEl, onClose: close });
  return { close };
}

let closeOpenAskDrawer = null;

// ---------------------------------------------------------------------------------------------
// The "Answer ready" pill: shows while the Ask drawer is closed and an answer is still coming or
// hasn't been seen yet; one tap reopens the drawer on that exchange.

let pillEl = null;

function pillTarget() {
  return getAskExchanges().find((x) => x.status === 'pending' || !x.seen) || null;
}

export function refreshAskPill() {
  const body = globalThis.document?.body;
  if (!body) return;
  let x = closeOpenAskDrawer ? null : pillTarget();
  // An answer already on screen in an inline panel needs no pill.
  if (x && globalThis.document.querySelector?.(`[data-ask-exchange="${x.id}"]`)) x = null;
  if (!x) {
    pillEl?.remove();
    return;
  }
  if (!pillEl) {
    pillEl = el('button', {
      type: 'button',
      className: 'btn ask-pill',
      dataset: { action: 'ask-pill' },
      onClick: () => {
        const target = pillTarget();
        if (!target) { pillEl.remove(); return; }
        const ctx = getAskContext(target.id) || {};
        openAskDrawer({ ...ctx, exchangeId: target.id });
      }
    });
  }
  clear(pillEl);
  const pendingNow = x.status === 'pending';
  pillEl.dataset.state = pendingNow ? 'pending' : 'ready';
  pillEl.append(
    el('span', { className: 'ask-pill-dot', 'aria-hidden': 'true' }),
    pendingNow ? 'Answer coming · View' : x.status === 'done' ? 'Answer ready · View' : 'Ask couldn’t answer · View'
  );
  pillEl.setAttribute('aria-label', pendingNow
    ? `Your Ask answer is on its way: ${x.question}. Open it.`
    : x.status === 'done'
      ? `Your Ask answer is ready: ${x.question}. Open it.`
      : `Ask couldn’t answer: ${x.question}. Open it to see why.`);
  if (!pillEl.isConnected) body.appendChild(pillEl);
}

let pillMounted = false;
/** Keep the pill in step with the session list (called once at start-up). */
export function mountAskPill() {
  if (pillMounted) return;
  pillMounted = true;
  onAskChange(refreshAskPill);
  subscribe(refreshAskPill); // people removed, account changes
  // Leaving a page takes its inline Ask panel with it: check again once the new page is drawn.
  onRouteChange(() => queueMicrotask(refreshAskPill));
  refreshAskPill();
}

/**
 * One reading body for the sheet, from the canonical reading response shape:
 *   { reading: { body: { title, sections: [{ heading, body, citations }], question, uncertaintyNote }, provenance } }
 * An earlier worker version wrote `sections: [{ title, paragraphs: [{ text, cites }] }]`, `questions` and
 * `dates`; both are read here so a reading saved before the switch still renders.
 */
export function normalizeReading(data) {
  const row = data?.reading || {};
  const body = row.body || {};
  const asList = (v) => (Array.isArray(v) ? v : []);
  const cites = (v) => asList(v).filter((c) => typeof c === 'string' && c);
  const sections = asList(body.sections).map((sec) => {
    const heading = sec?.heading || sec?.title || '';
    let paragraphs;
    if (Array.isArray(sec?.paragraphs)) {
      paragraphs = sec.paragraphs.map((p) => ({ text: String(p?.text || ''), cites: cites(p?.cites || p?.citations) }));
    } else {
      // Canonical: one `body` string per section (paragraphs split on blank lines), citations per section.
      const parts = String(sec?.body || '').split(/\n\s*\n/).map((t) => t.trim()).filter(Boolean);
      const secCites = cites(sec?.citations || sec?.cites);
      paragraphs = parts.map((text, i) => ({ text, cites: i === parts.length - 1 ? secCites : [] }));
      if (!paragraphs.length && secCites.length) paragraphs = [{ text: '', cites: secCites }];
    }
    return { heading, paragraphs: paragraphs.filter((p) => p.text || p.cites.length) };
  }).filter((sec) => sec.heading || sec.paragraphs.length);
  const questions = [
    ...(typeof body.question === 'string' && body.question.trim() ? [body.question.trim()] : []),
    ...asList(body.questions).filter((q) => typeof q === 'string' && q.trim())
  ];
  return {
    title: typeof body.title === 'string' ? body.title : '',
    sections,
    questions,
    dates: asList(body.dates).filter((d) => d?.date),
    uncertaintyNote: typeof body.uncertaintyNote === 'string' && body.uncertaintyNote.trim() ? body.uncertaintyNote.trim() : null,
    provenance: row.provenance || data?.provenance || null
  };
}

/** Copy a server `usage` block ({ used, limit }) into the in-memory account state. */
function applyUsage(usage) {
  if (!usage || !Number.isFinite(Number(usage.used))) return false;
  const { auth } = getState();
  auth.usage = { ...(auth.usage || {}), deepThisMonth: Number(usage.used), ...(usage.month ? { month: usage.month } : {}) };
  if (Number.isFinite(Number(usage.limit))) auth.usage.deepLimit = Number(usage.limit);
  return true;
}

async function fetchReadingUsage() {
  for (const url of ['/api/v1/readings?limit=1', '/api/readings?limit=1']) {
    try {
      const res = await accountFetch(url, { headers: { accept: 'application/json' } });
      if (res.status === 404 || res.status === 501) continue;
      if (!res.ok) return null;
      const data = await res.json();
      return data?.usage || null;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Open the Deep Reading Sheet (`chapter_deep_dive` or `bond_synthesis`).
 *
 * - Displays monthly allowance (`X / 10 Open Beta` or `X / 25 Personal`)
 * - Lets the person tick 0–5 notes to include (with redacted preview before confirming)
 * - Calls `POST /api/v1/readings` (fallback `/api/readings`)
 * - Renders cited paragraphs where every citation chip clicks straight into the Planetary Chord
 * - Handles 403 / 429 / refusal / offline gracefully
 */
export function openReadingSheet(sheetArgs) {
  const {
    workflow,
    person,
    other = null,
    anchorId,
    anchorTitle,
    context = null,
    envelope = null,
    onCiteClick = null,
    personId: givenPersonId = null, // saved record ids, when the caller has them (two people can share a birth)
    otherPersonId: givenOtherId = null
  } = sheetArgs;
  const { auth } = getState();
  const ent = auth.entitlements;
  const limit = ent.deepPerMonth ?? 0;
  const isBond = workflow === 'bond_synthesis';
  const title = isBond ? 'Bond reading' : 'Chapter reading';

  const allNotes = getLiveNotes().filter((n) => {
    if (!person?.id) return true;
    if (isBond) return n.personId === person.id || n.otherPersonId === other?.id || !n.personId;
    return n.personId === person.id || !n.personId;
  }).slice(0, 12);

  const selectedNoteIds = new Set();

  const backdrop = el('div', {
    className: 'modal-backdrop',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': title,
    dataset: { modal: 'reading-sheet', workflow }
  });

  const panel = el('div', { className: 'modal-panel' });
  const closeBtn = el('button', {
    type: 'button',
    className: 'btn btn-ghost btn-sm',
    onClick: close
  }, 'Close');

  function counterText() {
    const { auth: a } = getState();
    const used = a.usage?.deepThisMonth ?? 0;
    const lim = a.usage?.deepLimit ?? limit;
    return `${used} / ${lim} this month`;
  }

  // The count only means something to an account that has readings this month.
  const counterBadge = auth.authenticated && limit > 0
    ? el('span', { className: 'badge tabular', dataset: { role: 'reading-counter' } }, counterText())
    : null;
  let countFromReading = false; // a reading's own reply carries the newest count
  function refreshCounter(usage) {
    if (applyUsage(usage) && counterBadge) counterBadge.textContent = counterText();
  }
  // The month's count lives on the server; read it on open so a reopened sheet never shows a stale 0.
  // That read can land after a reading's reply on a slow network; then it is older and is dropped.
  if (auth.authenticated && limit > 0) fetchReadingUsage().then((u) => { if (!countFromReading) refreshCounter(u); });

  const head = el('div', { className: 'sheet-head' },
    el('div', {},
      el('div', { className: 'kicker' }, isBond ? 'Relational reading' : 'Chapter reading'),
      el('h2', { className: 'sheet-title' }, title)
    ),
    closeBtn
  );

  const body = el('div', { className: 'sheet-body' });
  const resultHost = el('div', { className: 'stack-4' });

  function renderSetup() {
    clear(resultHost);

    const statusLine = el('div', { className: 'row-between' },
      el('span', { className: 'small muted' }, anchorTitle || anchorId || 'Selected anchor'),
      counterBadge
    );

    const intro = el('p', { className: 'small muted' },
      'Weaves this chart envelope, our editorial library, and up to 5 notes you choose below. Every paragraph cites exact calculation IDs you can tap to light the Planetary Chord. Opening the same reading again does not count twice.'
    );

    const notesSection = el('div', { className: 'stack-2' },
      el('div', { className: 'field-label' }, `Include notes (${selectedNoteIds.size} / 5 chosen)`)
    );

    if (!allNotes.length) {
      notesSection.append(el('p', { className: 'small muted' }, 'No notes saved yet for this chart. You can still run the reading from the chart and library alone.'));
    } else {
      const box = el('div', { className: 'card-sunken' });
      for (const n of allNotes) {
        const cb = el('input', {
          type: 'checkbox',
          checked: selectedNoteIds.has(n.id),
          onChange: (e) => {
            if (e.target.checked) {
              if (selectedNoteIds.size >= 5) {
                e.target.checked = false;
                showToast('Select at most 5 notes per reading.');
                return;
              }
              selectedNoteIds.add(n.id);
            } else {
              selectedNoteIds.delete(n.id);
            }
            const lbl = notesSection.querySelector('.field-label');
            if (lbl) lbl.textContent = `Include notes (${selectedNoteIds.size} / 5 chosen)`;
          }
        });
        const snippet = n.body.length > 110 ? `${n.body.slice(0, 110)}…` : n.body;
        box.append(
          el('label', { className: 'switch-row' },
            el('span', { className: 'small' },
              el('strong', {}, n.anchorDate || 'Note'),
              ' — ',
              snippet
            ),
            cb
          )
        );
      }
      notesSection.append(box);
    }

    const actions = el('div', { className: 'row-between' });
    if (!auth.authenticated) {
      // An account that can't be reached is not signed out: say so calmly instead of "Sign in".
      actions.append(
        auth.unreachable
          ? accountOutageNotice({ what: 'Readings', onBack: () => { if (backdrop.isConnected) { close(); openReadingSheet(sheetArgs); } } })
          : el('span', { className: 'small muted' }, 'Sign in to generate readings from your chart and notes.'),
        el('div', { className: 'row-wrap' },
          auth.unreachable ? null : el('a', { href: signInHref(), className: 'btn btn-primary btn-sm', onClick: close }, 'Sign in'),
          envelope ? el('button', {
            type: 'button',
            className: 'btn btn-subtle btn-sm',
            onClick: () => {
              close();
              openPromptCardSheet({
                task: isBond ? 'bond' : 'chapter',
                envelope,
                chapterId: isBond ? null : anchorId
              });
            }
          }, 'Copy for AI') : null
        )
      );
    } else if (limit === 0) {
      actions.append(
        el('span', { className: 'small muted' }, 'Readings are included with optional support.'),
        el('a', { href: '/personal', className: 'btn btn-subtle btn-sm', onClick: close }, 'About Support')
      );
    } else {
      const runBtn = el('button', {
        type: 'button',
        className: 'btn btn-primary',
        onClick: () => runReading(runBtn)
      }, 'Generate reading');
      actions.append(
        el('span', { className: 'small muted' }, 'Grounded in your chart and selected notes.'),
        runBtn
      );
    }

    resultHost.append(statusLine, intro, notesSection, actions);
  }

  async function runReading(btn) {
    btn.disabled = true;
    btn.textContent = 'Synthesizing…';

    const personId = givenPersonId || savedPersonIdFor(person);
    const otherPersonId = other ? (givenOtherId || savedPersonIdFor(other)) : null;
    const payload = {
      workflow,
      person,
      ...(personId ? { personId } : {}),
      ...(other ? { other } : {}),
      ...(otherPersonId ? { otherPersonId } : {}),
      anchorId,
      ...(context ? { context } : {}),
      noteIds: [...selectedNoteIds]
    };

    const res = await postWithFallback(['/api/v1/readings', '/api/readings'], payload);

    if (!res || res.status === 404 || res.status === 501 || res.status === 503) {
      clear(resultHost);
      resultHost.append(
        el('div', { className: 'card-sunken stack-3' },
          el('p', {}, 'Deep readings are resting or not wired on this local preview server yet.'),
          el('p', { className: 'small muted' }, 'You can copy the exact task-scoped Prompt Card into your own Claude or ChatGPT right now.'),
          el('div', { className: 'row-wrap' },
            envelope ? el('button', {
              type: 'button',
              className: 'btn btn-primary btn-sm',
              onClick: () => {
                close();
                openPromptCardSheet({
                  task: isBond ? 'bond' : 'chapter',
                  envelope,
                  chapterId: isBond ? null : anchorId
                });
              }
            }, 'Open Prompt Card') : null,
            el('button', { type: 'button', className: 'btn btn-subtle btn-sm', onClick: renderSetup }, 'Back')
          )
        )
      );
      return;
    }

    let data = null;
    try { data = await res.json(); } catch {}
    if (data?.usage) countFromReading = true;
    refreshCounter(data?.usage);

    if (res.status === 403 || res.status === 429 || !res.ok || data?.status === 'failed' || data?.stop_reason === 'refusal') {
      const msg = res.status === 429
        ? (data?.message || 'Deep readings are resting until 00:00 UTC or monthly allowance reached.')
        : res.status === 403
          ? (data?.message || 'Readings are not available on this account.')
          : (data?.message || 'This reading could not pass the grounding validator and was not counted against your monthly allowance.');
      clear(resultHost);
      resultHost.append(
        el('div', { className: 'card-sunken stack-3' },
          el('p', {}, msg),
          el('button', { type: 'button', className: 'btn btn-subtle btn-sm', onClick: renderSetup }, 'Back')
        )
      );
      return;
    }

    btn.disabled = false;
    btn.textContent = 'Generate reading';
    if (res.status === 202 || data?.status === 'pending') {
      clear(resultHost);
      resultHost.append(
        el('div', { className: 'card-sunken stack-3' },
          el('p', {}, data?.message || 'This reading is still being written. Open it again in a minute.'),
          el('button', { type: 'button', className: 'btn btn-subtle btn-sm', onClick: renderSetup }, 'Back')
        )
      );
      return;
    }
    renderReadingOutput(normalizeReading(data));
  }

  // Chips read as words ("Neptune □ Neptune", "HD Gate 10.2"); the id stays on the element.
  const citeFacts = factIndex(envelope);
  function citeChip(cid, label = citeLabel(cid, citeFacts)) {
    return el('button', {
      type: 'button',
      className: 'cite-chip',
      dataset: { calcId: cid, cite: cid },
      title: onCiteClick ? `${cid} · tap to light it on the plates` : cid,
      onClick: () => {
        if (!onCiteClick) return;
        const result = onCiteClick(cid);
        const lit = result?.litCounts ? Object.values(result.litCounts).some((n) => n > 0) : true;
        if (lit) peek();
        else showToast('Nothing on the plates matches this citation.');
      }
    }, label);
  }

  /**
   * One chip per citation in a paragraph. A repeated id, or the chapter form of an id already shown
   * (`ch:transit.x@date` and `transit.x`), shows once. Two different facts that read the same
   * ("HD Gate 10.2" for a Personality and a Design placement) both stay, told apart by the fact's name.
   */
  function citeChips(cites) {
    const undate = (id) => id.replace(/@\d{4}-\d{2}-\d{2}$/, '');
    const seenBase = new Set();      // ids without 'ch:'
    const seenUndated = new Set();   // undated forms of ids that had no date
    const seenDatedFamily = new Set(); // undated forms of ids that had a date
    const seenLabel = new Set();
    const out = [];
    for (const cid of cites) {
      const base = String(cid).replace(/^ch:/, '');
      const family = undate(base);
      const dated = family !== base;
      if (seenBase.has(base)) continue;
      // A plain id and a dated occurrence of it (either order) are one event.
      if (dated ? seenUndated.has(family) : seenDatedFamily.has(family)) continue;
      seenBase.add(base);
      (dated ? seenDatedFamily : seenUndated).add(family);
      let label = citeLabel(cid, citeFacts);
      if (seenLabel.has(label)) {
        // Same words, different fact: tell them apart by the occurrence's start date or the fact's name.
        const date = dated ? base.slice(family.length + 1) : null;
        const factName = citeFacts.get(cid)?.label;
        label = date ? `${label} · from ${formatIsoDateShort(date)}` : factName ? `${label} · ${factName}` : label;
      }
      seenLabel.add(label);
      out.push(citeChip(cid, label));
    }
    return out;
  }


  function renderReadingOutput(reading) {
    clear(resultHost);
    const { provenance } = reading;
    appendChildren(resultHost, [
      el('div', { className: 'row-between' },
        el('span', { className: 'small muted' }, anchorTitle || anchorId || 'Selected anchor'),
        counterBadge
      ),
      reading.title ? el('h3', { className: 'reading-title serif', dataset: { role: 'reading-title' } }, reading.title) : null,
      el('div', { className: 'card-sunken stack-2' },
        el('strong', { className: 'small' }, 'Written by an AI model from your chart, our library and the notes you chose.'),
        provenance ? el('div', { className: 'small mono muted' },
          [provenance.model || 'Sonnet', provenance.engine, provenance.corpus].filter(Boolean).join(' · ')
        ) : null
      )
    ]);

    if (!reading.sections.length) {
      resultHost.append(el('p', { className: 'small muted' }, 'This reading came back without any sections. Your monthly count shows above; try again later or use a Prompt Card.'));
    }

    for (const section of reading.sections) {
      const secEl = el('section', { className: 'stack-2 reading-section', dataset: { role: 'reading-section' } },
        section.heading ? el('h3', { className: 'serif' }, section.heading) : null
      );
      for (const p of section.paragraphs) {
        appendChildren(secEl, [
          p.text ? renderMarkdown(p.text, { className: 'md-body reading-paragraph', paragraphClass: 'serif' }) : null,
          p.cites.length ? el('div', { className: 'row-wrap cite-row' }, ...citeChips(p.cites)) : null
        ]);
      }
      resultHost.append(secEl);
    }

    if (reading.questions.length) {
      resultHost.append(
        el('section', { className: 'stack-2', dataset: { role: 'reading-question' } },
          el('h3', { className: 'serif' }, reading.questions.length > 1 ? 'Questions for your notebook' : 'A question for your notebook'),
          reading.questions.length > 1
            ? el('ul', { className: 'uncertainty-notes' }, ...reading.questions.map((q) => el('li', { className: 'serif' }, q)))
            : el('p', { className: 'hero-question' }, reading.questions[0])
        )
      );
    }

    if (reading.dates.length) {
      resultHost.append(
        el('section', { className: 'stack-2' },
          el('h3', { className: 'serif' }, 'Dates to watch'),
          el('ul', { className: 'pass-list' },
            ...reading.dates.map((d) => el('li', { className: 'tabular' },
              el('strong', {}, formatIsoDateShort(d.date)),
              ' — ',
              d.label || '',
              d.cite ? citeChip(d.cite) : null
            ))
          )
        )
      );
    }

    if (reading.uncertaintyNote) {
      resultHost.append(
        el('p', { className: 'card-uncertain small', dataset: { role: 'reading-uncertainty' } }, reading.uncertaintyNote)
      );
    }
  }

  // Peek: tuck the sheet away so the lit plates show, with one pill to come back.
  const peekPill = el('button', {
    type: 'button',
    className: 'btn btn-primary peek-pill',
    dataset: { action: 'reading-unpeek' },
    onClick: unpeek
  }, 'Back to the reading');

  function peek() {
    backdrop.classList.add('is-peeking');
    if (!peekPill.isConnected) document.body.appendChild(peekPill);
    const lit = document.querySelector('[data-plate-card] .is-lit');
    lit?.closest('[data-plate-card]')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  function unpeek() {
    backdrop.classList.remove('is-peeking');
    peekPill.remove();
  }

  renderSetup();
  body.append(resultHost);
  panel.append(head, body);
  backdrop.append(panel);

  function onKey(e) {
    if (e.key === 'Escape') close();
  }
  function close() {
    document.removeEventListener('keydown', onKey);
    stopRouteWatch();
    peekPill.remove();
    backdrop.remove();
  }
  // Leaving the page closes the sheet, so a tucked-away reading never follows the visitor around.
  const stopRouteWatch = onRouteChange(() => close());
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) close();
  });
  document.addEventListener('keydown', onKey);
  document.body.appendChild(backdrop);
  return { close };
}
