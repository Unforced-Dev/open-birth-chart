/**
 * Notebook memory: keep it, find it, let your AI know it.
 * - An Ask answer saves to the notebook as the question, the answer and what it was about; markup stays text.
 * - A note pinned to the exact item clicked shows again in that item's panel, for that saved chart only.
 * - A note on a chapter shows again when the cycle returns (another pass of the same chapter).
 * - The note box says "Let my AI read this", off by default, and carries the one question.
 * - Notebook: plain title, past readings with signed-out, outage, empty and error states.
 * - Connect AI: pick, copy, try; all protocol talk folded under "For developers".
 * - Consent: my chart ticked; my notes and other people off until chosen; scopes unchanged.
 * - Bonds: Reading, Ask, Note, and Share holding the link and Copy for AI.
 */

import { after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { subjectRef } from '@natal/contract';
import { withFakeDom } from './helpers/fake-dom.js';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:workers') {
      return { shortCircuit: true, url: 'data:text/javascript,export class WorkerEntrypoint {}' };
    }
    if (specifier.endsWith('.css')) {
      return { shortCircuit: true, url: 'data:text/javascript,export default "";' };
    }
    return nextResolve(specifier, context);
  }
});

const store = await import('../app/src/lib/store.js');
const { getState, savePerson, saveNote, getLiveNotes, setBondPair, setEphemeralPerson, setActivePersonId } = store;
const { askAnswerNote, buildAskPanel, savedPersonIdFor } = await import('../app/src/views/readings.js');
const { panelNoteAnchor, pinnedNotesSection } = await import('../app/src/views/pinned-notes.js');
const { openNoteModal } = await import('../app/src/views/note-modal.js');
const { renderNotebookView } = await import('../app/src/views/notebook.js');
const { renderConnectView } = await import('../app/src/views/connect.js');
const { renderBondView } = await import('../app/src/views/bond.js');
const { consentPage, grantedScopes } = await import('../worker/oauth-ui.js');

const realFetch = globalThis.fetch;
after(() => { globalThis.fetch = realFetch; });
const tick = async (n = 6) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };

const ME = {
  name: 'Maya Lin', date: '1990-04-12', time: { certainty: 'exact', time: '14:30' },
  place: 'New York, New York, United States', iana: 'America/New_York', utcOffset: -4, lat: 40.7128, lon: -74.006, isSelf: true
};
const OTHER = {
  name: 'Ravi Shah', date: '1988-11-02', time: { certainty: 'exact', time: '06:15' },
  place: 'Mumbai, Maharashtra, India', iana: 'Asia/Kolkata', utcOffset: 5.5, lat: 19.076, lon: 72.8777, isSelf: false
};

const signedOut = { ...getState().auth, authenticated: false, unreachable: false, user: null };
beforeEach(() => {
  const s = getState();
  s.notes = [];
  s.people = [];
  s.ephemeralPerson = null;
  s.activePersonId = null;
  s.prefs.newNotesVisibleToAi = false;
  s.auth = { ...signedOut };
  globalThis.fetch = async () => new Response('{}', { status: 404 });
});

const text = (node) => node?.textContent || '';
const byData = (root, key, val) => root.find((e) => e.dataset?.[key] === val);

// ---------------------------------------------------------------------------
// Save an Ask answer to the notebook
// ---------------------------------------------------------------------------

