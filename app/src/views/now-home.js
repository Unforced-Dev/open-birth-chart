/**
 * The Now block at the top of `/timing`: what is active for you today (or a Quiet Sky), what
 * changed since your last visit, one question when a note carries one, and how to come back on
 * your terms (calendar subscription, the peak-chapter email). Always about today, whatever lens
 * or date the Time Travel below is on. Zero inline `[style]`.
 *
 * Also the private calendar address (`/api/v1/calendar-token`), which Settings shows too.
 */

import { signInHref } from '../components/sign-in-form.js';
import { el, clear, formatIsoDateShort, copyToClipboard, showToast } from '../lib/dom.js';
import { accountFetch, getLivePeople, getSavedActivePerson, getState, hydrateAccount, subscribe, syncPeopleWithServer } from '../lib/store.js';
import { createDigestSetting, digestAccountKey } from '../lib/digest.js';

const SYSTEM_BADGE = Object.freeze({
  astrology: ['western', 'Astrology'],
  hd: ['hd', 'Human Design'],
  'gene-keys': ['gk', 'Gene Keys'],
  vedic: ['vedic', 'Vedic']
});

function badge(system) {
  const [kind, text] = SYSTEM_BADGE[system] || ['western', system];
  return el('span', { className: `badge sys-badge sys-badge-${kind}`, dataset: { systemBadge: kind } }, text);
}

const PHASE_WORD = Object.freeze({ approaching: 'Building', peak: 'At peak', integrating: 'Easing' });

/**
 * An item's name: a chapter opens its detail panel; the others are plain words. `onOpen` runs
 * first (it brings the Time Travel back to today, so the panel describes the day Now shows).
 */
function itemName(item, onOpen) {
  if (item.system === 'astrology') {
    return el('button', {
      type: 'button',
      className: 'now-item-link',
      dataset: { detail: `chapter:${item.id}` },
      // When onOpen opened the panel itself (the date moved), the shared handler must not toggle it shut
      onClick: (e) => { if (onOpen?.(item.id, e.currentTarget)) e.stopPropagation(); }
    }, item.label);
  }
  return el('span', {}, item.label);
}

function itemList(items, onOpen) {
  return el('ul', { className: 'now-list' },
    ...items.map((item) => el('li', { className: 'now-item', dataset: { nowItem: item.id } },
      badge(item.system),
      el('span', { className: 'now-item-text' },
        itemName(item, onOpen),
        item.phase ? el('span', { className: 'small muted' }, ` ${PHASE_WORD[item.phase] || item.phase}`) : null)
    ))
  );
}

/**
 * Active for you, or the Quiet Sky. The Quiet Sky is the app's one rule (no slow planet close
 * enough to count as Right Now). Human Design and Gene Keys contacts are listed either way, as
 * facts: some slow planet sits in one of your channels almost every day, so they never decide it.
 */
function activeBlock({ items, quiet, onOpen }) {
  const western = items.filter((i) => i.system === 'astrology');
  const others = items.filter((i) => i.system !== 'astrology');
  if (!western.length) {
    return el('div', { className: 'now-block now-quiet', dataset: { role: 'now-quiet' } },
      el('h2', { className: 'timing-section-title' }, 'Quiet Sky'),
      el('p', {}, 'No slow planet is close to your chart today.'),
      quiet ? el('p', { className: 'small muted tabular' }, quiet) : null,
      others.length ? el('p', { className: 'small muted now-also' }, 'Also in your sky today:') : null,
      others.length ? itemList(others, onOpen) : null
    );
  }
  return el('div', { className: 'now-block', dataset: { role: 'now-active' } },
    el('h2', { className: 'timing-section-title' }, 'Active for you'),
    itemList(items, onOpen)
  );
}

const CHANGE_WORD = Object.freeze({ began: 'Began', ended: 'Ended', eased: 'Eased' });

