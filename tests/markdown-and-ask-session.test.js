/**
 * Safe Markdown rendering, Ask session persistence, and UI copy checks:
 * - One safe Markdown renderer: real AI Markdown becomes headings, lists, bold, links; raw HTML and
 *   unsafe links stay inert text.
 * - Ask answers live in a session list: closing the drawer keeps the request running and the answer,
 *   the list is cleared when the account changes, and a reply landing after that is dropped.
 * - Connect AI: copy-ready .md links without the name; an example chart until one is entered.
 * - The plain-English guide and the digest wording.
 */

import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { withFakeDom } from './helpers/fake-dom.js';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith('.css')) return { shortCircuit: true, url: 'data:text/javascript,export default "";' };
    return nextResolve(specifier, context);
  }
});

// One tab's sessionStorage, so a "reload" can be simulated.
const tabStore = new Map();
Object.defineProperty(globalThis, 'sessionStorage', {
  configurable: true,
  value: {
    getItem: (k) => (tabStore.has(k) ? tabStore.get(k) : null),
    setItem: (k, v) => { tabStore.set(k, String(v)); },
    removeItem: (k) => { tabStore.delete(k); }
  }
});

const { renderMarkdown, safeHref } = await import('../app/src/lib/markdown.js');
const store = await import('../app/src/lib/store.js');
const ask = await import('../app/src/lib/ask-session.js');
const { buildAskPanel, openAskDrawer, refreshAskPill, mountAskPill } = await import('../app/src/views/readings.js');
const { chartLinks, renderConnectView } = await import('../app/src/views/connect.js');
const { renderPrimer } = await import('../app/src/lib/primer.js');

const { getState, savePerson, deletePerson, getLiveNotes } = store;
const tick = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
const tags = (root) => root.findAll((e) => Boolean(e.tagName)).map((e) => e.tagName);
const byData = (root, key, val) => root.find((e) => e.dataset?.[key] === val);

const ME = {
  name: 'Maya Lin', date: '1990-04-12', time: { certainty: 'exact', time: '14:30' },
  place: 'New York, New York, United States', iana: 'America/New_York', utcOffset: -4, lat: 40.7128, lon: -74.006, isSelf: true
};
const OTHER = {
  name: 'Ravi Shah', date: '1988-11-02', time: { certainty: 'exact', time: '06:15' },
  place: 'Mumbai, Maharashtra, India', iana: 'Asia/Kolkata', utcOffset: 5.5, lat: 19.076, lon: 72.8777, isSelf: false
};

const authAs = (user) => ({
  ...getState().auth,
  loaded: true,
  unreachable: false,
  offline: false,
  authenticated: Boolean(user),
  user: user ? { id: user, email: `${user}@example.com` } : null
});
function setAuth(user) {
  getState().auth = authAs(user);
  ask.followAccount(getState().auth);
}

beforeEach(() => {
  const s = getState();
  s.people = [];
  s.notes = [];
  s.ephemeralPerson = null;
  s.activePersonId = null;
  s.bondPair = { aId: null, bId: null, context: 'romantic' };
  s.auth = { ...s.auth, loaded: false, authenticated: false, unreachable: false, offline: false, user: null };
  tabStore.clear();
  ask.resetAskSession();
  globalThis.fetch = async () => new Response('{}', { status: 404 });
});

// ---------------------------------------------------------------------------
// Markdown
// ---------------------------------------------------------------------------

