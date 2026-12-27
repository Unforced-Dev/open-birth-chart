# Contributing to Open Birth Chart

Thank you for your interest in contributing to Open Birth Chart. This repository is a published snapshot of
the project behind [openbirthchart.com](https://openbirthchart.com). Issues and pull requests are welcome.

## Getting started

You need Node 22.13 or newer.

```sh
npm ci --ignore-scripts
npm run build
npm test
```

To run the app locally on Cloudflare Workers (with a local SQLite D1 database):

```sh
npx wrangler d1 migrations apply natal-staging --local
npx wrangler dev --local
```

Browser tests need Chromium (`npx playwright-core install chromium`) and a fresh build. Each file in `tests/e2e/`
starts its own local site and runs on its own; some write screenshots to `walkthrough/`, which you can delete:

```sh
npm run e2e:auth
node tests/e2e/app-smoke.mjs
```

Configuration and migration sanity checks:

```sh
npm run test:core
```

## Project structure

- `packages/contract/` — Deterministic calculation contract shared byte-for-byte between the browser,
  the Worker and Node tests. Keep it DOM-free, `fetch`-free and clock-free (callers always pass `now`).
  Inside this package only `engine.js` imports `natalengine`.
- `packages/plates/` — Pure SVG plate renderers (bodygraph, astrology wheels, Gene Keys, Vedic,
  astrocartography). Keep them DOM-free and free of inline `style` attributes.
- `packages/editorial/` — Reference tradition notes (`entries/`), schema validator, style linter and IP-wall
  checks. Run `npm run build:editorial` after editing entries.
- `worker/` — Cloudflare Worker entry point, SSR reference pages, exports (`.json`, `.md`, `.svg`, `.ics`),
  auth, sync and OAuth MCP server.
- `app/` — Frontend SPA built with Vite.
- `migrations/` — Append-only D1 SQLite migrations.

## Conventions

- **Strict CSP / no inline styles:** Do not add inline `style="..."` attributes or `element.style.*`
  mutations in `app/` or `packages/plates/`. Use CSS classes and tokens.
- **Neutrality & IP boundaries:** Every envelope, Markdown export, prompt card, SVG plate and MCP payload
  passes `assertNeutral` / `assertNeutralText`. Gene Keys sphere names, Codon Ring names and Richard Rudd's
  Shadow/Gift/Siddhi keywords appear only as credited labels with a link to `genekeys.com`, never woven into
  prose. Editorial notes in `packages/editorial/entries/` must be original wording and pass
  `packages/editorial/lint.js` (see [packages/editorial/EXEMPLARS.md](packages/editorial/EXEMPLARS.md)).
- **Invented test fixtures only:** Never commit real private birth details (or personal emails/tokens) in
  tests or fixtures. Use invented people such as the fixtures in `packages/contract/fixtures/births.json`.
- **Tests:** Run `npm run build && npm test` before opening a pull request. Add tests for bug fixes and new
  behavior.

## Licensing of contributions

By submitting a pull request, you agree that your contribution is licensed under the license of the files it
changes:

- **Code** (everything outside `packages/editorial/entries/`): [AGPL-3.0-only](LICENSE).
- **Editorial notes** (`packages/editorial/entries/`): [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

See [NOTICE](NOTICE) for full license details and third-party attributions.
