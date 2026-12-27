/**
 * Open Birth Chart — Main SPA Entry Point
 *
 * Strict CSP compliant: zero inline scripts, zero inline style attributes,
 * zero external font/tile/CDN requests.
 */

import './styles/tokens.css';
import './styles/app.css';
import './styles/detail-panel.css';
import './styles/print.css';
import './styles/home.css';

import { initTheme, getResolvedTheme, toggleTheme, onThemeChange } from './lib/theme.js';
import { initDetailPanel, closeDetail, isOpen as isDetailOpen, setDetailFooter } from './lib/detail-panel.js';
import { pinnedNotesSection } from './views/pinned-notes.js';
import { hideTooltip } from './lib/tooltip.js';

import { el, clear, dismissToast, setToastHost, showToast } from './lib/dom.js';
import {
  getState,
  getActivePerson,
  setEphemeralPerson,
  setFrameOverride,
  findPersonByRef,
  setActivePersonId,
  setBondPair,
  savedBondContext,
  setBondEphemeral,
  getLastSystem,
  setLastSystem,
  setLastActiveSystem,
  subscribe,
  accountLabel,
  hydrateAccountWithRetry
} from './lib/store.js';
import { setAsideNotice, signedInMessage } from './components/account-actions.js';
import { signInHref } from './components/sign-in-form.js';
import {
  currentLocation,
  navigate,
  onRouteChange,
  resolveLegacyOhdRootShare,
  startRouter,
  tryDecodeCurrentShareUrl
} from './lib/router.js';
import { beginView } from './lib/corpus.js';
import { systemByPath, isChartRoute } from './lib/systems.js';
import { renderEntryView, ENTRY_HEADING } from './views/entry.js';
import { renderSystemChartView, renderCompareView, teardownActiveView } from './views/folio.js';
import { renderTimingView } from './views/timing.js';
import { renderPeopleView } from './views/people.js';
import { renderBondView } from './views/bond.js';
import { renderTeamView, addTeamMemberFromLink } from './views/team.js';
import { renderNotebookView } from './views/notebook.js';
import { mountAskPill } from './views/readings.js';
import { renderConnectView } from './views/connect.js';
import { finishId, renderConnectFinish } from './views/connect-finish.js';
import { renderSettingsView } from './views/settings.js';
import { renderFolioPrintView } from './views/folio-print.js';
import { renderPersonalView } from './views/personal.js';
import { renderPrivacyView, renderMethodView, externalLink, ENGINE_HOME } from './views/static.js';

const DESKTOP_TABS = Object.freeze([
  { path: '/chart', label: 'Chart' },
  { path: '/timing', label: 'Now' },
  { path: '/connections', label: 'Connections' },
  { path: '/people', label: 'People' }
]);

const MOBILE_TABS = Object.freeze([
  { path: '/chart', label: 'Chart', glyph: '☉' },
  { path: '/timing', label: 'Now', glyph: '◷' },
  { path: '/connections', label: 'Connections', glyph: '∞' },
  { path: '/people', label: 'People', glyph: '◎' }
]);

const MORE_LINKS = Object.freeze([
  { path: '/notebook', label: 'Notebook' },
  { path: '/connect', label: 'Connect AI' },
  { path: '/folio', label: 'Print Folio' },
  { path: '/method', label: 'Method' },
  { path: '/privacy', label: 'Privacy' },
  { path: '/settings', label: 'Settings' }
]);

const MORE_PATHS = new Set(MORE_LINKS.map((item) => item.path));

function makeBrandMarkSvg() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '20');
  svg.setAttribute('height', '20');
  svg.setAttribute('aria-hidden', 'true');
  const outer = document.createElementNS(ns, 'circle');
  outer.setAttribute('cx', '12');
  outer.setAttribute('cy', '12');
  outer.setAttribute('r', '9');
  outer.setAttribute('fill', 'none');
  outer.setAttribute('stroke', '#B87333');
  outer.setAttribute('stroke-width', '2');
  const dot = document.createElementNS(ns, 'circle');
  dot.setAttribute('cx', '12');
  dot.setAttribute('cy', '12');
  dot.setAttribute('r', '3');
  dot.setAttribute('fill', '#B87333');
  svg.append(outer, dot);
  return svg;
}

