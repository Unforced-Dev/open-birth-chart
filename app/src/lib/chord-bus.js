/**
 * Unified Planetary Chord illumination bus.
 *
 * Calls `chordTargets(envelope, target)` and `describeGaps(targets)` from
 * `@natal/plates`, toggles `.is-lit` across all mounted plate SVGs, and reports
 * exact gap strings to the Why drawer.
 */

import { chordTargets, describeGaps, PLATE_SYSTEMS, targetBody } from '@natal/plates';

export class ChordBus {
  constructor() {
    this.activeTarget = null;
    this.activeBody = null;
    this.lastTargets = null;
    this.lastGaps = [];
    this.envelope = null;
    this.plateHosts = new Map(); // system -> HTMLElement
    this.chordHost = null;
    this.listeners = new Set();
  }

  setEnvelope(envelope) {
    this.envelope = envelope;
  }

  registerPlate(system, hostEl) {
    if (hostEl) this.plateHosts.set(system, hostEl);
    else this.plateHosts.delete(system);
  }

  registerChordStrip(hostEl) {
    this.chordHost = hostEl;
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  clearAll() {
    this.activeTarget = null;
    this.activeBody = null;
    this.lastTargets = null;
    this.lastGaps = [];
    for (const host of this.plateHosts.values()) {
      host.querySelectorAll('.is-lit').forEach((n) => n.classList.remove('is-lit'));
    }
    if (this.chordHost) {
      this.chordHost.querySelectorAll('.is-lit').forEach((n) => n.classList.remove('is-lit'));
    }
    this.#emit();
  }

  /**
   * Illuminate a planet name, calcId, chapterId, or chapter object across all mounted plates.
   * Returns `{ targets, gaps, litCounts }`.
   */
  illuminate(target, envelopeOverride = null) {
    const env = envelopeOverride || this.envelope;
    if (!env || !target) {
      this.clearAll();
      return { targets: null, gaps: [], litCounts: {} };
    }

    const targets = chordTargets(env, target);
    const gaps = describeGaps(targets);
    const litCounts = {};

    for (const sys of PLATE_SYSTEMS) {
      const host = this.plateHosts.get(sys);
      let count = 0;
      if (host) {
        host.querySelectorAll('.is-lit').forEach((n) => n.classList.remove('is-lit'));
        for (const selector of targets[sys] || []) {
          try {
            host.querySelectorAll(selector).forEach((node) => {
              node.classList.add('is-lit');
              count++;
            });
          } catch {
            // Ignore any malformed selector defensively
          }
        }
      }
      litCounts[sys] = count;
    }

    const body = typeof target === 'string' ? targetBody(target) : null;
    if (this.chordHost) {
      this.chordHost.querySelectorAll('.is-lit').forEach((n) => n.classList.remove('is-lit'));
      if (body) {
        const chip = this.chordHost.querySelector(`[data-chord-body="${body}"]`);
        if (chip) chip.classList.add('is-lit');
      }
    }

    this.activeTarget = target;
    this.activeBody = body;
    this.lastTargets = targets;
    this.lastGaps = gaps;
    this.#emit();
    return { targets, gaps, litCounts };
  }

  reapply() {
    if (this.activeTarget && this.envelope) {
      return this.illuminate(this.activeTarget, this.envelope);
    }
    return null;
  }

  #emit() {
    const snapshot = {
      activeTarget: this.activeTarget,
      activeBody: this.activeBody,
      targets: this.lastTargets,
      gaps: this.lastGaps
    };
    for (const fn of this.listeners) {
      try { fn(snapshot); } catch {}
    }
  }
}
