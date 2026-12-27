/** What a person can do with a whole account or browser: sign out, clear, download, delete. */

import { el, showToast, downloadTextFile } from '../lib/dom.js';
import {
  accountFetch, addSetAside, clearBrowser, getLiveNotes, getLivePeople, getState, hydrateAccount, onlyOnThisDevice, removeSetAside, setAsideCount, signOut
} from '../lib/store.js';
import { serializePeopleBackup } from '../lib/people-import.js';
import { askDialog } from './ask-dialog.js';
import { linkSentNote, sendSignInLink } from './sign-in-form.js';

const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const list = ({ people, notes }) => [people && count(people, 'chart', 'charts'), notes && count(notes, 'note', 'notes')].filter(Boolean).join(' and ');

/** What clearing would lose, or '' when it is all on the account. */
function lossLine({ checked, people, notes }) {
  if (!checked) return 'We can’t check right now whether everything here is saved. Clearing will delete anything that isn’t.';
  const total = people + notes;
  if (!total) return '';
  return `${list({ people, notes })} ${total === 1 ? 'is' : 'are'} only on this device. Clearing will delete ${total === 1 ? 'it' : 'them'}.`;
}

/** Clearing takes what another account left here too: say so. */
function othersLine() {
  const others = setAsideCount();
  return others.people + others.notes ? `Clearing also removes ${list(others)} from another account.` : null;
}

/** Ask what to leave behind, then sign out. `onDone` runs once signed out. */
export async function askSignOut({ onDone }) {
  const { email } = getState().auth.user;
  const only = await onlyOnThisDevice();
  const loss = lossLine(only);
  const leave = async (clear) => {
    if (!await signOut({ clear })) {
      showToast('Couldn’t sign you out. Check your connection and try again.', 6000);
      return false;
    }
    showToast(clear ? 'Signed out. This browser is clear.' : 'Signed out. Your charts are still in this browser.', 5000);
    onDone();
  };
  askDialog({
    title: 'Sign out',
    body: [
      loss ? el('p', { dataset: { role: 'unsaved' } }, el('strong', {}, loss)) : null,
      !loss ? `Your charts and notes are saved to ${email}.` : only.checked ? `Everything else is saved to ${email}.` : null,
      othersLine()
    ],
    actions: [
      { label: 'Sign out and clear this browser', kind: 'btn-primary', action: 'sign-out-clear', onPress: () => leave(true) },
      { label: 'Sign out, keep a copy here', action: 'sign-out-keep', onPress: () => leave(false) },
      { label: 'Cancel', kind: 'btn-ghost', action: 'cancel' }
    ]
  });
}

/** Signed out, with charts still here (a copy kept, or an expired sign-in on a shared computer). */
export function askClearBrowser({ onDone }) {
  const here = { people: getLivePeople().length, notes: getLiveNotes().length };
  askDialog({
    title: 'Clear this browser?',
    body: [`This deletes ${list(here) || 'everything saved'} from this browser. Anything saved to an account stays there.`, othersLine()],
    actions: [
      { label: 'Clear this browser', kind: 'btn-danger', action: 'clear-browser', onPress: () => { clearBrowser(); showToast('This browser is clear.'); onDone(); } },
      { label: 'Cancel', kind: 'btn-ghost', action: 'cancel' }
    ]
  });
}

/** Everything the account holds, plus what is in this browser, as one file. False when it could not be read. */
export async function downloadMyData() {
  const res = await accountFetch('/api/account').catch(() => null);
  const reply = await res?.json().catch(() => null);
  const account = res?.ok ? reply : null;
  if (!account) {
    showToast(reply?.message || 'Couldn’t read your data just now. Try again in a minute.', 6000);
    return false;
  }
  const inThisBrowser = { people: serializePeopleBackup(getLivePeople()).people, notes: getLiveNotes() };
  downloadTextFile(`open-birth-chart-my-data-${account.exportedAt.slice(0, 10)}.json`, JSON.stringify({ ...account, inThisBrowser }, null, 2), 'application/json;charset=utf-8');
  showToast('Your data is downloading.');
  return true;
}

