// The fixed limits that code reads. One file, so no screen, route or tool
// carries its own copy. entitlements.js turns these into what one account may do.

export const PRICE = Object.freeze({ monthlyUsd: 9, yearlyUsd: 72 });           // two SKUs, same features

export const SYNCED_PEOPLE_MAX = 100;                                            // every plan
export const TIME_TRAVEL_DAYS = 366;                                             // ± days from today, every plan

export const DEEP_READINGS_PER_MONTH = Object.freeze({ anon: 0, free: 0, beta: 10, personal: 25 });   // per UTC month
export const DEEP_WORKFLOWS = Object.freeze(['active-chapter-deep-dive', 'deep-bond-synthesis']);     // two only

export const ASK_PER_DAY = Object.freeze({ anon: 3, free: 5, beta: 10, personal: 20 });               // per UTC day

export const MCP_UNITS_PER_MONTH = 1000;                                         // every plan
export const MCP_METERED_TOOLS = Object.freeze(['get_my_context', 'get_profile', 'get_chart', 'get_chord', 'get_timing', 'get_bond', 'check_places', 'analyze_team']);  // one unit each

export const DIGEST_WINDOW_DAYS = 30;
export const DIGEST_MAX_PER_WINDOW = Object.freeze({ none: 0, own: 2, 'own+relational': 4 });
export const DIGEST_MAX_SPREAD_DAYS = 3;                                         // only chapters this certain are mailed

export const OPEN_BETA_FLAG = 'PERSONAL_OPEN_BETA';                              // "true" turns the beta tier on
export const OPEN_BETA_BADGE = 'Open beta · part of Personal later';

export const CORPUS_ENTRIES = 626;                                               // 509 + 81 natal + 36 HD natal channels
export const MCP_TOOL_COUNT = 14;                                                // what tools/list returns with every scope
export const MCP_SCOPES = Object.freeze(['charts:read', 'charts:write', 'notes:read', 'notes:write']);

// Calculation constants shared by chapters.js and uncertainty.js.
export const CHAPTER_THRESHOLD = 0.45;
export const HERO_SCAN_DAYS = 30;
export const PEAK_SPAN_DAYS = 14;
export const MERGE_GAP_DAYS = 45;
export const PERIOD_HALF_SPAN_DAYS = 30;
export const SPREAD_DAY_MAX = 3;      // spread ≤ 3 → 'day', and the chapter is `invariant`
export const SPREAD_APPROX_MAX = 14;  // spread ≤ 14 → 'approx'; beyond → 'month'
export const PLACES_BAND_MAX_MINUTES = 20;
export const WINDOW_MIN_MINUTES = 10;
export const WINDOW_MAX_MINUTES = 720;

// Notes: how long an anchor id may be. A team anchor lists its members, so it gets more room.
export const ANCHOR_ID_MAX_CHARS = 200;
export const TEAM_ANCHOR_ID_MAX_CHARS = 600;
export const maxAnchorIdChars = (kind, anchorId = null) =>
  (kind === 'team' || (typeof anchorId === 'string' && anchorId.startsWith('team:'))
    ? TEAM_ANCHOR_ID_MAX_CHARS
    : ANCHOR_ID_MAX_CHARS);

export const DETAIL_LEVELS = Object.freeze(['summary', 'standard', 'full']);
export const TIMING_PAGE_LIMIT = Object.freeze({ summary: 10, standard: 25, full: 100 });
