/**
 * Connect your AI (`/connect` & `/connect-ai`).
 *
 * For a normal person first: where you stand, pick your AI, copy one address, try one question, what
 * your AI can see (my chart on; my notes and other people off until chosen, with a switch on every note
 * and person), and what to check when it can't. Everything technical (OAuth, RFCs, MCP tools, config files, machine links) sits folded under
 * "For developers". Connected AIs can be revoked here (`GET/DELETE /api/oauth/grants`).
 */

import { limits, encodeShareUrl, buildEnvelope, renderMarkdown, withInterpretations, withTimingSky } from '@natal/contract';
import { el, appendChildren, clear, copyToClipboard, formatIsoDateShort, showToast } from '../lib/dom.js';
import { accountFetch, getState, getActivePerson, getLivePeople, savePerson, savedBondContext, subscribe, syncPeopleWithServer, toContractPerson, getNow, getTodayIso } from '../lib/store.js';
import { accountOutageNotice } from '../components/account-outage.js';
import { signInHref } from '../components/sign-in-form.js';
import { richExport } from './export-options.js';
import { loadCorpus, getContractCorpus } from '../lib/corpus.js';

const FIRST_QUESTION = 'What is active for me this week?';

const EXAMPLE_QUESTIONS = Object.freeze([
  FIRST_QUESTION,
  'Give me a grounded overview of my chart across Astrology, Human Design, and Gene Keys.',
  'Compare my chart with [Name] in a co-founder context. What stands out?',
  'Check Lisbon, Austin, and Tokyo against my Astrocartography lines.',
  'Look at our 4-person team: what is covered and where are our blind spots?',
  'Prepare a session brief for [Client Name] from their chart, timing, and my notes.'
]);

const MCP_PROMPTS_LIST = Object.freeze([
  'my-chart-brief',
  'whats-active-now',
  'relationship-checkin',
  'relocation-check',
  'team-dynamics',
  'client-session-prep'
]);

const MCP_TOOLS_SUMMARY = Object.freeze([
  ['get_my_context', 'One-call session bootstrap: Me, timing now, last 5 notes, people & quota (≤ 1,500 tok)'],
  ['get_profile', 'Five-system chart + Annual Profection + Right Now (includeInterpretations: true adds the tradition notes)'],
  ['get_chart', 'Single system (Astrology, HD, Gene Keys, Vedic, Places)'],
  ['get_chord', 'One planet across all five notations'],
  ['get_timing', '±366-day transit chapters, Annual Profection, Dasha, HD sky & Gene Keys pulse'],
  ['get_bond', '1:1 Connection channels, synastry, Gene Keys & timing overlap'],
  ['check_places', 'Astrocartography city & relocation check (1 or 2 people)'],
  ['analyze_team', '3–8 person Human Design Team / Penta roles: who fills which, and which are open'],
  ['resolve_place', 'City geocoding, disambiguation & historical UTC offset'],
  ['list_saved_people / save_person', 'Saved People directory (respects per-person AI toggle)'],
  ['read_notes / save_note', 'Hydrated notebook (opt-in scope, AI-badged, supports team/people anchors)'],
  ['lookup_reference', 'Tradition notes (CC-BY-4.0) for editorialId, gk.N, gate.N, or natal.gk.*']
]);

