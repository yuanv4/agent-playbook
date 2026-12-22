import test from 'node:test';
import assert from 'node:assert/strict';
import { getFirstPartySkills, groupSkillModelInvocable, parseSkillMarkdown, parseWorkflow, workflowGroups } from '../../skills/catalog.mjs';

const manualGroup = { modelInvocable: true, manualNames: ['demo-manual'], names: ['demo-manual', 'doc-ablation'] };

test('skill discovery rejects empty descriptions without stripping quoted text or inline hashes', () => {
  const skill = raw => `---\r\nname: demo-manual\r\ndescription: ${raw}\r\ndisable-model-invocation: true\r\n---\r\nbody`;
  for (const raw of ['', '   ', '" \t"', "'　'", '# note', ' #comment']) {
    assert.equal(parseSkillMarkdown(skill(raw)), undefined, raw);
    assert.equal(parseWorkflow(skill(raw), 'demo-manual', manualGroup), undefined, raw);
  }
  for (const raw of ['" # text "', "' # text '", 'C#']) {
    const parsed = parseWorkflow(skill(raw), 'demo-manual', manualGroup);
    assert.equal(parsed.frontmatter.description, raw === 'C#' ? raw : ' # text ');
    assert.equal(parsed.frontmatter.modelInvocable, false);
  }
});

test('only custom directories infer a missing name, and an explicit name must match', () => {
  const missing = '---\ndescription: "# helper"\ndisable-model-invocation: true\n---\nbody';
  const declared = missing.replace('description:', 'name: demo-manual\ndescription:');
  assert.equal(parseWorkflow(missing, 'custom').frontmatter.name, 'custom');
  assert.equal(parseWorkflow(missing, 'demo-manual', manualGroup), undefined);
  assert.equal(parseSkillMarkdown(declared, 'custom').frontmatter.name, 'demo-manual');
  assert.equal(parseWorkflow(declared, 'custom'), undefined);
  assert.equal(parseWorkflow(declared, 'demo-manual', manualGroup).frontmatter.name, 'demo-manual');
});

test('trailing comments on quoted descriptions do not change invocation policy', () => {
  const doc = (description, disable = 'true') => `---\nname: demo-manual\ndescription: ${description}\ndisable-model-invocation: ${disable}\n---\nbody`;
  for (const raw of ['"  " # empty', "'\t' # note", "'' # empty"]) {
    assert.equal(parseSkillMarkdown(doc(raw)), undefined, raw);
    assert.equal(parseWorkflow(doc(raw), 'demo-manual', manualGroup), undefined, raw);
  }
  for (const [raw, expected] of [["'it''s #1' # note", "it's #1"], ['" # keep " # note', ' # keep '], ['"a \\\" # b" # note', 'a " # b']]) {
    assert.equal(parseWorkflow(doc(raw), 'demo-manual', manualGroup).frontmatter.description, expected);
  }
  assert.equal(parseSkillMarkdown(doc('value', '"true" # note')), undefined);

  const customManual = '---\nname: demo-manual\ndescription: Manual custom skill\ndisable-model-invocation: true\n---\nbody';
  const customAuto = '---\nname: doc-ablation\ndescription: Auto custom skill\n---\nbody';
  assert.equal(parseWorkflow(customManual, 'demo-manual', manualGroup).frontmatter.modelInvocable, false);
  assert.equal(parseWorkflow(customManual.replace('true', 'false'), 'demo-manual', manualGroup), undefined);
  assert.equal(parseWorkflow(customAuto, 'doc-ablation', workflowGroups.general).frontmatter.modelInvocable, true);
  assert.equal(parseWorkflow(customAuto.replace('---\nbody', 'disable-model-invocation: true\n---\nbody'), 'doc-ablation', workflowGroups.general), undefined);
});

test('manualNames takes precedence over automatic group invocation', () => {
  assert.equal(groupSkillModelInvocable(manualGroup, 'demo-manual'), false);
  assert.equal(groupSkillModelInvocable(manualGroup, 'doc-ablation'), true);
  assert.equal(groupSkillModelInvocable({ modelInvocable: false }, 'doc-ablation'), false);
});

test('getFirstPartySkills returns sorted dual-root entries and rejects duplicate names across roots', () => {
  const entries = getFirstPartySkills();
  const names = entries.map(entry => entry.name);
  assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b)));
  const ue = entries.find(entry => entry.name === 'ue427');
  assert.deepEqual(ue, {
    name: 'ue427',
    group: 'workflows',
    root: 'workflows',
    sourceDir: 'workflows/ue427',
    skillFile: 'workflows/ue427/SKILL.md',
    modelInvocable: false,
  });
  assert.throws(
    () => getFirstPartySkills({
      workflows: { root: 'workflows', modelInvocable: false, names: ['shared'] },
      general: { root: 'skills', modelInvocable: true, names: ['shared'] },
    }),
    /Duplicate first-party skill name: shared/
  );
});
