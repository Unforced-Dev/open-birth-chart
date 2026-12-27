/**
 * Astrocartography (Places) Detail Panel Renderer (`app/src/lib/details/places-details.js`).
 *
 * Registers `registerDetailRenderer('places', renderPlacesDetail)` covering:
 * - `line:<planet>-<angle>` (also accepts `line:<planet>.<angle>`)
 * - `crossing:<id>` (Paran / latitude band intersection)
 * - `city:<birth|pinned id|ref:idx>` (natal city, a city pinned on the map, or a nearby world city)
 *
 * Pure DOM builders (zero innerHTML, zero inline styles), offline Natural Earth landmass
 * region lookup, and lazy `@natal/editorial` hydration (`places.<planet>`, `places.angle.<angle>`).
 */

import { ACG_ANGLE_INFO, ACG_PLANET_INFO } from 'natalengine';
import { BODY_NAME, KM_PER_DEG, distanceToLineKm, nearestLinesForPlace } from '@natal/contract';
import {
  summarizeHorizonRegions,
  summarizeMeridianRegions,
  summarizeLatitudeRegions,
  crossingId
} from '@natal/plates/places';
import { registerDetailRenderer } from '../detail-renderers.js';
import {
  dpSection,
  dpText,
  dpKeynote,
  dpCallout,
  dpFacts,
  dpChips,
  dpLink,
  dpTags,
  dpBadge,
  threadSection
} from '../detail-panel.js';
import { FALLBACK_CITIES } from '../places.js';
import { el } from '../dom.js';

function pinnedList(ctx) {
  return (Array.isArray(ctx?.pinnedCities) ? ctx.pinnedCities : [])
    .filter((c) => c && c.id && Number.isFinite(c.lat) && Number.isFinite(c.lon));
}

const ANGLE_META = Object.freeze({
  mc: {
    abbr: 'MC',
    name: 'Midheaven',
    kind: 'Meridian',
    infoKey: 'MC',
    plain: 'Where this planet stood highest overhead at the moment of birth. Locations near this meridian tend to bring its themes into public view, career direction, reputation, and visible work.'
  },
  ic: {
    abbr: 'IC',
    name: 'Imum Coeli',
    kind: 'Meridian',
    infoKey: 'IC',
    plain: 'Where this planet stood directly beneath the Earth at birth. Locations near this meridian emphasize private life, home, family roots, rest, and inner foundations.'
  },
  asc: {
    abbr: 'AC',
    name: 'Ascendant',
    kind: 'Rising horizon',
    infoKey: 'ASC',
    plain: 'Where this planet was rising over the eastern horizon at birth. Locations along this curve heighten personal presence, first impressions, vitality, and direct self-expression.'
  },
  dsc: {
    abbr: 'DC',
    name: 'Descendant',
    kind: 'Setting horizon',
    infoKey: 'DSC',
    plain: 'Where this planet was setting over the western horizon at birth. Locations along this curve tend to express its themes through close relationships, collaborations, and how others meet you.'
  }
});

const PLANET_HANDBOOK = Object.freeze({
  sun: 'Core vitality, clarity of purpose, creative confidence, and being seen for who you are.',
  moon: 'Emotional rhythm, belonging, domestic comfort, memory, and sensitivity to atmosphere.',
  mercury: 'Conversation, learning, trade, writing, curiosity, and fast-moving exchange.',
  venus: 'Ease, aesthetic pleasure, affection, diplomacy, attraction, and social grace.',
  mars: 'Drive, courage, direct action, physical energy, ambition, and friction that spurs movement.',
  jupiter: 'Expansion, generosity, opportunity, broad perspective, study, and welcoming luck.',
  saturn: 'Structure, discipline, slow mastery, commitment, testing, and durable achievement.',
  uranus: 'Change, independence, surprise, originality, and breaking out of stale routines.',
  neptune: 'Imagination, stillness, devotion, artistic sensitivity, and porous boundaries.',
  pluto: 'Depth, intensity, honest reckoning, renewal, and experiences that reshape priorities.'
});

const ANGLES_ORDER = Object.freeze(['mc', 'ic', 'asc', 'dsc']);

