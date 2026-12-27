/**
 * Static Editorial Views: `/privacy` & `/method`.
 */

import { ENGINE, CONTRACT, CONTRACT_VERSION, limits } from '@natal/contract';
import { el, clear } from '../lib/dom.js';

/** Where the calculation engine lives: `homepage` and `repository` in natalengine's package.json. */
export const ENGINE_HOME = 'https://natalengine.com';
export const ENGINE_SOURCE = 'https://github.com/Unforced-Dev/natalengine';

/** A new-tab link off this site. `noreferrer` keeps the page's address, which can carry birth details, here. */
export function externalLink(href, label) {
  return el('a', { href, target: '_blank', rel: 'noopener noreferrer', dataset: { native: 'true' } }, label);
}

export function renderPrivacyView(container) {
  clear(container);

  container.append(
    el('article', { className: 'prose', dataset: { view: 'privacy' } },
      el('header', { className: 'page-header' },
        el('div', {},
          el('div', { className: 'kicker' }, 'Privacy'),
          el('h1', { className: 'page-title' }, 'What we keep, and what we don’t')
        )
      ),
      el('p', {},
        'You can use everything here without an account. Charts are worked out when you open them and never stored in a database.'
      ),
      el('h2', {}, 'What stays on your device'),
      el('ul', {},
        el('li', {}, 'Signed out, your saved people, notes and settings live only in this browser.'),
        el('li', {}, 'Copying or downloading your notebook, and saving pictures of your charts, happens in your browser.')
      ),
      el('h2', {}, 'What your account keeps'),
      el('ul', {},
        el('li', {}, 'When you sign in we keep your email address, the birth details of the people you save, your notes, saved AI answers and readings, your settings, which AIs you connected, and how much of your monthly allowance you have used.'),
        el('li', {}, 'You can download all of it, or delete your account, in ', el('a', { href: '/settings' }, 'Settings'), '. Deleting removes it at once, disconnects your AIs and stops your calendar addresses. Charts already copied to another browser stay there until you clear them.')
      ),
      el('h2', {}, 'Your calendar address'),
      el('ul', {},
        el('li', {}, 'Signed in, you can make a private calendar address for a saved chart. The address holds no birth details; the calendar shows the name and the chapters, no notes.'),
        el('li', {}, 'Anyone who has the address can read that calendar. You can replace it or switch it off anytime on Now or in Settings. Removing the person switches it off too.')
      ),
      el('h2', {}, 'Share links & ?private=1'),
      el('ul', {},
        el('li', {}, 'Standard share links carry birth parameters in the query string so anyone (or any agent) can recompute the exact same chart without an account.'),
        el('li', {}, 'Turning on "Hide birth details (?private=1)" strips date, time, timezone, and place from the URL and exports. The link still carries a code made from the birth, and someone who tries enough dates and places could work it out. Exact planetary positions also uniquely encode a birth moment.'),
        el('li', {}, 'A copied Connections link leaves out both people’s names, birth details and relationship unless you choose to show them. The same code caution applies.')
      ),
      el('h2', {}, 'Your own AI & our AI'),
      el('ul', {},
        el('li', {},
          'An AI you connect can only see what you allow: your own chart if you leave it ticked, the other people you turn on in People, and the notes you mark “Let my AI read this”. Disconnect it anytime on ',
          el('a', { href: '/connect' }, 'Connect your AI'),
          '.'
        ),
        el('li', {}, 'Our gateway for Ask about this and Deep Readings sets response caching off and stores no prompt or answer after replying.')
      )
    )
  );
}

export function renderMethodView(container) {
  clear(container);

  container.append(
    el('article', { className: 'prose', dataset: { view: 'method' } },
      el('header', { className: 'page-header' },
        el('div', {},
          el('div', { className: 'kicker' }, 'Method & Sources'),
          el('h1', { className: 'page-title' }, 'How Every Number Is Computed')
        )
      ),
      el('h2', {}, 'Deterministic engine'),
      el('p', {},
        `All calculations run on ${ENGINE} (astronomy-engine VSOP87) under calculation contract ${CONTRACT} v${CONTRACT_VERSION}. Your browser, the HTTP exports (.json and .md), and the MCP tools execute the exact same code and produce byte-equal envelopes.`
      ),
      el('p', {},
        'natalengine is our open-source birth chart calculator, released under the MIT license. See ',
        externalLink(ENGINE_HOME, 'natalengine.com'),
        ' or read the code on ',
        externalLink(ENGINE_SOURCE, 'GitHub'),
        '.'
      ),
      el('h2', {}, 'Birth-time uncertainty'),
      el('p', {},
        'We never silently assume noon when a birth time is unknown. Instead, we sample across the birth-time window (exact time ±15 minutes; approximate window at 15-minute steps; unknown time across 97 samples from 00:00 to 23:59 local time, plus 3 boundary samples for timing).'
      ),
      el('ul', {},
        el('li', {}, 'Facts that stay identical across every sample are marked invariant.'),
        el('li', {}, 'Facts that flip within the window are marked time-sensitive, drawn dashed, and list all possible candidates.'),
        el('li', {}, 'Facts that would be pure guesswork (such as Rising sign, houses, Places lines, and Moon line on an unknown time) are honestly omitted.')
      ),
      el('h2', {}, 'Tropical vs. Sidereal frames'),
      el('p', {},
        'Western astrology, Human Design, and the Gene Keys profile default to the Tropical zodiac. Jyotish (Vedic astrology) uses the Lahiri (Chitrapaksha) sidereal zodiac (~24° offset). You can open a clearly badged sidereal comparison on Human Design (Lahiri, Fagan-Bradley, or True Sidereal Midpoint) at any time — no frame ever switches silently.'
      ),
      el('h2', {}, 'One sky event, one count'),
      el('p', {},
        'One moving planet seen in Western astrology, Human Design, and Jyotish is one sky event written in different notations — never independent proof. Each chapter is scored solely on its own astronomical weight and phase (threshold ≥ 0.45 for Right Now; otherwise Quiet Sky).'
      ),
      el('h2', {}, 'Editorial library & Gene Keys credit'),
      el('p', {},
        `All ${limits.CORPUS_ENTRIES} editorial entries are our own plain-English writing under CC BY 4.0. The Gene Keys pages use the standard chart terms (sphere and sequence names, Programming Partner, Codon Ring names) and the three-word Shadow · Gift · Siddhi labels for each key, by Richard Rudd. Everything written around them, and the I Ching contemplations drawn from James Legge’s 1882 public-domain text, is our own. The Gene Keys themselves are at `,
        externalLink('https://genekeys.com/', 'genekeys.com'),
        '.'
      )
    )
  );
}
