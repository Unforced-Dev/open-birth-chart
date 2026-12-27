/**
 * One stop on the way to connecting an AI (`/connect?finish=<id>`): the account it is about to read has
 * no chart marked Me. Save the one in this browser, or ask for it, then go back to the permission page.
 * Only the short id of the waiting request travels here, never an address to send anyone to.
 */

import { el, clear, appendChildren, formatIsoDateShort } from '../lib/dom.js';
import { getLivePeople, getState, savePerson, subscribe, syncPeopleWithServer } from '../lib/store.js';
import { accountOutageNotice } from '../components/account-outage.js';
import { buildBirthForm } from './entry.js';

/** The waiting request's id from the address, or null. */
export function finishId(params) {
  const id = params.get('finish');
  return id && /^[A-Za-z0-9_-]{16,64}$/.test(id) ? id : null;
}

/** Settles once the account is known one way or the other. */
function accountLoaded() {
  if (getState().auth.loaded) return Promise.resolve();
  return new Promise((resolve) => {
    const unsub = subscribe(({ auth }) => {
      if (!auth.loaded) return;
      unsub();
      resolve();
    });
  });
}

export function renderConnectFinish(container, id, { leave = (url) => window.location.replace(url) } = {}) {
  clear(container);
  const back = `/authorize?pending=${id}`;
  const body = el('section', { className: 'card stack-4', dataset: { view: 'connect-finish' } });
  container.append(el('div', { className: 'narrow-page' }, body));
  const show = (...parts) => { clear(body); appendChildren(body, parts); };
  const goOn = () => leave(`${back}&finish=1`);
  const without = () => el('div', {}, el('button', { type: 'button', className: 'btn-link', dataset: { action: 'finish-without' }, onClick: goOn }, 'Connect without a chart for now'));
  const saving = () => show(el('p', { role: 'status' }, 'Saving your chart to your account…'));

  function askForChart() {
    show(
      el('h1', { className: 'page-title' }, 'One more step: add your chart'),
      el('p', {}, 'Your AI needs a chart to read. Enter your birth details, then we’ll take you back to finish connecting.'),
      buildBirthForm({
        submitLabel: 'Save and continue',
        onSubmit: (payload) => { savePerson({ ...payload, isSelf: true }); run(); }
      }),
      el('p', { className: 'small muted' }, 'Already entered it in another browser? Go to Open Birth Chart there and sign in with the same email.'),
      without()
    );
  }

  function askWhichIsYou(people) {
    show(
      el('h1', { className: 'page-title' }, 'Which one is you?'),
      el('p', {}, 'Your AI needs to know which chart is yours.'),
      el('div', { className: 'finish-choices' },
        ...people.map((p) => el('button', {
          type: 'button', className: 'btn btn-subtle', dataset: { action: 'finish-this-is-me', personId: p.id },
          onClick: () => { savePerson({ ...p, isSelf: true, relationship: 'self' }); run(); }
        }, `${p.name} · ${formatIsoDateShort(p.date)}`)),
        el('button', { type: 'button', className: 'btn btn-ghost', dataset: { action: 'finish-none' }, onClick: askForChart }, 'None of these. Enter mine')
      ),
      without()
    );
  }

  async function run() {
    saving();
    await accountLoaded();
    if (!body.isConnected) return;
    const { auth } = getState();
    if (auth.unreachable || auth.offline) {
      show(accountOutageNotice({ onBack: run }));
      return;
    }
    if (!auth.authenticated) {
      leave(back); // the AI's own sign-in page
      return;
    }
    const saved = await syncPeopleWithServer().catch(() => null);
    if (!body.isConnected) return;
    if (!saved) {
      show(
        el('p', { role: 'alert' }, 'We couldn’t save your chart just now. It’s still in this browser.'),
        el('div', {}, el('button', { type: 'button', className: 'btn btn-primary', dataset: { action: 'finish-retry' }, onClick: run }, 'Try again')),
        without()
      );
      return;
    }
    const people = getLivePeople().filter((p) => !String(p.id).startsWith('sample-'));
    if (people.some((p) => p.isSelf)) goOn();
    else if (people.length) askWhichIsYou(people);
    else askForChart();
  }
  run();
}