test('An Ask answer becomes a note: question, answer, and what it was about', () => {
  const me = savePerson(ME, { makeActive: true });
  const other = savePerson(OTHER, { makeActive: false });

  const chapter = askAnswerNote({ question: 'What does this ask of me?', answer: 'Slow down.\n\nContinue in your own AI →', chapterId: 'ch:transit.saturn.square.sun@2026-03-01', person: me, targetLabel: 'Saturn square Sun' });
  assert.equal(chapter.anchorKind, 'chapter');
  assert.equal(chapter.anchorId, 'ch:transit.saturn.square.sun@2026-03-01');
  assert.equal(chapter.personId, me.id);
  assert.equal(chapter.anchorLabel, 'Saturn square Sun');
  assert.equal(chapter.body, 'Asked: What does this ask of me?\n\nSlow down.', 'the in-app footer is not saved');

  const bond = askAnswerNote({ question: 'Where do we meet?', answer: 'In the 6-59.', envelope: { kind: 'bond', id: 'natal.calc/1:bond:abc', data: { context: 'friend' } }, person: me, other, focus: { kind: 'bond', context: 'friend' } });
  assert.deepEqual([bond.anchorKind, bond.anchorId, bond.personId, bond.otherPersonId], ['bond', 'natal.calc/1:bond:abc', me.id, other.id]);

  const chart = askAnswerNote({ question: 'Q', answer: 'A', envelope: { kind: 'chart', data: { system: 'hd' } }, person: me });
  assert.deepEqual([chart.anchorKind, chart.anchorId, chart.personId], ['calc', null, me.id]);

  // A chart from a link that was never saved: no person on the note, never someone else's id.
  const unsaved = askAnswerNote({ question: 'Q', answer: 'A', envelope: { kind: 'chart', data: { system: 'hd' } }, person: { ...OTHER, id: 'person_not_saved' } });
  assert.deepEqual([unsaved.anchorKind, unsaved.personId, unsaved.otherPersonId], ['date', null, null]);

  // A bond answer whose first person was never saved can't name the second person on the note, so
  // it stays private even when new notes default to visible: the second person's own switch holds.
  getState().prefs.newNotesVisibleToAi = true;
  const orphan = askAnswerNote({ question: 'Q', answer: 'A', envelope: { kind: 'bond', id: 'b' }, person: { ...ME, id: 'unsaved' }, other, focus: { kind: 'bond', context: 'friend' } });
  assert.deepEqual([orphan.anchorKind, orphan.otherPersonId, orphan.aiAccess], ['date', null, false]);
  assert.equal('aiAccess' in bond, false, 'a fully named bond note follows the default');
  getState().prefs.newNotesVisibleToAi = false;

  const long = askAnswerNote({ question: 'Q', answer: 'x'.repeat(9000), person: me });
  assert.ok(long.body.length <= 8000, `body fits a note (${long.body.length})`);
});

test('Ask panel: "Save to notebook" saves once, private by default, and markup in the answer stays text', async () => {
  const me = savePerson(ME, { makeActive: true });
  const evil = '<img src=x onerror=alert(1)> Your Sun is in Aries.';
  globalThis.fetch = async (url) => (String(url).includes('/ask')
    ? Response.json({ answer: evil, remaining: { day: 4 } })
    : new Response('{}', { status: 404 }));
  await withFakeDom(async ({ doc, body }) => {
    const host = doc.createElement('div');
    body.appendChild(host);
    const panel = buildAskPanel({ envelope: { kind: 'chart', data: { system: 'tropical' } }, targetLabel: 'Maya · Astrology', person: me });
    host.appendChild(panel);
    const input = panel.find((e) => e.tagName === 'INPUT');
    input.value = 'Where is my Sun?';
    panel.find((e) => e.tagName === 'FORM').dispatchEvent({ type: 'submit' });
    await tick();
    const answer = byData(panel, 'role', 'ask-answer');
    assert.ok(answer, 'the answer shows');
    assert.equal(panel.findAll((e) => e.tagName === 'IMG').length, 0, 'answer markup is never parsed');
    assert.match(text(answer), /<img src=x onerror=alert\(1\)>/);

    byData(panel, 'action', 'ask-save-note').click();
    const notes = getLiveNotes();
    assert.equal(notes.length, 1);
    assert.equal(notes[0].aiAccess, false, 'off unless the person chose otherwise');
    assert.equal(notes[0].personId, me.id);
    assert.equal(notes[0].body, `Asked: Where is my Sun?\n\n${evil}`);
    assert.equal(notes[0].anchorLabel, 'Ask');
    assert.equal(byData(panel, 'action', 'ask-save-note'), null, 'the button is gone, so it cannot save twice');
    assert.match(text(byData(panel, 'role', 'ask-saved')), /Saved to your notebook/);
    assert.equal(byData(panel, 'link', 'ask-open-notebook').getAttribute('href'), '/notebook');
  });
});

