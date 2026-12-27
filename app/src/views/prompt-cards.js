/**
 * Reusable Prompt Card Sheet.
 *
 * Four task-scoped cards:
 *   - 'chapter'  (≤ 450 tokens)
 *   - 'chord'    (≤ 450 tokens)
 *   - 'plate'    (≤ 1,100 tokens)
 *   - 'bond'     (≤ 1,100 tokens)
 *
 * Powered directly by `@natal/contract`'s `renderPromptCard` so the preview
 * IS the exact payload copied to the clipboard. The envelope is hydrated with the grounded
 * tradition notes, so the card carries what each placement means, not just its numbers.
 */

import { renderPromptCard, withInterpretations, CARD_TOKEN_LIMIT, CARD_TOKEN_LIMIT_WITH_MEANINGS } from '@natal/contract';
import { el, clear, copyToClipboard, showToast } from '../lib/dom.js';
import { getState } from '../lib/store.js';
import { loadCorpus, getContractCorpus } from '../lib/corpus.js';

/** The envelope with its tradition notes, when the notes are loaded; else as given. */
export function withCardNotes(envelope) {
  const corpus = getContractCorpus();
  if (!corpus) return envelope;
  try { return withInterpretations(envelope, corpus); } catch { return envelope; }
}

const TASK_TITLES = Object.freeze({
  chapter: 'Active Chapter Prompt Card',
  chord: 'Planetary Chord Prompt Card',
  plate: 'Single Plate Prompt Card',
  bond: '1:1 Bond Prompt Card'
});

export function estimateTokens(text) {
  return Math.ceil(String(text || '').length / 4);
}

/**
 * Open the Prompt Card modal sheet.
 * @param {object} opts
 * @param {'chapter'|'plate'|'chord'|'bond'} opts.task
 * @param {object} opts.envelope  Matching natal.calc/1 envelope
 * @param {string|null} [opts.chapterId]
 */
export function openPromptCardSheet({ task, envelope: rawEnvelope, chapterId = null }) {
  const { prefs } = getState();
  let envelope = withCardNotes(rawEnvelope);
  let names = prefs.promptCardNames || 'first-name';
  let includeBirth = false;

  const backdrop = el('div', {
    className: 'modal-backdrop',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': TASK_TITLES[task] || 'Prompt Card',
    dataset: { modal: 'prompt-card', task }
  });

  const panel = el('div', { className: 'modal-panel' });
  const closeBtn = el('button', {
    type: 'button',
    className: 'btn btn-ghost btn-sm',
    'aria-label': 'Close prompt card',
    onClick: close
  }, 'Close');

  const head = el('div', { className: 'sheet-head' },
    el('div', {},
      el('div', { className: 'kicker' }, 'Copy for AI (Claude, ChatGPT)'),
      el('h2', { className: 'sheet-title' }, TASK_TITLES[task] || 'Prompt Card')
    ),
    closeBtn
  );

  const body = el('div', { className: 'sheet-body' });
  const tokenBadge = el('span', { className: 'badge tabular', dataset: { role: 'token-count' } });
  const previewPre = el('pre', { className: 'code-preview', dataset: { role: 'prompt-card-preview' } });

  function renderCardText() {
    let text = '';
    try {
      text = renderPromptCard(envelope, {
        task,
        chapterId,
        names,
        includeBirth
      });
    } catch (err) {
      text = `Could not build prompt card: ${err?.message || 'unknown error'}`;
    }
    const tokens = estimateTokens(text);
    const ceiling = (/\nmeanings:\n/.test(text) ? CARD_TOKEN_LIMIT_WITH_MEANINGS[task] : CARD_TOKEN_LIMIT[task]) || 1100;
    previewPre.textContent = text;
    tokenBadge.textContent = `~${tokens} tokens (limit ≤ ${ceiling})`;
    tokenBadge.dataset.tokens = String(tokens);
    tokenBadge.dataset.limit = String(ceiling);
    return text;
  }

  const neutralCheckbox = el('input', {
    type: 'checkbox',
    id: 'pc-neutral-names',
    checked: names === 'neutral',
    onChange: (e) => {
      names = e.target.checked ? 'neutral' : 'first-name';
      renderCardText();
    }
  });

  const birthCheckbox = el('input', {
    type: 'checkbox',
    id: 'pc-include-birth',
    checked: includeBirth,
    onChange: (e) => {
      includeBirth = e.target.checked;
      renderCardText();
    }
  });

  const switches = el('div', { className: 'card-sunken' },
    el('label', { className: 'switch-row', for: 'pc-neutral-names' },
      el('span', {},
        el('strong', {}, 'Use neutral names'),
        el('div', { className: 'small muted' }, 'Replaces first names with "Person A" / "Person B".')
      ),
      neutralCheckbox
    ),
    el('label', { className: 'switch-row', for: 'pc-include-birth' },
      el('span', {},
        el('strong', {}, 'Include birth date, time & place'),
        el('div', { className: 'small muted' }, 'Off by default. Derived placements are already included.')
      ),
      birthCheckbox
    )
  );

  const copyBtn = el('button', {
    type: 'button',
    className: 'btn btn-primary',
    dataset: { action: 'copy-prompt-card' },
    onClick: async () => {
      const text = previewPre.textContent || '';
      const ok = await copyToClipboard(text);
      showToast(ok ? 'Prompt card copied to clipboard.' : 'Selected text ready to copy.');
    }
  }, 'Copy for AI');

  const metaRow = el('div', { className: 'row-between' },
    el('span', { className: 'small muted' }, 'Preview is the exact text copied. It includes the tradition notes for what’s on the card, so your AI reads the meanings instead of guessing.'),
    tokenBadge
  );

  const footerRow = el('div', { className: 'row-between' },
    el('a', { href: '/connect', className: 'small', onClick: close }, 'Skip copying: connect MCP once →'),
    copyBtn
  );

  clear(body);
  body.append(switches, metaRow, previewPre, footerRow);
  panel.append(head, body);
  backdrop.append(panel);

  renderCardText();
  // The notes may still be loading: once they arrive, the card is rebuilt with them.
  if (!getContractCorpus()) {
    loadCorpus().then(() => {
      if (!backdrop.isConnected) return;
      envelope = withCardNotes(rawEnvelope);
      renderCardText();
    }).catch(() => {});
  }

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
  copyBtn.focus();
  return { close };
}
