/**
 * Pure, zero-dependency spherical distance helpers for Astrocartography (Places).
 * DOM-free, fetch-free, clock-free — shared identically by the browser SPA
 * (`places-view.js`, `places-details.js`) and the Worker MCP server (`worker/mcp.js`)
 * so UI chips, detail panels, and `check_places` match to 0 km.
 */

export const EARTH_RADIUS_KM = 6371;
const DEG2RAD = Math.PI / 180;
export const KM_PER_DEG = (EARTH_RADIUS_KM * Math.PI) / 180;

function toUnitVector(lat, lon) {
  const phi = lat * DEG2RAD;
  const lam = lon * DEG2RAD;
  const cosPhi = Math.cos(phi);
  return [cosPhi * Math.cos(lam), cosPhi * Math.sin(lam), Math.sin(phi)];
}

function cross(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0]
  ];
}

function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

/**
 * Great-circle Haversine distance in kilometers between two lat/lon points
 * on a sphere of radius `EARTH_RADIUS_KM` (6371 km).
 */
export function haversineKm(lat1, lon1, lat2, lon2) {
  if (!Number.isFinite(lat1) || !Number.isFinite(lon1) || !Number.isFinite(lat2) || !Number.isFinite(lon2)) {
    return Infinity;
  }
  const dLat = (lat2 - lat1) * DEG2RAD;
  const dLon = (lon2 - lon1) * DEG2RAD;
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(lat1 * DEG2RAD) * Math.cos(lat2 * DEG2RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(Math.max(0, a))));
}

/**
 * Great-circle distance in kilometers from `(lat, lon)` to a meridian line at `lineLon`,
 * evaluated at `lat` (exact `haversineKm(lat, lon, lat, lineLon)`).
 */
export function meridianDistanceKm(lat, lon, lineLon) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(lineLon)) {
    return Infinity;
  }
  return haversineKm(lat, lon, lat, lineLon);
}

/**
 * Exact spherical distance in kilometers from point `(lat, lon)` to the minor
 * great-circle arc connecting `(lat1, lon1)` and `(lat2, lon2)`.
 */
function pointToArcKm(lat, lon, lat1, lon1, lat2, lon2) {
  const endMin = Math.min(
    haversineKm(lat, lon, lat1, lon1),
    haversineKm(lat, lon, lat2, lon2)
  );
  const a = toUnitVector(lat1, lon1);
  const b = toUnitVector(lat2, lon2);
  const c = cross(a, b);
  const cn = Math.hypot(c[0], c[1], c[2]);
  if (cn < 1e-12) return endMin;

  const p = toUnitVector(lat, lon);
  const n = [c[0] / cn, c[1] / cn, c[2] / cn];
  const t1 = cross(n, a);
  const t2 = cross(b, n);
  const mid = [a[0] + b[0], a[1] + b[1], a[2] + b[2]];

  if (dot(p, t1) >= 0 && dot(p, t2) >= 0 && dot(p, mid) >= 0) {
    return EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.abs(dot(p, n))));
  }
  return endMin;
}

/**
 * Minimum spherical distance in kilometers from `(lat, lon)` to an astrocartography
 * polyline `points: Array<[lat, lon]>`. Uses exact great-circle point-to-arc projection
 * along continuous segments, however steep (antimeridian-safe; skips only the longitude
 * jumps where the polyline restarts after a gap).
 */
export function minDistanceToCurveKm(lat, lon, points) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Array.isArray(points) || !points.length) {
    return Infinity;
  }
  let minKm = Infinity;
  let prev = null;
  for (let i = 0; i < points.length; i++) {
    const pt = points[i];
    if (!Array.isArray(pt) || pt.length < 2 || !Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) {
      prev = null;
      continue;
    }
    const [pLat, pLon] = pt;
    const d = haversineKm(lat, lon, pLat, pLon);
    if (d < minKm) minKm = d;
    if (prev) {
      const rawDLon = Math.abs(pLon - prev[1]);
      const wrappedDLon = rawDLon > 180 ? 360 - rawDLon : rawDLon;
      // A horizon line is half of a great circle (the planet's horizon), so the arc between
      // two neighbouring samples lies on the line itself, however steep. Near the equator a
      // low-declination line climbs up to ~60° of latitude per degree of longitude, so one 2°
      // step can span well over 45° of latitude: that segment is real and must be measured.
      // Only a jump in longitude (where the polyline restarts after a gap) is not a segment.
      // Unit-vector arcs make the antimeridian (179° → -179°) exact.
      if (wrappedDLon <= 10) {
        const arcKm = pointToArcKm(lat, lon, prev[0], prev[1], pLat, pLon);
        if (arcKm < minKm) minKm = arcKm;
      }
    }
    prev = pt;
  }
  return minKm;
}

/**
 * Spherical distance in kilometers from `(lat, lon)` to a Places line (`fact` + `geoLine`).
 * Returns unrounded km (or `Infinity` when inputs or geometry are unavailable).
 */
export function distanceToLineKm(fact, geoLine, lat, lon) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return Infinity;
  const isMeridian = fact?.value?.type === 'meridian' || geoLine?.type === 'meridian';
  const lineLon = Number.isFinite(fact?.value?.longitude)
    ? fact.value.longitude
    : (Number.isFinite(geoLine?.longitude) ? geoLine.longitude : null);
  if (isMeridian && lineLon != null) {
    return meridianDistanceKm(lat, lon, lineLon);
  }
  const pts = geoLine?.points;
  if (Array.isArray(pts) && pts.length) {
    return minDistanceToCurveKm(lat, lon, pts);
  }
  return Infinity;
}

/**
 * Rank astrocartography lines by spherical distance from `(lat, lon)` with shared
 * rounding and deterministic tie-breaking. Used identically by UI and MCP.
 */
export function nearestLinesForPlace(lat, lon, geoLines = [], opts = {}) {
  const {
    facts = null,
    maxKm = 300,
    limit = 4,
    formatLabel = null
  } = opts;
  const lineList = Array.isArray(geoLines) ? geoLines : [];
  const geoMap = new Map(lineList.map((l) => [l.id, l]));
  const factList = Array.isArray(facts)
    ? facts.filter((f) => f?.id?.startsWith('natal.places.'))
    : lineList
        .filter((l) => l?.id?.startsWith('natal.places.'))
        .map((l) => ({
          id: l.id,
          label: l.label,
          value: { type: l.type, longitude: l.longitude },
          sensitivity: l.sensitivity
        }));

  const scored = [];
  for (const f of factList) {
    if (!f?.id?.startsWith('natal.places.')) continue;
    const [, , planet, angle] = f.id.split('.');
    const g = geoMap.get(f.id);
    const rawKm = distanceToLineKm(f, g, lat, lon);
    if (!Number.isFinite(rawKm)) continue;
    const distanceKm = Math.round(rawKm);
    const distanceDeg = Math.round((rawKm / KM_PER_DEG) * 100) / 100;
    const item = {
      id: f.id,
      planet,
      angle,
      distanceKm,
      distanceDeg,
      ...(f.label ? { lineLabel: f.label } : {}),
      ...(f.sensitivity === 'timeSensitive' ? { timeSensitive: true } : {})
    };
    if (typeof formatLabel === 'function') {
      item.label = formatLabel(planet, angle, f);
    } else if (f.label) {
      item.label = f.label;
    }
    scored.push(item);
  }
  scored.sort((a, b) => a.distanceKm - b.distanceKm || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const within = scored.filter((item) => item.distanceKm <= maxKm);
  const nearest = limit == null ? scored : scored.slice(0, limit);
  return { scored, within, nearest };
}