function openMoreDrawer() {
  const backdrop = el('div', {
    className: 'modal-backdrop',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': 'More sections',
    dataset: { modal: 'mobile-more' }
  });
  const panel = el('div', { className: 'modal-panel' });
  const closeBtn = el('button', { type: 'button', className: 'btn btn-ghost btn-sm', onClick: close }, 'Close');

  const navList = el('div', { className: 'stack-2' },
    ...MORE_LINKS.map((item) => el('a', {
      href: item.path,
      className: 'btn btn-subtle',
      onClick: close
    }, item.label))
  );

  panel.append(
    el('div', { className: 'sheet-head' },
      el('h2', { className: 'sheet-title' }, 'More'),
      closeBtn
    ),
    el('div', { className: 'sheet-body' }, navList)
  );
  backdrop.append(panel);

  function onKey(e) {
    if (e.key === 'Escape') close();
  }
  function close() {
    document.removeEventListener('keydown', onKey);
    backdrop.remove();
  }
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) close();
  });
  document.addEventListener('keydown', onKey);
  document.body.appendChild(backdrop);
}

let pendingLegacyToast = null;

/** Take one parameter out of the address, without a page change. */
function dropParam(name) {
  const url = new URL(window.location.href);
  url.searchParams.delete(name);
  window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
}

function applyShareUrlOnLoad() {
  const loc = currentLocation();
  const legacyRoot = resolveLegacyOhdRootShare(loc.pathname, loc.search);
  if (legacyRoot) {
    const { decoded, targetUrl, legacyView } = legacyRoot;
    if (decoded.frame) setFrameOverride(decoded.frame);
    if (decoded.route === 'bond') {
      if (decoded.a && decoded.b) {
        setBondEphemeral({ a: decoded.a, b: decoded.b, context: decoded.context || 'friend' }, { fromLink: true });
      } else if (decoded.b || decoded.person) {
        setBondEphemeral({ a: null, b: decoded.b || decoded.person, context: decoded.context || 'friend' }, { fromLink: true });
      }
    } else if (decoded.person) {
      if (legacyView === 'team') addTeamMemberFromLink({ ...decoded.person, id: null });
      else setEphemeralPerson({ ...decoded.person, id: null });
    }
    window.history.replaceState({}, '', targetUrl);
    return;
  }

  const decoded = tryDecodeCurrentShareUrl();
  if (!decoded) return;
  // A shared link's frame applies to this visit only; it never rewrites the viewer's settings.
  if (decoded.frame) setFrameOverride(decoded.frame);
  if (decoded.private) {
    if (!applyPrivateLink(decoded)) {
      privateLinkMiss = decoded;
      // With its #chapter= or #overlap=, so a digest email's link still lands on its window.
      const { pathname, hash } = currentLocation();
      privateLinkRoute = pathname + hash;
    }
    return;
  }
  if (decoded.route === 'bond' && decoded.a && decoded.b) {
    setBondEphemeral({ a: decoded.a, b: decoded.b, context: decoded.context || 'friend' }, { fromLink: true });
  } else if (decoded.person) {
    if (loc.pathname === '/team') addTeamMemberFromLink({ ...decoded.person, id: null });
    else setEphemeralPerson({ ...decoded.person, id: null });
  }
}

/** Private links carry no birth details, only refs: open them only where the person is saved. */
function applyPrivateLink(decoded) {
  if (decoded.route === 'bond') {
    const a = findPersonByRef(decoded.refA);
    const b = findPersonByRef(decoded.refB);
    if (!a || !b) return false;
    setBondPair({ aId: a.id, bId: b.id, context: decoded.context || savedBondContext(a, b) });
    return true;
  }
  const p = findPersonByRef(decoded.ref);
  if (!p) return false;
  setActivePersonId(p.id);
  return true;
}

