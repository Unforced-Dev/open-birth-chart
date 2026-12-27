# @natal/contract

The one calculation contract for natal: the browser SPA, the Worker and the Node tests all build the
same envelope from it, byte for byte. Built on `natalengine@1.8.2`. No DOM, no `fetch`, no clock:
callers pass `now`.

```js
import { buildEnvelope, buildBondEnvelope, renderMarkdown, renderPromptCard,
         decodeShareUrl, encodeShareUrl, entitlementsFor, assertNeutral, timingOn, limits } from '@natal/contract';
import births from '@natal/contract/fixtures/births.json' with { type: 'json' };   // ten test births
```

## Building an envelope

```js
buildEnvelope({
  kind: 'profile' | 'chart' | 'chord' | 'timing',
  person: { date: 'YYYY-MM-DD',
            time: { certainty: 'exact', time: 'HH:MM' } | { certainty: 'approximate', window: { start, end } } | { certainty: 'unknown' },
            iana?, utcOffset?, lat?, lon?, name?, place? },
  now,                      // required: Date | ISO string | ms. Nothing reads the system clock.
  asOf?,                    // 'YYYY-MM-DD', within ±366 days of now (Time Travel)
  detail?: 'summary' | 'standard' | 'full',
  system?,                  // chart: 'hd' | 'gk' | 'tropical' | 'vedic' | 'places'
  body?,                    // chord: 'sun' … 'pluto' | 'northNode'
  scan?,                    // timing: 'full' (default, ±366 days) | 'hero' | { from, to }
  cursor?,                  // timing: page.cursor from the page before
  houseSystem?: 'whole-sign' | 'placidus',
  compare?,                 // ayanamsa id: adds a labelled sidereal comparison to hd and gk charts
  corpus?: { version, entries },   // packages/editorial; `approved` entries, and `reviewed` ones when `corpus.allowReviewed` is set
  neutralNames?, includeBirth?,    // leave out names / every birth detail (links become private)
  origin?
}) → { contract: 'natal.calc/1', kind, id, generatedAt, asOf, provenance, subject, frames,
       uncertainty, data, editorial, links: { human, json, md }, page? }

buildBondEnvelope({ a, b, context?: 'romantic' | 'friend' | 'family' | 'cofounder', now, asOf?, detail?,
                    entitlements?,      // from entitlementsFor(); the overlap timeline needs relationalTimeline
                    includeTiming?, corpus?, neutralNames?, includeBirth?, houseSystem?, origin? })
```

`data` by kind:

| kind | data |
|---|---|
| profile | `systems` {hd, gk, tropical, vedic, places: Fact[]}, `rightNow`, `chapters` (lead first, at most 3), `scan`, `rules` |
| chart | `system`, `facts`, `compare?` {frame, facts}, `geometry?` (full detail) |
| chord | `body`, `tropicalLongitude`, `notations` [{system, fact, note?, also?}], `differs` |
| timing | `asOf`, `range`, `rightNow`, `chapters` (one page), `lead`, `era`, `weather`, `activeCauses`, `natalInsight`, `rules` |
| bond | `context`, `structure` {definition, channels, synastry, geneKeys, vedic}, `snapshot`, `timeline?` {overlaps, total}, `entitlement`, `limits`, `rules` |

- **Fact:** `{ id, layer: 'fact', system, label, value, sensitivity: 'invariant' | 'timeSensitive', alternatives?, stable?, editorialId? }`.
  For an unknown birth time a time-sensitive fact has `value: null` and lists every candidate. Omitted facts
  are absent; `uncertainty.omitted` and `uncertainty.notes` say which and why.
- **Chapter:** `{ id: 'ch:<editorialId>@<start>', kind: 'transit' | 'cycle' | 'period', editorialId, resolved, start, end, peaks,
  datePrecision: 'day' | 'approx' | 'month', dateSpreadDays, phase, score, weight, cause, lenses, related, sensitivity, certain, startOpen? }`.
  `score` is the chapter's own weight × phase and nothing else. `certain` lists the stretches on which every
  birth-time sample agrees the chapter is active; only those are eligible for Right Now.
- **rightNow:** `{ chapterId }` or `{ quietSky: true, next: { chapterId, start } | null, scannedTo, natalInsight }`.
- **uncertainty:** `{ birthTime: { certainty, nominal, window, samples, stepMinutes }, timezone: { iana, utcOffset, source, ambiguous }, counts, omitted, notes, brief }`.
  A Bond has one block per person, and `frames` is a pair too.

## Things to know before you build on it

- **The wall is inside.** Every envelope passes `assertNeutral` before it is returned; a leak throws
  `NeutralityError` (`status: 500`). Run `assertNeutralText(text, { mask: [names…] })` on anything else that leaves.
- **Private means private.** With `includeBirth: false` the envelope, its Markdown and cards carry no date, time,
  window, zone, offset, place, coordinates, Places distances or bands. Derived placements are still there.
- **Do not cache by `id` alone.** The id names the calculation: subject, kind, the options that change what is
  computed, provenance. It is the same at every `detail`, on every page, with or without names and birth details.
  Key a cache on the whole request.
- **Hero scan.** A profile uses the short scan (today to +30 days); `data.scan` says so. A Quiet Sky
  `next: null` means none before `scannedTo`. A chapter id carries its start date, and a short scan can see a later
  start than the full scan (`startOpen: true` marks the case it can detect). Attach notes to ids from the full
  `timing` envelope, and replace hero chapters when the full scan lands.
- **Time Travel.** `timingOn(timing.data, date)` re-reads phase, score, related, Right Now and causes for another
  day without the engine. It empties `weather` and drops an `era` that no longer holds; for those, build a fresh
  envelope with that `asOf`.
- **Speed (Node, CPU):** hero profile 11–26 ms for an exact time, 44–56 ms approximate, 88–107 ms unknown.
  Full timing is about 125 ms per birth-time sample; a Bond with the full timeline about half a second.
- **Size:** a summary profile is about 1,800–2,100 tokens, standard 5,000–8,200. Cards: chapter ≤ 450,
  chord ≤ 450, plate and bond ≤ 1,100 tokens.
- **Limits and tiers** live in `limits.js` and `entitlementsFor(user, env)` only. Nothing else decides what a tier may do.
- **In this package only `engine.js` imports `natalengine`.** It never passes `labels`. The engine's `calculateVedic` reads the
  clock for `dasha.current`; the contract never copies that field.

## Tests

`npm --workspace=packages/contract test` from the repo root. `tests/runtime-parity.test.js` builds every
fixture in two bare V8 contexts (different fake clocks, different time zones) and in Node and compares the bytes.
