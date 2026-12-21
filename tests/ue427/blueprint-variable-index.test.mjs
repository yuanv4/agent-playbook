import test from 'node:test';
import assert from 'node:assert/strict';
import { indexBlueprintVariables } from '../../tools/ue427/src/reading/recipes/offline/blueprint-variable-index.mjs';
import { BUILD_ID } from '../../tools/ue427/src/contract/wire.mjs';
import { full } from '../fixtures/receipts.mjs';

const a = 'a'.repeat(32), b = 'b'.repeat(32), c = 'c'.repeat(32);
function fixture() {
  const r = structuredClone(full);
  r.capabilities.push('blueprint_graph_node_slots_v1');
  r.authored_variables = [{ name: 'Speed', guid: a }];
  r.graphs = [{ path: `${r.asset}:EventGraph`, guid: b, node_slot_count: 1, null_node_count: 0, nodes: [{ path: `${r.asset}:EventGraph.Node`, guid: c, class: '/Script/BlueprintGraph.K2Node_VariableGet', variable_identity: {
    reference: { member_name: 'Speed', member_guid: a, self_context: true, parent_class_path: '', parent_package_path: '', member_scope: '' },
    resolution: { state: 'resolved', method: 'authored_self_guid_name_match', reason: '', semantics: 'current authored declaration match only; not compiler resolution or placement eligibility' },
    declaration: { name: 'Speed', guid: a, owner_blueprint_path: r.asset },
  } }] }];
  return r;
}
function index(r, overrides = {}) { return indexBlueprintVariables({ project: full.project, session: full.session, build: BUILD_ID, asset: full.asset, receipt: JSON.stringify(r), maxInputBytes: 100000, maxVariables: 10, maxNodes: 10, ...overrides }); }
const status = r => index(r).nodes[0].status;

