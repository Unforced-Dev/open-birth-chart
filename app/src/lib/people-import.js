/**
 * Pure CSV / JSON parser for importing saved people on `/people`.
 *
 * Accepts:
 * - JSON array of person objects (or `{ people: [...] }`) supporting fields like
 *   `name`, `date`/`birthDate`/`birth_date`, `time`/`birthTime`/`birth_time`, `place`/`city`/`location`,
 *   `lat`, `lon`, `iana`, `utcOffset`, `relationship`.
 * - CSV (with or without a header row) such as:
 *     Name, YYYY-MM-DD, HH:MM, City
 *     Ada, 1990-06-15, 14:30, Boulder, Colorado
 *     Sam, 1992-03-22, unknown, London
 */

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^(\d{1,2}):([0-5]\d)$/;

/** YYYY-MM-DD that is a real calendar day (rejects 1990-02-31), as the contract requires. */
function isRealDate(date) {
  if (!DATE_RE.test(date)) return false;
  const [y, m, d] = date.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

function padTime(raw) {
  const s = String(raw || '').trim();
  const m = TIME_RE.exec(s);
  if (!m) return null;
  const hh = Number(m[1]);
  if (hh < 0 || hh > 23) return null;
  return `${String(hh).padStart(2, '0')}:${m[2]}`;
}

function validIana(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: raw.trim() });
    return raw.trim();
  } catch {
    return null;
  }
}

function normalizeRelationship(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (['self', 'me'].includes(s)) return 'self';
  if (['romantic', 'partner', 'spouse'].includes(s)) return 'romantic';
  if (['friend', 'friends'].includes(s)) return 'friend';
  if (['family', 'parent', 'sibling', 'child'].includes(s)) return 'family';
  if (['cofounder', 'co-founder', 'colleague', 'team', 'work'].includes(s)) return 'cofounder';
  return '';
}

function normalizeNotes(raw) {
  return typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : null;
}

function unparsedTimeWarning(rawLabel) {
  return `Unparsed time "${rawLabel}" — imported as Time unknown; set an approximate window if known`;
}

function normalizeTimeWithWarning(rawTime, rawCertainty, rawWindow) {
  if (rawTime && typeof rawTime === 'object' && rawTime.certainty) {
    if (rawTime.certainty === 'exact' && padTime(rawTime.time)) {
      return { time: { certainty: 'exact', time: padTime(rawTime.time) }, warning: null };
    }
    if (rawTime.certainty === 'approximate') {
      // Never invent a window: an unreadable end makes the time unknown.
      const start = padTime(rawTime.window?.start);
      const end = padTime(rawTime.window?.end);
      if (start && end) return { time: { certainty: 'approximate', window: { start, end } }, warning: null };
      const rawSpan = [rawTime.window?.start, rawTime.window?.end].filter(Boolean).join('–');
      return {
        time: { certainty: 'unknown' },
        warning: rawSpan ? unparsedTimeWarning(rawSpan) : null
      };
    }
    return { time: { certainty: 'unknown' }, warning: null };
  }
  const rawStr = String(rawTime ?? '').trim();
  const s = rawStr.toLowerCase();
  if (!s || s === 'unknown' || s === 'none' || s === '-' || s === 'n/a' || s === '?' || rawCertainty === 'unknown') {
    const warn = s && !['unknown', 'none', '-', 'n/a', '?'].includes(s) ? unparsedTimeWarning(rawStr) : null;
    return { time: { certainty: 'unknown' }, warning: warn };
  }
  const rangeMatch = /^(\d{1,2}:[0-5]\d)\s*[-–]\s*(\d{1,2}:[0-5]\d)$/.exec(s);
  if (rangeMatch) {
    const start = padTime(rangeMatch[1]);
    const end = padTime(rangeMatch[2]);
    if (start && end) return { time: { certainty: 'approximate', window: { start, end } }, warning: null };
  }
  if (rawWindow?.start && rawWindow?.end) {
    const start = padTime(rawWindow.start);
    const end = padTime(rawWindow.end);
    if (start && end) return { time: { certainty: 'approximate', window: { start, end } }, warning: null };
  }
  const exact = padTime(s);
  if (exact) return { time: { certainty: 'exact', time: exact }, warning: null };
  return { time: { certainty: 'unknown' }, warning: unparsedTimeWarning(rawStr) };
}

