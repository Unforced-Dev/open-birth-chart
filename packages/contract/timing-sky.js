// Today's sky for a timing document: the daily sky note, the Human Design transit
// activations and the Gene Keys pulse. One function, so the `/timing.md` export and the browser's
// "Copy what's active now + meanings" carry the same sections.

import { computePerson } from './envelope.js';
import { buildDailySkyNote } from './chapters.js';
import { buildHumanDesignSky, buildGeneKeysPulse } from './sky-transits.js';
import { GK_CREDIT } from './engine.js';

/**
 * @param {object} envelope  a timing envelope
 * @param {object} person    the person it was built for (normalised or raw)
 * @param {object} [o]
 *   corpus       the selected corpus, for the daily sky note's text (null: gates only)
 *   detail       the envelope's detail level ('summary' lists fewer upcoming shifts)
 *   houseSystem  as the envelope
 * @returns {object} a copy of the envelope with data.dailySkyNote, data.humanDesignSky,
 *   data.geneKeysPulse and the Gene Keys credit
 */
export function withTimingSky(envelope, person, { corpus = null, detail = 'summary', houseSystem = 'whole-sign' } = {}) {
  const asOf = envelope.asOf;
  const calc = computePerson(person, { asOf, timing: 'none', houseSystem });
  const humanDesignSky = buildHumanDesignSky(calc.natal.facts.hd, asOf, {
    certainty: calc.person.time.certainty,
    includeShifts: detail !== 'summary'
  });
  const geneKeysPulse = buildGeneKeysPulse(calc.natal.facts.gk, asOf, {
    scheduleCount: detail !== 'summary' ? 6 : 4,
    includeShiftSpectrum: detail !== 'summary'
  });
  const dailySkyNote = buildDailySkyNote(asOf, envelope.data?.weather || [], corpus, detail);
  return {
    ...envelope,
    data: { ...envelope.data, dailySkyNote, humanDesignSky, geneKeysPulse },
    attribution: { ...(envelope.attribution || {}), geneKeys: { ...GK_CREDIT } }
  };
}