// ---------------------------------------------------------------------------
// Notes pinned to the exact item clicked
// ---------------------------------------------------------------------------

test('Panel items map to the calc ids the notebook and a connected AI read', () => {
  assert.deepEqual(panelNoteAnchor('gk', 'sphere', 'life-work'), { anchorKind: 'calc', anchorId: 'natal.gk.life-work' });
  assert.deepEqual(panelNoteAnchor('hd', 'planet', 'personality.sun'), { anchorKind: 'calc', anchorId: 'natal.hd.personality.sun' });
  assert.deepEqual(panelNoteAnchor('hd', 'center', 'sacral'), { anchorKind: 'calc', anchorId: 'natal.hd.center.sacral' });
  assert.deepEqual(panelNoteAnchor('tropical', 'planet', 'sun'), { anchorKind: 'calc', anchorId: 'natal.tropical.sun' });
  assert.deepEqual(panelNoteAnchor('timing', 'chapter', 'ch:transit.x@2026-01-01'), { anchorKind: 'chapter', anchorId: 'ch:transit.x@2026-01-01' });
  assert.equal(panelNoteAnchor('bond', 'channel', '6-59'), null, 'bond notes have their own Note button');
  assert.equal(panelNoteAnchor('team', 'gap', 'x'), null);
  assert.equal(panelNoteAnchor('hd', 'gate', 'x'.repeat(300)), null, 'never longer than the server takes');
});

test('A pinned note shows in its item panel for that saved chart only', async () => {
  const me = savePerson(ME, { makeActive: true });
  const other = savePerson(OTHER, { makeActive: false });
  saveNote({ personId: me.id, anchorKind: 'calc', anchorId: 'natal.gk.life-work', body: 'My work note' });
  saveNote({ personId: other.id, anchorKind: 'calc', anchorId: 'natal.gk.life-work', body: 'Ravi work note' });
  saveNote({ personId: me.id, anchorKind: 'calc', anchorId: 'natal.gk.evolution', body: 'Other sphere' });
  saveNote({ personId: me.id, anchorKind: 'calc', anchorId: null, body: 'General chart note' });

  await withFakeDom(async ({ body }) => {
    const sec = pinnedNotesSection({ scope: 'gk', kind: 'sphere', id: 'life-work' }, { title: "Life's Work" });
    body.appendChild(sec);
    const t = text(sec);
    assert.match(t, /My work note/);
    assert.doesNotMatch(t, /Ravi work note|Other sphere|General chart note/);
    assert.match(t, /Private/, 'says plainly the note is not shared with an AI');
    // A note opened to the AI whose person is hidden from it is still private, and says why.
    const shared = saveNote({ personId: me.id, anchorKind: 'calc', anchorId: 'natal.gk.radiance', body: 'Open note', aiAccess: true });
    assert.match(text(pinnedNotesSection({ scope: 'gk', kind: 'sphere', id: 'radiance' }, {})), /Private until your AI can see this person/);
    savePerson({ ...me, aiAccess: true }, { makeActive: true });
    assert.match(text(pinnedNotesSection({ scope: 'gk', kind: 'sphere', id: 'radiance' }, {})), /Your AI can read this/);
    savePerson({ ...me, aiAccess: false }, { makeActive: true });
    assert.ok(shared.id);

    // Pin a second one from the panel: it lands on the same anchor and the section redraws.
    byData(sec, 'action', 'dp-pin-note').click();
    await tick();
    const modal = body.find((e) => e.dataset?.modal === 'note-composer');
    assert.ok(modal);
    assert.match(text(modal), /Your note here/, 'the note box lists what is already pinned');
    modal.find((e) => e.tagName === 'TEXTAREA').value = 'Second thought';
    modal.find((e) => e.tagName === 'FORM').dispatchEvent({ type: 'submit' });
    const saved = getLiveNotes().find((n) => n.body === 'Second thought');
    assert.deepEqual([saved.anchorKind, saved.anchorId, saved.personId, saved.aiAccess], ['calc', 'natal.gk.life-work', me.id, false]);
    assert.match(text(sec), /Second thought/);
    assert.equal(byData(sec, 'link', 'dp-open-notebook').getAttribute('href'), '/notebook');

    // On Ravi's chart, only Ravi's note.
    setActivePersonId(other.id);
    const ravi = pinnedNotesSection({ scope: 'gk', kind: 'sphere', id: 'life-work' }, { title: "Life's Work" });
    assert.match(text(ravi), /Ravi work note/);
    assert.doesNotMatch(text(ravi), /My work note|Second thought/);

    // A chart from a shared link that was never saved: nothing to pin to, nothing shown.
    setEphemeralPerson({ ...OTHER, id: other.id });
    assert.equal(pinnedNotesSection({ scope: 'gk', kind: 'sphere', id: 'life-work' }, {}), null);
  });
});

