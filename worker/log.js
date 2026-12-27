/**
 * One structured log line per event, for Workers Logs. Never pass birth data, names, emails, ids,
 * tokens or error messages: only counts, fixed labels, a route and an error's kind.
 */
export function logEvent(event, fields = {}, level = 'error') {
  console[level](JSON.stringify({ event, ...fields }));
}

/** What kind of error it was. Messages can quote user input, so only the class and a D1 or mail service code are kept. */
export function errorKind(err) {
  const code = /\b(D1_[A-Z_]+|SQLITE_[A-Z_]+)\b/.exec(String(err?.message ?? ''))?.[1]
    ?? /^E_[A-Z_]+$/.exec(String(err?.code ?? ''))?.[0];
  return { error: err?.constructor?.name || typeof err, ...(code ? { code } : {}) };
}

/** The route without its query or ids: `/api/notes/<id>` → `/api/notes`, `/api/v1/notes/<id>` → `/api/v1/notes`. */
export function routeLabel(pathname) {
  const parts = pathname.split('/').slice(1);
  const depth = parts[0] === 'api' && parts[1] === 'v1' ? 3 : ['api', 'oauth', 'auth', 'digest', 'og'].includes(parts[0]) ? 2 : 1;
  return `/${parts.slice(0, depth).map((p) => (/^[\w.-]{1,32}$/.test(p) ? p : '*')).join('/')}`;
}
