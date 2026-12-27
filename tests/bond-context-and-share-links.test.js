/**
 * Bond context and private link defaults regression test:
 * 1. `/bond` renders non-empty `[data-role="context-question"]` synchronously for all 4 contexts
 *    (`romantic`, `friend`, `family`, `cofounder`) with 4 distinct context-adapted wordings
 *    and ZERO eager `editorial-corpus` load (`isCorpusLoaded() === false`).
 * 2. Deep editorial notes stay lazy behind closed `<details data-role="bond-notes-disclosure">`.
 * 3. Zero inline `[style]` attributes and zero `assertNeutralText` / compatibility-score leaks
 *    across exact+exact and exact+unknown pairs in all 4 contexts.
 * 4. Built-in prompts stay aligned with `packages/editorial/entries/s2c/bond-timing.json`.
 * 5. A copied bond link hides names and birth details unless the sender unticks them.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertNeutralText, BOND_CONTEXTS, carriesBirthDetails, decodeShareUrl } from '@natal/contract';
import { withFakeDom } from './helpers/fake-dom.js';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith('.css')) {
      return { shortCircuit: true, url: 'data:text/javascript,export default "";' };
    }
    return nextResolve(specifier, context);
  }
});

const { isCorpusLoaded } = await import('../app/src/lib/corpus.js');
const { renderBondView } = await import('../app/src/views/bond.js');
const { findPersonByRef, savePerson, setBondPair } = await import('../app/src/lib/store.js');

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const FORBIDDEN_BOND_SCORE_RE = /\b(Soulmate|Twin Flame|Compatibility Score|\d{1,3}%\s*(?:match|compatib)|36\s*points?|ashtakoota\s*score|overallScore|scoreLabel)\b/i;

const PERSON_EXACT_A = {
  name: 'Maya Lin',
  date: '1990-04-12',
  time: { certainty: 'exact', time: '14:30' },
  place: 'New York, New York, United States',
  iana: 'America/New_York',
  utcOffset: -4,
  lat: 40.7128,
  lon: -74.006,
  isSelf: true
};

const PERSON_EXACT_B = {
  name: 'Ravi Shah',
  date: '1988-11-02',
  time: { certainty: 'exact', time: '06:15' },
  place: 'Mumbai, Maharashtra, India',
  iana: 'Asia/Kolkata',
  utcOffset: 5.5,
  lat: 19.076,
  lon: 72.8777,
  isSelf: false
};

const PERSON_UNKNOWN_B = {
  name: 'Sam Deshmukh',
  date: '1992-07-19',
  time: { certainty: 'unknown' },
  place: 'Mumbai, Maharashtra, India',
  iana: 'Asia/Kolkata',
  utcOffset: 5.5,
  lat: 19.076,
  lon: 72.8777,
  isSelf: false
};


test('/bond renders distinct synchronous [data-role="context-question"] across all 4 contexts with 0 eager corpus load, lazy notes, 0 [style], and neutral text', () => {
  const bondSrc = readFileSync(join(ROOT, 'app/src/views/bond.js'), 'utf8');
  assert.ok(!/\brenderWhenCorpusReady\b/.test(bondSrc), 'bond.js must not call renderWhenCorpusReady');

  // Verify built-in prompts cover all 3 snapshot states x 4 contexts and match bond-timing.json
  const timingEntries = JSON.parse(readFileSync(join(ROOT, 'packages/editorial/entries/s2c/bond-timing.json'), 'utf8'));
  for (const entry of timingEntries) {
    assertNeutralText(JSON.stringify(entry.byContext));
    for (const ctx of BOND_CONTEXTS) {
      const q = entry.byContext?.[ctx];
      assert.ok(q && bondSrc.includes(q), `bond.js built-in prompts must match ${entry.id}.${ctx}`);
    }
  }

  withFakeDom(({ doc, body }) => {
    const a = savePerson(PERSON_EXACT_A, { makeActive: true });
    const bExact = savePerson(PERSON_EXACT_B, { makeActive: false });
    const bUnknown = savePerson(PERSON_UNKNOWN_B, { makeActive: false });

    for (const [label, b] of [['exact+exact', bExact], ['exact+unknown', bUnknown]]) {
      const host = doc.createElement('div');
      body.appendChild(host);
      setBondPair({ aId: a.id, bId: b.id, context: 'romantic' });
      renderBondView(host);

      const questionsByCtx = {};
      for (const ctx of BOND_CONTEXTS) {
        if (ctx !== 'romantic') {
          const tab = host.find((e) => e.dataset.bondContext === ctx);
          assert.ok(tab, `${label}: tab for ${ctx} must exist`);
          tab.click();
        }

        assert.equal(isCorpusLoaded(), false, `${label}/${ctx}: cold /bond must not eagerly load editorial corpus`);

        const qNodes = host.findAll((e) => e.dataset.role === 'context-question');
        assert.ok(qNodes.length >= 1, `${label}/${ctx}: must render [data-role="context-question"] synchronously`);
        const qText = qNodes.map((n) => n.textContent.trim()).filter(Boolean);
        assert.ok(qText.length >= 1 && qText[0].length > 10, `${label}/${ctx}: context-question must be non-empty`);
        questionsByCtx[ctx] = qText.join(' | ');

        const disclosures = host.findAll((e) => e.dataset.role === 'bond-notes-disclosure');
        assert.ok(disclosures.length >= 1, `${label}/${ctx}: lazy bond-notes-disclosure must remain present`);
        assert.ok(disclosures.every((d) => d.open === false), `${label}/${ctx}: deep editorial disclosures must start closed`);

        const inlineStyled = host.findAll((e) => e.getAttribute('style') != null);
        assert.equal(inlineStyled.length, 0, `${label}/${ctx}: must have zero inline [style] attributes`);

        const fullText = host.textContent;
        assert.equal(FORBIDDEN_BOND_SCORE_RE.test(fullText), false, `${label}/${ctx}: forbidden compatibility score text found`);
        assertNeutralText(fullText, { mask: [a.name, b.name, 'New York, New York, United States', 'Mumbai, Maharashtra, India'] });
      }

      const distinct = new Set(Object.values(questionsByCtx)).size;
      assert.equal(distinct, 4, `${label}: expected 4 distinct context-adapted questions, got ${distinct}: ${JSON.stringify(questionsByCtx)}`);
      host.remove();
    }
  });
});

test('Copy Bond Link hides both people unless the sender says otherwise', async () => {
  await withFakeDom(({ doc, body }) => {
    const a = savePerson(PERSON_EXACT_A, { makeActive: true });
    const b = savePerson(PERSON_EXACT_B, { makeActive: false });
    const host = doc.createElement('div');
    body.appendChild(host);
    setBondPair({ aId: a.id, bId: b.id, context: 'family' });
    renderBondView(host);

    const copied = [];
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText: async (t) => { copied.push(t); } } } });
    host.find((e) => e.dataset.action === 'bond-copy-link').click();
    assert.deepEqual(copied, [], 'nothing leaves before the sender has seen what it carries');

    const sheet = body.find((e) => e.dataset.modal === 'share-sheet');
    const toggle = (option) => sheet.find((e) => e.dataset.option === option);
    const link = () => {
      sheet.find((e) => e.dataset.action === 'copy-share-link').click();
      return copied.at(-1);
    };
    const untick = (option) => toggle(option).dispatchEvent({ type: 'change', target: { checked: false } });

    const safe = link();
    assert.equal(carriesBirthDetails(safe), false, safe);
    assert.doesNotMatch(decodeURIComponent(safe), /Maya|Ravi|1990|1988|Mumbai|New York/);
    const opened = decodeShareUrl(safe);
    assert.deepEqual([opened.private, opened.neutral, opened.context], [true, true, null], 'nor how the two are related');
    assert.match(sheet.textContent, /still carries a code for each person.*could work the birth out/);
    assert.equal(findPersonByRef(opened.refA)?.id, a.id, 'opens where both people are saved');
    assert.equal(findPersonByRef(opened.refB)?.id, b.id);
    const machine = sheet.find((e) => e.dataset.role === 'share-machine-links');
    assert.ok(machine.classList.contains('hidden'), 'a link without births has no .json or .md to compute');
    const machineHrefs = () => machine.findAll((e) => e.getAttribute('href') != null).length;
    assert.equal(machineHrefs(), 0, 'and points at none, since they would answer 400');

    assert.equal(toggle('hide-names').disabled, true, 'a private link never carries names, so there is nothing to switch');
    untick('hide-details');
    assert.equal(toggle('hide-names').disabled, false);
    const details = link();
    assert.match(details, /a\.d=1990-04-12/);
    assert.doesNotMatch(details, /Maya|Ravi/, 'names stay hidden until asked for');
    assert.ok(!machine.classList.contains('hidden'));
    assert.match(details, /ctx=family/);
    assert.equal(machineHrefs(), 2);

    untick('hide-names');
    assert.equal(toggle('hide-names').checked, false);
    assert.match(link(), /a\.n=Maya%20Lin.*b\.n=Ravi%20Shah/);
  });
});

test('the notebook marks a note the server turned down, and Settings says when the account is out of reach', async (t) => {
  const { getState, saveNote, updatePrefs } = await import('../app/src/lib/store.js');
  const { renderNotebookView } = await import('../app/src/views/notebook.js');
  const { renderSettingsView } = await import('../app/src/views/settings.js');
  const realFetch = globalThis.fetch;
  globalThis.fetch = () => new Promise(() => {}); // the digest setting is never read here
  t.after(() => { globalThis.fetch = realFetch; });
  withFakeDom(({ doc, body }) => {
    const state = getState();
    const kept = saveNote({ body: 'kept here' });
    saveNote({ body: 'synced' });
    state.notesNotSynced.set(kept.id, 'Invalid anchorId.');
    const host = doc.createElement('div');
    body.appendChild(host);
    renderNotebookView(host);
    const marks = host.findAll((e) => e.dataset.role === 'note-not-synced');
    assert.equal(marks.length, 1);
    assert.match(marks[0].textContent, /Not synced\..*only on this device.*Invalid anchorId/);
    state.notesNotSynced.clear();

    const auth = state.auth;
    const card = () => host.find((e) => e.dataset.role === 'auth-card').textContent;
    renderSettingsView(host);
    assert.match(card(), /Sign in with your email/);
    state.auth = { ...auth, unreachable: true };
    updatePrefs({}); // any store change, as when /api/me answers after the page is drawn
    assert.match(card(), /Can\u2019t reach your account.*Try again/);
    assert.doesNotMatch(card(), /[Ss]ign in/);
    state.auth = auth;
    updatePrefs({});
    assert.match(card(), /Sign in with your email/);

    // An address already typed stays through an outage; signing in replaces it, and the digest follows.
    const digest = () => host.find((e) => e.attrs.id === 'pref-digest').disabled;
    host.find((e) => e.attrs.id === 'auth-email').value = 'ada@example.test';
    state.auth = { ...auth, unreachable: true };
    updatePrefs({});
    assert.equal(host.find((e) => e.attrs.id === 'auth-email')?.value, 'ada@example.test');
    assert.equal(digest(), true);
    state.auth = { ...auth, authenticated: true, user: { email: 'ada@example.test' } };
    updatePrefs({});
    assert.match(card(), /Signed in/);
    assert.equal(digest(), true, 'and stays off until the account\'s setting is read');
    assert.doesNotMatch(host.find((e) => e.dataset.role === 'digest-card').textContent, /Sign in above/);

    // While the box has focus the card waits, then catches up when focus leaves.
    state.auth = auth;
    updatePrefs({});
    const box = host.find((e) => e.attrs.id === 'auth-email');
    doc.activeElement = box;
    state.auth = { ...auth, authenticated: true, user: { email: 'ada@example.test' } };
    updatePrefs({});
    assert.match(card(), /Sign in with your email/);
    doc.activeElement = null;
    for (let n = box; n; n = n.parentNode) for (const fn of n.listeners?.focusout || []) fn({ target: box });
    assert.match(card(), /Signed in/);
    state.auth = auth;
  });
});