// Where each AI takes the address: the only place this is written, shown above and under For developers.
// Claude: support.claude.com/en/articles/11175166 · ChatGPT: developers.openai.com/api/docs/guides/developer-mode
// and help.openai.com/en/articles/12584461 (all read 2026-12-23).
const CLAUDE_CONNECTORS = 'https://claude.ai/customize/connectors';
const AI_CHOICES = Object.freeze([
  {
    key: 'claude', name: 'Claude',
    how: () => ['On the web or desktop app, open ', strong('Customize → Connectors'), '. Press ', strong('+ Add'), ', then ', strong('Add custom connector'), '. Paste the address and sign in when asked.'],
    note: 'On Claude’s free plan you can add one.',
    after: () => ['Not using your chart? In the chat, press ', strong('+'), ', then ', strong('Connectors'), ', and check it’s on.'],
    remove: 'Remove it in Claude too, or it will keep asking you to sign in.'
  },
  {
    key: 'chatgpt', name: 'ChatGPT',
    how: () => ['Or connect it: on the web, open ', strong('Plugins'), ', press ', strong('+'), ', then ', strong('Add custom MCP server'), '. Paste the address and sign in when asked.'],
    note: 'OpenAI lists this for Business, Enterprise and Edu. If you don’t see it, copy your chart instead.',
    after: () => ['In a chat, type ', strong('@'), ' and pick Open Birth Chart.'],
    remove: 'Remove it in ChatGPT too, or it will keep asking you to sign in.'
  },
  {
    key: 'other', name: 'Another AI',
    how: () => ['Most AI apps that take a connector or “MCP server” accept the same address. Setup for Cursor, Claude Code and Gemini is under For developers.'],
    remove: 'Remove it in that app too, or it will keep asking you to sign in.'
  }
]);
const aiChoice = (key) => AI_CHOICES.find((c) => c.key === key);
const strong = (text) => el('strong', {}, text);
/** The advice for a connected AI, from the name it gave itself. */
const removeAdvice = (name) => (/claude/i.test(name) ? aiChoice('claude') : /chatgpt|openai/i.test(name) ? aiChoice('chatgpt') : aiChoice('other')).remove;

// What a connected AI was given, in plain words.
const SCOPE_WORDS = Object.freeze({
  'charts:read': 'reads charts',
  'charts:write': 'saves people',
  'notes:read': 'reads chosen notes',
  'notes:write': 'adds notes'
});

const EXAMPLE_PERSON = Object.freeze({
  date: '1990-06-15', time: { certainty: 'exact', time: '14:30' }, utcOffset: -4,
  lat: 40.7128, lon: -74.006, iana: 'America/New_York'
});

/**
 * The bond picked on the Bond page, offered only when it is with the chart on screen, both people
 * are still saved here, and the other person isn't kept private from AI; else null.
 */
function activeBond(state, active) {
  const { aId, bId } = state.bondPair || {};
  if (!aId || !bId || aId === bId || !active?.id || state.ephemeralPerson) return null;
  if (active.id !== aId && active.id !== bId) return null;
  const live = getLivePeople();
  const a = live.find((p) => p.id === aId);
  const b = live.find((p) => p.id === bId);
  if (!a || !b) return null;
  const other = a.id === active.id ? b : a;
  return other.aiAccess ? { a, b, other } : null;
}

/**
 * Markdown links an AI can read without signing in: chart (every placement), timing, and the bond
 * when one is picked. Each asks for full detail and the grounded tradition notes
 * (detail=full&interpretations=1), so the AI reads meanings from the document, not from memory.
 * Names are left out of every link (neutral=1); the birth details are what the links carry, which
 * the card says out loud.
 */
export function chartLinks({ origin, person = null, bond = null }) {
  let cp = null;
  try { cp = person ? toContractPerson(person) : null; } catch { cp = null; }
  const example = !cp;
  const who = cp || EXAMPLE_PERSON;
  const url = (route, ext, extra = {}) => encodeShareUrl({ route, ext, person: who, origin, neutral: true, ...extra });
  let bondMd = null;
  if (bond && !example) {
    try {
      bondMd = encodeShareUrl({
        route: 'bond', ext: 'md', origin, neutral: true, detail: 'full', interpretations: 1,
        a: toContractPerson(bond.a), b: toContractPerson(bond.b), context: savedBondContext(bond.a, bond.b)
      });
    } catch { bondMd = null; }
  }
  return {
    example,
    chart: url('chart', 'md', { detail: 'full', interpretations: 1 }),
    chartJson: url('chart', 'json'),
    timing: url('timing', 'md', { detail: 'full', interpretations: 1 }),
    bond: bondMd
  };
}

/** The person the copy buttons use: the chart on screen without its name, or the example chart. */
function anonymousPerson(person) {
  let cp = null;
  try { cp = person ? toContractPerson(person) : null; } catch { cp = null; }
  if (!cp) return { person: EXAMPLE_PERSON, example: true };
  const { name, ...rest } = cp;
  return { person: rest, example: false };
}