/** RFC 4180-friendly CSV line splitter handling quoted commas. */
function splitCsvLine(line) {
  const cells = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

function normalizeJsonRow(obj, idx) {
  if (!obj || typeof obj !== 'object') {
    return { ok: false, rowNumber: idx + 1, error: 'Row is not an object.' };
  }
  const name = String(obj.name || obj.label || obj.fullName || '').trim();
  const date = String(obj.date || obj.birthDate || obj.birth_date || obj.dob || '').trim();
  if (!name) return { ok: false, rowNumber: idx + 1, error: 'Missing name.' };
  if (!isRealDate(date)) return { ok: false, rowNumber: idx + 1, error: `Invalid date "${date}" (expected YYYY-MM-DD).` };

  const { time, warning: timeWarning } = normalizeTimeWithWarning(
    obj.time ?? obj.birthTime ?? obj.birth_time,
    obj.timeCertainty || obj.certainty,
    obj.timeWindow || obj.window
  );
  const place = String(obj.place || obj.city || obj.location || obj.birthPlace || '').trim() || null;
  const lat = Number.isFinite(Number(obj.lat)) && obj.lat !== '' && obj.lat != null ? Number(obj.lat) : null;
  const lon = Number.isFinite(Number(obj.lon)) && obj.lon !== '' && obj.lon != null ? Number(obj.lon) : null;
  const iana = validIana(obj.iana);
  const rawOffset = obj.utcOffset !== '' && obj.utcOffset != null ? Number(obj.utcOffset) : NaN;
  const utcOffset = Number.isFinite(rawOffset) && rawOffset >= -12 && rawOffset <= 14 ? rawOffset : null;
  const hasCoords = lat != null && lon != null && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
  const hasZone = iana != null || utcOffset != null;
  const relationship = normalizeRelationship(obj.relationship ?? obj.category);
  const rawAiAccess = typeof obj.aiAccess === 'boolean'
    ? obj.aiAccess
    : (typeof obj.ai_access === 'boolean' ? obj.ai_access : undefined);
  const rawIsSelf = typeof obj.isSelf === 'boolean'
    ? obj.isSelf
    : (typeof obj.is_self === 'boolean' ? obj.is_self : undefined);
  const notes = normalizeNotes(obj.notes);

  return {
    ok: true,
    rowNumber: idx + 1,
    person: {
      name,
      date,
      time,
      place,
      lat: hasCoords ? lat : null,
      lon: hasCoords ? lon : null,
      iana,
      utcOffset,
      relationship,
      ...(rawAiAccess !== undefined ? { aiAccess: rawAiAccess } : {}),
      ...(rawIsSelf !== undefined ? { isSelf: rawIsSelf } : {}),
      notes
    },
    ...(timeWarning ? { timeWarning } : {}),
    // Coordinates without a time zone would compute at UTC: resolve the place name instead.
    placeStatus: hasCoords && hasZone ? 'resolved' : (place ? 'pending' : (hasCoords ? 'unresolved' : 'none'))
  };
}

/**
 * Parse raw CSV or JSON text into structured preview rows.
 * Returns `{ format: 'json'|'csv', rows: Array<{ ok, rowNumber, person?, error?, placeStatus? }> }`.
 */
export function parsePeopleImport(rawText) {
  const text = String(rawText || '').trim();
  if (!text) return { format: 'csv', rows: [] };

  // JSON array or `{ people: [...] }`
  if (text.startsWith('[') || text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text);
      const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.people) ? parsed.people : null);
      if (!list) {
        return { format: 'json', rows: [{ ok: false, rowNumber: 1, error: 'JSON must be an array of people or { "people": [...] }.' }] };
      }
      return {
        format: 'json',
        rows: list.map((item, idx) => normalizeJsonRow(item, idx))
      };
    } catch (err) {
      return { format: 'json', rows: [{ ok: false, rowNumber: 1, error: `Invalid JSON: ${err.message}` }] };
    }
  }

  // CSV lines
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return { format: 'csv', rows: [] };

  const firstCells = splitCsvLine(lines[0]).map((c) => c.toLowerCase());
  const looksLikeHeader = firstCells.some((c) => ['name', 'date', 'birthdate', 'birth_date', 'dob'].includes(c))
    && !DATE_RE.test(firstCells[1] || '');

  let colMap = { name: 0, date: 1, time: 2, place: 3, relationship: -1, notes: -1 };
  let startIdx = 0;

  if (looksLikeHeader) {
    startIdx = 1;
    colMap = {
      name: firstCells.findIndex((c) => ['name', 'person', 'fullname'].includes(c)),
      date: firstCells.findIndex((c) => ['date', 'birthdate', 'birth_date', 'dob'].includes(c)),
      time: firstCells.findIndex((c) => ['time', 'birthtime', 'birth_time'].includes(c)),
      place: firstCells.findIndex((c) => ['place', 'city', 'location', 'birthplace'].includes(c)),
      relationship: firstCells.findIndex((c) => ['relationship', 'relation', 'role', 'category'].includes(c)),
      notes: firstCells.findIndex((c) => ['notes', 'note'].includes(c))
    };
  }

  const rows = [];
  for (let i = startIdx; i < lines.length; i++) {
    const cells = splitCsvLine(lines[i]);
    const name = colMap.name >= 0 ? (cells[colMap.name] || '').trim() : '';
    const date = colMap.date >= 0 ? (cells[colMap.date] || '').trim() : '';
    const rawTime = colMap.time >= 0 ? (cells[colMap.time] || '').trim() : '';
    // For unheadered rows like `Ada, 1990-06-15, 14:30, Boulder, Colorado`, join extra trailing cells into place!
    let place = '';
    // Same when a headered file's place is its last column: `Ada,1990-06-15,14:30,Portland, Maine`.
    const lastCol = firstCells.length - 1;
    if (!looksLikeHeader && cells.length > 4) {
      place = cells.slice(3).filter(Boolean).join(', ').trim();
    } else if (colMap.place >= 0 && colMap.place === lastCol && cells.length > lastCol + 1) {
      place = cells.slice(colMap.place).filter(Boolean).join(', ').trim();
    } else if (colMap.place >= 0) {
      place = (cells[colMap.place] || '').trim();
    }
    const relationship = colMap.relationship >= 0 ? normalizeRelationship(cells[colMap.relationship]) : '';
    const notes = colMap.notes >= 0 ? normalizeNotes(cells[colMap.notes]) : null;

    if (!name) {
      rows.push({ ok: false, rowNumber: i + 1, error: 'Missing name.' });
      continue;
    }
    if (!isRealDate(date)) {
      rows.push({ ok: false, rowNumber: i + 1, error: `Invalid date "${date}" (expected YYYY-MM-DD).` });
      continue;
    }
    const { time, warning: timeWarning } = normalizeTimeWithWarning(rawTime);
    rows.push({
      ok: true,
      rowNumber: i + 1,
      person: {
        name,
        date,
        time,
        place: place || null,
        lat: null,
        lon: null,
        iana: null,
        utcOffset: null,
        relationship,
        notes
      },
      ...(timeWarning ? { timeWarning } : {}),
      placeStatus: place ? 'pending' : 'none'
    });
  }

  return { format: 'csv', rows };
}