function sinceBlock(visit) {
  const block = el('div', { className: 'now-block', dataset: { role: 'now-since', visit: visit.kind } },
    el('h2', { className: 'timing-section-title' }, 'Since your last visit'));
  if (visit.kind === 'first') {
    block.append(el('p', { className: 'small muted' }, 'First visit. We’ll note what shifts next time.'));
  } else if (visit.kind === 'same') {
    block.append(el('p', { className: 'small muted' }, `Same sky as your last visit on ${formatIsoDateShort(visit.since)}.`));
  } else {
    block.append(
      el('p', { className: 'small muted' }, `Last here on ${formatIsoDateShort(visit.since)}.`),
      el('ul', { className: 'now-list' },
        ...visit.changes.map((c) => el('li', { className: 'now-item', dataset: { nowChange: c.kind } },
          badge(c.system),
          el('span', { className: 'now-item-text' },
            el('span', { className: 'now-change-word' }, c.kind === 'peaked' ? `Peaked ${formatIsoDateShort(c.date)}:` : `${CHANGE_WORD[c.kind]}:`),
            ` ${c.label}`)
        ))
      )
    );
  }
  return block;
}

function questionBlock(q) {
  if (!q) return null;
  return el('div', { className: 'now-block', dataset: { role: 'now-question' } },
    el('h2', { className: 'timing-section-title' }, 'A question to sit with'),
    el('p', { className: 'interp-question' }, q.question),
    el('p', { className: 'small muted' }, `From the note on ${q.label}.`)
  );
}

/** The peak-chapter email offer: the same /api/v1/digest setting the Settings card reads and writes. */
function digestOffer() {
  const host = el('div', { className: 'now-digest', dataset: { role: 'now-digest' } });
  const setting = createDigestSetting({ onChange: () => paint() });

  const settingsLink = (text, href = '/settings') => el('a', { href, className: 'btn btn-ghost btn-sm' }, text);

  function paint() {
    clear(host);
    const { auth } = getState();
    // Until the account is read, say nothing rather than invite a signed-in person to sign in
    if (!auth.loaded) return;
    if (auth.unreachable) {
      host.append(el('span', { className: 'small muted' }, 'Can’t reach your account right now, so the email setting can’t be read.'));
      return;
    }
    if (!setting.account) {
      host.append(el('span', { className: 'small muted' }, 'Email when a chapter peaks, a few times a month at most:'), settingsLink('Sign in to turn it on', signInHref()));
      return;
    }
    const status = setting.status;
    if (!status) {
      host.append(el('span', { className: 'small muted' }, 'Reading your email setting…'));
      return;
    }
    if (status.error) {
      host.append(el('span', { className: 'small muted' }, 'Can’t read your email setting right now.'), settingsLink('Settings'));
      return;
    }
    if (status.cadence === 'peaks') {
      host.append(
        el('span', { className: 'small muted' }, status.confirmed
          ? 'You get an email when a chapter peaks.'
          : 'Waiting for you to confirm from the email we sent.'),
        settingsLink('Change in Settings')
      );
      return;
    }
    host.append(
      el('button', { type: 'button', className: 'btn btn-subtle btn-sm', dataset: { action: 'now-digest-on' }, disabled: setting.sending, onClick: turnOn }, 'Email me when a chapter peaks'),
      el('span', { className: 'small muted' }, 'Only when one peaks, never on a schedule.')
    );
  }

  async function turnOn(e) {
    if (e?.currentTarget) e.currentTarget.disabled = true;
    const result = await setting.save('peaks');
    if (result.skipped || result.stale) return; // a write in flight, or another account now: its state stands
    if (result.offline) {
      showToast('Can’t reach the server right now.');
    } else if (!result.ok) {
      showToast(result.data?.message || `The email could not be turned on (error ${result.status}).`, 6000);
    } else {
      showToast(result.data?.confirmed ? 'The email is already on.' : 'Check your email to confirm.');
    }
  }

  // Signed out, the line still follows the account loading or becoming unreachable.
  const follow = () => {
    const before = setting.account;
    setting.follow(getState().auth);
    if (!before && !setting.account) paint();
  };
  follow();
  const unsub = subscribe(() => {
    if (!host.isConnected) { unsub(); return; }
    follow();
  });
  return { root: host, destroy: unsub };
}

