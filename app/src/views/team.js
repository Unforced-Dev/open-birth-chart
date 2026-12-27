/**
 * Team / Penta Group Analysis (`/team`, integrated with Connections via
 * `1:1 | Group (Penta)` mode toggle).
 *
 * Uses `natalengine`'s `analyzePenta` for 3–8 people:
 * - Select saved people via checkboxes + quick-add inline member rows
 * - Penta roles someone carries (with contributors) and open roles (`missingRoles` in the engine)
 * - Group Type / BG5 career role summary, group channels, electromagnetic links, shared gates
 * - Clickable detail panel inspection (`registerScope('team', ...)`)
 * - Strict CSP: zero inline `[style]` attributes.
 */

import { analyzePenta, calculateHumanDesign, CENTERS, CHANNELS, GATES } from 'natalengine';
import { normalizePerson, samplePlan } from '@natal/contract';
import { el, clear, formatBirthTimeBadge, showToast } from '../lib/dom.js';
import { titleCase } from '../lib/human.js';
import {
  addUnsavedMember,
  getLivePeople,
  getState,
  savePerson,
  toContractPerson,
  SAMPLE_CHARTS
} from '../lib/store.js';
import { registerDetailRenderer } from '../lib/detail-renderers.js';
import { registerScope, unregisterScope } from '../lib/detail-panel.js';
import { buildConnectionsHeader } from './connections-header.js';
import { buildQuickPersonForm } from '../components/quick-person-form.js';

const CHANNEL_BY_KEY = new Map(
  CHANNELS.map((ch) => [[...ch.gates].sort((a, b) => a - b).join('-'), ch])
);

let selectedIds = new Set();

function teamMemberKey(person) {
  const t = person?.time;
  return JSON.stringify([
    String(person?.name || '').trim().toLowerCase(),
    person?.date || '',
    t?.certainty || '',
    t?.time || '',
    t?.window?.start || '',
    t?.window?.end || '',
    person?.utcOffset ?? '',
    person?.iana || '',
    String(person?.place || '').trim().toLowerCase()
  ]);
}

/**
 * Add the person from a legacy Open HD `?view=team` (or `/team?d=...`) link as an unsaved member, once,
 * so the link's chart survives reload without clobbering Me.
 */
export function addTeamMemberFromLink(person) {
  if (!person) return;
  const key = teamMemberKey(person);
  if (getState().teamUnsaved.some((m) => teamMemberKey(m.person) === key)) return;
  getState().teamUnsaved = [{ id: `link-${Date.now()}`, person }, ...getState().teamUnsaved].slice(0, 8);
}
let activeTeamCleanup = null;

function teardownTeamView() {
  if (activeTeamCleanup) {
    try { activeTeamCleanup(); } catch {}
    activeTeamCleanup = null;
  }
}

function computeMemberHd(personRecord) {
  const cp = toContractPerson(personRecord);
  const norm = normalizePerson(cp);
  const plan = samplePlan(norm.date, norm.time);
  const sample = plan.nominal != null
    ? plan.natal[plan.nominal]
    : plan.natal[Math.floor(plan.natal.length / 2)];
  const chart = calculateHumanDesign(sample.date, sample.hour, norm.utcOffset);
  return {
    record: personRecord,
    name: personRecord.name || 'Member',
    certainty: norm.time.certainty,
    chart
  };
}