function bodyWord(slug) {
  return BODY_NAME[slug] || (slug ? slug.charAt(0).toUpperCase() + slug.slice(1) : '');
}

function planetGlyph(slug) {
  const sym = ACG_PLANET_INFO?.[slug]?.symbol;
  return sym ? `${sym}\uFE0E` : '';
}

function formatLon(lon) {
  if (!Number.isFinite(lon)) return '—';
  const norm = ((lon + 540) % 360) - 180;
  return `${Math.abs(norm).toFixed(1)}° ${norm >= 0 ? 'E' : 'W'}`;
}

function formatLat(lat) {
  if (!Number.isFinite(lat)) return '—';
  return `${Math.abs(lat).toFixed(1)}° ${lat >= 0 ? 'N' : 'S'}`;
}

function lineDistanceKmRounded(fact, geoLine, lat, lon) {
  const km = distanceToLineKm(fact, geoLine, lat, lon);
  return Number.isFinite(km) ? Math.round(km) : Infinity;
}

function parseLineId(rawId) {
  const s = String(rawId || '').trim().toLowerCase();
  const match = /^([a-z]+)[.-](mc|ic|asc|dsc)$/.exec(s);
  if (!match) return null;
  return { planet: match[1], angle: match[2] };
}

function nearbyLinesForCoords(chartEnv, lat, lon, maxKm = 300) {
  const facts = (chartEnv?.data?.facts || []).filter((f) => {
    if (!f?.id?.startsWith('natal.places.')) return false;
    const angle = f.id.split('.')[3];
    return Boolean(ANGLE_META[angle]);
  });
  const { within, nearest } = nearestLinesForPlace(
    lat,
    lon,
    chartEnv?.data?.geometry?.lines || [],
    {
      facts,
      maxKm,
      limit: 6,
      formatLabel: (planet, angle) => `${bodyWord(planet)} ${ANGLE_META[angle].abbr}`
    }
  );
  return { within, nearest };
}

function nearbyCitiesForLine(fact, geoLine, chartEnv, pinnedCities) {
  const out = [];
  const seenLabels = new Set();

  const birth = chartEnv?.subject?.birth;
  if (birth && Number.isFinite(birth.lat) && Number.isFinite(birth.lon)) {
    const km = lineDistanceKmRounded(fact, geoLine, birth.lat, birth.lon);
    if (Number.isFinite(km) && km <= 600) {
      const name = birth.place || 'Birth place';
      seenLabels.add(name.split(',')[0].toLowerCase());
      out.push({ id: 'birth', label: `${name.split(',')[0]} (Birth)`, distanceKm: km, active: km <= 300 });
    }
  }
  for (const city of pinnedCities) {
    const km = lineDistanceKmRounded(fact, geoLine, city.lat, city.lon);
    if (Number.isFinite(km) && km <= 600) {
      const short = (city.name || city.label || 'Pinned city').split(',')[0];
      seenLabels.add(short.toLowerCase());
      out.push({ id: city.id, label: `${short} (Pinned)`, distanceKm: km, active: km <= 300 });
    }
  }

  const worldHits = [];
  for (let i = 0; i < FALLBACK_CITIES.length; i++) {
    const c = FALLBACK_CITIES[i];
    const short = c.label.split(',')[0];
    if (seenLabels.has(short.toLowerCase())) continue;
    const km = lineDistanceKmRounded(fact, geoLine, c.lat, c.lon);
    if (Number.isFinite(km) && km <= 500) {
      worldHits.push({ id: `ref:${i}`, label: short, distanceKm: km, active: km <= 250 });
    }
  }
  worldHits.sort((a, b) => a.distanceKm - b.distanceKm);
  return [...out, ...worldHits.slice(0, 6)].sort((a, b) => a.distanceKm - b.distanceKm).slice(0, 7);
}

