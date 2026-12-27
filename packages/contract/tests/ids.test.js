import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ids, seg, engineKey, isCalcId, parseId, editorialTargets, resolveEditorial, cycleFor } from '../index.js';
import { BIRTHS, allKinds, bond, factsIn, CORPUS } from './helpers/fixtures.js';

test('segments are lowercase with hyphens, and convert back to engine keys', () => {
  assert.equal(seg('northNode'), 'north-node');
  assert.equal(seg('lifeWork'), 'life-work');
  assert.equal(seg('Manifesting Generator'), 'manifesting-generator');
  assert.equal(seg('Purva Bhadrapada'), 'purva-bhadrapada');
  assert.equal(seg('2/5'), '2-5');
  assert.equal(engineKey('north-node'), 'northNode');
  assert.equal(engineKey('life-work'), 'lifeWork');
  assert.throws(() => seg('///'), RangeError);
});

test('builders produce the documented patterns', () => {
  assert.equal(ids.natal('tropical', 'sun'), 'natal.tropical.sun');
  assert.equal(ids.natal('hd', 'personality', 'northNode'), 'natal.hd.personality.north-node');
  assert.equal(ids.natal('gk', 'lifeWork'), 'natal.gk.life-work');
  assert.equal(ids.natal('tropical', 'sun', 'Gemini'), 'natal.tropical.sun.gemini');
  assert.equal(ids.hdChannel(34, 10), 'natal.hd.channel.10-34');
  assert.equal(ids.hdCenter('sacral'), 'natal.hd.center.sacral');
  assert.equal(ids.sky('saturn'), 'sky.saturn');
  assert.equal(ids.transit('saturn', 'square', 'sun'), 'transit.saturn.square.sun');
  assert.equal(ids.dasha('Saturn', 'Mercury'), 'dasha.saturn.mercury');
  assert.equal(ids.dasha('Saturn'), 'dasha.saturn');
  assert.equal(ids.hdChannelEm(34, 10), 'hd.channel.10-34.em');
  assert.equal(ids.bondDefinition(9), 'bond.hd.9-0');
  assert.equal(ids.bondDefinition(6), 'bond.hd.6-3');
  assert.equal(ids.bondDefinition(5), 'bond.hd.open');
  assert.equal(ids.bondSynastry('mars', 'square', 'venus'), 'bond.syn.venus.hard.mars', 'bodies in the fixed order, whoever holds which');
  assert.equal(ids.bondSynastry('venus', 'trine', 'venus'), 'bond.syn.venus.soft.venus');
  assert.equal(ids.bondTiming('both-active'), 'bond.timing.both-active');
  assert.equal(ids.hexagram(23), 'hexagram.23');
  assert.equal(ids.instance('transit.saturn.square.sun', '2026-10-03'), 'transit.saturn.square.sun@2026-10-03');
  assert.equal(ids.chapter('transit.saturn.square.sun', '2026-10-03'), 'ch:transit.saturn.square.sun@2026-10-03');
  assert.throws(() => ids.transit('saturn', 'quincunx', 'sun'), RangeError);
  assert.throws(() => ids.hexagram(65), RangeError);
  assert.throws(() => ids.bondSynastry('sun', 'square', 'pluto'), RangeError);
  assert.throws(() => ids.instance('dasha.saturn', '3 Oct'), RangeError);
});

test('grammar: what is and is not a calculation id', () => {
  for (const good of ['natal.tropical.sun', 'hd.channel.10-34.em', 'transit.saturn.square.sun@2026-10-03', 'ch:dasha.saturn.mercury@2027-01-02', 'bond.hd.9-0',
    'ov:transit.saturn.square.sun@2026-10-03+dasha.venus@2027-01-01']) assert.ok(isCalcId(good), good);
  for (const bad of ['Natal.Sun', 'natal..sun', 'natal.gk.lifeWork', 'natal.sun@2026-1-3', 'ch:natal.sun', 'sam@example.com', '', null, 'natal.sun ']) assert.ok(!isCalcId(bad), String(bad));
});

test('parseId splits the families', () => {
  assert.deepEqual(
    (({ form, body, aspect, point, date }) => ({ form, body, aspect, point, date }))(parseId('ch:transit.saturn.square.sun@2026-10-03')),
    { form: 'chapter', body: 'saturn', aspect: 'square', point: 'sun', date: '2026-10-03' });
  assert.equal(parseId('dasha.saturn.mercury').sublord, 'mercury');
  assert.deepEqual(parseId('hd.channel.10-34.em').gates, [10, 34]);
  assert.equal(parseId('natal.hd.type').system, 'hd');
  assert.throws(() => parseId('not an id'), RangeError);
});

