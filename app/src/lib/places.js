/**
 * Place search & historical timezone resolver.
 * Uses `/api/v1/places` when available, with an instant offline fallback of
 * ~44 major world cities resolved via `@natal/contract`'s `utcOffsetFor`.
 */

import { utcOffsetFor, wallTimeStatus } from '@natal/contract';

export const FALLBACK_CITIES = Object.freeze([
  { label: 'New York, United States', lat: 40.7128, lon: -74.006, iana: 'America/New_York' },
  { label: 'Los Angeles, United States', lat: 34.0522, lon: -118.2437, iana: 'America/Los_Angeles' },
  { label: 'Chicago, United States', lat: 41.8781, lon: -87.6298, iana: 'America/Chicago' },
  { label: 'Denver, Colorado, United States', lat: 39.7392, lon: -104.9903, iana: 'America/Denver' },
  { label: 'Boulder, Colorado, United States', lat: 40.015, lon: -105.2705, iana: 'America/Denver' },
  { label: 'Fort Collins, Colorado, United States', lat: 40.5853, lon: -105.0844, iana: 'America/Denver' },
  { label: 'Colorado Springs, Colorado, United States', lat: 38.8339, lon: -104.8214, iana: 'America/Denver' },
  { label: 'Santa Fe, New Mexico, United States', lat: 35.687, lon: -105.9378, iana: 'America/Denver' },
  { label: 'Sedona, Arizona, United States', lat: 34.8697, lon: -111.761, iana: 'America/Phoenix' },
  { label: 'Bozeman, Montana, United States', lat: 45.677, lon: -111.0429, iana: 'America/Denver' },
  { label: 'Asheville, North Carolina, United States', lat: 35.5951, lon: -82.5515, iana: 'America/New_York' },
  { label: 'Burlington, Vermont, United States', lat: 44.4759, lon: -73.2121, iana: 'America/New_York' },
  { label: 'Cambridge, Massachusetts, United States', lat: 42.3736, lon: -71.1097, iana: 'America/New_York' },
  { label: 'Portland, Oregon, United States', lat: 45.5152, lon: -122.6784, iana: 'America/Los_Angeles' },
  { label: 'Portland, Maine, United States', lat: 43.6591, lon: -70.2568, iana: 'America/New_York' },
  { label: 'Paris, Texas, United States', lat: 33.6609, lon: -95.5555, iana: 'America/Chicago' },
  { label: 'San Francisco, California, United States', lat: 37.7749, lon: -122.4194, iana: 'America/Los_Angeles' },
  { label: 'Seattle, Washington, United States', lat: 47.6062, lon: -122.3321, iana: 'America/Los_Angeles' },
  { label: 'Austin, Texas, United States', lat: 30.2672, lon: -97.7431, iana: 'America/Chicago' },
  { label: 'Miami, Florida, United States', lat: 25.7617, lon: -80.1918, iana: 'America/New_York' },
  { label: 'Honolulu, Hawaii, United States', lat: 21.3069, lon: -157.8583, iana: 'Pacific/Honolulu' },
  { label: 'Anchorage, Alaska, United States', lat: 61.2181, lon: -149.9003, iana: 'America/Anchorage' },
  { label: 'Toronto, Ontario, Canada', lat: 43.6532, lon: -79.3832, iana: 'America/Toronto' },
  { label: 'London, Ontario, Canada', lat: 42.9849, lon: -81.2453, iana: 'America/Toronto' },
  { label: 'Hamilton, Ontario, Canada', lat: 43.2557, lon: -79.8711, iana: 'America/Toronto' },
  { label: 'Kingston, Ontario, Canada', lat: 44.2312, lon: -76.486, iana: 'America/Toronto' },
  { label: 'Vancouver, British Columbia, Canada', lat: 49.2827, lon: -123.1207, iana: 'America/Vancouver' },
  { label: 'Victoria, British Columbia, Canada', lat: 48.4284, lon: -123.3656, iana: 'America/Vancouver' },
  { label: 'Mexico City, Mexico', lat: 19.4326, lon: -99.1332, iana: 'America/Mexico_City' },
  { label: 'San Jose, Costa Rica', lat: 9.9281, lon: -84.0907, iana: 'America/Costa_Rica' },
  { label: 'London, United Kingdom', lat: 51.5074, lon: -0.1278, iana: 'Europe/London' },
  { label: 'Paris, France', lat: 48.8566, lon: 2.3522, iana: 'Europe/Paris' },
  { label: 'Berlin, Germany', lat: 52.52, lon: 13.405, iana: 'Europe/Berlin' },
  { label: 'Amsterdam, Netherlands', lat: 52.3676, lon: 4.9041, iana: 'Europe/Amsterdam' },
  { label: 'Madrid, Spain', lat: 40.4168, lon: -3.7038, iana: 'Europe/Madrid' },
  { label: 'Rome, Italy', lat: 41.9028, lon: 12.4964, iana: 'Europe/Rome' },
  { label: 'Lisbon, Portugal', lat: 38.7223, lon: -9.1393, iana: 'Europe/Lisbon' },
  { label: 'Zurich, Switzerland', lat: 47.3769, lon: 8.5417, iana: 'Europe/Zurich' },
  { label: 'Stockholm, Sweden', lat: 59.3293, lon: 18.0686, iana: 'Europe/Stockholm' },
  { label: 'Oslo, Norway', lat: 59.9139, lon: 10.7522, iana: 'Europe/Oslo' },
  { label: 'Tromsø, Norway', lat: 69.6492, lon: 18.9553, iana: 'Europe/Oslo' },
  { label: 'Athens, Greece', lat: 37.9838, lon: 23.7275, iana: 'Europe/Athens' },
  { label: 'Istanbul, Turkey', lat: 41.0082, lon: 28.9784, iana: 'Europe/Istanbul' },
  { label: 'Cairo, Egypt', lat: 30.0444, lon: 31.2357, iana: 'Africa/Cairo' },
  { label: 'Lagos, Nigeria', lat: 6.5244, lon: 3.3792, iana: 'Africa/Lagos' },
  { label: 'Cape Town, South Africa', lat: -33.9249, lon: 18.4241, iana: 'Africa/Johannesburg' },
  { label: 'Nairobi, Kenya', lat: -1.2921, lon: 36.8219, iana: 'Africa/Nairobi' },
  { label: 'Dubai, United Arab Emirates', lat: 25.2048, lon: 55.2708, 'iana': 'Asia/Dubai' },
  { label: 'Mumbai, India', lat: 19.076, lon: 72.8777, iana: 'Asia/Kolkata' },
  { label: 'New Delhi, India', lat: 28.6139, lon: 77.209, iana: 'Asia/Kolkata' },
  { label: 'Bengaluru, India', lat: 12.9716, lon: 77.5946, iana: 'Asia/Kolkata' },
  { label: 'Kathmandu, Nepal', lat: 27.7172, lon: 85.324, iana: 'Asia/Kathmandu' },
  { label: 'Bangkok, Thailand', lat: 13.7563, lon: 100.5018, iana: 'Asia/Bangkok' },
  { label: 'Singapore', lat: 1.3521, lon: 103.8198, iana: 'Asia/Singapore' },
  { label: 'Hong Kong', lat: 22.3193, lon: 114.1694, iana: 'Asia/Hong_Kong' },
  { label: 'Seoul, South Korea', lat: 37.5665, lon: 126.978, iana: 'Asia/Seoul' },
  { label: 'Tokyo, Japan', lat: 35.6762, lon: 139.6503, iana: 'Asia/Tokyo' },
  { label: 'Sydney, Australia', lat: -33.8688, lon: 151.2093, iana: 'Australia/Sydney' },
  { label: 'Melbourne, Australia', lat: -37.8136, lon: 144.9631, iana: 'Australia/Melbourne' },
  { label: 'Auckland, New Zealand', lat: -36.8485, lon: 174.7633, iana: 'Pacific/Auckland' },
  { label: 'São Paulo, Brazil', lat: -23.5505, lon: -46.6333, iana: 'America/Sao_Paulo' },
  { label: 'Buenos Aires, Argentina', lat: -34.6037, lon: -58.3816, iana: 'America/Argentina/Buenos_Aires' },
  { label: 'Ushuaia, Argentina', lat: -54.8019, lon: -68.303, iana: 'America/Argentina/Ushuaia' }
]);

