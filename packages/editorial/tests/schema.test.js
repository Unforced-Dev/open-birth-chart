import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  LICENSE,
  extractFactSlots,
  normalizeEntry,
  validateEntry,
  validateCorpus
} from '../schema.js';

function makeValidEntry(overrides = {}) {
  return {
    id: 'transit.saturn.hard.sun',
    kind: 'transit',
    tradition: 'western',
    status: 'reviewed',
    headline: 'Saturn square or opposite natal Sun',
    tension:
      'In Western astrology, Saturn square or opposite the natal Sun is read as a test of form and effort. It marks a time when limits, duties, and plans face plain review.',
    question: null,
    fact: '{transitBody} is {angle}° from your birth {natalPoint}.',
    evidenceSlots: ['transitBody', 'angle', 'natalPoint'],
    sources: ['Original wording written for natal; no source text copied.'],
    license: LICENSE,
    author: 'test-author',
    reviewedBy: 'test-reviewer',
    version: 1,
    updatedAt: '2026-12-16',
    ...overrides
  };
}

describe('Editorial Schema Validator', () => {
  it('accepts a well-formed entry', () => {
    const res = validateEntry(makeValidEntry());
    assert.equal(res.valid, true);
    assert.deepEqual(res.errors, []);
    assert.deepEqual(
      extractFactSlots('{transitBody} is {angle}° from {natalPoint} ({angle}°)'),
      ['transitBody', 'angle', 'natalPoint']
    );
  });

  it('rejects unknown top-level fields strictly', () => {
    const res = validateEntry(makeValidEntry({ extraProp: 'nope' }));
    assert.equal(res.valid, false);
    assert.ok(res.errors.some((e) => e.code === 'SCHEMA_UNKNOWN_FIELD' && e.field === 'extraProp'));
  });

  it('rejects kind/id mismatches and bad ID grammar', () => {
    const badGrammar = validateEntry(makeValidEntry({ id: 'Transit.Saturn.Hard.Sun' }));
    assert.equal(badGrammar.valid, false);
    assert.ok(badGrammar.errors.some((e) => e.code === 'SCHEMA_INVALID_ID'));

    const mismatch = validateEntry(makeValidEntry({ id: 'hexagram.23', kind: 'transit' }));
    assert.equal(mismatch.valid, false);
    assert.ok(mismatch.errors.some((e) => e.code === 'SCHEMA_ID_KIND_MISMATCH'));
  });

  it('requires every {slot} in fact to be declared in evidenceSlots', () => {
    const res = validateEntry(
      makeValidEntry({
        fact: '{transitBody} is {angle}° from {natalPoint}.',
        evidenceSlots: ['transitBody']
      })
    );
    assert.equal(res.valid, false);
    assert.ok(res.errors.some((e) => e.code === 'SCHEMA_MISSING_FACT_SLOT'));
  });

  it('requires non-null reviewedBy for reviewed and approved entries, allows null for draft', () => {
    const draftOk = validateEntry(makeValidEntry({ status: 'draft', reviewedBy: null }));
    assert.equal(draftOk.valid, true);

    const reviewedMissing = validateEntry(makeValidEntry({ status: 'reviewed', reviewedBy: null }));
    assert.equal(reviewedMissing.valid, false);
    assert.ok(reviewedMissing.errors.some((e) => e.code === 'SCHEMA_REVIEWER_REQUIRED'));

    const approvedMissing = validateEntry(makeValidEntry({ status: 'approved', reviewedBy: null }));
    assert.equal(approvedMissing.valid, false);
    assert.ok(approvedMissing.errors.some((e) => e.code === 'SCHEMA_REVIEWER_REQUIRED'));
  });

  it('supports reviewed_by alias and normalizes cleanly to reviewedBy', () => {
    const snake = makeValidEntry();
    delete snake.reviewedBy;
    snake.reviewed_by = 'reviewer-1';

    assert.equal(validateEntry(snake).valid, true);
    const norm = normalizeEntry(snake);
    assert.equal(norm.reviewedBy, 'reviewer-1');
    assert.equal('reviewed_by' in norm, false);
  });

  it('validates updatedAt calendar dates and byContext restrictions', () => {
    const badDate = validateEntry(makeValidEntry({ updatedAt: '2026-02-30' }));
    assert.equal(badDate.valid, false);
    assert.ok(badDate.errors.some((e) => e.code === 'SCHEMA_INVALID_DATE'));

    const badCtxKind = validateEntry(
      makeValidEntry({
        kind: 'transit',
        byContext: { romantic: 'What changes when you slow down?' }
      })
    );
    assert.equal(badCtxKind.valid, false);
    assert.ok(badCtxKind.errors.some((e) => e.code === 'SCHEMA_DISALLOWED_CONTEXT'));
  });

  it('treats question as optional (null, empty string, omitted, or valid trimmed string)', () => {
    assert.equal(validateEntry(makeValidEntry({ question: null })).valid, true);
    assert.equal(validateEntry(makeValidEntry({ question: '' })).valid, true);
    const omitted = makeValidEntry();
    delete omitted.question;
    assert.equal(validateEntry(omitted).valid, true);
    assert.equal(
      validateEntry(makeValidEntry({ question: 'Which schedule change makes this work steadier?' })).valid,
      true
    );

    const badType = validateEntry(makeValidEntry({ question: 42 }));
    assert.equal(badType.valid, false);
    assert.ok(badType.errors.some((e) => e.code === 'SCHEMA_INVALID_TYPE' && e.field === 'question'));

    const untrimmed = validateEntry(makeValidEntry({ question: ' Untrimmed question? ' }));
    assert.equal(untrimmed.valid, false);
    assert.ok(untrimmed.errors.some((e) => e.code === 'SCHEMA_WHITESPACE' && e.field === 'question'));
  });

  it('rejects duplicate IDs in validateCorpus', () => {
    const a = makeValidEntry();
    const b = makeValidEntry();
    const res = validateCorpus([a, b]);
    assert.equal(res.valid, false);
    assert.ok(res.errors.some((e) => e.code === 'SCHEMA_DUPLICATE_ID'));
  });
});