test('A chapter note comes back on the next pass of the same cycle; an empty chapter stays quiet', async () => {
  const me = savePerson(ME, { makeActive: true });
  saveNote({ personId: me.id, anchorKind: 'chapter', anchorId: 'ch:transit.saturn.square.sun@2025-02-01', body: 'Last pass I learned to rest.' });
  await withFakeDom(async ({ body }) => {
    const sec = pinnedNotesSection({ scope: 'timing', kind: 'chapter', id: 'ch:transit.saturn.square.sun@2026-03-01' }, { title: 'Saturn square Sun' });
    body.appendChild(sec);
    assert.match(text(sec), /Last pass I learned to rest/);
    assert.equal(byData(sec, 'action', 'dp-pin-note'), null, 'the chapter panel has its own Write a note');

    const quiet = pinnedNotesSection({ scope: 'timing', kind: 'chapter', id: 'ch:transit.jupiter.trine.moon@2026-03-01' }, {});
    assert.equal(quiet.hidden, true);

    // Writing a note on the new pass shows the earlier one and the chapter's single question.
    openNoteModal({ personId: me.id, anchorKind: 'chapter', anchorId: 'ch:transit.saturn.square.sun@2026-03-01', anchorLabel: 'Saturn square Sun', promptQuestion: 'What needs a firmer shape?' });
    const modal = body.find((e) => e.dataset?.modal === 'note-composer');
    assert.match(text(byData(modal, 'role', 'note-earlier')), /Last pass I learned to rest/);
    assert.equal(modal.findAll((e) => e.dataset?.role === 'note-question').length, 1);
  });
});

test('The note box says "Let my AI read this", starts off, and keeps the flag behaviour', async () => {
  savePerson(ME, { makeActive: true });
  await withFakeDom(async ({ body }) => {
    openNoteModal({ anchorKind: 'date' });
    const modal = body.find((e) => e.dataset?.modal === 'note-composer');
    assert.match(text(modal), /Let my AI read this/);
    assert.doesNotMatch(text(modal), /MCP|notes:read/);
    const box = modal.find((e) => e.attrs?.id === 'nm-ai-access');
    assert.ok(!box.checked, 'starts off');
    assert.equal(byData(modal, 'role', 'note-question'), null, 'no empty question paragraph');
    box.checked = true;
    modal.find((e) => e.tagName === 'TEXTAREA').value = 'Share this one';
    modal.find((e) => e.tagName === 'FORM').dispatchEvent({ type: 'submit' });
    assert.equal(getLiveNotes()[0].aiAccess, true);
  });
});

