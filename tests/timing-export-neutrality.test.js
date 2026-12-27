/**
 * Timing export neutrality: a timing export answers on every day. Some Human Design channel names are also Gene Keys words;
 * two of them in the sky at once (2026-12-25: 10-20 Awakening, 17-62 Acceptance) made it a 500.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleExport } from '../worker/exports.js';

const BIRTH = 'd=1990-06-15&t=14:30&tz=-4&lat=40.7128&lon=-74.006&iana=America/New_York';

test('a day with two such channels in the sky still exports, and names them', async () => {
  const res = await handleExport(new Request(`https://openbirthchart.com/timing.md?${BIRTH}&asOf=2026-12-25`), { NOW: '2026-12-25T18:00:00.000Z' });
  const body = await res.text();
  assert.equal(res.status, 200, body.slice(0, 200));
  assert.match(body, /10-20 Awakening .* · 17-62 Acceptance/);
});