function findCrossingsForLine(chartEnv, planet, angle) {
  const key = `${planet}.${angle}`;
  const raw = chartEnv?.data?.geometry?.crossings || [];
  const seen = new Set();
  const out = [];
  for (const c of raw) {
    if (!Number.isFinite(c?.lat) || Math.abs(c.lat) > 85) continue;
    if (c.a !== key && c.b !== key) continue;
    const cid = crossingId(c);
    if (seen.has(cid)) continue;
    seen.add(cid);
    const other = c.a === key ? c.b : c.a;
    const [oPlanet, oAngle] = String(other).split('.');
    if (!ANGLE_META[oAngle]) continue;
    out.push({
      id: cid,
      otherLabel: `${bodyWord(oPlanet)} ${ANGLE_META[oAngle].abbr}`,
      lat: c.lat,
      lon: c.lon
    });
  }
  const birthLat = chartEnv?.subject?.birth?.lat;
  out.sort((x, y) => {
    const ref = Number.isFinite(birthLat) ? birthLat : 0;
    return Math.abs(x.lat - ref) - Math.abs(y.lat - ref);
  });
  return out;
}

function findCrossingById(chartEnv, rawId) {
  const raw = chartEnv?.data?.geometry?.crossings || [];
  const want = String(rawId || '').trim().toLowerCase();
  for (const c of raw) {
    if (crossingId(c).toLowerCase() === want) return c;
  }
  // Fallback parser for `a+b+lat` or `a+b`
  const parts = want.split(/[+@]/);
  if (parts.length >= 2) {
    const pair = [parts[0], parts[1]].sort().join('+');
    const targetLat = parts[2] != null ? parseFloat(parts[2]) : null;
    let best = null;
    let bestDiff = Infinity;
    for (const c of raw) {
      const p = [String(c.a).toLowerCase(), String(c.b).toLowerCase()].sort().join('+');
      if (p !== pair) continue;
      const diff = Number.isFinite(targetLat) ? Math.abs(c.lat - targetLat) : 0;
      if (diff < bestDiff) {
        best = c;
        bestDiff = diff;
      }
    }
    return best;
  }
  return null;
}

