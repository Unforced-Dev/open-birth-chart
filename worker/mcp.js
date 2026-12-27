/**
 * Open Birth Chart remote MCP server — Streamable HTTP, stateless, OAuth 2.1 + RFC 9728/8707.
 *
 * Implements the exact 14 MCP tools across 4 scopes:
 *   charts:read, charts:write, notes:read, notes:write
 *
 * Security & correctness invariants:
 * - Scope gating on BOTH `tools/list` and `tools/call`.
 * - Strict `additionalProperties: false` schema enforcement + explicit rejection of
 *   `labels` / `geneKeysLabels` anywhere in arguments.
 * - Server-side `assertNeutral` + `assertNeutralText` on every non-note output.
 * - Strict `ai_access = 1` isolation on saved people AND saved notes (SQL + JS).
 * - AI-written notes stamped with `author = 'ai'` and `ai_client` / `author_client`.
 * - 1,000 chart units per UTC month on EVERY plan (zero supporter bypass).
 * - Belt-and-braces RFC 8707 audience check via `validateMcpAudience`.
 */

import {
  buildEnvelope,
  buildBondEnvelope,
  computePerson,
  buildHumanDesignSky,
  buildGeneKeysPulse,
  carriesGeneKeysLabels,
  envelopeId,
  subjectKey,
  normalizePerson,
  samplePlan,
  formatFact,
  renderMarkdown,
  resolveEditorial,
  assertNeutral,
  assertNeutralText,
  NeutralityError,
  SYSTEMS,
  CHORD_BODIES,
  HOUSE_SYSTEMS,
  BOND_CONTEXTS,
  AYANAMSA_IDS,
  BODY_NAME,
  GK_SPHERE_NAME_BY_ID,
  parseId,
  seg,
  limits,
  GK_CREDIT,
  GK_CREDIT_SHORT,
  withInterpretations,
  EDITORIAL_ATTRIBUTION,
  KM_PER_DEG,
  haversineKm,
  nearestLinesForPlace
} from '@natal/contract';
import { calculateHumanDesign, analyzePenta } from 'natalengine';
import { renderBodygraphPlate } from '@natal/plates/bodygraph';
import { allowReviewedForEnv, loadContractCorpus, resolveEditorialIds } from './editorial.js';
import { resolvePlace } from './places.js';
import {
  coercePersonInput,
  decodeNotesCursor,
  encodeNotesCursor,
  entitlementsForUserId,
  hasForbiddenLabelsKey,
  readUtf8BodyCapped
} from './api.js';
import { overRateLimit } from './rate-limit.js';
import { MAX_PEOPLE_FREE, MAX_ROWS, clearOtherSelfStatements, digestBirthStatements, replanDigestStatement } from './sync.js';
import {
  SCOPES,
  SITE,
  buildMcpWwwAuthenticate,
  resolveOrigin,
  siteOrigin,
  validateMcpAudience
} from './security.js';

export const MCP_CORS = Object.freeze({
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Accept, Authorization, Mcp-Session-Id, Mcp-Protocol-Version',
  'Access-Control-Expose-Headers': 'Mcp-Session-Id'
});

const MCP_HEADERS = Object.freeze({
  ...MCP_CORS,
  'Cache-Control': 'no-store'
});

export const MAX_MCP_BODY_BYTES = 64 * 1024;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const DETAIL_SET = new Set(limits.DETAIL_LEVELS);
const METERED_TOOLS = new Set(limits.MCP_METERED_TOOLS);
// Same id shape the HTTP notes API accepts.
const SAVED_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
// Unmetered tools run per batch element; cap a batch so one request stays bounded.
const MAX_BATCH = 20;
const FREE_CALLS_PER_MINUTE = 60;
// Newest first. Stateless Streamable HTTP, JSON responses only.
const SUPPORTED_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26'];
const RELATIONSHIPS = new Set(['romantic', 'friend', 'family', 'cofounder']);
const TIMING_SYSTEMS = new Set(['all', 'astrology', 'hd', 'gk', 'vedic']);
const ANCHOR_KINDS = new Set(['chapter', 'calc', 'bond', 'date', 'team']);
const MAX_NOTE_READ_CHARS = 2000;
const MAX_NOTE_CONTEXT_CHARS = 280;
const MAX_NOTE_WRITE_CHARS = 4000;
const MAX_NOTES_LIVE = 2000;
const DAY_MS = 86_400_000;
const UTF8_ENC = new TextEncoder();

export const MCP_COMPACT_TOKEN_CEILING = 2000;
export const MCP_CONTEXT_TOKEN_CEILING = 1500;
const MCP_CONTEXT_TRIM_TARGET = 1480;

/**
 * BPE-calibrated JSON/English token estimator. An estimate, not a tokenizer.
 * Checked 2026-12-17 against tiktoken cl100k_base / o200k_base: it overcounts by 2–11% on minified
 * envelope JSON, markdown and prose, and ~35% on pretty-printed JSON (runs of spaces), so a budget it
 * passes holds on those tokenizers. chars/4 undercounted the same JSON by 17–25%.
 *
 * Replaces naive `chars / 4` (which severely undercounts minified JSON, ISO dates,
 * dot-separated calc IDs, and camelCase keys) with a zero-dependency pre-tokenizer
 * calibrated to `cl100k_base` / `o200k_base` / Claude BPE rules:
 * - JSON structural merged pairs (`":"`, `","`, `":{`, `":[`, `"},`, etc.) = 1 token
 * - Contractions (`'s`, `'t`, `'re`, `'ve`, `'m`, `'ll`, `'d`) = 1 token
 * - Letter runs split on camelCase boundaries; subwords <= 7 chars = 1 token, longer subwords
 *   scaled at ~4.5 chars/subtoken
 * - Digit chunks of 1–3 digits (`\d{1,3}`) = 1 token (matching cl100k/o200k digit grouping)
 * - Multi-byte UTF-8 runs counted from encoded UTF-8 byte length (byte-level BPE)
 */
const BPE_TOKEN_RE =
  /(?::\{|:\[|":"|","|": |", |"\},|"\],|"\}|"\]|\{"|\["|":true|":false|":null)|'(?:s|t|re|ve|m|ll|d)(?![A-Za-z])| ?[A-Za-z]+|\d{1,3}|\r?\n| {2,}|[^\x00-\x7F]+| ?[^\sA-Za-z0-9]/gi;

export function estimateBpeTokens(text) {
  const s = String(text ?? '');
  if (!s) return 0;
  let tokens = 0;
  for (const m of s.matchAll(BPE_TOKEN_RE)) {
    const tok = m[0];
    if (tok[0] === ' ' && tok.length >= 2 && tok.trim() === '') {
      tokens += Math.ceil(tok.length / 4);
      continue;
    }
    if (/^ ?[A-Za-z]+$/.test(tok)) {
      const word = tok.trim();
      const parts = word.split(/(?<=[a-z])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/);
      for (const p of parts) {
        tokens += p.length <= 7 ? 1 : Math.ceil((p.length - 2) / 4.5);
      }
      continue;
    }
    if (/^[^\x00-\x7F]+$/.test(tok)) {
      tokens += Math.ceil(UTF8_ENC.encode(tok).byteLength / 1.5);
      continue;
    }
    tokens += 1;
  }
  return tokens;
}

const SERVER_INSTRUCTIONS = [
  'Open Birth Chart computes deterministic multi-system charts (HD, Gene Keys structure, Tropical astrology + Profections, Jyotish, Astrocartography), timing (±366d), 1:1 Bonds, relocation checks, and Team/Penta analyses in natal.calc/1.',
  'When signed in, call get_my_context once to bootstrap Me, timing, last 5 notes, people, and quota; omitting person defaults to isSelf.',
  'Rules: read uncertainty, frames, and data.rules first. Never guess omitted facts. Name the tradition. Never double-count one sky event across systems. Keep genekeys.com credit with GK labels; no book text. Confirm before save_person or save_note.',
  'Meanings: before explaining a placement, pass includeInterpretations: true (or call lookup_reference) and read the returned editorial notes; never fill in meanings from training data. With an exact birth time, timeSensitive only means near a boundary (±15 min).'
].join(' ');

// ---------------------------------------------------------------------------
// Inline MCP App Bodygraph Resource (SEP-1865) — OHD back-compat (`ui://open-human-design/chart`)
// ---------------------------------------------------------------------------

export const CHART_WIDGET_URI = 'ui://open-human-design/chart';
/** Where the drawing travels in a tool result's `_meta`: hosts hand it to the widget, not the model. */
export const CHART_WIDGET_PAYLOAD_KEY = 'natal/bodygraph';
export const CHART_WIDGET_MIME = 'text/html;profile=mcp-app';

// Hardened postMessage client for MCP App hosts (zero innerHTML sinks, strict
// DOMParser SVG sanitization, zero inline [style] attributes or runtime style
// mutations, loads no URL, and verified parent origin — never wildcard '*'
// targetOrigin).
// Hosts that embed this widget inside an opaque sandbox without document.referrer
// must supply an explicit host origin via their sandbox bridge instead of '*'.
export const CHART_WIDGET_HTML = `<!doctype html><html><head><meta charset="utf-8"><style>
:root{color-scheme:light dark}html,body{margin:0;padding:0;background:transparent;min-height:420px;width:100%}
#w{padding:8px;box-sizing:border-box}
#w svg{width:100%;max-width:440px;height:auto;display:block;margin:0 auto;border-radius:12px;background:#fff}
.none,.none body{min-height:0}
.ph{font:14px/1.5 system-ui,-apple-system,sans-serif;color:#8a8a8a;padding:28px;text-align:center}
.none .ph{padding:12px}
</style></head><body>
<div id="w"><div id="ph" class="ph">Loading bodygraph…</div></div>
<script>(function(){
var w=document.getElementById('w'),done=false,aspect=2.79,lastH=0;
var BLOCKED_TAGS={script:1,foreignobject:1,iframe:1,object:1,embed:1,style:1,link:1,meta:1,base:1,animate:1,set:1,animatemotion:1,animatetransform:1};
function allowedOrigin(raw){
if(!raw||raw==='null')return null;
try{var u=new URL(raw);
if(u.protocol==='https:'||u.hostname==='localhost'||u.hostname==='127.0.0.1'||u.hostname==='[::1]')return u.origin;
}catch(_){}
return null;
}
var parentOrigin=allowedOrigin(document.referrer)||allowedOrigin(typeof location!=='undefined'?location.origin:null);
function postToParent(msg){
if(!parentOrigin||parent===window)return;
try{parent.postMessage(msg,parentOrigin);}catch(_){}
}
function sanitizeSvg(markup){
if(typeof DOMParser==='undefined')return null;
var doc=new DOMParser().parseFromString(markup,'image/svg+xml');
if(!doc||doc.getElementsByTagName('parsererror').length>0)return null;
var root=doc.documentElement;
if(!root||String(root.localName||'').toLowerCase()!=='svg')return null;
var stack=[root];
while(stack.length){
var el=stack.pop();
var attrs=el.attributes?Array.prototype.slice.call(el.attributes):[];
for(var i=0;i<attrs.length;i++){
var an=String(attrs[i].name||'').toLowerCase();
var av=String(attrs[i].value||'');
if(an.indexOf('on')===0||an==='style'||/\\b(?:javascript|vbscript):|data:\\s*text\\/html/i.test(av)){
el.removeAttribute(attrs[i].name);
}else if((an==='href'||an==='xlink:href')&&av.trim().charAt(0)!=='#'){
el.removeAttribute(attrs[i].name);
}
}
var kids=el.children?Array.prototype.slice.call(el.children):[];
for(var j=0;j<kids.length;j++){
var kn=String(kids[j].localName||'').toLowerCase();
if(BLOCKED_TAGS[kn]){el.removeChild(kids[j]);}else{stack.push(kids[j]);}
}
}
return document.importNode(root,true);
}
function applyHeight(){try{
var cw=w.clientWidth||document.documentElement.clientWidth||0;
var rw=cw>0?Math.min(Math.max(240,cw-16),440):0;
var h=rw>0?Math.ceil(rw*aspect)+32:0;
h=Math.max(h,420);
if(h===lastH)return;lastH=h;
var wd=Math.ceil(window.innerWidth)||cw||0;
postToParent({jsonrpc:'2.0',method:'ui/notifications/size-changed',params:{width:wd,height:h}});
postToParent({jsonrpc:'2.0',method:'ui/resize',params:{width:wd,height:h}});
}catch(_){}}
function pick(o,d){if(!o||d>8||typeof o!=='object')return null;
if(typeof o.svg==='string'&&o.svg.indexOf('<svg')>=0)return{svg:o.svg};
for(var k in o){if(Object.prototype.hasOwnProperty.call(o,k)){var r=pick(o[k],d+1);if(r)return r;}}return null;}
function showMessage(text){var p=document.createElement('div');p.className='ph';p.textContent=text;w.replaceChildren(p);}
function renderNone(){done=true;
document.documentElement.className='none';
showMessage('No bodygraph for this answer. The chart is in the text.');
var wd=Math.ceil(window.innerWidth)||0;
postToParent({jsonrpc:'2.0',method:'ui/notifications/size-changed',params:{width:wd,height:64}});
postToParent({jsonrpc:'2.0',method:'ui/resize',params:{width:wd,height:64}});
}
function render(f){if(done||!f)return;
if(f.svg){
var s=sanitizeSvg(f.svg);
if(!s){showMessage('Unable to render bodygraph safely.');return;}
done=true;
var vb=(s.getAttribute('viewBox')||'').split(' ').filter(function(x){return x;});
if(vb.length>=4){var vw=parseFloat(vb[2]),vh=parseFloat(vb[3]);if(vw>0&&vh>0)aspect=vh/vw;}
s.removeAttribute('width');s.removeAttribute('height');s.setAttribute('preserveAspectRatio','xMidYMid meet');
w.replaceChildren(s);
requestAnimationFrame(function(){requestAnimationFrame(applyHeight);});
setTimeout(applyHeight,120);setTimeout(applyHeight,400);setTimeout(applyHeight,900);
}}
window.addEventListener('message',function(e){
if(!parentOrigin||e.source!==parent||e.origin!==parentOrigin)return;
var m=e.data;if(!m||typeof m!=='object')return;
if(m.method==='ui/notifications/tool-result'||m.method==='ui/notifications/tool-input'||m.result){
var f=pick(m.params||m.result||m,0);if(f)render(f);
else if(!done&&m.method==='ui/notifications/tool-result')renderNone();
}
});
window.addEventListener('resize',function(){if(document.documentElement.className==='none')return;lastH=0;applyHeight();});
postToParent({jsonrpc:'2.0',id:1,method:'ui/initialize',params:{appInfo:{name:'natal-chart-widget',version:'1.0.0'},appCapabilities:{},protocolVersion:'2026-01-26'}});
postToParent({jsonrpc:'2.0',method:'ui/notifications/initialized',params:{}});
})();</script></body></html>`;

assertNeutralText(CHART_WIDGET_HTML);

function chartWidgetResourceMeta(origin) {
  return { ui: { csp: { resourceDomains: [origin] } } };
}

function buildChartWidgetResource(origin) {
  return {
    uri: CHART_WIDGET_URI,
    name: 'Bodygraph chart',
    description: 'Inline Human Design bodygraph panel (MCP App).',
    mimeType: CHART_WIDGET_MIME,
    _meta: chartWidgetResourceMeta(origin)
  };
}

function readChartWidgetResource(origin) {
  return {
    uri: CHART_WIDGET_URI,
    mimeType: CHART_WIDGET_MIME,
    text: CHART_WIDGET_HTML,
    _meta: chartWidgetResourceMeta(origin)
  };
}

function buildHdWidgetAttachment(envelope, ctx, { compare = false, isPrivate = false } = {}) {
  const privateMode = isPrivate || !envelope.subject?.birth;
  const mask = privateMode ? [] : maskStringsForEnvelope(envelope);
  const svg = renderBodygraphPlate(envelope, {
    theme: 'light',
    ...(compare ? { frame: 'compare' } : {}),
    showName: !privateMode
  });
  assertNeutralText(svg, { mask });
  const origin = resolveOrigin(ctx.origin, ctx.env);
  const appUrl = envelope.links?.human || `${origin}/human-design`;
  const personName = privateMode ? null : (envelope.subject?.name || null);
  return {
    // Never `structuredContent`: hosts give that to the model, and the SVG alone is ~28k tokens.
    _meta: {
      ui: { resourceUri: CHART_WIDGET_URI },
      [CHART_WIDGET_PAYLOAD_KEY]: {
        svg,
        appUrl,
        name: personName,
        alt: `Human Design bodygraph${personName ? ` for ${personName}` : ''}`
      }
    }
  };
}

// ---------------------------------------------------------------------------
// 14 MCP Tool Definitions
// ---------------------------------------------------------------------------

const BIRTH_OBJECT_SCHEMA = {
  type: 'object',
  required: ['birthDate'],
  additionalProperties: false,
  properties: {
    birthDate: { type: 'string', description: 'YYYY-MM-DD' },
    birthTime: { type: 'string', description: '24h HH:MM; omit if unknown' },
    timeWindow: {
      type: 'object',
      required: ['start', 'end'],
      additionalProperties: false,
      properties: { start: { type: 'string' }, end: { type: 'string' } },
      description: 'Approx. time range'
    },
    place: { type: 'string' },
    lat: { type: 'number' },
    lon: { type: 'number' },
    iana: { type: 'string' },
    utcOffset: { type: 'number', description: 'Hours at birth' }
  }
};

const PERSON_ARG_SCHEMA = {
  oneOf: [
    { type: 'string', description: 'Saved name/id' },
    BIRTH_OBJECT_SCHEMA
  ]
};

const CITY_ARG_SCHEMA = {
  oneOf: [
    { type: 'string' },
    {
      type: 'object',
      required: ['name', 'lat', 'lon'],
      additionalProperties: false,
      properties: { name: { type: 'string' }, lat: { type: 'number' }, lon: { type: 'number' } }
    }
  ]
};

const INTERPRETATIONS_ARG = { type: 'boolean', default: false, description: 'Add the matching CC-BY-4.0 tradition notes (use before explaining what a placement means)' };

export const TOOL_DEFS = Object.freeze([
  {
    name: 'resolve_place',
    requiredScope: null,
    metered: false,
    description: 'Resolve city/region to lat/lon, IANA tz, and historical UTC offset.',
    inputSchema: {
      type: 'object',
      required: ['query'],
      additionalProperties: false,
      properties: {
        query: { type: 'string' },
        date: { type: 'string', description: 'YYYY-MM-DD' },
        time: { type: 'string', description: 'HH:MM' }
      }
    }
  },
  {
    name: 'list_saved_people',
    requiredScope: 'charts:read',
    metered: false,
    description: 'List AI-visible saved people and hidden count.',
    inputSchema: { type: 'object', additionalProperties: false, properties: {} }
  },
  {
    name: 'save_person',
    requiredScope: 'charts:write',
    metered: false,
    description: 'Save a person with AI access on (confirm first).',
    inputSchema: {
      type: 'object',
      required: ['name', 'birth'],
      additionalProperties: false,
      properties: {
        name: { type: 'string' },
        birth: BIRTH_OBJECT_SCHEMA,
        relationship: { type: 'string', enum: ['romantic', 'friend', 'family', 'cofounder'] },
        isSelf: { type: 'boolean' }
      }
    }
  },
  {
    name: 'get_my_context',
    requiredScope: 'charts:read',
    metered: true,
    description: 'Session bootstrap: Me snapshot, timing, last 5 notes, people, quota (1 unit).',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        asOf: { type: 'string' }
      }
    }
  },
  {
    name: 'get_profile',
    requiredScope: null,
    metered: true,
    description: 'Five-system natal profile, Annual Profection, Right Now, top 3 chapters (1 unit; omit person for isSelf).',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        person: PERSON_ARG_SCHEMA,
        person_id: { type: 'string' },
        detail: { type: 'string', enum: ['summary', 'standard', 'full'], default: 'summary' },
        includeInterpretations: INTERPRETATIONS_ARG,
        asOf: { type: 'string' },
        houseSystem: { type: 'string', enum: ['whole-sign', 'placidus'] }
      }
    }
  },
  {
    name: 'get_chart',
    requiredScope: null,
    metered: true,
    _meta: { ui: { resourceUri: CHART_WIDGET_URI } },
    description: 'One system (hd, gk, tropical, vedic, places) + optional sidereal compare for hd/gk (1 unit; omit person for isSelf).',
    inputSchema: {
      type: 'object',
      required: ['system'],
      additionalProperties: false,
      properties: {
        person: PERSON_ARG_SCHEMA,
        person_id: { type: 'string' },
        system: { type: 'string', enum: ['hd', 'gk', 'tropical', 'vedic', 'places'] },
        compare: { type: 'string', enum: ['lahiri', 'fagan-bradley', 'true-sidereal-midpoint'] },
        detail: { type: 'string', enum: ['summary', 'standard', 'full'], default: 'summary' },
        asOf: { type: 'string' },
        houseSystem: { type: 'string', enum: ['whole-sign', 'placidus'] }
      }
    }
  },
  {
    name: 'get_chord',
    requiredScope: null,
    metered: true,
    description: 'One body across all five systems (1 unit; omit person for isSelf).',
    inputSchema: {
      type: 'object',
      required: ['body'],
      additionalProperties: false,
      properties: {
        person: PERSON_ARG_SCHEMA,
        body: { type: 'string', enum: ['sun', 'moon', 'mercury', 'venus', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune', 'pluto', 'northNode'] },
        detail: { type: 'string', enum: ['summary', 'standard', 'full'], default: 'summary' },
        asOf: { type: 'string' },
        houseSystem: { type: 'string', enum: ['whole-sign', 'placidus'] }
      }
    }
  },
  {
    name: 'get_timing',
    requiredScope: null,
    metered: true,
    description: 'Timing chapters, Annual Profection, Vimshottari era, HD sky, and Gene Keys pulse (±366d; 1 unit; omit person for isSelf).',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        person: PERSON_ARG_SCHEMA,
        person_id: { type: 'string' },
        system: { type: 'string', enum: ['all', 'astrology', 'hd', 'gk', 'vedic'], default: 'all' },
        from: { type: 'string' },
        to: { type: 'string' },
        detail: { type: 'string', enum: ['summary', 'standard', 'full'], default: 'summary' },
        includeInterpretations: INTERPRETATIONS_ARG,
        cursor: { type: 'string' },
        asOf: { type: 'string' },
        houseSystem: { type: 'string', enum: ['whole-sign', 'placidus'] }
      }
    }
  },
  {
    name: 'get_bond',
    requiredScope: null,
    metered: true,
    description: '1:1 Bond structure, today snapshot, and overlap timeline when entitled (no scores; 1 unit).',
    inputSchema: {
      type: 'object',
      required: ['a', 'b'],
      additionalProperties: false,
      properties: {
        a: PERSON_ARG_SCHEMA,
        b: PERSON_ARG_SCHEMA,
        context: { type: 'string', enum: ['romantic', 'friend', 'family', 'cofounder'], default: 'friend' },
        include_timing: { type: 'boolean', default: true },
        detail: { type: 'string', enum: ['summary', 'standard', 'full'], default: 'summary' },
        includeInterpretations: INTERPRETATIONS_ARG,
        asOf: { type: 'string' },
        houseSystem: { type: 'string', enum: ['whole-sign', 'placidus'] }
      }
    }
  },
  {
    name: 'check_places',
    requiredScope: null,
    metered: true,
    description: 'Check 1–10 cities against 1 or 2 people’s Astrocartography lines & parans (1 unit; omit person for isSelf).',
    inputSchema: {
      type: 'object',
      required: ['cities'],
      additionalProperties: false,
      properties: {
        person: PERSON_ARG_SCHEMA,
        person_id: { type: 'string' },
        partner: PERSON_ARG_SCHEMA,
        person_b_id: { type: 'string' },
        cities: { type: 'array', minItems: 1, maxItems: 10, items: CITY_ARG_SCHEMA },
        radius_km: { type: 'number', default: 300 },
        detail: { type: 'string', enum: ['summary', 'standard'], default: 'summary' }
      }
    }
  },
  {
    name: 'analyze_team',
    requiredScope: null,
    metered: true,
    description: '3–8 person Human Design Team/Penta roles, which ones nobody brings, channels, and electromagnetics (1 unit).',
    inputSchema: {
      type: 'object',
      required: ['people'],
      additionalProperties: false,
      properties: {
        people: { type: 'array', minItems: 3, maxItems: 8, items: PERSON_ARG_SCHEMA },
        detail: { type: 'string', enum: ['summary', 'standard'], default: 'summary' }
      }
    }
  },
  {
    name: 'lookup_reference',
    requiredScope: null,
    metered: false,
    description: 'CC-BY-4.0 tradition notes for 1–20 editorialIds (also gk.N, gate.N, or natal.gk.* with person). Read these rather than guessing meanings.',
    inputSchema: {
      type: 'object',
      required: ['ids'],
      additionalProperties: false,
      properties: {
        ids: { type: 'array', minItems: 1, maxItems: 20, items: { type: 'string' } },
        person: { type: 'string', description: 'Saved name/id for natal.gk.* (defaults to Me)' }
      }
    }
  },
  {
    name: 'read_notes',
    requiredScope: 'notes:read',
    metered: false,
    description: 'Read AI-visible notes (newest first, 2,000-char cap). A page may be short or empty: continue until nextCursor is null.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        person: { type: 'string' },
        anchor_id: { type: 'string' },
        since: { type: 'string' },
        limit: { type: 'integer', default: 20 },
        cursor: { type: 'string' }
      }
    }
  },
  {
    name: 'save_note',
    requiredScope: 'notes:write',
    metered: false,
    description: 'Save an AI-badged note (confirm first).',
    inputSchema: {
      type: 'object',
      required: ['body'],
      additionalProperties: false,
      properties: {
        body: { type: 'string' },
        person: { type: 'string' },
        other_person: { type: 'string' },
        people: { type: 'array', minItems: 1, maxItems: 8, items: { type: 'string' } },
        anchor_kind: { type: 'string', enum: ['chapter', 'calc', 'bond', 'date', 'team'] },
        anchor_id: { type: 'string' },
        anchor_date: { type: 'string' }
      }
    }
  }
]);

