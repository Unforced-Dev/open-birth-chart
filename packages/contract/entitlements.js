// The one gate. Every screen, route and tool asks entitlementsFor(); nothing else
// decides what a tier may do.

import {
  SYNCED_PEOPLE_MAX, MCP_UNITS_PER_MONTH, ASK_PER_DAY, DEEP_READINGS_PER_MONTH,
  DIGEST_MAX_PER_WINDOW, DIGEST_WINDOW_DAYS, TIME_TRAVEL_DAYS, OPEN_BETA_FLAG
} from './limits.js';

/**
 * @param {null|undefined|{ plan?: string, entitlements?: { plan?: string } }} user  null when signed out
 * @param {{ PERSONAL_OPEN_BETA?: string }} [env]  Worker env or the SPA's copy of the flag
 * @returns {'anon'|'free'|'beta'|'personal'}
 */
export function tierFor(user, env = {}) {
  if (!user) return 'anon';
  const plan = user.entitlements?.plan ?? user.plan ?? 'free';
  if (plan === 'personal') return 'personal';
  // The flag is the string "true" (wrangler vars are strings). Anything else is off.
  return env?.[OPEN_BETA_FLAG] === 'true' ? 'beta' : 'free';
}

const BY_TIER = Object.freeze({
  anon:     { personal: false, notesMcp: 'none',       digest: 'none' },
  free:     { personal: false, notesMcp: 'read',       digest: 'own' },
  beta:     { personal: true,  notesMcp: 'read+write', digest: 'own+relational' },
  personal: { personal: true,  notesMcp: 'read+write', digest: 'own+relational' }
});

/** What each plan may use, plus the caps that follow from them. */
export function entitlementsFor(user, env = {}) {
  const tier = tierFor(user, env);
  const row = BY_TIER[tier];
  return Object.freeze({
    tier,
    beta: tier === 'beta',
    syncedPeople: SYNCED_PEOPLE_MAX,
    notebookSync: row.personal,
    notesMcp: row.notesMcp,
    relationalTimeline: row.personal,
    folioPrint: row.personal,
    digest: row.digest,
    digestMaxPerWindow: DIGEST_MAX_PER_WINDOW[row.digest],
    digestWindowDays: DIGEST_WINDOW_DAYS,
    askPerDay: ASK_PER_DAY[tier],
    deepPerMonth: DEEP_READINGS_PER_MONTH[tier],
    mcpUnitsPerMonth: MCP_UNITS_PER_MONTH,
    timeTravelDays: TIME_TRAVEL_DAYS
  });
}