function renderLineDetail(id, ctx) {
  const parsed = parseLineId(id);
  if (!parsed) return null;
  const { planet, angle } = parsed;
  const meta = ANGLE_META[angle];
  if (!meta) return null;

  const chartEnv = ctx?.chartEnv;
  const factId = `natal.places.${planet}.${angle}`;
  const fact = (chartEnv?.data?.facts || []).find((f) => f.id === factId) || null;
  const geoLine = (chartEnv?.data?.geometry?.lines || []).find((l) => l.id === factId) || null;
  if (!fact && !geoLine) return null;

  const pName = bodyWord(planet);
  const g = planetGlyph(planet);
  const v = fact?.value || {};
  const isMeridian = v.type === 'meridian' || angle === 'mc' || angle === 'ic';
  const regions = isMeridian && Number.isFinite(v.longitude)
    ? summarizeMeridianRegions(v.longitude)
    : summarizeHorizonRegions(geoLine?.points);
  const posText = isMeridian && Number.isFinite(v.longitude) ? formatLon(v.longitude) : regions;
  const birth = chartEnv?.subject?.birth;
  const birthDistKm = (birth && Number.isFinite(birth.lat) && Number.isFinite(birth.lon))
    ? (() => {
        const km = lineDistanceKmRounded(fact, geoLine, birth.lat, birth.lon);
        return Number.isFinite(km) ? km : null;
      })()
    : (Number.isFinite(v.distanceDeg) ? Math.round(v.distanceDeg * KM_PER_DEG) : null);
  const pinned = pinnedList(ctx);

  const tags = [dpBadge(meta.kind)];
  if (birthDistKm != null && birthDistKm <= 300) {
    tags.push(dpBadge(`${birthDistKm} km from birth`, 'defined'));
  }
  if (fact?.sensitivity === 'timeSensitive') {
    tags.push(dpBadge(chartEnv?.uncertainty?.birthTime?.certainty === 'exact' ? 'Near a boundary' : 'Time-sensitive', 'uncertain'));
  }

  const sections = [];
  sections.push(dpTags(...tags));

  const angleBrief = ACG_ANGLE_INFO?.[meta.infoKey]?.meaning;
  sections.push(dpKeynote(angleBrief ? `${meta.name}: ${angleBrief}` : `${pName} on the ${meta.name}`));
  sections.push(dpText(meta.plain));
  if (PLANET_HANDBOOK[planet]) {
    sections.push(dpText(`${pName} themes: ${PLANET_HANDBOOK[planet]}`));
  }

  if (fact?.sensitivity === 'timeSensitive' || Array.isArray(v.bandDeg)) {
    const bandNote = Array.isArray(v.bandDeg)
      ? `Across your birth-time window, this line sweeps ${Math.abs(v.bandDeg[1] - v.bandDeg[0]).toFixed(1)}° in longitude (shaded band on the map). Planetary lines shift roughly 1° for every 4 minutes of birth time.`
      : 'Planetary lines shift roughly 1° of longitude (~111 km at the equator) for every 4 minutes of birth time, so treat exact city boundaries with care.';
    sections.push(dpCallout(bandNote, { uncertain: true }));
  }

  const factItems = [
    { label: isMeridian ? 'Meridian' : 'Line type', value: isMeridian ? posText : 'Rising / setting horizon', tabular: isMeridian },
    { label: 'Regions crossed', value: regions }
  ];
  if (birthDistKm != null) {
    factItems.push({
      label: 'From birth place',
      value: `${birthDistKm.toLocaleString()} km`,
      tabular: true,
      detail: chartEnv?.subject?.birth?.lat != null ? 'city:birth' : null
    });
  }
  // The three nearest pinned cities, so a full map (up to 12) doesn't turn into a wall of facts.
  const pinnedNear = pinned
    .map((city) => ({ city, km: lineDistanceKmRounded(fact, geoLine, city.lat, city.lon) }))
    .filter((p) => Number.isFinite(p.km))
    .sort((x, y) => x.km - y.km)
    .slice(0, 3);
  for (const { city, km } of pinnedNear) {
    factItems.push({
      label: `From ${(city.name || city.label || 'pinned city').split(',')[0]}`,
      value: `${km.toLocaleString()} km`,
      tabular: true,
      detail: `city:${city.id}`
    });
  }
  sections.push(dpFacts(factItems));

  const nearbyCities = nearbyCitiesForLine(fact, geoLine, chartEnv, pinned);
  if (nearbyCities.length) {
    sections.push(
      dpSection('Cities on or near this line',
        dpChips(...nearbyCities.map((c) => dpLink('city', c.id, c.label, {
          sub: `${c.distanceKm.toLocaleString()} km`,
          active: c.active
        })))
      )
    );
  }

  const crossings = findCrossingsForLine(chartEnv, planet, angle);
  if (crossings.length) {
    sections.push(
      dpSection(`Line crossings / Parans (${crossings.length})`,
        dpChips(...crossings.slice(0, 8).map((c) => dpLink('crossing', c.id, c.otherLabel, {
          sub: formatLat(c.lat)
        })))
      )
    );
  }

  const siblings = ANGLES_ORDER.filter((a) => a !== angle).map((a) =>
    dpLink('line', `${planet}-${a}`, `${pName} ${ANGLE_META[a].abbr}`, { sub: ANGLE_META[a].name })
  );
  sections.push(dpSection(`Other ${pName} lines`, dpChips(...siblings)));
  sections.push(threadSection(ctx?.thread?.({ scope: 'places', kind: 'line', id: `${planet}-${angle}` })));

  return {
    label: `Astrocartography · ${meta.abbr}`,
    title: `${g ? `${g} ` : ''}${pName} ${meta.name} (${meta.abbr})`,
    pin: { kind: 'line', id: `${planet}-${angle}`, factId, planet, angle },
    editorialIds: [`places.${planet}`, `places.angle.${angle}`],
    sections
  };
}

