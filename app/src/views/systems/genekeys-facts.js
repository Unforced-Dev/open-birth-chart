/**
 * Gene Keys positions table (the facts column of /gene-keys), kept apart from the view so it can be
 * rendered and checked without a browser.
 *
 * Rows are grouped by the Activation, Venus and Pearl Sequences. Each row shows the sphere name with
 * its planet source under it, Key.Line, the Shadow · Gift · Siddhi labels with the Codon Ring under
 * them, and the Programming Partner. The credit line to genekeys.com sits under the table.
 */

import { GK_SEQUENCES, seg } from '@natal/contract';
import { el } from '../../lib/dom.js';
import {
  sphereLabels, sphereName, sourceLabel, ringLabel, triadNode, gkCredit
} from '../../lib/gk-labels.js';

export const GK_SPHERE_ORDER = Object.freeze(GK_SEQUENCES.flatMap((q) => q.spheres));

function keyLineOf(f) {
  const v = f?.value;
  if (v?.key != null) return { text: v.line != null ? `${v.key}.${v.line}` : `${v.key}`, ts: f?.sensitivity === 'timeSensitive' };
  if (f?.stable?.key != null) return { text: `${f.stable.key}`, ts: true };
  return { text: '—', ts: false };
}

function sphereRow(f, sphere, seqId) {
  const slug = seg(sphere);
  const id = `natal.gk.${slug}`;
  const { key, spectrum, partner, ring } = sphereLabels(f);
  const kl = keyLineOf(f);
  const isCore = sphere === 'vocation';

  return el('tr', {
    tabindex: '0',
    role: 'button',
    className: `gk-row gk-seq-${seqId}`,
    dataset: {
      detail: `sphere:${slug}`,
      factRef: id,
      sphereRow: slug,
      ...(key != null ? { key: String(key) } : {}),
      ...(ring?.id ? { codonRing: ring.id } : {})
    }
  },
    el('td', { className: 'gk-sphere-cell' },
      el('span', { className: 'gk-sphere-name' }, sphereName(sphere)),
      el('span', { className: 'gk-sphere-src' },
        sourceLabel(sphere),
        isCore ? el('span', { className: 'gk-core-note' }, 'also the Venus Core') : null)
    ),
    el('td', { className: 'tabular gk-num gk-keyline' },
      kl.text,
      kl.ts
        ? el('span', {
            className: 'gk-ts-mark',
            title: 'Can change within the birth-time window',
            'aria-label': 'can change within the birth-time window'
          }, '*')
        : null
    ),
    el('td', { className: 'gk-spectrum-cell' },
      triadNode(spectrum),
      el('span', { className: 'gk-ring-line' }, ring ? ringLabel(ring) : '—')
    ),
    el('td', { className: 'tabular gk-num gk-partner' }, partner != null ? String(partner) : '—')
  );
}

/** Rings held by the chart's keys, most held first: [{ id, name, aminoAcid, count }]. */
export function activeRings(facts) {
  const byRing = new Map();
  for (const sphere of GK_SPHERE_ORDER) {
    const f = facts.get(`natal.gk.${seg(sphere)}`);
    const { ring } = sphereLabels(f);
    if (!ring?.id) continue;
    const entry = byRing.get(ring.id) || { id: ring.id, name: ring.name, aminoAcid: ring.aminoAcid, count: 0 };
    entry.count++;
    byRing.set(ring.id, entry);
  }
  return [...byRing.values()].sort((a, b) => b.count - a.count || String(a.name).localeCompare(String(b.name)));
}

export function buildGeneKeysFacts(chartEnv) {
  const byId = new Map((chartEnv?.data?.facts || []).map((f) => [f.id, f]));
  let anyTs = false;

  const bodies = GK_SEQUENCES.map((q) => {
    const rows = q.spheres.map((sphere) => {
      const f = byId.get(`natal.gk.${seg(sphere)}`);
      if (keyLineOf(f).ts) anyTs = true;
      return sphereRow(f, sphere, q.id);
    });
    return el('tbody', { className: `gk-seq gk-seq-${q.id}`, dataset: { sequence: q.id } },
      el('tr', { className: 'gk-seq-head' },
        el('th', { scope: 'colgroup', colspan: '4' },
          el('span', { className: 'gk-seq-swatch', 'aria-hidden': 'true' }),
          q.name)
      ),
      ...rows
    );
  });

  const rings = activeRings(byId);
  const ringChips = rings.map((g) => el('button', {
    type: 'button',
    className: 'fact-chip-btn gk-codon-chip',
    title: `${g.aminoAcid} · ${g.count} of your keys`,
    dataset: { detail: `codon:${g.id}`, codonRing: g.id }
  },
    el('span', {}, g.name || g.aminoAcid),
    el('span', { className: 'chip-count tabular', 'aria-label': `${g.count} keys` }, `${g.count}`)
  ));

  return el('div', { className: 'base-facts-panel', dataset: { role: 'base-facts', system: 'gk' } },
    el('div', { className: 'fact-section' },
      el('div', { className: 'fact-section-head' }, 'The 11 Spheres'),
      el('div', { className: 'table-scroll gk-table-scroll' },
        el('table', { className: 'facts-table gk-positions-table', dataset: { role: 'gk-positions-table' } },
          el('thead', {},
            el('tr', {},
              el('th', { scope: 'col' }, 'Sphere'),
              el('th', { scope: 'col', className: 'tabular gk-num gk-keyline-head' }, 'Key.Line'),
              el('th', { scope: 'col', className: 'gk-spectrum-head' },
                el('span', {}, 'Shadow · Gift · Siddhi'),
                el('span', { className: 'gk-th-sub' }, 'Codon Ring')),
              el('th', { scope: 'col', className: 'tabular gk-num gk-partner-head' },
                el('abbr', { title: 'Programming Partner' }, el('span', { className: 'sr-only' }, 'Programming '), 'Partner'))
            )
          ),
          ...bodies
        )
      ),
      anyTs
        ? el('p', { className: 'small muted gk-ts-note' },
            el('span', { className: 'gk-ts-mark', 'aria-hidden': 'true' }, '*'),
            ' Can change within the birth-time window.')
        : null
    ),
    ringChips.length
      ? el('div', { className: 'fact-section' },
          el('div', { className: 'fact-section-head' }, `Codon Rings in this chart (${ringChips.length})`),
          el('div', { className: 'fact-chip-row', dataset: { role: 'gk-codon-chips' } }, ...ringChips)
        )
      : null,
    gkCredit()
  );
}
