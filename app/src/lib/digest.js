/**
 * The one client module for /api/v1/digest (the peak-chapter email setting); the Now card and Settings
 * each make their own instance. It follows the signed-in account and guards three things:
 * - one write at a time per signed-in session (a second save while one is in flight is skipped;
 *   a save left over from an earlier session neither blocks the new one nor counts for it);
 * - a reply that comes back after the account changed (signed out, switched, even back again) is
 *   dropped, so it can't paint another session's setting; a newer read or a save drops an older
 *   read; a save that lands after its own account signed in again makes the card read afresh, so it
 *   shows what the server holds;
 * - an outage reads as `{ error: true }`, never as "off", so nobody saves a guessed setting.
 */

import { accountFetch } from './store.js';

/** The account key the setting belongs to, or null when no one is signed in (or it's unreachable). */
export function digestAccountKey(auth) {
  const signedIn = Boolean(auth?.authenticated && !auth?.unreachable);
  return signedIn ? String(auth.user?.id || auth.user?.email || 'account') : null;
}

/**
 * `onChange()` runs whenever `status`, `account` or `sending` changes.
 * `status` is null while unread, `{ error: true }` when it couldn't be read, else `{ cadence, confirmed }`.
 */
export function createDigestSetting({ onChange } = {}) {
  let account = null;
  let status = null;
  let inFlight = null; // the save in flight for this account, if any
  let readSeq = 0;
  let session = 0; // goes up on every account change, so A -> B -> A is a new session
  const changed = () => { onChange?.(); };

  async function read() {
    if (!account) return;
    const mine = ++readSeq;
    const forSession = session;
    status = null;
    changed();
    let next;
    try {
      const res = await accountFetch('/api/v1/digest');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      next = { cadence: data?.cadence === 'peaks' ? 'peaks' : 'off', confirmed: Boolean(data?.confirmed) };
    } catch {
      next = { error: true };
    }
    if (mine !== readSeq || forSession !== session) return; // superseded, or the account changed meanwhile
    status = next;
    changed();
  }

  /** Call with the current auth state on every store change; reads again when the account changes. */
  function follow(auth) {
    const next = digestAccountKey(auth);
    if (next === account) return;
    account = next;
    status = null;
    inFlight = null; // a save still in flight for the old session must not lock this one
    session++;
    readSeq++;
    if (account) read();
    else changed();
  }

  /**
   * A save that outlived its session. If it was accepted and the same account is signed in again, the
   * server may now hold what it wrote, so read the setting again (unless this session's own save is
   * running: its reply will say).
   */
  function staleSave(forAccount, accepted) {
    if (accepted && !inFlight && account && account === forAccount) read();
    return { stale: true };
  }

  /**
   * Write a cadence ('off' | 'peaks'). Resolves to { skipped } (nothing read yet, or a write in
   * flight), { stale } (the account changed meanwhile), { offline }, or { ok, status, data }.
   */
  async function save(cadence) {
    if (inFlight || !account || !status || status.error) return { skipped: true };
    const mine = {};
    inFlight = mine;
    const forSession = session;
    const forAccount = account;
    changed();
    try {
      const res = await accountFetch('/api/v1/digest', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ cadence })
      });
      let data = null;
      try { data = await res.json(); } catch {}
      if (forSession !== session) return staleSave(forAccount, res.ok);
      if (res.ok) {
        readSeq++; // an older read still in flight must not overwrite what was just saved
        status = { cadence, confirmed: Boolean(data?.confirmed) };
      }
      return { ok: res.ok, status: res.status, data };
    } catch {
      return forSession !== session ? staleSave(forAccount, false) : { offline: true };
    } finally {
      if (inFlight === mine) {
        inFlight = null;
        changed();
      }
    }
  }

  return {
    get account() { return account; },
    get status() { return status; },
    get sending() { return inFlight !== null; },
    follow,
    read,
    save
  };
}
