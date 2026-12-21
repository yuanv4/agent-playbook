import test from 'node:test';
import assert from 'node:assert/strict';
import { createGapCheckpoint, classifyQueryGap, resumeQueryGap } from '../../tools/ue427/src/reading/gap-workflow.mjs';

const original = () => ({
  task: 'Review texture settings before changing the material',
  checkpoint: 'Compare SRGB, then decide whether an edit is warranted',
  question: 'Is the sampled texture configured as color data?',
  missing_facts: [{ id: 'srgb', question: 'What is the stored SRGB value?' }],
  source: { receiptPath: 'fixture://texture', project: 'fixture://project', session: 's1', build: 'b1', requestId: 'r1', operation: 'read', view: 'properties', selection: { fields: ['SRGB'] } },
  allowed_io: ['offline_fixture'],
});
const assessment = kind => ({ diagnostic: { kind, pointer: 'fixture://diagnostic/0', original_code: 'provider-specific-code' }, catalog: { pointer: 'fixture://catalog', recipe: 'texture.settings' } });
const observed = () => ({ id: 'srgb', state: 'observed', value: true, source: { kind: 'synthetic', receipt: 'fixture://new-read', selection: { fields: ['SRGB'] } }, limitations: ['Synthetic evidence, no UE execution.'] });
const passed = { status: 'passed', evidence: ['fixture://offline-test-result'] };

for (const [kind, category, action, extension] of [
  ['invalid_parameters', 'parameters', 'correct_parameters', false],
  ['budget_exhausted', 'budget', 'recover_bounded_output', false],
  ['recipe_available', 'existing_recipe', 'reuse_recipe', false],
  ['query_required', 'new_query', 'add_minimal_query_recipe', true],
  ['infrastructure_required', 'infrastructure', 'extend_infrastructure', true],
  ['disabled', 'disabled', 'return_disabled', false],
]) test(`routes ${kind} without performing I/O or widening permission`, () => {
  const checkpoint = createGapCheckpoint(original());
  const decision = classifyQueryGap(checkpoint, assessment(kind));
  assert.equal(decision.category, category);
  assert.equal(decision.action, action);
  assert.equal(decision.extension_required, extension);
  assert.equal(decision.execute_io, false);
  assert.equal(decision.automatic_retry, false);
  assert.deepEqual(decision.checkpoint, original());
});

test('checkpoints survive JSON persistence and do not alias caller records', () => {
  const input = original(), checkpoint = createGapCheckpoint(input);
  input.source.selection.fields.push('LODBias'); input.allowed_io.push('live');
  assert.deepEqual(checkpoint, original());
  const resumed = resumeQueryGap(JSON.parse(JSON.stringify(classifyQueryGap(checkpoint, assessment('recipe_available')))), { facts: [observed()] });
  for (const key of ['task', 'checkpoint', 'question', 'missing_facts', 'source', 'allowed_io']) assert.deepEqual(resumed[key], original()[key]);
  assert.equal(resumed.status, 'ready_to_continue');
  assert.equal(resumed.next_action, 'resume_original_task');
  assert.equal(resumed.business_complete, false);
  assert.equal(resumed.facts[0].source.kind, 'synthetic');
  assert.deepEqual(resumed.remaining_facts, []);
});

test('extension validation alone returns to missing facts instead of completing the business task', () => {
  const decision = classifyQueryGap(original(), assessment('query_required'));
  const result = resumeQueryGap(decision, { verification: passed, facts: [] });
  assert.equal(result.status, 'awaiting_facts');
  assert.equal(result.next_action, 'acquire_missing_facts');
  assert.deepEqual(result.remaining_facts, original().missing_facts);
  assert.equal(result.business_complete, false);
  const withFacts = resumeQueryGap(decision, { verification: passed, facts: [observed()] });
  assert.equal(withFacts.status, 'ready_to_continue');
  assert.equal(withFacts.business_complete, false);
});

