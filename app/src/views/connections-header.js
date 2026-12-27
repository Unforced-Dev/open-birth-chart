/**
 * One header for both Connections pages: `/connections` (1:1) and `/team` (Group / Penta).
 *
 * Layout is a fixed grid (see connections-header.css):
 *   row 1  title + one-line subtitle (fixed block height, ellipsis)
 *   row 2  mode toggle (left, own column)  |  actions (right column, never pushes the toggle)
 * On narrow screens the actions drop to their own row under the toggle.
 * Same title, same toggle labels on both pages, so the toggle never moves.
 */
import '../styles/connections-header.css';
import { el } from '../lib/dom.js';

const MODES = [
  // `connectionsMode` is a second selector the end-to-end tests click ("team").
  { mode: 'pair', href: '/connections', label: '1:1', legacy: 'pair' },
  { mode: 'group', href: '/team', label: 'Group (Penta)', legacy: 'team' }
];

/** The `1:1 | Group (Penta)` segmented toggle. */
export function buildConnectionsModeToggle(activeMode = 'pair') {
  const active = activeMode === 'team' ? 'group' : activeMode;
  return el('nav', {
    className: 'segmented connections-mode-toggle',
    'aria-label': 'Connections mode',
    dataset: { role: 'connections-mode-toggle' }
  },
    ...MODES.map(({ mode, href, label, legacy }) => el('a', {
      href,
      className: `seg-btn${active === mode ? ' is-active' : ''}`,
      'aria-current': active === mode ? 'page' : null,
      dataset: { mode, connectionsMode: legacy }
    }, label))
  );
}

/**
 * @param {object} opts
 * @param {'pair'|'group'} opts.activeMode
 * @param {string} opts.subtitle  one line; truncated with an ellipsis if longer
 * @param {Node|Node[]|null} [opts.cta]  right-column actions
 */
export function buildConnectionsHeader({ activeMode = 'pair', subtitle = '', cta = null } = {}) {
  const actions = (Array.isArray(cta) ? cta : [cta]).filter(Boolean);
  return el('header', {
    className: 'page-header connections-header',
    dataset: { role: 'connections-header', mode: activeMode }
  },
    el('div', { className: 'connections-header-text' },
      el('h1', { className: 'page-title connections-header-title' }, 'Connections'),
      el('p', { className: 'page-subtitle connections-header-subtitle', title: subtitle }, subtitle)
    ),
    el('div', { className: 'connections-header-toggle' }, buildConnectionsModeToggle(activeMode)),
    el('div', { className: 'connections-header-actions', dataset: { role: 'connections-header-actions' } }, ...actions)
  );
}
