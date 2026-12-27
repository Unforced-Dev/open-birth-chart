// Hostile names never become markup: every plate escapes the subject name, place, city pins and
// options.name, and the output parses with no unexpected element or attribute.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderAllPlates, renderPlacesPlate, escSvg } from '../index.js';
import { BIRTHS, SYSTEMS, envelopesFor } from './helpers/envelopes.js';
import { parseSvg, ALLOWED_ELEMENTS } from './helpers/svg.js';

const HOSTILE = [
  '<script>alert(1)</script>',
  '"><img src=x onerror=alert(1)>',
  "'><svg onload=alert(1)>",
  '</text><foreignObject><iframe src=javascript:alert(1)></foreignObject>',
  'A & B <b>bold</b> \u0000\u0007 \uD800 ]]> <!-- x -->'
];

function assertInert(svg, hostile, label) {
  const parsed = parseSvg(svg);
  for (const el of parsed.elements) {
    assert.ok(ALLOWED_ELEMENTS.has(el.name), `${label}: <${el.name}> was injected`);
    for (const a of Object.keys(el.attrs)) assert.ok(!/^on/i.test(a) && !/href$/i.test(a) && a !== 'src', `${label}: attribute ${a}`);
  }
  for (const bad of ['<script', '<img', '<iframe', '<foreignObject', '<b>', '<svg onload']) {
    assert.ok(!svg.includes(bad), `${label}: raw ${bad}`);
  }
  // An event attribute inside any real tag.
  assert.ok(!/<[a-zA-Z][^<>]*\son\w+\s*=/.test(svg), `${label}: an on* attribute in a tag`);
  // The name is still shown, as text.
  const visible = hostile.replace(/[\u0000-\u0008]/g, '').replace(/\uD800/g, '�');
  assert.ok(parsed.texts.some((t) => t.text.includes(visible.slice(0, 12))) || parsed.elements.some((el) => Object.values(el.attrs).some((v) => v.includes(visible.slice(0, 12)))), `${label}: the name is not shown`);
}

test('hostile person names are escaped on all five plates and the Chord', () => {
  const b = BIRTHS.find((x) => x.id === 'exact-nyc');
  // (A lone surrogate cannot reach a person: the contract's share links reject it. options.name
  // below carries it instead.)
  for (const name of HOSTILE.map((h) => h.replace(/\uD800/g, ''))) {
    const env = envelopesFor(b, { person: { name, place: name } });
    const plates = renderAllPlates({ ...env, profile: undefined, chord: env.profile }, { places: { cities: [{ name, lat: 48.85, lon: 2.35 }] } });
    for (const s of [...SYSTEMS, 'chord']) assertInert(plates[s], name, `${s} / ${JSON.stringify(name)}`);
    assert.ok(plates.places.includes('&lt;') || plates.places.includes('&quot;') || plates.places.includes('&amp;'));
  }
});

test('options.name and idPrefix are escaped or sanitised too', () => {
  const env = envelopesFor(BIRTHS[0]);
  for (const name of HOSTILE) {
    const plates = renderAllPlates(env.profile, { name, idPrefix: name });
    for (const s of [...SYSTEMS, 'chord']) assertInert(plates[s], name, `options / ${s}`);
  }
});

test('escSvg escapes the five XML specials and drops what XML cannot hold', () => {
  assert.equal(escSvg(`<a href="x" title='y'>&</a>`), '&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;');
  assert.equal(escSvg('a\u0000b\u001Fc'), 'abc');
  assert.equal(escSvg('\uD83D'), '�');
  assert.equal(escSvg(null), '');
  assert.equal(renderPlacesPlate(envelopesFor(BIRTHS[0]).places, { cities: [{ name: '<x>', lat: 'a', lon: 1 }] }).includes('<x>'), false);
});