const TOOL_BY_NAME = new Map(TOOL_DEFS.map((t) => [t.name, t]));
// get_editorial was renamed lookup_reference. The old name still runs, unlisted,
// for clients that cached it; drop the alias after 2027-03-01.
const TOOL_ALIASES = Object.freeze({ get_editorial: 'lookup_reference' });
// Transparent legacy OHD tools/call aliases (kept OUT of tools/list so the
// canonical 14-tool surface stays under the 4,400 BPE ceiling; resolved BEFORE
// METERED_TOOLS checks and scope-checked identically to canonical tools).
export const LEGACY_TOOL_ALIASES = Object.freeze({
  compute_chart: 'get_chart',
  compare_charts: 'get_bond',
  get_transits: 'get_timing',
  list_people: 'list_saved_people'
});
const ALLOWED_BIRTH_KEYS = new Set(Object.keys(BIRTH_OBJECT_SCHEMA.properties));
const ALLOWED_WINDOW_KEYS = new Set(['start', 'end']);
const LEGACY_PERSON_NAME = Symbol('legacyPersonName');
const PRIVATE_CHART = Symbol('privateChart');
const LEGACY_TIME_RE = /^(\d{1,2}):(\d{2})$/;

const LEGACY_SYSTEM_MAP = Object.freeze({
  hd: 'hd',
  human_design: 'hd',
  gk: 'gk',
  gene_keys: 'gk',
  tropical: 'tropical',
  astrology: 'tropical',
  vedic: 'vedic',
  jyotish: 'vedic',
  places: 'places',
  astrocartography: 'places'
});

function resolveCanonicalToolName(name) {
  if (typeof name !== 'string') return name;
  if (Object.prototype.hasOwnProperty.call(TOOL_ALIASES, name)) return TOOL_ALIASES[name];
  if (Object.prototype.hasOwnProperty.call(LEGACY_TOOL_ALIASES, name)) return LEGACY_TOOL_ALIASES[name];
  return name;
}

function padLegacyTime(raw) {
  if (typeof raw !== 'string') return raw;
  const trimmed = raw.trim();
  const m = LEGACY_TIME_RE.exec(trimmed);
  if (!m) return trimmed;
  return `${m[1].padStart(2, '0')}:${m[2]}`;
}

function parseLegacyNumber(raw) {
  if (typeof raw === 'number') return raw;
  if (typeof raw === 'string' && raw.trim() !== '') {
    const n = Number(raw.trim());
    if (Number.isFinite(n)) return n;
  }
  return raw;
}

function isTruthyFlag(val) {
  return val === true || val === 1 || val === '1' || val === 'true';
}

function adaptLegacyBirthInput(raw, label = 'birth', fallbackName = null) {
  if (typeof raw === 'string') return raw;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`${label} must be a saved person name/id or a birth object.`);
  }

  const out = {};
  const birthDate = raw.birthDate ?? raw.date;
  if (birthDate !== undefined) out.birthDate = birthDate;

  const timeUnknown = isTruthyFlag(raw.timeUnknown);
  if (!timeUnknown) {
    if (raw.timeWindow && typeof raw.timeWindow === 'object' && !Array.isArray(raw.timeWindow)) {
      out.timeWindow = {
        start: padLegacyTime(raw.timeWindow.start),
        end: padLegacyTime(raw.timeWindow.end)
      };
    } else {
      const rawTime = raw.birthTime ?? raw.time;
      if (rawTime !== undefined && rawTime !== null && String(rawTime).trim() !== '' && String(rawTime).trim().toLowerCase() !== 'unknown') {
        out.birthTime = padLegacyTime(rawTime);
      }
    }
  }

  const place = raw.place ?? raw.city;
  if (typeof place === 'string' && place.trim()) out.place = place.trim();

  const lat = raw.lat ?? raw.latitude;
  if (lat !== undefined && lat !== null && lat !== '') out.lat = parseLegacyNumber(lat);

  const lon = raw.lon ?? raw.longitude;
  if (lon !== undefined && lon !== null && lon !== '') out.lon = parseLegacyNumber(lon);

  if (typeof raw.iana === 'string' && raw.iana.trim()) {
    out.iana = raw.iana.trim();
  }
  if (raw.utcOffset !== undefined && raw.utcOffset !== null && raw.utcOffset !== '') {
    out.utcOffset = parseLegacyNumber(raw.utcOffset);
  }

  const tz = raw.timezone ?? raw.tz;
  if (tz !== undefined && tz !== null && tz !== '') {
    const parsedTz = parseLegacyNumber(tz);
    if (typeof parsedTz === 'number' && Number.isFinite(parsedTz)) {
      if (out.utcOffset === undefined) out.utcOffset = parsedTz;
    } else if (typeof tz === 'string' && tz.trim()) {
      if (out.iana === undefined) out.iana = tz.trim();
    } else if (out.utcOffset === undefined) {
      out.utcOffset = tz;
    }
  }

  const rawName = typeof raw.name === 'string' && raw.name.trim()
    ? raw.name.trim()
    : (typeof fallbackName === 'string' && fallbackName.trim() ? fallbackName.trim() : null);
  if (rawName) out[LEGACY_PERSON_NAME] = rawName;

  return out;
}

export function mapLegacySystem(args) {
  if (typeof args?.system === 'string' && args.system.trim()) {
    const key = args.system.trim().toLowerCase();
    if (Object.prototype.hasOwnProperty.call(LEGACY_SYSTEM_MAP, key)) {
      return LEGACY_SYSTEM_MAP[key];
    }
    throw new Error(`Unsupported system "${args.system}". Use one of: ${SYSTEMS.join(', ')}.`);
  }
  if (args?.systems !== undefined) {
    if (!Array.isArray(args.systems) || args.systems.length === 0) {
      throw new Error(`systems must be a non-empty array with one supported system (${SYSTEMS.join(', ')}).`);
    }
    if (args.systems.length > 1) {
      throw new Error(
        `compute_chart maps to single-system get_chart and cannot accept multiple systems (${args.systems.join(', ')}). Call get_profile for all systems together, or pass a single system.`
      );
    }
    const only = typeof args.systems[0] === 'string' ? args.systems[0].trim().toLowerCase() : '';
    if (Object.prototype.hasOwnProperty.call(LEGACY_SYSTEM_MAP, only)) {
      return LEGACY_SYSTEM_MAP[only];
    }
    throw new Error(`Unsupported system "${String(args.systems[0])}". Use one of: ${SYSTEMS.join(', ')}.`);
  }
  return 'hd';
}

const LEGACY_ALIAS_SPECS = Object.freeze({
  compute_chart: {
    aliasOf: 'get_chart',
    message: 'Tool "compute_chart" is deprecated; call "get_chart" with { person, system: "hd" } instead.',
    adapt(args) {
      const topName = typeof args.name === 'string' ? args.name : null;
      let person;
      if (args.birth !== undefined) {
        person = adaptLegacyBirthInput(args.birth, 'birth', topName);
      } else if (args.person !== undefined) {
        person = adaptLegacyBirthInput(args.person, 'person', topName);
      } else {
        const { systems, system, detail, image, compare, asOf, houseSystem, private: _priv, ...flatBirth } = args;
        person = adaptLegacyBirthInput(flatBirth, 'birth');
      }
      const canonical = { person, system: mapLegacySystem(args) };
      if (args.compare !== undefined) canonical.compare = args.compare;
      if (args.detail !== undefined) canonical.detail = args.detail;
      if (args.asOf !== undefined) canonical.asOf = args.asOf;
      if (args.houseSystem !== undefined) canonical.houseSystem = args.houseSystem;
      if (isTruthyFlag(args.private)) canonical[PRIVATE_CHART] = true;
      return canonical;
    }
  },
  compare_charts: {
    aliasOf: 'get_bond',
    message: 'Tool "compare_charts" is deprecated; call "get_bond" with { a, b, context? } instead.',
    adapt(args) {
      const rawA = args.personA !== undefined ? args.personA : args.a;
      const rawB = args.personB !== undefined ? args.personB : args.b;
      if (rawA === undefined) throw new Error('personA (or a) is required.');
      if (rawB === undefined) throw new Error('personB (or b) is required.');
      const canonical = {
        a: adaptLegacyBirthInput(rawA, 'personA'),
        b: adaptLegacyBirthInput(rawB, 'personB')
      };
      if (args.context !== undefined) canonical.context = args.context;
      if (args.include_timing !== undefined) canonical.include_timing = args.include_timing;
      if (args.detail !== undefined) canonical.detail = args.detail;
      if (args.asOf !== undefined) canonical.asOf = args.asOf;
      if (args.houseSystem !== undefined) canonical.houseSystem = args.houseSystem;
      return canonical;
    }
  },
  get_transits: {
    aliasOf: 'get_timing',
    message: 'Tool "get_transits" is deprecated; call "get_timing" with { person, asOf?, from?, to? } instead.',
    adapt(args) {
      let person;
      if (args.birth !== undefined) {
        person = adaptLegacyBirthInput(args.birth, 'birth', typeof args.name === 'string' ? args.name : null);
      } else if (args.person !== undefined) {
        person = adaptLegacyBirthInput(args.person, 'person', typeof args.name === 'string' ? args.name : null);
      } else if (args.birthDate !== undefined) {
        const { date, asOf, from, to, detail, cursor, houseSystem, ...flatBirth } = args;
        person = adaptLegacyBirthInput(flatBirth, 'birth');
      } else {
        throw new Error('get_transits requires birth (saved person name/id or birth object) or birthDate.');
      }
      const canonical = { person };
      const transitDate = args.date !== undefined ? args.date : args.asOf;
      if (transitDate !== undefined) {
        if (typeof transitDate !== 'string' || !DATE_RE.test(transitDate)) {
          throw new Error('date must be YYYY-MM-DD.');
        }
        canonical.asOf = transitDate;
      }
      if (args.from !== undefined) canonical.from = args.from;
      if (args.to !== undefined) canonical.to = args.to;
      if (args.detail !== undefined) canonical.detail = args.detail;
      if (args.cursor !== undefined) canonical.cursor = args.cursor;
      if (args.houseSystem !== undefined) canonical.houseSystem = args.houseSystem;
      return canonical;
    }
  },
  list_people: {
    aliasOf: 'list_saved_people',
    message: 'Tool "list_people" is deprecated; call "list_saved_people" instead.',
    adapt(args) {
      return { ...args };
    }
  }
});

export const MCP_TOOL_NAMES = Object.freeze(TOOL_DEFS.map((t) => t.name));

/** Return the MCP tool list filtered strictly by the token's granted scopes. */
export function listToolsForScopes(scopes) {
  const granted = new Set((scopes || []).filter((s) => SCOPES.includes(s)));
  return TOOL_DEFS
    .filter((t) => !t.requiredScope || granted.has(t.requiredScope))
    .map(({ name, description, inputSchema, _meta }) => ({ name, description, inputSchema, ...(_meta ? { _meta } : {}) }));
}

// ---------------------------------------------------------------------------
// Strict schema & neutrality guards
// ---------------------------------------------------------------------------

function checkAdditionalProperties(obj, allowedKeys, context) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new Error(`${context} must be an object.`);
  }
  for (const key of Object.keys(obj)) {
    if (!allowedKeys.has(key)) {
      throw new Error(`Unknown property "${key}" in ${context} (additionalProperties: false).`);
    }
  }
}

function validateBirthObject(obj, label) {
  checkAdditionalProperties(obj, ALLOWED_BIRTH_KEYS, label);
  if (typeof obj.birthDate !== 'string' || !DATE_RE.test(obj.birthDate)) {
    throw new Error(`${label}.birthDate must be YYYY-MM-DD.`);
  }
  if (obj.birthTime !== undefined && (typeof obj.birthTime !== 'string' || !TIME_RE.test(obj.birthTime))) {
    throw new Error(`${label}.birthTime must be HH:MM (24-hour).`);
  }
  if (obj.timeWindow !== undefined) {
    checkAdditionalProperties(obj.timeWindow, ALLOWED_WINDOW_KEYS, `${label}.timeWindow`);
    if (typeof obj.timeWindow.start !== 'string' || !TIME_RE.test(obj.timeWindow.start)) {
      throw new Error(`${label}.timeWindow.start must be HH:MM.`);
    }
    if (typeof obj.timeWindow.end !== 'string' || !TIME_RE.test(obj.timeWindow.end)) {
      throw new Error(`${label}.timeWindow.end must be HH:MM.`);
    }
  }
  if (obj.lat !== undefined && (typeof obj.lat !== 'number' || !Number.isFinite(obj.lat) || obj.lat < -90 || obj.lat > 90)) {
    throw new Error(`${label}.lat must be a number between -90 and 90.`);
  }
  if (obj.lon !== undefined && (typeof obj.lon !== 'number' || !Number.isFinite(obj.lon) || obj.lon < -180 || obj.lon > 180)) {
    throw new Error(`${label}.lon must be a number between -180 and 180.`);
  }
  if (obj.utcOffset !== undefined && (typeof obj.utcOffset !== 'number' || !Number.isFinite(obj.utcOffset) || obj.utcOffset < -12 || obj.utcOffset > 14)) {
    throw new Error(`${label}.utcOffset must be a number between -12 and 14.`);
  }
}

function hasScope(ctx, scope) {
  return (ctx.scopes || []).includes(scope);
}

function scopeError(what, scope) {
  return new Error(`${what} requires the "${scope}" scope, which this connection does not have.`);
}

// ---------------------------------------------------------------------------
// Saved person resolution & DB helpers
// ---------------------------------------------------------------------------

async function lookupSavedPersonRow(ctx, ref) {
  if (!ctx.userId || !ctx.env?.DB) {
    throw new Error('Saved people require an authenticated account.');
  }
  if (!hasScope(ctx, 'charts:read')) {
    throw scopeError('Looking up saved people', 'charts:read');
  }
  const query = String(ref || '').trim();
  if (!query) throw new Error('Person reference cannot be empty.');

  // Exact match by id or case-insensitive exact match by name — NEVER LIKE.
  // SQL strictly enforces ai_access = 1; hidden people get the same message as missing ones.
  const { results } = await ctx.env.DB.prepare(`
    SELECT p.*, m.time_certainty, m.time_window_start, m.time_window_end, m.relationship, m.is_self
    FROM people p
    LEFT JOIN obc_person_meta m
      ON m.user_id = p.user_id AND m.person_id = p.id AND m.deleted_at IS NULL
    WHERE p.user_id = ?1
      AND p.deleted_at IS NULL
      AND p.ai_access = 1
      AND (p.id = ?2 OR p.name = ?2 COLLATE NOCASE)
  `).bind(ctx.userId, query).all();

  const allowed = results.filter((r) => Boolean(r.ai_access)); // belt and braces
  if (!allowed.length) {
    throw new Error('No AI-visible saved person matched that query.');
  }
  if (allowed.length > 1) {
    const exactId = allowed.find((r) => r.id === query);
    if (exactId) return exactId;
    throw new Error(`Multiple saved people named "${query}": ${allowed.map((r) => `${r.name} (${r.id}, born ${r.birth_date})`).join('; ')}. Specify the id.`);
  }
  return allowed[0];
}

function savedRowToPersonInput(row) {
  let time;
  const certainty = row.time_certainty || (row.time_unknown ? 'unknown' : 'exact');
  if (certainty === 'unknown' || row.time_unknown) {
    time = { certainty: 'unknown' };
  } else if (certainty === 'approximate' && row.time_window_start && row.time_window_end) {
    time = {
      certainty: 'approximate',
      window: { start: row.time_window_start, end: row.time_window_end }
    };
  } else if (certainty === 'approximate') {
    // Approximate with no stored window: never upgrade a placeholder time to exact.
    time = { certainty: 'unknown' };
  } else if (row.birth_time && TIME_RE.test(row.birth_time)) {
    time = { certainty: 'exact', time: row.birth_time };
  } else {
    time = { certainty: 'unknown' };
  }

  const person = {
    date: row.birth_date,
    time,
    name: row.name
  };
  if (row.loc_lat != null && row.loc_lon != null) {
    person.lat = row.loc_lat;
    person.lon = row.loc_lon;
  }
  if (row.loc_timezone != null) person.utcOffset = row.loc_timezone;
  if (row.loc_iana) person.iana = row.loc_iana;
  if (row.loc_name) person.place = row.loc_name;
  return person;
}

function assertResolvedPlaceForTimedBirth(rawInput, coercedPerson) {
  if (!rawInput || typeof rawInput !== 'object') return;
  if (coercedPerson.time?.certainty === 'unknown') return;
  // Judge what was resolved, not which keys were sent: lat/lon alone or an empty iana still leave UTC+0.
  if (coercedPerson.iana != null || coercedPerson.utcOffset != null) return;
  const place = typeof rawInput.place === 'string' ? rawInput.place.trim() : '';
  if (place) {
    throw new Error(
      `Could not resolve birth place "${place}" to a timezone. Never assume UTC+0 for a timed birth: call resolve_place with a clearer "City, Region/Country" query, or supply explicit iana / utcOffset (and lat/lon).`
    );
  }
  throw new Error(
    'A birth time needs its timezone. Pass place (or call resolve_place first), or an explicit iana / utcOffset; never assume UTC+0. Omit birthTime if the time is unknown.'
  );
}

async function assertUnambiguousInlinePlace(rawInput, coercedPerson, ctx) {
  if (!rawInput || typeof rawInput !== 'object') return;
  if (rawInput.iana != null && String(rawInput.iana).trim() !== '') return;
  if (rawInput.utcOffset != null && Number.isFinite(rawInput.utcOffset)) return;
  const place = typeof rawInput.place === 'string' ? rawInput.place.trim() : '';
  if (!place) return;
  const timeStr = coercedPerson.time?.certainty === 'exact' ? coercedPerson.time.time : '12:00';
  const res = await resolvePlace(place, {
    date: coercedPerson.date,
    time: timeStr,
    limit: 5,
    env: ctx.env
  });
  if (res?.nameAmbiguous) {
    throw new Error(
      `Birth place "${place}" matches multiple cities: ${(res.alternatives || []).join('; ')}. ` +
      'Ask the user which one and call resolve_place, or pass "City, Region/Country" (or explicit iana / utcOffset and lat/lon).'
    );
  }
}