// The private link that found no saved person on load, kept so a later account
// sync can still open it, and the route (and hash) it was opened on.
let privateLinkMiss = null;
let privateLinkRoute = null;

// /theme-init.js already set data-theme before first paint; this takes over (listeners, matchMedia).
initTheme();

function boot() {
  const root = document.getElementById('app');
  if (!root) return;
  clear(root);

  // A sign-in link that was used or has expired leads back with `?error=`: remember where to.
  const landed = currentLocation();
  const linkProblem = landed.params.has('error') ? landed.pathname : null;

  initDetailPanel();
  setDetailFooter(pinnedNotesSection);
  applyShareUrlOnLoad();

  // Desktop 5-item primary navigation: Chart · Now · Connections · People · ⋯
  const navLinks = DESKTOP_TABS.map((t) =>
    el('a', { href: t.path, className: 'nav-link', dataset: { navPath: t.path } }, t.label)
  );

  const morePopover = el('div', {
    className: 'nav-popover hidden',
    role: 'menu',
    dataset: { role: 'more-menu' }
  },
    ...MORE_LINKS.map((item) =>
      el('a', {
        href: item.path,
        className: 'nav-popover-item',
        role: 'menuitem',
        onClick: () => closeMorePopover()
      }, item.label)
    )
  );

  const desktopMoreBtn = el('button', {
    type: 'button',
    className: 'nav-link nav-more-btn',
    'aria-haspopup': 'menu',
    'aria-expanded': 'false',
    'aria-label': 'More sections',
    dataset: { action: 'desktop-more' },
    onClick: (e) => {
      e.stopPropagation();
      const willOpen = morePopover.classList.contains('hidden');
      morePopover.classList.toggle('hidden', !willOpen);
      desktopMoreBtn.setAttribute('aria-expanded', String(willOpen));
    }
  }, '⋯');

  function closeMorePopover() {
    morePopover.classList.add('hidden');
    desktopMoreBtn.setAttribute('aria-expanded', 'false');
  }

  document.addEventListener('click', (e) => {
    if (!morePopover.classList.contains('hidden') && !e.target?.closest?.('.nav-more-wrap')) {
      closeMorePopover();
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !morePopover.classList.contains('hidden')) {
      closeMorePopover();
    }
  });

  const moreWrap = el('div', { className: 'nav-more-wrap' }, desktopMoreBtn, morePopover);

  const themeToggleBtn = el('button', {
    type: 'button',
    className: 'theme-toggle',
    'aria-label': 'Toggle dark mode',
    'aria-pressed': String(getResolvedTheme() === 'dark'),
    title: 'Toggle dark mode',
    dataset: { action: 'theme-toggle' },
    onClick: () => {
      toggleTheme();
    }
  }, '◐');

  onThemeChange((resolved) => {
    themeToggleBtn.setAttribute('aria-pressed', String(resolved === 'dark'));
  });

  const accountBtn = el('a', {
    href: '/settings',
    className: 'account-pill',
    dataset: { role: 'account-pill' }
  }, 'Sign in');

  const header = el('header', { className: 'site-header' },
    el('div', { className: 'header-inner' },
      el('div', { className: 'brand-group' },
        el('a', { href: '/?home=1', className: 'brand-link', 'aria-label': 'Open Birth Chart home', dataset: { action: 'home' } },
          el('span', { className: 'brand-mark' }, makeBrandMarkSvg()),
          el('span', { className: 'brand-title' }, 'Open Birth Chart')
        )
      ),
      el('nav', { className: 'primary-nav', 'aria-label': 'Primary navigation' }, ...navLinks, moreWrap),
      el('div', { className: 'header-actions' }, themeToggleBtn, accountBtn)
    )
  );

  const main = el('main', { id: 'main-content', className: 'app-main' });

  const footer = el('footer', { className: 'site-footer' },
    el('div', { className: 'footer-inner' },
      el('span', {}, 'Open Birth Chart · Calculated locally with ', externalLink(ENGINE_HOME, 'natalengine')),
      el('nav', { className: 'footer-links', 'aria-label': 'Footer links' },
        el('a', { href: '/folio' }, 'Print Folio'),
        el('a', { href: '/connect' }, 'Connect AI'),
        el('a', { href: '/method' }, 'Method'),
        el('a', { href: '/privacy' }, 'Privacy'),
        el('a', { href: '/settings' }, 'Settings'),
        el('a', { href: '/personal' }, 'Support'),
        el('a', { href: '/llms.txt', target: '_blank', rel: 'noopener', dataset: { native: 'true' } }, 'llms.txt')
      )
    )
  );

  // Mobile 5-item bottom bar: Chart · Now · Connections · People · More
  const mobileTabLinks = MOBILE_TABS.map((t) =>
    el('a', { href: t.path, className: 'mobile-tab', dataset: { navPath: t.path } },
      el('span', { className: 'mobile-tab-glyph', 'aria-hidden': 'true' }, t.glyph),
      el('span', {}, t.label)
    )
  );
  const mobileMoreBtn = el('button', {
    type: 'button',
    className: 'mobile-tab',
    dataset: { action: 'mobile-more' },
    onClick: openMoreDrawer
  },
    el('span', { className: 'mobile-tab-glyph', 'aria-hidden': 'true' }, '⋯'),
    el('span', {}, 'More')
  );
  const mobileTabbar = el('nav', { className: 'mobile-tabbar', 'aria-label': 'Mobile navigation' },
    ...mobileTabLinks,
    mobileMoreBtn
  );

  const toastRegion = el('div', { className: 'toast-region', 'aria-live': 'polite' });
  setToastHost(toastRegion);

  const noticeHost = el('div', { className: 'account-notice-host' });
  const shell = el('div', { className: 'app-shell' }, header, noticeHost, main, footer, mobileTabbar, toastRegion);
  root.append(shell);

  function updateChrome(pathname) {
    closeMorePopover();
    const hasPerson = Boolean(getActivePerson());
    const isHome = pathname === '/' && currentLocation().params.get('home') === '1';
    for (const link of [...navLinks, ...mobileTabLinks]) {
      const target = link.dataset.navPath;
      let active = false;
      if (target === '/chart') {
        active = isChartRoute(pathname) || (pathname === '/' && hasPerson && !isHome);
      } else if (target === '/connections') {
        active = pathname === '/connections' || pathname === '/bond' || pathname === '/team';
      } else {
        active = pathname === target;
      }
      link.classList.toggle('is-active', active);
    }
    const moreActive = MORE_PATHS.has(pathname) || pathname === '/connect-ai';
    desktopMoreBtn.classList.toggle('is-active', moreActive);
    mobileMoreBtn.classList.toggle('is-active', moreActive);

    const { auth } = getState();
    clear(accountBtn);
    accountBtn.classList.toggle('is-unreachable', auth.unreachable);
    if (auth.authenticated && auth.user && !auth.unreachable) {
      accountBtn.append(el('span', { className: 'account-dot', 'aria-hidden': 'true' }));
    }
    accountBtn.append(el('span', {}, accountLabel(auth)));
    accountBtn.setAttribute('href', auth.authenticated || auth.unreachable ? '/settings' : signInHref(pathname));
    const notice = setAsideNotice();
    if ((notice?.textContent ?? '') !== noticeHost.textContent) {
      clear(noticeHost);
      if (notice) noticeHost.append(notice);
    }
  }

  // The people here changed hands (another tab, or another account signed in): never leave the last
  // account's chart on screen.
  let shownEra = getState().era;
  let drawAgain = false; // drawn for an account whose charts and notes were still on their way
  function followAccountChanges() {
    updateChrome(currentLocation().pathname);
    const { era, accountRead, signedInNews } = getState();
    if (era !== shownEra) {
      shownEra = era;
      drawAgain = true;
      dismissToast();
      // An open form or sheet belongs to the account that opened it.
      const open = '.modal-backdrop, .drawer-backdrop';
      if (document.querySelector(open)) document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); // each closes itself
      for (const n of document.querySelectorAll(open)) n.remove();
      renderCurrentRoute();
    }
    if (drawAgain && accountRead === era) {
      drawAgain = false; // once, now or never: later it could take away a form being filled in
      if (!isBusy()) renderCurrentRoute();
    }
    if (signedInNews) {
      getState().signedInNews = null;
      showToast(signedInMessage(signedInNews), signedInNews.demoted ? 9000 : 5000);
    }
  }

  /** Drawing the page again would get in the way: something is being typed or read, or the page follows the account itself. */
  function isBusy() {
    const active = document.activeElement;
    return Boolean(active?.matches('input, textarea, select, [contenteditable]') || active?.closest?.('[data-detail]') || isDetailOpen()
      || (currentLocation().pathname === '/connect' && finishId(currentLocation().params)));
  }

  function renderCurrentRoute() {
    renderRoute();
    // Cold landing: no chart yet, so the tab bar has nothing to offer and would cover the
    // form's submit button on a phone. It comes back as soon as a chart exists.
    shell.classList.toggle('is-cold-entry', !getActivePerson() && Boolean(main.querySelector('[data-view="entry"]')));
  }

  /**
   * Where /chart lands: the last view opened (All Systems counts), or Human Design for a shared link that asks for a
   * sidereal HD frame. The share query rides along, so a reload or a copied address still shows
   * the shared chart.
   */
  function preferredChartPath({ search = '', params } = {}) {
    // Only a frame the share decoder accepted counts, and only while this link still asks for it.
    const path = params?.has('frame') && getState().frameOverride ? '/human-design' : `/${getLastSystem()}`;
    return `${path}${search}`;
  }

  function renderRoute() {
    beginView();
    teardownActiveView();
    closeDetail();
    hideTooltip();
    const loc = currentLocation();
    const { pathname, params } = loc;

    // Canonical route redirect: /hexagrams -> /gene-keys (preserves query & hash)
    if (pathname === '/hexagrams') {
      navigate(`/gene-keys${loc.search}${loc.hash}`, { replace: true });
      return;
    }
    // Same for /places, the short name of the Astrocartography page.
    if (pathname === '/places') {
      navigate(`/astrocartography${loc.search}${loc.hash}`, { replace: true });
      return;
    }

    updateChrome(pathname);

    if (pathname === '/') {
      // Home (the brand mark): continue the current chart, switch to a saved one, or enter a new one.
      if (params.get('home') === '1') {
        renderEntryView(main, { home: true });
        document.title = 'Home — Open Birth Chart';
        return;
      }
      if (getActivePerson() && params.get('new') !== '1') {
        navigate(preferredChartPath(), { replace: true });
      } else {
        renderEntryView(main);
        document.title = 'Open Birth Chart';
      }
      return;
    }

    if (pathname === '/chart') {
      if (!getActivePerson()) {
        renderEntryView(main);
        document.title = `${ENTRY_HEADING.replace(/\.$/, '')} — Open Birth Chart`;
      } else {
        navigate(preferredChartPath(loc), { replace: true });
      }
      return;
    }

    if (pathname === '/compare' || pathname === '/all-systems') {
      if (!getActivePerson()) {
        renderEntryView(main, { targetSystem: 'compare' });
        document.title = 'All Systems — Open Birth Chart';
      } else {
        setLastSystem('compare');
        setLastActiveSystem('compare');
        renderCompareView(main, { focusChapterId: params.get('chapter') || null });
        document.title = 'All Systems — Open Birth Chart';
      }
      return;
    }

    const sys = systemByPath(pathname);
    if (sys && sys.slug !== 'compare') {
      if (!getActivePerson()) {
        renderEntryView(main, { targetSystem: sys.slug });
        document.title = `${sys.entryTitle} — Open Birth Chart`;
      } else {
        setLastSystem(sys.slug);
        setLastActiveSystem(sys.system);
        renderSystemChartView(main, { systemSlug: sys.slug });
        document.title = sys.pageTitle;
      }
      return;
    }

    if (pathname === '/timing') {
      renderTimingView(main, { initialDate: params.get('asOf') || null, initialLens: params.get('system') || null });
      document.title = 'Now — Open Birth Chart';
      return;
    }

    if (pathname === '/bond' || pathname === '/connections') {
      renderBondView(main);
      document.title = 'Connections — Open Birth Chart';
      return;
    }

    if (pathname === '/team') {
      renderTeamView(main);
      document.title = 'Team / Penta — Open Birth Chart';
      return;
    }

    if (pathname === '/people') {
      renderPeopleView(main);
      document.title = 'People — Open Birth Chart';
      return;
    }

    if (pathname === '/notebook') {
      renderNotebookView(main);
      document.title = 'Notebook — Open Birth Chart';
      return;
    }

    if (pathname === '/connect' || pathname === '/connect-ai') {
      const finish = finishId(params);
      if (finish) renderConnectFinish(main, finish);
      else renderConnectView(main);
      document.title = 'Connect AI — Open Birth Chart';
      return;
    }

    if (pathname === '/folio') {
      renderFolioPrintView(main);
      document.title = 'Print Folio — Open Birth Chart';
      return;
    }

    if (pathname === '/personal') {
      renderPersonalView(main);
      document.title = 'Support — Open Birth Chart';
      return;
    }

    if (pathname === '/settings') {
      renderSettingsView(main);
      document.title = 'Settings — Open Birth Chart';
      return;
    }

    if (pathname === '/privacy') {
      renderPrivacyView(main);
      document.title = 'Privacy — Open Birth Chart';
      return;
    }

    if (pathname === '/method') {
      renderMethodView(main);
      document.title = 'Method — Open Birth Chart';
      return;
    }

    navigate('/', { replace: true });
  }

  onRouteChange(() => renderCurrentRoute());
  subscribe(followAccountChanges);
  startRouter();
  const missToast = () => showToast(privateLinkMiss?.route === 'bond'
    ? 'This private link opens only where both people are saved: on this device, or in your account once you sign in.'
    : 'This private link opens only where the person is saved: on this device, or in your account once you sign in.', 6000);
  if (privateLinkMiss) {
    // Never show another person's chart under a private link: start at the entry form
    // and say why at once. If the account sync brings the person, open them below.
    navigate('/?new=1', { replace: true });
    missToast();
  } else {
    renderCurrentRoute();
    if (pendingLegacyToast) {
      const msg = pendingLegacyToast;
      pendingLegacyToast = null;
      showToast(msg, 5000);
    }
  }

  // An Ask answer that is still coming, or hasn't been read, keeps a pill to reopen it.
  mountAskPill();

  // Back online: read the account, and save what couldn't be saved.
  window.addEventListener('online', () => {
    const { auth, syncFailed } = getState();
    if (auth.offline || syncFailed) hydrateAccountWithRetry().catch(() => {});
  });

  // Non-blocking account hydration (graceful offline fallback). Once a signed-in
  // account's people, notes and entitlements arrive, redraw the page, unless the
  // visitor is already typing.
  hydrateAccountWithRetry().then(() => {
    if (linkProblem) {
      // Someone already signed in has no use for the message.
      if (getState().auth.authenticated) dropParam('error');
      else navigate(`/settings?link=used&next=${encodeURIComponent(linkProblem)}`, { replace: true });
    }
    if (!getState().auth.authenticated) return;
    if (privateLinkMiss) {
      const pending = privateLinkMiss;
      privateLinkMiss = null;
      // Only take over if the visitor is still on the entry form we sent them to and not
      // typing; otherwise leave the link unapplied rather than swap people under them.
      if (!isBusy() && currentLocation().pathname === '/' && applyPrivateLink(pending)) {
        navigate(privateLinkRoute || '/chart', { replace: true });
        showToast('Opened from your account.');
        return;
      }
    }
    if (!isBusy()) renderCurrentRoute();
  }).catch(() => {});
}

boot();