const FEEDS_URL = '/api/v1/calendar-token';

/**
 * The account's private calendar addresses: one instance for the Now card and Settings, whichever is
 * on screen (`show`). It follows the signed-in account, sends one write at a time, and drops a reply
 * that lands after the account changed.
 * `status` is null while unread, `{ error: true }` when it couldn't be read, else `{ feeds }`.
 * The server can't show a new address again, so it is kept here, in memory only (`addressOf`): the
 * page redraws itself once the account has loaded, and that must not lose it.
 */
const calendarFeeds = (() => {
  let onChange = () => {};
  let account = null;
  let status = null;
  let busy = false;
  let session = 0; // goes up on every account change
  let readSeq = 0;
  let addresses = {}; // personId -> { feedUrl, webcalUrl, createdAt }
  let asking = null; // the question on screen: { personId, what: 'rotate' | 'revoke' }

  const feedOf = (personId) => status?.feeds?.find((f) => f.personId === personId) ?? null;

  async function read(focus) {
    const mine = ++readSeq;
    if (!status?.feeds) {
      status = null;
      onChange();
    }
    let next;
    try {
      const res = await accountFetch(FEEDS_URL);
      if (res.status === 401) hydrateAccount(); // signed out elsewhere: the page follows
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      next = { feeds: (await res.json()).feeds };
    } catch {
      next = { error: true };
    }
    if (mine !== readSeq) return;
    if (next.feeds || !status?.feeds) status = next; // a failed refresh doesn't hide what was read, or a new address
    onChange(focus);
  }

  function follow(auth) {
    if (auth.unreachable) return; // an outage is not a sign-out: keep what is here, above all a new address
    const next = digestAccountKey(auth);
    if (next === account) return;
    account = next;
    status = null;
    busy = false;
    addresses = {};
    asking = null;
    session++;
    readSeq++;
    if (account) read();
    else onChange();
  }

  /** `next` is the action to land on when it worked, `pressed` the one to go back to when it didn't. */
  async function write(personId, send, apply, { done, next, pressed }) {
    if (busy) return;
    busy = true;
    asking = null;
    readSeq++; // a read still in flight knows nothing of this write
    const mine = session;
    onChange();
    let error = null;
    try {
      const res = await send();
      const data = await res.json().catch(() => null);
      if (mine !== session) return;
      if (res.ok) apply(data);
      else if (res.status === 401) error = 'You’re signed out. Sign in again to change your calendar address.';
      else error = data?.message || `The calendar address could not be changed (error ${res.status}).`;
    } catch {
      if (mine !== session) return;
      error = 'Can’t reach the server right now.';
    }
    busy = false;
    if (error) {
      showToast(error, 6000);
      read({ personId, action: pressed }); // a lost reply can still have changed the address
    } else {
      showToast(done);
      onChange({ personId, action: next });
    }
  }

  const post = (personId) => accountFetch(FEEDS_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ personId })
  });

  return {
    get account() { return account; },
    get status() { return status; },
    get busy() { return busy; },
    /** A view opened: it is the one to repaint from now on, with a fresh list. */
    show(paint) {
      onChange = paint;
      const before = account;
      follow(getState().auth);
      if (account && account === before && !busy) read();
      paint();
    },
    feedOf,
    /** The address made here, while it is still the one that works. */
    addressOf(personId) {
      const made = addresses[personId];
      return made && made.createdAt === feedOf(personId)?.createdAt ? made : null;
    },
    asking: (personId) => (asking?.personId === personId ? asking.what : null),
    ask(personId, what, action) {
      asking = what ? { personId, what } : null;
      onChange({ personId, action });
    },
    /** An explicit sign-out: drop the new addresses even if the server couldn't be told. */
    forget() {
      addresses = {};
      onChange();
    },
    follow,
    read,
    /** A new address for this person; the earlier one stops working. */
    create(personId) {
      const replaces = Boolean(feedOf(personId));
      return write(personId, async () => {
        const res = await post(personId);
        if (res.status !== 404) return res;
        await syncPeopleWithServer().catch(() => {}); // saved on this device, not on the account yet
        return post(personId);
      }, (data) => {
        addresses[personId] = data;
        // The reply names no one: a first address takes its name from the person it was made for.
        const person = getLivePeople().find((p) => p.id === personId);
        const made = { personName: person?.name || 'Unnamed', isSelf: Boolean(person?.isSelf), ...feedOf(personId), personId, createdAt: data.createdAt };
        status = { feeds: replaces ? status.feeds.map((f) => (f.personId === personId ? made : f)) : [...status.feeds, made] };
      }, {
        done: replaces ? 'New address ready. The old one no longer works.' : 'Calendar address ready.',
        next: 'copy',
        pressed: replaces ? 'rotate' : 'create'
      });
    },
    revoke(personId) {
      return write(personId,
        () => accountFetch(`${FEEDS_URL}?personId=${encodeURIComponent(personId)}`, { method: 'DELETE' }),
        () => { status = { feeds: status.feeds.filter((f) => f.personId !== personId) }; },
        { done: 'Calendar address revoked.', next: 'create', pressed: 'revoke' }
      );
    }
  };
})();

