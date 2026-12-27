/**
 * Gene Keys (11-sphere) view: the interactive plate, the positions table and the detail panel.
 *
 * - Light/dark interactive 11-sphere SVG (`@natal/plates/genekeys`), Codon Rings overlay toggle
 * - Hover lighting across plate and table, with tooltips (`tooltip.js`) naming the sphere,
 *   Key.Line and its Shadow · Gift · Siddhi labels
 * - Positions table grouped by the Activation, Venus and Pearl Sequences (`genekeys-facts.js`)
 * - Detail panel scope `gk` (`genekeys-details.js`), Save PNG, `refreshTheme()`, `destroy()`
 *
 * Gene Keys terms and spectrum labels show as labels with the genekeys.com credit; all prose is ours.
 */

import '../../styles/places-genekeys.css';
import '../../lib/details/genekeys-details.js';

import { renderGeneKeysPlate } from '@natal/plates/genekeys';
import { seg } from '@natal/contract';
import { mountSvg, clear, el } from '../../lib/dom.js';
import { registerScope, unregisterScope, refreshDetail } from '../../lib/detail-panel.js';
import { renderStartHereCard, buildGeneKeysSteps } from '../../lib/start-here.js';
import { showTooltip, moveTooltip, hideTooltip } from '../../lib/tooltip.js';
import {
  sphereLabels, sphereName, sourceLabel, triadText, ringById, ringLabel, spectrumOfKey, ringOfKey, partnerOfKey
} from '../../lib/gk-labels.js';
import { GK_SPHERE_ORDER, buildGeneKeysFacts } from './genekeys-facts.js';

