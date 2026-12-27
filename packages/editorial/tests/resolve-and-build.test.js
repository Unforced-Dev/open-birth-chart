import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildCorpus, DEFAULT_OUT_JSON } from '../build.js';
import { resolve, candidatesForId, getContextQuestion } from '../resolve.js';
import { validateEntry } from '../schema.js';
import { lintEntry } from '../lint.js';
import { isKnownTaxonomyId } from '../taxonomy.js';
import {
  SAMPLE_50_BIRTHS,
  computeCoverage,
  selectChaptersForBirth,
  measureQuietSky
} from '../../../scripts/corpus-coverage.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PKG_DIR = path.resolve(__dirname, '..');

function makeStub(id, status, extra = {}) {
  return {
    id,
    kind: id.startsWith('cycle.')
      ? 'cycle'
      : id.startsWith('dasha.')
        ? 'dasha'
        : id.startsWith('antardasha.')
          ? 'antardasha'
          : id.startsWith('bond.syn.')
            ? 'bond-syn'
            : id.startsWith('hd.channel.')
              ? 'hd-channel'
              : 'transit',
    tradition: 'western',
    status,
    headline: 'Stub Headline',
    tension: 'First plain sentence. Second plain sentence.',
    question: 'What feels clearest right now?',
    fact: 'Plain fact.',
    evidenceSlots: [],
    sources: ['Test fixture.'],
    license: 'CC-BY-4.0',
    author: 'test',
    reviewedBy: status === 'draft' ? null : 'reviewer',
    version: 1,
    updatedAt: '2026-12-16',
    ...extra
  };
}