export function resolveOffsetLocal(date, time, iana) {
  if (!iana || !date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return { utcOffset: null, ambiguous: false, wallTimeStatus: 'ok' };
  }
  const hhmm = time && /^\d{2}:\d{2}$/.test(time) ? time : '12:00';
  try {
    const offset = utcOffsetFor(date, hhmm, iana);
    const [hh, mm] = hhmm.split(':').map(Number);
    const status = wallTimeStatus(date, hh * 60 + mm, iana);
    return {
      utcOffset: Number.isFinite(offset) ? offset : null,
      ambiguous: status !== 'ok',
      wallTimeStatus: status
    };
  } catch {
    return { utcOffset: null, ambiguous: false, wallTimeStatus: 'ok' };
  }
}

export function searchLocalCities(query, { date, time } = {}) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return [];
  const hits = FALLBACK_CITIES.filter((c) => c.label.toLowerCase().includes(q)).slice(0, 8);
  return hits.map((c) => {
    const resolved = resolveOffsetLocal(date, time, c.iana);
    return {
      ...c,
      utcOffset: resolved.utcOffset,
      ambiguous: resolved.ambiguous,
      source: 'local'
    };
  });
}

export async function searchPlaces(query, { date, time, signal } = {}) {
  const q = String(query || '').trim();
  if (q.length < 2) return [];
  const local = searchLocalCities(q, { date, time });
  try {
    const params = new URLSearchParams({ q });
    if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) params.set('date', date);
    if (time && /^\d{2}:\d{2}$/.test(time)) params.set('time', time);
    const res = await fetch(`/api/v1/places?${params.toString()}`, {
      signal,
      headers: { accept: 'application/json' }
    });
    if (!res.ok) return local;
    const data = await res.json();
    const remote = Array.isArray(data?.candidates) ? data.candidates : [];
    if (remote.length) return remote;
    return local;
  } catch {
    return local;
  }
}