function renderCrossingDetail(id, ctx) {
  const chartEnv = ctx?.chartEnv;
  const c = findCrossingById(chartEnv, id);
  if (!c) return null;

  const [aPlanet, aAngle] = String(c.a).split('.');
  const [bPlanet, bAngle] = String(c.b).split('.');
  const aMeta = ANGLE_META[aAngle];
  const bMeta = ANGLE_META[bAngle];
  if (!aMeta || !bMeta) return null;

  const aLabel = `${bodyWord(aPlanet)} ${aMeta.abbr}`;
  const bLabel = `${bodyWord(bPlanet)} ${bMeta.abbr}`;
  const cid = crossingId(c);
  const latRegions = summarizeLatitudeRegions(c.lat, { maxRegions: 4 });

  const sections = [
    dpTags(dpBadge('Paran · Latitude band'), dpBadge(formatLat(c.lat), 'defined')),
    dpKeynote(`At ${formatLat(c.lat)}, ${aLabel} and ${bLabel} were simultaneously angular at birth.`),
    dpText('In astrocartography, a line crossing (paran) resonates across its entire latitude band — not only at the single intersection point — blending both planets wherever you travel near this parallel.'),
    dpFacts([
      { label: 'Latitude band', value: formatLat(c.lat), tabular: true },
      ...(Number.isFinite(c.lon) ? [{ label: 'Intersection lon', value: formatLon(c.lon), tabular: true }] : []),
      { label: 'Regions along latitude', value: latRegions }
    ]),
    dpSection('Intersecting planetary lines',
      dpChips(
        dpLink('line', `${aPlanet}-${aAngle}`, aLabel, { sub: aMeta.name, active: true }),
        dpLink('line', `${bPlanet}-${bAngle}`, bLabel, { sub: bMeta.name, active: true })
      )
    )
  ];

  // Cities along this latitude band (within ±2.5° latitude)
  const bandCities = [];
  const seen = new Set();
  const birth = chartEnv?.subject?.birth;
  if (birth && Number.isFinite(birth.lat) && Math.abs(birth.lat - c.lat) <= 2.5) {
    const short = (birth.place || 'Birth place').split(',')[0];
    seen.add(short.toLowerCase());
    bandCities.push({ id: 'birth', label: `${short} (Birth)`, diff: Math.abs(birth.lat - c.lat), lat: birth.lat });
  }
  for (const city of pinnedList(ctx)) {
    if (Math.abs(city.lat - c.lat) > 2.5) continue;
    const short = (city.name || city.label || 'Pinned city').split(',')[0];
    seen.add(short.toLowerCase());
    bandCities.push({ id: city.id, label: `${short} (Pinned)`, diff: Math.abs(city.lat - c.lat), lat: city.lat });
  }
  for (let i = 0; i < FALLBACK_CITIES.length; i++) {
    const city = FALLBACK_CITIES[i];
    const short = city.label.split(',')[0];
    if (seen.has(short.toLowerCase())) continue;
    const diff = Math.abs(city.lat - c.lat);
    if (diff <= 2.5) {
      bandCities.push({ id: `ref:${i}`, label: short, diff, lat: city.lat });
    }
  }
  bandCities.sort((x, y) => x.diff - y.diff);
  if (bandCities.length) {
    sections.push(
      dpSection('Cities along this latitude band',
        dpChips(...bandCities.slice(0, 7).map((city) => dpLink('city', city.id, city.label, {
          sub: formatLat(city.lat),
          active: city.diff <= 1.0
        })))
      )
    );
  }

  return {
    label: 'Line Crossing · Paran',
    title: `${aLabel} × ${bLabel}`,
    pin: { kind: 'crossing', id: cid, a: c.a, b: c.b, lat: c.lat, lon: c.lon },
    editorialIds: [`places.${aPlanet}`, `places.${bPlanet}`],
    sections
  };
}

