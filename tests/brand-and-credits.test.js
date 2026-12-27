/**
 * Public brand name ("Open Birth Chart") on mail, sign-in and approval pages, the default
 * preview card and llms.txt; and a clear credit to natalengine, the open-source calculation engine.
 * "Natal chart" stays wherever it is the astronomical term.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ENGINE, EDITORIAL_ATTRIBUTION } from '@natal/contract';
import { withFakeDom } from './helpers/fake-dom.js';
import { SITE, buildProtectedResourceMetadata } from '../worker/security.js';
import { sendMagicLinkEmail } from '../worker/auth.js';
import { handleAuthorize, consentPage } from '../worker/oauth-ui.js';
import { handleOgChart } from '../worker/og.js';
import { LLMS_TXT } from '../worker/llms.js';
import { renderMethodView, ENGINE_HOME, ENGINE_SOURCE } from '../app/src/views/static.js';

const BRAND = 'Open Birth Chart';
// "Natal" on its own is the old brand; "Natal Chart" is the astronomical term.
const OLD_BRAND = /\bNatal\b(?! chart)/i;
/** What a person reads on a page: no styles, scripts, tags or attributes. */
const visible = (html) => html.replace(/<(style|script)[\s\S]*?<\/\1>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

test('the sign-in email carries the new name; the sending address stays', async () => {
  const sent = [];
  await sendMagicLinkEmail({ SEND_EMAIL: { async send(m) { sent.push(m); } } },
    { email: 'a@example.test', url: 'https://natal.unforced.dev/auth/verify?token=t1' });
  const [mail] = sent;
  assert.deepEqual(mail.from, { email: 'natal@unforced.dev', name: BRAND });
  assert.equal(mail.subject, `Your ${BRAND} sign-in link`);
  assert.match(mail.text, /^Sign in to Open Birth Chart:/);
  assert.match(mail.html, /<h2[^>]*>Sign in to Open Birth Chart<\/h2>/);
  assert.doesNotMatch(mail.subject + mail.text.replace(/https:\S+/g, '') + visible(mail.html), OLD_BRAND);
});

test('sign-in and approval pages carry the new name', async () => {
  const env = {
    OAUTH_PROVIDER: {
      async parseAuthRequest() {
        return { clientId: 'c1', codeChallenge: 'x', codeChallengeMethod: 'S256', redirectUri: 'https://claude.ai/cb', scope: ['charts:read'] };
      },
      async lookupClient() { return { clientName: 'Claude' }; }
    }
  };
  const signIn = await (await handleAuthorize(new Request('https://natal.unforced.dev/authorize?client_id=c1'), env)).text();
  assert.match(signIn, /<title>Sign in — Open Birth Chart<\/title>/);
  assert.match(signIn, /connect to your charts on Open Birth Chart\./);
  assert.doesNotMatch(visible(signIn).replace('natal@unforced.dev', ''), OLD_BRAND);

  const consent = await consentPage('Claude', { id: 'u-a', email: 'a@example.test' }, '?x=1', 'https://claude.ai/cb', ['charts:read']).text();
  assert.match(consent, /<title>Connect — Open Birth Chart<\/title>/);
  assert.doesNotMatch(visible(consent), OLD_BRAND);
  assert.equal(buildProtectedResourceMetadata().resource_name, BRAND);
});

test('the default preview card carries the new name in full; a private card still says natal chart', async () => {
  const card = async (qs) => (await handleOgChart(new Request(`https://natal.unforced.dev/og/chart.svg${qs}`), {})).text();
  const generic = await card('');
  // The visible title as well as the label: the card clips long titles.
  assert.match(generic, />Open Birth Chart — Five Charts, One Sky<\/text>/);
  assert.match(await card('?private=1'), /Private Natal Chart/);
});

test('AI-facing text carries the new name and links the engine', () => {
  assert.match(LLMS_TXT, /^# Open Birth Chart \(natal\.unforced\.dev\)/);
  assert.doesNotMatch(LLMS_TXT, /\bNatal\b/);
  assert.ok(LLMS_TXT.includes(`[\`${ENGINE}\`](${ENGINE_HOME})`));
  assert.match(EDITORIAL_ATTRIBUTION.text, /Open Birth Chart editorial library/);
  assert.doesNotMatch(EDITORIAL_ATTRIBUTION.text, OLD_BRAND);
  assert.equal(SITE.name, BRAND);
});

test('engine links are the ones natalengine publishes about itself', () => {
  const pkg = JSON.parse(readFileSync(new URL('../node_modules/natalengine/package.json', import.meta.url), 'utf8'));
  assert.equal(ENGINE_HOME, pkg.homepage);
  assert.equal(SITE.engineHome, pkg.homepage);
  assert.equal(ENGINE_SOURCE, pkg.repository.url.replace(/^git\+/, '').replace(/\.git$/, ''));
  assert.equal(pkg.license, 'MIT');
});

test('the Method page credits natalengine with safe external links and no claim about this app\'s own licence', async () => {
  await withFakeDom(async () => {
    const host = document.createElement('main');
    renderMethodView(host);
    const links = host.findAll((n) => n.tagName === 'A' && /^https:/.test(n.getAttribute('href') || ''));
    const hrefs = links.map((a) => a.getAttribute('href'));
    assert.ok(hrefs.includes(ENGINE_HOME) && hrefs.includes(ENGINE_SOURCE), hrefs.join(' '));
    for (const a of links) {
      assert.match(a.getAttribute('rel'), /\bnoopener\b/);
      assert.equal(a.getAttribute('target'), '_blank');
    }
    assert.match(host.textContent, /natalengine is our open-source birth chart calculator, released under the MIT license\./);
    assert.doesNotMatch(host.textContent, /AGPL/);
    assert.equal(host.findAll((n) => n.getAttribute?.('style')).length, 0);
  });
});
