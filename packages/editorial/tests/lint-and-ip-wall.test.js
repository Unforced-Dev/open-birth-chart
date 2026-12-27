import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  GENE_KEY_SPECTRUM,
  CODON_RING_LABELS
} from 'natalengine/gene-key-labels';
import { HEXAGRAM_DESCRIPTIONS } from 'natalengine/hexagram-descriptions';
import { assertNeutral, assertNeutralText } from '@natal/contract';

import {
  GK_SPECTRUM_TRIADS,
  GK_CODON_RING_NAMES,
  WILHELM_BAYNES_TITLES
} from '../ip-wall-data.js';
import {
  lintEntry,
  checkIpWall,
  scanTextForIpViolations,
  computeReadingGrade,
  findCertaintyAboutReader
} from '../lint.js';
import { buildCorpus } from '../build.js';

const EXEMPLARS_DIR = new URL('../entries/exemplars/', import.meta.url);

function loadExemplar(filename) {
  return JSON.parse(fs.readFileSync(new URL(filename, EXEMPLARS_DIR), 'utf8'));
}

describe('Mechanical IP Wall Zero-Drift Sync with natalengine@1.8.2', () => {
  it('matches all 64 Gene Keys triads (192 words) verbatim', () => {
    const engineKeys = Object.keys(GENE_KEY_SPECTRUM).sort((a, b) => Number(a) - Number(b));
    const wallKeys = Object.keys(GK_SPECTRUM_TRIADS).sort((a, b) => Number(a) - Number(b));
    assert.equal(engineKeys.length, 64);
    assert.deepEqual(wallKeys, engineKeys);

    let wordCount = 0;
    for (const k of engineKeys) {
      assert.deepEqual([...GK_SPECTRUM_TRIADS[k]], GENE_KEY_SPECTRUM[k], `Mismatch at key ${k}`);
      wordCount += GK_SPECTRUM_TRIADS[k].length;
    }
    assert.equal(wordCount, 192);
  });

  it('matches all 21 Codon Ring names verbatim', () => {
    assert.equal(Object.keys(CODON_RING_LABELS).length, 21);
    assert.deepEqual({ ...GK_CODON_RING_NAMES }, CODON_RING_LABELS);
  });

  it('matches all 64 Wilhelm/Baynes hexagram titles verbatim', () => {
    assert.equal(Object.keys(WILHELM_BAYNES_TITLES).length, 64);
    for (let i = 1; i <= 64; i++) {
      assert.equal(WILHELM_BAYNES_TITLES[i], HEXAGRAM_DESCRIPTIONS[i].name);
    }
  });
});

