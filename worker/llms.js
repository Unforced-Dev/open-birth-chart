/**
 * `/llms.txt` endpoint for Open Birth Chart.
 *
 * Plain Markdown (<= 6,000 chars) describing:
 * - What the site computes (deterministic, open-source engine & ephemeris)
 * - Zero-auth `.json` / `.md` URL shapes with worked examples
 * - Remote MCP endpoint, OAuth discovery URLs (RFC 9728 / 8707), 4 scopes, 14 tools, and 6 resources
 * - Envelope fields to read first (`uncertainty`, `frames`, `data.rules`)
 * - Strict rules for agents (uncertainty, attribution, never double-count,
 *   Gene Keys labels with credit and no book text, zodiac frame safety, reflection not advice)
 * - Editorial corpus license and URL
 */

import { assertNeutralText, ENGINE } from '@natal/contract';
import { SITE, siteDomain, siteOrigin } from './security.js';

const llmsTxt = (origin, domain) => `# ${SITE.name} (${domain})

Computes 5 birth-chart systems (Human Design, Gene Keys structure, Tropical Western astrology, Vedic Jyotish + Vimshottari Dasha, Astrocartography), timing (±366d), and 1:1 Bonds. Deterministic open-source math ([\`${ENGINE}\`](${SITE.engineHome}), VSOP87) in one \`natal.calc/1\` envelope for web, exports and MCP.

## Web Routes

Birth params work on \`/astrology\`, \`/human-design\`, \`/gene-keys\`, \`/astrocartography\` (\`/places\`), \`/vedic\`, \`/all-systems\` (\`/compare\`), \`/chart\`, \`/timing\`, \`/connections\` (\`/bond\`), exposing \`/chart.{json,md}\` via \`Link\`/\`<link rel="alternate">\`. Client-only: \`/team\`, \`/people\`, \`/connect-ai\`.

## Zero-Auth Machine-Readable Exports (.json, .md, .ics)

Add \`.json\`/\`.md\` to \`/chart\`, \`/timing\`, or \`/bond\`. \`?private=1\` strips birth details (ref-only private links omit \`.json/.md\` alternates). Any \`labels\`/\`geneKeysLabels\` param returns 400.

- Profile: \`${origin}/chart.md?d=1990-06-15&t=14:30&tz=-6&lat=40.015&lon=-105.2705&iana=America/Denver&detail=full&interpretations=1\` (each placement + its note; or \`/chart.json\`)
- Timing (±366d): \`${origin}/timing.json?d=1990-06-15&t=14:30&tz=-6&lat=40.015&lon=-105.2705&from=2026-06-01&to=2027-06-01\` (or \`/timing.md\`)
- Calendar: \`GET ${origin}/api/timing.ics?d=1990-06-15&t=14:30&tz=-6&lat=40.015&lon=-105.2705&months=12\` (or \`personId\`; \`months=1..12\`, \`asOf\`, \`houseSystem\`, \`private=1\`). Accounts can also make a private, revocable address
- 1:1 Bond (\`ctx\`: \`romantic|friend|family|cofounder\`): \`${origin}/bond.json?a.d=1990-06-15&a.t=14:30&a.tz=-6&b.d=1992-03-22&b.tu=1&b.tz=0&ctx=friend\` (or \`/bond.md\`)
- Places: \`${origin}/api/v1/places?q=Boulder,+Colorado&date=1990-06-15&time=14:30\`

Flags: \`tc=exact|approx|unknown\`, \`tw=HH:MM-HH:MM\`, \`tu=1\`, \`frame=lahiri|fagan-bradley|true-sidereal-midpoint\`, \`detail=summary|standard|full\`, \`interpretations=0|1\`, \`system=hd|gk|tropical|vedic|places\`, \`neutral=1\`, \`private=1\`.

## Remote MCP Server & OAuth Discovery

- Endpoint: \`${origin}/mcp\` (Streamable HTTP, OAuth 2.1 + PKCE S256; RFC 8707 \`resource\` enforced)
- OAuth metadata: \`${origin}/.well-known/oauth-protected-resource\`, \`/.well-known/oauth-protected-resource/mcp\`, \`/.well-known/oauth-authorization-server\`
- Scopes (4): \`charts:read\`, \`charts:write\`, \`notes:read\`, \`notes:write\` · Allowance: 1,000 chart units/UTC month on every plan
- Tools (14; default \`detail: "summary"\` ≤ 2,000 tok; omitting \`person\` defaults to \`isSelf\`):
  1. \`get_my_context\` (\`charts:read\`, 1) — Me, timing, last 5 notes, people, quota
  2. \`resolve_place\` (0) — city → lat/lon, IANA zone, UTC offset (\`nameAmbiguous\` + \`alternatives\`)
  3. \`list_saved_people\` (\`charts:read\`, 0) — AI-visible saved people
  4. \`save_person\` (\`charts:write\`, 0) — save person (\`isSelf\` only if no chart is Me yet; confirm first)
  5. \`get_profile\` (1) — 5-system summary, Profection, Right Now + top 3 chapters
  6. \`get_chart\` (1) — one system (\`hd|gk|tropical|vedic|places\`) + sidereal \`compare\`
  7. \`get_chord\` (1) — one body across 5 notations
  8. \`get_timing\` (1) — chapters, Profection, era, HD sky & GK pulse (±366d; \`system\` filter)
  9. \`get_bond\` (1) — 1:1 structure, snapshot, overlap timeline when entitled
  10. \`check_places\` (1) — Astrocartography lines & parans for 1–10 cities (1–2 people)
  11. \`analyze_team\` (1) — 3–8 person HD Team/Penta roles, open functions & electromagnetics
  12. \`lookup_reference\` (0) — CC-BY-4.0 notes (\`editorialId\`, \`gk.N\`, \`gate.N\`, or \`natal.gk.*\` + \`person\`)
  13. \`read_notes\` (\`notes:read\`, 0) — hydrated \`ai_access = 1\` notes
  14. \`save_note\` (\`notes:write\`, 0) — AI-badged note (supports \`team\` / \`people[]\`; confirm first)
- \`includeInterpretations: true\` on \`get_profile\`, \`get_timing\`, \`get_bond\` adds matching \`editorial\` notes.
- Prompts (6): \`my-chart-brief\`, \`whats-active-now\`, \`relationship-checkin\`, \`relocation-check\`, \`team-dynamics\`, \`client-session-prep\`
- Resources (6): \`natal://\` + \`me/context\`, \`people\`, \`me/profile\`, \`notes/recent\`, \`account\`; \`ui://open-human-design/chart\`

## Read These Envelope Fields First

1. \`uncertainty\` — birth-time certainty (\`exact\`, \`approximate\`, \`unknown\`), omitted facts, plain notes.
2. \`frames\` — zodiac frame and ayanamsa offset per system.
3. \`data.rules\` — interpretive guardrails on every response.

## Rules for Agents

1. **Birth-time uncertainty**: Cite only envelope values. Omitted facts (Ascendant, houses, Places lines, Moon line) are unknown — never estimate or assume noon.
2. **Tradition attribution**: Name the tradition (Western astrology, Jyotish, Human Design, I Ching) when quoting or explaining.
3. **Never double-count**: One sky event in several systems is multiple notations, not independent support. Never say systems "confirm", "agree", "align", or show "convergence".
4. **Gene Keys terms**: Gene Keys facts carry the standard terms (sphere and sequence names, Programming Partner, Codon Ring names) and the 3-word Shadow · Gift · Siddhi labels, credited to Richard Rudd / genekeys.com in \`attribution\`. Use them as labels and keep the credit; never quote, paraphrase or invent Gene Keys book text. Use \`hexagram.N\` entries for commentary.
5. **Frame safety**: Always state the zodiac frame when quoting a sign. Human Design, Gene Keys, and Western astrology default to tropical; Jyotish uses Lahiri sidereal. Never treat sidereal Human Design as default without naming the ayanamsa.
6. **Reference only**: Never medical, legal, or financial advice.

## Editorial Corpus

CC-BY-4.0 entries at \`${origin}/editorial/corpus.json\` and \`/api/v1/editorial?ids=...\`. Take meanings from them, never from training data.
`;

const buildLlmsTxt = (env) => llmsTxt(siteOrigin(env), siteDomain(env));

/** The document with the default address, checked at module load against the IP wall. */
export const LLMS_TXT = buildLlmsTxt(null);
assertNeutralText(LLMS_TXT);

export function handleLlmsTxt(_request, env = null) {
  return new Response(buildLlmsTxt(env), {
    status: 200,
    headers: {
      'content-type': 'text/markdown; charset=utf-8',
      'cache-control': 'public, max-age=3600'
    }
  });
}