test('Markdown: what an AI writes becomes headings, bold, lists, quotes, code and links', () => withFakeDom(() => {
  const md = [
    '## Your Sun',
    'Your **Sun in Aries** is *direct*, with `natal.tropical.sun` as its id.',
    'A second line in the same paragraph.',
    '',
    '- First bullet',
    '- Second bullet',
    '  - Nested bullet',
    '',
    '1. One',
    '2. Two',
    '',
    '> A quote',
    '',
    '---',
    '',
    '```',
    'raw **not bold**',
    '```',
    '',
    'Read [the method](https://natal.unforced.dev/method) or [your notebook](/notebook).'
  ].join('\n');
  const root = renderMarkdown(md);
  const t = tags(root);
  assert.ok(t.includes('H4'), 'a ## heading is a real heading (one step down inside a card)');
  assert.equal(root.find((e) => e.tagName === 'H4').textContent, 'Your Sun');
  assert.equal(root.find((e) => e.tagName === 'STRONG').textContent, 'Sun in Aries');
  assert.equal(root.find((e) => e.tagName === 'EM').textContent, 'direct');
  assert.equal(root.find((e) => e.tagName === 'CODE').textContent, 'natal.tropical.sun');
  assert.ok(t.includes('BR'), 'a single newline is a line break');
  const uls = root.findAll((e) => e.tagName === 'UL');
  assert.equal(uls.length, 2, 'a nested bullet list sits inside the outer list');
  assert.equal(uls[1].parentNode.tagName, 'LI');
  assert.equal(root.find((e) => e.tagName === 'OL').findAll((e) => e.tagName === 'LI').length, 2);
  assert.equal(root.find((e) => e.tagName === 'BLOCKQUOTE').textContent, 'A quote');
  assert.ok(t.includes('HR'));
  const pre = root.find((e) => e.tagName === 'PRE');
  assert.equal(pre.textContent, 'raw **not bold**', 'code blocks stay literal');
  const links = root.findAll((e) => e.tagName === 'A');
  assert.deepEqual(links.map((a) => a.getAttribute('href')), ['https://natal.unforced.dev/method', '/notebook']);
  assert.equal(links[0].getAttribute('rel'), 'noopener noreferrer nofollow');
  assert.equal(links[1].getAttribute('target'), null, 'a same-site link opens in place');
  const outsideCode = root.childNodes.filter((n) => n.tagName !== 'PRE').map((n) => n.textContent).join(' ');
  assert.doesNotMatch(outsideCode, /\*\*|##|\]\(/, 'no raw markers left');
}));

test('Markdown: HTML and unsafe links render as inert text', () => withFakeDom(() => {
  const evil = [
    '<script>alert(1)</script>',
    '<img src=x onerror=alert(1)>',
    '[click](javascript:alert(1))',
    '[data](data:text/html;base64,PHNjcmlwdD4=)',
    '[proto](//evil.example/x)',
    '[spaced](https://ok.example/a b)',
    '**<b onclick=x>bold</b>**'
  ].join('\n\n');
  const root = renderMarkdown(evil);
  const t = tags(root);
  for (const bad of ['SCRIPT', 'IMG', 'B', 'IFRAME']) assert.ok(!t.includes(bad), `no ${bad} element`);
  assert.equal(root.findAll((e) => e.tagName === 'A').length, 0, 'no link from an unsafe target');
  assert.match(root.textContent, /<script>alert\(1\)<\/script>/);
  assert.match(root.textContent, /<img src=x onerror=alert\(1\)>/);
  // An unsafe link shows only its label, as plain text: no target, no raw link syntax.
  assert.ok(root.textContent.includes('>click'), 'the unsafe link keeps its label');
  for (const gone of ['javascript:', 'data:text', '//evil.example', '](']) assert.ok(!root.textContent.includes(gone), `no raw ${gone} left`);
  for (const node of root.findAll(() => true)) {
    assert.equal(node.attrs?.style, undefined, 'no inline style');
    for (const k of Object.keys(node.attrs || {})) assert.doesNotMatch(k, /^on/i, 'no event attribute');
  }
  assert.equal(safeHref('JaVaScRiPt:alert(1)'), null);
  assert.equal(safeHref(' https://x.example '), 'https://x.example');
  assert.equal(safeHref('/\\evil.example'), null);
  assert.equal(safeHref('/timing?asOf=2026-01-01'), '/timing?asOf=2026-01-01');
}));

test('Markdown: one-line ``` code, parentheses in a link, and a heading ending in # all hold', () => withFakeDom(() => {
  const root = renderMarkdown('```npm i```\n\nStill **bold** after it.\n\n[Saturn](https://en.wikipedia.org/wiki/Saturn_(planet)).\n\n# Learning C#\n\n## Done ##');
  assert.equal(root.findAll((e) => e.tagName === 'PRE').length, 0, 'not a fence');
  assert.equal(root.find((e) => e.tagName === 'STRONG')?.textContent, 'bold');
  assert.equal(root.find((e) => e.tagName === 'A').getAttribute('href'), 'https://en.wikipedia.org/wiki/Saturn_(planet)');
  assert.deepEqual(root.findAll((e) => /^H\d$/.test(e.tagName)).map((h) => h.textContent), ['Learning C#', 'Done']);
}));

test('Markdown: 8,000-character adversarial text renders without freezing the page', () => withFakeDom(() => {
  const cases = ['*a '.repeat(2666), '**a '.repeat(2000), '_a '.repeat(2666), '# a' + ' '.repeat(7990) + 'x', '[a]('.repeat(2000), '- '.repeat(3999) + 'x'];
  for (const text of cases) {
    const t0 = performance.now();
    renderMarkdown(text);
    const ms = performance.now() - t0;
    assert.ok(ms < 15000, `${JSON.stringify(text.slice(0, 12))}… took ${Math.round(ms)} ms`);
  }
}));

test('Markdown: bold italics, a tab-indented heading, and a line of bare #s', () => withFakeDom(() => {
  const r = renderMarkdown('***bold italic*** and **bold *it***\n\n\t# Tab\n\n######');
  const strong = r.findAll((e) => e.tagName === 'STRONG');
  assert.deepEqual(strong.map((s) => s.textContent), ['bold italic', 'bold it']);
  assert.equal(strong[0].find((e) => e.tagName === 'EM')?.textContent, 'bold italic');
  assert.doesNotMatch(r.childNodes[0].textContent, /\*/);
  assert.equal(r.find((e) => e.tagName === 'H3')?.textContent, 'Tab');
  assert.equal(r.childNodes[r.childNodes.length - 1].textContent, '######');
}));

test('Markdown: arithmetic and snake_case stay as written', () => withFakeDom(() => {
  assert.equal(renderMarkdown('Rated ***** and ______').findAll((e) => e.tagName === 'STRONG' || e.tagName === 'EM').length, 0, 'a run of markers is not emphasis');
  const root = renderMarkdown('5 * 3 * 2 and my_var_name and \\*literal\\*');
  assert.equal(root.findAll((e) => e.tagName === 'EM').length, 0);
  assert.equal(root.textContent, '5 * 3 * 2 and my_var_name and *literal*');
}));

test('No app module sets innerHTML for the renderer, Ask, or Notebook', () => {
  for (const f of ['app/src/lib/markdown.js', 'app/src/lib/ask-session.js', 'app/src/views/readings.js', 'app/src/views/notebook.js', 'app/src/lib/primer.js', 'app/src/views/connect.js']) {
    const src = readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /\.innerHTML|\.outerHTML|insertAdjacentHTML|\.style\s*=/, f);
  }
});

