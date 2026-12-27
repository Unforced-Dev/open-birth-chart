#!/usr/bin/env node
/**
 * Natal isolation & Open HD baseline drift checker.
 *
 * Hard gates (non-zero exit on failure):
 *   1. migrations/0001–0004 SHA-256 match open-human-design@6b619a4 byte-for-byte.
 *   2. migrations/0005–0010 exist and never touch Open HD's 8 baseline tables
 *      (ALTER/RENAME/DROP/CREATE/INSERT/REPLACE/UPDATE/DELETE, or ON for indexes and triggers).
 *   3. Isolation greps: zero occurrences of Open HD's D1 ID, KV ID, or
 *      `openhumandesign` in wrangler.jsonc, worker/, or migrations/.
 *   4. Metering guard: no `plan === 'supporter'` MCP bypass in worker/.
 *   5. wrangler.jsonc, both environments: name, host, SITE_ORIGIN, SERVICE_NAME and EMAIL_FROM agree;
 *      staging is staging and production is not; production shares no database or key store with
 *      staging and has no placeholder left; the Worker answers every path but the built files.
 *   6. Ported worker files carry their `// Ported from open-human-design@6b619a4` header.
 *
 * Informational (non-gating, when a local open-human-design checkout is present):
 *   - Reports upstream git changes to ported worker files since 6b619a4.
 */

import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

const BASELINE_REF = '6b619a4';
const BASELINE_MIGRATIONS = {
  'migrations/0001_better_auth.sql': 'ab2953c4c091fb7b77bc05c1e4c44e6f232fe117b0a111671da4e3c08804e2c3',
  'migrations/0002_people.sql': 'eca139b8d1cd0f00b8eb4cb6e245c576657f80d47e777ce4fc0a09d55ca5f877',
  'migrations/0003_usage.sql': 'a64e6e3805f287db6c513a3e64a78329f2e5ae3f160a54e81714ac1d4a3cf901',
  'migrations/0004_rate_limit.sql': '2abaaa9b5e35b89bc0aed7907223c88726c572828aa04f1d04e0f0406e2aef7e'
};

const NATAL_MIGRATIONS = [
  'migrations/0005_obc_person_meta.sql',
  'migrations/0006_obc_preferences.sql',
  'migrations/0007_obc_notebook.sql',
  'migrations/0008_obc_readings.sql',
  'migrations/0009_obc_digest.sql',
  'migrations/0010_obc_calendar_tokens.sql'
];

const BASELINE_TABLES = [
  'user', 'session', 'account', 'verification',
  'people', 'usage', 'entitlements', 'rateLimit'
];

const PORTED_FILES = [
  'worker/auth.js',
  'worker/sync.js',
  'worker/security.js',
  'worker/oauth-ui.js'
];

const FORBIDDEN_LITERALS = [
  { label: 'Open HD D1 database_id', pattern: /506217ad-e026-403e-bf0a-06d42b609eee/i },
  { label: 'Open HD OAuth KV id', pattern: /54cc7860d42848609d72e57119b45e48/i },
  { label: 'openhumandesign domain reference', pattern: /openhumandesign/i }
];

// The Worker answers every path but the built files (else /gate/34 opens as an empty app and www can't redirect).
const RUN_WORKER_FIRST = ['/*', '!/assets/*', '!/fonts/*', '!/icons/*'];

/** What each environment in wrangler.jsonc must say. */
const ENVIRONMENTS = {
  staging: {
    name: 'natal-staging', hosts: ['natal.unforced.dev'],
    vars: { SITE_ORIGIN: 'https://natal.unforced.dev', SERVICE_NAME: 'natal-staging', EMAIL_FROM: 'natal@unforced.dev', STAGING: 'true', PERSONAL_OPEN_BETA: 'true' }
  },
  production: {
    name: 'open-birth-chart', hosts: ['openbirthchart.com', 'www.openbirthchart.com'],
    vars: { SITE_ORIGIN: 'https://openbirthchart.com', SERVICE_NAME: 'open-birth-chart', EMAIL_FROM: 'hello@openbirthchart.com', STAGING: undefined, LOCAL_TEST_MODE: undefined, PERSONAL_OPEN_BETA: 'true' }
  }
};

let failures = 0;

function pass(msg) {
  console.log(`✔ ${msg}`);
}

function fail(msg) {
  failures++;
  console.error(`✖ ${msg}`);
}