function renderCityDetail(id, ctx) {
  const chartEnv = ctx?.chartEnv;
  let city = null;
  let isBirth = false;
  let label = 'City';

  if (id === 'birth') {
    const b = chartEnv?.subject?.birth;
    if (!b || !Number.isFinite(b.lat) || !Number.isFinite(b.lon)) return null;
    city = { name: b.place || 'Birth place', lat: b.lat, lon: b.lon, iana: b.iana || null };
    isBirth = true;
    label = 'Birth Place';
  } else if (pinnedList(ctx).some((c) => c.id === id)) {
    const c = pinnedList(ctx).find((p) => p.id === id);
    city = { name: c.label || c.name || 'Pinned city', lat: c.lat, lon: c.lon, iana: c.iana || null, pinned: true, short: c.name };
    label = 'Pinned City';
  } else if (String(id).startsWith('ref:')) {
    const idx = Number(String(id).slice(4));
    const ref = Number.isInteger(idx) ? FALLBACK_CITIES[idx] : null;
    if (!ref) return null;
    city = { name: ref.label, lat: ref.lat, lon: ref.lon, iana: ref.iana || null };
    label = 'World City';
  } else {
    return null;
  }

  const { within, nearest } = nearbyLinesForCoords(chartEnv, city.lat, city.lon, 300);
  const shown = within.length ? within : nearest;

  const badges = [];
  if (isBirth) badges.push(dpBadge('Natal birth place', 'defined'));
  else if (city.pinned) badges.push(dpBadge('Pinned on map', 'defined'));
  if (within.length) badges.push(dpBadge(`${within.length} line${within.length === 1 ? '' : 's'} within 300 km`));

  const sections = [];
  if (badges.length) sections.push(dpTags(...badges));

  sections.push(dpFacts([
    { label: 'Latitude', value: formatLat(city.lat), tabular: true },
    { label: 'Longitude', value: formatLon(city.lon), tabular: true },
    ...(city.iana ? [{ label: 'Timezone', value: city.iana }] : [])
  ]));

  if (isBirth) {
    sections.push(dpCallout('Your natal birth place marks the starting reference point from which every planetary horizon and meridian line radiates outward.', { active: true }));
  }

  if (shown.length) {
    const heading = within.length
      ? `Planetary lines within 300 km (${within.length})`
      : 'Nearest planetary lines (none within 300 km)';
    sections.push(
      dpSection(heading,
        dpChips(...shown.map((item) => dpLink('line', `${item.planet}-${item.angle}`, item.label, {
          sub: `${item.distanceKm.toLocaleString()} km`,
          active: item.distanceKm <= 300
        })))
      )
    );
  }

  // Nearby latitude crossings (Parans within ±2° of city's latitude)
  const rawCrossings = chartEnv?.data?.geometry?.crossings || [];
  const seen = new Set();
  const nearCrossings = [];
  for (const c of rawCrossings) {
    if (!Number.isFinite(c?.lat) || Math.abs(c.lat - city.lat) > 2.0) continue;
    const cid = crossingId(c);
    if (seen.has(cid)) continue;
    seen.add(cid);
    const [ab, aa] = String(c.a).split('.');
    const [bb, ba] = String(c.b).split('.');
    if (!ANGLE_META[aa] || !ANGLE_META[ba]) continue;
    nearCrossings.push({
      id: cid,
      label: `${bodyWord(ab)} ${ANGLE_META[aa].abbr} × ${bodyWord(bb)} ${ANGLE_META[ba].abbr}`,
      diff: Math.abs(c.lat - city.lat),
      lat: c.lat
    });
  }
  nearCrossings.sort((x, y) => x.diff - y.diff);
  if (nearCrossings.length) {
    sections.push(
      dpSection('Latitude crossings (Parans) near this parallel',
        dpChips(...nearCrossings.slice(0, 6).map((c) => dpLink('crossing', c.id, c.label, {
          sub: formatLat(c.lat)
        })))
      )
    );
  }

  if (city.pinned && typeof ctx?.removeCity === 'function') {
    sections.push(el('div', { className: 'dp-actions' },
      el('button', {
        type: 'button',
        className: 'btn btn-ghost btn-sm',
        dataset: { action: 'remove-city' },
        'aria-label': `Remove ${city.short || city.name} from map`,
        onClick: () => ctx.removeCity(id)
      }, 'Remove from map')
    ));
  }

  return {
    label,
    title: city.name,
    pin: { kind: 'city', id, lat: city.lat, lon: city.lon },
    sections
  };
}

export function renderPlacesDetail(kind, id, ctx) {
  if (!ctx?.chartEnv) return null;
  if (kind === 'line') return renderLineDetail(id, ctx);
  if (kind === 'crossing') return renderCrossingDetail(id, ctx);
  if (kind === 'city') return renderCityDetail(id, ctx);
  return null;
}

registerDetailRenderer('places', renderPlacesDetail);
