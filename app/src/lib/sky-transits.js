/**
 * Re-export of the shared pure Human Design sky & Gene Keys transit pulse module from `@natal/contract`.
 * Browser, Worker/MCP, and Node tests all run the exact same deterministic implementation.
 */
export {
  MINUTE_MS,
  HOUR_MS,
  DAY_MS,
  SKY_BODIES,
  SHIFT_BODIES,
  noonUtcMs,
  msToIso,
  firstNoonIso,
  gateAt,
  skyOn,
  sunWindowAt,
  keyInfo,
  gkPulse,
  sunSchedule,
  upcomingGateShifts,
  hdSkyReport,
  gateLabel,
  gkSpheresOf,
  gkResonances,
  hdNatalFromFacts,
  buildHumanDesignSky,
  buildGeneKeysPulse
} from '@natal/contract';
