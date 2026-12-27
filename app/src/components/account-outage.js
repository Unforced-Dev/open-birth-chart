/**
 * What a page says in place of "Sign in" while the account can't be reached: the calm
 * "Can't reach your account" line and a Try again button. An outage is not "signed out".
 */

import { el, showToast } from '../lib/dom.js';
import { getState, hydrateAccount } from '../lib/store.js';

/**
 * @param {object} [o]
 * @param {string} [o.what]  what the account would show here, for the line under the heading
 * @param {() => void} [o.onBack]  redraw the page once the account answers again
 * @param {boolean} [o.title]  lead with "Can't reach your account" (off where a heading says it)
 */
export function accountOutageNotice({ what = '', onBack, title = true } = {}) {
  const retryBtn = el('button', {
    type: 'button',
    className: 'btn btn-primary btn-sm',
    dataset: { action: 'retry-account' },
    onClick: async () => {
      retryBtn.disabled = true;
      await hydrateAccount();
      retryBtn.disabled = false;
      if (getState().auth.unreachable) showToast('Still can’t reach your account. Try again in a minute.');
      else onBack?.();
    }
  }, 'Try again');
  return el('div', { className: 'stack-2', dataset: { role: 'account-outage' } },
    el('p', { className: 'small' },
      title ? el('strong', {}, 'Can’t reach your account. ') : null,
      what ? `${what} will be back when it answers. ` : '',
      'This is a problem on our side. The charts on this device are safe.'
    ),
    el('div', {}, retryBtn)
  );
}
