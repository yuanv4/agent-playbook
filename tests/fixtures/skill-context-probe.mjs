import assert from 'node:assert/strict';

const checks = [];
async function probe(name, test) {
  try { await test(); checks.push([name, 1]); }
  catch (e) { checks.push([name, 0, e.message.split('\n')[0].slice(0, 160)]); }
}

const { parseWorkflow, parseSkillMarkdown: parseCatalog, workflowGroups: groups } = await import('../../skills/catalog.mjs');
const { parseSkillMarkdown: parseDiscovery } = await import('../../scripts/skill-discovery.mjs');

const manualGroup = { modelInvocable: true, manualNames: ['demo-manual'], names: ['demo-manual'] };
const doc = (value, newline = '\n') => ['---', 'name: demo-manual', `description: ${value}`, 'disable-model-invocation: true', '---', '正文'].join(newline);
const both = (value, expected, eol) => {
  const text = doc(value, eol);
  for (const result of [parseCatalog(text), parseDiscovery(text), parseWorkflow(text, 'demo-manual', manualGroup)]) {
    if (expected === undefined) assert.equal(result, undefined);
    else {
      assert.equal(result.frontmatter.description, expected);
      assert.equal(result.content, '正文');
      assert.equal(result.frontmatter.modelInvocable, false);
    }
  }
};

await probe('empty', () => { for (const raw of ['', ' ', '""', '" \t"']) both(raw); });
await probe('single', () => { for (const raw of ["''", "'  '", "'\t　'"]) both(raw); });
await probe('comment', () => { for (const raw of ['#', '# comment', '  #注释']) both(raw); });
await probe('preserve', () => {
  both('"# foo"', '# foo'); both("' # '", ' # '); both('C#', 'C#'); both("'it''s'", "it's"); both('  value  ', 'value');
});
await probe('policy', () => {
  const text = doc('value');
  assert.equal(parseWorkflow(text, 'demo-manual', manualGroup).frontmatter.modelInvocable, false);
  assert.equal(parseWorkflow(text, 'demo-manual', groups.workflows).frontmatter.modelInvocable, false);
  assert.equal(parseWorkflow(text.replace('true', 'false'), 'demo-manual', groups.workflows), undefined);
  assert.equal(parseWorkflow(text, 'demo-manual', groups.general), undefined);
  assert.equal(parseWorkflow(text.replace('true', 'false'), 'demo-manual', groups.general).frontmatter.modelInvocable, true);
  for (const parser of [parseCatalog, parseDiscovery]) {
    assert.equal(parser(text.replace('name: demo-manual\n', ''), 'demo-manual').frontmatter.name, 'demo-manual');
    assert.equal(parser(text.replace('name: demo-manual', 'name: demo-manual\nname: demo-manual')), undefined);
    assert.equal(parser(text.replace('description: value', '')), undefined);
    assert.equal(parser(doc('value').replace('true', '"true" # note')), undefined);
  }
});
await probe('mixed1024', () => {
  let mismatches = 0;
  for (let i = 0; i < 1024; i++) {
    const gap = [' ', '\t', '\u00a0', '　'][(i >> 4) % 4].repeat(1 + (i >> 6));
    const values = [[gap], [`"${gap}"`], [`'${gap}'`], [`${gap}# note`], [`'${gap}#'`, gap + '#'], [`"#${gap}"`, '#' + gap], ['C#', 'C#'], ['read', 'read']];
    const [value, expected] = values[i % values.length];
    try { both(value, expected, (i & 8) ? '\n' : '\r\n'); } catch { mismatches++; }
  }
  assert.equal(mismatches, 0, `${mismatches} mismatches`);
});

console.log(JSON.stringify(checks));