/**
 * The whole chart, every placement and every grounded tradition note, as one Markdown paste, for an
 * AI that cannot open links. No name (the same as the links); built in the browser.
 */
export async function chartWithMeanings({ person }) {
  return richExport({ contractPerson: anonymousPerson(person).person, format: 'md', neutralNames: true });
}

/**
 * What is active now (chapters, Dasha, today's sky, Human Design and Gene Keys transits) with the
 * notes for each, as one paste: the same document as the timing link.
 */
export async function timingWithMeanings({ person, origin }) {
  try { await loadCorpus(); } catch {}
  const corpus = getContractCorpus();
  const who = anonymousPerson(person).person;
  let env = buildEnvelope({
    kind: 'timing', person: who, now: getNow(), asOf: getTodayIso(),
    detail: 'full', corpus: corpus || undefined, neutralNames: true, origin
  });
  if (corpus) env = withInterpretations(env, corpus);
  env = withTimingSky(env, who, { corpus, detail: 'full' });
  return renderMarkdown(env, { detail: 'full', interpretations: Boolean(corpus) });
}

/**
 * Copy text that takes a moment to build. Safari only lets a page write to the clipboard inside the
 * click, so the text goes to the clipboard as a promise; elsewhere, or if that is refused, it is
 * copied once built.
 */
async function copyWhenBuilt(build) {
  const text = build();
  if (typeof ClipboardItem === 'function' && navigator.clipboard?.write) {
    try {
      const blob = text.then((t) => new Blob([t], { type: 'text/plain' }));
      blob.catch(() => {}); // a build failure is reported below, through `await text`
      await navigator.clipboard.write([new ClipboardItem({ 'text/plain': blob })]);
      return true;
    } catch {}
  }
  return copyToClipboard(await text);
}

const step = (n, title, ...body) =>
  el('section', { className: 'card stack-3 connect-step', dataset: { role: `connect-step-${n}` } },
    el('h2', { className: 'serif connect-step-title' },
      el('span', { className: 'connect-step-num', 'aria-hidden': 'true' }, String(n)),
      title
    ),
    ...body
  );