/**
 * Rows from a `/people#import=…` link (openhumandesign.com's "Bring your people"). Anyone can write such a
 * link, so it brings birth details only: never AI access, Me, a relationship, or notes an AI would read.
 */
export function parsePeopleHandoff(json) {
  let people = null;
  try { people = JSON.parse(json)?.people; } catch { /* cut off on the way */ }
  if (!Array.isArray(people) || !people.length) {
    return [{ ok: false, rowNumber: 1, error: 'This link is incomplete. Go back and try again, or use the file instead.' }];
  }
  return people.map(normalizeJsonRow).map((row) => {
    if (!row.ok) return row;
    const { name, date, time, place, lat, lon, iana, utcOffset } = row.person;
    return { ...row, person: { name, date, time, place, lat, lon, iana, utcOffset } };
  });
}

/** Normalized `name + date` key used to detect duplicate people on import. */
export function duplicateKey(person) {
  const normName = String(person?.name || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const normDate = String(person?.date || '').trim();
  if (!normName || !normDate) return '';
  return `${normName}|${normDate}`;
}

/**
 * Mark parsed import rows that collide by `normalize(name) + date` against existing saved
 * people or earlier rows inside the same import batch. Mutates nothing; returns new row objects
 * with `duplicate` (`'existing' | 'batch' | null`) and default `include` (`!duplicate`).
 */
export function annotateImportDuplicates(rows, existingPeople = []) {
  const existingKeys = new Set();
  for (const p of Array.isArray(existingPeople) ? existingPeople : []) {
    if (!p || p.deletedAt) continue;
    const k = duplicateKey(p);
    if (k) existingKeys.add(k);
  }
  const seenInBatch = new Set();
  return (Array.isArray(rows) ? rows : []).map((row) => {
    if (!row?.ok || !row.person) return row;
    const k = duplicateKey(row.person);
    let duplicate = null;
    if (k) {
      if (existingKeys.has(k)) duplicate = 'existing';
      else if (seenInBatch.has(k)) duplicate = 'batch';
      seenInBatch.add(k);
    }
    return {
      ...row,
      duplicate,
      include: row.include !== undefined ? Boolean(row.include) : !duplicate
    };
  });
}

/**
 * Serialize saved people into the lossless JSON backup schema that round-trips through
 * `parsePeopleImport()`.
 */
export function serializePeopleBackup(people, exportedAt = new Date().toISOString()) {
  return {
    version: 1,
    exportedAt,
    people: (Array.isArray(people) ? people : [])
      .filter((p) => p && !p.deletedAt)
      .map((p) => ({
        name: p.name || 'Unnamed',
        date: p.date,
        time: p.time || { certainty: 'unknown' },
        place: p.place ?? null,
        lat: typeof p.lat === 'number' && Number.isFinite(p.lat) ? p.lat : null,
        lon: typeof p.lon === 'number' && Number.isFinite(p.lon) ? p.lon : null,
        iana: p.iana ?? null,
        utcOffset: typeof p.utcOffset === 'number' && Number.isFinite(p.utcOffset) ? p.utcOffset : null,
        category: p.relationship ?? p.category ?? null,
        aiAccess: Boolean(p.aiAccess),
        isSelf: Boolean(p.isSelf),
        notes: normalizeNotes(p.notes)
      }))
  };
}
