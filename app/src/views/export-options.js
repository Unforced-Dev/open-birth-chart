/**
 * Export & AI data sheet: pick scope, detail and whether the grounded tradition notes come
 * along, then download or copy the Markdown / JSON, or copy the live URL an AI can fetch.
 * Everything is built in the browser from the same contract the worker uses.
 */

import { buildEnvelope, encodeShareUrl, renderMarkdown, withInterpretations, seg } from '@natal/contract';
import { el, showToast, copyToClipboard, downloadTextFile } from '../lib/dom.js';
import { attachDialogFocus } from '../lib/dialog-focus.js';
import { getNow, getTodayIso } from '../lib/store.js';
import { loadCorpus, getContractCorpus } from '../lib/corpus.js';

/** The envelope for one choice of scope and detail, with the tradition notes hydrated when asked. */
export function buildExportEnvelope({ contractPerson, scope, system, detail, interpretations, houseSystem, hdCompare, corpus, origin, neutralNames = false }) {
  const effectiveCorpus = interpretations && corpus ? corpus : null;
  const base = {
    person: contractPerson,
    ...(neutralNames ? { neutralNames: true } : {}),
    now: getNow(),
    asOf: getTodayIso(),
    detail,
    houseSystem,
    corpus: effectiveCorpus || undefined,
    origin
  };
  const env = scope === 'system' && system
    ? buildEnvelope({ ...base, kind: 'chart', system, ...(system === 'hd' && hdCompare ? { compare: hdCompare } : {}) })
    : buildEnvelope({ ...base, kind: 'profile', ...(hdCompare ? { compare: hdCompare } : {}) });
  return effectiveCorpus ? withInterpretations(env, effectiveCorpus) : env;
}

/**
 * The header's one-click Download .md / .json: complete placements plus the tradition notes,
 * for the page you are on (one system, or all five on All Systems).
 */
export async function richExport({ contractPerson, system = null, houseSystem, hdCompare, format, neutralNames = false }) {
  try { await loadCorpus(); } catch {}
  const env = buildExportEnvelope({
    neutralNames,
    contractPerson,
    scope: system ? 'system' : 'all',
    system,
    detail: 'full',
    interpretations: true,
    houseSystem,
    hdCompare,
    corpus: getContractCorpus(),
    origin: window.location.origin
  });
  return format === 'md'
    ? renderMarkdown(env, { detail: 'full', interpretations: Boolean(getContractCorpus()) })
    : JSON.stringify(env, null, 2);
}

/** The live URL an AI can fetch for the whole profile (the server builds the same document). */
export function liveExportUrl({ contractPerson, ext, detail, interpretations, hdCompare, houseSystem = 'whole-sign', scope, system, origin }) {
  // Same options as the download: the HD frame only where it applies, and the house system.
  const one = scope === 'system' && system;
  const frame = hdCompare && (!one || system === 'hd') ? hdCompare : null;
  let url = encodeShareUrl({ route: 'chart', person: contractPerson, ext, detail, frame, origin });
  if (one) url += `&system=${encodeURIComponent(system)}`;
  if (houseSystem && houseSystem !== 'whole-sign') url += `&houseSystem=${encodeURIComponent(houseSystem)}`;
  url += interpretations ? '&interpretations=1' : '&interpretations=0';
  return url;
}

