/** Sign in by email: ask for a link, then say where to look for it. */

import { el, clear } from '../lib/dom.js';
import { getState } from '../lib/store.js';

/** The page to come back to after signing in: a plain path on this site, or the chart. Never a query, which can carry birth details. */
export function returnPath(raw) {
  return typeof raw === 'string' && /^\/(?!\/)[A-Za-z0-9/_-]*$/.test(raw) && raw !== '/settings' ? raw : '/chart';
}

/** Where "Sign in" links go from the page on screen, so signing in comes back to it. */
export function signInHref(pathname = globalThis.location?.pathname) {
  const back = returnPath(pathname);
  return back === '/chart' ? '/settings' : `/settings?next=${encodeURIComponent(back)}`;
}

/** Send a sign-in link. Resolves to '' when it is on its way, else to what to tell the person. */
export async function sendSignInLink(email, callbackURL) {
  const res = await fetch('/api/auth/sign-in/magic-link', {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, callbackURL })
  }).catch(() => null);
  await res?.text().catch(() => {});
  if (res?.ok) return '';
  return res?.status === 429
    ? 'Too many sign-in emails just now. Wait a minute, then try again.'
    : res?.status === 400
      ? 'That doesn’t look like an email address. Check it and try again.'
      : 'We couldn’t send the email. Try again in a minute.';
}

/** "Check your email": who it is from, how long it works, and which browser to open it in. */
export function linkSentNote(email, { why, onAgain }) {
  const { emailFrom } = getState().auth;
  const box = el('div', { className: 'stack-2', role: 'status', dataset: { role: 'link-sent' } },
    el('h3', {}, 'Check your email'),
    el('p', { className: 'small' }, 'We sent a link to ', el('strong', {}, email), ` from Open Birth Chart${emailFrom ? ` (${emailFrom})` : ''}. It works once, for 15 minutes.`),
    el('p', { className: 'small' }, el('strong', {}, 'Open it in this browser'), `, ${why}`),
    el('p', { className: 'small' }, 'Nothing after a minute? Check spam, or ',
      el('button', { type: 'button', className: 'btn-link', dataset: { action: 'send-another' }, onClick: onAgain }, 'send another'), '.')
  );
  // Local test mode has no mail: show the link it caught.
  if (['localhost', '127.0.0.1'].includes(globalThis.location?.hostname)) fetch(`/api/dev/magic-link?email=${encodeURIComponent(email)}`).then((r) => (r.ok ? r.json() : null)).then((dev) => {
    if (dev?.url) box.append(el('p', { className: 'card-sunken small' }, 'Local test link: ', el('a', { href: dev.url, dataset: { native: 'true' } }, 'Finish signing in →')));
  }).catch(() => {});
  return box;
}

/** @returns {{ root: HTMLElement, input: HTMLInputElement }} `input` is replaced when the form shows again. */
export function createSignInForm({ next = '/chart' } = {}) {
  const root = el('div', { className: 'stack-3', dataset: { role: 'sign-in-form' } });
  const form = { root, input: null };

  function ask(email = '', focus = false) {
    const error = el('p', { className: 'form-error hidden', role: 'alert' });
    const send = el('button', { type: 'submit', className: 'btn btn-primary' }, 'Email me a link');
    form.input = el('input', { type: 'email', id: 'auth-email', className: 'input', required: true, placeholder: 'you@example.com', autocomplete: 'email', value: email });
    clear(root);
    root.append(
      el('form', {
        className: 'stack-2',
        onSubmit: async (e) => {
          e.preventDefault();
          const to = form.input.value.trim();
          if (!to || send.disabled) return;
          send.disabled = true;
          error.classList.add('hidden');
          const problem = await sendSignInLink(to, next);
          send.disabled = false;
          if (problem) {
            error.textContent = problem;
            error.classList.remove('hidden');
            return;
          }
          form.input = null;
          clear(root);
          root.append(linkSentNote(to, { why: 'so the charts you saved here come with you.', onAgain: () => ask(to, true) }));
        }
      },
        el('label', { className: 'field-label', for: 'auth-email' }, 'Your email'),
        el('div', { className: 'row-wrap inline-form-row' }, form.input, send),
        error)
    );
    if (focus) form.input.focus();
  }
  ask();
  return form;
}