// ---------------------------------------------------------------------------
// Ask: kept when the drawer closes, cleared when the account changes
// ---------------------------------------------------------------------------

function deferredFetch() {
  let release;
  const gate = new Promise((r) => { release = r; });
  globalThis.fetch = async (url) => {
    if (!String(url).includes('/ask')) return new Response('{}', { status: 404 });
    const body = await gate;
    return Response.json(body);
  };
  return (body) => release(body);
}

test('Ask: closing the drawer keeps the question running; the answer waits behind the pill and reopens', async () => {
  setAuth('u1');
  const me = savePerson(ME, { makeActive: true });
  const answer = deferredFetch();
  await withFakeDom(async ({ body }) => {
    mountAskPill();
    const drawer = openAskDrawer({ envelope: { kind: 'chart', data: { system: 'tropical' } }, targetLabel: 'Maya · Astrology', person: me });
    const input = body.find((e) => e.tagName === 'INPUT');
    input.value = 'What does my Sun mean?';
    body.find((e) => e.tagName === 'FORM').dispatchEvent({ type: 'submit' });
    await tick();
    assert.ok(byData(body, 'role', 'ask-pending'), 'the drawer says it is working');
    assert.equal(byData(body, 'action', 'ask-pill'), null, 'no pill while the drawer is open');

    drawer.close(); // a click outside or Esc
    await tick();
    assert.equal(byData(body, 'drawer', 'ask'), null, 'the drawer is gone');
    assert.match(byData(body, 'action', 'ask-pill').textContent, /Answer coming/);

    answer({ answer: '## Short answer\n\n**Lead** with *energy*.\n\n- Start things\n- Rest after', remaining: { day: 3 } });
    await tick();
    const pill = byData(body, 'action', 'ask-pill');
    assert.match(pill.textContent, /Answer ready/, 'the finished answer is waiting, not lost');
    assert.equal(ask.getAskExchanges()[0].status, 'done');

    pill.click();
    await tick();
    const drawerAgain = byData(body, 'drawer', 'ask');
    assert.ok(drawerAgain, 'the pill reopens the drawer');
    const shown = byData(drawerAgain, 'role', 'ask-answer');
    assert.ok(shown.find((e) => e.tagName === 'H4'), 'the reopened answer renders its Markdown');
    assert.equal(shown.find((e) => e.tagName === 'STRONG').textContent, 'Lead');
    assert.match(drawerAgain.textContent, /You asked: What does my Sun mean\?/);
    byData(drawerAgain, 'action', 'ask-save-note').click();
    assert.equal(getLiveNotes().length, 1, 'a reopened answer still saves to the notebook');
    assert.match(getLiveNotes()[0].body, /^Asked: What does my Sun mean\?\n\n## Short answer/);
    drawerAgain.find((e) => e.tagName === 'BUTTON' && /Close/.test(e.textContent)).click();
    refreshAskPill();
    assert.equal(byData(body, 'action', 'ask-pill'), null, 'once read, the pill goes away');
  });
});

test('Ask: the drawer lists recent answers from this tab, one tap to show each', async () => {
  setAuth('u1');
  const me = savePerson(ME, { makeActive: true });
  globalThis.fetch = async () => Response.json({ answer: 'First answer.' });
  await withFakeDom(async ({ body }) => {
    const panel = buildAskPanel({ envelope: { kind: 'chart' }, person: me, inDrawer: true });
    body.appendChild(panel);
    panel.find((e) => e.tagName === 'INPUT').value = 'First?';
    panel.find((e) => e.tagName === 'FORM').dispatchEvent({ type: 'submit' });
    await tick();
    globalThis.fetch = async () => Response.json({ answer: 'Second answer.' });
    panel.find((e) => e.tagName === 'INPUT').value = 'Second?';
    panel.find((e) => e.tagName === 'FORM').dispatchEvent({ type: 'submit' });
    await tick();
    const recent = byData(panel, 'role', 'ask-recent');
    assert.ok(recent, 'a recent-answers strip shows');
    const item = byData(recent, 'action', 'ask-show-recent');
    assert.equal(item.textContent, 'First?');
    item.click();
    assert.match(byData(panel, 'role', 'ask-answer').textContent, /First answer\./);
  });
});

test('Ask: answers survive a reload of the tab for the same account, never for another one', async () => {
  setAuth('u1');
  const me = savePerson(ME, { makeActive: true });
  globalThis.fetch = async () => Response.json({ answer: 'Kept answer.' });
  const id = ask.startAsk({ question: 'Q1', personIds: [me.id] }, async () => ({ status: 'done', answer: 'Kept answer.' }));
  await ask.whenAskSettles(id);
  assert.ok(tabStore.get('natal_ask_recent_v1'), 'kept in this tab');
  assert.doesNotMatch(tabStore.get('natal_ask_recent_v1'), /envelope/, 'the chart context is never stored');

  // Reload, same account.
  ask.resetAskSession();
  getState().auth = { ...getState().auth, loaded: false };
  assert.deepEqual(ask.getAskExchanges(), [], 'nothing shows before the account is known');
  setAuth('u1');
  assert.equal(ask.getAskExchanges()[0]?.answer, 'Kept answer.');

  // Reload, but a different account signed in meanwhile.
  ask.resetAskSession();
  getState().auth = { ...getState().auth, loaded: false };
  setAuth('u2');
  assert.deepEqual(ask.getAskExchanges(), [], 'another account never sees it');
  assert.equal(tabStore.get('natal_ask_recent_v1'), undefined, 'and it is gone from the tab');
});

test('Ask: a reload where /api/me can\'t be read keeps the stored answers (offline is not signed out)', async () => {
  setAuth('u1');
  const id = ask.startAsk({ question: 'Kept?' }, async () => ({ status: 'done', answer: 'Yes.' }));
  await ask.whenAskSettles(id);
  ask.resetAskSession();
  getState().auth = { ...getState().auth, loaded: true, authenticated: false, user: null, offline: true };
  ask.followAccount(getState().auth);
  const offlineAsk = ask.startAsk({ question: 'Offline?' }, async () => ({ status: 'failed' }));
  await ask.whenAskSettles(offlineAsk);
  assert.match(tabStore.get('natal_ask_recent_v1') || '', /Kept\?/, 'still kept in the tab, even after asking while offline');
  getState().auth = authAs('u1');
  ask.followAccount(getState().auth);
  assert.deepEqual(ask.getAskExchanges().map((x) => x.question), ['Offline?', 'Kept?'], 'both: the stored one and the one asked meanwhile');
  assert.equal(ask.getAskExchanges()[1].answer, 'Yes.');
});

test('Ask: signing out clears the list, and an answer arriving afterwards is dropped', async () => {
  setAuth('u1');
  const done = ask.startAsk({ question: 'Before' }, async () => ({ status: 'done', answer: 'Old.' }));
  await ask.whenAskSettles(done);
  let release;
  const late = ask.startAsk({ question: 'In flight' }, () => new Promise((r) => { release = r; }));
  await tick();
  assert.equal(ask.getAskExchanges().length, 2);

  setAuth(null); // sign out
  assert.deepEqual(ask.getAskExchanges(), []);
  assert.equal(tabStore.get('natal_ask_recent_v1'), undefined);
  release({ status: 'done', answer: 'Secret for u1' });
  await ask.whenAskSettles(late);
  await tick();
  assert.deepEqual(ask.getAskExchanges(), [], 'the late answer never shows to the next person');

  setAuth('u2');
  assert.deepEqual(ask.getAskExchanges(), []);
});

test('Ask: an answer about a person who is then removed leaves the list', async () => {
  setAuth('u1');
  const me = savePerson(ME, { makeActive: true });
  const other = savePerson(OTHER, { makeActive: false });
  const id = ask.startAsk({ question: 'Us?', personIds: [me.id, other.id] }, async () => ({ status: 'done', answer: 'Bond.' }));
  await ask.whenAskSettles(id);
  assert.equal(ask.getAskExchanges().length, 1);
  deletePerson(other.id);
  assert.equal(ask.getAskExchanges().length, 0);
  assert.equal(tabStore.get('natal_ask_recent_v1'), undefined, 'and from the tab');
});

// ---------------------------------------------------------------------------
// Connect AI: Markdown links
// ---------------------------------------------------------------------------

test('Connect AI: chart and timing .md links carry the birth but never the name; bond only for saved people', () => {
  const me = savePerson(ME, { makeActive: true });
  const other = savePerson(OTHER, { makeActive: false });
  const origin = 'https://natal.unforced.dev';
  const mine = chartLinks({ origin, person: me });
  assert.equal(mine.example, false);
  assert.match(mine.chart, /^https:\/\/natal\.unforced\.dev\/chart\.md\?d=1990-04-12&t=14%3A30/);
  assert.match(mine.chart, /neutral=1/);
  assert.match(mine.chart, /detail=full/);
  assert.match(mine.timing, /^https:\/\/natal\.unforced\.dev\/timing\.md\?/);
  for (const url of [mine.chart, mine.timing]) {
    assert.doesNotMatch(url, /[?&]n=|Maya/, 'no name in the link');
  }
  assert.equal(mine.bond, null);

  const both = chartLinks({ origin, person: me, bond: { a: me, b: other } });
  assert.match(both.bond, /^https:\/\/natal\.unforced\.dev\/bond\.md\?a\.d=1990-04-12/);
  assert.doesNotMatch(both.bond, /Maya|Ravi|a\.n=|b\.n=/);

  const ex = chartLinks({ origin, person: null });
  assert.equal(ex.example, true);
  assert.match(ex.chart, /d=1990-06-15/);
});

test('Connect AI page: links sit above For developers, with the privacy line; example chart says so', () => withFakeDom(({ doc }) => {
  getState().auth = authAs(null);
  const host = doc.createElement('div');
  renderConnectView(host);
  const view = host.childNodes[0];
  const order = view.childNodes.map((n) => n.dataset?.role || n.className);
  assert.ok(order.indexOf('connect-md-links') < order.indexOf('connect-developers'), JSON.stringify(order));
  const card = byData(host, 'role', 'connect-md-links');
  assert.match(card.textContent, /Or copy a chart link to paste into any AI/);
  assert.match(card.textContent, /example chart until you enter yours/);

  const me = savePerson(ME, { makeActive: true });
  const other = savePerson({ ...OTHER, aiAccess: true }, { makeActive: false });
  const hidden = savePerson({ ...OTHER, name: 'Kai Private', date: '1994-04-12', aiAccess: false }, { makeActive: false });
  // A person kept private from AI is never linked.
  getState().bondPair = { aId: me.id, bId: hidden.id, context: 'romantic' };
  const hostHidden = doc.createElement('div');
  renderConnectView(hostHidden);
  assert.equal(byData(hostHidden, 'role', 'md-link-bond'), null, 'no bond link with someone private from AI');
  // A bond that isn't with the chart on screen is not offered either.
  getState().bondPair = { aId: other.id, bId: hidden.id, context: 'friend' };
  const hostElse = doc.createElement('div');
  renderConnectView(hostElse);
  assert.equal(byData(hostElse, 'role', 'md-link-bond'), null, 'no bond link for another pair');

  getState().bondPair = { aId: me.id, bId: other.id, context: 'romantic' };
  const host2 = doc.createElement('div');
  renderConnectView(host2);
  const card2 = byData(host2, 'role', 'connect-md-links');
  assert.ok(byData(card2, 'role', 'md-link-chart'));
  assert.ok(byData(card2, 'role', 'md-link-timing'));
  assert.match(byData(card2, 'role', 'md-link-bond').textContent, /^Bond with Ravi Shah/);
  assert.match(byData(card2, 'role', 'md-link-privacy').textContent, /\(no names\), so only paste them into an AI you trust/);
  assert.doesNotMatch(card2.findAll((e) => e.tagName === 'CODE').map((c) => c.textContent).join(' '), /Maya|Ravi/);

  deletePerson(other.id);
  const host3 = doc.createElement('div');
  renderConnectView(host3);
  assert.equal(byData(host3, 'role', 'md-link-bond'), null, 'a removed person is never linked');
  // The line covers the copy buttons too.
  assert.match(byData(host3, 'role', 'md-link-privacy').textContent, /These links and copies carry your birth date, time, and place \(no name\), so only paste them into an AI you trust\./);
}));

// ---------------------------------------------------------------------------
// Plain-English guide, digest wording
// ---------------------------------------------------------------------------

test('Plain-English guide: open on the first All Systems visit, folded after, and says what the time means', () => withFakeDom(() => {
  const mem = new Map();
  const prevLs = globalThis.localStorage;
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) } });
  try {
    const first = renderPrimer({ person: { ...ME, time: { certainty: 'unknown' } }, welcome: true });
    assert.equal(first.open, true, 'a new reader sees it');
    for (const word of ['Astrology', 'Human Design', 'Gene Keys', 'Astrocartography', 'Vedic', 'Exact time', 'Rough time', 'No time', 'Ask AI', 'Now', 'Notes']) { // "Notes", as on the header button
      assert.ok(first.textContent.includes(word), word);
    }
    assert.match(byData(first, 'role', 'primer-mine').textContent, /no time yet/);
    assert.equal(renderPrimer({}).open, false, 'a system page shows only the quiet toggle');
    // Folding it is remembered.
    first.open = false;
    first.find((e) => e.tagName === 'SUMMARY').dispatchEvent({ type: 'click' });
    assert.equal(mem.get('natal_primer_v1'), 'open', 'clicking a closed summary opens it, and that is kept');
    first.open = true;
    first.find((e) => e.tagName === 'SUMMARY').dispatchEvent({ type: 'click' });
    assert.equal(mem.get('natal_primer_v1'), 'closed');
    assert.equal(renderPrimer({ welcome: true }).open, false, 'a returning reader who folded it keeps it folded');
  } finally {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: prevLs });
  }
}));

test('Settings digest: plain words, a visible label, no "double opt-in" or "±3 days"', () => {
  const src = readFileSync(new URL('../app/src/views/settings.js', import.meta.url), 'utf8');
  assert.match(src, /'On \(confirm by email first\)'/);
  assert.match(src, /within 3 days of its peak/);
  assert.match(src, /for: 'pref-digest' }, 'Peak emails'/);
  assert.doesNotMatch(src, /double opt-in|±3 days/);
});