describe('Break-and-Restore: Mechanical Style Linter', () => {
  it('rejects AI-slop clichés and passes again when restored', () => {
    const clean = loadExemplar('transit.saturn.hard.sun.json');
    assert.equal(lintEntry(clean).passed, true);

    const cliches = [
      'This chapter invites you to delve deeper into your habits. Still, the real work takes time.',
      'Your life is a rich tapestry right now. Still, the real work takes time.',
      'Feel the cosmic dance around your choices. Still, the real work takes time.',
      'Now you can embrace your journey with open arms. Still, the real work takes time.'
    ];

    for (const badTension of cliches) {
      const broken = { ...clean, tension: badTension };
      const res = lintEntry(broken);
      assert.equal(res.passed, false, `Expected cliché rejection for: ${badTension}`);
      assert.ok(
        res.errors.some((e) => e.code === 'STYLE_AI_CLICHE' && e.field === 'tension'),
        `Missing STYLE_AI_CLICHE for: ${badTension}`
      );
    }

    // Restore clean entry
    assert.equal(lintEntry(clean).passed, true);
  });

  it('rejects fortune-telling absolutes and woo words, then passes when restored', () => {
    const clean = loadExemplar('transit.saturn.hard.sun.json');
    assert.equal(lintEntry(clean).passed, true);

    const badSamples = [
      'You will meet someone important before spring ends. That shift changes how you spend your days.',
      'The universe is pushing your destiny forward right now. Notice what resists the pull.',
      'Your vibration rises as you manifest a new rhythm. Notice what resists the pull.'
    ];

    for (const badTension of badSamples) {
      const broken = { ...clean, tension: badTension };
      const res = lintEntry(broken);
      assert.equal(res.passed, false);
      assert.ok(
        res.errors.some((e) => e.code === 'STYLE_WOO_OR_PREDICTION' && e.field === 'tension'),
        `Expected STYLE_WOO_OR_PREDICTION for: ${badTension}`
      );
    }

    assert.equal(lintEntry(clean).passed, true);
  });

  it('allows factual astronomical/tradition headings while rejecting contrived poetic titles and self-help clichés', () => {
    const clean = loadExemplar('transit.saturn.hard.sun.json');
    assert.equal(lintEntry(clean).passed, true);

    const contrivedHeadlines = [
      'When the Dream Goes Misty',
      'What Holds Under Weight',
      'Down to the Ridge',
      'Where the Roots Settle',
      'How Your Energy Moves'
    ];
    for (const headline of contrivedHeadlines) {
      const hRes = lintEntry({ ...clean, headline });
      assert.equal(hRes.passed, false, `Expected contrived headline rejection for: ${headline}`);
      assert.ok(
        hRes.errors.some((e) => e.code === 'STYLE_CONTRIVED_CADENCE' && e.field === 'headline'),
        `Missing STYLE_CONTRIVED_CADENCE for headline: ${headline}`
      );
    }

    const contrivedBodies = [
      'Underneath the friction, this season tests which commitments still belong to you. Notice what holds.',
      'The pull is real, and it asks you both to slow down. Clear boundaries help.',
      'This period is a gentle reminder for your notebook. Calm habits settle over time.'
    ];
    for (const tension of contrivedBodies) {
      const tRes = lintEntry({ ...clean, tension });
      assert.equal(tRes.passed, false, `Expected contrived prose rejection for: ${tension}`);
      assert.ok(
        tRes.errors.some((e) => e.code === 'STYLE_CONTRIVED_CADENCE' && e.field === 'tension'),
        `Missing STYLE_CONTRIVED_CADENCE for tension: ${tension}`
      );
    }

    // Poetic titles no blocklist names still fail: the headline must be the plain label for its kind
    const unlisted = [
      { kind: 'hd-channel', headline: 'Saying It as It Stands' },
      { kind: 'dasha', headline: 'The Measure of Enough' },
      { kind: 'transit', headline: 'Saturn Tests Your Sun' },
      { kind: 'quiet', headline: 'Open Water' }
    ];
    for (const { kind, headline } of unlisted) {
      const res = lintEntry({ ...clean, kind, headline });
      assert.ok(
        res.errors.some((e) => e.code === 'STYLE_HEADLINE_NOT_PLAIN' && e.field === 'headline'),
        `Expected STYLE_HEADLINE_NOT_PLAIN for ${kind}: ${headline}`
      );
    }

    // Factual labels and optional null question pass cleanly
    const plain = {
      ...clean,
      headline: 'Neptune square natal Neptune',
      tension:
        'In Western astrology, Neptune square natal Neptune falls in the early forties. It marks a time when old aims shift.',
      question: null
    };
    const pRes = lintEntry(plain);
    assert.equal(pRes.passed, true, JSON.stringify(pRes.errors));
  });

  it('enforces sentence counts, char bounds, doom titles, optional questions, imperatives, and reading grade', () => {
    const clean = loadExemplar('transit.saturn.hard.sun.json');

    // One to four sentences pass; five fail
    const oneSentence = lintEntry({ ...clean, tension: 'In Western astrology, this transit marks a steady check on duties.' });
    assert.equal(oneSentence.passed, true, JSON.stringify(oneSentence.errors));

    const plainSentences = ['First', 'Second', 'Third', 'Fourth', 'Fifth'].map((n) => `${n} plain sentence.`);
    const fourSentences = lintEntry({ ...clean, tension: plainSentences.slice(0, 4).join(' ') });
    assert.equal(fourSentences.passed, true, JSON.stringify(fourSentences.errors));
    const fiveSentences = lintEntry({ ...clean, tension: plainSentences.join(' ') });
    assert.equal(fiveSentences.passed, false);
    assert.ok(fiveSentences.errors.some((e) => e.code === 'STYLE_TENSION_SENTENCES'));

    // 360 characters pass; 361 fail
    const ofLength = (n) => `${'It is a calm day. '.repeat(3)}${'a '.repeat(200)}`.slice(0, n - 2) + 'b.';
    const lengthCodes = (n) => {
      const tension = ofLength(n);
      assert.equal(tension.length, n);
      return lintEntry({ ...clean, tension }).errors.map((e) => e.code);
    };
    assert.ok(!lengthCodes(360).includes('STYLE_TENSION_LENGTH'));
    assert.ok(lengthCodes(361).includes('STYLE_TENSION_LENGTH'));

    // Daily gates keep their own limits: one sentence, 180 characters
    const daily = lintEntry({ ...clean, kind: 'daily-gate', tension: plainSentences.slice(0, 2).join(' ') });
    assert.ok(daily.errors.some((e) => e.code === 'STYLE_TENSION_SENTENCES'));

    // Optional null question passes cleanly
    assert.equal(lintEntry({ ...clean, question: null }).passed, true);

    // Headline too long & doom word
    const longDoom = lintEntry({
      ...clean,
      headline: 'A Sudden Crisis of Ruin That Goes Way Over Forty Six Characters'
    });
    assert.ok(longDoom.errors.some((e) => e.code === 'STYLE_HEADLINE_LENGTH'));
    assert.ok(longDoom.errors.some((e) => e.code === 'STYLE_DOOM_HEADLINE'));

    // Yes/no question still rejected when a question is supplied
    const yesNo = lintEntry({ ...clean, question: 'Are you ready to drop old duties?' });
    assert.ok(yesNo.errors.some((e) => e.code === 'STYLE_YES_NO_QUESTION'));

    // Imperative advice in tension
    const imperative = lintEntry({
      ...clean,
      tension: 'Try to keep your schedule light this week. Things feel heavier than usual.'
    });
    assert.ok(imperative.errors.some((e) => e.code === 'STYLE_IMPERATIVE_ADVICE'));

    // Reading level error (>= 11)
    const dense = lintEntry({
      ...clean,
      tension:
        'Unprecedented organizational restructuring simultaneously necessitates comprehensive institutional recalibration across administrative responsibilities. Consequentially, psychological disequilibrium characterizes contemporary interpersonal negotiations regarding foundational commitments.'
    });
    assert.ok(dense.metrics.gradeLevel >= 11);
    assert.ok(dense.errors.some((e) => e.code === 'STYLE_READING_LEVEL'));
    assert.ok(computeReadingGrade(clean.tension) <= 9);
  });

  it('lets a note speak to "you" but rejects certainty about the reader', () => {
    const clean = loadExemplar('transit.saturn.hard.sun.json');
    const codes = (tension) => lintEntry({ ...clean, tension }).errors.map((e) => e.code);

    assert.deepEqual(codes('In Western astrology, you may speak first. Your friends can need a minute to catch up.'), []);
    for (const certain of [
      'You always speak first.',
      'You never forget a slight.',
      'Your friends must wait for you.',
      'Your mood will pass by noon.',
      "You're meant to lead.",
      'You were born to teach.',
      'Your plans are bound to change.',
      "You won't forget it.",
      'You’ll know at once.'
    ]) {
      assert.ok(codes(`${certain} It is a plain day.`).includes('STYLE_CERTAIN_ABOUT_READER'), certain);
      assert.equal(findCertaintyAboutReader(certain).length, 1, certain);
    }

    // The rule is per sentence: a fact about the sky beside a sentence about the reader is fine
    assert.ok(!codes('Mercury never strays far from the Sun. You may enjoy a long talk.').includes('STYLE_CERTAIN_ABOUT_READER'));
    // Predictions stay banned whether or not the sentence hedges
    assert.ok(codes('You may find that you will meet someone.').includes('STYLE_WOO_OR_PREDICTION'));
  });

  it('requires a natal note to name its tradition', () => {
    const base = { ...loadExemplar('transit.saturn.hard.sun.json'), kind: 'natal', headline: 'Sun in Leo' };
    const codes = (tradition, tension) => lintEntry({ ...base, tradition, tension }).errors.map((e) => e.code);

    assert.ok(codes('western', 'You may enjoy being noticed.').includes('STYLE_NO_TRADITION'));
    assert.ok(codes('western', 'In Human Design, you may enjoy being noticed.').includes('STYLE_NO_TRADITION'));
    assert.deepEqual(codes('western', 'In Western astrology, you may enjoy being noticed.'), []);
    assert.deepEqual(codes('human-design', 'In Human Design, you may enjoy being noticed.'), []);
    assert.deepEqual(codes('vedic', 'In Vedic astrology, you may enjoy being noticed.'), []);
    // Only natal notes carry the rule
    assert.ok(!lintEntry({ ...base, kind: 'transit', tension: 'A plain day.' }).errors.some((e) => e.code === 'STYLE_NO_TRADITION'));
  });

  it('keeps the Gene Keys wall up for notes that speak to "you"', () => {
    const base = { ...loadExemplar('transit.saturn.hard.sun.json'), kind: 'natal', headline: 'Sun in Leo' };
    const codes = (rest) => lintEntry({ ...base, tension: `In Western astrology, you may like company. ${rest}` }).errors.map((e) => e.code);
    assert.deepEqual(codes('A quiet day can help.'), []);
    assert.ok(codes('You may find your Gift in it.').includes('IP_GK_LEVEL_TERM'));
    assert.ok(codes('You may move toward Entropy.').includes('IP_GK_CAPITALISED_TERM'));
    assert.ok(codes('You may like the Golden Path.').includes('IP_GK_RESTRICTED_PHRASE'));
    assert.ok(codes('You may move from complexity to simplicity.').includes('IP_GK_TRIAD_PAIRING'));
  });

  it('verifies all 626 compiled entries pass lintEntry, checkIpWall, assertNeutral, and assertNeutralText with 0 leaks', () => {
    const { corpus, warnings } = buildCorpus({ write: false });
    assert.equal(corpus.counts.total, 626);
    assert.equal(corpus.counts.reviewed, 626);
    assert.equal(corpus.counts.approved, 0);
    assert.equal(warnings.length, 0, `Expected 0 corpus lint warnings: ${JSON.stringify(warnings.slice(0, 5))}`);

    assertNeutral(corpus);
    for (const entry of Object.values(corpus.entries)) {
      assert.equal(entry.status, 'reviewed', `${entry.id} must stay status="reviewed"`);
      const lint = lintEntry(entry);
      assert.equal(lint.passed, true, `${entry.id} lint errors: ${JSON.stringify(lint.errors)}`);
      assert.equal(lint.warnings.length, 0, `${entry.id} lint warnings: ${JSON.stringify(lint.warnings)}`);
      assert.equal(checkIpWall(entry).passed, true, `${entry.id} IP wall failed`);
      const texts = [
        entry.headline,
        entry.tension,
        entry.question ?? '',
        entry.fact,
        entry.uncertaintyNote ?? '',
        ...Object.values(entry.byContext || {})
      ];
      assertNeutralText(texts.join('\n'));
    }
  });
});