test('new query and infrastructure both require extension verification even when facts are supplied', () => {
  for (const kind of ['query_required', 'infrastructure_required']) {
    const decision = classifyQueryGap(original(), assessment(kind));
    for (const verification of [{ status: 'not_run', evidence: [] }, { status: 'failed', evidence: ['fixture://failure'] }]) {
      const result = resumeQueryGap(decision, { verification, facts: [observed()] });
      assert.equal(result.status, 'awaiting_extension_verification');
      assert.equal(result.business_complete, false);
    }
  }
});

test('disabled diagnosis cannot be unlocked by tests, facts, or caller flags', () => {
  const decision = classifyQueryGap(original(), assessment('disabled'));
  decision.extension_required = false; decision.execute_io = true;
  const result = resumeQueryGap(decision, { verification: passed, facts: [observed()], allowed_io: ['live'] });
  assert.equal(result.status, 'disabled');
  assert.equal(result.execute_io, false);
  assert.equal(result.automatic_retry, false);
  assert.deepEqual(result.allowed_io, ['offline_fixture']);
});

test('unknown, unavailable and budget states remain missing facts with exact sources', () => {
  const decision = classifyQueryGap(original(), assessment('budget_exhausted'));
  for (const state of ['missing', 'not_selected', 'not_acquired', 'not_applicable', 'unsupported', 'disabled', 'ambiguous', 'budget_exhausted']) {
    const fact = { ...observed(), state };
    const result = resumeQueryGap(decision, { facts: [fact] });
    assert.equal(result.status, 'awaiting_facts');
    assert.deepEqual(result.facts, [fact]);
    assert.deepEqual(result.source, original().source);
  }
});

test('partial recovery keeps remaining questions and preserves the original checkpoint', () => {
  const input = original();
  input.missing_facts.push({ id: 'compression', question: 'What compression is stored?', acceptance: 'Compare against task requirements.' });
  const result = resumeQueryGap(classifyQueryGap(input, assessment('recipe_available')), { facts: [observed()] });
  assert.equal(result.status, 'awaiting_facts');
  assert.deepEqual(result.remaining_facts, [{ id: 'compression', question: 'What compression is stored?', acceptance: 'Compare against task requirements.' }]);
  assert.deepEqual(result.missing_facts, input.missing_facts);
  result.source.selection.fields.push('changed');
  assert.deepEqual(input.source, original().source);
});

test('a checkpoint without source or I/O permission stays offline and retains unknowns', () => {
  const input = { ...original(), source: null, allowed_io: [] };
  const result = resumeQueryGap(classifyQueryGap(input, assessment('infrastructure_required')), { facts: [], verification: passed });
  assert.equal(result.status, 'awaiting_facts');
  assert.equal(result.source, null);
  assert.deepEqual(result.allowed_io, []);
  assert.equal(result.execute_io, false);
  assert.equal(result.automatic_retry, false);
});

test('malformed external records fail before any continuation is produced', () => {
  for (const patch of [{ allowed_io: 'live' }, { source: undefined }, { missing_facts: [{ id: 'x' }] }, { missing_facts: [...original().missing_facts, ...original().missing_facts] }]) assert.throws(() => createGapCheckpoint({ ...original(), ...patch }), TypeError);
  assert.throws(() => classifyQueryGap(original(), assessment('guess-from-message')), TypeError);
  const noRecipe = assessment('recipe_available'); delete noRecipe.catalog.recipe;
  assert.throws(() => classifyQueryGap(original(), noRecipe), TypeError);
  const decision = classifyQueryGap(original(), assessment('query_required'));
  for (const facts of [[{ ...observed(), id: 'unknown' }], [observed(), observed()], [{ ...observed(), source: null }], [{ ...observed(), state: 'done' }]]) assert.throws(() => resumeQueryGap(decision, { facts }), TypeError);
  assert.throws(() => resumeQueryGap(decision, { verification: { status: 'passed', evidence: [] }, facts: [] }), TypeError);
  assert.throws(() => resumeQueryGap({ ...decision, category: 'existing_recipe' }, { facts: [] }), TypeError);
});
