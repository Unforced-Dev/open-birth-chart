// The outputs compared across runtimes. Imported by the Node test directly and, unchanged, by the
// isolated contexts (so it may use only the contract and what it is handed).
export function buildAll(contract, births) {
  const { buildEnvelope, buildBondEnvelope, renderMarkdown, renderPromptCard, SYSTEMS } = contract;
  const out = {};
  births.forEach((b, i) => {
    const base = { person: b.person, now: b.now };
    const profile = buildEnvelope({ kind: 'profile', ...base });
    const other = births[(i + 1) % births.length];
    const bond = buildBondEnvelope({ a: b.person, b: other.person, now: b.now, context: 'family', entitlements: { relationalTimeline: true } });
    const parts = {
      profile,
      profileFull: buildEnvelope({ kind: 'profile', detail: 'full', ...base }),
      timing: buildEnvelope({ kind: 'timing', detail: 'full', ...base }),
      chord: buildEnvelope({ kind: 'chord', body: 'moon', ...base }),
      bond,
      md: renderMarkdown(profile),
      bondMd: renderMarkdown(bond),
      card: renderPromptCard(profile, { task: 'chapter' })
    };
    for (const system of SYSTEMS) parts[`chart:${system}`] = buildEnvelope({ kind: 'chart', system, detail: 'full', compare: system === 'hd' ? 'lahiri' : null, ...base });
    for (const [k, v] of Object.entries(parts)) out[`${b.id}/${k}`] = typeof v === 'string' ? v : JSON.stringify(v);
  });
  return out;
}