async function resolvePersonArg(ctx, input, label = 'person') {
  if (typeof input === 'string') {
    const row = await lookupSavedPersonRow(ctx, input);
    return savedRowToPersonInput(row);
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error(`${label} must be a saved person name/id or a birth object.`);
  }
  validateBirthObject(input, label);
  const coerced = await coercePersonInput(input, ctx.env);
  await assertUnambiguousInlinePlace(input, coerced, ctx);
  assertResolvedPlaceForTimedBirth(input, coerced);
  if (typeof input[LEGACY_PERSON_NAME] === 'string' && input[LEGACY_PERSON_NAME]) {
    coerced.name = input[LEGACY_PERSON_NAME];
  }
  return coerced;
}

async function lookupSelfPersonRow(ctx) {
  if (!ctx.userId || !ctx.env?.DB) {
    throw new Error('Defaulting to your primary (isSelf) chart requires an authenticated account.');
  }
  if (!hasScope(ctx, 'charts:read')) {
    throw scopeError('Looking up your primary (isSelf) chart', 'charts:read');
  }
  const row = await ctx.env.DB.prepare(`
    SELECT p.*, m.time_certainty, m.time_window_start, m.time_window_end, m.relationship, m.is_self
    FROM people p
    INNER JOIN obc_person_meta m
      ON m.user_id = p.user_id AND m.person_id = p.id AND m.deleted_at IS NULL
    WHERE p.user_id = ?1
      AND p.deleted_at IS NULL
      AND p.ai_access = 1
      AND m.is_self = 1
    ORDER BY m.updated_at DESC, p.id ASC
    LIMIT 1
  `).bind(ctx.userId).first();
  if (!row || !row.ai_access) {
    const problem = await ownChartProblem(ctx);
    const err = new Error(`${problem.tellUser} ${problem.url} ${problem.forYou}`);
    err.code = 'NO_SELF';
    err.problem = problem;
    throw err;
  }
  return row;
}

/**
 * Why the AI can't read the user's own chart, as a sentence it can pass on, the page that fixes it, and
 * what the AI itself should not do. Says that the chart is hidden, never whose or what it is.
 */
async function ownChartProblem(ctx) {
  const { total, me } = await ctx.env.DB.prepare(`
    SELECT COUNT(*) AS total, COALESCE(SUM(m.is_self), 0) AS me
    FROM people p
    LEFT JOIN obc_person_meta m ON m.user_id = p.user_id AND m.person_id = p.id AND m.deleted_at IS NULL
    WHERE p.user_id = ?1 AND p.deleted_at IS NULL
  `).bind(ctx.userId).first();
  const origin = resolveOrigin(ctx.origin, ctx.env);
  const people = `${origin}/people`;
  if (me) {
    return {
      reason: 'hidden',
      tellUser: `Your chart is saved but hidden from AI. Open People on ${SITE.name} and turn on “Let my AI see my chart”, then ask me again.`,
      url: people,
      forYou: 'Do not save a new chart for the user when theirs is hidden.'
    };
  }
  if (total) {
    return {
      reason: 'not_marked',
      tellUser: 'None of your saved charts is marked as you. Open People and choose “This is me” on yours.',
      url: people,
      forYou: 'Do not save a new chart for the user: theirs may be there already.'
    };
  }
  return {
    reason: 'no_chart',
    tellUser: `Your account has no chart yet. Open ${SITE.name}, sign in with the same email and enter your birth details.`,
    url: `${origin}/`,
    forYou: 'Or, if the user gives you their birth details and agrees, save them with save_person and isSelf: true.'
  };
}

async function resolveOptionalPersonArg(ctx, person, personId, label = 'person') {
  const ref = person !== undefined ? person : personId;
  if (ref !== undefined) return resolvePersonArg(ctx, ref, label);
  const selfRow = await lookupSelfPersonRow(ctx);
  return savedRowToPersonInput(selfRow);
}

// ---------------------------------------------------------------------------
// Note hydration, team anchors, account quota & get_my_context helpers
// ---------------------------------------------------------------------------

function parseTeamAnchor(anchorId) {
  if (typeof anchorId !== 'string' || !anchorId.startsWith('team:')) {
    return { ids: [], tag: null };
  }
  const rest = anchorId.slice('team:'.length);
  const pipeIdx = rest.indexOf('|');
  const idsPart = pipeIdx === -1 ? rest : rest.slice(0, pipeIdx);
  const tag = pipeIdx === -1 ? null : (rest.slice(pipeIdx + 1).trim() || null);
  const idsList = [...new Set(idsPart.split(',').map((s) => s.trim()).filter((s) => SAVED_ID_RE.test(s)))];
  return { ids: idsList, tag };
}

function parseTeamIds(anchorId) {
  return parseTeamAnchor(anchorId).ids;
}

async function assertSavedPersonIdVisible(ctx, rawId, label = 'person') {
  const pid = String(rawId || '').trim();
  if (!SAVED_ID_RE.test(pid)) {
    throw new Error(`${label} must be a saved person id.`);
  }
  const row = await ctx.env.DB.prepare(`
    SELECT id FROM people
    WHERE user_id = ?1 AND id = ?2 AND deleted_at IS NULL AND ai_access = 1
  `).bind(ctx.userId, pid).first();
  if (!row) {
    // Do not echo the rejected id so hidden person ids never leak.
    throw new Error(`No AI-visible saved person found for ${label}.`);
  }
  return row.id;
}

