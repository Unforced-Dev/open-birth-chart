/**
 * Settings: account (sign in by email, sign out, download, delete), peak emails, calendar feed and
 * preferences (`/settings`). `?next=` is the page to return to after signing in, `?link=used` says the
 * last link no longer works, `?delete=1` comes back from the link that confirms deleting.
 */

import { el, appendChildren, clear, showToast } from '../lib/dom.js';
import { accountLabel, getLiveNotes, getLivePeople, getState, updatePrefs, setFrameOverride, getHdCompare, subscribe } from '../lib/store.js';
import { getThemePref, setThemePref, onThemeChange } from '../lib/theme.js';
import { createDigestSetting } from '../lib/digest.js';
import { accountOutageNotice } from '../components/account-outage.js';
import { askClearBrowser, askDeleteAccount, askSignOut, downloadMyData } from '../components/account-actions.js';
import { createSignInForm, returnPath } from '../components/sign-in-form.js';
import { createCalendarFeedCard } from './now-home.js';

export function renderSettingsView(container) {
  clear(container);
  const state = getState();
  const { prefs } = state;

  const header = el('header', { className: 'page-header' },
    el('div', {},
      el('h1', { className: 'page-title' }, 'Settings'),
      el('p', { className: 'page-subtitle' }, 'You don’t need an account to use your charts. Sign in to keep them on all your devices, connect your AI, or get an email when a chapter peaks.')
    )
  );

  // 1. Account: sign in, or what to do with the account you're in
  const params = new URLSearchParams(globalThis.location?.search ?? '');
  const redraw = () => { if (page.isConnected) renderSettingsView(container); };
  let signInForm = null; // while the card is showing one
  const buildAuthCard = () => {
    const { auth } = getState();
    signInForm = null;
    const signedIn = auth.authenticated && auth.user;
    const authCard = el('section', { className: 'card stack-4', dataset: { role: 'auth-card' } },
      el('div', { className: 'kicker' }, 'Account'),
      el('h2', { className: 'serif' }, auth.unreachable ? accountLabel(auth) : signedIn ? 'Signed in' : auth.offline ? 'You’re offline' : 'Sign in with your email')
    );

    if (auth.unreachable) {
      authCard.append(accountOutageNotice({
        title: false,
        // The account's preferences may have come with it; don't redraw under someone using the page.
        onBack: () => {
          if (page.isConnected && !document.activeElement?.matches?.('input, select')) renderSettingsView(container);
        }
      }));
    } else if (signedIn) {
      authCard.append(
        el('div', {},
          el('strong', {}, auth.user.email || auth.user.name || 'Signed-in account'),
          el('p', { className: 'small' }, 'Your charts and notes are saved to this account.')
        ),
        el('div', { className: 'row-wrap' },
          el('a', { href: '/connect', className: 'btn btn-subtle btn-sm' }, 'Connect your AI'),
          el('button', { type: 'button', className: 'btn btn-subtle btn-sm', dataset: { action: 'download-my-data' }, onClick: downloadMyData }, 'Download my data'),
          el('button', {
            type: 'button', className: 'btn btn-subtle btn-sm', dataset: { action: 'sign-out' },
            onClick: async (e) => {
              const btn = e.currentTarget;
              btn.disabled = true; // it checks what is saved first
              await askSignOut({ onDone: () => { calendarCard.forget(); redraw(); } });
              btn.disabled = false;
            }
          }, 'Sign out')
        ),
        el('div', { className: 'account-delete' },
          el('button', { type: 'button', className: 'btn-link', dataset: { action: 'ask-delete-account' }, onClick: () => askDeleteAccount({ onDone: redraw }) }, 'Delete account'))
      );
    } else if (auth.offline) {
      authCard.append(el('p', {}, 'Charts on this device still work. Sign-in comes back when you’re online.'));
    } else {
      signInForm = createSignInForm({ next: returnPath(params.get('next')) });
      appendChildren(authCard, [
        params.get('link') === 'used' ? el('p', { className: 'account-warning', role: 'status', dataset: { role: 'link-used' } }, 'That sign-in link has expired or was already used. Enter your email for a new one.') : null,
        el('p', {}, 'No password. We’ll email you a link.'),
        signInForm.root,
        getLivePeople().length || getLiveNotes().length
          ? el('div', { className: 'account-delete' },
              el('button', { type: 'button', className: 'btn-link', dataset: { action: 'ask-clear-browser' }, onClick: () => askClearBrowser({ onDone: redraw }) }, 'Clear my charts from this browser'))
          : null
      ]);
    }
    return authCard;
  };
  const authHost = el('div', {}, buildAuthCard());

  // 2. Peak-Chapter Digest Card
  // The select shows the account's real setting, read from the server. Until it is read, Update
  // stays off: saving a guessed "Off" would unsubscribe someone who is subscribed.
  const digestMsg = el('p', { className: 'small muted' },
    'Sent only when a chapter is within 3 days of its peak, never on a fixed schedule (at most a few emails a month).'
  );
  const digestSel = el('select', {
    id: 'pref-digest',
    className: 'select digest-select',
    disabled: true
  },
    el('option', { value: 'off' }, 'Off'),
    el('option', { value: 'peaks' }, 'On (confirm by email first)')
  );
  const digestState = el('p', { className: 'small', dataset: { role: 'digest-state' } });
  const digestSaveBtn = el('button', {
    type: 'button',
    className: 'btn btn-subtle btn-sm',
    disabled: true,
    onClick: async () => {
      const digestCadence = digestSel.value;
      const result = await digest.save(digestCadence);
      if (result.skipped || result.stale) return; // nothing read yet, a save in flight, or another account now
      if (result.offline) {
        showToast('Digest requires the Worker backend.');
      } else if (result.ok) {
        showToast(digestCadence === 'off' ? 'Digest turned off.'
          : result.data?.confirmed ? 'The digest is already on.'
            : result.data?.emailSent === false ? 'A confirmation went out a few minutes ago: check your email.'
              : 'Digest confirmation email queued.');
      } else if (result.status === 404 || result.status === 501) {
        showToast('Digest endpoint not active on this server yet.');
      } else {
        // Say what the server said (e.g. no saved "me" chart yet), never a generic stand-in.
        showToast(result.data?.message || `The digest could not be updated (error ${result.status}).`, 6000);
      }
    }
  }, 'Update digest');

  const digestHint = el('div', {});
  let shownDigestStatus = null;
  // Paint the card from the shared digest setting; the select only ever shows what was read.
  const paintDigestCard = () => {
    const { auth } = getState();
    const status = digest.status;
    if (!digest.account) {
      digestState.textContent = '';
    } else if (!status) {
      digestState.textContent = 'Reading your digest setting…';
    } else if (status.error) {
      clear(digestState);
      digestState.append(
        'Can\u2019t read your digest setting right now, so it can\u2019t be changed. ',
        el('button', { type: 'button', className: 'btn btn-subtle btn-sm', dataset: { action: 'retry-digest' }, onClick: () => digest.read() }, 'Try again')
      );
    } else {
      // Set the select only when a new setting arrives, so a store change can't undo an unsaved pick.
      if (status !== shownDigestStatus) digestSel.value = status.cadence === 'peaks' ? 'peaks' : 'off';
      digestState.textContent = status.cadence !== 'peaks'
        ? 'Now: off.'
        : status.confirmed
          ? 'Now: on. You get an email when a chapter peaks.'
          : 'Now: waiting for you to confirm from the email we sent.';
    }
    shownDigestStatus = status;
    digestSel.disabled = digestSaveBtn.disabled = !digest.account || !status || Boolean(status.error) || digest.sending;
    clear(digestHint);
    if (!auth.authenticated && !auth.unreachable) {
      digestHint.append(el('p', { className: 'small muted' }, 'Sign in above to enable peak-chapter emails.'));
    }
  };
  const digest = createDigestSetting({ onChange: paintDigestCard });
  const updateDigestCard = () => {
    digest.follow(getState().auth);
    paintDigestCard();
  };
  updateDigestCard();

  const digestCard = el('section', { className: 'card stack-3', dataset: { role: 'digest-card' } },
    el('div', { className: 'kicker' }, 'Peak-Chapter Digest'),
    el('h2', { className: 'serif' }, 'Email me when a chapter peaks'),
    digestMsg,
    digestState,
    el('div', { className: 'field' },
      el('label', { className: 'field-label', for: 'pref-digest' }, 'Peak emails'),
      el('div', { className: 'row-wrap inline-form-row' }, digestSel, digestSaveBtn)
    ),
    digestHint
  );

  // Private calendar addresses: what is on, Rotate, Revoke
  const calendarCard = createCalendarFeedCard();

  // 3. Chart & App Preferences
  const themePref = getThemePref();
  let themeSelect = null;
  const prefsCard = el('section', { className: 'card stack-4', dataset: { role: 'prefs-card' } },
    el('div', { className: 'kicker' }, 'Preferences'),
    el('h2', { className: 'serif' }, 'Chart & Display Defaults'),
    el('div', { className: 'form-grid-2' },
      el('div', { className: 'field' },
        el('label', { className: 'field-label', for: 'pref-theme' }, 'Appearance'),
        themeSelect = el('select', {
          id: 'pref-theme',
          className: 'select',
          dataset: { control: 'theme-pref' },
          onChange: (e) => {
            setThemePref(e.target.value);
            showToast('Appearance preference saved.');
          }
        },
          el('option', { value: 'system', selected: themePref === 'system' }, 'System (default)'),
          el('option', { value: 'light', selected: themePref === 'light' }, 'Light'),
          el('option', { value: 'dark', selected: themePref === 'dark' }, 'Dark')
        )
      ),
      el('div', { className: 'field' },
        el('label', { className: 'field-label', for: 'pref-houses' }, 'Tropical house system'),
        el('select', {
          id: 'pref-houses',
          className: 'select',
          onChange: (e) => {
            updatePrefs({ houseSystem: e.target.value });
            showToast('House system preference saved.');
          }
        },
          el('option', { value: 'whole-sign', selected: prefs.houseSystem === 'whole-sign' }, 'Whole Sign (default)'),
          el('option', { value: 'placidus', selected: prefs.houseSystem === 'placidus' }, 'Placidus')
        )
      ),
      el('div', { className: 'field' },
        el('label', { className: 'field-label', for: 'pref-vedic-style' }, 'Vedic chart layout'),
        el('select', {
          id: 'pref-vedic-style',
          className: 'select',
          onChange: (e) => {
            updatePrefs({ vedicStyle: e.target.value });
            showToast('Vedic chart style saved.');
          }
        },
          el('option', { value: 'south', selected: prefs.vedicStyle === 'south' }, 'South Indian (default)'),
          el('option', { value: 'north', selected: prefs.vedicStyle === 'north' }, 'North Indian')
        )
      ),
      el('div', { className: 'field' },
        el('label', { className: 'field-label', for: 'pref-hd-compare' }, 'HD Sidereal comparison'),
        el('select', {
          id: 'pref-hd-compare',
          className: 'select',
          onChange: (e) => {
            setFrameOverride(null);
            updatePrefs({ hdCompare: e.target.value || null });
            showToast('HD comparison preference saved.');
          }
        },
          el('option', { value: '', selected: !getHdCompare() }, 'Off (Tropical default)'),
          el('option', { value: 'lahiri', selected: getHdCompare() === 'lahiri' }, 'Lahiri sidereal'),
          el('option', { value: 'fagan-bradley', selected: getHdCompare() === 'fagan-bradley' }, 'Fagan-Bradley sidereal'),
          el('option', { value: 'true-sidereal-midpoint', selected: getHdCompare() === 'true-sidereal-midpoint' }, 'True Sidereal Midpoint')
        )
      ),
      el('div', { className: 'field' },
        el('label', { className: 'field-label', for: 'pref-ayanamsa' }, 'Vedic ayanamsa (fixed in v1)'),
        el('input', { id: 'pref-ayanamsa', className: 'input', value: 'Lahiri (Chitrapaksha)', disabled: true })
      )
    ),
    el('label', { className: 'switch-row' },
      el('span', {},
        el('strong', { className: 'small' }, 'Let my AI read new notes by default'),
        el('div', { className: 'small muted' }, 'Recommended: off, so you opt in per note.')
      ),
      el('input', {
        type: 'checkbox',
        checked: Boolean(prefs.newNotesVisibleToAi),
        onChange: (e) => {
          updatePrefs({ newNotesVisibleToAi: e.target.checked });
          showToast('Default note AI access updated.');
        }
      })
    ),
    el('label', { className: 'switch-row' },
      el('span', {},
        el('strong', { className: 'small' }, 'Use neutral names in Prompt Cards by default'),
        el('div', { className: 'small muted' }, 'Replaces first names with Person A / Person B when copying.')
      ),
      el('input', {
        type: 'checkbox',
        checked: prefs.promptCardNames === 'neutral',
        onChange: (e) => {
          updatePrefs({ promptCardNames: e.target.checked ? 'neutral' : 'first-name' });
          showToast('Prompt Card default updated.');
        }
      })
    )
  );

  const supportNote = el('p', { className: 'quiet-device-note', dataset: { role: 'support-link' } },
    'Charts and local exports stay on your device. ',
    el('a', { href: '/personal' }, 'Optional support →')
  );

  const page = el('div', { className: 'stack-5', dataset: { view: 'settings' } },
    header,
    authHost,
    digestCard,
    calendarCard.root,
    prefsCard,
    supportNote
  );
  container.append(page);

  // Keep the select in step with the header toggle (◐) while this page is open.
  const unsubTheme = onThemeChange((_resolved, pref) => {
    if (!themeSelect?.isConnected) { unsubTheme(); return; }
    themeSelect.value = pref;
  });

  // The account can turn out to be unreachable, or come back, while this page is open. The digest
  // controls follow at once; the account card waits while someone is typing their address, and an
  // address already typed (perhaps with "Check your email" under it) goes only once they're signed in.
  const accountState = () => {
    const { authenticated, unreachable, offline, user } = getState().auth;
    return `${Boolean(authenticated)}/${user?.email ?? ''}/${Boolean(unreachable)}/${Boolean(offline)}`;
  };
  // Back from the link that proves it's you: carry on where the question was asked.
  let deleteAsked = params.get('delete') !== '1';
  const finishDelete = () => {
    if (deleteAsked || !getState().auth.authenticated) return;
    deleteAsked = true;
    history.replaceState(history.state, '', '/settings');
    askDeleteAccount({ onDone: redraw });
  };
  let shown = accountState();
  const followAccount = () => {
    updateDigestCard();
    calendarCard.follow(getState().auth);
    finishDelete();
    const now = accountState();
    if (now === shown) return;
    const input = signInForm?.input;
    if (input && document.activeElement === input) return;
    if (signInForm && (!input || input.value) && !getState().auth.authenticated) return;
    shown = now;
    clear(authHost);
    authHost.append(buildAuthCard());
  };
  const unsubAccount = subscribe(() => {
    if (!page.isConnected) { unsubAccount(); return; }
    followAccount();
  });
  authHost.addEventListener('focusout', followAccount);
  finishDelete();
}
