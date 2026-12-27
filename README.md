# Open Birth Chart

One birth, five systems: Western astrology, Human Design, Gene Keys, astrocartography and Vedic astrology,
with timing chapters, 1:1 and group connections, a local-first notebook, private calendar feeds and an
OAuth MCP server for your own AI.

Try it live at **[openbirthchart.com](https://openbirthchart.com)**.

The astronomical and multi-system calculations come from
**[natalengine](https://github.com/Unforced-Dev/natalengine)** (MIT).

## Run locally

Needs Node 22.13 or newer.

```sh
npm ci --ignore-scripts
npm run build
npm test
npx wrangler d1 migrations apply natal-staging --local
npx wrangler dev --local
```

Then open `http://localhost:8787`.

`npm ci --ignore-scripts` avoids native postinstall scripts on platforms where optional packages do not ship
prebuilds.

## Self-host on Cloudflare

Open Birth Chart runs on Cloudflare Workers with D1, KV and Email Sending.

1. Create a D1 database and two KV namespaces (`OAUTH_KV`, `CALC_CACHE`) in your Cloudflare account.
2. In `wrangler.jsonc`, replace `routes`, database and KV ids, `AI_GATEWAY_URL`, `EMAIL_FROM` and
   `SITE_ORIGIN` with yours. Links, sign-in, AI connections and calendars all follow `SITE_ORIGIN`.
3. Set two long random secrets (at least 32 characters, distinct from each other):
   ```sh
   npx wrangler secret put BETTER_AUTH_SECRET --env production
   npx wrangler secret put DIGEST_TOKEN_SECRET --env production
   ```
   Without them, sign-in and email digest links refuse to work.
4. Turn on Email Sending for the domain in `EMAIL_FROM`, or no sign-in email arrives:
   ```sh
   npx wrangler email sending enable your-domain.example
   ```
5. Apply the D1 migrations and deploy:
   ```sh
   npm run build
   npx wrangler d1 migrations apply DB --env production --remote
   npx wrangler deploy --env production
   ```

`wrangler.jsonc` defines two environments: the top level is staging, and `env.production` is
`openbirthchart.com`. `STAGING` marks a test site: it asks search engines not to index it and shows editorial
notes marked `reviewed` as well as `approved`. A production site shows only `approved` notes unless
`SHOW_REVIEWED_NOTES` is `"true"`; every note is `reviewed` today, so keep it on to see them.

`npm run test:core` and a few tests in `npm test` (`tests/production-config.test.js`) check our own site's
configuration, so they fail once you change it.

The AI features (Ask and Deep Readings) call our own Claude gateway, which is not in this repository and needs
a key. Without one, a production site says they are resting and a staging or local site answers with sample
text; everything else works. The keys are the secrets `AI_GATEWAY_KEY_ANON`, `AI_GATEWAY_KEY` and
`AI_GATEWAY_KEY_DEEP`. The request is in `worker/ask.js` and `worker/readings.js`, if you want to point
`AI_GATEWAY_URL` at your own.

Place search can call the [Open-Meteo](https://open-meteo.com) geocoding API (GeoNames, CC BY 4.0), whose
free tier is for non-commercial use.

## Repository layout

- `app/` — browser single-page app (Vite, vanilla JS and CSS)
- `worker/` — Cloudflare Worker (API, SSR reference pages, exports, auth, OAuth MCP server, digest cron)
- `packages/contract/` — pure calculation contract shared by browser, Worker and Node tests
- `packages/plates/` — pure SVG chart and map plate renderers
- `packages/editorial/` — CC BY 4.0 tradition notes, schema, linter and IP-wall checks
- `migrations/` — D1 SQLite migrations
- `tests/` — unit, integration and Playwright end-to-end tests
- `scripts/` — configuration check, editorial coverage report and our production deploy
- `vendor/` — the bundled natalengine package

`natal` in package and Worker names is the project's first name. "OHD" or "Open HD" is
[Open Human Design](https://github.com/Unforced-Dev/open-human-design), the older app this one grew from.

## Contributing

Issues and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for setup, architecture
conventions and testing.

## License

- **Code:** [AGPL-3.0-only](LICENSE), Copyright (C) 2026 Unforced Development.
- **Editorial notes** (`packages/editorial/entries/`): [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
  The notes were drafted and reviewed with AI (Claude) and are marked `reviewed`; each file records how it was made.
  Corrections from people who know a tradition are welcome.
  The JavaScript code in `packages/editorial/*.js` is AGPL-3.0-only.
- **Calculation engine** (`natalengine`, bundled in `vendor/`): MIT, Copyright (c) 2024 unforced.
- **Third-party credits and exceptions** (including Gene Keys terminology, hdkit, Open Human Design, fonts
  and data sources): [NOTICE](NOTICE).

This repository is a published snapshot; day-to-day work happens elsewhere. A pull request is accepted under
the license of the files it changes.