function capWords(s) {
  return String(s || '')
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

function normalizeGkAlias(rawId) {
  const m = /^(?:gk|gate)\.(\d{1,2})$/i.exec(String(rawId || '').trim());
  if (m) {
    const n = Number(m[1]);
    if (n >= 1 && n <= 64) return `hexagram.${n}`;
  }
  return null;
}

function compactTriad(spectrum) {
  if (!spectrum || typeof spectrum !== 'object') return null;
  const parts = [spectrum.shadow, spectrum.gift, spectrum.siddhi].filter(Boolean);
  return parts.length ? parts.join(' / ') : null;
}

function compactGkFactText(fact) {
  if (!fact) return null;
  if (fact.value && typeof fact.value === 'object' && fact.value.key != null) {
    const kl = fact.value.line != null ? `${fact.value.key}.${fact.value.line}` : `key ${fact.value.key}`;
    const tri = compactTriad(fact.value.spectrum);
    return tri ? `${kl} · ${tri}` : kl;
  }
  return formatFact(fact);
}

function resolveAnchorMeta(row, { visibleById, natalFactsByPersonId }) {
  const anchorKind = row.anchor_kind ?? null;
  const anchorId = row.anchor_id ?? null;
  const personName = row.person_id ? (visibleById.get(row.person_id)?.name ?? null) : null;
  const otherPersonName = row.other_person_id ? (visibleById.get(row.other_person_id)?.name ?? null) : null;

  let people = null;
  if (anchorKind === 'team' || (typeof anchorId === 'string' && anchorId.startsWith('team:'))) {
    const { ids: idsList, tag } = parseTeamAnchor(anchorId);
    const seedIds = idsList.length ? idsList : [row.person_id, row.other_person_id].filter(Boolean);
    people = [...new Set(seedIds)]
      .filter((id) => visibleById.has(id))
      .map((id) => ({ id, name: visibleById.get(id).name }));
    const prefix = tag ? `Team (${tag})` : 'Team';
    const label = people.length ? `${prefix}: ${people.map((p) => p.name).join(', ')}` : (tag ? `Team (${tag})` : 'Team / Penta');
    return {
      personName,
      otherPersonName,
      ...(people ? { people } : {}),
      anchorLabel: label,
      anchorValue: null,
      anchorEditorialId: null
    };
  }

  let anchorLabel = null;
  let anchorValue = null;
  let anchorEditorialId = null;

  const facts = row.person_id && visibleById.has(row.person_id)
    ? natalFactsByPersonId.get(row.person_id) || null
    : null;

  if (typeof anchorId === 'string' && anchorId) {
    const gkAlias = normalizeGkAlias(anchorId);
    if (gkAlias) {
      const n = gkAlias.split('.')[1];
      anchorLabel = /^gate\./i.test(anchorId) ? `Gate ${n}` : `Key ${n}`;
      anchorValue = anchorLabel;
      anchorEditorialId = gkAlias;
    } else if (/^hexagram\.(\d{1,2})$/i.test(anchorId)) {
      const n = anchorId.split('.')[1];
      anchorLabel = `Key ${n}`;
      anchorValue = `Key ${n}`;
      anchorEditorialId = `hexagram.${n}`;
    } else if (anchorId.startsWith('natal.gk.')) {
      anchorLabel = GK_SPHERE_NAME_BY_ID[anchorId] || capWords(anchorId.slice('natal.gk.'.length));
      const f = facts?.gk?.find((x) => x.id === anchorId);
      if (f) {
        const keyNum = f.value?.key ?? f.stable?.key ?? null;
        if (f.value?.key != null) {
          anchorValue = f.value.line != null ? `Key ${f.value.key}.${f.value.line}` : `Key ${f.value.key}`;
        } else if (keyNum != null) {
          anchorValue = `Key ${keyNum}`;
        }
        anchorEditorialId = f.editorialId || (keyNum != null ? `hexagram.${keyNum}` : null);
      }
    } else if (anchorId.startsWith('natal.hd.')) {
      const rest = anchorId.slice('natal.hd.'.length);
      if (rest.startsWith('channel.')) {
        const ch = rest.slice('channel.'.length);
        anchorLabel = `Channel ${ch}`;
        const f = facts?.hd?.find((x) => x.id === anchorId);
        if (f) anchorValue = formatFact(f);
        anchorEditorialId = anchorId;
      } else if (rest.startsWith('center.')) {
        const c = rest.slice('center.'.length);
        anchorLabel = `${c === 'g' ? 'G' : capWords(c)} center`;
        const f = facts?.hd?.find((x) => x.id === anchorId);
        if (f) anchorValue = formatFact(f);
        anchorEditorialId = anchorId;
      } else if (rest.startsWith('personality.') || rest.startsWith('design.')) {
        const [side, body] = rest.split('.');
        anchorLabel = `${capWords(side)} ${BODY_NAME[body] || capWords(body)}`;
        const f = facts?.hd?.find((x) => x.id === anchorId);
        if (f) {
          const g = f.value?.gate ?? f.stable?.gate ?? null;
          if (f.value?.gate != null) {
            anchorValue = f.value.line != null ? `Gate ${f.value.gate}.${f.value.line}` : `Gate ${f.value.gate}`;
          } else if (g != null) {
            anchorValue = `Gate ${g}`;
          }
          anchorEditorialId = f.editorialId || (g != null ? `hexagram.${g}` : null);
        }
      } else {
        const f = facts?.hd?.find((x) => x.id === anchorId);
        anchorLabel = f ? `Human Design ${f.label}` : `Human Design ${capWords(rest)}`;
        if (f) {
          anchorValue = formatFact(f);
          anchorEditorialId = f.editorialId ?? null;
        }
      }
    } else if (anchorId.startsWith('natal.tropical.')) {
      const f = facts?.tropical?.find((x) => x.id === anchorId);
      anchorLabel = f ? `Tropical ${f.label}` : `Tropical ${capWords(anchorId.slice('natal.tropical.'.length))}`;
      if (f) {
        anchorValue = formatFact(f);
        anchorEditorialId = f.editorialId ?? null;
      }
    } else if (anchorId.startsWith('natal.vedic.')) {
      const f = facts?.vedic?.find((x) => x.id === anchorId);
      anchorLabel = f ? `Vedic ${f.label}` : `Vedic ${capWords(anchorId.slice('natal.vedic.'.length))}`;
      if (f) {
        anchorValue = formatFact(f);
        anchorEditorialId = f.editorialId ?? null;
      }
    } else if (anchorId.startsWith('natal.places.')) {
      const f = facts?.places?.find((x) => x.id === anchorId);
      anchorLabel = f ? f.label : `Places ${capWords(anchorId.slice('natal.places.'.length).replace(/\./g, ' '))}`;
      if (f) {
        anchorValue = formatFact(f);
        anchorEditorialId = f.editorialId ?? null;
      }
    } else if (anchorId.startsWith('ch:') || anchorId.startsWith('transit.') || anchorId.startsWith('cycle.') || anchorId.startsWith('dasha.')) {
      try {
        const p = parseId(anchorId);
        anchorEditorialId = p.base;
        if (p.family === 'transit' && p.body && p.aspect && p.point) {
          anchorLabel = `${capWords(p.body)} ${p.aspect} ${capWords(p.point)}`;
        } else if (p.family === 'dasha' && p.lord) {
          anchorLabel = p.sublord ? `${capWords(p.lord)}–${capWords(p.sublord)} dasha` : `${capWords(p.lord)} dasha`;
        } else if (p.family === 'cycle') {
          anchorLabel = capWords(p.parts.slice(1).join(' '));
        } else {
          anchorLabel = p.base;
        }
      } catch {
        anchorLabel = anchorId;
      }
    } else if (anchorId.startsWith('ov:')) {
      anchorLabel = 'Bond timing overlap';
    } else if (anchorKind === 'bond') {
      anchorLabel = personName && otherPersonName ? `Bond: ${personName} & ${otherPersonName}` : 'Bond';
    } else {
      anchorLabel = anchorId;
    }
  } else if (anchorKind === 'bond') {
    anchorLabel = personName && otherPersonName ? `Bond: ${personName} & ${otherPersonName}` : 'Bond';
  } else if (anchorKind === 'calc') {
    anchorLabel = 'Chart';
  } else if (anchorKind === 'chapter') {
    anchorLabel = 'Chapter';
  } else if (anchorKind === 'date') {
    anchorLabel = row.anchor_date || 'Date';
  }

  return {
    personName,
    otherPersonName,
    anchorLabel,
    anchorValue,
    anchorEditorialId
  };
}

function rawTeamMemberTokens(anchorId) {
  if (typeof anchorId !== 'string' || !anchorId.startsWith('team:')) return [];
  const rest = anchorId.slice('team:'.length);
  const pipeIdx = rest.indexOf('|');
  const idsPart = pipeIdx === -1 ? rest : rest.slice(0, pipeIdx);
  return [...new Set(idsPart.split(',').map((s) => s.trim()).filter(Boolean))];
}

function referencedPersonIdsForNote(row) {
  const ids = new Set();
  if (typeof row?.person_id === 'string' && row.person_id.trim()) ids.add(row.person_id.trim());
  if (typeof row?.other_person_id === 'string' && row.other_person_id.trim()) ids.add(row.other_person_id.trim());
  if (row?.anchor_kind === 'team' || (typeof row?.anchor_id === 'string' && row.anchor_id.startsWith('team:'))) {
    for (const tid of rawTeamMemberTokens(row.anchor_id)) ids.add(tid);
  }
  return [...ids];
}

// SQL guard (requires obc_notes aliased as `n`) enforcing that every referenced person
// is live and AI-visible. Paired with JS `filterAiVisibleNotes` for defense-in-depth
// (e.g., team anchors containing nonexistent/unknown ids or non-space whitespace).
const VISIBLE_NOTE_PEOPLE_SQL = `
  (n.person_id IS NULL OR EXISTS (
    SELECT 1 FROM people p1
    WHERE p1.user_id = n.user_id AND p1.id = n.person_id
      AND p1.deleted_at IS NULL AND p1.ai_access = 1
  ))
  AND (n.other_person_id IS NULL OR EXISTS (
    SELECT 1 FROM people p2
    WHERE p2.user_id = n.user_id AND p2.id = n.other_person_id
      AND p2.deleted_at IS NULL AND p2.ai_access = 1
  ))
  AND NOT (
    substr(COALESCE(n.anchor_id, ''), 1, 5) = 'team:'
    AND EXISTS (
      SELECT 1 FROM people ph
      WHERE ph.user_id = n.user_id
        AND (ph.deleted_at IS NOT NULL OR ph.ai_access = 0)
        AND instr(
          ',' || replace(
            CASE
              WHEN instr(substr(n.anchor_id, 6), '|') > 0
                THEN substr(substr(n.anchor_id, 6), 1, instr(substr(n.anchor_id, 6), '|') - 1)
              ELSE substr(n.anchor_id, 6)
            END,
            ' ', ''
          ) || ',',
          ',' || ph.id || ','
        ) > 0
    )
  )
`;

async function filterAiVisibleNotes(ctx, rows) {
  if (!Array.isArray(rows) || !rows.length) return [];
  const basic = rows.filter((r) => Boolean(r && r.ai_access && !r.deleted_at));
  if (!basic.length) return [];
  const allIds = new Set();
  for (const r of basic) {
    for (const pid of referencedPersonIdsForNote(r)) allIds.add(pid);
  }
  if (!allIds.size) return basic;
  if (!ctx.env?.DB || !ctx.userId) return [];
  // One JSON parameter, so any number of ids is one query.
  const { results } = await ctx.env.DB.prepare(`
    SELECT id FROM people
    WHERE user_id = ?1 AND deleted_at IS NULL AND ai_access = 1 AND id IN (SELECT value FROM json_each(?2))
  `).bind(ctx.userId, JSON.stringify([...allIds])).all();
  const visibleIds = new Set((results || []).map((p) => p.id));
  return basic.filter((r) => referencedPersonIdsForNote(r).every((pid) => visibleIds.has(pid)));
}

// One read_notes call looks at no more than this many stored notes (two queries per chunk), so a
// batch of calls stays far below D1's 1,000 queries per request.
const NOTES_CHUNK_ROWS = 50;
const NOTES_MAX_CHUNKS = 4;

/**
 * A page of notes, newest first, that a connected AI may see. `cursor` is where the last page ended;
 * the returned `next` is null at the end. When many notes in a row are hidden, a page can be short
 * or empty and still have a `next`.
 */
async function fetchVisibleNotesPage(ctx, { clauses, params, cursor = null, limit = 20, matchRow = null }) {
  const visible = [];
  let at = cursor;
  for (let chunk = 0; chunk < NOTES_MAX_CHUNKS; chunk++) {
    const chunkParams = [...params];
    const where = [...clauses];
    if (at) {
      const ts = chunkParams.push(at.updatedAt);
      const id = chunkParams.push(at.id);
      where.push(`(n.updated_at < ?${ts} OR (n.updated_at = ?${ts} AND n.id < ?${id}))`);
    }
    chunkParams.push(NOTES_CHUNK_ROWS);
    const { results } = await ctx.env.DB.prepare(`
      SELECT n.* FROM obc_notes n
      WHERE ${where.join(' AND ')}
      ORDER BY n.updated_at DESC, n.id DESC
      LIMIT ?${chunkParams.length}
    `).bind(...chunkParams).all();
    const filtered = await filterAiVisibleNotes(ctx, results || []);
    visible.push(...(matchRow ? filtered.filter(matchRow) : filtered));
    if (visible.length > limit) {
      const rows = visible.slice(0, limit);
      return { rows, next: encodeNotesCursor(rows.at(-1)) };
    }
    if (!results || results.length < NOTES_CHUNK_ROWS) return { rows: visible, next: null };
    at = { updatedAt: results.at(-1).updated_at, id: results.at(-1).id };
  }
  return { rows: visible, next: encodeNotesCursor({ updated_at: at.updatedAt, id: at.id }) };
}

async function hydrateNotesRows(ctx, rows, { maxBodyChars = MAX_NOTE_READ_CHARS, includeClientAlias = true } = {}) {
  if (!rows.length) return [];
  // Names and chart values belong to charts:read. A notes-only connection gets ids and note text.
  const canSeePeople = hasScope(ctx, 'charts:read');
  const referencedIds = new Set();
  const needsNatalIds = new Set();

  for (const r of rows) {
    if (!r || !r.ai_access || r.deleted_at) continue;
    for (const pid of referencedPersonIdsForNote(r)) referencedIds.add(pid);
    if (canSeePeople && r.person_id && typeof r.anchor_id === 'string' && r.anchor_id.startsWith('natal.')) {
      needsNatalIds.add(r.person_id);
    }
  }

  const visibleById = new Map();
  if (referencedIds.size && ctx.env?.DB && ctx.userId) {
    // Strictly enforce ai_access = 1 so hidden people's names/values/notes NEVER leak.
    const { results } = await ctx.env.DB.prepare(`
      SELECT p.*, m.time_certainty, m.time_window_start, m.time_window_end, m.relationship, m.is_self
      FROM people p
      LEFT JOIN obc_person_meta m
        ON m.user_id = p.user_id AND m.person_id = p.id AND m.deleted_at IS NULL
      WHERE p.user_id = ?1
        AND p.deleted_at IS NULL
        AND p.ai_access = 1
        AND p.id IN (SELECT value FROM json_each(?2))
    `).bind(ctx.userId, JSON.stringify([...referencedIds])).all();
    for (const pRow of results || []) visibleById.set(pRow.id, pRow);
  }

  // Defense-in-depth at hydration layer: drop any note referencing a hidden, deleted, or missing person.
  const safeRows = rows.filter((r) => {
    if (!r || !r.ai_access || r.deleted_at) return false;
    return referencedPersonIdsForNote(r).every((pid) => visibleById.has(pid));
  });
  if (!safeRows.length) return [];

  const natalFactsByPersonId = new Map();
  for (const pid of needsNatalIds) {
    const pRow = visibleById.get(pid);
    if (!pRow) continue;
    try {
      const personInput = savedRowToPersonInput(pRow);
      const computed = computePerson(personInput, { timing: 'none', houseSystem: 'whole-sign' });
      natalFactsByPersonId.set(pid, computed.natal.facts);
    } catch {
      // Leave anchorValue null if chart calculation fails.
    }
  }

  return safeRows.map((r) => {
    const meta = resolveAnchorMeta(r, { visibleById: canSeePeople ? visibleById : new Map(), natalFactsByPersonId });
    const client = r.ai_client ?? null;
    const rawBody = String(r.body || '');
    const body = rawBody.length > maxBodyChars ? `${rawBody.slice(0, maxBodyChars - 1)}…` : rawBody;
    return {
      id: r.id,
      personId: r.person_id ?? null,
      ...(canSeePeople ? { personName: meta.personName } : {}),
      otherPersonId: r.other_person_id ?? null,
      ...(canSeePeople ? { otherPersonName: meta.otherPersonName } : {}),
      ...(canSeePeople && meta.people ? { people: meta.people } : {}),
      anchorKind: r.anchor_kind ?? null,
      anchorId: r.anchor_id ?? null,
      anchorLabel: meta.anchorLabel,
      ...(canSeePeople && meta.anchorValue != null ? { anchorValue: meta.anchorValue } : {}),
      ...(canSeePeople && meta.anchorEditorialId ? { anchorEditorialId: meta.anchorEditorialId } : {}),
      anchorDate: r.anchor_date ?? null,
      body,
      author: r.author || 'person',
      aiClient: client,
      ...(includeClientAlias ? { author_client: client } : {}),
      aiAccess: true,
      createdAt: r.created_at,
      updatedAt: r.updated_at
    };
  });
}

async function buildAccountSummary(ctx, nowMs) {
  const month = currentUtcMonth(nowMs);
  const entitlements = await entitlementsForUserId(ctx.env, ctx.userId);
  let usedUnits = 0;
  if (ctx.env?.DB && ctx.userId) {
    try {
      const row = await ctx.env.DB.prepare('SELECT units FROM usage WHERE user_id = ?1 AND month = ?2')
        .bind(ctx.userId, month)
        .first();
      usedUnits = Number(row?.units || 0);
    } catch {
      usedUnits = 0;
    }
  }
  const monthlyLimit = limits.MCP_UNITS_PER_MONTH;
  return {
    plan: entitlements.tier,
    usedUnits,
    remainingUnits: Math.max(0, monthlyLimit - usedUnits),
    monthlyLimit,
    notesMcp: entitlements.notesMcp,
    month
  };
}

function trimNoteBody(body, maxChars) {
  const s = String(body || '');
  return s.length > maxChars ? `${s.slice(0, maxChars - 1)}…` : s;
}

function fitMyContextToBudget(payload, visiblePeopleCount, budget = MCP_CONTEXT_TRIM_TARGET) {
  const fits = (obj) => estimateBpeTokens(JSON.stringify(obj)) <= budget;
  if (fits(payload)) return payload;

  let out = { ...payload };
  let notesTruncated = false;

  // 1. Progressively shorten note bodies while keeping up to 5 recent notes.
  for (const maxBody of [200, 150, 110]) {
    let changed = false;
    const trimmedNotes = out.recentNotes.map((n) => {
      const nextBody = trimNoteBody(n.body, maxBody);
      if (nextBody !== n.body) changed = true;
      return nextBody === n.body ? n : { ...n, body: nextBody };
    });
    if (changed) {
      notesTruncated = true;
      out = { ...out, recentNotes: trimmedNotes, recentNotesTruncated: true };
      if (fits(out)) return out;
    }
  }

  // 2. Drop oldest notes (5 -> 4 -> 3) only if body trimming alone is insufficient.
  for (const keepCount of [4, 3]) {
    if (out.recentNotes.length > keepCount) {
      notesTruncated = true;
      out = { ...out, recentNotes: out.recentNotes.slice(0, keepCount), recentNotesTruncated: true };
      if (fits(out)) return out;
    }
  }

  // 3. Narrow the people preview list if still over budget.
  for (const keepPeople of [12, 8, 5, 3, 1]) {
    if (out.people.length > keepPeople) {
      out = {
        ...out,
        people: out.people.slice(0, keepPeople),
        peopleTotal: visiblePeopleCount
      };
      if (fits(out)) return out;
    }
  }

  // 4. Last-resort note count trim for extreme anchor/name payloads.
  for (const keepCount of [2, 1, 0]) {
    if (out.recentNotes.length > keepCount) {
      notesTruncated = true;
      out = { ...out, recentNotes: out.recentNotes.slice(0, keepCount), recentNotesTruncated: true };
      if (fits(out)) return out;
    }
  }

  if (notesTruncated && !out.recentNotesTruncated) out.recentNotesTruncated = true;
  return out;
}

async function buildMyContextPayload(ctx, { asOfArg = undefined, nowMs } = {}) {
  const now = ctx.env?.NOW ?? new Date(nowMs);
  const asOf = asOfArg || new Date(nowMs).toISOString().slice(0, 10);
  if (asOfArg !== undefined && !DATE_RE.test(asOfArg)) {
    throw new Error('asOf must be YYYY-MM-DD.');
  }

  // Visible people only (never leak hidden people).
  const { results: rawPeople } = await ctx.env.DB.prepare(`
    SELECT p.id, p.name, p.ai_access, m.is_self
    FROM people p
    LEFT JOIN obc_person_meta m
      ON m.user_id = p.user_id AND m.person_id = p.id AND m.deleted_at IS NULL
    WHERE p.user_id = ?1 AND p.deleted_at IS NULL AND p.ai_access = 1
    ORDER BY COALESCE(m.is_self, 0) DESC, p.name COLLATE NOCASE ASC
  `).bind(ctx.userId).all();
  const visiblePeople = rawPeople.filter((r) => Boolean(r.ai_access));
  const people = visiblePeople.slice(0, 20).map((r) => ({
    id: r.id,
    name: r.name,
    isSelf: Boolean(r.is_self)
  }));

  // Account quota summary.
  const acctFull = await buildAccountSummary(ctx, nowMs);
  const account = {
    plan: acctFull.plan,
    remainingUnits: acctFull.remainingUnits,
    monthlyLimit: acctFull.monthlyLimit,
    notesMcp: acctFull.notesMcp
  };

  // Recent 5 hydrated notes (strictly gated on notes:read scope + ai_access = 1 on note AND all referenced people).
  let recentNotes = [];
  let notesIncluded = false;
  if (hasScope(ctx, 'notes:read') && acctFull.notesMcp !== 'none') {
    notesIncluded = true;
    const { rows: safeRows } = await fetchVisibleNotesPage(ctx, {
      clauses: ['n.user_id = ?1', 'n.deleted_at IS NULL', 'n.ai_access = 1', VISIBLE_NOTE_PEOPLE_SQL],
      params: [ctx.userId],
      limit: 5
    });
    const hydrated = await hydrateNotesRows(ctx, safeRows, {
      maxBodyChars: MAX_NOTE_CONTEXT_CHARS,
      includeClientAlias: false
    });
    // Compact recent notes shape to stay well inside <= 1,500 BPE tokens.
    recentNotes = hydrated.map((n) => ({
      id: n.id,
      ...(n.personName ? { personName: n.personName } : {}),
      ...(n.otherPersonName ? { otherPersonName: n.otherPersonName } : {}),
      ...(n.people ? { people: n.people } : {}),
      ...(n.anchorLabel ? { anchorLabel: n.anchorLabel } : {}),
      ...(n.anchorValue ? { anchorValue: n.anchorValue } : {}),
      ...(n.anchorEditorialId ? { anchorEditorialId: n.anchorEditorialId } : {}),
      ...(n.anchorDate ? { anchorDate: n.anchorDate } : {}),
      author: n.author,
      ...(n.aiClient ? { aiClient: n.aiClient } : {}),
      body: n.body,
      updatedAt: n.updatedAt.slice(0, 10)
    }));
  }

  let selfRow = null;
  let problem = null;
  try {
    selfRow = await lookupSelfPersonRow(ctx);
  } catch (err) {
    if (err?.code !== 'NO_SELF') throw err;
    problem = err.problem;
  }

  if (!selfRow) {
    const out = fitMyContextToBudget({
      asOf,
      me: { needsSelf: true, ...problem },
      timingNow: null,
      recentNotes,
      ...(notesIncluded ? {} : { notesAccess: false }),
      people,
      ...(visiblePeople.length > people.length ? { peopleTotal: visiblePeople.length } : {}),
      account
    }, visiblePeople.length);
    const mask = visiblePeople.map((p) => p.name).filter(Boolean);
    const checkCopy = { ...out, recentNotes: out.recentNotes.map((n) => ({ ...n, body: '' })) };
    assertNeutral(checkCopy);
    assertNeutralText(JSON.stringify(checkCopy), { mask });
    return out;
  }

  const person = savedRowToPersonInput(selfRow);
  const corpus = await loadContractCorpus(ctx.env);
  const computed = computePerson(person, { asOf, timing: 'hero', houseSystem: 'whole-sign' });
  const profileEnv = buildEnvelope({
    kind: 'profile',
    person,
    now,
    asOf,
    detail: 'summary',
    houseSystem: 'whole-sign',
    corpus,
    origin: ctx.origin,
    computed
  });

  const factVal = (sys, id) => {
    const f = computed.natal.facts[sys]?.find((x) => x.id === id);
    return f ? formatFact(f) : null;
  };
  const gkFact = (id) => compactGkFactText(computed.natal.facts.gk?.find((x) => x.id === id));

  const d = profileEnv.data;
  const prof = d.profection;
  const era = computed.timing?.era;
  const me = {
    id: selfRow.id,
    name: selfRow.name,
    uncertainty: profileEnv.uncertainty.brief,
    frames: {
      hd: profileEnv.frames.hd.label,
      tropical: profileEnv.frames.tropical.label,
      vedic: `${profileEnv.frames.vedic.label} (${profileEnv.frames.vedic.offsetDeg}°)`
    },
    astro: {
      sun: factVal('tropical', 'natal.tropical.sun'),
      moon: factVal('tropical', 'natal.tropical.moon'),
      ...(factVal('tropical', 'natal.tropical.ascendant') ? { asc: factVal('tropical', 'natal.tropical.ascendant') } : {}),
      ...(prof ? { profection: { age: prof.age, house: prof.house, sign: prof.sign, timeLord: prof.timeLord } } : {})
    },
    hd: {
      type: factVal('hd', 'natal.hd.type'),
      strategy: factVal('hd', 'natal.hd.strategy'),
      authority: factVal('hd', 'natal.hd.authority'),
      profile: factVal('hd', 'natal.hd.profile'),
      definition: factVal('hd', 'natal.hd.definition')
    },
    gk: {
      lifeWork: gkFact('natal.gk.life-work'),
      evolution: gkFact('natal.gk.evolution'),
      radiance: gkFact('natal.gk.radiance'),
      purpose: gkFact('natal.gk.purpose')
    },
    vedic: {
      ...(factVal('vedic', 'natal.vedic.ascendant') ? { lagna: factVal('vedic', 'natal.vedic.ascendant') } : {}),
      moon: factVal('vedic', 'natal.vedic.moon'),
      mahadasha: era?.mahadasha ? formatFact(era.mahadasha) : null,
      ...(era?.antardasha ? { antardasha: formatFact(era.antardasha) } : {})
    }
  };

  const rn = d.rightNow;
  const leadChapter = rn?.chapterId ? d.chapters.find((c) => c.id === rn.chapterId) : null;
  const hdSkyRaw = buildHumanDesignSky(computed.natal.facts.hd, asOf, {
    certainty: computed.person.time.certainty,
    includeShifts: false
  });
  const gkPulseRaw = buildGeneKeysPulse(computed.natal.facts.gk, asOf, {
    scheduleCount: 2,
    includeShiftSpectrum: false
  });
  const fmtCh = (c) => {
    const ed = resolveFullEditorialEntry(c.editorialId, corpus);
    return {
      id: c.id,
      lead: c.lenses?.[0]?.label ?? null,
      ...(ed?.headline ? { headline: ed.headline } : {}),
      phase: c.phase,
      end: c.end
    };
  };
  const skyCh = compactCompletedChannels(hdSkyRaw.completedChannels);
  const timingNow = {
    rightNow: leadChapter
      ? fmtCh(leadChapter)
      : { quietSky: true, ...(rn?.next ? { next: rn.next } : {}) },
    chapters: d.chapters.filter((c) => c.id !== rn?.chapterId).slice(0, 3).map(fmtCh),
    hdSky: {
      ...(skyCh?.electromagnetic ? { electromagnetic: skyCh.electromagnetic } : {}),
      ...(skyCh?.sky ? { sky: skyCh.sky } : {}),
      ...(hdSkyRaw.temporarilyDefinedCenters?.length ? { tempCenters: hdSkyRaw.temporarilyDefinedCenters } : {})
    },
    gkPulse: {
      sun: `${gkPulseRaw.sun.keyLine} · ${compactTriad(gkPulseRaw.sun.spectrum)}`,
      earth: `${gkPulseRaw.earth.keyLine} · ${compactTriad(gkPulseRaw.earth.spectrum)}`,
      ...(gkPulseRaw.resonances?.length
        ? {
            resonances: gkPulseRaw.resonances.slice(0, 3).map((r) => `${r.body} ${r.key}.${r.line} (${r.sphere})`)
          }
        : {})
    }
  };

  const out = fitMyContextToBudget({
    asOf,
    me,
    timingNow,
    recentNotes,
    ...(notesIncluded ? {} : { notesAccess: false }),
    people,
    ...(visiblePeople.length > people.length ? { peopleTotal: visiblePeople.length } : {}),
    account,
    attribution: GK_CREDIT_SHORT
  }, visiblePeople.length);

  // Validate IP wall on everything except user-written note bodies.
  const mask = [
    ...maskStringsForEnvelope(profileEnv),
    ...visiblePeople.map((p) => p.name).filter(Boolean)
  ];
  const checkCopy = { ...out, recentNotes: out.recentNotes.map((n) => ({ ...n, body: '' })) };
  assertNeutral(checkCopy);
  assertNeutralText(JSON.stringify(checkCopy), { mask });
  return out;
}

// ---------------------------------------------------------------------------
// Astrocartography city check & Team/Penta helpers
// ---------------------------------------------------------------------------

function evaluateCityAgainstPlacesEnv(placesEnv, city, radiusKm, { detail = 'standard' } = {}) {
  const isSummary = detail === 'summary';
  const facts = placesEnv.data?.facts || [];
  if (!facts.length) {
    return {
      omitted: true,
      reason: placesEnv.uncertainty?.brief || 'Places lines require a birth time within 20 minutes.',
      withinRadius: [],
      nearest: [],
      nearbyParans: []
    };
  }
  const { within, nearest: rawNearest } = nearestLinesForPlace(
    city.lat,
    city.lon,
    placesEnv.data?.geometry?.lines || [],
    { facts, maxKm: radiusKm, limit: isSummary ? 3 : 5 }
  );
  const shapeLine = (item) => (isSummary
    ? {
        id: item.id,
        distanceKm: item.distanceKm,
        ...(item.timeSensitive ? { timeSensitive: true } : {})
      }
    : {
        id: item.id,
        body: item.planet,
        angle: String(item.angle || '').toUpperCase(),
        label: item.lineLabel,
        distanceKm: item.distanceKm,
        ...(item.timeSensitive ? { timeSensitive: true } : {})
      });
  const withinRadius = within.map(shapeLine);
  const nearest = rawNearest.map(shapeLine);

  const latBandDeg = Math.max(1.5, radiusKm / KM_PER_DEG);
  const crossings = placesEnv.data?.geometry?.crossings || [];
  const nearbyParans = [];
  const seenParans = new Set();
  for (const c of crossings) {
    if (!Number.isFinite(c?.lat) || !Number.isFinite(c?.lon)) continue;
    const latDiffDeg = Math.abs(c.lat - city.lat);
    if (latDiffDeg > latBandDeg) continue;
    const key = [c.a, c.b].sort().join('+') + '@' + c.lat.toFixed(1);
    if (seenParans.has(key)) continue;
    seenParans.add(key);
    nearbyParans.push(isSummary
      ? {
          lines: [c.a, c.b],
          lat: Math.round(c.lat * 10) / 10,
          latDiffKm: Math.round(latDiffDeg * KM_PER_DEG)
        }
      : {
          lines: [c.a, c.b],
          latitude: Math.round(c.lat * 100) / 100,
          latDiffDeg: Math.round(latDiffDeg * 100) / 100,
          latDiffKm: Math.round(latDiffDeg * KM_PER_DEG),
          crossingDistanceKm: Math.round(haversineKm(city.lat, city.lon, c.lat, c.lon))
        });
  }
  nearbyParans.sort((a, b) => (isSummary ? a.latDiffKm - b.latDiffKm : a.latDiffDeg - b.latDiffDeg));

  return {
    omitted: false,
    withinRadius: isSummary ? withinRadius.slice(0, 4) : withinRadius,
    nearest,
    nearbyParans: nearbyParans.slice(0, isSummary ? 2 : 6)
  };
}

function hdChartForPenta(personInput) {
  const norm = normalizePerson(personInput);
  const plan = samplePlan(norm.date, norm.time);
  const sample = plan.nominal != null
    ? plan.natal[plan.nominal]
    : plan.natal[Math.floor(plan.natal.length / 2)];
  const chart = calculateHumanDesign(sample.date, sample.hour, norm.utcOffset);
  return {
    chart,
    name: norm.name || 'Member',
    certainty: norm.time.certainty
  };
}

// ---------------------------------------------------------------------------
// Metering (1,000 chart units per UTC month on EVERY plan; zero bypass)
// ---------------------------------------------------------------------------

function currentUtcMonth(nowMs) {
  return new Date(nowMs).toISOString().slice(0, 7);
}

/**
 * Reserve one unit atomically: the upsert only increments while under the cap, so
 * parallel calls at 999 cannot all pass. Throws when the month's allowance is spent.
 */
async function reserveMeterUnit(ctx, nowMs) {
  if (!ctx.env?.DB || !ctx.userId) return false;
  const month = currentUtcMonth(nowMs);
  const row = await ctx.env.DB.prepare(`
    INSERT INTO usage (user_id, month, units) VALUES (?1, ?2, 1)
    ON CONFLICT (user_id, month) DO UPDATE SET units = units + 1 WHERE units < ?3
    RETURNING units
  `).bind(ctx.userId, month, limits.MCP_UNITS_PER_MONTH).first();
  if (!row) {
    throw new Error(`Monthly MCP allowance reached (${limits.MCP_UNITS_PER_MONTH} chart units per UTC month on every plan). Resets on the 1st of next month (UTC).`);
  }
  return true;
}

/** Give back a reserved unit when the call failed and returned nothing billable. */
async function refundMeterUnit(ctx, nowMs) {
  const month = currentUtcMonth(nowMs);
  await ctx.env.DB.prepare('UPDATE usage SET units = units - 1 WHERE user_id = ?1 AND month = ?2 AND units > 0')
    .bind(ctx.userId, month).run();
}

// ---------------------------------------------------------------------------
// Date clamping for get_timing (clamped to ±366 days)
// ---------------------------------------------------------------------------

function clampDateIso(dateStr, minIso, maxIso) {
  if (dateStr < minIso) return minIso;
  if (dateStr > maxIso) return maxIso;
  return dateStr;
}

function shiftIsoDate(iso, days) {
  const ms = Date.parse(`${iso}T00:00:00Z`) + days * DAY_MS;
  return new Date(ms).toISOString().slice(0, 10);
}

function windowMidpoint(start, end) {
  const [sh, sm] = start.split(':').map(Number);
  const [eh, em] = end.split(':').map(Number);
  const sMin = sh * 60 + sm;
  let eMin = eh * 60 + em;
  if (eMin <= sMin) eMin += 1440;
  const mid = Math.floor((sMin + eMin) / 2) % 1440;
  return `${String(Math.floor(mid / 60)).padStart(2, '0')}:${String(mid % 60).padStart(2, '0')}`;
}

function maskStringsForEnvelope(envelope) {
  const mask = [];
  const subjects = Array.isArray(envelope?.subject) ? envelope.subject : envelope?.subject ? [envelope.subject] : [];
  for (const s of subjects) {
    if (s?.name) mask.push(s.name);
    if (s?.birth?.place) mask.push(s.birth.place);
  }
  return mask;
}

function jsonToolResult(payload, { skipNeutral = false, mask = [], deprecated = null, extra = null } = {}) {
  const out = deprecated ? { ...payload, _deprecated: deprecated } : payload;
  if (!skipNeutral) {
    assertNeutral(out);
  }
  const text = JSON.stringify(out);
  if (!skipNeutral) {
    assertNeutralText(text, { mask });
  }
  return { content: [{ type: 'text', text }], ...(extra || {}) };
}

function compactFramesSummary(frames) {
  const out = {
    hd: frames.hd.label,
    gk: frames.gk.label,
    tropical: frames.tropical.label,
    vedic: `${frames.vedic.label} (${frames.vedic.offsetDeg}°)`
  };
  if (frames.hdCompare) {
    out.hdCompare = `${frames.hdCompare.label} (${frames.hdCompare.offsetDeg}°)`;
  }
  return out;
}

function resolveFullEditorialEntry(calcId, corpus) {
  if (!calcId || !corpus) return null;
  const { entries, path } = resolveEditorial(calcId, corpus);
  const first = entries[0];
  if (!first) return null;
  return {
    id: path[0],
    tradition: first.tradition,
    headline: first.headline,
    tension: first.tension,
    question: first.question
  };
}

function compactProfileSummary(envelope, corpus) {
  const d = envelope.data;
  const rn = d.rightNow;
  const leadChapter = rn.chapterId ? d.chapters.find((c) => c.id === rn.chapterId) : null;
  let rightNow;
  if (leadChapter) {
    const ed = resolveFullEditorialEntry(leadChapter.editorialId, corpus);
    rightNow = {
      chapterId: leadChapter.id,
      lead: leadChapter.lenses[0]?.label ?? null,
      resolved: leadChapter.resolved,
      ...(ed ? { editorial: ed } : {})
    };
  } else {
    const insightEd = d.natalInsightRef?.editorialId
      ? resolveFullEditorialEntry(d.natalInsightRef.editorialId, corpus)
      : null;
    rightNow = {
      quietSky: true,
      next: rn.next ?? null,
      ...(rn.scannedTo ? { scannedTo: rn.scannedTo } : {}),
      ...(rn.natalInsight ? { natalInsight: rn.natalInsight } : {}),
      ...(rn.natalInsightRef ? { natalInsightRef: rn.natalInsightRef } : {}),
      ...(insightEd ? { editorial: insightEd } : {})
    };
  }

  const chapters = d.chapters.map((c) => ({
    id: c.id,
    start: c.start,
    end: c.end,
    peaks: c.peaks,
    phase: c.phase,
    score: c.score,
    lead: c.lenses[0]?.label ?? null,
    ...(c.milestone ? { milestone: c.milestone.label } : {})
  }));

  const systems = {};
  for (const [sys, list] of Object.entries(d.systems || {})) {
    systems[sys] = list.map((f) => ({
      id: f.id,
      value: formatFact(f),
      ...(f.sensitivity === 'timeSensitive' ? { timeSensitive: true } : {})
    }));
  }

  const dailySkyNote = d.dailySkyNote
    ? {
        sun: {
          gate: d.dailySkyNote.sun.gate,
          line: d.dailySkyNote.sun.line,
          ...(d.dailySkyNote.sun.note ? { note: d.dailySkyNote.sun.note } : {})
        },
        moon: {
          gate: d.dailySkyNote.moon.gate,
          line: d.dailySkyNote.moon.line,
          ...(d.dailySkyNote.moon.note ? { note: d.dailySkyNote.moon.note } : {})
        }
      }
    : undefined;

  const compactProfection = d.profection
    ? {
        age: d.profection.age,
        house: d.profection.house,
        sign: d.profection.sign,
        timeLord: d.profection.timeLord,
        natalSign: d.profection.natalPlacement?.sign ?? null,
        natalHouse: d.profection.natalPlacement?.house ?? null,
        periodStart: d.profection.periodStart,
        periodEnd: d.profection.periodEnd
      }
    : null;

  return {
    contract: envelope.contract,
    kind: 'profile',
    id: envelope.id,
    asOf: envelope.asOf,
    ...(envelope.editorialStatus ? { editorialStatus: envelope.editorialStatus } : {}),
    subject: envelope.subject,
    frames: compactFramesSummary(envelope.frames),
    uncertainty: envelope.uncertainty,
    data: {
      rightNow,
      ...(compactProfection ? { profection: compactProfection } : {}),
      ...(d.natalInsightRef ? { natalInsightRef: d.natalInsightRef } : {}),
      ...(dailySkyNote ? { dailySkyNote } : {}),
      chapters,
      systems,
      rules: [...COMPACT_RULES]
    },
    ...(envelope.attribution ? { attribution: GK_CREDIT_SHORT } : {})
  };
}

function compactChordSummary(envelope, profileId) {
  const notations = (envelope.data.notations || []).map((n) => {
    if (!n.fact) {
      return { system: n.system, id: null, label: null, value: null, ...(n.note ? { note: n.note } : {}) };
    }
    const row = {
      system: n.system,
      id: n.fact.id,
      label: n.fact.label,
      value: formatFact(n.fact)
    };
    if (n.fact.sensitivity === 'timeSensitive') row.timeSensitive = true;
    if (n.also?.length) {
      if (n.system === 'places') {
        row.also = n.also.map((f) => `${f.label}: ${formatFact(f)}`);
      } else {
        row.also = n.also.map((f) => ({
          id: f.id,
          label: f.label,
          value: formatFact(f),
          ...(f.sensitivity === 'timeSensitive' ? { timeSensitive: true } : {})
        }));
      }
    }
    if (n.note && n.system !== 'hd' && n.system !== 'gk') row.note = n.note;
    return row;
  });

  return {
    contract: envelope.contract,
    kind: 'chord',
    id: envelope.id,
    profileId,
    asOf: envelope.asOf,
    body: envelope.data.body,
    ...(envelope.editorialStatus ? { editorialStatus: envelope.editorialStatus } : {}),
    uncertaintyNote: envelope.uncertainty.brief,
    data: {
      body: envelope.data.body,
      ...(envelope.data.tropicalLongitude != null ? { tropicalLongitude: envelope.data.tropicalLongitude } : {}),
      notations,
      ...(envelope.data.differs?.length ? { differs: envelope.data.differs } : {})
    },
    ...(envelope.attribution ? { attribution: GK_CREDIT_SHORT } : {})
  };
}

function compactUncertainty(u) {
  if (!u) return u;
  const bt = u.birthTime;
  return {
    birthTime: bt ? { certainty: bt.certainty, nominal: bt.nominal, ...(bt.window ? { window: bt.window } : {}) } : bt,
    ...(u.timezone?.source === 'assumed-utc' ? { timezone: u.timezone } : {}),
    brief: u.brief,
    ...(u.notes?.length ? { notes: u.notes } : {}),
    ...(u.omitted?.length ? { omittedCount: u.omitted.length } : {})
  };
}

function compactProfectionObj(prof) {
  if (!prof) return null;
  return {
    age: prof.age,
    house: prof.house,
    sign: prof.sign,
    timeLord: prof.timeLord,
    natalSign: prof.natalPlacement?.sign ?? null,
    natalHouse: prof.natalPlacement?.house ?? null,
    periodStart: prof.periodStart,
    periodEnd: prof.periodEnd
  };
}

function compactChartSummary(envelope) {
  const d = envelope.data;
  const compactFacts = (list, sys) => {
    const out = [];
    for (const f of list || []) {
      if (sys === 'hd' && f.value && typeof f.value === 'object' && f.value.state === 'absent') continue;
      out.push({
        id: f.id,
        value: formatFact(f),
        ...(f.sensitivity === 'timeSensitive' ? { timeSensitive: true } : {})
      });
    }
    return out;
  };
  const frames = {};
  if (envelope.frames?.[d.system]) {
    const fr = envelope.frames[d.system];
    frames[d.system] = fr.offsetDeg != null ? `${fr.label} (${fr.offsetDeg}°)` : fr.label;
  }
  const data = {
    system: d.system,
    facts: compactFacts(d.facts, d.system)
  };
  if (d.profection) data.profection = compactProfectionObj(d.profection);
  if (d.compare) {
    data.compare = {
      frame: {
        ayanamsa: d.compare.frame.ayanamsa,
        label: d.compare.frame.label,
        offsetDeg: d.compare.frame.offsetDeg
      },
      facts: compactFacts(d.compare.facts, d.system)
    };
  }
  return {
    contract: envelope.contract,
    kind: 'chart',
    id: envelope.id,
    asOf: envelope.asOf,
    ...(envelope.editorialStatus ? { editorialStatus: envelope.editorialStatus } : {}),
    subject: envelope.subject,
    frames,
    uncertainty: compactUncertainty(envelope.uncertainty),
    data,
    ...(envelope.attribution || carriesGeneKeysLabels(data) ? { attribution: GK_CREDIT_SHORT } : {})
  };
}

const COMPACT_RULES = Object.freeze([
  '1 event=1 count; lenses add no weight.',
  'Overlap only if activeCauses has 2+.',
  'Name frame (HD/GK/West tropical; Jyotish Lahiri sidereal).',
  'Never estimate omitted facts.'
]);

function compactCompletedChannels(completed) {
  if (!completed) return completed;
  const fmt = (ch) => `${ch.gates.join('-')} ${ch.name} (${(ch.bodies || []).join('+')})`;
  return {
    ...(completed.electromagnetic?.length ? { electromagnetic: completed.electromagnetic.map(fmt) } : {}),
    ...(completed.sky?.length ? { sky: completed.sky.map(fmt) } : {})
  };
}

function compactTimingSummary(envelope, { system = 'all', humanDesignSky = null, geneKeysPulse = null, corpus = null } = {}) {
  const d = envelope.data;
  const wantAstro = system === 'all' || system === 'astrology';
  const wantVedic = system === 'all' || system === 'vedic';
  const formatChapter = (c) => {
    const rawLead = c.lenses?.[0]?.label ?? null;
    const lead = system === 'all' && rawLead
      ? rawLead.replace(/ birth /g, ' ').replace(/ \(\d+°\)$/, '')
      : rawLead;
    const edHeadline = corpus ? resolveFullEditorialEntry(c.editorialId, corpus)?.headline : null;
    const showPeaks = system !== 'all' || c.phase !== 'past';
    return {
      id: c.id,
      start: c.start,
      end: c.end,
      ...(showPeaks && c.peaks?.length ? { peaks: c.peaks } : {}),
      phase: c.phase,
      score: c.score,
      lead,
      ...(edHeadline ? { headline: edHeadline } : {}),
      ...(c.kind === 'period' ? { kind: c.kind } : {}),
      ...(c.milestone ? { milestone: c.milestone.label } : {}),
      ...(c.datePrecision && c.datePrecision !== 'day' ? { datePrecision: c.datePrecision, dateSpreadDays: c.dateSpreadDays } : {}),
      ...(c.startOpen ? { startOpen: true } : {})
    };
  };

  const data = {
    ...(system !== 'all' ? { asOf: d.asOf } : {}),
    range: d.range
  };

  // Chapters already arrive as one page (and, for system 'vedic', only Dasha periods).
  if (wantAstro || system === 'vedic') {
    data.chapters = (d.chapters || []).map(formatChapter);
    const rn = d.rightNow;
    const leadChapter = d.lead || (rn?.chapterId ? d.chapters.find((c) => c.id === rn.chapterId) : null);
    if (leadChapter) {
      const ed = resolveFullEditorialEntry(leadChapter.editorialId, corpus);
      data.rightNow = {
        chapterId: leadChapter.id,
        lead: leadChapter.lenses?.[0]?.label ?? null,
        resolved: leadChapter.resolved,
        ...(ed ? { editorial: ed } : {})
      };
    } else if (rn) {
      const insightEd = d.natalInsightRef?.editorialId
        ? resolveFullEditorialEntry(d.natalInsightRef.editorialId, corpus)
        : null;
      data.rightNow = {
        quietSky: true,
        next: rn.next ?? null,
        ...(rn.scannedTo ? { scannedTo: rn.scannedTo } : {}),
        ...(rn.natalInsight ? { natalInsight: rn.natalInsight } : {}),
        ...(insightEd ? { editorial: insightEd } : {})
      };
    }
  }

  if (wantAstro) {
    const prof = compactProfectionObj(d.profection);
    if (prof) data.profection = prof;
    if (d.activeCauses != null) data.activeCauses = d.activeCauses;
  }

  if (wantVedic) {
    if (d.era) {
      data.era = {
        mahadasha: d.era.mahadasha ? formatFact(d.era.mahadasha) : null,
        antardasha: d.era.antardasha ? formatFact(d.era.antardasha) : null,
        pratyantardasha: d.era.pratyantardasha ? formatFact(d.era.pratyantardasha) : null
      };
    } else {
      data.era = null;
    }
  }

  if (humanDesignSky) {
    if (system === 'all') {
      // Keep the frame ("Tropical (12:00 UTC)"): without it an agent can't tell the sky gates were
      // read at noon UTC, which matters on gate-change days. The date repeats asOf, so it goes.
      const { date: _d, ...skyRest } = humanDesignSky;
      data.humanDesignSky = skyRest.completedChannels
        ? { ...skyRest, completedChannels: compactCompletedChannels(skyRest.completedChannels) }
        : skyRest;
    } else {
      data.humanDesignSky = humanDesignSky;
    }
  }
  if (geneKeysPulse) {
    if (system === 'all') {
      const { date: _gd, ...gkRest } = geneKeysPulse;
      data.geneKeysPulse = gkRest;
    } else {
      data.geneKeysPulse = geneKeysPulse;
    }
  }
  data.rules = system === 'all' ? [...COMPACT_RULES] : d.rules;

  return {
    contract: envelope.contract,
    kind: 'timing',
    id: envelope.id,
    asOf: envelope.asOf,
    system,
    ...(envelope.editorialStatus ? { editorialStatus: envelope.editorialStatus } : {}),
    subject: envelope.subject,
    frames: compactFramesSummary(envelope.frames),
    uncertainty: compactUncertainty(envelope.uncertainty),
    data,
    ...(data.chapters && envelope.page ? { page: envelope.page } : {}),
    // HD channel names share words with Gene Keys labels (Intimacy, Acceptance), so the sky carries the credit too.
    ...(envelope.attribution || geneKeysPulse || humanDesignSky || carriesGeneKeysLabels(data) ? { attribution: GK_CREDIT_SHORT } : {})
  };
}

function compactBondSummary(envelope) {
  const d = envelope.data;
  const st = d.structure || {};
  const def = st.definition;
  const compactStructure = {
    definition: def ? {
      id: def.id,
      definedTogether: def.definedTogether,
      open: def.open,
      ...(def.range ? { range: def.range } : {}),
      ...(def.sensitivity === 'timeSensitive' ? { timeSensitive: true } : {})
    } : null,
    channels: (st.channels || []).map((ch) => ({
      gates: ch.gates,
      type: ch.type,
      ...(ch.held && ch.held !== 'both' ? { held: ch.held } : {}),
      ...(ch.alternatives?.length ? { alternatives: ch.alternatives } : {}),
      ...(ch.sensitivity === 'timeSensitive' ? { timeSensitive: true } : {})
    })),
    synastry: (st.synastry || []).slice(0, 10).map((s) => ({
      id: s.id,
      aspect: s.aspect,
      a: s.a,
      b: s.b,
      orbDeg: s.orbDeg,
      ...(s.orbIs ? { orbIs: s.orbIs } : {}),
      ...(s.sensitivity === 'timeSensitive' ? { timeSensitive: true } : {})
    })),
    geneKeys: st.geneKeys ? {
      sharedKeys: (st.geneKeys.sharedKeys || []).map((k) => ({
        key: k.key,
        spectrum: k.spectrum,
        a: k.a,
        b: k.b,
        ...(k.sensitivity === 'timeSensitive' ? { timeSensitive: true } : {})
      })),
      partners: (st.geneKeys.partners || []).map((p) => ({
        keyA: p.keyA,
        keyB: p.keyB,
        ...(p.sensitivity === 'timeSensitive' ? { timeSensitive: true } : {})
      })),
      sharedRings: (st.geneKeys.sharedRings || []).map((r) => ({
        name: r.name,
        keysA: r.keysA,
        keysB: r.keysB,
        ...(r.sensitivity === 'timeSensitive' ? { timeSensitive: true } : {})
      }))
    } : null,
    vedic: st.vedic ?? null
  };

  const data = {
    context: d.context,
    structure: compactStructure,
    snapshot: d.snapshot,
    entitlement: d.entitlement,
    ...(d.timeline ? {
      timeline: {
        overlaps: (d.timeline.overlaps || []).slice(0, 6).map((o) => ({
          start: o.start,
          end: o.end,
          peak: o.peak,
          a: o.a,
          b: o.b,
          distinctCauses: o.distinctCauses,
          // Day-precise dates need no caveat; looser ones say how loose.
          ...(o.datePrecision && o.datePrecision !== 'day' ? { datePrecision: o.datePrecision, dateSpreadDays: o.dateSpreadDays } : {})
        })),
        total: d.timeline.total
      }
    } : {}),
    limits: d.limits,
    rules: [...COMPACT_RULES]
  };

  return {
    contract: envelope.contract,
    kind: 'bond',
    id: envelope.id,
    asOf: envelope.asOf,
    ...(envelope.editorialStatus ? { editorialStatus: envelope.editorialStatus } : {}),
    subject: envelope.subject,
    frames: Array.isArray(envelope.frames) ? envelope.frames.map(compactFramesSummary) : envelope.frames,
    uncertainty: Array.isArray(envelope.uncertainty) ? envelope.uncertainty.map(compactUncertainty) : compactUncertainty(envelope.uncertainty),
    data,
    ...(envelope.attribution || carriesGeneKeysLabels(data) ? { attribution: GK_CREDIT_SHORT } : {})
  };
}

/**
 * `includeInterpretations: true`: every CC-BY-4.0 entry the envelope's placements point at, hydrated
 * by the same withInterpretations the .md/.json exports and the app use.
 */
function interpretationEntries(envelope, corpus) {
  const hydrated = withInterpretations(envelope, corpus);
  const editorial = {};
  for (const e of Object.values(hydrated.editorial)) if (e.headline) editorial[e.id] = e;
  return editorial;
}

/**
 * The notes for get_timing's hd/gk views: every gate or key the reply lists (today's sky, upcoming
 * shifts, the Sun/Earth pulse, resonances) points at the I Ching hexagram of the same number. The envelope's chapters belong to other systems, so they
 * are not walked.
 */
function skyNotesEnvelope(envelope, { humanDesignSky = null, geneKeysPulse = null } = {}) {
  const nums = new Set();
  const add = (v) => {
    const g = Number.parseInt(String(v ?? ''), 10);
    if (g >= 1 && g <= 64) nums.add(g);
  };
  for (const v of Object.values(humanDesignSky?.transitGates || {})) add(v);
  for (const s of humanDesignSky?.upcomingShifts || []) { add(s?.to); add(s?.earthTo); }
  for (const body of ['sun', 'earth']) { add(geneKeysPulse?.[body]?.keyLine); add(geneKeysPulse?.[body]?.partner); }
  for (const r of geneKeysPulse?.resonances || []) { add(r?.key); add(r?.sphereKey); }
  for (const s of geneKeysPulse?.upcomingSunShifts || []) { add(s?.sunKey); add(s?.earthKey); }
  return { ...envelope, editorial: {}, data: { notes: [...nums].map((n) => ({ editorialId: `hexagram.${n}` })) } };
}

/** Summary payloads stay compact; interpretations ride beside them with their credit line. */
function withSummaryInterpretations(payload, envelope, corpus, want) {
  if (!want) return payload;
  return { ...payload, editorial: interpretationEntries(envelope, corpus), editorialCredit: EDITORIAL_ATTRIBUTION.text };
}

function errToolResult(message) {
  return { content: [{ type: 'text', text: `Error: ${message}` }], isError: true };
}

// ---------------------------------------------------------------------------
// Tool Execution
// ---------------------------------------------------------------------------

/** Unmetered tools and resource reads cost no chart units, so they share a per-user minute cap. */
async function overFreeCallLimit(ctx) {
  if (!ctx.userId) return null;
  const wait = await overRateLimit(ctx.env, `mcp:${ctx.userId}`, FREE_CALLS_PER_MINUTE);
  return wait == null ? null : `Too many requests in a minute (limit ${FREE_CALLS_PER_MINUTE}). Try again in ${wait} s.`;
}

export async function executeTool(name, rawArgs, ctx) {
  const canonicalName = resolveCanonicalToolName(name);
  if (!METERED_TOOLS.has(canonicalName)) {
    const busy = await overFreeCallLimit(ctx);
    return busy ? errToolResult(busy) : runTool(name, rawArgs, ctx);
  }
  const nowMs = new Date(ctx.env?.NOW ?? new Date()).getTime();
  let reserved;
  try {
    reserved = await reserveMeterUnit(ctx, nowMs);
  } catch (err) {
    return errToolResult(err.message);
  }
  const result = await runTool(name, rawArgs, ctx);
  if (reserved && result?.isError) await refundMeterUnit(ctx, nowMs);
  return result;
}

async function runTool(rawName, rawArgs, ctx) {
  const alias = typeof rawName === 'string' && Object.prototype.hasOwnProperty.call(LEGACY_ALIAS_SPECS, rawName)
    ? LEGACY_ALIAS_SPECS[rawName]
    : null;
  const name = alias
    ? alias.aliasOf
    : (typeof rawName === 'string' && Object.prototype.hasOwnProperty.call(TOOL_ALIASES, rawName)
      ? TOOL_ALIASES[rawName]
      : rawName);
  const deprecated = alias ? { aliasOf: alias.aliasOf, message: alias.message } : null;

  const def = TOOL_BY_NAME.get(name);
  if (!def) {
    const permitted = listToolsForScopes(ctx.scopes).map((t) => t.name);
    return errToolResult(`Unknown tool "${rawName}". Available tools for this connection: ${permitted.join(', ')}.`);
  }

  // enforce scope even on direct tools/call bypassing tools/list (and on legacy aliases)
  if (def.requiredScope && !hasScope(ctx, def.requiredScope)) {
    return errToolResult(scopeError(`Tool "${rawName}"`, def.requiredScope).message);
  }

  const incomingArgs = rawArgs == null ? {} : rawArgs;
  if (typeof incomingArgs !== 'object' || Array.isArray(incomingArgs)) {
    return errToolResult('Tool arguments must be a JSON object.');
  }

  // explicitly reject labels / geneKeysLabels anywhere in arguments (raw or adapted)
  if (hasForbiddenLabelsKey(incomingArgs)) {
    return errToolResult('Gene Keys labels already come with every Gene Keys fact, credited to genekeys.com; the engine\'s labels option is not supported.');
  }

  let args = incomingArgs;
  if (alias) {
    try {
      args = alias.adapt(incomingArgs);
    } catch (err) {
      return errToolResult(err?.message || `Invalid arguments for "${rawName}".`);
    }
    if (hasForbiddenLabelsKey(args)) {
      return errToolResult('Gene Keys labels already come with every Gene Keys fact, credited to genekeys.com; the engine\'s labels option is not supported.');
    }
  }

  const allowedKeys = new Set(Object.keys(def.inputSchema.properties || {}));
  try {
    checkAdditionalProperties(args, allowedKeys, `${rawName} arguments`);
  } catch (err) {
    return errToolResult(err.message);
  }

  const now = ctx.env?.NOW ?? new Date();
  const nowMs = new Date(now).getTime();

  try {
    // 1. resolve_place
    if (name === 'resolve_place') {
      if (typeof args.query !== 'string' || !args.query.trim()) {
        return errToolResult('query is required.');
      }
      if (args.query.length > 200) return errToolResult('query must be at most 200 characters.');
      if (args.date !== undefined && !DATE_RE.test(args.date)) {
        return errToolResult('date must be YYYY-MM-DD.');
      }
      if (args.time !== undefined && !TIME_RE.test(args.time)) {
        return errToolResult('time must be HH:MM.');
      }
      const res = await resolvePlace(args.query, { date: args.date, time: args.time, env: ctx.env });
      const mask = [
        ...res.candidates.flatMap((c) => [c.name, c.region, c.country, c.label].filter(Boolean)),
        ...(res.alternatives || [])
      ];
      return jsonToolResult(res, { mask });
    }

    // 2. list_saved_people
    if (name === 'list_saved_people') {
      if (!ctx.env?.DB || !ctx.userId) return errToolResult('Database unavailable.');
      const { results } = await ctx.env.DB.prepare(`
        SELECT p.id, p.name, p.time_unknown, p.loc_name, p.ai_access,
               m.time_certainty, m.relationship, m.is_self
        FROM people p
        LEFT JOIN obc_person_meta m
          ON m.user_id = p.user_id AND m.person_id = p.id AND m.deleted_at IS NULL
        WHERE p.user_id = ?1 AND p.deleted_at IS NULL
        ORDER BY COALESCE(m.is_self, 0) DESC, p.name COLLATE NOCASE ASC
      `).bind(ctx.userId).all();

      const visible = [];
      let hiddenCount = 0;
      for (const r of results) {
        if (!r.ai_access) {
          hiddenCount++;
          continue;
        }
        visible.push({
          id: r.id,
          name: r.name,
          relationship: r.relationship ?? null,
          isSelf: Boolean(r.is_self),
          timeCertainty: r.time_certainty || (r.time_unknown ? 'unknown' : 'exact'),
          place: r.loc_name ?? null
        });
      }
      const mask = visible.flatMap((p) => [p.name, p.place].filter(Boolean));
      return jsonToolResult({ people: visible, hiddenCount }, { mask, deprecated });
    }

    // 3. save_person
    if (name === 'save_person') {
      if (!ctx.env?.DB || !ctx.userId) return errToolResult('Database unavailable.');
      if (typeof args.name !== 'string' || !args.name.trim() || args.name.trim().length > 200) {
        return errToolResult('name is required (1–200 chars).');
      }
      if (!args.birth || typeof args.birth !== 'object') {
        return errToolResult('birth object is required.');
      }
      if (args.relationship !== undefined && !RELATIONSHIPS.has(args.relationship)) {
        return errToolResult('relationship must be romantic, friend, family, or cofounder.');
      }

      if (args.isSelf !== undefined && typeof args.isSelf !== 'boolean') {
        return errToolResult('isSelf must be a boolean.');
      }
      const isSelf = args.isSelf === true;
      if (isSelf) {
        // Whose chart is Me is the person's own choice, made in People: an AI only fills an empty place.
        const problem = await ownChartProblem(ctx);
        if (problem.reason === 'hidden') {
          const visible = await lookupSelfPersonRow(ctx).catch((err) => {
            if (err?.code !== 'NO_SELF') throw err;
            return null;
          });
          return errToolResult(visible
            ? `Nothing was saved: the user’s own chart is saved already, so omit person to use it. If it is the wrong one, they can open People and choose “This is me” on theirs: ${problem.url}`
            : `Nothing was saved. ${problem.tellUser} ${problem.url} ${problem.forYou}`);
        }
      }

      validateBirthObject(args.birth, 'birth');
      const person = await coercePersonInput(args.birth, ctx.env);
      await assertUnambiguousInlinePlace(args.birth, person, ctx);
      assertResolvedPlaceForTimedBirth(args.birth, person);

      const counts = await ctx.env.DB.prepare(
        'SELECT COUNT(*) AS total, COALESCE(SUM(deleted_at IS NULL), 0) AS live FROM people WHERE user_id = ?1'
      ).bind(ctx.userId).first();
      if (Number(counts?.live || 0) >= MAX_PEOPLE_FREE) {
        return errToolResult(`Maximum of ${MAX_PEOPLE_FREE} saved people reached.`);
      }
      if (Number(counts?.total || 0) >= MAX_ROWS) {
        return errToolResult('Saved people storage limit reached.');
      }

      const id = crypto.randomUUID();
      const stamp = new Date(nowMs).toISOString();
      const certainty = person.time.certainty;
      const birthTime = certainty === 'exact'
        ? person.time.time
        : certainty === 'approximate'
          ? windowMidpoint(person.time.window.start, person.time.window.end)
          : '12:00';
      const timeUnknown = certainty === 'unknown' ? 1 : 0;
      const cleanName = args.name.trim();

      // One batch: the person, the certainty row and the change of Me are saved together or not at all.
      const writes = [ctx.env.DB.prepare(`
        INSERT INTO people (
          user_id, id, name, birth_date, birth_time, time_unknown,
          loc_lat, loc_lon, loc_timezone, loc_iana, loc_name,
          ai_access, created_at, updated_at, deleted_at
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 1, ?12, ?12, NULL)
      `).bind(
        ctx.userId, id, cleanName, person.date, birthTime, timeUnknown,
        person.lat ?? null, person.lon ?? null, person.utcOffset ?? null,
        person.iana ?? null, person.place ? person.place.slice(0, 200) : null,
        stamp
      ), ctx.env.DB.prepare(`
        INSERT INTO obc_person_meta (
          user_id, person_id, time_certainty, time_window_start, time_window_end,
          relationship, is_self, updated_at, deleted_at
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, NULL)
      `).bind(
        ctx.userId, id, certainty,
        certainty === 'approximate' ? person.time.window.start : null,
        certainty === 'approximate' ? person.time.window.end : null,
        args.relationship ?? null, isSelf ? 1 : 0, stamp
      )];
      if (isSelf) {
        // A new Me: the digest's waiting emails were planned from the old one.
        writes.push(...clearOtherSelfStatements(ctx.env.DB, ctx.userId, id, stamp),
          ...digestBirthStatements(ctx.env.DB, ctx.userId, { self: [id] }, stamp));
      }
      if (isSelf || args.relationship) writes.push(replanDigestStatement(ctx.env.DB, ctx.userId, [id], stamp));
      await ctx.env.DB.batch(writes);

      const out = {
        saved: true,
        person: {
          id,
          name: cleanName,
          birthDate: person.date,
          timeCertainty: certainty,
          place: person.place ?? null,
          iana: person.iana ?? null,
          utcOffset: person.utcOffset ?? null,
          relationship: args.relationship ?? null,
          isSelf,
          aiAccess: true
        }
      };
      return jsonToolResult(out, { mask: [cleanName, person.place].filter(Boolean) });
    }

    // 3b. get_my_context (one-call session bootstrap, <= 1,500 BPE tokens, 1 unit)
    if (name === 'get_my_context') {
      if (!ctx.env?.DB || !ctx.userId) {
        return errToolResult('get_my_context requires an authenticated account.');
      }
      const payload = await buildMyContextPayload(ctx, { asOfArg: args.asOf, nowMs });
      // Non-note fields already passed assertNeutral/assertNeutralText inside buildMyContextPayload.
      return jsonToolResult(payload, { skipNeutral: true });
    }

    // 4. get_profile
    if (name === 'get_profile') {
      const person = await resolveOptionalPersonArg(ctx, args.person, args.person_id, 'person');
      const detail = args.detail ?? 'summary';
      if (!DETAIL_SET.has(detail)) return errToolResult('detail must be summary, standard, or full.');
      const houseSystem = args.houseSystem ?? 'whole-sign';
      if (!HOUSE_SYSTEMS.includes(houseSystem)) return errToolResult('Invalid houseSystem.');
      const corpus = await loadContractCorpus(ctx.env);
      const envelope = buildEnvelope({
        kind: 'profile',
        person,
        now,
        asOf: args.asOf,
        detail,
        houseSystem,
        corpus,
        origin: ctx.origin
      });
      const wantNotes = args.includeInterpretations === true;
      const payload = detail === 'summary'
        ? withSummaryInterpretations(compactProfileSummary(envelope, corpus), envelope, corpus, wantNotes)
        : (wantNotes ? withInterpretations(envelope, corpus) : envelope);
      return jsonToolResult(payload, { mask: maskStringsForEnvelope(envelope) });
    }

    // 5. get_chart
    if (name === 'get_chart') {
      if (!SYSTEMS.includes(args.system)) {
        return errToolResult(`system must be one of: ${SYSTEMS.join(', ')}.`);
      }
      if (args.compare !== undefined) {
        if (args.system !== 'hd' && args.system !== 'gk') {
          return errToolResult('compare (sidereal comparison) is only supported for hd and gk charts.');
        }
        if (!AYANAMSA_IDS.includes(args.compare)) {
          return errToolResult(`compare must be one of: ${AYANAMSA_IDS.join(', ')}.`);
        }
      }
      const person = await resolveOptionalPersonArg(ctx, args.person, args.person_id, 'person');
      const detail = args.detail ?? 'summary';
      if (!DETAIL_SET.has(detail)) return errToolResult('detail must be summary, standard, or full.');
      const houseSystem = args.houseSystem ?? 'whole-sign';
      if (!HOUSE_SYSTEMS.includes(houseSystem)) return errToolResult('Invalid houseSystem.');
      const isPrivate = Boolean(args[PRIVATE_CHART]);
      const corpus = await loadContractCorpus(ctx.env);
      const envelope = buildEnvelope({
        kind: 'chart',
        person,
        system: args.system,
        compare: args.compare ?? null,
        now,
        asOf: args.asOf,
        detail,
        houseSystem,
        corpus,
        neutralNames: isPrivate,
        includeBirth: !isPrivate,
        origin: ctx.origin
      });
      const payload = detail === 'summary' ? compactChartSummary(envelope) : envelope;
      // At every detail level: the host opens the widget on each call, and `_meta` costs the model nothing.
      const extra = args.system === 'hd'
        ? buildHdWidgetAttachment(envelope, ctx, { compare: Boolean(args.compare), isPrivate })
        : null;
      return jsonToolResult(payload, {
        mask: isPrivate ? [] : maskStringsForEnvelope(envelope),
        deprecated,
        extra
      });
    }

    // 6. get_chord
    if (name === 'get_chord') {
      if (!CHORD_BODIES.includes(args.body)) {
        return errToolResult(`body must be one of: ${CHORD_BODIES.join(', ')}.`);
      }
      const detail = args.detail ?? 'summary';
      if (!DETAIL_SET.has(detail)) return errToolResult('detail must be summary, standard, or full.');
      const person = await resolveOptionalPersonArg(ctx, args.person, undefined, 'person');
      const houseSystem = args.houseSystem ?? 'whole-sign';
      if (!HOUSE_SYSTEMS.includes(houseSystem)) return errToolResult('Invalid houseSystem.');
      const corpus = await loadContractCorpus(ctx.env);
      const envelope = buildEnvelope({
        kind: 'chord',
        person,
        body: args.body,
        now,
        asOf: args.asOf,
        detail,
        houseSystem,
        corpus,
        origin: ctx.origin
      });
      if (detail === 'summary') {
        const profileId = envelopeId({
          subjects: [subjectKey(normalizePerson(person))],
          kind: 'profile',
          options: { houseSystem, compare: null, asOf: envelope.asOf },
          provenance: envelope.provenance
        });
        return jsonToolResult(compactChordSummary(envelope, profileId), { mask: maskStringsForEnvelope(envelope) });
      }
      return jsonToolResult(envelope, { mask: maskStringsForEnvelope(envelope) });
    }

    // 7. get_timing
    if (name === 'get_timing') {
      const person = await resolveOptionalPersonArg(ctx, args.person, args.person_id, 'person');
      const detail = args.detail ?? 'summary';
      if (!DETAIL_SET.has(detail)) return errToolResult('detail must be summary, standard, or full.');
      const timingSystem = args.system ?? 'all';
      if (!TIMING_SYSTEMS.has(timingSystem)) {
        return errToolResult('system must be one of: all, astrology, hd, gk, vedic.');
      }
      if ((timingSystem === 'hd' || timingSystem === 'gk') && args.cursor !== undefined && args.cursor !== null) {
        return errToolResult(
          `cursor ${JSON.stringify(args.cursor)} belongs to a different timing system/filter; ` +
          `system "${timingSystem}" is not paged. Omit cursor when changing system.`
        );
      }
      const houseSystem = args.houseSystem ?? 'whole-sign';
      if (!HOUSE_SYSTEMS.includes(houseSystem)) return errToolResult('Invalid houseSystem.');

      const asOf = args.asOf || new Date(nowMs).toISOString().slice(0, 10);
      const minDate = shiftIsoDate(asOf, -limits.TIME_TRAVEL_DAYS);
      const maxDate = shiftIsoDate(asOf, limits.TIME_TRAVEL_DAYS);

      let scan = 'full';
      if (args.from !== undefined || args.to !== undefined) {
        if (args.from !== undefined && !DATE_RE.test(args.from)) return errToolResult('from must be YYYY-MM-DD.');
        if (args.to !== undefined && !DATE_RE.test(args.to)) return errToolResult('to must be YYYY-MM-DD.');
        const clampedFrom = args.from ? clampDateIso(args.from, minDate, asOf) : minDate;
        const clampedTo = args.to ? clampDateIso(args.to, asOf, maxDate) : maxDate;
        if (args.from && args.to && args.from > args.to) {
          return errToolResult('from must be on or before to.');
        }
        scan = { from: clampedFrom, to: clampedTo };
      }

      const corpus = await loadContractCorpus(ctx.env);
      const hdOrGk = timingSystem === 'hd' || timingSystem === 'gk';
      const wantHd = timingSystem === 'all' || timingSystem === 'hd';
      const wantGk = timingSystem === 'all' || timingSystem === 'gk';

      // Single computePerson call per get_timing request (skip timing scan completely for hd/gk).
      const computed = computePerson(person, { asOf, timing: hdOrGk ? 'none' : scan, houseSystem });
      let envelope;
      if (hdOrGk) {
        const chartEnv = buildEnvelope({
          kind: 'chart',
          system: timingSystem,
          person,
          now,
          asOf,
          detail: 'summary',
          houseSystem,
          corpus,
          origin: ctx.origin,
          computed
        });
        const range = scan === 'full'
          ? { from: minDate, to: maxDate }
          : { from: scan.from, to: scan.to };
        const id = envelopeId({
          subjects: [subjectKey(computed.person)],
          kind: 'timing',
          options: { houseSystem, compare: null, asOf, range, view: timingSystem },
          provenance: chartEnv.provenance
        });
        envelope = {
          ...chartEnv,
          kind: 'timing',
          id,
          data: { asOf, range, rules: [...COMPACT_RULES] }
        };
      } else {
        envelope = buildEnvelope({
          kind: 'timing',
          person,
          now,
          asOf,
          detail,
          houseSystem,
          scan,
          cursor: args.cursor,
          ...(timingSystem === 'vedic' ? { chapterKinds: ['period'] } : {}),
          ...(timingSystem === 'astrology' ? { chapterKinds: ['transit', 'cycle'] } : {}),
          ...(timingSystem !== 'all' ? { view: timingSystem } : {}),
          corpus,
          origin: ctx.origin,
          computed
        });
      }

      let humanDesignSky = null;
      let geneKeysPulse = null;
      if (wantHd) {
        humanDesignSky = buildHumanDesignSky(computed.natal.facts.hd, asOf, {
          certainty: computed.person.time.certainty,
          includeShifts: timingSystem === 'hd' || detail !== 'summary'
        });
      }
      if (wantGk) {
        geneKeysPulse = buildGeneKeysPulse(computed.natal.facts.gk, asOf, {
          scheduleCount: timingSystem === 'gk' || detail !== 'summary' ? 6 : 5,
          includeShiftSpectrum: timingSystem === 'gk' || detail !== 'summary'
        });
      }

      if (detail === 'summary') {
        const payload = withSummaryInterpretations(compactTimingSummary(envelope, {
          system: timingSystem,
          humanDesignSky,
          geneKeysPulse,
          corpus
        }), hdOrGk ? skyNotesEnvelope(envelope, { humanDesignSky, geneKeysPulse }) : envelope, corpus, args.includeInterpretations === true);
        return jsonToolResult(payload, { mask: maskStringsForEnvelope(envelope), deprecated });
      }

      const richData = { ...envelope.data };
      if (humanDesignSky) richData.humanDesignSky = humanDesignSky;
      if (geneKeysPulse) richData.geneKeysPulse = geneKeysPulse;
      if (hdOrGk) {
        // Chapters, their paging and editorial, and the astrology/Vedic layers belong to other systems.
        for (const k of ['chapters', 'era', 'profection', 'lead', 'rightNow', 'weather', 'activeCauses', 'natalInsightRef']) delete richData[k];
      } else if (timingSystem === 'vedic') {
        delete richData.profection;
      } else if (timingSystem === 'astrology') {
        delete richData.era;
      }
      let notesEnv = envelope;
      if (args.includeInterpretations === true) {
        notesEnv = withInterpretations(hdOrGk ? skyNotesEnvelope(envelope, { humanDesignSky, geneKeysPulse }) : envelope, corpus);
      }
      const { page: envPage, editorial: _chapterNotes, ...envRest } = envelope;
      const attribution = {
        ...(envelope.attribution || {}),
        ...(notesEnv.attribution?.editorial ? { editorial: notesEnv.attribution.editorial } : {}),
        ...(geneKeysPulse || humanDesignSky ? { geneKeys: { ...GK_CREDIT } } : {})
      };
      const payload = {
        ...envRest,
        ...(hdOrGk ? {} : { page: envPage }),
        // hd/gk: chapter notes belong to other systems; the sky's own notes come when asked for.
        ...(!hdOrGk || args.includeInterpretations === true ? { editorial: notesEnv.editorial } : {}),
        system: timingSystem,
        data: richData,
        ...(Object.keys(attribution).length ? { attribution } : {})
      };
      return jsonToolResult(payload, { mask: maskStringsForEnvelope(envelope), deprecated });
    }

    // 8. get_bond
    if (name === 'get_bond') {
      const a = await resolvePersonArg(ctx, args.a, 'a');
      const b = await resolvePersonArg(ctx, args.b, 'b');
      const context = args.context ?? 'friend';
      if (!BOND_CONTEXTS.includes(context)) {
        return errToolResult(`context must be one of: ${BOND_CONTEXTS.join(', ')}.`);
      }
      const detail = args.detail ?? 'summary';
      if (!DETAIL_SET.has(detail)) return errToolResult('detail must be summary, standard, or full.');
      const houseSystem = args.houseSystem ?? 'whole-sign';
      if (!HOUSE_SYSTEMS.includes(houseSystem)) return errToolResult('Invalid houseSystem.');
      const includeTiming = args.include_timing !== false;

      const entitlements = await entitlementsForUserId(ctx.env, ctx.userId);
      const corpus = await loadContractCorpus(ctx.env);
      const envelope = buildBondEnvelope({
        a,
        b,
        context,
        now,
        asOf: args.asOf,
        detail,
        houseSystem,
        entitlements,
        includeTiming,
        corpus,
        origin: ctx.origin
      });
      const wantNotes = args.includeInterpretations === true;
      const payload = detail === 'summary'
        ? withSummaryInterpretations(compactBondSummary(envelope), envelope, corpus, wantNotes)
        : (wantNotes ? withInterpretations(envelope, corpus) : envelope);
      return jsonToolResult(payload, { mask: maskStringsForEnvelope(envelope), deprecated });
    }

    // 8b. check_places (Astrocartography city & relocation check for 1 or 2 people)
    if (name === 'check_places') {
      if (!Array.isArray(args.cities) || args.cities.length < 1 || args.cities.length > 10) {
        return errToolResult('cities must be an array of 1 to 10 city names or { name, lat, lon } objects.');
      }
      const radiusKm = args.radius_km !== undefined ? Number(args.radius_km) : 300;
      if (!Number.isFinite(radiusKm) || radiusKm < 10 || radiusKm > 2000) {
        return errToolResult('radius_km must be a number between 10 and 2000.');
      }
      const detail = args.detail ?? 'summary';
      if (detail !== 'summary' && detail !== 'standard') {
        return errToolResult('detail must be summary or standard.');
      }

      const personA = await resolveOptionalPersonArg(ctx, args.person, args.person_id, 'person');
      const partnerRef = args.partner !== undefined ? args.partner : args.person_b_id;
      const personB = partnerRef !== undefined ? await resolvePersonArg(ctx, partnerRef, 'partner') : null;

      const placesEnvA = buildEnvelope({
        kind: 'chart',
        system: 'places',
        person: personA,
        now,
        detail: 'full',
        origin: ctx.origin
      });
      const placesEnvB = personB
        ? buildEnvelope({
            kind: 'chart',
            system: 'places',
            person: personB,
            now,
            detail: 'full',
            origin: ctx.origin
          })
        : null;

      const resolvedCities = [];
      const mask = [...maskStringsForEnvelope(placesEnvA), ...(placesEnvB ? maskStringsForEnvelope(placesEnvB) : [])];

      for (const rawCity of args.cities) {
        if (typeof rawCity === 'string') {
          const q = rawCity.trim();
          if (!q || q.length > 200) return errToolResult('City names must be non-empty strings of at most 200 characters.');
          const res = await resolvePlace(q, { env: ctx.env });
          const top = res.candidates?.[0] || null;
          if (!top) {
            resolvedCities.push({ query: q, resolved: false, error: `Could not resolve city "${q}".` });
            mask.push(q);
            continue;
          }
          const cityObj = {
            query: q,
            name: top.label || top.name || q,
            lat: top.lat,
            lon: top.lon,
            iana: top.iana ?? null,
            resolved: true,
            ...(res.nameAmbiguous ? {
              nameAmbiguous: true,
              alternatives: res.alternatives,
              warning: `Multiple cities match "${q}"; showing ${top.label || top.name}. Pass "City, State/Country" to confirm.`
            } : {})
          };
          mask.push(q, cityObj.name, top.name, top.region, top.country, ...(res.alternatives || []));
          resolvedCities.push(cityObj);
        } else if (rawCity && typeof rawCity === 'object' && !Array.isArray(rawCity)) {
          checkAdditionalProperties(rawCity, new Set(['name', 'lat', 'lon']), 'cities[]');
          if (typeof rawCity.name !== 'string' || !rawCity.name.trim() || rawCity.name.length > 200) {
            return errToolResult('cities[].name must be a non-empty string of at most 200 characters.');
          }
          if (typeof rawCity.lat !== 'number' || !Number.isFinite(rawCity.lat) || rawCity.lat < -90 || rawCity.lat > 90) {
            return errToolResult('cities[].lat must be a number between -90 and 90.');
          }
          if (typeof rawCity.lon !== 'number' || !Number.isFinite(rawCity.lon) || rawCity.lon < -180 || rawCity.lon > 180) {
            return errToolResult('cities[].lon must be a number between -180 and 180.');
          }
          const cityObj = {
            name: rawCity.name.trim(),
            lat: rawCity.lat,
            lon: rawCity.lon,
            resolved: true
          };
          mask.push(cityObj.name);
          resolvedCities.push(cityObj);
        } else {
          return errToolResult('Each item in cities must be a string or { name, lat, lon }.');
        }
      }

      const cityReports = resolvedCities.map((city) => {
        if (!city.resolved) return city;
        const ambFields = city.nameAmbiguous
          ? { nameAmbiguous: true, alternatives: city.alternatives, warning: city.warning }
          : {};
        const evalA = evaluateCityAgainstPlacesEnv(placesEnvA, city, radiusKm, { detail });
        if (!placesEnvB) {
          return {
            name: city.name,
            lat: city.lat,
            lon: city.lon,
            ...(city.iana ? { iana: city.iana } : {}),
            ...ambFields,
            ...evalA
          };
        }
        const evalB = evaluateCityAgainstPlacesEnv(placesEnvB, city, radiusKm, { detail });
        return {
          name: city.name,
          lat: city.lat,
          lon: city.lon,
          ...(city.iana ? { iana: city.iana } : {}),
          ...ambFields,
          personA: {
            name: placesEnvA.subject?.name || 'Person A',
            ...evalA
          },
          personB: {
            name: placesEnvB.subject?.name || 'Person B',
            ...evalB
          },
          bothHaveLinesWithinRadius: !evalA.omitted && !evalB.omitted && evalA.withinRadius.length > 0 && evalB.withinRadius.length > 0
        };
      });

      const out = {
        kind: 'places_check',
        detail,
        radiusKm,
        subjects: placesEnvB
          ? [
              { name: placesEnvA.subject?.name || 'Person A', ref: placesEnvA.subject?.ref, uncertainty: placesEnvA.uncertainty.brief },
              { name: placesEnvB.subject?.name || 'Person B', ref: placesEnvB.subject?.ref, uncertainty: placesEnvB.uncertainty.brief }
            ]
          : [{ name: placesEnvA.subject?.name || 'Person', ref: placesEnvA.subject?.ref, uncertainty: placesEnvA.uncertainty.brief }],
        cities: cityReports
      };
      return jsonToolResult(out, { mask: mask.filter(Boolean) });
    }

    // 8c. analyze_team (Human Design Team / Penta analysis for 3–8 people)
    if (name === 'analyze_team') {
      if (!Array.isArray(args.people) || args.people.length < 3 || args.people.length > 8) {
        return errToolResult('people must be an array of 3 to 8 saved person refs or birth objects.');
      }
      const detail = args.detail ?? 'summary';
      if (detail !== 'summary' && detail !== 'standard') {
        return errToolResult('detail must be summary or standard.');
      }
      const resolvedPeople = [];
      for (let i = 0; i < args.people.length; i++) {
        resolvedPeople.push(await resolvePersonArg(ctx, args.people[i], `people[${i}]`));
      }
      const entries = resolvedPeople.map((p, idx) => hdChartForPenta({ ...p, name: p.name || `Member ${idx + 1}` }));
      const penta = analyzePenta(entries.map((e) => e.chart), entries.map((e) => e.name));
      const uncertaintyNotes = entries
        .filter((e) => e.certainty !== 'exact')
        .map((e) => `${e.name} has ${e.certainty} birth time; midpoint activations are used and time-sensitive gates/centers may shift.`);

      const out = detail === 'summary'
        ? {
            kind: 'team_penta',
            detail: 'summary',
            frame: 'Tropical (Human Design)',
            memberCount: penta.memberCount,
            isPenta: penta.isPenta,
            groupType: penta.groupType,
            groupCareerType: penta.groupCareerType,
            members: penta.members.map((m) => ({
              name: m.name,
              type: m.type,
              authority: m.authority,
              profile: m.profile
            })),
            filledRoles: penta.filledRoles.map((r) => ({
              center: r.center,
              role: r.role,
              strength: r.strength,
              contributors: r.contributors
            })),
            missingRoles: penta.missingRoles.map((r) => ({
              center: r.center,
              role: r.role
            })),
            groupCenters: penta.groupCenters,
            undefinedForAll: penta.undefinedForAll,
            groupChannels: penta.groupChannels.map((ch) => `${[...ch.gates].sort((a, b) => a - b).join('-')}`),
            electromagneticsCount: penta.electromagnetics.length,
            electromagnetics: penta.electromagnetics.slice(0, 8).map((em) => `${em.personA}+${em.personB}: ${em.gates.join('-')}`),
            circuitBalance: penta.circuitBalance,
            careerTypeDistribution: penta.careerTypeDistribution,
            sharedGatesCount: penta.sharedGates.length,
            sharedGates: [...penta.sharedGates]
              .sort((a, b) => b.sharedBy - a.sharedBy || a.gate - b.gate)
              .slice(0, 8)
              .map((sg) => ({ gate: sg.gate, center: sg.center, sharedBy: sg.sharedBy })),
            recommendations: penta.recommendations,
            stats: penta.stats,
            uncertaintyNotes,
            rules: [
              'Human Design Penta roles describe group mechanics only; no compatibility scores.',
              'Birth-time caveats apply when any member is approximate or unknown.'
            ]
          }
        : {
            kind: 'team_penta',
            detail: 'standard',
            frame: 'Tropical (Human Design)',
            memberCount: penta.memberCount,
            isPenta: penta.isPenta,
            groupType: penta.groupType,
            groupCareerType: penta.groupCareerType,
            members: penta.members,
            roles: penta.roles,
            filledRoles: penta.filledRoles,
            missingRoles: penta.missingRoles,
            groupCenters: penta.groupCenters,
            undefinedForAll: penta.undefinedForAll,
            groupChannels: penta.groupChannels.map((ch) => ({
              id: `natal.hd.channel.${[...ch.gates].sort((a, b) => a - b).join('-')}`,
              gates: ch.gates,
              circuit: ch.circuit
            })),
            electromagnetics: penta.electromagnetics.map((em) => ({
              personA: em.personA,
              personB: em.personB,
              gates: em.gates
            })),
            circuitBalance: penta.circuitBalance,
            careerTypeDistribution: penta.careerTypeDistribution,
            sharedGates: penta.sharedGates.map((sg) => ({
              gate: sg.gate,
              center: sg.center,
              sharedBy: sg.sharedBy,
              members: sg.members
            })),
            recommendations: penta.recommendations,
            stats: penta.stats,
            uncertaintyNotes,
            rules: [
              'Human Design Penta roles describe group mechanics only; no compatibility scores.',
              'Birth-time caveats apply when any member is approximate or unknown.'
            ]
          };
      const mask = resolvedPeople.flatMap((p) => [p.name, p.place].filter(Boolean));
      return jsonToolResult(out, { mask });
    }

    // 9. lookup_reference (formerly get_editorial)
    if (name === 'lookup_reference') {
      if (!Array.isArray(args.ids) || args.ids.length < 1 || args.ids.length > 20) {
        return errToolResult('ids must be an array of 1 to 20 strings.');
      }
      const cleanIds = args.ids.map((s) => (typeof s === 'string' ? s.trim() : '')).filter(Boolean);
      if (cleanIds.length !== args.ids.length || cleanIds.some((id) => id.length > 120)) {
        return errToolResult('Every id in ids must be a non-empty string of at most 120 characters.');
      }

      let gkFacts = null;
      const hasGkSphereId = cleanIds.some((id) => id.startsWith('natal.gk.'));
      if (hasGkSphereId) {
        let row = null;
        if (args.person !== undefined) {
          if (typeof args.person !== 'string' || !args.person.trim()) {
            return errToolResult('person must be a saved person name or id.');
          }
          row = await lookupSavedPersonRow(ctx, args.person);
        } else if (ctx.env?.DB && ctx.userId && hasScope(ctx, 'charts:read')) {
          try {
            row = await lookupSelfPersonRow(ctx);
          } catch (err) {
            if (err?.code !== 'NO_SELF') throw err;
          }
        }
        if (row) {
          const computed = computePerson(savedRowToPersonInput(row), { timing: 'none', houseSystem: 'whole-sign' });
          gkFacts = computed.natal.facts.gk || [];
        }
      }

      const mappedIds = [];
      const remapOrigin = new Map();
      const hints = {};
      const skippedUnresolved = [];
      for (const rawId of cleanIds) {
        const alias = normalizeGkAlias(rawId);
        if (alias) {
          mappedIds.push(alias);
          remapOrigin.set(rawId, alias);
          continue;
        }
        if (rawId.startsWith('natal.gk.')) {
          if (!gkFacts) {
            skippedUnresolved.push(rawId);
            hints[rawId] = 'Pass person (saved name/id) to resolve natal.gk.* to its hexagram.N entry, or pass hexagram.N directly.';
            continue;
          }
          const fact = gkFacts.find((f) => f.id === rawId);
          const keyNum = fact?.value?.key ?? fact?.stable?.key ?? null;
          if (keyNum == null) {
            skippedUnresolved.push(rawId);
            hints[rawId] = fact
              ? `Sphere "${rawId}" has no pinned key for this birth time.`
              : `Unknown Gene Keys sphere "${rawId}".`;
            continue;
          }
          const hexId = `hexagram.${keyNum}`;
          mappedIds.push(hexId);
          remapOrigin.set(rawId, hexId);
          continue;
        }
        mappedIds.push(rawId);
        remapOrigin.set(rawId, rawId);
      }

      const result = mappedIds.length
        ? await resolveEditorialIds([...new Set(mappedIds)], ctx.env)
        : {
            version: (await loadContractCorpus(ctx.env)).version,
            license: 'CC-BY-4.0',
            editorialStatus: (await loadContractCorpus(ctx.env)).editorialStatus,
            stagingPreview: allowReviewedForEnv(ctx.env),
            resolved: {},
            entries: {},
            unresolved: []
          };

      const resolvedOut = {};
      const unresolvedOut = [...skippedUnresolved];
      const baseUnresolved = new Set(result.unresolved || []);
      for (const rawId of cleanIds) {
        if (skippedUnresolved.includes(rawId)) continue;
        const targetId = remapOrigin.get(rawId);
        if (result.resolved?.[targetId]) {
          resolvedOut[rawId] = result.resolved[targetId];
        } else if (baseUnresolved.has(targetId) || !result.resolved?.[targetId]) {
          unresolvedOut.push(rawId);
        }
      }

      const out = {
        ...result,
        resolved: resolvedOut,
        unresolved: unresolvedOut,
        ...(Object.keys(hints).length ? { hints } : {})
      };
      return jsonToolResult(out);
    }

    // 10. read_notes
    if (name === 'read_notes') {
      if (!ctx.env?.DB || !ctx.userId) return errToolResult('Database unavailable.');
      const entitlements = await entitlementsForUserId(ctx.env, ctx.userId);
      if (entitlements.notesMcp === 'none') {
        return errToolResult('Reading notes requires a signed-in account.');
      }

      const limit = Math.max(1, Math.min(20, Number.isInteger(args.limit) ? args.limit : 20));
      const cursor = args.cursor === undefined ? null : decodeNotesCursor(args.cursor);
      if (args.cursor !== undefined && !cursor) return errToolResult('Invalid cursor.');

      let personIdFilter = null;
      if (args.person !== undefined) {
        if (hasScope(ctx, 'charts:read')) {
          const row = await lookupSavedPersonRow(ctx, args.person);
          personIdFilter = row.id;
        } else {
          personIdFilter = String(args.person).trim();
        }
      }

      // STRICT isolation: SQL enforces deleted_at IS NULL, ai_access = 1 on the note,
      // AND live ai_access = 1 on every referenced person_id, other_person_id, and team member.
      const clauses = ['n.user_id = ?1', 'n.deleted_at IS NULL', 'n.ai_access = 1', VISIBLE_NOTE_PEOPLE_SQL];
      const params = [ctx.userId];
      if (personIdFilter) {
        params.push(personIdFilter);
        const pIdx = params.length;
        // Exact comma-delimited match on team:<id1>,<id2>[|<tag>] so p1 never matches p10 or the tag.
        clauses.push(`(n.person_id = ?${pIdx} OR n.other_person_id = ?${pIdx} OR (n.anchor_kind = 'team' AND substr(COALESCE(n.anchor_id, ''), 1, 5) = 'team:' AND instr(',' || replace(CASE WHEN instr(substr(n.anchor_id, 6), '|') > 0 THEN substr(substr(n.anchor_id, 6), 1, instr(substr(n.anchor_id, 6), '|') - 1) ELSE substr(n.anchor_id, 6) END, ' ', '') || ',', ',' || ?${pIdx} || ',') > 0))`);
      }
      if (args.anchor_id) {
        params.push(String(args.anchor_id));
        const aIdx = params.length;
        clauses.push(`(n.anchor_id = ?${aIdx} OR (n.anchor_kind = 'team' AND substr(COALESCE(n.anchor_id, ''), 1, 5) = 'team:' AND instr(COALESCE(n.anchor_id, ''), '|') > 0 AND substr(n.anchor_id, instr(n.anchor_id, '|') + 1) = ?${aIdx}))`);
      }
      if (args.since) {
        if (Number.isNaN(Date.parse(args.since))) return errToolResult('since must be a valid ISO timestamp.');
        params.push(new Date(args.since).toISOString());
        clauses.push(`n.updated_at > ?${params.length}`);
      }

      const matchRow = personIdFilter
        ? (r) => r.person_id === personIdFilter
          || r.other_person_id === personIdFilter
          || (r.anchor_kind === 'team' && parseTeamIds(r.anchor_id).includes(personIdFilter))
        : null;
      const { rows: pageRows, next } = await fetchVisibleNotesPage(ctx, {
        clauses,
        params,
        cursor,
        limit,
        matchRow
      });
      const notes = await hydrateNotesRows(ctx, pageRows, { maxBodyChars: MAX_NOTE_READ_CHARS });

      // Personal note bodies are the user's own writing (never run IP wall on user notes).
      return jsonToolResult(
        {
          notes,
          nextCursor: next
        },
        { skipNeutral: true }
      );
    }

    // 11. save_note
    if (name === 'save_note') {
      if (!ctx.env?.DB || !ctx.userId) return errToolResult('Database unavailable.');
      if (typeof args.body !== 'string' || !args.body.trim() || args.body.length > MAX_NOTE_WRITE_CHARS) {
        return errToolResult(`body is required (1–${MAX_NOTE_WRITE_CHARS} chars).`);
      }
      if (args.anchor_kind !== undefined && !ANCHOR_KINDS.has(args.anchor_kind)) {
        return errToolResult('anchor_kind must be chapter, calc, bond, date, or team.');
      }
      if (args.anchor_date !== undefined && !DATE_RE.test(args.anchor_date)) {
        return errToolResult('anchor_date must be YYYY-MM-DD.');
      }
      if (args.people !== undefined) {
        if (!Array.isArray(args.people) || args.people.length < 1 || args.people.length > 8) {
          return errToolResult('people must be an array of 1 to 8 saved person refs.');
        }
      }
      const effectiveAnchorKind = args.anchor_kind
        ?? (args.people?.length || (typeof args.anchor_id === 'string' && args.anchor_id.startsWith('team:')) ? 'team' : null);
      const maxAnchorLen = limits.maxAnchorIdChars(effectiveAnchorKind, args.anchor_id);
      if (args.anchor_id !== undefined && (typeof args.anchor_id !== 'string' || args.anchor_id.length > maxAnchorLen)) {
        return errToolResult(`anchor_id must be a string of at most ${maxAnchorLen} chars.`);
      }

      const entitlements = await entitlementsForUserId(ctx.env, ctx.userId);
      // on free tier (notesMcp !== 'read+write'), return plain message and write nothing.
      if (entitlements.notesMcp !== 'read+write') {
        return jsonToolResult({
          saved: false,
          message: 'Saving notes is part of Personal.'
        });
      }

      const countRow = await ctx.env.DB.prepare(
        'SELECT COUNT(*) AS live FROM obc_notes WHERE user_id = ?1 AND deleted_at IS NULL'
      ).bind(ctx.userId).first();
      if (Number(countRow?.live || 0) >= MAX_NOTES_LIVE) {
        return errToolResult(`Maximum of ${MAX_NOTES_LIVE} live notes reached.`);
      }

      const resolvedPeopleIds = [];
      if (Array.isArray(args.people)) {
        for (const ref of args.people) {
          let pid;
          if (hasScope(ctx, 'charts:read')) {
            const row = await lookupSavedPersonRow(ctx, ref);
            pid = row.id;
          } else {
            pid = await assertSavedPersonIdVisible(ctx, ref, 'people');
          }
          if (!resolvedPeopleIds.includes(pid)) resolvedPeopleIds.push(pid);
        }
      }

      let personId = resolvedPeopleIds[0] ?? null;
      if (args.person !== undefined) {
        if (hasScope(ctx, 'charts:read')) {
          const row = await lookupSavedPersonRow(ctx, args.person);
          personId = row.id;
        } else {
          personId = await assertSavedPersonIdVisible(ctx, args.person, 'person');
        }
      }
      let otherPersonId = resolvedPeopleIds[1] ?? null;
      if (args.other_person !== undefined) {
        if (hasScope(ctx, 'charts:read')) {
          const row = await lookupSavedPersonRow(ctx, args.other_person);
          otherPersonId = row.id;
        } else {
          otherPersonId = await assertSavedPersonIdVisible(ctx, args.other_person, 'other_person');
        }
      }

      let anchorId = args.anchor_id ?? null;
      const teamAnchorGiven = typeof anchorId === 'string' && anchorId.startsWith('team:');
      if (effectiveAnchorKind === 'team' || teamAnchorGiven) {
        // The stored anchor holds resolved ids only. A member that doesn't resolve is an error:
        // storing the raw text would make the note invisible to every reader.
        const memberIds = [];
        for (const ref of teamAnchorGiven ? rawTeamMemberTokens(anchorId) : []) {
          memberIds.push(hasScope(ctx, 'charts:read')
            ? (await lookupSavedPersonRow(ctx, ref)).id
            : await assertSavedPersonIdVisible(ctx, ref, 'anchor_id'));
        }
        const teamIds = [...new Set([...memberIds, ...resolvedPeopleIds])];
        if (teamAnchorGiven && !teamIds.length) {
          return errToolResult('A team: anchor_id needs at least one saved person.');
        }
        if (teamIds.length) {
          const tag = teamAnchorGiven ? parseTeamAnchor(anchorId).tag : (anchorId?.trim() || null);
          anchorId = `team:${teamIds.join(',')}${tag ? `|${tag}` : ''}`;
        }
        if (anchorId && anchorId.length > limits.TEAM_ANCHOR_ID_MAX_CHARS) {
          return errToolResult(`Team anchor exceeds ${limits.TEAM_ANCHOR_ID_MAX_CHARS} characters.`);
        }
      }

      const id = crypto.randomUUID();
      const stamp = new Date(nowMs).toISOString();
      const clientName = String(ctx.clientName || ctx.clientId || 'AI assistant').slice(0, 120);

      // Read the note back the way read_notes would, before storing it: a note no AI could
      // read must not be reported as saved.
      const [hydratedNote] = await hydrateNotesRows(ctx, [{
        id,
        person_id: personId,
        other_person_id: otherPersonId,
        anchor_kind: effectiveAnchorKind,
        anchor_id: anchorId,
        anchor_date: args.anchor_date ?? null,
        body: args.body,
        author: 'ai',
        ai_client: clientName,
        ai_access: 1,
        created_at: stamp,
        updated_at: stamp
      }], { maxBodyChars: MAX_NOTE_WRITE_CHARS });
      if (!hydratedNote) return errToolResult('That note could not be saved: a person it refers to is no longer available.');

      await ctx.env.DB.prepare(`
        INSERT INTO obc_notes (
          user_id, id, person_id, other_person_id, anchor_kind, anchor_id, anchor_date,
          body, author, ai_client, ai_access, created_at, updated_at, deleted_at
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'ai', ?9, 1, ?10, ?10, NULL)
      `).bind(
        ctx.userId,
        id,
        personId,
        otherPersonId,
        effectiveAnchorKind,
        anchorId,
        args.anchor_date ?? null,
        args.body,
        clientName,
        stamp
      ).run();

      return jsonToolResult(
        {
          saved: true,
          note: hydratedNote
        },
        { skipNeutral: true }
      );
    }

    return errToolResult(`Unhandled tool "${name}".`);
  } catch (err) {
    if (err instanceof NeutralityError) {
      return errToolResult('Output blocked by server-side neutrality check.');
    }
    return errToolResult(err?.message || 'Tool execution failed.');
  }
}

// ---------------------------------------------------------------------------
// JSON-RPC 2.0 Streamable HTTP Dispatcher
// ---------------------------------------------------------------------------

function rpcResult(id, result) {
  return { jsonrpc: '2.0', id, result };
}

function rpcError(id, code, message, data) {
  const err = { code, message };
  if (data !== undefined) err.data = data;
  return { jsonrpc: '2.0', id: id ?? null, error: err };
}

// ---------------------------------------------------------------------------
// MCP Prompts (`prompts/list`, `prompts/get`)
// ---------------------------------------------------------------------------

export const MCP_PROMPTS = Object.freeze([
  {
    name: 'my-chart-brief',
    description: 'Grounded cross-system overview of your birth chart (Astrology, Human Design, Gene Keys) using your real placements and notes.',
    arguments: [
      { name: 'person', description: 'Optional saved person name or id (defaults to your primary chart).', required: false }
    ]
  },
  {
    name: 'whats-active-now',
    description: 'What is active right now across your transits, Annual Profection, Human Design sky, and Gene Keys pulse.',
    arguments: [
      { name: 'person', description: 'Optional saved person name or id (defaults to your primary chart).', required: false },
      { name: 'asOf', description: 'Optional YYYY-MM-DD date to inspect (defaults to today).', required: false }
    ]
  },
  {
    name: 'relationship-checkin',
    description: 'Compare two charts (Human Design channels, Tropical synastry, Gene Keys pairings, relational timing) for a chosen context.',
    arguments: [
      { name: 'person_a', description: 'First person name or id.', required: true },
      { name: 'person_b', description: 'Second person name or id.', required: true },
      { name: 'context', description: 'Relationship context: romantic, friend, family, or cofounder.', required: false }
    ]
  },
  {
    name: 'relocation-check',
    description: 'Evaluate candidate cities on your (or two people’s) Astrocartography lines with real distances in km and nearby parans.',
    arguments: [
      { name: 'cities', description: 'Comma-separated list of candidate cities (1–10).', required: true },
      { name: 'person', description: 'Optional saved person name or id (defaults to your primary chart).', required: false },
      { name: 'partner', description: 'Optional second person for 2-person relocation comparison.', required: false }
    ]
  },
  {
    name: 'team-dynamics',
    description: 'Analyze a 3–8 person team or family Penta chart (active roles, functions nobody brings, electromagnetics, group type).',
    arguments: [
      { name: 'people', description: 'Comma-separated list of 3–8 saved person names or ids.', required: true }
    ]
  },
  {
    name: 'client-session-prep',
    description: 'Prepare a clear practitioner session brief for a saved client (chart highlights, active transits, prior notes, reflection questions).',
    arguments: [
      { name: 'client', description: 'Saved client name or id.', required: true },
      { name: 'focus', description: 'Optional session topic or question.', required: false }
    ]
  }
]);

const PROMPT_BY_NAME = new Map(MCP_PROMPTS.map((p) => [p.name, p]));

function buildPromptMessages(name, rawArgs = {}) {
  const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
  const rulesNote = 'Follow these rules: check uncertainty first, never guess omitted facts, name the tradition for every interpretation, never double-count one sky event across systems, keep the genekeys.com credit without quoting Gene Keys book text, and offer grounded reflection rather than advice.';

  if (name === 'my-chart-brief') {
    const target = args.person ? `for "${args.person}"` : 'for my primary chart (omit person to use isSelf)';
    return {
      description: PROMPT_BY_NAME.get(name).description,
      messages: [{
        role: 'user',
        content: {
          type: 'text',
          text: `Give me a grounded cross-system overview ${target}. Call get_profile (and read_notes if notes:read is granted) to inspect my real Tropical Astrology placements (including my current Annual Profection), Human Design Type/Strategy/Authority/Profile, and Gene Keys structure. Organize by tradition, highlight any birth-time uncertainty honestly, and end with 2–3 practical reflection questions. ${rulesNote}`
        }
      }]
    };
  }

  if (name === 'whats-active-now') {
    const target = args.person ? `for "${args.person}"` : 'for my primary chart (omit person to use isSelf)';
    const datePart = args.asOf ? ` as of ${args.asOf}` : ' today';
    return {
      description: PROMPT_BY_NAME.get(name).description,
      messages: [{
        role: 'user',
        content: {
          type: 'text',
          text: `Tell me what is active${datePart} ${target}. Call get_timing (with detail: "standard") and get_profile to inspect active slow-planet transit chapters, the active Annual Profection year and Time Lord, the Vimshottari period (if pinned), and today’s Human Design / Gene Keys Sun & Earth gate. Distinguish clearly between quiet-sky days and active chapters without inflating minor transits. ${rulesNote}`
        }
      }]
    };
  }

  if (name === 'relationship-checkin') {
    const a = args.person_a || 'my primary chart';
    const b = args.person_b || 'the other person';
    const ctxLabel = RELATIONSHIPS.has(args.context) ? args.context : 'friend';
    return {
      description: PROMPT_BY_NAME.get(name).description,
      messages: [{
        role: 'user',
        content: {
          type: 'text',
          text: `Compare ${a} and ${b} in a ${ctxLabel} context. Call get_bond with context "${ctxLabel}" and include_timing: true. Cover Human Design composite channels (electromagnetic, compromise, dominance, companionship), top Tropical synastry aspects, Gene Keys shared keys/partners/Codon Rings, Jyotish Moon placements, and today’s relational timing snapshot. Never assign compatibility scores or percentages, and note clearly whose birth-time uncertainty limits any field. ${rulesNote}`
        }
      }]
    };
  }

  if (name === 'relocation-check') {
    const cities = args.cities || 'the candidate cities I mention';
    const who = args.partner
      ? `${args.person || 'my primary chart'} and ${args.partner}`
      : (args.person || 'my primary chart');
    return {
      description: PROMPT_BY_NAME.get(name).description,
      messages: [{
        role: 'user',
        content: {
          type: 'text',
          text: `Evaluate these candidate cities for ${who}: ${cities}. Call check_places with the list of cities (and partner if comparing two people). Report exact planetary lines within radius, nearest lines with distances in km, and nearby paran latitude crossings. If birth time is unknown or wider than 20 minutes, explain honestly why Astrocartography lines are omitted instead of guessing. ${rulesNote}`
        }
      }]
    };
  }

  if (name === 'team-dynamics') {
    const members = args.people || 'the 3–5 saved people I name';
    return {
      description: PROMPT_BY_NAME.get(name).description,
      messages: [{
        role: 'user',
        content: {
          type: 'text',
          text: `Analyze the group Human Design Penta dynamics for: ${members}. Call analyze_team with their saved person refs. Summarize the group’s combined Type and career role balance, active Penta functions with who brings each one, functions nobody brings and how the team can work with that, key electromagnetic links between members, and any birth-time uncertainty caveats. ${rulesNote}`
        }
      }]
    };
  }

  if (name === 'client-session-prep') {
    const client = args.client || 'the saved client';
    const focusPart = args.focus ? ` Session focus: ${args.focus}.` : '';
    return {
      description: PROMPT_BY_NAME.get(name).description,
      messages: [{
        role: 'user',
        content: {
          type: 'text',
          text: `Prepare a clear practitioner session prep brief for saved client "${client}".${focusPart} Call get_profile, get_timing (detail: "standard"), and read_notes (filtered to this client, if notes:read is granted). Structure the brief into: (1) Birth-time certainty & caveats, (2) Core chart highlights (Astrology + Annual Profection, Human Design, Gene Keys), (3) Active timing chapters & upcoming shifts, (4) Prior saved notes, and (5) 4 grounded reflection questions for the session. ${rulesNote}`
        }
      }]
    };
  }

  return null;
}

// ---------------------------------------------------------------------------
// MCP Resources (`resources/list`, `resources/read`)
// ---------------------------------------------------------------------------

export const MCP_RESOURCE_DEFS = Object.freeze([
  {
    uri: 'natal://me/context',
    name: 'My Session Context (Compact)',
    description: 'Compact one-call bootstrap: Me core snapshot, timing now, last 5 hydrated notes, visible people, and account quota (<= 1,500 tok, 1 unit).',
    mimeType: 'application/json',
    requiredScope: 'charts:read'
  },
  {
    uri: 'natal://people',
    name: 'Saved People (AI-visible)',
    description: 'Saved people with AI access enabled, including isSelf flag and hidden count.',
    mimeType: 'application/json',
    requiredScope: 'charts:read'
  },
  {
    uri: 'natal://me/profile',
    name: 'My Primary Chart Profile',
    description: 'Deterministic cross-system Markdown summary of your primary (isSelf) chart if set and AI-visible.',
    mimeType: 'text/markdown',
    requiredScope: 'charts:read'
  },
  {
    uri: 'natal://notes/recent',
    name: 'Recent Personal Notes (AI-visible)',
    description: 'Up to 20 most recent hydrated notebook entries marked visible to your AI (ai_access = 1).',
    mimeType: 'application/json',
    requiredScope: 'notes:read'
  },
  {
    uri: 'natal://account',
    name: 'Account Plan & Quota',
    description: 'Read-only metadata: account plan, remaining monthly MCP chart units, and notesMcp entitlement (0 units).',
    mimeType: 'application/json',
    requiredScope: null
  },
  {
    uri: CHART_WIDGET_URI,
    name: 'Bodygraph chart',
    description: 'Inline Human Design bodygraph panel (MCP App).',
    mimeType: CHART_WIDGET_MIME,
    requiredScope: null
  }
]);

export function listResourcesForScopes(scopes, origin = siteOrigin()) {
  const granted = new Set((scopes || []).filter((s) => SCOPES.includes(s)));
  return MCP_RESOURCE_DEFS
    .filter((r) => !r.requiredScope || granted.has(r.requiredScope))
    .map((r) => (r.uri === CHART_WIDGET_URI
      ? buildChartWidgetResource(origin)
      : { uri: r.uri, name: r.name, description: r.description, mimeType: r.mimeType }));
}

async function readResource(uri, ctx) {
  const def = MCP_RESOURCE_DEFS.find((r) => r.uri === uri);
  if (!def) {
    return { error: { code: -32002, message: `Resource not found: ${uri}` } };
  }
  if (def.requiredScope && !hasScope(ctx, def.requiredScope)) {
    return { error: { code: -32603, message: scopeError(`Resource "${uri}"`, def.requiredScope).message } };
  }
  if (uri === CHART_WIDGET_URI) {
    return { contents: [readChartWidgetResource(ctx.origin)] };
  }
  if (!ctx.env?.DB || !ctx.userId) {
    return { error: { code: -32603, message: 'Database unavailable.' } };
  }

  if (uri === 'natal://me/context') {
    const nowMs = new Date(ctx.env?.NOW ?? new Date()).getTime();
    try {
      await reserveMeterUnit(ctx, nowMs);
    } catch (err) {
      return { error: { code: -32603, message: err.message } };
    }
    try {
      const payload = await buildMyContextPayload(ctx, { nowMs });
      return { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(payload) }] };
    } catch (err) {
      await refundMeterUnit(ctx, nowMs);
      throw err;
    }
  }

  if (uri === 'natal://account') {
    const nowMs = new Date(ctx.env?.NOW ?? new Date()).getTime();
    const summary = await buildAccountSummary(ctx, nowMs);
    return {
      contents: [{
        uri,
        mimeType: 'application/json',
        text: JSON.stringify({ ...summary, scopes: ctx.scopes || [] })
      }]
    };
  }

  if (uri === 'natal://people') {
    const { results } = await ctx.env.DB.prepare(`
      SELECT p.id, p.name, p.time_unknown, p.loc_name, p.ai_access,
             m.time_certainty, m.relationship, m.is_self
      FROM people p
      LEFT JOIN obc_person_meta m
        ON m.user_id = p.user_id AND m.person_id = p.id AND m.deleted_at IS NULL
      WHERE p.user_id = ?1 AND p.deleted_at IS NULL
      ORDER BY COALESCE(m.is_self, 0) DESC, p.name COLLATE NOCASE ASC
    `).bind(ctx.userId).all();

    const people = [];
    let hiddenCount = 0;
    for (const r of results) {
      if (!r.ai_access) {
        hiddenCount++;
        continue;
      }
      people.push({
        id: r.id,
        name: r.name,
        relationship: r.relationship ?? null,
        isSelf: Boolean(r.is_self),
        timeCertainty: r.time_certainty || (r.time_unknown ? 'unknown' : 'exact'),
        place: r.loc_name ?? null
      });
    }
    const payload = { people, hiddenCount };
    const mask = people.flatMap((p) => [p.name, p.place].filter(Boolean));
    assertNeutral(payload);
    const text = JSON.stringify(payload);
    assertNeutralText(text, { mask });
    return { contents: [{ uri, mimeType: 'application/json', text }] };
  }

  if (uri === 'natal://me/profile') {
    let row;
    try {
      row = await lookupSelfPersonRow(ctx);
    } catch (err) {
      if (err?.code !== 'NO_SELF') throw err; // a D1 failure is an error, not "not set"
      return {
        contents: [{
          uri,
          mimeType: 'text/markdown',
          text: `# Primary Chart Not Set\n\n${err.problem.tellUser} ${err.problem.url}\n\n${err.problem.forYou}`
        }]
      };
    }
    // A profile read runs the same calculation as get_profile, so it costs the same
    // meter unit (every plan metered, zero bypass); refunded when the read fails.
    const nowMs = new Date(ctx.env?.NOW ?? new Date()).getTime();
    try {
      await reserveMeterUnit(ctx, nowMs);
    } catch (err) {
      return { error: { code: -32603, message: err.message } };
    }
    try {
      const person = savedRowToPersonInput(row);
      const now = ctx.env?.NOW ?? new Date();
      const corpus = await loadContractCorpus(ctx.env);
      const envelope = buildEnvelope({
        kind: 'profile',
        person,
        now,
        detail: 'standard',
        houseSystem: 'whole-sign',
        corpus,
        origin: ctx.origin
      });
      const md = renderMarkdown(envelope);
      const prof = envelope.data?.profection;
      const profLine = prof
        ? `\n## Annual Profection (${envelope.asOf})\n- Age ${prof.age} · House ${prof.house} (${prof.sign}) · Time Lord: ${prof.timeLord} (${prof.natalPlacement?.sign || '—'}${prof.natalPlacement?.house ? `, House ${prof.natalPlacement.house}` : ''})\n- Year runs from ${prof.periodStart} until the next birthday, ${prof.periodEnd}\n`
        : '';
      const fullText = `${md}${profLine}`;
      assertNeutralText(fullText, { mask: maskStringsForEnvelope(envelope) });
      return { contents: [{ uri, mimeType: 'text/markdown', text: fullText }] };
    } catch (err) {
      await refundMeterUnit(ctx, nowMs);
      throw err;
    }
  }

  if (uri === 'natal://notes/recent') {
    const { rows: safeRows } = await fetchVisibleNotesPage(ctx, {
      clauses: ['n.user_id = ?1', 'n.deleted_at IS NULL', 'n.ai_access = 1', VISIBLE_NOTE_PEOPLE_SQL],
      params: [ctx.userId],
      limit: 20
    });
    const notes = await hydrateNotesRows(ctx, safeRows, { maxBodyChars: MAX_NOTE_READ_CHARS, includeClientAlias: false });
    return { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify({ notes }) }] };
  }

  return { error: { code: -32002, message: `Resource not found: ${uri}` } };
}