// ---------------------------------------------------------------------------
// Notebook: plain title and past readings
// ---------------------------------------------------------------------------

async function renderNotebook() {
  return withFakeDom(async ({ doc, body }) => {
    const host = doc.createElement('div');
    body.appendChild(host);
    renderNotebookView(host);
    await tick();
    return { host, readings: byData(host, 'role', 'past-readings') };
  });
}

test('Notebook is titled "Notebook" and asks a signed-out person to sign in for readings', async () => {
  const { host, readings } = await renderNotebook();
  assert.equal(text(host.find((e) => e.tagName === 'H1')), 'Notebook');
  assert.match(text(readings), /Sign in to see them here/);
});

test('Notebook readings in an account outage say so calmly, with Try again', async () => {
  getState().auth = { ...signedOut, unreachable: true };
  const { readings } = await renderNotebook();
  assert.ok(byData(readings, 'role', 'account-outage'));
  assert.doesNotMatch(text(readings), /\bSign in\b/);
});

test('Notebook lists past readings of people saved here, newest first, and says so when there are none or they fail', async () => {
  const me = savePerson(ME, { makeActive: true });
  const ravi = savePerson(OTHER, { makeActive: false });
  const raviRef = subjectRef(store.toContractPerson(ravi));
  getState().auth = { ...signedOut, authenticated: true, user: { id: 'u1' } };
  let reply = () => Response.json({
    readings: [
      { id: 'r2', workflow: 'chapter_deep_dive', personId: me.id, createdAt: '2026-12-20T10:00:00Z', body: { title: 'A season of shape', sections: [{ heading: 'Now', body: 'Saturn asks for <b>form</b>.' }], question: 'What can wait?' } },
      { id: 'r1', workflow: 'bond_synthesis', personId: me.id, otherPersonId: raviRef, createdAt: '2026-11-02T10:00:00Z', body: { sections: [] } },
      { id: 'r0', workflow: 'bond_synthesis', personId: me.id, otherPersonId: 'p_removed0000', createdAt: '2026-10-02T10:00:00Z', body: { title: 'About someone removed', sections: [] } }
    ]
  });
  const calls = [];
  globalThis.fetch = async (url) => { calls.push(String(url)); return String(url).includes('/readings') ? reply() : new Response('{}', { status: 404 }); };

  let { readings } = await renderNotebook();
  const items = readings.findAll((e) => e.tagName === 'DETAILS');
  assert.deepEqual(items.map((d) => d.dataset.readingId), ['r2', 'r1']);
  assert.match(text(items[0]), /A season of shape/);
  assert.match(text(items[0]), /Maya Lin/);
  assert.match(text(items[0]), /Saturn asks for <b>form<\/b>\./, 'reading text stays text');
  assert.equal(items[0].findAll((e) => e.tagName === 'B').length, 0);
  assert.match(text(items[1]), /Bond reading/);
  assert.match(text(items[1]), /Maya Lin & Ravi Shah/, 'a person named by birth ref is found');
  assert.doesNotMatch(text(readings), /About someone removed/, 'a reading about someone no longer in People is not shown');
  assert.ok(calls.some((u) => u.startsWith('/api/v1/readings')));

  reply = () => Response.json({ readings: [{ id: 'rx', workflow: 'bond_synthesis', personId: 'p_gone', createdAt: '2026-10-02T10:00:00Z', body: {} }] });
  ({ readings } = await renderNotebook());
  assert.match(text(readings), /No readings about the people saved here/);

  reply = () => Response.json({ readings: [] });
  ({ readings } = await renderNotebook());
  assert.match(text(readings), /No readings yet/);

  reply = () => new Response('{}', { status: 500 });
  ({ readings } = await renderNotebook());
  assert.match(text(readings), /Couldn’t load your readings/);
  assert.ok(byData(readings, 'action', 'retry-readings'));
});

