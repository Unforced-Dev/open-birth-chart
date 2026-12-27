/**
 * A browser for store tests: its own localStorage, over the real handlers and database. Each `open()` is a
 * page load (a fresh copy of the store), so what survives is only what was kept in storage.
 */
import { registerHooks } from 'node:module';
import { handleAccount } from '../../worker/account.js';
import { handleAsk } from '../../worker/ask.js';
import { handleReadings } from '../../worker/readings.js';
import { handleSync } from '../../worker/sync.js';
import { handleNotes, handlePreferences } from '../../worker/api.js';

const SITE = 'https://natal.unforced.dev';
let loads = 0;

// `page.view()`: a view loaded for one page uses that page's store, and so does everything it loads.
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.endsWith('.css')) return { shortCircuit: true, url: 'data:text/javascript,export default "";' };
    const found = next(specifier, context);
    const page = /\?browser=\d+$/.exec(context.parentURL ?? '')?.[0];
    return page && specifier.startsWith('.') && !context.parentURL.includes('/lib/store.js') ? { ...found, url: found.url + page } : found;
  }
});

export function fakeStorage(seed = {}) {
  const map = new Map(Object.entries(seed));
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    key: (i) => [...map.keys()][i] ?? null,
    get length() { return map.size; },
    clear: () => map.clear(),
    dump: () => [...map].map(([k, v]) => `${k}=${v}`).join('\n')
  };
}

export function makeBrowser(db, { storage = fakeStorage() } = {}) {
  const env = {
    DB: db, PERSONAL_OPEN_BETA: 'true', STAGING: 'true', AI_GATEWAY_MODE: 'mock', DISABLE_RATE_LIMIT: 'true',
    OAUTH_PROVIDER: { listUserGrants: async () => ({ items: [] }) } // no AI is connected
  };
  const browser = {
    storage,
    userId: null, // who the session cookie belongs to
    offline: null, // (path) => true for a request that never arrives
    outage: null, // (path) => true for one the server answers with a 503
    open_: 0,
    async fetch(path, init = {}) {
      const method = init.method || 'GET';
      browser.open_++;
      try {
        await null;
        if (browser.offline?.(String(path))) throw new TypeError('connection lost');
        if (browser.outage?.(String(path))) return Response.json({ error: 'temporarily_unavailable' }, { status: 503 });
        const pageAccount = new Headers(init.headers).get('x-obc-account');
        if (path === '/api/auth/sign-out') { browser.userId = null; return Response.json({ success: true }); }
        const session = browser.userId ? { user: { id: browser.userId, email: `${browser.userId}@example.test` }, session: { createdAt: new Date() } } : null;
        if (path === '/api/me') return Response.json(session ? { authenticated: true, user: session.user, entitlements: { notebookSync: true, deepPerMonth: 10 } } : { authenticated: false, user: null });
        const route = /^\/api\/(?:v1\/)?(\w+)/.exec(path)?.[1];
        if (!['sync', 'notes', 'preferences', 'readings', 'ask', 'account'].includes(route)) return new Response('{}', { status: 404 });
        if (!session && route !== 'ask') return Response.json({ error: 'unauthorized' }, { status: 401 });
        if (session && pageAccount && pageAccount !== session.user.id) return Response.json({ error: 'account_changed', message: 'Another account is signed in to this browser now.' }, { status: 412 }); // as worker/handler.js
        const req = new Request(SITE + path, { method, headers: init.headers, body: init.body });
        if (path === '/api/sync') return await handleSync(env, session, req);
        if (route === 'readings') return await handleReadings(req, env, session, null);
        if (route === 'ask') return await handleAsk(req, env, session);
        if (route === 'account') return await handleAccount(env, session, req);
        if (path === '/api/preferences') return await handlePreferences(env, session, req);
        return await handleNotes(env, session, req, path.startsWith('/api/notes/') ? path.slice(11) : null);
      } finally {
        browser.open_--;
      }
    },
    /** Load a page. `listen(fn)` receives the page's storage events. */
    async open({ hydrate = true } = {}) {
      globalThis.localStorage = storage;
      globalThis.fetch = browser.fetch;
      const events = [];
      globalThis.addEventListener = (type, fn) => { if (type === 'storage') events.push(fn); };
      const load = ++loads;
      const store = await import(`../../app/src/lib/store.js?browser=${load}`);
      delete globalThis.addEventListener;
      const page = { ...store, view: (path) => import(`../../app/src/${path}?browser=${load}`), storageEvent: (key) => events.forEach((fn) => fn({ key })) };
      if (hydrate) await store.hydrateAccount();
      await browser.quiet();
      return page;
    },
    async quiet() {
      for (let calm = 0; calm < 4;) {
        await new Promise((r) => setTimeout(r, 3));
        calm = browser.open_ ? 0 : calm + 1;
      }
    }
  };
  return browser;
}
