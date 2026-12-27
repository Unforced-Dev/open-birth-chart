/**
 * Human Design "Start Here" 3-Step Newcomer Card (ported from OHD starthere pattern).
 *
 * Guides newcomers through the 3 most practical entry points of a Human Design chart:
 *   1. Strategy (from Type) -> opens Type detail panel
 *   2. Authority -> opens Authority detail panel
 *   3. One Undefined Center to notice (using NOTICE_ORDER) -> opens Center detail panel
 *
 * The card itself, and its dismissal, are shared by all five systems: `lib/start-here.js`.
 */

/**
 * Classic Human Design order of undefined centers to notice first in daily life.
 * Emotional, Sacral, and Heart/Will conditioning are typically felt most immediately.
 */
export const NOTICE_ORDER = Object.freeze([
  'solar',
  'sacral',
  'heart',
  'spleen',
  'g',
  'throat',
  'root',
  'ajna',
  'head'
]);

const CENTER_META = Object.freeze({
  solar: { name: 'Solar Plexus', hint: 'Amplifying others’ emotions or avoiding conflict' },
  sacral: { name: 'Sacral', hint: 'Knowing when enough work is enough' },
  heart: { name: 'Heart (Ego)', hint: 'Noticing when willpower is borrowed or commitments overextend' },
  spleen: { name: 'Spleen', hint: 'Holding on to habits or situations past their time' },
  g: { name: 'G Center', hint: 'Looking outside yourself for direction or identity' },
  throat: { name: 'Throat', hint: 'Feeling pressure to speak or attract attention' },
  root: { name: 'Root', hint: 'Absorbing urgency and rushing to feel free of pressure' },
  ajna: { name: 'Ajna', hint: 'Pretending to be mentally certain' },
  head: { name: 'Head', hint: 'Trying to answer questions that are not yours' }
});

const STRATEGY_BY_TYPE = Object.freeze({
  Generator: 'Wait to respond',
  'Manifesting Generator': 'Wait to respond, then inform',
  Projector: 'Wait for recognition & invitation',
  Manifestor: 'Inform before acting',
  Reflector: 'Wait a full lunar cycle'
});

/**
 * Pure computation of the 3 Start Here steps from an HD model (`envelopeToHdModel`).
 */
export function buildStartHereSteps(model) {
  const byId = model?.factsById || new Map((model?.facts || []).map((f) => [f.id, f]));
  const typeFact = byId.get('natal.hd.type');
  const authFact = byId.get('natal.hd.authority');

  // A value that changes inside the birth-time window is not settled: show it as varying.
  const varies = (f) => f?.sensitivity === 'timeSensitive' && Array.isArray(f.alternatives) && f.alternatives.length > 0;
  const typeName = typeof typeFact?.value === 'string' && !varies(typeFact) ? typeFact.value : null;
  const authName = typeof authFact?.value === 'string' && !varies(authFact) ? authFact.value : null;

  const strategySub = typeName
    ? (STRATEGY_BY_TYPE[typeName] || typeName)
    : 'Varies within birth-time window — tap to see candidates';

  const authSub = authName
    ? `${authName} — how your body signals a clear yes`
    : 'Varies within birth-time window — tap to see candidates';

  // Pick the first clearly undefined center in NOTICE_ORDER
  const undefinedSlug = NOTICE_ORDER.find((slug) => {
    const cf = byId.get(`natal.hd.center.${slug}`);
    if (cf) {
      return cf.value !== 'defined' && !(cf.sensitivity === 'timeSensitive' && model.certainty !== 'exact');
    }
    return Array.isArray(model?.centers?.undefinedNames) && model.centers.undefinedNames.includes(slug);
  }) || null;

  const step1 = {
    step: 'Step 1 · Strategy',
    title: typeName ? `${typeName}` : 'Your Type & Strategy',
    subtitle: strategySub,
    detail: typeName ? `type:${typeName}` : (typeFact?.alternatives?.length ? 'type:uncertain' : 'type:Generator')
  };

  const step2 = {
    step: 'Step 2 · Authority',
    title: authName ? `${authName}` : 'Your Inner Authority',
    subtitle: authSub,
    detail: authName ? `authority:${authName}` : (authFact?.alternatives?.length ? 'authority:uncertain' : 'authority:Sacral')
  };

  const step3 = undefinedSlug
    ? {
        step: 'Step 3 · Center to Notice',
        title: `Undefined ${CENTER_META[undefinedSlug].name}`,
        subtitle: CENTER_META[undefinedSlug].hint,
        detail: `center:${undefinedSlug}`
      }
    : {
        step: 'Step 3 · Definition',
        title: 'All 9 Centers Defined',
        subtitle: 'Notice how your consistent energy interacts with more open charts.',
        detail: typeof byId.get('natal.hd.definition')?.value === 'string'
          ? `definition:${byId.get('natal.hd.definition').value}`
          : 'center:throat'
      };

  return [step1, step2, step3];
}