// ---------- Cities pinned on the Astrocartography map ----------

export const PINNED_CITY_CAP = 12;

function slugify(s) {
  return String(s || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'city';
}

/** Stable, CSS-safe id for a pinned city: name slug + rounded coordinates. */
export function pinnedCityId(c) {
  const lat = Math.round(Number(c.lat) * 100);
  const lon = Math.round(Number(c.lon) * 100);
  return `${slugify(c.name || c.label)}-${lat < 0 ? 's' : 'n'}${Math.abs(lat)}${lon < 0 ? 'w' : 'e'}${Math.abs(lon)}`;
}

/**
 * Add a geocoder hit to a pinned-city list. Returns `{ list, added, existing }`:
 * same label or within 0.05° of a pinned city counts as already pinned; the list caps at PINNED_CITY_CAP.
 */
export function addPinnedCity(list, hit, cap = PINNED_CITY_CAP) {
  const lat = Number(hit?.lat);
  const lon = Number(hit?.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return { list, added: null, existing: null };
  const label = String(hit.label || hit.name || '').trim();
  const existing = list.find((c) =>
    (label && c.label && c.label.toLowerCase() === label.toLowerCase()) ||
    (Math.abs(c.lat - lat) < 0.05 && Math.abs(c.lon - lon) < 0.05));
  if (existing) return { list, added: null, existing };
  if (list.length >= cap) return { list, added: null, existing: null, full: true };
  const name = label.split(',')[0] || 'City';
  const city = { label: label || name, name, lat, lon, iana: hit.iana || null };
  city.id = pinnedCityId(city);
  return { list: [...list, city], added: city, existing: null };
}
