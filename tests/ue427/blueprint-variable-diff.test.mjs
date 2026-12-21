import test from 'node:test';
import assert from 'node:assert/strict';
import { diffBlueprintVariables } from '../../tools/ue427/src/reading/recipes/offline/blueprint-variable-diff.mjs';
import { BUILD_ID, HISTORICAL_BUILD_ID } from '../../tools/ue427/src/contract/wire.mjs';
import { full } from '../fixtures/receipts.mjs';

const a = 'a'.repeat(32), b = 'b'.repeat(32), c = 'c'.repeat(32);
function fixture(session = full.session) {
  const r = structuredClone(full);
  r.session = session;
  r.capabilities.push('blueprint_graph_node_slots_v1');
  r.authored_variables = [{ name: 'Speed', guid: a }];
  r.graphs = [{ path: `${r.asset}:EventGraph`, guid: b, node_slot_count: 1, null_node_count: 0, nodes: [{ path: `${r.asset}:EventGraph.Node`, guid: c, class: '/Script/BlueprintGraph.K2Node_VariableGet', variable_identity: {
    reference: { member_name: 'Speed', member_guid: a, self_context: true, parent_class_path: '', parent_package_path: '', member_scope: '' },
    resolution: { state: 'resolved', method: 'authored_self_guid_name_match', reason: '' },
    declaration: { name: 'Speed', guid: a, owner_blueprint_path: r.asset },
  } }] }];
  return r;
}
function diff(before, after, options = {}) {
  return diffBlueprintVariables({ project: full.project, build: BUILD_ID, asset: full.asset, beforeSession: before.session, afterSession: after.session, before: JSON.stringify(before), after: JSON.stringify(after), maxInputBytes: 100000, maxVariables: 20, maxNodes: 20, maxChanges: 20, ...options });
}
const nodes = result => result.changes.filter(x => x.kind === 'node');

test('cross-session candidates preserve source and ignore ordering and unrelated known nodes', () => {
  const before = fixture(), after = fixture('other-session');
  after.graphs[0].nodes.unshift({ path: 'other', guid: 'd'.repeat(32), class: '/Script/BlueprintGraph.K2Node_Event' });
  after.graphs[0].node_slot_count++;
  const result = diff(before, after);
  assert.equal(result.before.session, before.session); assert.equal(result.after.session, 'other-session');
  assert.equal(result.before.request_id, before.request_id);
  assert.deepEqual(nodes(result).map(x => x.status), ['candidate_pair']);
  assert.equal(nodes(result)[0].before.reference_name, 'Speed');
  assert.match(result.limitations.join(' '), /non-atomic/i);
});
test('complete coverage allows observed-only, not lifecycle claims', () => {
  const before = fixture(), after = fixture('second');
  before.graphs[0].nodes = []; before.graphs[0].node_slot_count = 0;
  assert.equal(nodes(diff(before, after))[0].status, 'observed_only_after');
  assert.equal(nodes(diff(after, before))[0].status, 'observed_only_before');
});
test('null slots, unknown classes, duplicates, unsupported coverage and budgets never imply absence', () => {
  const patches = [
    r => { r.graphs[0].node_slot_count = 2; r.graphs[0].null_node_count = 1; },
    r => { r.graphs[0].nodes[0].class = '/Game/Derived'; },
    r => { r.authored_variables.push({ name: 'Speed', guid: b }); },
    r => { r.graphs[0].nodes.push(structuredClone(r.graphs[0].nodes[0])); r.graphs[0].node_slot_count++; },
    r => { r.capabilities = r.capabilities.filter(x => x !== 'blueprint_graph_node_slots_v1'); delete r.graphs[0].node_slot_count; delete r.graphs[0].null_node_count; },
    r => { r.complete_for_scope = false; },
  ];
  for (const patch of patches) {
    const before = fixture(), after = fixture('second'); patch(before);
    after.graphs[0].nodes = []; after.graphs[0].node_slot_count = 0;
    const result = diff(before, after);
    assert.equal(result.complete, false);
    assert.ok(result.changes.every(x => !x.status.startsWith('observed_only')));
  }
  for (const options of [{ maxVariables: 0 }, { maxNodes: 0 }, { maxChanges: 0 }]) {
    const before = fixture(), after = fixture('second'); after.graphs[0].nodes = []; after.graphs[0].node_slot_count = 0;
    const result = diff(before, after, options);
    assert.equal(result.complete, false); assert.equal(result.truncated, true);
    assert.ok(result.changes.every(x => !x.status.startsWith('observed_only')));
  }
});
test('case variants are ambiguous rather than paired or observed only', () => {
  const before = fixture(), after = fixture('second');
  after.authored_variables[0].name = 'speed';
  after.graphs[0].nodes[0].variable_identity.reference.member_name = 'speed';
  after.graphs[0].nodes[0].variable_identity.declaration.name = 'speed';
  let result = diff(before, after);
  assert.deepEqual(result.changes.map(x => [x.kind, x.status, x.reason]), [
    ['declaration', 'unknown', 'case_variant_ambiguous'], ['node', 'unknown', 'case_variant_ambiguous'],
  ]);
  assert.equal(result.complete, false);
  assert.ok(result.reasons.includes('case_variant_ambiguous'));
  after.authored_variables.push({ name: 'Other', guid: 'd'.repeat(32) });
  const mixed = diff(before, after);
  assert.equal(mixed.changes.find(x => x.after?.name === 'Other').status, 'unknown');
  assert.equal(mixed.changes.find(x => x.after?.name === 'Other').reason, 'ambiguous_comparison');
  assert.match(mixed.limitations.join(' '), /unique JSON object keys/);
  const other = fixture('second');
  other.graphs[0].path = other.graphs[0].path.toUpperCase();
  other.graphs[0].nodes[0].path = other.graphs[0].nodes[0].path.toUpperCase();
  result = diff(before, other);
  assert.equal(nodes(result)[0].reason, 'case_variant_ambiguous');
  assert.equal(nodes(result).length, 1);
  const limited = diff(before, after, { maxChanges: 1 });
  assert.equal(limited.truncated, true); assert.ok(limited.reasons.includes('budget_changes'));
});

