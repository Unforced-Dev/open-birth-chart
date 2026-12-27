/**
 * The share sheet: one link for a chart or a bond, with a switch each for birth details and names.
 */
import { encodeShareUrl } from '@natal/contract';
import { el, copyToClipboard, showToast } from '../lib/dom.js';

/**
 * @param {object} link  `encodeShareUrl` options (route, people, their refs, frame, context)
 * @param {{ hideDetails?: boolean, hideNames?: boolean }} start  how the two switches start
 */
export function openShareSheet(link, { hideDetails = false, hideNames = false } = {}) {
  const isBond = link.route === 'bond';
  const hide = { details: hideDetails, names: hideNames };
  const linkFor = (ext = '') => encodeShareUrl({
    ...link, ext, private: hide.details, neutral: hide.names, origin: window.location.origin
  });

  const backdrop = el('div', {
    className: 'modal-backdrop',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': 'Share & Agent Links',
    dataset: { modal: 'share-sheet' }
  });
  const urlBox = el('div', { className: 'code-preview', dataset: { role: 'share-url-preview' } });
  const jsonLink = el('a', { target: '_blank', rel: 'noopener', className: 'btn btn-subtle btn-sm', dataset: { native: 'true' } }, 'Open .json');
  const mdLink = el('a', { target: '_blank', rel: 'noopener', className: 'btn btn-subtle btn-sm', dataset: { native: 'true' } }, 'Open .md');
  const machineLinks = el('div', { className: 'row-wrap', dataset: { role: 'share-machine-links' } }, jsonLink, mdLink);
  const privateNote = el('p', { className: 'small muted' }, isBond
    ? 'This link leaves out names, birth details and how you are related, so it opens only where both people are already saved. It still carries a code for each person, made from their birth details. Someone who tries enough dates and places could work the birth out.'
    : 'This link leaves out the date, time and place, so it opens only where this person is already saved. It still carries a code made from them. Someone who tries enough dates and places could work the birth out.'
  );

  const hideInput = (key, id) => el('input', {
    type: 'checkbox',
    id,
    checked: hide[key],
    dataset: { option: `hide-${key}` },
    onChange: (e) => {
      hide[key] = e.target.checked;
      update();
    }
  });
  const detailsInput = hideInput('details', 'sh-private');
  const namesInput = hideInput('names', 'sh-neutral');

  function update() {
    // A private link never carries names, so that switch shows on and locked until details are shown.
    namesInput.disabled = hide.details;
    namesInput.checked = hide.details || hide.names;
    urlBox.textContent = linkFor();
    privateNote.classList.toggle('hidden', !hide.details);
    // Without birth details there is nothing for .json or .md to compute from, so there is no link.
    for (const [a, ext] of [[jsonLink, 'json'], [mdLink, 'md']]) {
      if (hide.details) a.removeAttribute('href');
      else a.setAttribute('href', linkFor(ext));
    }
    machineLinks.classList.toggle('hidden', hide.details);
  }

  const switchRow = (input, title, text) => el('label', { className: 'switch-row', for: input.id },
    el('span', {}, el('strong', {}, title), el('div', { className: 'small muted' }, text)),
    input
  );

  backdrop.append(el('div', { className: 'modal-panel' },
    el('div', { className: 'sheet-head' },
      el('div', {},
        el('div', { className: 'kicker' }, 'Share & Machine Links'),
        el('h2', { className: 'sheet-title' }, 'Share Link')
      ),
      el('button', { type: 'button', className: 'btn btn-ghost btn-sm', onClick: close }, 'Close')
    ),
    el('div', { className: 'sheet-body' },
      el('div', { className: 'card-sunken' },
        switchRow(detailsInput, 'Hide birth details (private link)', isBond
          ? 'Leaves both people’s birth date, time, and place out of the link.'
          : 'Uses ?private=1 and removes date, time, and place from the query string.'),
        switchRow(namesInput, isBond ? 'Hide names' : 'Neutral names', isBond
          ? 'Leaves both names out of the link.'
          : 'Omits the display name from the link (?neutral=1).')
      ),
      privateNote,
      urlBox,
      el('div', { className: 'row-between' },
        machineLinks,
        el('div', { className: 'row-wrap' },
          el('button', {
            type: 'button',
            className: 'btn btn-primary btn-sm',
            dataset: { action: 'copy-share-link' },
            onClick: async () => {
              const ok = await copyToClipboard(linkFor());
              showToast(ok ? 'Share link copied.' : 'Link ready to copy.');
            }
          }, 'Copy share link')
        )
      )
    )
  ));
  update();

  function onKey(e) {
    if (e.key === 'Escape') close();
  }
  function close() {
    document.removeEventListener('keydown', onKey);
    backdrop.remove();
  }
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) close();
  });
  document.addEventListener('keydown', onKey);
  document.body.appendChild(backdrop);
}