describe('Editorial Resolver', () => {
  it('refuses draft and reviewed entries by default (allowReviewed: false)', () => {
    const corpus = {
      entries: {
        'transit.saturn.hard.sun': makeStub('transit.saturn.hard.sun', 'reviewed'),
        'transit.jupiter.soft.venus': makeStub('transit.jupiter.soft.venus', 'draft'),
        'transit.pluto.conjunction.moon': makeStub('transit.pluto.conjunction.moon', 'approved')
      }
    };

    // Default (prod): reviewed is refused
    const revDefault = resolve('transit.saturn.square.sun', corpus);
    assert.equal(revDefault.entry, null);
    assert.equal(revDefault.fallback, true);
    assert.deepEqual(revDefault.entries, []);

    // Explicit allowReviewed: false refuses both reviewed and draft
    assert.equal(resolve('transit.saturn.square.sun', corpus, { allowReviewed: false }).entry, null);
    assert.equal(resolve('transit.jupiter.trine.venus', corpus, { allowReviewed: false }).entry, null);

    // Explicit allowReviewed: true returns reviewed, STILL refuses draft
    const revAllowed = resolve('transit.saturn.square.sun', corpus, { allowReviewed: true });
    assert.equal(revAllowed.fallback, false);
    assert.equal(revAllowed.id, 'transit.saturn.hard.sun');
    assert.equal(revAllowed.entry.status, 'reviewed');

    const draftStillRefused = resolve('transit.jupiter.trine.venus', corpus, { allowReviewed: true });
    assert.equal(draftStillRefused.entry, null);
    assert.equal(draftStillRefused.fallback, true);

    // Approved resolves cleanly with default options
    const approved = resolve('transit.pluto.conjunction.moon', corpus);
    assert.equal(approved.fallback, false);
    assert.equal(approved.id, 'transit.pluto.conjunction.moon');
  });

  it('walks the deterministic fallback ladder for transits, phases, cycles, dasha, bonds, and channels', () => {
    const corpus = {
      entries: {
        'transit.saturn.hard.sun': makeStub('transit.saturn.hard.sun', 'approved'),
        'transit.jupiter.soft.venus': makeStub('transit.jupiter.soft.venus', 'approved'),
        'cycle.saturn.return': makeStub('cycle.saturn.return', 'approved'),
        'cycle.nodal.reversal': makeStub('cycle.nodal.reversal', 'approved'),
        'dasha.saturn': makeStub('dasha.saturn', 'approved', { tradition: 'vedic' }),
        'antardasha.mercury': makeStub('antardasha.mercury', 'approved', { tradition: 'vedic' }),
        'bond.syn.venus.hard.mars': makeStub('bond.syn.venus.hard.mars', 'approved'),
        'hd.channel.10-34.em': makeStub('hd.channel.10-34.em', 'approved', { tradition: 'human-design' })
      }
    };

    // Specific transit aspect + phase + chapter wrapper -> hard family
    for (const id of [
      'transit.saturn.square.sun',
      'transit.saturn.opposition.sun',
      'transit.saturn.square.sun.peak',
      'ch:transit.saturn.square.sun@2026-10-03'
    ]) {
      const r = resolve(id, corpus);
      assert.equal(r.id, 'transit.saturn.hard.sun', `Failed to resolve ${id}`);
      assert.equal(r.fallback, false);
    }

    // Soft aspects
    assert.equal(resolve('transit.jupiter.trine.venus', corpus).id, 'transit.jupiter.soft.venus');
    assert.equal(resolve('transit.jupiter.sextile.venus', corpus).id, 'transit.jupiter.soft.venus');

    // Cycle folding
    assert.equal(resolve('transit.saturn.conjunction.saturn', corpus).id, 'cycle.saturn.return');
    assert.equal(resolve('transit.northNode.opposition.northNode', corpus).id, 'cycle.nodal.reversal');

    // Compound Dasha + Antardasha returns both entries
    const dasha = resolve('dasha.saturn.mercury', corpus);
    assert.equal(dasha.fallback, false);
    assert.equal(dasha.entry.id, 'dasha.saturn');
    assert.equal(dasha.subEntry.id, 'antardasha.mercury');
    assert.equal(dasha.entries.length, 2);

    // Bond synastry body order canonicalization + aspect folding
    assert.equal(resolve('bond.syn.mars.square.venus', corpus).id, 'bond.syn.venus.hard.mars');
    assert.equal(resolve('bond.tropical.mars.opposition.venus', corpus).id, 'bond.syn.venus.hard.mars');

    // HD channel gate ordering + .em suffix
    assert.equal(resolve('hd.channel.34-10', corpus).id, 'hd.channel.10-34.em');

    // Unresolved ID returns honest facts-only null fallback
    const miss = resolve('transit.uranus.square.mercury', corpus);
    assert.equal(miss.entry, null);
    assert.equal(miss.fallback, true);
    assert.ok(miss.path.includes('transit.uranus.hard.mercury'));
  });

  it('keeps resolve.js strictly DOM-free, fetch-free, clock-free, and free of banned identifiers', () => {
    const src = fs.readFileSync(path.join(PKG_DIR, 'resolve.js'), 'utf8');
    assert.doesNotMatch(src, /\bdocument\b|\bwindow\b|\bfetch\s*\(/);
    assert.doesNotMatch(src, /Date\.now|new Date\b/);
    assert.doesNotMatch(src, /node:fs/);

    // no `labels` or `geneKeysLabels` identifiers in editorial runtime modules
    for (const file of ['schema.js', 'lint.js', 'resolve.js', 'taxonomy.js', 'ip-wall-data.js', 'index.js']) {
      const code = fs.readFileSync(path.join(PKG_DIR, file), 'utf8');
      assert.doesNotMatch(code, /\bgeneKeysLabels\b/, `${file} must not reference geneKeysLabels`);
      assert.doesNotMatch(code, /\blabels\s*:/, `${file} must not pass a labels option`);
    }
  });
});

describe('End-to-End Build Pipeline, 3 Exemplars, and Coverage Script', () => {
  before(() => {
    buildCorpus();
  });

  it('compiles all 3 exemplars into dist/corpus.json with 0 errors and 0 warnings', async () => {
    assert.equal(fs.existsSync(DEFAULT_OUT_JSON), true);
    const compiled = JSON.parse(fs.readFileSync(DEFAULT_OUT_JSON, 'utf8'));
    // Counts must stay true as entries are added, so check consistency, not a fixed 3.
    const ids = Object.keys(compiled.entries);
    assert.equal(compiled.counts.total, ids.length);
    assert.equal(
      compiled.counts.draft + compiled.counts.reviewed + compiled.counts.approved,
      ids.length
    );
    assert.equal(compiled.counts.taxonomyTotal, 626);

    const mod = await import('../dist/corpus.js');
    assert.deepEqual(mod.corpus, compiled);

    // index.js must import cleanly without dist/ (fresh checkout) and must not pull in node:fs.
    const indexSrc = fs.readFileSync(path.join(PKG_DIR, 'index.js'), 'utf8');
    assert.doesNotMatch(indexSrc, /from '\.\/(dist|build)/);

    for (const id of ['transit.saturn.hard.sun', 'bond.hd.electromagnetic', 'hexagram.23']) {
      const entry = compiled.entries[id];
      assert.ok(entry, `Missing compiled exemplar ${id}`);
      assert.equal(validateEntry(entry).valid, true);
      const lint = lintEntry(entry);
      assert.equal(lint.passed, true);
      assert.equal(lint.warnings.length, 0, `${id} should have 0 lint warnings`);
    }

    // Exemplars stay withheld under prod default and resolve under allowReviewed: true
    assert.equal(resolve('transit.saturn.square.sun.peak', compiled).entry, null);
    const stagedTransit = resolve('transit.saturn.square.sun.peak', compiled, { allowReviewed: true });
    assert.equal(stagedTransit.id, 'transit.saturn.hard.sun');

    const stagedBond = resolve('bond.hd.electromagnetic', compiled, { allowReviewed: true });
    assert.equal(stagedBond.id, 'bond.hd.electromagnetic');
    assert.ok(getContextQuestion(stagedBond.entry, 'cofounder').endsWith('?'));
    assert.notEqual(
      getContextQuestion(stagedBond.entry, 'romantic'),
      getContextQuestion(stagedBond.entry, 'cofounder')
    );

    const stagedHex = resolve('hexagram.23', compiled, { allowReviewed: true });
    assert.equal(stagedHex.id, 'hexagram.23');
  });

  it('computes exact 626-entry coverage and 50-birth Quiet Sky rate with 100% taxonomy alignment', () => {
    const compiled = JSON.parse(fs.readFileSync(DEFAULT_OUT_JSON, 'utf8'));
    const cov = computeCoverage(compiled);
    assert.equal(cov.taxonomyTotal, 626);
    assert.equal(cov.total.expected, 626);
    const present = Object.keys(compiled.entries).filter((id) => isKnownTaxonomyId(id)).length;
    assert.ok(present >= 3, 'the three exemplars are counted');
    assert.equal(cov.total.missing, 626 - present);
    assert.deepEqual(cov.extraIds, []);

    const qs = measureQuietSky(compiled, SAMPLE_50_BIRTHS, '2026-12-16');
    assert.equal(qs.birthsTested, 50);
    assert.equal(qs.activeCount + qs.quietSkyCount, 50);

    // Every chapter generated across all 50 births must resolve to a known taxonomy id
    for (const birth of SAMPLE_50_BIRTHS) {
      const res = selectChaptersForBirth(birth, '2026-12-16');
      for (const ch of res.qualifying) {
        const { candidates, compound } = candidatesForId(ch.editorialId);
        const matchesTaxonomy =
          candidates.some((c) => isKnownTaxonomyId(c)) ||
          (compound && compound.every((c) => isKnownTaxonomyId(c)));
        assert.equal(
          matchesTaxonomy,
          true,
          `Chapter "${ch.editorialId}" from ${birth.id} does not map to any canonical taxonomy ID`
        );
      }
    }
  });
});

describe('EXEMPLARS.md preview', () => {
  it('shows each exemplar entry word for word', () => {
    const md = fs.readFileSync(path.join(PKG_DIR, 'EXEMPLARS.md'), 'utf8');
    const dir = path.join(PKG_DIR, 'entries', 'exemplars');
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
    assert.equal(files.length, 3);
    for (const f of files) {
      const e = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      const texts = [e.id, e.headline, e.tension, e.question, e.fact, e.uncertaintyNote];
      for (const ctx of Object.values(e.byContext || {})) texts.push(ctx);
      for (const t of texts.filter(Boolean)) {
        assert.ok(md.includes(t), `EXEMPLARS.md is out of date for ${e.id}: missing "${t}"`);
      }
    }
  });
});
