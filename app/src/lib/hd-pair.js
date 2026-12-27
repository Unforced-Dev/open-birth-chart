/**
 * Two-chart model for the Composite Connection Bodygraph & Bond Detail Panel.
 * Ported from open-human-design/src/lib/pair.js.
 *
 * Pure and DOM-free — shared by hd-bodygraph.js (composite mode) and
 * /bond so the combined bodygraph and detail panel always agree.
 */

import { CHANNELS } from 'natalengine';

function gatesOf(chart) {
  if (!chart) return [];
  if (chart.gates?.all) return [...chart.gates.all];
  const out = new Set();
  for (const side of ['personality', 'design']) {
    for (const act of Object.values(chart.gates?.[side] || {})) {
      if (act?.gate != null) out.add(act.gate);
    }
  }
  return [...out];
}

function definedCentersOf(chart) {
  if (!chart?.centers?.definedNames) return [];
  return [...chart.centers.definedNames];
}

/**
 * Build a composite pair model from two HD charts (or envelopeToHdModel outputs).
 *
 * @param {object} chartA
 * @param {object} chartB
 */
export function pairModel(chartA, chartB) {
  const aGates = new Set(gatesOf(chartA));
  const bGates = new Set(gatesOf(chartB));
  const activeGates = new Set([...aGates, ...bGates]);

  // Channels present across the relationship (both gates appear in either chart).
  const compChannels = CHANNELS.filter((ch) => activeGates.has(ch.gates[0]) && activeGates.has(ch.gates[1]));
  const compCenters = new Set();
  for (const ch of compChannels) {
    for (const c of (ch.centers || [])) compCenters.add(c);
  }
  const aDef = new Set(definedCentersOf(chartA));
  const bDef = new Set(definedCentersOf(chartB));

  /** 'both' | 'a' | 'b' | null */
  const gateOwner = (g) => {
    const a = aGates.has(g);
    const b = bGates.has(g);
    return a && b ? 'both' : a ? 'a' : b ? 'b' : null;
  };

  /** 'both' | 'a' | 'b' | 'bridged' (completed only together) | null (open) */
  const centerOwner = (key) => {
    if (!compCenters.has(key)) return null;
    const a = aDef.has(key);
    const b = bDef.has(key);
    if (a && b) return 'both';
    if (a) return 'a';
    if (b) return 'b';
    return 'bridged';
  };

  /** 'companionship' | 'compromise' | 'dominance' | 'electromagnetic' | null */
  const channelDynamic = (ch) => {
    const [g1, g2] = ch.gates;
    const a1 = aGates.has(g1);
    const a2 = aGates.has(g2);
    const b1 = bGates.has(g1);
    const b2 = bGates.has(g2);
    const aFull = a1 && a2;
    const bFull = b1 && b2;
    if (aFull && bFull) return 'companionship';
    if (aFull || bFull) return (aFull ? (b1 || b2) : (a1 || a2)) ? 'compromise' : 'dominance';
    if ((a1 && b2) || (a2 && b1)) return 'electromagnetic';
    return null;
  };

  return { aGates, bGates, activeGates, compChannels, compCenters, gateOwner, centerOwner, channelDynamic };
}
