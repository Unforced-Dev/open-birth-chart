// Regression tests for editorial resolver, IP wall, and dasha boundary edge cases.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { checkIpWall } from '../lint.js';
import { resolve } from '../resolve.js';
import { TAXONOMY_BY_ID, EXEMPLAR_IDS } from '../taxonomy.js';
import { SAMPLE_50_BIRTHS, selectChaptersForBirth } from '../../../scripts/corpus-coverage.mjs';

const hex23 = JSON.parse(
  fs.readFileSync(new URL('../entries/exemplars/hexagram.23.json', import.meta.url), 'utf8')
);
const codes = (entry) => checkIpWall(entry).violations.map((v) => v.code);

describe('Review fixes', () => {
  it('compound dasha: entry is never null when fallback is false', () => {
    const corpus = { 'antardasha.mercury': { id: 'antardasha.mercury', status: 'approved' } };
    const r = resolve('dasha.saturn.mercury', corpus);
    assert.equal(r.fallback, false);
    assert.equal(r.entry.id, 'antardasha.mercury');
    assert.equal(r.subEntry, null);
  });

  it('IP wall leaves engine labels in the fact line alone', () => {
    const e = {
      id: 'natal.hd.authority.sacral',
      kind: 'natal',
      tradition: 'human-design',
      headline: 'A Gut Yes',
      tension: 'One sentence. Two sentences.',
      question: 'What does your body answer first?',
      fact: 'You have Sacral Authority and a Dominance pattern.'
    };
    assert.deepEqual(codes(e), []);
    assert.ok(codes({ ...e, tension: 'Here Authority meets Control. Two.' }).length > 0);
    // Only the engine labels are exempt: other spectrum terms in the fact line are still caught.
    assert.ok(codes({ ...e, fact: 'Your Control turns to Ease.' }).includes('IP_GK_CAPITALISED_TERM'));
    assert.ok(codes({ ...e, fact: 'Your Compromise turns to Dominance.' }).includes('IP_GK_CAPITALISED_TERM'));
    assert.deepEqual(codes({ ...e, fact: 'Your {authorityName} Authority.' }), []);
  });

  it('sources may credit Gene Keys by name; prose may not', () => {
    const e = { ...hex23, id: 'system.gk', kind: 'system' };
    e.sources = ['Credit: Gene Keys, Richard Rudd (genekeys.com).'];
    assert.deepEqual(codes(e), []);
    e.sources = ['Credit: Gene Keys by Richard Rudd (genekeys.com/gene-key-23/)'];
    assert.deepEqual(codes(e), []);
    assert.ok(codes({ ...e, question: 'What do the Gene Keys ask?' }).includes('IP_GK_RESTRICTED_PHRASE'));
    const quoted = { ...e, sources: ['Gene Keys 23 contemplation, quoted from genekeys.com'] };
    assert.ok(codes(quoted).includes('IP_GK_RESTRICTED_PHRASE'));
    const creditQuote = { ...e, sources: ['Credit: Gene Keys 23 contemplation, quoted from genekeys.com'] };
    assert.ok(codes(creditQuote).includes('IP_GK_RESTRICTED_PHRASE'));
  });

  it('Wilhelm/Baynes title is caught inside a longer headline', () => {
    assert.ok(
      codes({ ...hex23, headline: 'Splitting Apart Slowly' }).includes('IP_WILHELM_BAYNES_TITLE')
    );
    const well = { ...hex23, id: 'hexagram.48' };
    assert.ok(codes({ ...well, headline: 'The Well' }).includes('IP_WILHELM_BAYNES_TITLE'));
    assert.ok(codes({ ...well, headline: '"Well!"' }).includes('IP_WILHELM_BAYNES_TITLE'));
    assert.ok(codes({ ...hex23, headline: 'Splitting-Apart' }).includes('IP_WILHELM_BAYNES_TITLE'));
    assert.ok(codes({ ...hex23, headline: 'Splitting/Apart' }).includes('IP_WILHELM_BAYNES_TITLE'));
    // The HD-label exemption does not apply in a hexagram's fact line.
    assert.ok(codes({ ...hex23, fact: 'Its Dominance pattern.' }).includes('IP_GK_SPECTRUM_WORD'));
    assert.ok(!codes({ ...well, headline: 'Drawing Well' }).includes('IP_WILHELM_BAYNES_TITLE'));
  });

  it('exemplar ids live in entries/exemplars/', () => {
    for (const id of EXEMPLAR_IDS) {
      assert.equal(TAXONOMY_BY_ID[id].recommendedFile, `entries/exemplars/${id}.json`);
      assert.ok(fs.existsSync(new URL(`../${TAXONOMY_BY_ID[id].recommendedFile}`, import.meta.url)));
    }
  });

  it('a dasha change in the last 30 days still makes an active period chapter', () => {
    const birth = SAMPLE_50_BIRTHS.find((b) => b.id === 'birth-39');
    const res = selectChaptersForBirth(birth, '2026-12-16');
    const period = res.chapters.find((c) => c.kind === 'period' && c.active);
    assert.ok(period, 'birth-39 has an antardasha change on 2026-11-17, active on 2026-12-16');
  });
});
