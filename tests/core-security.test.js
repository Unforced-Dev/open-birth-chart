/**
 * Security unit tests: transport hardening, CSP, staging
 * noindex, PKCE verifier guard, and 4-scope OAuth token projection.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CSP,
  authBaseURL,
  httpsRedirect,
  rejectTokenWithoutVerifier,
  scopeTokenProps,
  withSecurityHeaders
} from '../worker/security.js';

test('authBaseURL is always https outside local dev, preserves loopback origin locally', () => {
  assert.equal(authBaseURL(new URL('http://natal.unforced.dev/api/auth/x')), 'https://natal.unforced.dev');
  assert.equal(authBaseURL(new URL('https://natal.unforced.dev/')), 'https://natal.unforced.dev');
  assert.equal(authBaseURL(new URL('http://localhost:8787/')), 'http://localhost:8787');
  assert.equal(authBaseURL(new URL('http://127.0.0.1:8796/')), 'http://127.0.0.1:8796');
});

test('http on natal.unforced.dev redirects 301 to https; local dev does not', () => {
  const r = httpsRedirect(new URL('http://natal.unforced.dev/authorize?x=1'));
  assert.equal(r.status, 301);
  assert.equal(r.headers.get('location'), 'https://natal.unforced.dev/authorize?x=1');
  assert.equal(httpsRedirect(new URL('https://natal.unforced.dev/')), null);
  assert.equal(httpsRedirect(new URL('http://localhost:8787/')), null);
});

test('withSecurityHeaders applies strict CSP, headers, and staging X-Robots-Tag', () => {
  const r = withSecurityHeaders(Response.redirect('https://natal.unforced.dev/', 302), { STAGING: 'true' });
  assert.equal(r.status, 302);
  assert.equal(r.headers.get('content-security-policy'), CSP);
  assert.match(CSP, /connect-src 'self'/);
  assert.doesNotMatch(CSP, /open-meteo|unsafe-hashes/);
  assert.equal(r.headers.get('x-frame-options'), 'DENY');
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(r.headers.get('x-robots-tag'), 'noindex, nofollow');

  // Non-staging omits X-Robots-Tag
  const nonStaging = withSecurityHeaders(new Response('ok'), { STAGING: 'false' });
  assert.equal(nonStaging.headers.get('x-robots-tag'), null);

  // Page's own stricter CSP wins
  const own = withSecurityHeaders(new Response('x', { headers: { 'content-security-policy': "default-src 'none'" } }));
  assert.equal(own.headers.get('content-security-policy'), "default-src 'none'");
});

const tokenReq = (body) => new Request('https://natal.unforced.dev/oauth/token', {
  method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams(body)
});

test('authorization_code exchange without code_verifier is refused with 400', async () => {
  const r = await rejectTokenWithoutVerifier(tokenReq({ grant_type: 'authorization_code', code: 'c', client_id: 'x' }));
  assert.equal(r.status, 400);
  assert.equal((await r.json()).error, 'invalid_request');
  assert.equal(await rejectTokenWithoutVerifier(tokenReq({ grant_type: 'authorization_code', code: 'c', code_verifier: 'v' })), null);
  assert.equal(await rejectTokenWithoutVerifier(tokenReq({ grant_type: 'refresh_token', refresh_token: 'r' })), null);
});

test('scopeTokenProps keeps only the token\'s own Natal scopes, never widening', () => {
  const props = { userId: 'u1', email: 'u@example.test' };
  assert.deepEqual(
    scopeTokenProps({ props, requestedScope: ['charts:read', 'notes:read', 'bogus'] }).accessTokenProps,
    // A grant with no audience is bound to the /mcp resource at /token (RFC 8707).
    { ...props, scope: ['charts:read', 'notes:read'], audience: 'https://natal.unforced.dev/mcp' }
  );
  // Downscoped to nothing: props must not keep the wider consented grant.
  const granted = { ...props, scope: ['notes:read', 'notes:write'] };
  assert.deepEqual(scopeTokenProps({ props: granted, requestedScope: [] }).accessTokenProps.scope, []);
  assert.deepEqual(scopeTokenProps({ props: granted, requestedScope: ['mcp'] }).accessTokenProps.scope, []);
});
