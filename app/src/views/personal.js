/**
 * Optional Support & Subscription Page (`/personal`).
 *
 * Calm, modest overview of what stays free on this device vs optional support.
 * Linked only quietly as "Support" in the footer and Settings → Subscription.
 */

import { signInHref } from '../components/sign-in-form.js';
import { limits } from '@natal/contract';
import { el, clear } from '../lib/dom.js';
import { getState } from '../lib/store.js';
import { accountOutageNotice } from '../components/account-outage.js';
import { isOpenBetaMeta, refreshStagingFromHealth } from '../lib/corpus.js';

const SUPPORT_ROWS = Object.freeze([
  ['Charts, all five plates, timing scrubber & 1:1 bonds', 'Included locally', 'Included'],
  ['Saved people', 'Unlimited locally · up to 100 synced when signed in', 'Same'],
  ['Markdown notebook', 'On device + Markdown export', 'Cross-device sync'],
  ['Your own AI (MCP & .json / .md exports)', 'Included (1,000 chart units / month)', 'Same'],
  ['Typeset 7-page Print Folio', 'PNG per plate', '7-page vector PDF'],
  ['Peak-chapter digest email & deeper readings', 'Own peaks · single-turn Ask', 'Relational peaks · monthly deep readings']
]);

export function renderPersonalView(container) {
  clear(container);
  const { auth } = getState();
  const monthly = limits.PRICE.monthlyUsd;
  const yearly = limits.PRICE.yearlyUsd;

  // Say the beta is free only while the server says so (/api/health → openBeta).
  const betaLine = el('span', { className: 'hidden', dataset: { role: 'beta-line' } },
    'While the app is in beta, signing in turns these on at no cost.');
  const showBeta = () => betaLine.classList.toggle('hidden', !isOpenBetaMeta());
  showBeta();
  // On a cold load the boot health check may not be back yet; the shared refresh settles it.
  if (!isOpenBetaMeta()) refreshStagingFromHealth().then(showBeta, () => {});

  const header = el('header', { className: 'page-header' },
    el('div', {},
      el('h1', { className: 'page-title' }, 'Support Open Birth Chart'),
      el('p', { className: 'page-subtitle' },
        'Charts, plates, timing, bonds and exports are free and run in your browser, no account needed. Personal support pays for the server side: notebook sync across devices, the typeset Print Folio and deeper readings. ',
        betaLine
      )
    )
  );

  const tbody = el('tbody', {},
    ...SUPPORT_ROWS.map(([feat, freeVal, personalVal]) => el('tr', {},
      el('td', {}, feat),
      el('td', {}, freeVal),
      el('td', {}, personalVal)
    ))
  );

  const tableSection = el('section', { className: 'stack-3' },
    el('div', { className: 'table-scroll' },
      el('table', { className: 'compare-table', dataset: { role: 'support-table' } },
        el('thead', {},
          el('tr', {},
            el('th', {}, 'Capability'),
            el('th', {}, 'Free'),
            el('th', {}, `Personal ($${monthly}/mo · $${yearly}/yr)`)
          )
        ),
        tbody
      )
    ),
    el('div', { className: 'row-wrap small muted' },
      auth.unreachable
        ? accountOutageNotice({ onBack: () => container.isConnected && renderPersonalView(container) })
        : auth.authenticated
          ? el('span', {}, 'Signed in — your saved people and notes stay readable and exportable as Markdown at any time.')
          : el('a', { href: signInHref(), className: 'btn btn-subtle btn-sm' }, 'Sign in')
    )
  );

  container.append(
    el('div', { className: 'stack-5 prose-wide', dataset: { view: 'personal' } },
      header,
      tableSection
    )
  );
}