export function openExportOptions({ personRecord, contractPerson, currentSystem = null, currentLabel = 'this system', houseSystem = 'whole-sign', hdCompare = null, triggerEl = undefined }) {
  const resolvedTriggerEl = triggerEl !== undefined ? triggerEl : (document.activeElement ?? null);
  const origin = window.location.origin;
  const choice = { scope: 'all', detail: 'full', interpretations: true };

  const backdrop = el('div', {
    className: 'modal-backdrop',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': 'Export & AI data',
    dataset: { modal: 'export-options' }
  });
  const panel = el('div', { className: 'modal-panel' });

  const radio = (name, value, label, hint) => el('label', { className: 'export-choice' },
    el('input', {
      type: 'radio',
      name,
      value,
      checked: choice[name] === value,
      dataset: { exportOption: `${name}-${value}` },
      onChange: () => { choice[name] = value; refresh(); }
    }),
    el('span', {}, el('strong', {}, label), hint ? el('span', { className: 'small muted' }, ` ${hint}`) : null)
  );

  const interpBox = el('input', {
    type: 'checkbox',
    id: 'export-interpretations',
    checked: choice.interpretations,
    dataset: { exportOption: 'interpretations' },
    onChange: (e) => { choice.interpretations = e.target.checked; refresh(); }
  });
  function selectUrlPreview() {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    const sel = window.getSelection?.();
    if (!sel || !urlPreview.firstChild) return;
    if (!sel.isCollapsed && urlPreview.contains(sel.anchorNode)) return;
    const range = document.createRange();
    range.selectNodeContents(urlPreview);
    sel.removeAllRanges();
    sel.addRange(range);
  }
  const urlPreview = el('div', {
    className: 'code-preview small',
    role: 'textbox',
    'aria-readonly': 'true',
    'aria-label': 'Live export URL',
    tabindex: '0',
    title: 'Click to select full URL',
    dataset: { role: 'export-live-url' },
    onClick: selectUrlPreview,
    onKeydown: (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        selectUrlPreview();
      }
    }
  });

  const fileBase = () => `${seg(personRecord.name || 'chart')}-${choice.scope === 'system' && currentSystem ? currentSystem : 'all-systems'}-${choice.detail}${choice.interpretations ? '-notes' : ''}`;

  async function currentEnvelope() {
    let corpus = choice.interpretations ? getContractCorpus() : null;
    if (choice.interpretations && !corpus) {
      try { await loadCorpus(); } catch {}
      corpus = getContractCorpus();
    }
    return buildExportEnvelope({
      contractPerson,
      scope: choice.scope,
      system: currentSystem,
      detail: choice.detail,
      interpretations: choice.interpretations,
      houseSystem,
      hdCompare,
      corpus,
      origin
    });
  }
  const markdown = async () => renderMarkdown(await currentEnvelope(), { detail: choice.detail, interpretations: choice.interpretations && Boolean(getContractCorpus()) });
  const liveUrl = (ext) => liveExportUrl({
    contractPerson, ext, detail: choice.detail, interpretations: choice.interpretations,
    hdCompare, houseSystem, scope: choice.scope, system: currentSystem, origin
  });

  function refresh() {
    urlPreview.textContent = liveUrl('md');
  }

  const action = (key, label, fn, primary = false) => el('button', {
    type: 'button',
    className: `btn btn-sm ${primary ? 'btn-primary' : 'btn-subtle'}`,
    dataset: { exportAction: key },
    onClick: async () => {
      try {
        await fn();
      } catch (err) {
        showToast(`Export failed: ${err?.message || 'unknown error'}`);
      }
    }
  }, label);

  panel.append(
    el('div', { className: 'sheet-head' },
      el('div', {},
        el('div', { className: 'kicker' }, 'Export & AI'),
        el('h2', { className: 'sheet-title' }, 'Chart data for you or your AI')
      ),
      el('button', {
        type: 'button',
        className: 'btn btn-ghost btn-sm export-close-btn',
        'aria-label': 'Close export options',
        onClick: () => close()
      }, '× Close')
    ),
    el('div', { className: 'sheet-body stack-4' },
      el('fieldset', { className: 'export-fieldset' },
        el('legend', { className: 'field-label' }, 'Scope'),
        radio('scope', 'all', 'All 5 systems', '(complete chart)'),
        currentSystem ? radio('scope', 'system', `${currentLabel} only`) : null
      ),
      el('fieldset', { className: 'export-fieldset' },
        el('legend', { className: 'field-label' }, 'Detail'),
        radio('detail', 'standard', 'Standard', '(core placements)'),
        radio('detail', 'full', 'Full', '(every placement, aspect, channel, sphere and period)')
      ),
      el('label', { className: 'export-choice export-interp-choice', for: 'export-interpretations' },
        interpBox,
        el('span', { className: 'export-choice-copy' },
          el('strong', { className: 'small' }, 'Include reference interpretations & tradition notes'),
          el('span', { className: 'small muted' }, 'Original reference notes (CC BY 4.0) so your AI reads from the same anchors. Uncheck for raw facts only.')
        )
      ),
      el('div', { className: 'row-wrap' },
        action('md', 'Download .md', async () => {
          downloadTextFile(`${fileBase()}.md`, await markdown(), 'text/markdown;charset=utf-8');
          showToast('Markdown downloaded.');
        }, true),
        action('json', 'Download .json', async () => {
          downloadTextFile(`${fileBase()}.json`, JSON.stringify(await currentEnvelope(), null, 2), 'application/json;charset=utf-8');
          showToast('JSON downloaded.');
        }),
        action('copy-md', 'Copy Markdown', async () => {
          const ok = await copyToClipboard(await markdown());
          showToast(ok ? 'Markdown copied.' : 'Copy failed; use Download .md.');
        })
      ),
      el('div', { className: 'export-live-section' },
        el('div', { className: 'field-label' }, 'Live link an AI can fetch'),
        el('div', { className: 'export-url-wrap' }, urlPreview),
        el('p', { className: 'small muted export-privacy-note' }, 'This link carries the birth details in its address. Share it only with tools you trust.'),
        el('div', { className: 'row-wrap export-url-actions' },
          action('copy-url-md', 'Copy .md URL', async () => {
            const ok = await copyToClipboard(liveUrl('md'));
            showToast(ok ? 'Live .md URL copied.' : 'Link ready to copy.');
          }),
          action('copy-url-json', 'Copy .json URL', async () => {
            const ok = await copyToClipboard(liveUrl('json'));
            showToast(ok ? 'Live .json URL copied.' : 'Link ready to copy.');
          })
        )
      )
    )
  );
  backdrop.append(panel);
  refresh();

  let closed = false;
  let focusTrap = null;
  function close() {
    if (closed) return;
    closed = true;
    backdrop.remove();
    focusTrap?.detach();
  }
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) close();
  });
  document.body.appendChild(backdrop);
  focusTrap = attachDialogFocus(backdrop, { triggerEl: resolvedTriggerEl, onClose: close });
  return { close };
}