test('observes native authored-self identity with exact class labels and no link judgments', () => {
  const r = fixture();
  assert.equal(status(r), 'observed_authored_self_match');
  assert.equal(index(r).nodes[0].observed_class, 'get');
  r.graphs[0].nodes[0].class = '/Script/BlueprintGraph.K2Node_VariableSet';
  assert.equal(index(r).nodes[0].observed_class, 'set');
  r.graphs[0].nodes[0].class = '/Game/Custom.DerivedGet';
  assert.equal(index(r).nodes[0].observed_class, null);
  assert.equal(status(r), 'unknown');
  assert.match(index(r).limitations.join(' '), /Links and runtime are not evaluated/);
  assert.match(index(r).limitations.join(' '), /JSON.parse heap or UE collection/);
});
test('external, inherited, local, missing, conflicting and invalid identity stay unknown', () => {
  const mutations = [
    n => n.variable_identity.reference.self_context = false,
    n => n.variable_identity.reference.parent_class_path = '/Game/Parent.Parent_C',
    n => n.variable_identity.reference.parent_package_path = '/Game/Other',
    n => n.variable_identity.reference.member_scope = 'Local',
    n => delete n.variable_identity.reference.member_scope,
    n => n.variable_identity.reference.member_guid = null,
    n => n.variable_identity.reference.member_guid = '0'.repeat(32),
    n => n.variable_identity.reference.member_name = 'speed',
    n => n.variable_identity.resolution.state = 'unresolved',
    n => n.variable_identity.resolution.method = 'name_lookup',
    n => delete n.variable_identity.resolution.reason,
    n => n.variable_identity.declaration.guid = b,
    n => n.variable_identity.declaration.name = 'Other',
    n => n.variable_identity.declaration.owner_blueprint_path = '/Game/Other.Other',
    n => delete n.variable_identity,
    n => n.guid = '0'.repeat(32),
  ];
  for (const mutate of mutations) { const r = fixture(); mutate(r.graphs[0].nodes[0]); assert.equal(status(r), 'unknown'); }
});
test('duplicate declarations and incomplete or null slots cannot produce positive matches', () => {
  for (const patch of [
    r => r.authored_variables.push({ name: 'Speed', guid: b }),
    r => r.authored_variables.push({ name: 'Other', guid: a }),
    r => r.authored_variables.push(null),
    r => r.authored_variables.push({ name: 'Other', guid: '0'.repeat(32) }),
    r => r.complete_for_scope = false,
    r => { r.graphs[0].node_slot_count = 2; r.graphs[0].null_node_count = 1; },
    r => { r.graphs[0].nodes.push(structuredClone(r.graphs[0].nodes[0])); r.graphs[0].node_slot_count++; },
    r => { r.capabilities = r.capabilities.filter(x => x !== 'blueprint_graph_node_slots_v1'); delete r.graphs[0].node_slot_count; delete r.graphs[0].null_node_count; },
  ]) { const r = fixture(); patch(r); assert.equal(status(r), 'unknown'); }
});
test('duplicates without nodes are unknown and untrusted classes cannot claim a variable match', () => {
  for (const extra of [{ name: 'Speed', guid: b }, { name: 'Other', guid: a }]) {
    const r = fixture(); r.authored_variables.push(extra); r.graphs[0].nodes = []; r.graphs[0].node_slot_count = 0;
    assert.equal(index(r).complete, false); assert.ok(index(r).reasons.includes('unknown'));
  }
  const r = fixture(); r.graphs[0].nodes[0].class = '/Script/Engine.EdGraphNode';
  assert.equal(status(r), 'unknown');
  for (const cls of ['/Script/BlueprintGraph.K2Node_CallFunction', '/Script/BlueprintGraph.K2Node_Event', '/Script/BlueprintGraph.K2Node_ExecutionSequence']) {
    const x = fixture(); x.graphs[0].nodes[0].class = cls; delete x.graphs[0].nodes[0].variable_identity;
    assert.equal(status(x), 'observed_non_variable_class'); assert.equal(index(x).complete, true);
    x.graphs[0].nodes[0].variable_identity = r.graphs[0].nodes[0].variable_identity;
    assert.equal(status(x), 'unknown');
  }
});
test('unrelated duplicate names or GUIDs suppress matches but retain reported facts', () => {
  for (const extra of [
    [{ name: 'Other', guid: 'd'.repeat(32) }, { name: 'OTHER', guid: 'e'.repeat(32) }],
    [{ name: 'Other', guid: 'd'.repeat(32) }, { name: 'Third', guid: 'd'.repeat(32) }],
  ]) {
    const r = fixture(); r.authored_variables.push(...extra);
    const result = index(r), node = result.nodes[0];
    assert.equal(node.status, 'unknown'); assert.equal(result.complete, false);
    assert.ok(result.reasons.includes('unknown'));
    assert.equal(node.reference_name, 'Speed'); assert.equal(node.reference_guid, a);
    assert.deepEqual(node.reported_native_resolution, { state: 'resolved', method: 'authored_self_guid_name_match', reason: '' });
    assert.deepEqual(node.reported_native_declaration, { name: 'Speed', guid: a, owner_blueprint_path: r.asset });
  }
  assert.equal(status(fixture()), 'observed_authored_self_match');
});
test('any non-ASCII authored name leaves independent name uniqueness unknown', () => {
  const r = fixture(); r.authored_variables.push({ name: '变量', guid: 'd'.repeat(32) });
  const result = index(r);
  assert.equal(result.nodes[0].status, 'unknown');
  assert.equal(result.complete, false);
  assert.ok(result.reasons.includes('non_ascii_name_uniqueness_unknown'));
  assert.deepEqual(result.declarations[0], { name: 'Speed', guid: a });
  r.graphs[0].nodes = []; r.graphs[0].node_slot_count = 0;
  assert.ok(index(r).reasons.includes('non_ascii_name_uniqueness_unknown'));
});
test('budgets suppress conclusions and byte measurement is UTF-8', () => {
  const r = fixture(); r.authored_variables[0].name = '速度'; r.graphs[0].nodes[0].variable_identity.reference.member_name = '速度'; r.graphs[0].nodes[0].variable_identity.declaration.name = '速度';
  const bytes = Buffer.byteLength(JSON.stringify(r), 'utf8');
  assert.throws(() => index(r, { maxInputBytes: bytes - 1 }), RangeError);
  const unicode = index(r, { maxInputBytes: bytes });
  assert.equal(unicode.nodes[0].status, 'unknown');
  assert.equal(unicode.nodes[0].reference_name, '速度');
  assert.equal(unicode.nodes[0].reference_guid, a);
  assert.deepEqual(unicode.nodes[0].reported_native_resolution, { state: 'resolved', method: 'authored_self_guid_name_match', reason: '' });
  assert.deepEqual(unicode.nodes[0].reported_native_declaration, { name: '速度', guid: a, owner_blueprint_path: r.asset });
  assert.ok(unicode.reasons.includes('non_ascii_name_uniqueness_unknown'));
  assert.match(unicode.limitations.join(' '), /unauthenticated receipt, not independently verified, compiler resolution or runtime facts/);
  assert.equal('native_resolution' in unicode.nodes[0], false);
  assert.equal('native_declaration' in unicode.nodes[0], false);
  assert.equal(status(fixture()), 'observed_authored_self_match');
  assert.equal(index(r, { maxVariables: 0 }).nodes[0].status, 'unknown');
  const limited = index(r, { maxNodes: 0 }); assert.equal(limited.nodes.length, 0); assert.ok(limited.reasons.includes('budget_nodes'));
});
test('validates supplied identities, envelope and full scope', () => {
  const r = fixture();
  for (const options of [{ project: 'other' }, { session: 'other' }, { asset: '/Game/Other.Other' }, { build: 'old' }, { maxNodes: -1 }, { receipt: '{}' }]) assert.throws(() => index(r, options));
  for (const patch of [{ schema: 'bad' }, { build_id: 'old' }, { status: 'error' }, { view: 'defaults' }, { scope: 'other' }]) assert.throws(() => index({ ...r, ...patch }));
});
