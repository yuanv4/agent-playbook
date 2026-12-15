import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSkillMarkdown, parseWorkflow, workflowGroups } from '../skills/catalog.mjs';

test('skill discovery rejects empty descriptions without stripping quoted text or inline hashes', () => {
  const skill = raw => `---\r\nname: how\r\ndescription: ${raw}\r\ndisable-model-invocation: true\r\n---\r\nbody`;
  for (const raw of ['', '   ', '" \t"', "'　'", '# note', ' #comment']) {
    assert.equal(parseSkillMarkdown(skill(raw)), undefined, raw);
    assert.equal(parseWorkflow(skill(raw), 'how', workflowGroups.general), undefined, raw);
  }
  for (const raw of ['" # text "', "' # text '", 'C#']) {
    const parsed = parseWorkflow(skill(raw), 'how', workflowGroups.general);
    assert.equal(parsed.frontmatter.description, raw === 'C#' ? raw : ' # text ');
    assert.equal(parsed.frontmatter.modelInvocable, false);
  }
});

test('only custom directories infer a missing name, and an explicit name must match', () => {
  const missing = '---\ndescription: "# helper"\ndisable-model-invocation: true\n---\nbody';
  const declared = missing.replace('description:', 'name: how\ndescription:');
  assert.equal(parseWorkflow(missing, 'custom').frontmatter.name, 'custom');
  assert.equal(parseWorkflow(missing, 'how', workflowGroups.general), undefined);
  assert.equal(parseSkillMarkdown(declared, 'custom').frontmatter.name, 'how');
  assert.equal(parseWorkflow(declared, 'custom'), undefined);
  assert.equal(parseWorkflow(declared, 'how', workflowGroups.general).frontmatter.name, 'how');
});

test('trailing comments on quoted descriptions do not change invocation policy', () => {
  const doc = (description, disable = 'true') => `---\nname: how\ndescription: ${description}\ndisable-model-invocation: ${disable}\n---\nbody`;
  for (const raw of ['"  " # empty', "'\t' # note", "'' # empty"]) {
    assert.equal(parseSkillMarkdown(doc(raw)), undefined, raw);
    assert.equal(parseWorkflow(doc(raw), 'how', workflowGroups.general), undefined, raw);
  }
  for (const [raw, expected] of [["'it''s #1' # note", "it's #1"], ['" # keep " # note', ' # keep '], ['"a \\\" # b" # note', 'a " # b']]) {
    assert.equal(parseWorkflow(doc(raw), 'how', workflowGroups.general).frontmatter.description, expected);
  }
  assert.equal(parseSkillMarkdown(doc('value', '"true" # note')), undefined);
});