function sha256File(absPath) {
  return createHash('sha256').update(readFileSync(absPath)).digest('hex');
}

function walkFiles(dir) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) out.push(...walkFiles(p));
    else if (st.isFile() && name !== '.gitkeep') out.push(p);
  }
  return out;
}

/** Minimal JSONC parser (strips // and /* comments outside strings). */
export function parseJsonc(text) {
  let out = '';
  let inStr = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (inStr) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      out += ch;
    } else if (ch === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (ch === '/' && next === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++;
      i++;
    } else {
      out += ch;
    }
  }
  return JSON.parse(out);
}

// 1. Check baseline migrations 0001–0004 SHA-256
for (const [rel, expected] of Object.entries(BASELINE_MIGRATIONS)) {
  const abs = join(ROOT, rel);
  if (!existsSync(abs)) {
    fail(`Missing baseline migration: ${rel}`);
    continue;
  }
  const actual = sha256File(abs);
  if (actual !== expected) {
    fail(`Baseline migration drift in ${rel}: expected ${expected}, got ${actual}`);
  } else {
    pass(`${rel} matches open-human-design@${BASELINE_REF} byte-for-byte`);
  }
}

// 2. Check additive migrations 0005–0010 exist and never touch Open HD tables
for (const rel of NATAL_MIGRATIONS) {
  const abs = join(ROOT, rel);
  if (!existsSync(abs)) {
    fail(`Missing Natal migration: ${rel}`);
    continue;
  }
  // Comments stripped so prose like "-- keyed on user" can't trip the guard.
  const sql = readFileSync(abs, 'utf8').replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ');
  let altered = false;
  for (const tbl of BASELINE_TABLES) {
    const name = `(?:["'\`\\[]?main["'\`\\]]?\\.)?["'\`\\[]?${tbl}["'\`\\]]?(?![\\w])`;
    const re = new RegExp(
      `(?:ALTER\\s+TABLE|RENAME\\s+TO|DROP\\s+TABLE(?:\\s+IF\\s+EXISTS)?|CREATE\\s+TABLE(?:\\s+IF\\s+NOT\\s+EXISTS)?|(?:INSERT|REPLACE)\\s+(?:OR\\s+\\w+\\s+)?INTO|\\bUPDATE(?:\\s+OR\\s+\\w+)?|DELETE\\s+FROM|\\bON)(?:\\s+|(?=["'\`\\[]))${name}`,
      'i'
    );
    if (re.test(sql)) {
      fail(`${rel} touches baseline Open HD table "${tbl}"`);
      altered = true;
    }
  }
  if (!altered) pass(`${rel} present and additive`);
}

// 3. Isolation greps across wrangler.jsonc, worker/, migrations/
const scanTargets = [
  join(ROOT, 'wrangler.jsonc'),
  ...walkFiles(join(ROOT, 'worker')),
  ...walkFiles(join(ROOT, 'migrations'))
];