test('A reading carries the saved person id, so a person without map coordinates still finds their readings', async () => {
  const noCoords = savePerson({ name: 'Sam', date: '1990-05-01', time: { certainty: 'unknown' }, isSelf: true }, { makeActive: true });
  assert.equal(savedPersonIdFor(store.toContractPerson(noCoords)), noCoords.id);
  assert.equal(savedPersonIdFor(store.toContractPerson({ name: 'X', date: '1970-01-01', time: { certainty: 'unknown' } })), null);
  getState().auth = { ...signedOut, authenticated: true, user: { id: 'u1' } };
  globalThis.fetch = async (url) => (String(url).includes('/readings')
    ? Response.json({ readings: [{ id: 'rs', workflow: 'chapter_deep_dive', personId: noCoords.id, createdAt: '2026-12-01T00:00:00Z', body: { title: 'Sam reading', sections: [] } }] })
    : new Response('{}', { status: 404 }));
  const { readings } = await renderNotebook();
  assert.match(text(readings), /Sam reading/);
});

test('Notebook filter finds saved Ask answers', async () => {
  savePerson(ME, { makeActive: true });
  saveNote({ anchorKind: 'date', body: 'Asked: Q\n\nA' });
  saveNote({ anchorKind: 'date', body: 'Plain note' });
  await withFakeDom(async ({ doc, body }) => {
    const host = doc.createElement('div');
    body.appendChild(host);
    renderNotebookView(host);
    const sel = host.find((e) => e.attrs?.['aria-label'] === 'Filter notes by anchor type');
    sel.dispatchEvent({ type: 'change', target: { value: 'ask' } });
    const list = byData(host, 'role', 'note-list');
    assert.match(text(list), /Ask answer/);
    assert.doesNotMatch(text(list), /Plain note/);
  });
});

// ---------------------------------------------------------------------------
// Connect AI, plain first
// ---------------------------------------------------------------------------

test('Connect AI: pick, copy one address, try one question; protocol talk only under For developers', async () => {
  await withFakeDom(async ({ doc, body }) => {
    const host = doc.createElement('div');
    body.appendChild(host);
    renderConnectView(host);
    const dev = byData(host, 'role', 'connect-developers');
    assert.equal(dev.tagName, 'DETAILS');
    assert.equal(dev.open, false, 'folded by default');
    assert.equal(text(dev.find((e) => e.tagName === 'SUMMARY')), 'For developers');

    // Everything outside the fold is free of protocol words.
    const outside = host.childNodes[0].childNodes.filter((n) => n !== dev).map(text).join(' ');
    assert.doesNotMatch(outside, /\bRFC\b|OAuth|PKCE|MCP|mcp\.json|JSON|scope|charts:read|notes:read/);
    assert.match(text(dev), /RFC 9728/);
    assert.match(text(dev), /mcp\.json/);

    assert.ok(byData(host, 'role', 'connect-step-1') && byData(host, 'role', 'connect-step-2') && byData(host, 'role', 'connect-step-3'));
    assert.match(text(byData(host, 'role', 'mcp-url')), /\/mcp$/);
    const pick = (ai) => host.find((e) => e.dataset?.action === 'pick-ai' && e.dataset.ai === ai);
    assert.equal(pick('claude').getAttribute('aria-pressed'), 'true');
    pick('chatgpt').click();
    assert.equal(pick('chatgpt').getAttribute('aria-pressed'), 'true');
    assert.equal(pick('claude').getAttribute('aria-pressed'), 'false');
    assert.match(text(byData(host, 'role', 'connect-how')), /^Copy your chart and paste it into a chat.*Copy my chart for ChatGPT.*Plugins/);

    const privacy = text(byData(host, 'role', 'connect-privacy'));
    assert.match(privacy, /My chart/);
    assert.match(privacy, /My notes\s*Off until you choose/);
    assert.match(privacy, /Other people\s*Hidden/);
    assert.equal(host.findAll((e) => e.getAttribute('style') != null).length, 0);
  });
});