test('resolution chain is the documented table', () => {
  assert.deepEqual(editorialTargets('transit.saturn.square.sun'), [['transit.saturn.square.sun', 'transit.saturn.hard.sun']]);
  assert.deepEqual(editorialTargets('transit.saturn.opposition.sun')[0][1], 'transit.saturn.hard.sun');
  assert.deepEqual(editorialTargets('transit.jupiter.trine.venus')[0][1], 'transit.jupiter.soft.venus');
  assert.deepEqual(editorialTargets('transit.jupiter.sextile.venus')[0][1], 'transit.jupiter.soft.venus');
  assert.deepEqual(editorialTargets('transit.pluto.conjunction.moon'), [['transit.pluto.conjunction.moon']]);
  assert.deepEqual(editorialTargets('transit.saturn.conjunction.saturn'), [['cycle.saturn.return']]);
  assert.deepEqual(editorialTargets('transit.north-node.opposition.north-node'), [['cycle.nodal.reversal']]);
  assert.deepEqual(editorialTargets('dasha.saturn'), [['dasha.saturn']]);
  assert.deepEqual(editorialTargets('dasha.saturn.mercury'), [['dasha.saturn'], ['antardasha.mercury']]);
  assert.deepEqual(editorialTargets('hd.channel.10-34.em'), [['hd.channel.10-34.em']]);
  assert.deepEqual(editorialTargets('ch:transit.saturn.square.sun@2026-10-03')[0][1], 'transit.saturn.hard.sun', 'an instance resolves like its base id');
  assert.equal(cycleFor('jupiter', 'opposition', 'jupiter'), null, 'only the eleven listed self-aspects are cycles');
});

test('resolveEditorial returns approved entries only, with the path taken', () => {
  const entries = {
    'transit.saturn.hard.sun': { id: 'transit.saturn.hard.sun', status: 'approved' },
    'transit.saturn.square.sun': { id: 'transit.saturn.square.sun', status: 'reviewed' },
    'dasha.saturn': { id: 'dasha.saturn', status: 'approved' },
    'antardasha.mercury': { id: 'antardasha.mercury', status: 'draft' }
  };
  assert.deepEqual(resolveEditorial('transit.saturn.square.sun', entries).path, ['transit.saturn.hard.sun'], 'a reviewed entry does not render');
  assert.deepEqual(resolveEditorial('dasha.saturn.mercury', entries).path, ['dasha.saturn'], 'the sub-period is still a draft');
  assert.deepEqual(resolveEditorial('hexagram.1', entries), { entries: [], path: [] });
  assert.deepEqual(resolveEditorial('hexagram.1', undefined).path, []);
});

test('every id in every fixture envelope is a well-formed calculation id', () => {
  let n = 0;
  const check = (id, where) => { assert.ok(isCalcId(id), `${where}: ${id}`); n++; };
  for (const b of BIRTHS) {
    for (const e of allKinds(b, { detail: 'full', corpus: CORPUS })) {
      for (const f of factsIn(e)) { check(f.id, `${b.id} fact`); if (f.editorialId) check(f.editorialId, `${b.id} editorialId`); }
      for (const c of e.data.chapters ?? []) {
        check(c.id, 'chapter'); check(c.editorialId, 'chapter.editorialId'); check(c.cause, 'cause');
        c.lenses.forEach((l) => check(l.factId, 'lens')); c.related.forEach((r) => check(r, 'related')); c.resolved.forEach((r) => check(r, 'resolved'));
      }
      Object.keys(e.editorial).forEach((k) => check(k, 'editorial key'));
    }
  }
  const bd = bond(BIRTHS[0], BIRTHS[1], { entitlements: { relationalTimeline: true }, detail: 'full' });
  check(bd.data.structure.definition.id, 'definition');
  bd.data.structure.channels.forEach((c) => check(c.id, 'bond channel'));
  bd.data.structure.synastry.forEach((s) => check(s.id, 'synastry'));
  bd.data.timeline.overlaps.forEach((o) => check(o.id, 'overlap'));
  assert.ok(n > 3000);
});