export function askDeleteAccount({ onDone }) {
  const { email, id } = getState().auth.user;
  const body = [
    'This deletes your saved people, notes, readings and email settings, and disconnects your AIs. It can’t be undone.',
    el('p', { className: 'small muted' }, 'It clears this browser too. Copies on your other devices stay until you clear them there.'),
    othersLine()
  ];
  const again = async (dialog) => {
    const problem = await sendSignInLink(email, '/settings?delete=1');
    if (problem) {
      showToast(problem, 6000);
      return false;
    }
    dialog.show({
      title: 'Delete your account?',
      body: [linkSentNote(email, { why: 'and we’ll bring you back here to finish deleting.', onAgain: () => again(dialog) })],
      actions: [{ label: 'Close', action: 'cancel' }]
    });
    return false;
  };
  askDialog({
    title: 'Delete your account?',
    body,
    actions: [
      { label: 'Download my data first', action: 'download-data', onPress: async () => { await downloadMyData(); return false; } },
      {
        label: 'Delete account', kind: 'btn-danger', action: 'delete-account',
        onPress: async (dialog) => {
          const res = await accountFetch('/api/account', { method: 'DELETE', headers: { 'x-obc-account': id } }).catch(() => null);
          const reply = await res?.json().catch(() => null);
          if (reply?.deleted) {
            // The session is gone already; signing out drops its cookie. Clear this browser either way.
            if (!await signOut({ clear: true })) {
              clearBrowser();
              await hydrateAccount();
            }
            showToast('Your account is deleted, and this browser is clear.', 6000);
            onDone();
            return true;
          }
          if (reply?.error === 'sign_in_again') {
            dialog.show({
              title: 'Delete your account?',
              body: [`To make sure it’s you, we’ll email a link to ${email}. Open it in this browser to finish.`],
              actions: [
                { label: 'Email me a link', kind: 'btn-primary', action: 'delete-send-link', onPress: () => again(dialog) },
                { label: 'Cancel', kind: 'btn-ghost', action: 'cancel' }
              ]
            });
            return false;
          }
          showToast(reply?.message || 'Your account could not be deleted just now. Try again in a minute.', 6000);
          return false;
        }
      },
      { label: 'Cancel', kind: 'btn-ghost', action: 'cancel' }
    ]
  });
}

/** Under the header while another account's charts are in this browser. Null when there are none. */
export function setAsideNotice() {
  const n = setAsideCount();
  if (!getState().auth.authenticated || !(n.people + n.notes)) return null;
  const one = n.people + n.notes === 1;
  return el('section', { className: 'account-notice', role: 'status', dataset: { role: 'set-aside' } },
    el('p', {}, `This browser has ${list(n)} from another account. ${one ? 'It was' : 'They were'} not added to yours.`),
    el('div', { className: 'row-wrap' },
      el('button', {
        type: 'button', className: 'btn btn-subtle btn-sm', dataset: { action: 'add-set-aside' },
        onClick: async (e) => {
          const button = e.currentTarget;
          button.disabled = true;
          const added = await addSetAside();
          button.disabled = false;
          showToast(added ? list(added) ? `${list(added)} added, hidden from AI until you choose.` : 'Nothing new to add.' : 'Can’t reach your account just now. Try again in a minute.', 5000);
        }
      }, one ? 'Add it' : 'Add them'),
      el('button', {
        type: 'button', className: 'btn btn-ghost btn-sm', dataset: { action: 'remove-set-aside' },
        onClick: () => askDialog({
          title: `Remove ${list(n)}?`,
          body: ['This removes them from this browser. Anything saved to the other account stays there.'],
          actions: [
            { label: 'Remove from this browser', kind: 'btn-danger', action: 'confirm-remove-set-aside', onPress: () => { removeSetAside(); } },
            { label: 'Cancel', kind: 'btn-ghost', action: 'cancel' }
          ]
        })
      }, 'Remove from this browser')
    )
  );
}

/** What signing in did, in one or two sentences. */
export function signedInMessage({ added, me, demoted }) {
  if (demoted) return `Signed in. Your account already has a Me: ${me}. We added ${demoted} as another person.`;
  return added ? `Signed in. ${count(added, 'chart from this browser is', 'charts from this browser are')} now in your account.` : 'Signed in.';
}