test('non-ASCII identities remain unknown, including identical and case variants', () => {
  for (const [leftName, rightName] of [['Straße', 'STRASSE'], ['Éclair', 'éclair'], ['变量', '变量']]) {
    const before = fixture(), after = fixture('second');
    for (const [r, name] of [[before, leftName], [after, rightName]]) {
      r.authored_variables[0].name = name;
      r.graphs[0].nodes[0].variable_identity.reference.member_name = name;
      r.graphs[0].nodes[0].variable_identity.declaration.name = name;
    }
    after.authored_variables.push({ name: 'Other', guid: 'd'.repeat(32) });
    const result = diff(before, after);
    assert.ok(result.reasons.includes('non_ascii_identity'));
    assert.equal(result.complete, false);
    assert.ok(result.changes.every(x => !x.status.startsWith('observed_only')));
    assert.equal(result.changes.find(x => x.after?.name === 'Other').status, 'unknown');
    for (const change of result.changes.filter(x => [x.before?.name, x.after?.name, x.before?.reference_name, x.after?.reference_name].some(s => typeof s === 'string' && /[^\x00-\x7f]/.test(s)))) assert.equal(change.status, 'unknown');
  }
  for (const property of ['path', 'nodePath']) {
    const before = fixture(), after = fixture('second');
    for (const r of [before, after]) {
      if (property === 'path') r.graphs[0].path += 'é';
      else r.graphs[0].nodes[0].path += 'é';
    }
    const result = diff(before, after);
    assert.ok(nodes(result).every(x => x.status === 'unknown' && x.reason === 'non_ascii_identity'));
  }
  const before = fixture(), after = fixture('second');
  before.authored_variables[0].name = 'é';
  after.graphs[0].nodes = []; after.graphs[0].node_slot_count = 0;
  const limited = diff(before, after, { maxChanges: 1 });
  assert.equal(limited.truncated, true);
  assert.ok(limited.changes.every(x => !x.status.startsWith('observed_only')));
  assert.throws(() => diff(before, after, { maxInputBytes: 1 }), RangeError);
});

test('rejects mixed historical and live build labels on either side', () => {
  // Synthetic labels test consistency only; they cannot authenticate receipt origin.
  const historical = fixture(), live = fixture('second');
  historical.build_id = HISTORICAL_BUILD_ID;
  assert.notEqual(HISTORICAL_BUILD_ID, BUILD_ID);
  assert.doesNotThrow(() => diff(historical, { ...live, build_id: HISTORICAL_BUILD_ID }, { build: HISTORICAL_BUILD_ID }));
  assert.doesNotThrow(() => diff({ ...historical, build_id: BUILD_ID }, live, { build: BUILD_ID }));
  for (const build of [HISTORICAL_BUILD_ID, BUILD_ID]) {
    assert.throws(() => diff(historical, live, { build }));
    assert.throws(() => diff(live, historical, { build }));
  }
});

test('validates both identities and mandatory budgets and combined byte limit', () => {
  const before = fixture(), after = fixture('second');
  assert.throws(() => diff(before, after, { afterSession: 'wrong' }));
  assert.throws(() => diff(before, after, { beforeSession: undefined }));
  assert.throws(() => diff(before, after, { maxChanges: undefined }), TypeError);
  const bytes = Buffer.byteLength(JSON.stringify(before)) + Buffer.byteLength(JSON.stringify(after));
  assert.throws(() => diff(before, after, { maxInputBytes: bytes - 1 }), RangeError);
  assert.equal(diff(before, after, { maxInputBytes: bytes }).input_bytes, bytes);
});
