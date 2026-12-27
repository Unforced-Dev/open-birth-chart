/**
 * The bodygraph drawing (~49 KB of SVG) is for the widget, not the model: it travels in the
 * result's `_meta`, and never in `content` or `structuredContent`, which hosts give to the model.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { executeTool, listToolsForScopes, estimateBpeTokens, CHART_WIDGET_URI, CHART_WIDGET_PAYLOAD_KEY } from '../worker/mcp.js';

const ada = { birthDate: '1990-06-15', birthTime: '14:30', utcOffset: -6, lat: 40.015, lon: -105.2705 };
const ctx = { env: { STAGING: 'true', NOW: '2026-12-21T12:00:00Z' }, scopes: ['charts:read'], origin: 'https://natal.unforced.dev' };

/** Everything a host may put in front of the model. */
const modelFacing = ({ _meta, ...rest }) => rest;

test('get_chart names its widget in tools/list, and is the only tool that does', () => {
  const tools = listToolsForScopes(['charts:read', 'charts:write', 'notes:read', 'notes:write']);
  assert.deepEqual(tools.find((t) => t.name === 'get_chart')._meta, { ui: { resourceUri: CHART_WIDGET_URI } });
  assert.deepEqual(tools.filter((t) => t._meta).map((t) => t.name), ['get_chart']);
});

for (const system of ['hd', 'gk', 'tropical', 'vedic', 'places']) {
  for (const detail of ['summary', 'standard', 'full']) {
    test(`get_chart ${system}/${detail}: no drawing in the model-facing result`, async () => {
      const r = await executeTool('get_chart', { system, detail, person: ada }, ctx);
      assert.ok(!r.isError, r.content[0].text);
      const seen = JSON.stringify(modelFacing(r));
      assert.doesNotMatch(seen, /<svg|<path|data:image/);
      // Nothing beyond the text answer: any new model-facing field has to be budgeted here.
      const extra = estimateBpeTokens(seen) - estimateBpeTokens(JSON.stringify({ content: r.content }));
      assert.ok(extra <= 0, `${extra} tokens outside content`);
      const payload = r._meta?.[CHART_WIDGET_PAYLOAD_KEY];
      if (system === 'hd') { // `summary` is the default, so every ordinary Human Design call has its drawing
        assert.equal(r._meta.ui.resourceUri, CHART_WIDGET_URI);
        assert.match(payload.svg, /^<svg\b[\s\S]*<\/svg>$/);
        assert.deepEqual(Object.keys(payload).sort(), ['alt', 'appUrl', 'name', 'svg']);
      } else assert.equal(payload, undefined);
    });
  }
}