const centerLabel = (center) => CENTERS[center]?.name || titleCase(center);
/** "a Throat center", "a G Center". */
const centerWords = (center) => (/center$/i.test(centerLabel(center)) ? centerLabel(center) : `${centerLabel(center)} center`);
const roleLabel = (r) => `${r.role} (${centerLabel(r.center)})`;
const listText = (items) => (items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items.at(-1)}` : items[0] || '');

/** What Penta means, in one plain line under the practitioner term. */
export function pentaPlainLine(penta) {
  return penta.isPenta
    ? 'A Penta is Human Design’s word for a small group. It shows what these people bring when they are together, beyond what each brings alone.'
    : `With ${penta.memberCount} people this is bigger than a Penta, Human Design’s small group of 3–5. It shows what everyone here brings when they are together.`;
}

const CIRCUIT_PLAIN = Object.freeze({
  individual: 'Individual channels are about being yourself and bringing something new.',
  tribal: 'Tribal channels are about support, family and shared resources.',
  collective: 'Collective channels are about sharing patterns and experience.',
  integration: 'Integration channels are about looking after yourself in the moment.'
});

// Keyed by the engine's groupType.
const GROUP_ENERGY_PLAIN = Object.freeze({
  Generator: 'steady energy for work that comes to it and feels right.',
  'Manifesting Generator': 'it can start things and keep them going, and change course quickly.',
  Manifestor: 'it can get things started. Telling people first often clears the way.',
  Projector: 'it is good at guiding, and does best where its help is asked for.',
  Reflector: 'it mirrors the place it is in, so a big decision is worth about a month.'
});

/**
 * The engine's group notes, in words fit for a family as well as a team. Which notes appear is still
 * the engine's call; its text ("Critical Gaps", "may cause the group to struggle") is not shown.
 */
export function groupNotes(penta) {
  return (penta.recommendations || []).map(({ category, insight }) => {
    if (category === 'Group Energy' && GROUP_ENERGY_PLAIN[penta.groupType]) {
      return { category: 'Group energy', insight: `Human Design reads this group as a ${penta.groupType}: ${GROUP_ENERGY_PLAIN[penta.groupType]}` };
    }
    if (category === 'Critical Gaps') {
      const open = penta.missingRoles.filter((r) => ['throat', 'sacral', 'g'].includes(r.center));
      const together = open.filter((r) => penta.groupCenters.includes(r.center));
      const apart = open.filter((r) => !penta.groupCenters.includes(r.center));
      return {
        category: 'Open roles',
        insight: [
          together.length ? `No one here carries ${listText(together.map(roleLabel))} on their own, but the group does together.` : null,
          apart.length ? `${listText(apart.map(roleLabel))} ${apart.length > 1 ? 'are' : 'is'} open here. Notice who steps in, or who outside the group helps.` : null
        ].filter(Boolean).join(' ')
      };
    }
    if (category === 'Circuit Balance') {
      const [circuit, count] = Object.entries(penta.circuitBalance).sort((a, b) => b[1] - a[1])[0];
      const total = Object.values(penta.circuitBalance).reduce((a, b) => a + b, 0);
      return { category: 'What the channels share', insight: `${count} of the group’s ${total} channels are ${titleCase(circuit)}. ${CIRCUIT_PLAIN[circuit] || ''}`.trim() };
    }
    if (category === 'Team Composition') {
      return {
        category: 'Types in the group',
        insight: /Builders/.test(insight)
          ? 'No one here is a Generator or Manifesting Generator, the types Human Design links with steady work energy. Notice how the group paces longer work.'
          : 'No one here is a Projector, the type Human Design links with guiding others. Notice who keeps an eye on the whole.'
      };
    }
    if (category === 'Group Size') {
      return { category: 'Group size', insight: `With ${penta.memberCount} people, this is bigger than one Penta. You can also pick any 3–5 of them to see a smaller group.` };
    }
    return { category, insight };
  });
}

// Register slide-in detail panel renderer for Team / Penta inspection
registerDetailRenderer('team', (kind, id, ctx) => {
  const penta = ctx?.penta;
  if (!penta) return null;

  if (kind === 'center') {
    const role = penta.roles?.[id];
    const centerInfo = CENTERS[id];
    if (!role) return null;
    const isFilled = role.filled;
    return {
      label: isFilled
        ? 'Penta role'
        : (penta.groupCenters || []).includes(id) ? 'Open role · defined only together' : 'Open role · not carried in this group',
      title: `${role.role} · ${centerInfo?.name || titleCase(id)}`,
      sections: [
        el('p', { className: 'small' }, role.description),
        isFilled
          ? el('div', { className: 'stack-2' },
              el('div', { className: 'kicker' }, `Brought by (${role.contributors.length})`),
              el('div', { className: 'fact-chip-row' },
                ...role.contributors.map((name) => el('span', { className: 'badge' }, name))
              )
            )
          : el('div', { className: 'card-uncertain small' },
              (penta.groupCenters || []).includes(id)
                ? `No one here has a defined ${centerWords(id)} on their own, but the group defines it together through its shared channels.`
                : `No one here has a defined ${centerWords(id)}, so this role is open. Notice who steps in for it, or who outside the group helps.`
            )
      ]
    };
  }

  if (kind === 'channel') {
    const ch = CHANNEL_BY_KEY.get(id);
    if (!ch) return null;
    const [g1, g2] = ch.gates;
    const emMatches = (penta.electromagnetics || []).filter(
      (e) => [...e.gates].sort((a, b) => a - b).join('-') === id
    );
    return {
      label: 'Group Channel',
      title: `${ch.gates.join('–')} · ${ch.name}`,
      sections: [
        el('p', { className: 'small' }, ch.theme || ''),
        el('dl', { className: 'kv-list' },
          el('dt', {}, 'Circuit'),
          el('dd', {}, titleCase(ch.circuit || '')),
          el('dt', {}, 'Centers'),
          el('dd', {}, (ch.centers || []).map((c) => CENTERS[c]?.name || titleCase(c)).join(' ↔ ')),
          el('dt', {}, 'Gates'),
          el('dd', { className: 'tabular' }, `${g1} (${GATES[g1]?.name || ''}) & ${g2} (${GATES[g2]?.name || ''})`)
        ),
        emMatches.length
          ? el('div', { className: 'stack-2' },
              el('div', { className: 'kicker' }, 'Electromagnetic sparks'),
              el('ul', { className: 'uncertainty-notes small' },
                ...emMatches.map((m) => el('li', {}, `${m.personA} + ${m.personB}`))
              )
            )
          : null
      ]
    };
  }

  if (kind === 'gate') {
    const gNum = Number(id);
    const gateInfo = GATES[gNum];
    const shared = (penta.sharedGates || []).find((sg) => sg.gate === gNum);
    const carriers = (ctx.computedMembers || [])
      .filter((m) => (m.chart?.gates?.all || []).includes(gNum))
      .map((m) => m.name);
    return {
      label: 'Group Gate Contribution',
      title: `Gate ${gNum}${gateInfo?.name ? ` · ${gateInfo.name}` : ''}`,
      sections: [
        el('dl', { className: 'kv-list' },
          el('dt', {}, 'Center'),
          el('dd', {}, CENTERS[gateInfo?.center]?.name || titleCase(gateInfo?.center || '')),
          el('dt', {}, 'Carried by'),
          el('dd', {}, carriers.length ? carriers.join(', ') : (shared?.members?.join(', ') || '—'))
        ),
        gateInfo?.theme ? el('p', { className: 'small muted' }, gateInfo.theme) : null
      ]
    };
  }

  return null;
});

export function renderTeamView(container) {
  teardownTeamView();
  clear(container);

  const people = getLivePeople();
  // Prune deleted IDs from selection
  const liveIds = new Set(people.map((p) => p.id));
  for (const id of [...selectedIds]) {
    if (!liveIds.has(id)) selectedIds.delete(id);
  }
  // Auto-select saved people on first visit if nothing is selected yet: up to 5, and never
  // so many that unsaved members (e.g. from a team link) fall past the 8-member cap.
  if (selectedIds.size === 0 && people.length > 0) {
    const room = Math.max(0, Math.min(5, 8 - getState().teamUnsaved.length));
    for (const p of people.slice(0, room)) selectedIds.add(p.id);
  }

  let showQuickAdd = false;
  let currentPenta = null;
  let currentComputed = [];

  const root = el('div', {
    className: 'stack-5',
    dataset: { view: 'team', detailScope: 'team' }
  });

  registerScope('team', {
    context: () => ({ penta: currentPenta, computedMembers: currentComputed })
  });

  function paint() {
    clear(root);
    const livePeople = getLivePeople();
    const chosenSaved = livePeople.filter((p) => selectedIds.has(p.id));
    const chosenAll = [
      ...getState().teamUnsaved.map((e) => e.person),
      ...chosenSaved
    ].slice(0, 8);

    const header = buildConnectionsHeader({
      activeMode: 'group',
      subtitle: 'What 3–8 people bring when they are together.',
      cta: el('button', {
        type: 'button',
        className: 'btn btn-subtle btn-sm connections-header-cta',
        dataset: { action: 'team-toggle-quick-add' },
        onClick: () => {
          showQuickAdd = !showQuickAdd;
          paint();
        }
      }, showQuickAdd ? 'Close quick-add' : '+ Quick-add member')
    });

    const firstFiveIds = livePeople.slice(0, Math.max(0, Math.min(5, 8 - getState().teamUnsaved.length))).map((p) => p.id);
    const firstFiveAlreadySelected =
      firstFiveIds.length > 0 &&
      firstFiveIds.every((id) => selectedIds.has(id)) &&
      selectedIds.size === firstFiveIds.length;
    const showSelectFirstFive = livePeople.length > 0 && chosenAll.length < 5 && !firstFiveAlreadySelected;

    // Member selector card (saved people checkboxes + ephemeral member pills + quick-add form)
    const pickerCard = el('section', { className: 'card stack-3', dataset: { role: 'team-picker' } },
      el('div', { className: 'row-between' },
        el('div', {},
          el('div', { className: 'kicker' }, 'Group Roster'),
          el('h2', { className: 'serif' }, `Selected members (${chosenAll.length} / 8)`),
          el('p', { className: 'small muted', dataset: { role: 'team-cap-hint' } }, 'Penta group aura covers 3–5 members; 6–8 members show extended group/WA dynamics.')
        ),
        el('div', { className: 'row-wrap' },
          livePeople.length < 3
            ? el('button', {
                type: 'button',
                className: 'btn btn-subtle btn-sm',
                dataset: { action: 'team-load-samples' },
                onClick: () => {
                  const loaded = SAMPLE_CHARTS.map((s, i) => savePerson(s.person, { makeActive: i === 0 && livePeople.length === 0 }));
                  for (const p of loaded) selectedIds.add(p.id);
                  showToast('Loaded 3 sample people into the team.');
                  paint();
                }
              }, 'Load 3 sample people')
            : null,
          showSelectFirstFive
            ? el('button', {
                type: 'button',
                className: 'btn btn-ghost btn-sm',
                dataset: { action: 'team-select-first-five' },
                onClick: () => {
                  selectedIds = new Set(firstFiveIds);
                  paint();
                }
              }, 'Select first 5')
            : null
        )
      ),
      livePeople.length
        ? el('div', { className: 'team-picker-grid' },
            ...livePeople.map((p) => {
              const checked = selectedIds.has(p.id);
              const cb = el('input', {
                type: 'checkbox',
                checked,
                'aria-label': `Include ${p.name}`,
                dataset: { teamMemberCheckbox: p.id },
                onChange: (e) => {
                  if (e.target.checked) {
                    if (selectedIds.size + getState().teamUnsaved.length >= 8) {
                      e.target.checked = false;
                      showToast('Penta / group analysis supports up to 8 members.');
                      return;
                    }
                    selectedIds.add(p.id);
                  } else {
                    selectedIds.delete(p.id);
                  }
                  paint();
                }
              });
              return el('label', { className: `team-member-check${checked ? ' is-selected' : ''}` },
                cb,
                el('div', { className: 'team-member-meta' },
                  el('strong', {}, p.name || 'Unnamed'),
                  el('span', { className: 'small muted tabular' }, `${p.date} · ${formatBirthTimeBadge(p.time)}`)
                )
              );
            })
          )
        : el('p', { className: 'small muted' }, 'No saved people yet. Load the 3 sample charts or use Quick-add member below.'),
      getState().teamUnsaved.length
        ? el('div', { className: 'row-wrap' },
            ...getState().teamUnsaved.map((em) =>
              el('span', { className: 'badge' },
                `${em.person.name} (${em.person.date}) `,
                el('button', {
                  type: 'button',
                  className: 'btn-text small',
                  'aria-label': `Remove ${em.person.name}`,
                  onClick: () => {
                    getState().teamUnsaved = getState().teamUnsaved.filter((x) => x.id !== em.id);
                    paint();
                  }
                }, '×')
              )
            )
          )
        : null,
      showQuickAdd
        ? el('div', { className: 'bond-inline-drawer' },
            buildQuickPersonForm({
              heading: 'Quick-add team member',
              subtitle: 'Add a member to this group analysis immediately.',
              submitLabel: 'Add to group',
              fallbackName: `Member ${selectedIds.size + getState().teamUnsaved.length + 1}`,
              defaultSave: true,
              showCancel: true,
              onCancel: () => { showQuickAdd = false; paint(); },
              onSubmit: ({ person, saveToPeople }) => {
                if (selectedIds.size + getState().teamUnsaved.length >= 8) {
                  showToast('A team holds up to 8 people. Untick someone first.');
                  return;
                }
                if (saveToPeople) {
                  const saved = savePerson({ ...person, isSelf: false }, { makeActive: false });
                  selectedIds.add(saved.id);
                } else {
                  addUnsavedMember({ id: `tmp-${Date.now()}`, person });
                }
                showQuickAdd = false;
                showToast(`Added ${person.name} to team.`);
                paint();
              }
            })
          )
        : null
    );

    root.append(header, pickerCard);

    if (chosenAll.length < 3) {
      currentPenta = null;
      currentComputed = [];
      root.append(
        el('section', { className: 'card stack-3', dataset: { role: 'team-needs-three' } },
          el('h2', { className: 'serif' }, 'Select at least 3 people for a Penta'),
          el('p', { className: 'muted' }, 'In Human Design, a Penta forms when 3–5 people come together (and extends up to 8 for larger groups). Check at least 3 members above or quick-add someone new.')
        )
      );
      return;
    }

    // Compute Penta analysis via natalengine
    currentComputed = chosenAll.map((p) => computeMemberHd(p));
    currentPenta = analyzePenta(
      currentComputed.map((m) => m.chart),
      currentComputed.map((m) => m.name)
    );
    const penta = currentPenta;

    const uncertainMembers = currentComputed.filter((m) => m.certainty !== 'exact');
    const uncertaintyNote = uncertainMembers.length
      ? el('section', { className: 'card-uncertain stack-2', dataset: { role: 'team-uncertainty' } },
          el('div', { className: 'kicker' }, 'Birth-Time Uncertainty'),
          el('p', { className: 'small' },
            `${uncertainMembers.map((m) => `${m.name} (${m.certainty})`).join(', ')}: the time isn’t exact, so we read the middle of the window. Some gates and centers here could be different.`
          )
        )
      : null;

    // Group Aura / Definition Summary
    const summaryCard = el('section', { className: 'card stack-4', dataset: { role: 'team-summary' } },
      el('div', { className: 'row-between' },
        el('div', {},
          el('div', { className: 'kicker' }, penta.isPenta ? 'Penta Group Aura (3–5)' : `Extended Group / WA (${penta.memberCount} members)`),
          el('h2', { className: 'serif' }, `${penta.groupType} Group · ${penta.groupCareerType}`),
          el('p', { className: 'small muted team-plain', dataset: { role: 'team-plain' } }, pentaPlainLine(penta))
        ),
        el('span', { className: 'badge' }, 'Human Design')
      ),
      el('div', { className: 'team-stats-grid' },
        el('div', { className: 'team-stat-card' },
          el('span', { className: 'bond-stat-val tabular' }, `${penta.stats.totalDefinedCenters} of 9`),
          el('span', { className: 'bond-stat-label' }, 'Group centers defined'),
          el('span', { className: 'bond-stat-plain' }, 'With everyone together')
        ),
        el('div', { className: 'team-stat-card' },
          el('span', { className: 'bond-stat-val tabular' }, `${penta.stats.filledRoleCount} of 9`),
          el('span', { className: 'bond-stat-label' }, 'Active Penta skills'),
          el('span', { className: 'bond-stat-plain' }, 'Roles someone here carries')
        ),
        el('div', { className: 'team-stat-card' },
          el('span', { className: 'bond-stat-val tabular' }, String(penta.stats.totalChannels)),
          el('span', { className: 'bond-stat-label' }, 'Group channels'),
          el('span', { className: 'bond-stat-plain' }, 'Patterns complete in the group')
        ),
        el('div', { className: 'team-stat-card' },
          el('span', { className: 'bond-stat-val tabular' }, String(penta.stats.electromagneticCount)),
          el('span', { className: 'bond-stat-label' }, 'Electromagnetic links'),
          el('span', { className: 'bond-stat-plain' }, 'Two people each bring half')
        )
      ),
      el('div', { className: 'table-scroll' },
        el('table', { className: 'facts-table' },
          el('thead', {},
            el('tr', {},
              el('th', {}, 'Member'),
              el('th', {}, 'Type'),
              el('th', {}, 'Group Role'),
              el('th', {}, 'Authority'),
              el('th', {}, 'Profile')
            )
          ),
          el('tbody', {},
            ...penta.members.map((m) =>
              el('tr', {},
                el('td', { className: 'fact-body-cell' }, m.name),
                el('td', {}, m.type || '—'),
                el('td', {}, m.careerType || '—'),
                el('td', { className: 'small muted' }, m.authority || '—'),
                el('td', { className: 'tabular' }, m.profile || '—')
              )
            )
          )
        )
      )
    );

    // Roles someone carries, beside the open ones
    const activeRolesCard = el('section', { className: 'card stack-3', dataset: { role: 'team-active-roles' } },
      el('div', {},
        el('div', { className: 'kicker' }, 'Active Penta Skills'),
        el('h2', { className: 'serif' }, `Roles carried (${penta.filledRoles.length})`),
        el('p', { className: 'small muted team-plain' }, 'What at least one person here brings on their own.')
      ),
      penta.filledRoles.length
        ? el('ul', { className: 'team-role-list' },
            ...penta.filledRoles.map((r) =>
              el('li', {},
                el('button', {
                  type: 'button',
                  className: 'team-role-item',
                  dataset: { detail: `center:${r.center}` }
                },
                  el('div', { className: 'team-role-head' },
                    el('strong', {}, `${r.role} (${CENTERS[r.center]?.name || titleCase(r.center)})`),
                    el('span', { className: 'badge' }, r.contributors.length === 1 ? '1 person' : `${r.contributors.length} people`)
                  ),
                  el('span', { className: 'small muted' }, r.description),
                  el('span', { className: 'small' }, `Brought by: ${r.contributors.join(', ')}`)
                )
              )
            )
          )
        : el('p', { className: 'small muted' }, 'No one here carries a role on their own.')
    );

    const missingRolesCard = el('section', { className: 'card stack-3', dataset: { role: 'team-missing-roles' } },
      el('div', {},
        el('div', { className: 'kicker' }, 'Not carried by one person'),
        el('h2', { className: 'serif' }, `Open roles (${penta.missingRoles.length})`),
        penta.missingRoles.length
          ? el('p', { className: 'small muted team-plain' }, 'An open role isn’t a fault. It is where the group takes turns, or leans on someone outside.')
          : null
      ),
      penta.missingRoles.length
        ? el('ul', { className: 'team-role-list' },
            ...penta.missingRoles.map((r) =>
              el('li', {},
                el('button', {
                  type: 'button',
                  className: 'team-role-item is-gap',
                  dataset: { detail: `center:${r.center}` }
                },
                  el('div', { className: 'team-role-head' },
                    el('strong', {}, `${r.role} (${CENTERS[r.center]?.name || titleCase(r.center)})`),
                    (penta.groupCenters || []).includes(r.center)
                      ? el('span', { className: 'badge' }, 'Defined only together')
                      : el('span', { className: 'badge badge-uncertain' }, 'Open in group')
                  ),
                  el('span', { className: 'small muted' }, r.description)
                )
              )
            )
          )
        : el('p', { className: 'small muted' }, 'None. Someone here carries each of the nine roles.')
    );

    // Group Channels + Shared Gates (member contributions per gate)
    const channelsCard = el('section', { className: 'card stack-3', dataset: { role: 'team-channels' } },
      el('div', {},
        el('div', { className: 'kicker' }, 'Group Channels & Sparks'),
        el('h2', { className: 'serif' }, `Active channels (${penta.groupChannels.length})`)
      ),
      penta.groupChannels.length
        ? el('div', { className: 'fact-chip-row' },
            ...penta.groupChannels.map((ch) => {
              const key = [...ch.gates].sort((a, b) => a - b).join('-');
              return el('button', {
                type: 'button',
                className: 'fact-pill-btn is-defined tabular',
                dataset: { detail: `channel:${key}` }
              }, `${ch.gates.join('–')} ${ch.name}`);
            })
          )
        : el('p', { className: 'small muted' }, 'No completed channels across this group.'),
      penta.electromagnetics.length
        ? el('div', { className: 'stack-2' },
            el('div', { className: 'kicker' }, `Electromagnetic sparks (${penta.electromagnetics.length})`),
            el('p', { className: 'small muted team-plain' }, 'Each person brings half of a channel, and together they complete it.'),
            el('ul', { className: 'uncertainty-notes small' },
              ...penta.electromagnetics.slice(0, 8).map((em) => {
                const key = [...em.gates].sort((a, b) => a - b).join('-');
                return el('li', {},
                  el('button', {
                    type: 'button',
                    className: 'btn-text',
                    dataset: { detail: `channel:${key}` }
                  }, `${em.personA} + ${em.personB}: ${em.gates.join('–')} ${em.channel}`)
                );
              })
            )
          )
        : null
    );

    const gatesCard = el('section', { className: 'card stack-3', dataset: { role: 'team-shared-gates' } },
      el('div', {},
        el('div', { className: 'kicker' }, 'Member Contributions'),
        el('h2', { className: 'serif' }, `Shared gates (${penta.sharedGates.length})`)
      ),
      penta.sharedGates.length
        ? el('div', { className: 'table-scroll' },
            el('table', { className: 'facts-table' },
              el('thead', {},
                el('tr', {},
                  el('th', {}, 'Gate'),
                  el('th', {}, 'Center'),
                  el('th', {}, 'Contributors')
                )
              ),
              el('tbody', {},
                ...penta.sharedGates.slice(0, 14).map((sg) =>
                  el('tr', {
                    className: 'bond-clickable-row',
                    role: 'button',
                    tabindex: '0',
                    dataset: { detail: `gate:${sg.gate}` }
                  },
                    el('td', { className: 'fact-body-cell tabular' }, `Gate ${sg.gate}${sg.name ? ` · ${sg.name}` : ''}`),
                    el('td', { className: 'small muted' }, CENTERS[sg.center]?.name || titleCase(sg.center || '')),
                    el('td', { className: 'small' }, sg.members.join(', '))
                  )
                )
              )
            )
          )
        : el('p', { className: 'small muted' }, 'No gates are shared by multiple members in this group.')
    );

    const recsCard = penta.recommendations?.length
      ? el('section', { className: 'card stack-2', dataset: { role: 'team-recommendations' } },
          el('div', { className: 'kicker' }, 'Group Notes'),
          el('ul', { className: 'uncertainty-notes small' },
            ...groupNotes(penta).map((r) => el('li', {}, el('strong', {}, `${r.category}: `), r.insight))
          )
        )
      : null;

    root.append(
      ...[
        uncertaintyNote,
        summaryCard,
        el('div', { className: 'team-two-col' }, activeRolesCard, missingRolesCard),
        el('div', { className: 'team-two-col' }, channelsCard, gatesCard),
        recsCard
      ].filter(Boolean)
    );
  }

  paint();
  container.append(root);

  activeTeamCleanup = () => {
    unregisterScope('team');
  };
}