describe('Break-and-Restore: Mechanical Gene Keys IP Wall', () => {
  it('rejects every injected Gene Keys spectrum word in hexagram.23 and passes when restored', () => {
    const cleanHex = loadExemplar('hexagram.23.json');
    assert.equal(checkIpWall(cleanHex).passed, true);
    assert.equal(lintEntry(cleanHex).passed, true);

    // Own triad (Key 23: Complexity / Simplicity / Quintessence) + other keys + US spelling variant
    const injectedWords = [
      'Complexity',
      'simplicity',
      'Quintessence',
      'Entropy',
      'Synarchy',
      'Florescence',
      'Patience',
      'Judgment'
    ];

    for (const word of injectedWords) {
      const broken = {
        ...cleanHex,
        tension: `What has grown loose moves toward ${word} as the outer shell falls off. Letting the extra drop away leaves the bare ridge that still holds.`
      };
      const res = checkIpWall(broken);
      assert.equal(res.passed, false, `IP wall must reject "${word}" in hexagram.23`);
      assert.equal(res.violations[0].entryId, 'hexagram.23');
      assert.equal(res.violations[0].field, 'tension');
      assert.ok(res.violations[0].term, 'Violation must report matched term');
    }

    // Restore clean hexagram.23
    assert.equal(checkIpWall(cleanHex).passed, true);
  });

  it('rejects all 21 Codon Ring names and Gene Keys course/trademark phrases in any field', () => {
    const cleanTransit = loadExemplar('transit.saturn.hard.sun.json');
    assert.equal(checkIpWall(cleanTransit).passed, true);

    // Every single one of the 21 Codon Ring names must be rejected
    for (const ringName of Object.values(GK_CODON_RING_NAMES)) {
      const broken = {
        ...cleanTransit,
        tension: `This season echoes the ${ringName} in plain ways. Notice what stays steady under weight.`
      };
      const res = checkIpWall(broken);
      assert.equal(res.passed, false, `IP wall must reject ring "${ringName}"`);
      assert.ok(
        res.violations.some((v) => v.code === 'IP_GK_CODON_RING' && v.field === 'tension'),
        `Missing IP_GK_CODON_RING for "${ringName}"`
      );
    }

    // Course / trademark / author phrases in multiple fields
    const phraseCases = [
      ['headline', 'The Golden Path'],
      ['tension', 'Your Hologenetic Profile shifts under pressure. Notice what still holds.'],
      ['question', 'Where does your Activation Sequence feel tight right now?'],
      ['uncertaintyNote', 'Based on the Venus Sequence timing window.'],
      ['fact', 'Pearl Sequence position at {angle}° from {natalPoint}.'],
      ['sources', ['Adapted from Richard Rudd and the Siddhi spectrum.']]
    ];

    for (const [field, value] of phraseCases) {
      const broken = { ...cleanTransit, [field]: value };
      const res = checkIpWall(broken);
      assert.equal(res.passed, false, `IP wall must reject GK phrase in field "${field}"`);
      assert.equal(res.violations[0].entryId, 'transit.saturn.hard.sun');
    }

    // Restore clean transit
    assert.equal(checkIpWall(cleanTransit).passed, true);
  });

  it('rejects Wilhelm/Baynes hexagram title and capitalised GK terms in non-GK entries', () => {
    const cleanHex = loadExemplar('hexagram.23.json');
    const wbBroken = { ...cleanHex, headline: 'Splitting Apart' };
    const wbRes = checkIpWall(wbBroken);
    assert.equal(wbRes.passed, false);
    assert.ok(wbRes.violations.some((v) => v.code === 'IP_WILHELM_BAYNES_TITLE'));

    const cleanBond = loadExemplar('bond.hd.electromagnetic.json');
    const capBroken = {
      ...cleanBond,
      tension: 'The tension moves from Entropy into calmer ground. Notice what stays open.'
    };
    const capRes = checkIpWall(capBroken);
    assert.equal(capRes.passed, false);
    assert.ok(capRes.violations.some((v) => v.code === 'IP_GK_CAPITALISED_TERM'));

    // Reusable reading scanner catches injected terms too
    const readingHits = scanTextForIpViolations(
      'Your Pearl Sequence reveals the Ring of Fire and Siddhi clarity.',
      { entryId: 'reading-1', field: 'body' }
    );
    assert.ok(readingHits.length >= 3);
  });

  it('fails the build pipeline on an injected IP-wall violation and passes when restored', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'natal-editorial-test-'));
    try {
      const cleanHex = loadExemplar('hexagram.23.json');
      const filePath = path.join(tmpDir, 'hexagram.23.json');

      // Break: inject a Codon Ring name
      const broken = {
        ...cleanHex,
        tension:
          'This belongs to the Ring of Life and Death as the shell peels back. Letting the extra drop away leaves the bare ridge that still holds.'
      };
      fs.writeFileSync(filePath, JSON.stringify(broken, null, 2));

      assert.throws(
        () => buildCorpus({ entriesDir: tmpDir, write: false }),
        /IP_GK_CODON_RING/
      );

      // Restore: write clean exemplar back
      fs.writeFileSync(filePath, JSON.stringify(cleanHex, null, 2));
      const { corpus } = buildCorpus({ entriesDir: tmpDir, write: false });
      assert.equal(corpus.counts.total, 1);
      assert.ok(corpus.entries['hexagram.23']);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