let isolationHits = 0;
for (const abs of scanTargets) {
  if (!existsSync(abs)) {
    fail(`Expected file missing: ${relative(ROOT, abs)}`);
    continue;
  }
  const rel = relative(ROOT, abs);
  const content = readFileSync(abs, 'utf8');
  for (const { label, pattern } of FORBIDDEN_LITERALS) {
    if (pattern.test(content)) {
      fail(`Isolation violation (${label}) found in ${rel}`);
      isolationHits++;
    }
  }
  if (rel.startsWith('worker/') && /plan\s*===?\s*['"]supporter['"]/i.test(content)) {
    fail(`metering bypass for supporters found in ${rel}`);
    isolationHits++;
  }
}
if (isolationHits === 0) {
  pass(`Isolation greps clean across ${scanTargets.length} files (wrangler.jsonc, worker/, migrations/)`);
}

// 4. Validate wrangler.jsonc structure
try {
  const cfg = parseJsonc(readFileSync(join(ROOT, 'wrangler.jsonc'), 'utf8'));
  const envs = { staging: cfg, production: cfg.env?.production ?? {} };
  const bindings = (e) => [
    ...(e.d1_databases ?? []).map((d) => [d.binding, d.database_id]),
    ...(e.kv_namespaces ?? []).map((k) => [k.binding, k.id])
  ];

  for (const [label, want] of Object.entries(ENVIRONMENTS)) {
    const got = envs[label];
    const wrong = [];
    if (got.name !== want.name) wrong.push(`name is ${JSON.stringify(got.name)}, not "${want.name}"`);
    const hosts = (got.routes ?? []).map((r) => (r.custom_domain === true ? r.pattern : `${r.pattern} (not a custom domain)`));
    if (hosts.join() !== want.hosts.join()) wrong.push(`routes are [${hosts}], not [${want.hosts}]`);
    for (const [key, value] of Object.entries(want.vars)) {
      if (got.vars?.[key] !== value) wrong.push(`vars.${key} is ${JSON.stringify(got.vars?.[key])}, not ${JSON.stringify(value)}`);
    }
    for (const name of ['DB', 'OAUTH_KV', 'CALC_CACHE']) {
      const id = bindings(got).find(([binding]) => binding === name)?.[1];
      if (!id || /REPLACE/i.test(id)) wrong.push(`${name} has no real id`);
    }
    if (!(got.send_email ?? []).some((b) => b.name === 'SEND_EMAIL')) wrong.push('SEND_EMAIL is not bound');
    if (wrong.length) for (const w of wrong) fail(`wrangler.jsonc ${label}: ${w}`);
    else pass(`wrangler.jsonc ${label}: ${want.name} on ${want.hosts.join(', ')}`);
  }

  const stagingIds = new Set(bindings(envs.staging).map(([, id]) => id));
  const shared = bindings(envs.production).filter(([, id]) => stagingIds.has(id));
  if (shared.length) fail(`wrangler.jsonc production uses staging's own ${shared.map(([b]) => b).join(', ')}`);
  else pass('wrangler.jsonc production has its own database and key stores');

  for (const [label, e] of Object.entries(envs)) {
    const first = (e.assets ?? cfg.assets)?.run_worker_first;
    if (JSON.stringify(first) !== JSON.stringify(RUN_WORKER_FIRST)) fail(`wrangler.jsonc ${label}: run_worker_first must be ${JSON.stringify(RUN_WORKER_FIRST)}`);
  }
} catch (err) {
  fail(`Failed to parse wrangler.jsonc: ${err.message}`);
}

// 5. Verify provenance headers on ported worker files
for (const rel of PORTED_FILES) {
  const abs = join(ROOT, rel);
  if (!existsSync(abs)) {
    fail(`Missing ported file: ${rel}`);
    continue;
  }
  const firstLine = readFileSync(abs, 'utf8').split('\n')[0].trim();
  const expectedHeader = `// Ported from open-human-design@${BASELINE_REF} ${rel}`;
  if (firstLine !== expectedHeader) {
    fail(`${rel} first line must be "${expectedHeader}", got "${firstLine}"`);
  } else {
    pass(`${rel} carries provenance header`);
  }
}

// 6. Optional upstream drift check (informational, non-gating)
function findOhdDir() {
  const argIdx = process.argv.indexOf('--ohd');
  const candidates = [
    argIdx >= 0 ? process.argv[argIdx + 1] : null,
    process.env.OHD_DIR,
    resolve(ROOT, '../open-human-design')
  ].filter(Boolean);
  for (const dir of candidates) {
    if (existsSync(join(dir, 'migrations/0001_better_auth.sql'))) return dir;
  }
  return null;
}

const ohdDir = findOhdDir();
if (ohdDir) {
  console.log(`\n[info] Checking upstream Open HD checkout at ${ohdDir} (informational):`);
  for (const rel of Object.keys(BASELINE_MIGRATIONS)) {
    const upstreamPath = join(ohdDir, rel);
    if (existsSync(upstreamPath) && sha256File(upstreamPath) !== sha256File(join(ROOT, rel))) {
      console.log(`  [drift] Upstream ${rel} differs from local baseline`);
    }
  }
  for (const rel of PORTED_FILES) {
    try {
      const log = execFileSync(
        'git',
        ['-C', ohdDir, 'log', '--oneline', `${BASELINE_REF}..HEAD`, '--', rel],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
      ).trim();
      if (log) console.log(`  [drift] Upstream changes to ${rel} since ${BASELINE_REF}:\n${log}`);
      else console.log(`  [ok] No upstream changes to ${rel} since ${BASELINE_REF}`);
    } catch {
      console.log(`  [info] Could not inspect git history for ${rel}`);
    }
  }
}

if (failures > 0) {
  console.error(`\n${failures} isolation/drift check(s) failed.`);
  process.exit(1);
}

console.log('\nAll isolation and baseline migration checks passed.');