/** The day a timestamp falls on where the person is, not in UTC. */
function localDay(iso) {
  const at = new Date(iso);
  return new Date(at.getTime() - at.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

const PRIVATE_LINE = 'This private address holds no birth details and can be revoked anytime. The calendar shows the name and the chapters, no notes.';

async function copyAddress(address) {
  const ok = await copyToClipboard(address);
  showToast(ok ? 'Calendar address copied.' : 'Couldn’t copy the address.');
}

/**
 * The private address of one saved person: make it, use it (shown once), rotate or revoke it.
 * Rotate and Revoke ask once more in place, since a calendar already using the address goes quiet.
 */
function privateFeedControls(personId) {
  const feeds = calendarFeeds;
  const button = (action, text, onClick, kind = 'btn-subtle') => el('button', {
    type: 'button', className: `btn ${kind} btn-sm`, dataset: { action: `cal-token-${action}` }, disabled: feeds.busy, onClick
  }, text);
  const box = (...children) => el('div', { className: 'cal-token', dataset: { role: 'cal-token', personId } }, ...children);
  const feed = feeds.feedOf(personId);
  if (!feed) {
    return box(el('div', { className: 'row-wrap' }, button('create', 'Create a private calendar address', () => feeds.create(personId), 'btn-primary')));
  }
  const asking = feeds.asking(personId);
  if (asking) {
    return box(
      el('p', { className: 'small' }, asking === 'rotate'
        ? 'Make a new address? The old one stops working at once, so any calendar using it needs the new one.'
        : 'Revoke this address? Any calendar using it stops updating.'),
      el('div', { className: 'row-wrap' },
        asking === 'rotate'
          ? button('confirm', 'Make a new address', () => feeds.create(personId))
          : button('confirm', 'Revoke address', () => feeds.revoke(personId), 'btn-danger'),
        button('cancel', 'Cancel', () => feeds.ask(personId, null, asking), 'btn-ghost'))
    );
  }
  const address = feeds.addressOf(personId);
  return box(
    el('p', { className: 'small' }, address
      ? 'Add it to your calendar now: this address can’t be shown again later.'
      : `Private address made ${formatIsoDateShort(localDay(feed.createdAt))}. If you’ve lost it, rotate to get a new one.`),
    address ? el('input', {
      type: 'text', readonly: true, className: 'input cal-token-url', value: address.feedUrl,
      'aria-label': 'Private calendar address', onFocus: (e) => e.currentTarget.select()
    }) : null,
    el('div', { className: 'row-wrap' },
      address ? el('a', { href: address.webcalUrl, className: 'btn btn-primary btn-sm', dataset: { native: 'true', action: 'cal-token-subscribe' } }, 'Subscribe in your calendar') : null,
      address ? button('copy', 'Copy address', () => copyAddress(address.feedUrl)) : null,
      button('rotate', 'Rotate', () => feeds.ask(personId, 'rotate', 'confirm')),
      button('revoke', 'Revoke', () => feeds.ask(personId, 'revoke', 'confirm')))
  );
}

/** In place of the controls while the addresses are being read, or when they can't be. */
function feedsNotice() {
  const { account, status } = calendarFeeds;
  if (account && !status) return el('p', { className: 'small muted' }, 'Reading your calendar address…');
  return el('div', { className: 'row-wrap' },
    el('span', { className: 'small muted' }, account ? 'Can’t read your calendar address right now.' : 'Can’t reach your account right now, so your calendar address can’t be read.'),
    el('button', { type: 'button', className: 'btn btn-subtle btn-sm', dataset: { action: 'cal-token-retry' }, onClick: () => (account ? calendarFeeds.read() : hydrateAccount()) }, 'Try again'));
}

/** After a repaint the pressed button is gone: move focus to the one that follows it, unless the person has moved on. */
function focusAction(host, focus) {
  const at = document.activeElement;
  if (!focus || (at && at !== document.body)) return;
  const box = [...host.querySelectorAll('[data-role="cal-token"]')].find((n) => n.dataset.personId === focus.personId);
  (box?.querySelector(`[data-action="cal-token-${focus.action}"]`) || host.querySelector('a, button'))?.focus();
}

/** Settings: every private address on the account, so a leaked one can always be switched off. */
export function createCalendarFeedCard() {
  const body = el('div', { className: 'cal-token-list' });
  const feeds = calendarFeeds;

  function paint(focus) {
    clear(body);
    if (!feeds.account) {
      const { auth } = getState();
      if (auth.unreachable) body.append(feedsNotice());
      else if (!auth.authenticated) body.append(el('p', { className: 'small muted' }, 'Sign in above to use a private calendar address.'));
    } else if (!feeds.status?.feeds) {
      body.append(feedsNotice());
    } else if (!feeds.status.feeds.length) {
      body.append(el('p', { className: 'small' }, 'No private address yet. ', el('a', { href: '/timing' }, 'Create one on Now →')));
    } else {
      for (const feed of feeds.status.feeds) {
        body.append(el('div', { className: 'cal-token-row' }, el('strong', {}, feed.personName), privateFeedControls(feed.personId)));
      }
    }
    focusAction(body, focus);
  }
  feeds.show(paint);
  return {
    root: el('section', { className: 'card stack-3', dataset: { role: 'calendar-feed-card' } },
      el('div', { className: 'kicker' }, 'Calendar Feed'),
      el('h2', { className: 'serif' }, 'Your chapters in your calendar'),
      el('p', { className: 'small muted' }, PRIVATE_LINE),
      body
    ),
    forget: feeds.forget,
    /** Call with the current auth state on every store change. */
    follow(auth) {
      const before = feeds.account;
      feeds.follow(auth);
      if (!before && !feeds.account) paint(); // signed out, unreachable, or back
    }
  };
}

const CARRIES = 'The birth date, time and place this chart is drawn from, so your calendar app can fetch the next year of chapters on its own. No name, no notes. Anyone who has the address can read the same feed, and it can’t be switched off from here yet: share it as you would your birth time.';

function downloadLink(downloadUrl) {
  return el('a', {
    href: downloadUrl,
    download: 'open-birth-chart-timing.ics',
    className: 'btn btn-ghost btn-sm',
    dataset: { native: 'true', action: 'timing-ics' }
  }, 'Download .ics');
}

/**
 * Calendar on Now. Signed in with a saved chart, it is that person's private address, with the
 * download and the birth-details address folded under it. Everyone else gets those two directly.
 */
function calendarOffer({ subscribeUrl, downloadUrl }) {
  const personId = getSavedActivePerson()?.id ?? null;
  const host = el('div', { className: 'now-calendar', dataset: { role: 'now-calendar' } });
  const privateHost = el('div', { className: 'cal-token' });
  const feeds = calendarFeeds;
  let shown = null;

  // Until the account is read, offer nothing on a device that has synced one before (`syncCursor`):
  // a signed-in person shouldn't copy the wrong address. Other visitors don't wait for an answer.
  // Only someone with a session cookie can find the account unreachable, so they count as signed in.
  function viewNow() {
    const { auth: { loaded, unreachable, offline }, syncCursor } = getState();
    if (!loaded) return syncCursor ? 'wait' : 'open';
    return personId && (feeds.account || unreachable || (offline && syncCursor)) ? 'private' : 'open';
  }

  function paint(focus) {
    const view = viewNow();
    if (view !== shown) {
      shown = view;
      clear(host);
      if (view === 'open') host.append(...openCalendar({ subscribeUrl, downloadUrl }));
      if (view === 'private') {
        host.append(privateHost, el('details', { className: 'now-privacy small muted cal-token-other' },
          el('summary', {}, 'Download once, or other ways'),
          el('div', { className: 'row-wrap' },
            downloadLink(downloadUrl),
            el('button', { type: 'button', className: 'btn btn-ghost btn-sm', dataset: { action: 'now-copy-feed' }, onClick: () => copyAddress(subscribeUrl) }, 'Copy an address with birth details')),
          el('p', {}, `What that address carries: ${CARRIES[0].toLowerCase()}${CARRIES.slice(1)}`)));
      }
    }
    if (view !== 'private') return;
    clear(privateHost);
    privateHost.append(...(feeds.status?.feeds
      ? [privateFeedControls(personId), el('p', { className: 'small muted' }, PRIVATE_LINE)]
      : [feedsNotice()]));
    focusAction(privateHost, focus);
  }

  feeds.show(paint);
  const unsub = subscribe(() => {
    if (!host.isConnected) { unsub(); return; }
    feeds.follow(getState().auth);
    if (viewNow() !== shown) paint();
  });
  return { root: host, destroy: unsub };
}

/** Subscribe (a live feed) or download once, with what the address carries. */
function openCalendar({ subscribeUrl, downloadUrl }) {
  const webcal = subscribeUrl.replace(/^https?:/, 'webcal:');
  return [
    el('div', { className: 'row-wrap' },
      el('a', { href: webcal, className: 'btn btn-primary btn-sm', dataset: { native: 'true', action: 'now-subscribe' } }, 'Subscribe in your calendar'),
      el('button', { type: 'button', className: 'btn btn-subtle btn-sm', dataset: { action: 'now-copy-feed' }, onClick: () => copyAddress(subscribeUrl) }, 'Copy address'),
      downloadLink(downloadUrl)
    ),
    el('details', { className: 'now-privacy small muted' },
      el('summary', {}, 'What the address carries'),
      el('p', {}, CARRIES)
    )
  ];
}

/**
 * Build the Now block. `items` are today's active items, `visit` the last-visit comparison,
 * `question` one question or null, `quiet` the Quiet Sky's factual next-chapter line.
 * Returns { root, destroy }.
 */
export function buildNowHome({ items, visit, question, quiet, subscribeUrl, downloadUrl, onOpenChapter }) {
  const digest = digestOffer();
  const calendar = calendarOffer({ subscribeUrl, downloadUrl });
  const root = el('section', { className: 'card now-home', dataset: { role: 'now-home' } },
    el('div', { className: 'now-grid' },
      activeBlock({ items, quiet, onOpen: onOpenChapter }),
      sinceBlock(visit)
    ),
    questionBlock(question),
    el('div', { className: 'now-return', dataset: { role: 'now-return' } },
      calendar.root,
      digest.root
    )
  );
  return { root, destroy: () => { calendar.destroy(); digest.destroy(); } };
}