async function handleJsonRpcMessage(msg, ctx) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    return rpcError(msg?.id ?? null, -32600, 'Invalid Request');
  }

  const isNotification = !('id' in msg) || msg.id === undefined;
  const { id, method, params = {} } = msg;

  if (method === 'notifications/initialized' || method.startsWith('notifications/')) {
    return null;
  }

  if (method === 'initialize') {
    const requestedVersion = params?.protocolVersion;
    // Echo a version we speak; otherwise offer our latest (MCP lifecycle negotiation).
    const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requestedVersion)
      ? requestedVersion
      : SUPPORTED_PROTOCOL_VERSIONS[0];
    return isNotification ? null : rpcResult(id, {
      protocolVersion,
      capabilities: {
        tools: { listChanged: false },
        prompts: { listChanged: false },
        resources: { subscribe: false, listChanged: false }
      },
      serverInfo: {
        name: 'natal',
        version: '1.1.0'
      },
      instructions: SERVER_INSTRUCTIONS
    });
  }

  if (method === 'ping') {
    return isNotification ? null : rpcResult(id, {});
  }

  if (method === 'tools/list') {
    return isNotification ? null : rpcResult(id, {
      tools: listToolsForScopes(ctx.scopes)
    });
  }

  if (method === 'tools/call') {
    if (!params || typeof params !== 'object' || typeof params.name !== 'string') {
      return isNotification ? null : rpcError(id, -32602, 'Invalid params: tool name is required.');
    }
    const result = await executeTool(params.name, params.arguments ?? {}, ctx);
    return isNotification ? null : rpcResult(id, result);
  }

  if (method === 'resources/list') {
    return isNotification ? null : rpcResult(id, { resources: listResourcesForScopes(ctx.scopes, ctx.origin) });
  }

  if (method === 'resources/read') {
    if (!params || typeof params !== 'object' || typeof params.uri !== 'string' || !params.uri.trim()) {
      return isNotification ? null : rpcError(id, -32602, 'Invalid params: resource uri is required.');
    }
    const busy = await overFreeCallLimit(ctx);
    if (busy) return isNotification ? null : rpcError(id, -32000, busy);
    let res;
    try {
      res = await readResource(params.uri.trim(), ctx);
    } catch (err) {
      return isNotification ? null : rpcError(id, -32603, err?.message || 'Resource read failed.');
    }
    if (res.error) return isNotification ? null : rpcError(id, res.error.code, res.error.message);
    return isNotification ? null : rpcResult(id, { contents: res.contents });
  }

  if (method === 'prompts/list') {
    return isNotification ? null : rpcResult(id, { prompts: [...MCP_PROMPTS] });
  }

  if (method === 'prompts/get') {
    if (!params || typeof params !== 'object' || typeof params.name !== 'string') {
      return isNotification ? null : rpcError(id, -32602, 'Invalid params: prompt name is required.');
    }
    const built = buildPromptMessages(params.name, params.arguments || {});
    if (!built) {
      return isNotification ? null : rpcError(id, -32602, `Unknown prompt: ${params.name}`);
    }
    return isNotification ? null : rpcResult(id, built);
  }

  return isNotification ? null : rpcError(id, -32601, `Method not found: ${method}`);
}