const cssEsc = (s) => (typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
  ? CSS.escape(String(s))
  : String(s).replace(/["\\]/g, '\\$&'));

const SLUG_TO_CAMEL = Object.freeze(
  Object.fromEntries(GK_SPHERE_ORDER.map((s) => [seg(s), s]))
);

export function mountGeneKeysSystem(ctx) {
  let gkCodonRings = false;
  let pinnedTarget = null;
  let hoveredTarget = null;

  function renderPlateSvg(opts = {}) {
    return renderGeneKeysPlate(ctx.chartEnv, {
      codonRings: gkCodonRings,
      showName: false,
      ...opts
    });
  }

  function factMap() {
    return new Map((ctx.chartEnv.data?.facts || []).map((f) => [f.id, f]));
  }

  function applyVisualState() {
    const svg = ctx.plateSvgHost.querySelector('svg[data-plate="gk"]');
    const active = hoveredTarget || pinnedTarget;

    if (svg) {
      svg.classList.toggle('gk-has-focus', Boolean(active));
      svg.querySelectorAll('.is-focused, .is-pinned, .is-related').forEach((n) => {
        n.classList.remove('is-focused', 'is-pinned', 'is-related');
      });
    }
    ctx.factsHost.querySelectorAll('.row-lit, .row-lit-related, .row-pinned').forEach((n) => {
      n.classList.remove('row-lit', 'row-lit-related', 'row-pinned');
    });

    function markTarget(target, cls) {
      if (!target) return;
      const rowCls = cls === 'is-pinned' ? 'row-pinned' : 'row-lit';

      if (target.kind === 'sphere') {
        const slug = target.id;
        if (svg) {
          const spEl = svg.querySelector(`.gk-sphere-group[data-sphere="${cssEsc(slug)}"]`);
          if (spEl) spEl.classList.add(cls);
          const ringId = spEl?.getAttribute('data-codon-ring');
          svg.querySelectorAll('.gk-pathway-group[data-spheres]').forEach((pEl) => {
            const spheres = (pEl.getAttribute('data-spheres') || '').split(' ');
            if (spheres.includes(slug)) {
              pEl.classList.add('is-related');
              for (const other of spheres) {
                if (other !== slug) {
                  svg.querySelector(`.gk-sphere-group[data-sphere="${cssEsc(other)}"]`)?.classList.add('is-related');
                }
              }
            }
          });
          if (ringId) {
            svg.querySelectorAll(`.gk-codon-chord[data-codon-ring="${cssEsc(ringId)}"]`).forEach((cEl) => {
              cEl.classList.add('is-related');
            });
          }
        }
        ctx.factsHost.querySelectorAll(`tr[data-sphere-row="${cssEsc(slug)}"]`).forEach((r) => r.classList.add(rowCls));
      } else if (target.kind === 'pathway') {
        const spheres = target.spheres || [];
        if (svg) {
          const pEl = svg.querySelector(`.gk-pathway-group[data-pathway-id="${cssEsc(target.id)}"]`)
            || (spheres.length === 2 ? svg.querySelector(`.gk-pathway-group[data-pathway-id="${cssEsc(`${spheres[1]}--${spheres[0]}`)}"]`) : null);
          if (pEl) pEl.classList.add(cls);
          for (const s of spheres) {
            svg.querySelector(`.gk-sphere-group[data-sphere="${cssEsc(s)}"]`)?.classList.add('is-related');
          }
        }
        for (const s of spheres) {
          ctx.factsHost.querySelectorAll(`tr[data-sphere-row="${cssEsc(s)}"]`).forEach((r) => r.classList.add('row-lit-related'));
        }
      } else if (target.kind === 'codon') {
        const ringId = target.id;
        if (svg) {
          svg.querySelectorAll(`[data-codon-ring="${cssEsc(ringId)}"]`).forEach((n) => n.classList.add(cls));
        }
        ctx.factsHost.querySelectorAll(`tr[data-codon-ring="${cssEsc(ringId)}"]`).forEach((r) => r.classList.add(rowCls));
        ctx.factsHost.querySelectorAll(`.fact-chip-btn[data-codon-ring="${cssEsc(ringId)}"]`).forEach((b) => b.classList.add('row-lit'));
      } else if (target.kind === 'hexagram') {
        const keyStr = String(target.id);
        if (svg) {
          svg.querySelectorAll(`.gk-sphere-group[data-key="${cssEsc(keyStr)}"]`).forEach((n) => n.classList.add(cls));
          svg.querySelectorAll(`[data-codon-label="${cssEsc(keyStr)}"]`).forEach((n) => n.classList.add(cls));
        }
        ctx.factsHost.querySelectorAll(`tr[data-key="${cssEsc(keyStr)}"]`).forEach((r) => r.classList.add(rowCls));
      }
    }

    if (pinnedTarget) markTarget(pinnedTarget, 'is-pinned');
    if (hoveredTarget) markTarget(hoveredTarget, 'is-focused');
  }

  function parseTriggerTarget(trigger) {
    if (!trigger) return null;
    const raw = trigger.getAttribute('data-detail') || '';
    const colon = raw.indexOf(':');
    if (colon <= 0) return null;
    const kind = raw.slice(0, colon);
    const id = raw.slice(colon + 1);
    if (kind === 'sphere') return { kind: 'sphere', id };
    if (kind === 'pathway') {
      const spheres = (trigger.getAttribute('data-spheres') || id.split('--').join(' ')).split(/\s+/).filter(Boolean);
      return { kind: 'pathway', id, spheres };
    }
    if (kind === 'codon') return { kind: 'codon', id };
    if (kind === 'hexagram') return { kind: 'hexagram', id };
    return null;
  }

  function tooltipForTarget(target) {
    if (!target) return null;
    const byId = factMap();
    if (target.kind === 'sphere') {
      const camel = SLUG_TO_CAMEL[target.id];
      if (!camel) return null;
      const f = byId.get(`natal.gk.${target.id}`);
      const { key, line, spectrum } = sphereLabels(f);
      const keyStr = key != null ? `Key ${key}${line != null ? `.${line}` : ''}` : 'Needs birth time';
      return {
        title: `${sphereName(camel)} · ${keyStr}`,
        subtitle: [triadText(spectrum), sourceLabel(camel)].filter(Boolean).join(' — ')
      };
    }
    if (target.kind === 'pathway' && target.spheres?.length === 2) {
      const a = SLUG_TO_CAMEL[target.spheres[0]];
      const b = SLUG_TO_CAMEL[target.spheres[1]];
      if (!a || !b) return null;
      return {
        title: `${sphereName(a)} ↔ ${sphereName(b)}`,
        subtitle: `${sourceLabel(a)} ↔ ${sourceLabel(b)}`
      };
    }
    if (target.kind === 'codon') {
      const ring = ringById(target.id);
      if (!ring) return null;
      const activeCount = GK_SPHERE_ORDER.filter((s) => sphereLabels(byId.get(`natal.gk.${seg(s)}`)).ring?.id === ring.id).length;
      return {
        title: ringLabel(ring),
        subtitle: `${ring.gates.length} keys · ${activeCount} in this chart`
      };
    }
    if (target.kind === 'hexagram') {
      const ring = ringOfKey(target.id);
      const partner = partnerOfKey(target.id);
      return {
        title: `Key ${target.id}`,
        subtitle: [triadText(spectrumOfKey(target.id)), partner != null ? `Programming Partner ${partner}` : '', ring?.name || '']
          .filter(Boolean).join(' · ')
      };
    }
    return null;
  }

  function onPointerOver(e) {
    if (e.pointerType === 'touch') return;
    const trigger = e.target?.closest?.('[data-detail]');
    if (!trigger) return;
    const target = parseTriggerTarget(trigger);
    if (!target) return;
    hoveredTarget = target;
    applyVisualState();
    const tip = tooltipForTarget(target);
    if (tip) showTooltip(e, tip);
  }

  function onPointerMove(e) {
    if (e.pointerType === 'touch' || !hoveredTarget) return;
    moveTooltip(e);
  }

  function onPointerOut(e) {
    const trigger = e.target?.closest?.('[data-detail]');
    if (!trigger) return;
    const next = e.relatedTarget?.closest?.('[data-detail]');
    if (next === trigger) return;
    hoveredTarget = null;
    hideTooltip();
    applyVisualState();
  }

  function paintSvg() {
    mountSvg(ctx.plateSvgHost, renderPlateSvg({
      bare: true,
      frameless: true,
      theme: ctx.getTheme()
    }));
    applyVisualState();
  }

  function paint() {
    clear(ctx.plateControlsHost);
    clear(ctx.factsHost);

    ctx.setRenderPlate((o) => renderPlateSvg(o));
    paintSvg();

    // One label, state shown by the pressed style + indicator (not by renaming the button)
    const ringBtn = el('button', {
      type: 'button',
      className: `btn btn-subtle btn-sm gk-toggle${gkCodonRings ? ' is-toggled' : ''}`,
      'aria-pressed': String(gkCodonRings),
      title: gkCodonRings ? 'Hide the Codon Rings' : 'Show the Codon Rings',
      dataset: { control: 'gk-codon-rings' },
      onClick: () => {
        gkCodonRings = !gkCodonRings;
        paint();
        ctx.plateControlsHost.querySelector('[data-control="gk-codon-rings"]')?.focus?.({ preventScroll: true });
      }
    },
      el('span', { className: 'gk-toggle-dot', 'aria-hidden': 'true' }),
      'Codon Rings',
      el('span', { className: 'gk-toggle-state', 'aria-hidden': 'true' }, gkCodonRings ? 'On' : 'Off')
    );

    ctx.plateControlsHost.append(ringBtn);
    // Start Here leads the facts panel, as on Human Design.
    const facts = buildGeneKeysFacts(ctx.chartEnv);
    facts.prepend(renderStartHereCard({ system: 'gk', heading: 'Gene Keys', steps: () => buildGeneKeysSteps(ctx.chartEnv) }));
    ctx.factsHost.append(facts);
    applyVisualState();
  }

  registerScope('gk', {
    context: () => ({ chartEnv: ctx.chartEnv, thread: ctx.thread }),
    onShow(_entry, result) {
      pinnedTarget = result?.pin || null;
      applyVisualState();
    },
    onClose() {
      pinnedTarget = null;
      applyVisualState();
    }
  });

  ctx.plateSvgHost.addEventListener('pointerover', onPointerOver);
  ctx.plateSvgHost.addEventListener('pointermove', onPointerMove);
  ctx.plateSvgHost.addEventListener('pointerout', onPointerOut);
  ctx.factsHost.addEventListener('pointerover', onPointerOver);
  ctx.factsHost.addEventListener('pointermove', onPointerMove);
  ctx.factsHost.addEventListener('pointerout', onPointerOut);

  paint();

  return {
    refreshTheme() {
      paintSvg();
      refreshDetail('gk');
    },
    destroy() {
      hideTooltip();
      ctx.plateSvgHost.removeEventListener('pointerover', onPointerOver);
      ctx.plateSvgHost.removeEventListener('pointermove', onPointerMove);
      ctx.plateSvgHost.removeEventListener('pointerout', onPointerOut);
      ctx.factsHost.removeEventListener('pointerover', onPointerOver);
      ctx.factsHost.removeEventListener('pointermove', onPointerMove);
      ctx.factsHost.removeEventListener('pointerout', onPointerOut);
      unregisterScope('gk');
    }
  };
}
