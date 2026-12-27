/**
 * The whole Worker in one process: the real entry, sign-in, OAuth provider, MCP server and database
 * (in-memory D1). Only KV, the mail service and the clock's surroundings are stand-ins.
 *
 * Call `registerHooks` for `cloudflare:workers` before importing this (see the tests that use it).
 */
import { createHash, randomBytes } from 'node:crypto';
import { makeD1 } from './d1.js';

export const ORIGIN = 'http://localhost:8787';

export function memoryKV() {
  const map = new Map();
  const ends = new Map(); // key → when it expires, as the real store does
  return {
    map,
    async get(key, opts) {
      if (ends.get(key) <= Date.now()) { map.delete(key); ends.delete(key); }
      const v = map.get(key) ?? null;
      return v !== null && (opts === 'json' || opts?.type === 'json') ? JSON.parse(v) : v;
    },
    async getWithMetadata(key, opts) { return { value: await this.get(key, opts), metadata: null }; },
    async put(key, value, { expirationTtl, expiration } = {}) {
      map.set(key, String(value));
      if (expirationTtl || expiration) ends.set(key, expiration ? expiration * 1000 : Date.now() + expirationTtl * 1000);
      else ends.delete(key);
    },
    async delete(key) { map.delete(key); },
    async list({ prefix = '', limit = 1000, cursor } = {}) {
      const all = [...map.keys()].filter((k) => k.startsWith(prefix)).sort();
      const from = cursor ? Number(cursor) : 0;
      const keys = all.slice(from, from + limit).map((name) => ({ name }));
      const done = from + limit >= all.length;
      return { keys, list_complete: done, ...(done ? {} : { cursor: String(from + limit) }) };
    }
  };
}

export async function makeWorker(extraEnv = {}) {
  const { default: worker } = await import('../../worker/index.js');
  const db = makeD1({ users: [] });
  const env = {
    DB: db, OAUTH_KV: memoryKV(), LOCAL_TEST_MODE: 'true', STAGING: 'true', PERSONAL_OPEN_BETA: 'true',
    BETTER_AUTH_SECRET: 'test-only-secret-test-only-secret-1', DISABLE_RATE_LIMIT: 'true', ENABLE_EXTERNAL_GEOCODE: 'false', ...extraEnv
  };
  const ctx = { waitUntil() {}, passThroughOnException() {} };
  const send = (path, init = {}) => worker.fetch(new Request(new URL(path, ORIGIN), { redirect: 'manual', ...init }), env, ctx);

  /** A browser: keeps cookies and sends an Origin on writes, as browsers do. */
  function browser() {
    const jar = new Map();
    const go = async (path, init = {}) => {
      const headers = new Headers(init.headers);
      if (jar.size) headers.set('cookie', [...jar].map(([k, v]) => `${k}=${v}`).join('; '));
      if (init.method && init.method !== 'GET' && !headers.has('origin')) headers.set('origin', ORIGIN);
      const res = await send(path, { ...init, headers });
      for (const c of res.headers.getSetCookie()) {
        const [pair, ...attrs] = c.split(';');
        const [k, v] = [pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)];
        if (attrs.some((a) => /max-age=0/i.test(a))) jar.delete(k); else jar.set(k, v);
      }
      return res;
    };
    return {
      jar,
      go,
      json: (path, method, body, headers = {}) => go(path, { method, headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }),
      form: (path, fields) => go(path, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields) }),
      /** Ask for a link; `follow()` opens it and presses the button, returning where it leads. */
      async askForLink(email, { callbackURL = '/chart', oauthQuery } = {}) {
        const res = await this.json('/api/auth/sign-in/magic-link', 'POST', { email, callbackURL, ...(oauthQuery ? { metadata: { oauthQuery } } : {}) });
        const mail = res.ok ? await (await send(`/api/dev/magic-link?email=${encodeURIComponent(email)}`)).json() : null;
        return {
          res,
          follow: async () => {
            const page = await (await go(mail.url.slice(ORIGIN.length))).text();
            const href = /<a class="btn" href="([^"]+)"/.exec(page)[1].replaceAll('&amp;', '&');
            return (await go(href)).headers.get('location');
          }
        };
      },
      async signIn(email) { return (await this.askForLink(email)).follow(); }
    };
  }

  /** An AI app: registers itself, sends the person to `/authorize`, then trades the code for a token. */
  async function ai(name = 'Claude', redirectUri = 'https://claude.ai/api/mcp/auth_callback') {
    const reg = await (await send('/oauth/register', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client_name: name, redirect_uris: [redirectUri], token_endpoint_auth_method: 'none' })
    })).json();
    const verifier = randomBytes(32).toString('base64url');
    const query = (scope = 'charts:read charts:write notes:read notes:write') => `?${new URLSearchParams({
      response_type: 'code', client_id: reg.client_id, redirect_uri: redirectUri, scope, state: 'st4te',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', resource: `${ORIGIN}/mcp`
    })}`;
    return {
      query,
      async connect(location) {
        const code = new URL(location).searchParams.get('code');
        const tokens = async (fields) => (await send('/oauth/token', {
          method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ client_id: reg.client_id, resource: `${ORIGIN}/mcp`, ...fields })
        })).json();
        let { access_token: token, refresh_token: refresh } = await tokens({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: verifier });
        const call = async (tool, args = {}) => {
          const res = await send('/mcp', {
            method: 'POST',
            headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: args } })
          });
          if (!res.ok) return { status: res.status };
          const { result } = await res.json();
          let data = null;
          try { data = JSON.parse(result.content[0].text); } catch {}
          return { status: 200, isError: Boolean(result.isError), text: result.content[0].text, data };
        };
        /** What an AI does when its hour is up. Returns the error, or null. */
        call.renew = async () => {
          const reply = await tokens({ grant_type: 'refresh_token', refresh_token: refresh });
          if (reply.access_token) ({ access_token: token, refresh_token: refresh } = reply);
          return reply.error ?? null;
        };
        return call;
      }
    };
  }
  return { db, env, send, browser, ai };
}

/** What the permission page would submit: every hidden field, and the boxes that start ticked. */
export function consentForm(html) {
  const fields = [...html.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)"/g)].map((m) => [m[1], m[2].replaceAll('&amp;', '&')]);
  const ticked = [...html.matchAll(/name="scope" value="([^"]+)" checked/g)].map((m) => ['scope', m[1]]);
  return [...fields, ...ticked];
}
