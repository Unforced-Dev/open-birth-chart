/**
 * Today's sky in Human Design gates and Gene Keys keys, shared by the web app, Worker/MCP, and Node.
 *
 * Pure and clock-free: every function takes the date (YYYY-MM-DD, read at 12:00 UTC) or a UT
 * instant. Positions come from natalengine's `bodyLongitudeAtUtc` (true node) via `engine.js`,
 * so the bodygraph, Timing lenses, and MCP `get_timing` agree byte for byte.
 *
 * Gene Key N sits on the same wheel as Human Design gate N; the Earth is always the Sun's
 * Programming Partner (the key opposite on the wheel).
 */

import {
  HD_CHANNELS,
  gateName,
  skyLongitude,
  gateOf,
  lineOf,
  partnerOf,
  ringOf,
  ringNameOf,
  spectrumOf
} from './engine.js';
import { GK_SOURCES, GK_SPHERE_NAMES, HD_CENTERS } from './facts.js';
import { seg } from './ids.js';

export const MINUTE_MS = 60_000;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;

/** Bodies of the transit sky, in Human Design reading order. */
export const SKY_BODIES = Object.freeze([
  'sun', 'earth', 'moon', 'northNode', 'southNode',
  'mercury', 'venus', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune', 'pluto'
]);

/** Bodies listed in upcoming gate shifts. The Moon changes gate about every ten hours, too often to list. */
export const SHIFT_BODIES = Object.freeze(SKY_BODIES.filter((b) => b !== 'moon'));

const SCAN_STEP_MS = 6 * HOUR_MS;

/** 12:00 UTC of a YYYY-MM-DD date, in ms. */
export function noonUtcMs(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
  if (!m) throw new RangeError(`Not a YYYY-MM-DD date: ${iso}`);
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12);
}

