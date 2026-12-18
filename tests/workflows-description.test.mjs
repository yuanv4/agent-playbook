import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSkillMarkdown, parseWorkflow, workflowGroups } from '../skills/catalog.mjs';

test('skill discovery rejects empty descriptions without stripping quoted text or inline hashes', () => {
  const skill = raw => `---\r\nname: dsh-grill-me\r\ndescription: ${raw}\r\ndisable-model-invocation: true\r\n---\r\nbody`;
  for (const raw of ['', '   ', '" \t"', "'　'", '# note', ' #comment']) {
    assert.equal(parseSkillMarkdown(skill(raw)), undefined, raw);
    assert.equal(parseWorkflow(skill(raw), 'dsh-grill-me', workflowGroups.custom), undefined, raw);
  }
  for (const raw of ['" # text "', "' # text '", 'C#']) {
    const parsed = parseWorkflow(skill(raw), 'dsh-grill-me', workflowGroups.custom);
    assert.equal(parsed.frontmatter.description, raw === 'C#' ? raw : ' # text ');
    assert.equal(parsed.frontmatter.modelInvocable, false);
  }
});

test('only custom directories infer a missing name, and an explicit name must match', () => {
  const missing = '---\ndescription: "# helper"\ndisable-model-invocation: true\n---\nbody';
  const declared = missing.replace('description:', 'name: dsh-grill-me\ndescription:');
  assert.equal(parseWorkflow(missing, 'custom').frontmatter.name, 'custom');
  assert.equal(parseWorkflow(missing, 'dsh-grill-me', workflowGroups.custom), undefined);
  assert.equal(parseSkillMarkdown(declared, 'custom').frontmatter.name, 'dsh-grill-me');
  assert.equal(parseWorkflow(declared, 'custom'), undefined);
  assert.equal(parseWorkflow(declared, 'dsh-grill-me', workflowGroups.custom).frontmatter.name, 'dsh-grill-me');
});

test('trailing comments on quoted descriptions do not change invocation policy', () => {
  const doc = (description, disable = 'true') => `---\nname: dsh-grill-me\ndescription: ${description}\ndisable-model-invocation: ${disable}\n---\nbody`;
  for (const raw of ['"  " # empty', "'\t' # note", "'' # empty"]) {
    assert.equal(parseSkillMarkdown(doc(raw)), undefined, raw);
    assert.equal(parseWorkflow(doc(raw), 'dsh-grill-me', workflowGroups.custom), undefined, raw);
  }
  for (const [raw, expected] of [["'it''s #1' # note", "it's #1"], ['" # keep " # note', ' # keep '], ['"a \\\" # b" # note', 'a " # b']]) {
    assert.equal(parseWorkflow(doc(raw), 'dsh-grill-me', workflowGroups.custom).frontmatter.description, expected);
  }
  assert.equal(parseSkillMarkdown(doc('value', '"true" # note')), undefined);

  const customManual = '---\nname: dsh-grill-me\ndescription: Manual custom skill\ndisable-model-invocation: true\n---\nbody';
  const customAuto = '---\nname: doc-ablation\ndescription: Auto custom skill\n---\nbody';
  assert.equal(parseWorkflow(customManual, 'dsh-grill-me', workflowGroups.custom).frontmatter.modelInvocable, false);
  assert.equal(parseWorkflow(customManual.replace('true', 'false'), 'dsh-grill-me', workflowGroups.custom), undefined);
  assert.equal(parseWorkflow(customAuto, 'doc-ablation', workflowGroups.custom).frontmatter.modelInvocable, true);
  assert.equal(parseWorkflow(customAuto.replace('---\nbody', 'disable-model-invocation: true\n---\nbody'), 'doc-ablation', workflowGroups.custom), undefined);
});