// ---------------------------------------------------------------------------
// Consent: one clear choice, scopes unchanged
// ---------------------------------------------------------------------------

test('Consent: my chart ticked, my notes and other people off until chosen; notes-only clients keep their default', async () => {
  const both = await consentPage('Claude', { id: 'u-a', email: 'a@example.test' }, '?x=1', 'https://claude.ai/cb', grantedScopes(['charts:read', 'charts:write', 'notes:read', 'notes:write'])).text();
  assert.match(both, /value="charts:read" checked/);
  assert.match(both, /value="charts:write" checked/);
  assert.match(both, /value="notes:read">/);
  assert.match(both, /value="notes:write">/);
  assert.doesNotMatch(both, /value="notes:(read|write)" checked/);
  assert.match(both, /My chart/);
  assert.match(both, /My notes<\/span><span class="tag">Off until you choose/);
  assert.match(both, /Other people<\/span><span class="tag">Hidden/);
  assert.match(both, /Let my AI read this/);
  assert.match(both, /every AI you connect/);
  assert.doesNotMatch(both, /value="people|name="people/, 'no new permission was added');
  assert.doesNotMatch(both, /\sstyle="/, 'no inline style attributes');

  const notesOnly = await consentPage('Notes', { id: 'u-a', email: 'a@example.test' }, '?x=1', 'http://127.0.0.1:9/cb', grantedScopes(['notes:read', 'notes:write'])).text();
  assert.match(notesOnly, /value="notes:read" checked/);
  assert.doesNotMatch(notesOnly, /value="notes:write" checked/);
  assert.doesNotMatch(notesOnly, /charts:|Other people|<h2>Charts/);

  const chartsDefault = await consentPage('X', { id: 'u-a', email: 'a@example.test' }, '', 'https://claude.ai/cb', grantedScopes([])).text();
  assert.doesNotMatch(chartsDefault, /notes:/, 'a client that asked for nothing gets charts only, never notes');
});

// ---------------------------------------------------------------------------
// Bonds: Reading, Ask, Note + Share
// ---------------------------------------------------------------------------

test('Bond actions: Reading, Ask, Note, and Share holding the link and Copy for AI', async () => {
  const a = savePerson(ME, { makeActive: true });
  const b = savePerson(OTHER, { makeActive: false });
  await withFakeDom(async ({ doc, body }) => {
    const host = doc.createElement('div');
    body.appendChild(host);
    setBondPair({ aId: a.id, bId: b.id, context: 'friend' });
    renderBondView(host);
    const bar = host.find((e) => e.className === 'bond-toolbar');
    const visible = bar.childNodes.map((n) => (n.tagName === 'BUTTON' ? text(n) : text(n.find((e) => e.dataset?.action === 'bond-share-menu'))));
    assert.deepEqual(visible, ['Reading', 'Ask', 'Note', 'Share ▾']);
    const shareBtn = byData(bar, 'action', 'bond-share-menu');
    const menu = byData(bar, 'role', 'bond-share-menu');
    assert.equal(shareBtn.getAttribute('aria-haspopup'), 'menu');
    assert.ok(menu.classList.contains('hidden'));
    shareBtn.click();
    assert.equal(shareBtn.getAttribute('aria-expanded'), 'true');
    assert.ok(!menu.classList.contains('hidden'));
    const items = menu.findAll((e) => e.attrs?.role === 'menuitem').map((e) => [e.dataset.action, text(e)]);
    assert.deepEqual(items, [['bond-copy-link', 'Copy bond link'], ['bond-prompt-card', 'Copy for AI']]);
    menu.dispatchEvent({ type: 'keydown', key: 'Escape' });
    assert.ok(menu.classList.contains('hidden'));
    assert.equal(shareBtn.getAttribute('aria-expanded'), 'false');
  });
});