/**
 * Main Cloudflare Worker `apiHandler.fetch(request, env, ctx)` for `/mcp`.
 * Expects OAuthProvider to have validated the Bearer token and populated `ctx.props`.
 */
export async function handleMcpRequest(request, env, ctx = {}) {
  const url = new URL(request.url);

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: MCP_HEADERS });
  }

  if (request.method === 'DELETE') {
    return new Response(null, { status: 204, headers: MCP_HEADERS });
  }

  if (request.method === 'GET') {
    return new Response(
      JSON.stringify({ error: 'method_not_allowed', message: 'Stateless Streamable HTTP MCP accepts POST JSON-RPC requests.' }),
      { status: 405, headers: { ...MCP_HEADERS, 'content-type': 'application/json; charset=utf-8', allow: 'POST, OPTIONS, DELETE' } }
    );
  }

  if (request.method !== 'POST') {
    return new Response(
      JSON.stringify({ error: 'method_not_allowed' }),
      { status: 405, headers: { ...MCP_HEADERS, 'content-type': 'application/json; charset=utf-8', allow: 'POST, OPTIONS, DELETE' } }
    );
  }

  const props = ctx?.props || null;
  if (!props || !props.userId) {
    return new Response(
      JSON.stringify({ error: 'invalid_token', error_description: 'Authentication required' }),
      {
        status: 401,
        headers: {
          ...MCP_HEADERS,
          'content-type': 'application/json; charset=utf-8',
          'WWW-Authenticate': buildMcpWwwAuthenticate(url, { error: 'invalid_token', description: 'Missing or invalid access token' })
        }
      }
    );
  }

  // Belt-and-braces RFC 8707 audience check (catches root-path or mismatched resource tokens)
  let tokenAudience = null;
  const authHeader = request.headers.get('Authorization') || '';
  if (authHeader.startsWith('Bearer ') && env?.OAUTH_PROVIDER?.unwrapToken) {
    try {
      const unwrapped = await env.OAUTH_PROVIDER.unwrapToken(authHeader.slice(7));
      if (unwrapped?.audience) tokenAudience = unwrapped.audience;
    } catch {
      // Ignore unwrap errors; OAuthProvider already validated the token.
    }
  }
  const audErr = validateMcpAudience(request, props, tokenAudience, env);
  if (audErr) {
    const headers = new Headers(audErr.headers);
    for (const [k, v] of Object.entries(MCP_HEADERS)) headers.set(k, v);
    return new Response(audErr.body, { status: audErr.status, headers });
  }

  const rawBody = await readUtf8BodyCapped(request, MAX_MCP_BODY_BYTES);
  if (rawBody.tooLarge) {
    return new Response(
      JSON.stringify(rpcError(null, -32600, `payload_too_large: request body exceeds ${MAX_MCP_BODY_BYTES} bytes`)),
      { status: 413, headers: { ...MCP_HEADERS, 'content-type': 'application/json; charset=utf-8' } }
    );
  }

  let parsed;
  try {
    parsed = JSON.parse(rawBody.text);
  } catch {
    return new Response(
      JSON.stringify(rpcError(null, -32700, 'Parse error')),
      { status: 400, headers: { ...MCP_HEADERS, 'content-type': 'application/json; charset=utf-8' } }
    );
  }

  const scopes = Array.isArray(props.scope) ? props.scope.filter((s) => SCOPES.includes(s)) : [];
  const toolCtx = {
    env,
    userId: props.userId,
    email: props.email ?? null,
    clientId: props.clientId ?? null,
    clientName: props.clientName ?? props.clientId ?? 'AI assistant',
    scopes,
    origin: resolveOrigin(url, env)
  };

  if (Array.isArray(parsed)) {
    if (parsed.length === 0 || parsed.length > MAX_BATCH) {
      return new Response(
        JSON.stringify(rpcError(null, -32600, parsed.length ? `Invalid Request: at most ${MAX_BATCH} messages per batch` : 'Invalid Request')),
        { status: 400, headers: { ...MCP_HEADERS, 'content-type': 'application/json; charset=utf-8' } }
      );
    }
    const responses = [];
    for (const msg of parsed) {
      const r = await handleJsonRpcMessage(msg, toolCtx);
      if (r !== null) responses.push(r);
    }
    if (responses.length === 0) {
      return new Response(null, { status: 202, headers: MCP_HEADERS });
    }
    return new Response(JSON.stringify(responses), {
      status: 200,
      headers: { ...MCP_HEADERS, 'content-type': 'application/json; charset=utf-8' }
    });
  }

  const reply = await handleJsonRpcMessage(parsed, toolCtx);
  if (reply === null) {
    return new Response(null, { status: 202, headers: MCP_HEADERS });
  }
  return new Response(JSON.stringify(reply), {
    status: 200,
    headers: { ...MCP_HEADERS, 'content-type': 'application/json; charset=utf-8' }
  });
}

export const mcpHandler = {
  fetch: handleMcpRequest
};
