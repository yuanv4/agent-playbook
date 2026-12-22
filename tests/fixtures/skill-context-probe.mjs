import assert from 'node:assert/strict';

const checks = [];
async function probe(name, test) {
  try { await test(); checks.push([name, 1]); }
  catch (e) { checks.push([name, 0, e.message.split('\n')[0].slice(0, 160)]); }
}

const { parseSkillMarkdown } = await import('../../scripts/skill-discovery.mjs');

const doc = (value, newline = '\n') => ['---', 'name: demo-manual', `description: ${value}`, 'disable-model-invocation: true', '---', '正文'].join(newline);
const verify = (value, expected, eol) => {
  const result = parseSkillMarkdown(doc(value, eol));
  if (expected === undefined) assert.equal(result, undefined);
  else {
    assert.equal(result.frontmatter.description, expected);
    assert.equal(result.content, '正文');
    assert.equal(result.frontmatter.modelInvocable, false);
  }
};

await probe('empty', () => { for (const raw of ['', ' ', '""', '" \t"']) verify(raw); });
await probe('single', () => { for (const raw of ["''", "'  '", "'\t　'"]) verify(raw); });
await probe('comment', () => { for (const raw of ['#', '# comment', '  #注释']) verify(raw); });
await probe('preserve', () => {
  verify('"# foo"', '# foo'); verify("' # '", ' # '); verify('C#', 'C#'); verify("'it''s'", "it's"); verify('  value  ', 'value');
});
await probe('policy', () => {
  const text = doc('value');
  assert.equal(parseSkillMarkdown(text.replace('name: demo-manual\n', ''), 'demo-manual').frontmatter.name, 'demo-manual');
  assert.equal(parseSkillMarkdown(text.replace('name: demo-manual', 'name: demo-manual\nname: demo-manual')), undefined);
  assert.equal(parseSkillMarkdown(text.replace('description: value', '')), undefined);
  assert.equal(parseSkillMarkdown(doc('value').replace('true', '"true" # note')), undefined);
  assert.equal(parseSkillMarkdown(doc('value').replace('true', 'false')).frontmatter.modelInvocable, true);
});
await probe('mixed1024', () => {
  let mismatches = 0;
  for (let i = 0; i < 1024; i++) {
    const gap = [' ', '\t', '\u00a0', '　'][(i >> 4) % 4].repeat(1 + (i >> 6));
    const values = [[gap], [`"${gap}"`], [`'${gap}'`], [`${gap}# note`], [`'${gap}#'`, gap + '#'], [`"#${gap}"`, '#' + gap], ['C#', 'C#'], ['read', 'read']];
    const [value, expected] = values[i % values.length];
    try { verify(value, expected, (i & 8) ? '\n' : '\r\n'); } catch { mismatches++; }
  }
  assert.equal(mismatches, 0, `${mismatches} mismatches`);
});

console.log(JSON.stringify(checks));
