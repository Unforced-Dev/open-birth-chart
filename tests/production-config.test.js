/**
 * Staging vs production configuration: the same code runs as staging or as openbirthchart.com, from wrangler.jsonc alone.
 * Each test takes its settings from the real file, so a wrong value there fails here.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerHooks } from 'node:module';
import { buildEnvelope, renderPromptCard } from '@natal/contract';
import { makeD1, seedPerson } from './helpers/d1.js';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:workers') {
      return { shortCircuit: true, url: 'data:text/javascript,export class WorkerEntrypoint {}' };
    }
    return nextResolve(specifier, context);
  }
});
const { default: worker } = await import('../worker/index.js');
const { makeDigestToken, verifyDigestToken } = await import('../worker/digest.js');
const { getEmailFrom, getTrustedOrigins, isValidMcpAudience, scopeTokenProps } = await import('../worker/security.js');
const { createAuth, sendMagicLinkEmail } = await import('../worker/auth.js');

const config = JSON.parse(readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8').replace(/^\s*\/\/.*$/gm, ''));
const STAGING = config.vars;
const PRODUCTION = config.env.production.vars;
const PROD = 'https://openbirthchart.com';
const get = (url, env, headers = {}) => worker.fetch(new Request(url, { headers, redirect: 'manual' }), env, {});
const secrets = { BETTER_AUTH_SECRET: 'a'.repeat(40), DIGEST_TOKEN_SECRET: 'b'.repeat(40) };

test('www goes to the bare address with a 301, path and query kept, before http is upgraded', async () => {
  for (const from of ['https://www.openbirthchart.com', 'http://www.openbirthchart.com']) {
    const res = await get(`${from}/connect?a=1&b=2`, PRODUCTION);
    assert.equal(res.status, 301);
    assert.equal(res.headers.get('location'), `${PROD}/connect?a=1&b=2`);
  }
  assert.equal((await get('http://openbirthchart.com/chart', PRODUCTION)).headers.get('location'), `${PROD}/chart`);
  // Staging has no www of its own to redirect, and never sends anyone to production.
  assert.notEqual((await get('https://www.openbirthchart.com/api/health', STAGING)).status, 301);
});

test('production may be indexed, staging may not', async () => {
  assert.match(await (await get(`${PROD}/robots.txt`, PRODUCTION)).text(), /Allow: \/\nSitemap: https:\/\/openbirthchart\.com\/sitemap\.xml/);
  assert.equal((await get(`${PROD}/gate/34`, PRODUCTION)).headers.get('x-robots-tag'), null);
  assert.match(await (await get('https://natal.unforced.dev/robots.txt', STAGING)).text(), /Disallow: \/\n/);
  assert.match((await get('https://natal.unforced.dev/gate/34', STAGING)).headers.get('x-robots-tag'), /noindex/);
});

test('nothing production serves points at staging', async () => {
  const birth = 'd=1990-06-15&t=14:30&tz=-4&lat=40.7128&lon=-74.006&iana=America/New_York';
  const env = { ...PRODUCTION, ...secrets, DB: makeD1() };
  for (const path of ['/api/health', '/llms.txt', '/sitemap.xml', '/gate/34', '/celebrity', '/robots.txt', '/.well-known/oauth-protected-resource/mcp',
    `/chart.md?${birth}`, `/chart.json?${birth}`, `/timing.md?${birth}`, `/chart?${birth}`, `/og/chart.svg?${birth}`, `/api/timing.ics?${birth}`]) {
    const res = await get(PROD + path, env);
    const body = await res.text();
    assert.equal(res.status, 200, path);
    assert.doesNotMatch(body + JSON.stringify([...res.headers]), /natal\.unforced\.dev|natal-staging"?[^>]*true/, path);
  }
  const health = await (await get(`${PROD}/api/health`, env)).json();
  assert.deepEqual([health.service, health.domain, health.staging, health.db], ['open-birth-chart', 'openbirthchart.com', false, 'ok']);
  const ics = await (await get(`${PROD}/api/timing.ics?${birth}`, env)).text();
  assert.match(ics.replace(/\r\n /g, ''), /UID:[^\r]+@openbirthchart\.com\r/);
});

test('a prompt card names the site it was made on', () => {
  const person = { date: '1990-06-15', time: { certainty: 'exact', time: '14:30' }, utcOffset: -4 };
  const card = renderPromptCard(buildEnvelope({ kind: 'chart', system: 'hd', person, now: '2026-12-24T12:00:00Z', origin: PROD }), { task: 'plate' });
  assert.match(card, /birth chart data from openbirthchart\.com\./);
  assert.match(card, /https:\/\/openbirthchart\.com\/connect\n$/);
  assert.doesNotMatch(card, /natal\.unforced\.dev/);
});

test('sign-in and AI connections are bound to the production address only', async () => {
  assert.deepEqual(getTrustedOrigins(PRODUCTION), [PROD]);
  assert.ok(getTrustedOrigins(STAGING).includes('http://localhost:8787'));
  assert.equal(scopeTokenProps({ props: {}, requestedScope: ['charts:read'] }, PRODUCTION).accessTokenProps.audience, `${PROD}/mcp`);
  assert.equal(isValidMcpAudience(`${PROD}/mcp`, `${PROD}/mcp`, PRODUCTION), true);
  assert.equal(isValidMcpAudience('https://natal.unforced.dev/mcp', `${PROD}/mcp`, PRODUCTION), false);
  const prm = await (await get(`${PROD}/.well-known/oauth-protected-resource`, PRODUCTION)).json();
  assert.equal(prm.resource, `${PROD}/mcp`);
  assert.equal((await get(`${PROD}/api/health`, PRODUCTION, { origin: 'http://localhost:5174' })).headers.get('access-control-allow-origin'), null);
});

test('sign-in emails come from hello@openbirthchart.com', async () => {
  assert.equal(getEmailFrom(PRODUCTION), 'hello@openbirthchart.com');
  assert.equal(getEmailFrom(STAGING), 'natal@unforced.dev');
  const sent = [];
  await sendMagicLinkEmail({ ...PRODUCTION, SEND_EMAIL: { send: async (m) => sent.push(m) } }, { email: 'ada@example.com', url: `${PROD}/auth/verify?token=x` });
  assert.deepEqual(sent[0].from, { email: 'hello@openbirthchart.com', name: 'Open Birth Chart' });
});

test('digest links: production refuses to sign or accept them without its own secret', async () => {
  const db = makeD1();
  const hash = 'c'.repeat(64);
  db.raw.prepare("INSERT INTO obc_digest (user_id, cadence, token_hash, updated_at) VALUES ('u-1', 'peaks', ?, '2026-12-01T00:00:00.000Z')").run(hash);
  // Someone who read the public code signs a link with the old built-in value.
  const forged = await makeDigestToken({ LOCAL_TEST_MODE: 'true' }, 'unsub', 'u-1', hash);
  for (const env of [PRODUCTION, { ...PRODUCTION, BETTER_AUTH_SECRET: secrets.BETTER_AUTH_SECRET }, { ...STAGING }]) {
    await assert.rejects(makeDigestToken(env, 'confirm', 'u-1', hash), /DIGEST_TOKEN_SECRET is not set/);
    assert.equal(await verifyDigestToken({ ...env, DB: db }, 'unsub', forged), null);
  }
  const env = { ...PRODUCTION, ...secrets, DB: db };
  assert.equal(await verifyDigestToken(env, 'unsub', forged), null);
  assert.ok(await verifyDigestToken(env, 'unsub', await makeDigestToken(env, 'unsub', 'u-1', hash)));
});

test('sign-in refuses to run in production without its secret', () => {
  assert.throws(() => createAuth({ ...PRODUCTION, DB: makeD1() }, PROD), /BETTER_AUTH_SECRET is not set/);
  assert.ok(createAuth({ ...PRODUCTION, ...secrets, DB: makeD1() }, PROD));
});

test('reviewed notes show on staging, and in production only when SHOW_REVIEWED_NOTES says so', async () => {
  const count = async (env) => (await (await get(`${PROD}/editorial/corpus.json`, env)).json()).counts;
  assert.equal((await count({ ...PRODUCTION, SHOW_REVIEWED_NOTES: 'false' })).reviewed, 0);
  assert.ok((await count({ ...PRODUCTION, SHOW_REVIEWED_NOTES: 'true' })).reviewed > 600);
  assert.ok((await count(STAGING)).reviewed > 600);
});

test('the production deploy stops, before any credential is read, while a placeholder is left', () => {
  const script = readFileSync(new URL('../scripts/deploy-production.sh', import.meta.url), 'utf8');
  assert.doesNotMatch(script, /set -x|echo[^\n]*\$\(cat/);
  const run = (env) => {
    try {
      execFileSync('bash', ['scripts/deploy-production.sh'], { cwd: new URL('..', import.meta.url), env: { PATH: process.env.PATH, HOME: '/nonexistent', ...env }, stdio: 'pipe' });
      return { code: 0, err: '' };
    } catch (e) { return { code: e.status, err: String(e.stderr) }; }
  };
  assert.deepEqual([run({}).code, /CLOUDFLARE_API_TOKEN/.test(run({}).err)], [2, true]);
  const noSecrets = run({ CLOUDFLARE_API_TOKEN: 'x', CLOUDFLARE_ACCOUNT_ID: 'x' });
  assert.equal(noSecrets.code, 2);
  assert.match(noSecrets.err, /STOP: missing secret file/);

  // Staging's own secret is refused, also when only a trailing newline tells the files apart.
  const dir = mkdtempSync(join(tmpdir(), 'obc-secrets-'));
  try {
    for (const d of ['prod', 'staging', 'bin']) mkdirSync(join(dir, d));
    writeFileSync(join(dir, 'bin', 'npx'), '#!/bin/sh\nexit 9\n', { mode: 0o755 }); // if the check ever fails, nothing reaches Cloudflare
    for (const n of ['APP_KEY_OBC_ANON', 'APP_KEY_OBC', 'APP_KEY_OBC_DEEP']) writeFileSync(join(dir, 'prod', n), 'k');
    writeFileSync(join(dir, 'prod', 'BETTER_AUTH_SECRET'), `${'a'.repeat(40)}\n`);
    writeFileSync(join(dir, 'prod', 'DIGEST_TOKEN_SECRET'), 'b'.repeat(40));
    writeFileSync(join(dir, 'staging', 'BETTER_AUTH_SECRET'), 'a'.repeat(40));
    const env = { PATH: `${join(dir, 'bin')}:${process.env.PATH}`, CLOUDFLARE_API_TOKEN: 'x', CLOUDFLARE_ACCOUNT_ID: 'x', SECRETS_DIR: join(dir, 'prod'), STAGING_SECRETS_DIR: join(dir, 'staging') };
    assert.match(run(env).err, /STOP: BETTER_AUTH_SECRET is staging's own/);

    // Blank files are missing secrets: they would deploy as empty ones.
    writeFileSync(join(dir, 'staging', 'BETTER_AUTH_SECRET'), 'c'.repeat(40));
    for (const [name, blank] of [['APP_KEY_OBC_ANON', '\n'], ['APP_KEY_OBC', ' \t\r\n'], ['APP_KEY_OBC_DEEP', '\n'], ['BETTER_AUTH_SECRET', ' '.repeat(40)], ['DIGEST_TOKEN_SECRET', ' '.repeat(40)]]) {
      const file = join(dir, 'prod', name);
      const real = readFileSync(file);
      writeFileSync(file, blank);
      assert.match(run(env).err, new RegExp(`STOP: missing secret file \\S*/${name} \\(or it is blank\\)`), name);
      writeFileSync(file, real);
    }
    assert.match(run(env).err, /STOP: Email Sending/, 'with all five real it gets as far as Cloudflare');
  } finally { rmSync(dir, { recursive: true }); }
});