export function renderConnectView(container) {
  clear(container);
  const state = getState();
  const origin = window.location.origin;
  const mcpUrl = `${origin}/mcp`;
  const llmsUrl = `${origin}/llms.txt`;
  const active = getActivePerson();

  // Ready-to-paste links for any AI: the chart on screen, never its name (neutral=1). Without a chart
  // yet, an example chart, and the card says so.
  const bond = activeBond(state, active);
  const links = chartLinks({ origin, person: active, bond });
  const exampleMd = links.chart;
  const exampleJson = links.chartJson;

  const header = el('header', { className: 'page-header' },
    el('div', {},
      el('h1', { className: 'page-title' }, 'Connect your AI'),
      el('p', { className: 'page-subtitle' }, 'Let Claude, ChatGPT or another AI read your chart, so it answers from your real placements. It takes about a minute.')
    )
  );

  // Where you stand: one sentence, and at most one thing to press
  const statusHost = el('div', { className: 'connect-status', role: 'status', dataset: { role: 'connect-status' } });
  let statusShown = null;
  const retrySync = () => {
    const btn = el('button', {
      type: 'button', className: 'btn btn-subtle btn-sm', dataset: { action: 'retry-connect-sync' },
      onClick: () => {
        btn.disabled = true;
        syncPeopleWithServer().catch(() => null).then((ok) => {
          btn.disabled = false;
          showToast(ok ? 'Saved to your account.' : 'Couldn’t save just now. Try again.');
        });
      }
    }, 'Try again');
    return btn;
  };
  function drawStatus() {
    const { auth, peopleRead, syncFailed } = getState();
    const people = getLivePeople().filter((p) => !String(p.id).startsWith('sample-'));
    const me = people.find((p) => p.isSelf);
    const link = (href, text) => el('a', { href, className: 'btn btn-subtle btn-sm' }, text);
    const [key, line, button] = !auth.loaded || auth.unreachable || auth.offline || (auth.authenticated && (!peopleRead || (syncFailed && !people.length))) ? ['wait']
      : auth.authenticated && syncFailed ? ['unsaved', 'Not saved to your account yet.', retrySync]
      : !people.length ? auth.authenticated
          ? ['none', 'First, enter your birth details.', () => link('/', 'Enter them')]
          : ['none', 'First, enter your birth details. Already have an account? Sign in.', () => el('span', { className: 'row-wrap' }, link('/', 'Enter them'), link(signInHref('/connect'), 'Sign in'))]
        : !me ? ['unmarked', 'None of your charts is marked as you.', () => link('/people', 'Choose yours in People')]
          : !auth.authenticated ? [`out ${me.name}`, `${me.name}’s chart is in this browser. You’ll sign in when your AI asks.`]
            : !me.aiAccess ? [`hidden ${me.id}`, 'Your chart is hidden from AI.', () => el('button', {
                type: 'button', className: 'btn btn-primary btn-sm', dataset: { action: 'let-ai-see-me' },
                onClick: () => {
                  const now = getLivePeople().find((p) => p.id === me.id);
                  if (now?.isSelf) savePerson({ ...now, aiAccess: true }, { makeActive: false });
                }
              }, 'Let my AI see it')]
              : [`ready ${me.name}`, `Ready. Your AI can see ${me.name}’s chart.`];
    if (key === statusShown) return;
    statusShown = key;
    clear(statusHost);
    statusHost.classList.toggle('hidden', !line);
    if (line) appendChildren(statusHost, [el('span', {}, line), button?.()]);
  }

  // For an AI that can't open links: the whole document, meanings included, in one paste.
  const copyDoc = (label, action, build, done, failed, kind = 'btn-subtle') => {
    const btn = el('button', {
      type: 'button',
      className: `btn ${kind} btn-sm`,
      dataset: { action },
      onClick: async () => {
        btn.disabled = true;
        try {
          const ok = await copyWhenBuilt(() => build({ person: active, origin }));
          showToast(ok ? done : failed);
        } catch {
          showToast('Couldn’t build the chart just now. Try again.');
        } finally {
          btn.disabled = false;
        }
      }
    }, label);
    return btn;
  };
  const copyChart = (label, action, kind) => copyDoc(label, action, chartWithMeanings, 'Chart and meanings copied. Paste them into your AI.',
    'Couldn’t copy just now. Try again, or use Download .md on your chart page.', kind);

  // 1. Pick your AI
  let chosen = AI_CHOICES[0].key;
  const howHost = el('div', { className: 'stack-2', dataset: { role: 'connect-how' } });
  const afterText = el('p', { className: 'small', dataset: { role: 'connect-after' } });
  const pickButtons = AI_CHOICES.map((c) => el('button', {
    type: 'button',
    className: 'connect-pick',
    'aria-pressed': 'false',
    dataset: { action: 'pick-ai', ai: c.key },
    onClick: () => { chosen = c.key; drawPick(); }
  }, c.name));
  function drawPick() {
    for (const b of pickButtons) b.setAttribute('aria-pressed', String(b.dataset.ai === chosen));
    const { how, note, after } = aiChoice(chosen);
    clear(howHost);
    appendChildren(howHost, [
      // Until a ChatGPT Plus account is known to connect, the copy comes first: it works on every plan.
      chosen === 'chatgpt' ? el('p', { className: 'small' }, 'Copy your chart and paste it into a chat. This works on every plan.') : null,
      chosen === 'chatgpt' ? el('div', {}, copyChart('Copy my chart for ChatGPT', 'copy-chart-chatgpt', 'btn-primary')) : null,
      el('p', { className: 'small' }, ...how()),
      note ? el('p', { className: 'small muted' }, note) : null,
      chosen === 'claude' ? el('div', {}, el('a', { href: CLAUDE_CONNECTORS, target: '_blank', rel: 'noopener noreferrer', className: 'btn btn-subtle btn-sm', dataset: { native: 'true', action: 'open-claude' } }, 'Open Claude’s connectors')) : null
    ]);
    clear(afterText);
    appendChildren(afterText, after ? after() : []);
    afterText.classList.toggle('hidden', !after);
  }
  const pickStep = step(1, 'Pick your AI',
    el('div', { className: 'connect-pick-row', role: 'group', 'aria-label': 'Your AI' }, ...pickButtons),
    howHost
  );

  // 2. Copy one address
  const addressStep = step(2, 'Copy this address',
    el('div', { className: 'row-between card-sunken', dataset: { role: 'mcp-url-box' } },
      el('code', { className: 'mono', dataset: { role: 'mcp-url' } }, mcpUrl),
      el('button', {
        type: 'button',
        className: 'btn btn-primary btn-sm',
        dataset: { action: 'copy-mcp-url' },
        onClick: async () => {
          const ok = await copyToClipboard(mcpUrl);
          showToast(ok ? 'Address copied. Paste it into your AI.' : 'Copy the address above.');
        }
      }, 'Copy address')
    ),
    el('p', { className: 'small muted' }, 'Your AI opens a page here to sign in and choose what it can see. Stays connected for 6 months; reconnect any time.')
  );

  // 3. Try one question
  const copyQuestion = (q, idx) => el('button', {
    type: 'button',
    className: 'connect-prompt-chip',
    dataset: { action: 'copy-example-prompt', promptIndex: String(idx) },
    onClick: async () => {
      const ok = await copyToClipboard(q);
      showToast(ok ? 'Question copied. Paste it into your AI.' : 'Copy the question above.');
    }
  },
    el('span', {}, q),
    el('span', { className: 'connect-prompt-copy' }, 'Copy')
  );
  const tryStep = step(3, 'Try one question',
    copyQuestion(FIRST_QUESTION, 0),
    afterText,
    el('details', { className: 'interpretation-disclosure', dataset: { role: 'connect-more-questions' } },
      el('summary', { className: 'interpretation-summary' }, 'More questions'),
      el('div', { className: 'connect-prompt-grid' },
        ...EXAMPLE_QUESTIONS.slice(1).map((q, i) => copyQuestion(q, i + 1))
      )
    )
  );

  // Or paste a link: no connector needed.
  const linkRow = (label, url, action) => el('div', { className: 'connect-md-row', dataset: { role: `md-link-${action}` } },
    el('div', { className: 'connect-md-text' },
      el('strong', { className: 'small' }, label),
      el('code', { className: 'mono connect-md-url' }, url)
    ),
    el('button', {
      type: 'button',
      className: 'btn btn-subtle btn-sm',
      dataset: { action: `copy-md-${action}` },
      onClick: async () => {
        const ok = await copyToClipboard(url);
        showToast(ok ? 'Link copied. Paste it into your AI.' : 'Copy the link above.');
      }
    }, 'Copy link')
  );
  const copyRow = el('div', { className: 'connect-copy-full', dataset: { role: 'connect-copy-full' } },
    el('p', { className: 'small' }, 'AI can’t open links? Copy the whole chart instead: every placement plus the tradition notes that explain it, so your AI reads the meanings rather than guessing.'),
    el('div', { className: 'row-wrap' },
      copyChart('Copy full chart + meanings', 'copy-full-chart'),
      copyDoc('Copy what’s active now + meanings', 'copy-full-timing', timingWithMeanings, 'What’s active now copied, with meanings. Paste it into your AI.',
        'Couldn’t copy just now. Try again, or paste the “What’s active now” link above.')
    )
  );

  const mdCard = el('section', { className: 'card stack-3', dataset: { role: 'connect-md-links' } },
    el('h2', { className: 'serif' }, 'Or copy a chart link to paste into any AI'),
    el('p', { className: 'small' }, links.example
      ? 'No connector needed: paste a link into any AI chat and it reads the whole chart as text. This uses an example chart until you enter yours.'
      : `No connector needed: paste a link into any AI chat and it reads the whole chart as text. These links are for ${active?.name ? `${active.name}’s chart` : 'the chart on screen'}.`),
    el('div', { className: 'stack-2' },
      linkRow('Chart', links.chart, 'chart'),
      linkRow('What’s active now', links.timing, 'timing'),
      links.bond ? linkRow(bond.other.name ? `Bond with ${bond.other.name}` : 'Bond', links.bond, 'bond') : null
    ),
    el('p', { className: 'small muted' }, 'Each link includes the tradition notes for every placement, so your AI can check what a placement means instead of guessing.'),
    copyRow,
    links.example
      ? el('p', { className: 'small' }, el('a', { href: '/', className: 'btn-link' }, 'Enter your birth details →'))
      : el('p', { className: 'small muted', dataset: { role: 'md-link-privacy' } },
        links.bond
          ? 'These links and copies carry birth dates, times, and places (no names), so only paste them into an AI you trust.'
          : 'These links and copies carry your birth date, time, and place (no name), so only paste them into an AI you trust.')
  );

  // What your AI can see
  const seeRow = (title, state_, text) => el('div', { className: 'connect-see-row' },
    el('div', { className: 'connect-see-head' },
      el('strong', {}, title),
      el('span', { className: `badge${state_ === 'Ticked' ? ' badge-on' : ''}` }, state_)
    ),
    el('p', { className: 'small muted' }, text)
  );
  const privacyCard = el('section', { className: 'card stack-3', dataset: { role: 'connect-privacy' } },
    el('h2', { className: 'serif' }, 'What your AI can see'),
    el('p', { className: 'small' }, 'You choose on the page your AI opens when you connect.'),
    el('div', { className: 'connect-see-grid' },
      seeRow('My chart', 'Ticked', 'Your own chart. Leaving it ticked shows it to every AI you connect. You can hide it again in People.'),
      seeRow('My notes', 'Off until you choose', 'If you tick this, your AI reads only notes you mark “Let my AI read this”.'),
      seeRow('Other people', 'Hidden', 'Turn them on one at a time in People.')
    ),
    el('p', { className: 'small muted' }, 'To change what you ticked, disconnect and connect again.')
  );

  // Connected AIs & revocation
  const grantsHost = el('section', { className: 'card stack-3', dataset: { role: 'oauth-grants' } },
    el('h2', { className: 'serif' }, 'Connected AIs')
  );

  if (state.auth.unreachable) {
    grantsHost.append(accountOutageNotice({
      what: 'Your connected AIs',
      onBack: () => container.isConnected && renderConnectView(container)
    }));
  } else if (!state.auth.authenticated) {
    grantsHost.append(
      el('p', { className: 'small muted' }, 'Sign in to see the AIs you connected and to disconnect one.'),
      el('div', {}, el('a', { href: signInHref('/connect'), className: 'btn btn-subtle btn-sm' }, 'Sign in'))
    );
  } else {
    const listWrap = el('div', { className: 'stack-2' },
      el('p', { className: 'small muted' }, 'Loading your connected AIs…')
    );
    grantsHost.append(listWrap);

    const loadGrants = async () => {
      const data = await accountFetch('/api/oauth/grants').then((r) => (r.ok ? r.json() : null)).catch(() => null);
      clear(listWrap);
      if (!Array.isArray(data?.grants)) {
        // Never "none connected" when we don't know.
        listWrap.append(
          el('p', { className: 'small', role: 'status' }, 'Can’t load your connected AIs right now.'),
          el('div', {}, el('button', { type: 'button', className: 'btn btn-subtle btn-sm', dataset: { action: 'retry-grants' }, onClick: loadGrants }, 'Try again'))
        );
        return;
      }
      if (!data.grants.length) {
        listWrap.append(el('p', { className: 'small muted' }, 'No AI is connected yet.'));
        return;
      }
      for (const g of data.grants) {
        const name = g.clientName || g.clientId;
        const words = (g.scope || []).map((s) => SCOPE_WORDS[s]).filter(Boolean);
        const since = g.createdAt ? `Connected ${formatIsoDateShort(new Date(g.createdAt * 1000).toISOString())}` : null;
        listWrap.append(
          el('div', { className: 'card-sunken row-between', dataset: { role: 'connected-ai' } },
            el('div', {},
              strong(name),
              el('div', { className: 'small muted', title: (g.scope || []).join(' ') }, [words.length ? words.join(', ') : 'Nothing allowed', since].filter(Boolean).join(' · '))
            ),
            el('button', {
              type: 'button',
              className: 'btn btn-danger btn-sm',
              onClick: async (e) => {
                e.currentTarget.disabled = true;
                const res = await accountFetch(`/api/oauth/grants/${encodeURIComponent(g.id)}`, { method: 'DELETE' }).catch(() => null);
                showToast(res?.ok ? `Disconnected ${name}. ${removeAdvice(name)}` : 'Couldn’t disconnect it just now. Try again.', 7000);
                loadGrants();
              }
            }, 'Disconnect')
          )
        );
      }
    };
    loadGrants();
  }

  // When it doesn't work
  const signedInAs = state.auth.user?.email;
  const helpCard = el('details', { className: 'card connect-help', dataset: { role: 'connect-help' } },
    el('summary', { className: 'interpretation-summary' }, 'My AI can’t see my chart'),
    el('div', { className: 'stack-3 connect-dev-body' },
      el('ol', { className: 'small' },
        el('li', {}, 'In ', el('a', { href: '/people' }, 'People'), ', your card should say ', strong('Me'), ', with “Let my AI see my chart” on.'),
        el('li', {}, `You may have signed in with a different email. ${signedInAs ? `You’re signed in here as ${signedInAs}.` : 'You’re not signed in here.'}`),
        el('li', {}, 'In Claude, press ', strong('+'), ' in the chat, then ', strong('Connectors'), ', and check it’s on. In ChatGPT, type ', strong('@'), '.')
      ),
      el('div', {},
        el('h3', {}, 'It stopped working'),
        el('p', { className: 'small' }, 'Disconnect it here, remove it in your AI, then connect again.'))
    )
  );

  // For developers: everything technical, folded.
  const claudeCliCmd = `claude mcp add --transport http open-birth-chart ${mcpUrl}`;
  const cursorMcpJson = JSON.stringify({ mcpServers: { 'open-birth-chart': { url: mcpUrl } } }, null, 2);
  const setupCards = [
    {
      name: 'Claude & Claude Code',
      badge: 'Claude.ai · Desktop · CLI',
      steps: [...aiChoice('claude').how(), ' In the Claude Code CLI, run:'],
      snippet: claudeCliCmd,
      snippetLabel: 'Copy Claude Code command',
      snippetToast: 'Claude Code command copied.'
    },
    {
      name: 'Cursor',
      badge: '~/.cursor/mcp.json',
      steps: 'Add this remote HTTP server to ~/.cursor/mcp.json (or .cursor/mcp.json in your project) and sign in when prompted:',
      snippet: cursorMcpJson,
      snippetLabel: 'Copy Cursor mcp.json',
      snippetToast: 'Cursor mcp.json snippet copied.'
    },
    {
      name: 'ChatGPT',
      badge: 'Business · Enterprise · Edu',
      steps: aiChoice('chatgpt').how()
    },
    {
      name: 'Gemini & Any MCP Client',
      badge: 'OAuth 2.1 + PKCE',
      steps: 'Connect Gemini CLI / MCP extensions or any Streamable HTTP MCP client to /mcp using RFC 9728 discovery (/.well-known/oauth-protected-resource) and RFC 8707 resource validation.'
    }
  ];

  const devBody = el('div', { className: 'stack-4 connect-dev-body' },
    el('p', { className: 'small' },
      `The address is a remote MCP server (Streamable HTTP) with OAuth 2.1 + PKCE sign-in. ${limits.MCP_UNITS_PER_MONTH.toLocaleString()} chart units per UTC month are included on every plan; a chart unit is 1 chart calculation or profile read (place lookups, saved-people listing, notes and editorial reads cost 0 units).`
    ),
    el('div', { className: 'connect-clients-grid', dataset: { role: 'connect-client-cards' } },
      ...setupCards.map((c) =>
        el('article', { className: 'connect-client-card' },
          el('div', { className: 'row-between' },
            el('strong', {}, c.name),
            el('span', { className: 'badge' }, c.badge)
          ),
          el('p', { className: 'small muted' }, ...[c.steps].flat()),
          c.snippet
            ? el('div', { className: 'connect-snippet-box' },
                el('pre', { className: 'connect-snippet-code mono' }, c.snippet),
                el('button', {
                  type: 'button',
                  className: 'btn btn-subtle btn-sm',
                  dataset: { action: 'copy-client-snippet', client: c.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') },
                  onClick: async () => {
                    const ok = await copyToClipboard(c.snippet);
                    showToast(ok ? c.snippetToast : 'Copy the snippet above.');
                  }
                }, c.snippetLabel)
              )
            : null
        )
      )
    ),
    el('p', { className: 'small' },
      el('strong', {}, 'Scopes: '),
      el('code', { className: 'mono' }, 'charts:read'), ' and ',
      el('code', { className: 'mono' }, 'charts:write'), ' are ticked by default on the consent page; ',
      el('code', { className: 'mono' }, 'notes:read'), ' and ',
      el('code', { className: 'mono' }, 'notes:write'), ' are opt-in. Only saved people marked "Let my AI see this person" and notes marked "Let my AI read this" are ever exposed.'
    ),
    el('div', { className: 'stack-2', dataset: { role: 'connect-capabilities' } },
      el('h3', { className: 'small' }, `${MCP_TOOLS_SUMMARY.length} tools · ${MCP_PROMPTS_LIST.length} prompts · 6 resources`),
      el('div', { className: 'table-scroll' },
        el('table', { className: 'facts-table' },
          el('thead', {}, el('tr', {}, el('th', {}, 'Tool'), el('th', {}, 'What it does'))),
          el('tbody', {},
            ...MCP_TOOLS_SUMMARY.map(([tool, desc]) =>
              el('tr', {}, el('td', { className: 'mono small' }, tool), el('td', { className: 'small' }, desc))
            )
          )
        )
      ),
      el('div', { className: 'small' }, el('strong', {}, 'Prompts: '), el('span', { className: 'mono muted' }, MCP_PROMPTS_LIST.join(' · '))),
      el('div', { className: 'small' }, el('strong', {}, 'Resources: '), el('span', { className: 'mono muted' }, 'natal://me/context · natal://people · natal://me/profile · natal://notes/recent · natal://account · ui://open-human-design/chart'))
    ),
    el('div', { className: 'stack-2' },
      el('h3', { className: 'small' }, 'Links without sign-in'),
      el('p', { className: 'small muted' }, 'Add .md or .json to /chart, /timing, or /bond. Every response uses the same deterministic natal.calc/1 envelope id as the screen. Add detail=full for every placement, aspect and Dasha period, and interpretations=1 for the matching tradition notes (original, CC BY 4.0).'),
      el('div', { className: 'code-preview' }, `${exampleMd}\n\n${exampleJson}`),
      el('div', { className: 'row-wrap' },
        el('a', { href: exampleMd, target: '_blank', rel: 'noopener', className: 'btn btn-subtle btn-sm', dataset: { native: 'true' } }, 'Open .md'),
        el('a', { href: exampleJson, target: '_blank', rel: 'noopener', className: 'btn btn-subtle btn-sm', dataset: { native: 'true' } }, 'Open .json'),
        el('a', { href: llmsUrl, target: '_blank', rel: 'noopener', className: 'btn btn-subtle btn-sm', dataset: { native: 'true' } }, 'Read /llms.txt')
      )
    )
  );

  const devCard = el('details', { className: 'card connect-dev', dataset: { role: 'connect-developers' } },
    el('summary', { className: 'interpretation-summary' }, 'For developers'),
    devBody
  );

  container.append(
    el('div', { className: 'stack-5', dataset: { view: 'connect' } },
      header,
      statusHost,
      el('div', { className: 'connect-steps' }, pickStep, addressStep, tryStep),
      mdCard,
      privacyCard,
      grantsHost,
      helpCard,
      devCard
    )
  );
  drawPick();
  drawStatus();
  const unsub = subscribe(() => {
    if (!statusHost.isConnected) { unsub(); return; }
    drawStatus();
  });
}