/** UTC calendar date of an instant. */
export function msToIso(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * The first date whose 12:00 UTC sky (the one every lens reads) is at or after an instant:
 * a change after noon shows on the next day.
 */
export function firstNoonIso(ms) {
  const iso = msToIso(ms);
  return ms <= noonUtcMs(iso) ? iso : msToIso(noonUtcMs(iso) + DAY_MS);
}

/** Gate (= Gene Key) and line of one body at a UT instant. */
export function gateAt(body, utMs) {
  const longitude = skyLongitude(body, utMs);
  const gate = gateOf(longitude);
  const line = lineOf(longitude);
  return { gate, line, keyLine: `${gate}.${line}`, longitude };
}

/** The whole transit sky at 12:00 UTC on a date: { sun: { gate, line, keyLine, longitude }, … }. */
export function skyOn(iso) {
  const ms = noonUtcMs(iso);
  return Object.fromEntries(SKY_BODIES.map((b) => [b, gateAt(b, ms)]));
}

/**
 * Bisect the instant a body leaves `gate` between an instant inside it and one outside it.
 * Returns the first minute outside when searching forward, the first minute inside when searching back.
 */
function gateEdge(body, insideMs, outsideMs, gate) {
  let a = insideMs;
  let b = outsideMs;
  while (Math.abs(b - a) > MINUTE_MS) {
    const mid = Math.round((a + b) / 2);
    if (gateAt(body, mid).gate === gate) a = mid;
    else b = mid;
  }
  return outsideMs > insideMs ? b : a;
}

/** The Sun's stay in its current gate around an instant: { key, start, end } in ms. */
export function sunWindowAt(utMs) {
  const key = gateAt('sun', utMs).gate;
  let lo = utMs;
  while (gateAt('sun', lo - SCAN_STEP_MS).gate === key) lo -= SCAN_STEP_MS;
  const start = gateEdge('sun', lo, lo - SCAN_STEP_MS, key);
  let hi = utMs;
  while (gateAt('sun', hi + SCAN_STEP_MS).gate === key) hi += SCAN_STEP_MS;
  const end = gateEdge('sun', hi, hi + SCAN_STEP_MS, key);
  return { key, start, end };
}

/** Labels for one Gene Key: spectrum (3 words, with GK_CREDIT where shown), codon ring, partner. */
export function keyInfo(key, line = null) {
  const ring = ringOf(key);
  return {
    key,
    line,
    keyLine: line != null ? `${key}.${line}` : String(key),
    spectrum: spectrumOf(key),
    ring: ring ? { id: ring.id, name: ringNameOf(ring.id), aminoAcid: ring.aminoAcid } : null,
    partner: partnerOf(key)
  };
}

function pulseFromWindow(win, refMs) {
  const sun = gateAt('sun', refMs);
  const earth = gateAt('earth', refMs);
  const earthKey = partnerOf(win.key);
  return {
    start: win.start,
    end: win.end,
    startIso: msToIso(win.start),
    jumpIso: firstNoonIso(win.start),
    endIso: msToIso(win.end),
    days: Math.round(((win.end - win.start) / DAY_MS) * 10) / 10,
    sun: keyInfo(win.key, sun.gate === win.key ? sun.line : null),
    earth: keyInfo(earthKey, earth.gate === earthKey ? earth.line : null)
  };
}

/**
 * The Gene Keys transit pulse on a date: the Sun's key and line at 12:00 UTC, the Earth's
 * (its Programming Partner), and the exact start and end of the Sun's ~5.7-day stay in that key.
 */
export function gkPulse(iso) {
  const ms = noonUtcMs(iso);
  return { date: iso, ...pulseFromWindow(sunWindowAt(ms), ms) };
}

/**
 * The Sun's pulses from the one holding `iso` onward: `count` windows in order, the first one
 * marked `current`. Each later window is read at its own midpoint (its line is that day's line).
 */
export function sunSchedule(iso, count = 6) {
  const ms = noonUtcMs(iso);
  const out = [];
  let win = sunWindowAt(ms);
  out.push({ ...pulseFromWindow(win, ms), current: true });
  while (out.length < count) {
    win = sunWindowAt(win.end + MINUTE_MS);
    out.push({ ...pulseFromWindow(win, Math.round((win.start + win.end) / 2)), current: false });
  }
  return out;
}

/**
 * Gate changes in the `days` after 12:00 UTC on `iso`, for every body but the Moon, in time order.
 * Earth changes are folded into the Sun's row (`partner`), as they always move together.
 */
export function upcomingGateShifts(iso, { days = 30, bodies = SHIFT_BODIES } = {}) {
  const from = noonUtcMs(iso);
  const to = from + days * DAY_MS;
  const out = [];
  for (const body of bodies) {
    if (body === 'earth') continue;
    let prev = gateAt(body, from);
    for (let t = from + SCAN_STEP_MS; t <= to; t += SCAN_STEP_MS) {
      const cur = gateAt(body, t);
      if (cur.gate !== prev.gate) {
        const at = gateEdge(body, t - SCAN_STEP_MS, t, prev.gate);
        const entered = gateAt(body, at);
        const row = { body, at, date: msToIso(at), jumpIso: firstNoonIso(at), from: prev.gate, to: entered.gate, line: entered.line };
        if (body === 'sun') row.partner = partnerOf(entered.gate);
        out.push(row);
      }
      prev = cur;
    }
  }
  return out.sort((a, b) => a.at - b.at || SKY_BODIES.indexOf(a.body) - SKY_BODIES.indexOf(b.body));
}

/**
 * What the transit sky does to one Human Design chart.
 * - personal: a channel where the sky supplies the missing half of a hanging birth gate
 *   (an electromagnetic completion: it is yours, today).
 * - sky: a channel the transits complete on their own (everyone feels it).
 * - conditioning: centers those channels define that are open in the birth chart.
 * Channels already whole in the birth chart are left out.
 */
export function hdSkyReport(natal, sky) {
  const natalGates = new Set(natal?.gates?.all || []);
  const natalCenters = new Set(natal?.centers?.definedNames || []);
  const bodiesByGate = new Map();
  for (const body of SKY_BODIES) {
    const g = sky?.[body]?.gate;
    if (!Number.isInteger(g)) continue;
    if (!bodiesByGate.has(g)) bodiesByGate.set(g, []);
    bodiesByGate.get(g).push(body);
  }
  const inSky = (g) => bodiesByGate.has(g);
  const personal = [];
  const skyOnly = [];
  for (const ch of HD_CHANNELS) {
    const [a, b] = ch.gates;
    const aOn = inSky(a) || natalGates.has(a);
    const bOn = inSky(b) || natalGates.has(b);
    if (!aOn || !bOn) continue;
    if (natalGates.has(a) && natalGates.has(b)) continue;
    const base = { gates: [a, b], name: ch.name, centers: [...(ch.centers || [])] };
    if (inSky(a) && inSky(b)) {
      skyOnly.push({ ...base, kind: 'sky', bodies: [...bodiesByGate.get(a), ...bodiesByGate.get(b)] });
    } else {
      const natalGate = natalGates.has(a) && !inSky(a) ? a : (natalGates.has(b) && !inSky(b) ? b : (natalGates.has(a) ? a : b));
      const transitGate = natalGate === a ? b : a;
      personal.push({ ...base, kind: 'personal', natalGate, transitGate, bodies: [...bodiesByGate.get(transitGate)] });
    }
  }
  const byCenter = new Map();
  for (const ch of [...personal, ...skyOnly]) {
    for (const c of ch.centers) {
      if (natalCenters.has(c)) continue;
      if (!byCenter.has(c)) byCenter.set(c, []);
      byCenter.get(c).push(ch.gates);
    }
  }
  const conditioning = [...byCenter.entries()].map(([center, channels]) => ({ center, channels }));
  return { personal, sky: skyOnly, conditioning, natalCenters: [...natalCenters] };
}

/** Gate name for display ('Gate 34 · Power'), from natalengine's gate table. */
export function gateLabel(g) {
  const name = gateName(g);
  return name ? `Gate ${g} · ${name}` : `Gate ${g}`;
}

/** The 11 spheres of a Gene Keys chart envelope (or bare facts array), in sphere order; unpinned spheres have key null. */
export function gkSpheresOf(gkEnvOrFacts) {
  const list = Array.isArray(gkEnvOrFacts) ? gkEnvOrFacts : (gkEnvOrFacts?.data?.facts || []);
  const facts = new Map(list.map((f) => [f.id, f]));
  return Object.keys(GK_SOURCES).map((sphere) => {
    const slug = seg(sphere);
    const f = facts.get(`natal.gk.${slug}`);
    const v = f?.value || null;
    // A withheld value can still settle the key (only the line varies): the fact's `stable.key`.
    const key = v?.key ?? f?.stable?.key;
    return {
      sphere,
      slug,
      name: v?.sphereName || GK_SPHERE_NAMES[sphere],
      key: Number.isInteger(key) ? key : null,
      line: v?.line ?? null,
      partner: Number.isInteger(key) ? (v?.programmingPartner ?? partnerOf(key)) : null
    };
  });
}

/**
 * Transit bodies sitting on one of the user's sphere keys (`kind: 'key'`) or on that key's
 * Programming Partner (`kind: 'partner'`), in sky order.
 */
export function gkResonances(spheres, sky) {
  const out = [];
  for (const body of SKY_BODIES) {
    const t = sky?.[body];
    if (!t) continue;
    for (const s of spheres || []) {
      if (s.key == null) continue;
      if (t.gate === s.key) {
        out.push({ body, kind: 'key', key: t.gate, line: t.line, sphere: s.sphere, slug: s.slug, sphereName: s.name, sphereKey: s.key });
      } else if (t.gate === s.partner) {
        out.push({ body, kind: 'partner', key: t.gate, line: t.line, sphere: s.sphere, slug: s.slug, sphereName: s.name, sphereKey: s.key });
      }
    }
  }
  return out;
}

/**
 * Extract settled natal gates and defined centers from contract HD facts, respecting birth-time
 * certainty (time-sensitive centers on approximate/unknown charts are never treated as defined).
 */
export function hdNatalFromFacts(hdFacts, certainty = 'exact') {
  const gateSet = new Set();
  const definedNames = [];
  const centerSet = new Set(HD_CENTERS);
  for (const f of hdFacts || []) {
    if (f.id.startsWith('natal.hd.personality.') || f.id.startsWith('natal.hd.design.')) {
      // An approximate time only settles a gate that every sample agrees on (`stable.gate`).
      const g = f.sensitivity === 'timeSensitive' && certainty !== 'exact'
        ? f.stable?.gate
        : (f.value?.gate ?? f.stable?.gate);
      if (Number.isInteger(g)) gateSet.add(g);
    } else if (f.id.startsWith('natal.hd.center.')) {
      const key = f.id.slice('natal.hd.center.'.length);
      if (!centerSet.has(key)) continue;
      if (f.sensitivity === 'timeSensitive' && certainty !== 'exact') continue;
      if (f.value === 'defined') definedNames.push(key);
    }
  }
  return {
    gates: { all: [...gateSet].sort((a, b) => a - b) },
    centers: { definedNames }
  };
}

/**
 * Compact Human Design transit sky payload (today's transit gates, completed electromagnetic &
 * sky channels, temporarily defined open centers, and optional upcoming 30-day gate shifts).
 */
export function buildHumanDesignSky(hdFactsOrNatal, iso, { certainty = 'exact', includeShifts = false, shiftDays = 30 } = {}) {
  const sky = skyOn(iso);
  const natal = Array.isArray(hdFactsOrNatal) ? hdNatalFromFacts(hdFactsOrNatal, certainty) : hdFactsOrNatal;
  const report = hdSkyReport(natal, sky);
  const out = {
    date: iso,
    frame: 'Tropical (12:00 UTC)',
    transitGates: Object.fromEntries(SKY_BODIES.map((b) => [b, sky[b].keyLine])),
    completedChannels: {
      electromagnetic: report.personal.map((c) => ({
        gates: c.gates,
        name: c.name,
        natalGate: c.natalGate,
        transitGate: c.transitGate,
        bodies: c.bodies
      })),
      sky: report.sky.map((c) => ({
        gates: c.gates,
        name: c.name,
        bodies: c.bodies
      }))
    },
    temporarilyDefinedCenters: report.conditioning.map((c) => c.center)
  };
  if (includeShifts) {
    out.upcomingShifts = upcomingGateShifts(iso, { days: shiftDays }).slice(0, 12).map((s) => ({
      date: s.date,
      body: s.body,
      from: s.from,
      to: s.to,
      ...(s.partner ? { earthTo: s.partner } : {})
    }));
  }
  return out;
}

/** Format UT milliseconds as minute-precision UTC ISO string (`YYYY-MM-DDTHH:MMZ`). */
function isoMinuteUtc(ms) {
  return new Date(ms).toISOString().slice(0, 16) + 'Z';
}

/**
 * Compact Gene Keys transit pulse payload (Sun & Earth Key.Line, Shadow/Gift/Siddhi triad,
 * Programming Partner, pulse start/end UTC, active 11-sphere resonances, upcoming 30-day Sun shifts).
 * Callers must include `GK_CREDIT` / `GK_CREDIT_SHORT` in the same payload (assertNeutral).
 */
export function buildGeneKeysPulse(gkEnvOrFacts, iso, { scheduleCount = 6, includeShiftSpectrum = true } = {}) {
  const pulse = gkPulse(iso);
  const sky = skyOn(iso);
  const spheres = gkSpheresOf(gkEnvOrFacts);
  const resonances = gkResonances(spheres, sky);
  const schedule = sunSchedule(iso, scheduleCount);
  const formatKey = (k) => ({
    keyLine: k.keyLine,
    spectrum: k.spectrum,
    partner: k.partner,
    ...(k.ring?.name ? { ring: k.ring.name } : {})
  });
  return {
    date: iso,
    startUtc: isoMinuteUtc(pulse.start),
    endUtc: isoMinuteUtc(pulse.end),
    days: pulse.days,
    sun: formatKey(pulse.sun),
    earth: formatKey(pulse.earth),
    resonances: resonances.map((r) => ({
      body: r.body,
      kind: r.kind,
      key: r.key,
      line: r.line,
      sphere: r.sphereName,
      sphereKey: r.sphereKey
    })),
    upcomingSunShifts: schedule.slice(1).map((w) => ({
      startUtc: isoMinuteUtc(w.start),
      // Compact form: each shift runs until the next one starts.
      ...(includeShiftSpectrum ? { endUtc: isoMinuteUtc(w.end) } : {}),
      sunKey: w.sun.key,
      earthKey: w.earth.key,
      ...(includeShiftSpectrum ? { spectrum: w.sun.spectrum } : {})
    }))
  };
}
