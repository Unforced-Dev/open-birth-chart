// Shared test helpers: the ten fixture births and a stand-in corpus.
import { readFileSync } from 'node:fs';
import { buildEnvelope, buildBondEnvelope, SYSTEMS } from '../../index.js';

export const BIRTHS = JSON.parse(readFileSync(new URL('../../fixtures/births.json', import.meta.url), 'utf8')).births;
export const byId = (id) => BIRTHS.find((b) => b.id === id);
export const tagged = (tag) => BIRTHS.filter((b) => b.tags.includes(tag));

/** A corpus in which every id has an approved entry (packages/editorial owns the real one). */
export const CORPUS = {
  version: 'editorial@test.0',
  entries: new Proxy({}, {
    get: (_, id) => (typeof id !== 'string' ? undefined : {
      id, status: 'approved', tradition: id.startsWith('dasha') || id.startsWith('antardasha') ? 'vedic' : 'western',
      headline: `Headline for ${id}`, tension: `What ${id} tends to feel like. What it asks.`, question: `What would you write about ${id}?`,
      byContext: { family: `Family question for ${id}?`, cofounder: `Work question for ${id}?` }, license: 'CC-BY-4.0'
    })
  })
};

const cache = new Map();
/** Build (and cache) an envelope for a fixture. `o` are buildEnvelope options. */
export function envelope(birth, o = {}) {
  const key = birth.id + JSON.stringify(o);
  if (!cache.has(key)) cache.set(key, buildEnvelope({ kind: 'profile', person: birth.person, now: birth.now, ...o }));
  return cache.get(key);
}
export function bond(a, b, o = {}) {
  const key = `bond:${a.id}:${b.id}` + JSON.stringify(o);
  if (!cache.has(key)) cache.set(key, buildBondEnvelope({ a: a.person, b: b.person, now: a.now, ...o }));
  return cache.get(key);
}
/** Every envelope kind for one fixture: profile, five charts, a chord, timing. */
export function allKinds(birth, o = {}) {
  return [
    envelope(birth, { ...o }),
    ...SYSTEMS.map((system) => envelope(birth, { kind: 'chart', system, ...o })),
    envelope(birth, { kind: 'chord', body: 'moon', ...o }),
    envelope(birth, { kind: 'timing', scan: 'hero', ...o })
  ];
}
/** Every fact object anywhere in an envelope. */
export function factsIn(node, out = []) {
  if (Array.isArray(node)) node.forEach((n) => factsIn(n, out));
  else if (node && typeof node === 'object') {
    if (node.layer === 'fact') out.push(node);
    for (const v of Object.values(node)) factsIn(v, out);
  }
  return out;
}
/** Every key name anywhere in a value. */
export function keysIn(node, out = new Set()) {
  if (Array.isArray(node)) node.forEach((n) => keysIn(n, out));
  else if (node && typeof node === 'object') for (const [k, v] of Object.entries(node)) { out.add(k); keysIn(v, out); }
  return out;
}
