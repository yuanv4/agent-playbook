import test from 'node:test';
import assert from 'node:assert/strict';
import { indexWidgetEvents } from '../../tools/ue427/src/reading/recipes/offline/widget-event-index.mjs';
import { BUILD_ID } from '../../tools/ue427/src/contract/wire.mjs';
import { full } from '../fixtures/receipts.mjs';

const project = full.project, session = full.session;
function fixture() {
  const r = structuredClone(full);
  r.umg_applicable = true; r.tree_available = true;
  r.widgets = [{ name: 'ProbeButton', path: '/Game/BP_Test.BP_Test:WidgetTree.ProbeButton', class: '/Script/UMG.Button' }];
  r.graphs = [{ name: 'EventGraph', path: '/Game/BP_Test.BP_Test:EventGraph', guid: '1'.repeat(32), nodes: [{
    name: 'K2Node_ComponentBoundEvent_0', path: '/Game/BP_Test.BP_Test:EventGraph.K2Node_ComponentBoundEvent_0', guid: '2'.repeat(32), class: '/Script/BlueprintGraph.K2Node_ComponentBoundEvent',
    component_bound_event: { component_property_name: 'ProbeButton', delegate_property_name: 'OnClicked', delegate_owner_class: '/Script/UMG.Button', custom_function_name: 'BndEvt__ProbeButton' },
    pins: [{ name: 'then', id: '3'.repeat(32), direction: 'output', links: ['/Game/BP_Test.BP_Test:EventGraph.Other:execute'], link_identities: [{ node_guid: '4'.repeat(32), pin_id: '5'.repeat(32), pin_name: 'execute', direction: 'input' }] }],
  }] }];
  return r;
}
function index(r, opts = {}) { return indexWidgetEvents({ project, session, build: BUILD_ID, receipt: JSON.stringify(r), maxInputBytes: 100000, maxWidgets: 100, maxNodes: 100, maxEdges: 100, ...opts }); }

test('indexes raw graph identities without inferring runtime effects', () => {
  const r = fixture(); const result = index(r); const w = result.widgets[0];
  assert.equal(w.status, 'observed_match');
  assert.equal(w.path, r.widgets[0].path);
  assert.equal(w.nodes[0].node_guid, '2'.repeat(32));
  assert.deepEqual(w.nodes[0].component_bound_event, r.graphs[0].nodes[0].component_bound_event);
  assert.deepEqual(w.nodes[0].pins[0].link_identities, r.graphs[0].nodes[0].pins[0].link_identities);
  assert.deepEqual(w.nodes[0].pins[0].links, r.graphs[0].nodes[0].pins[0].links);
  assert.equal(result.emitted_edges, 1);
  assert.match(result.limitations.join(' '), /not binding resolution/);
  assert.match(result.limitations.join(' '), /targets, reciprocity and graph connectivity are not checked/);
});
test('distinguishes ambiguity, missing facts, unmatched, incomplete and unavailable trees', () => {
  let r = fixture(); r.widgets.push({ ...r.widgets[0], path: 'different' });
  assert.equal(index(r).widgets[0].status, 'ambiguous');
  r = fixture(); r.widgets.push({ ...r.widgets[0], name: 'Other' });
  assert.equal(index(r).widgets[0].status, 'ambiguous');
  r = fixture(); r.graphs[0].nodes.push(structuredClone(r.graphs[0].nodes[0]));
  assert.equal(index(r).widgets[0].status, 'ambiguous');
  r = fixture(); delete r.graphs[0].nodes[0].component_bound_event;
  assert.ok(index(r).reasons.includes('unknown')); assert.equal(index(r).widgets[0].status, 'unknown');
  r = fixture(); r.graphs[0].nodes.push({ class: '/Script/BlueprintGraph.K2Node_ComponentBoundEvent' });
  assert.equal(index(r).widgets[0].status, 'unknown');
  r = fixture(); r.graphs[0].nodes.push({ class: '/Game/Custom.DerivedComponentEvent' });
  assert.equal(index(r).widgets[0].status, 'unknown');
  r.graphs[0].nodes[0].component_bound_event.component_property_name = 'Other';
  assert.equal(index(r).widgets[0].status, 'unknown');
  for (const cls of ['/Script/BlueprintGraph.K2Node_CallFunction', '/Script/BlueprintGraph.K2Node_Event', '/Script/BlueprintGraph.K2Node_ExecutionSequence']) {
    r = fixture(); r.graphs[0].nodes.push({ name: 'K2Node_Event_0', class: cls, guid: '6'.repeat(32), pins: [] });
    assert.equal(index(r).widgets[0].status, 'observed_match'); assert.ok(!index(r).reasons.includes('unknown'));
  }
  for (const cls of ['/Script/BlueprintGraph.K2Node_CallFunction', '/Script/BlueprintGraph.K2Node_Event', '/Script/BlueprintGraph.K2Node_ExecutionSequence']) {
    r = fixture(); r.graphs[0].nodes[0].class = cls;
    assert.equal(index(r).widgets[0].status, 'unknown');
  }
  r = fixture(); r.graphs[0].nodes[0].class = '/Game/Custom.DerivedComponentBoundEvent';
  assert.equal(index(r).widgets[0].status, 'observed_match');
  assert.match(index(r).limitations.join(' '), /class inheritance is not validated/);
  for (const cls of ['/Script/Custom.DerivedEvent', '/Script/Custom.DerivedExecutionSequence']) {
    r = fixture(); r.graphs[0].nodes.push({ class: cls });
    assert.equal(index(r).widgets[0].status, 'unknown');
  }
  r = fixture(); delete r.graphs[0].nodes[0].component_bound_event.delegate_property_name;
  assert.equal(index(r).widgets[0].status, 'unknown');
  r = fixture(); r.graphs[0].nodes[0].component_bound_event.component_property_name = 'Other';
  assert.equal(index(r).widgets[0].status, 'unknown'); assert.equal(index(r).unmatched_nodes[0].status, 'unmatched');
  r = fixture(); delete r.widgets[0].name;
  assert.equal(index(r).unmatched_nodes[0].status, 'unknown');
  r = fixture(); r.complete_for_scope = false; assert.ok(index(r).reasons.includes('incomplete')); assert.equal(index(r).widgets[0].status, 'unknown');
  r = fixture(); r.tree_available = false; delete r.widgets;
  assert.ok(index(r).reasons.includes('tree_unavailable')); assert.equal(index(r).unmatched_nodes[0].status, 'tree_unavailable');
});
test('node slot capability distinguishes unknown coverage from zero and null slots', () => {
  let r = fixture(), result = index(r);
  assert.equal(result.complete, false);
  assert.ok(result.reasons.includes('slots_coverage_unknown'));
  assert.equal(result.widgets[0].status, 'observed_match');
  assert.equal(result.widgets[0].nodes[0].node_guid, '2'.repeat(32));
  r.capabilities.push('blueprint_graph_node_slots_v1');
  r.graphs[0].node_slot_count = 1; r.graphs[0].null_node_count = 0;
  result = index(r);
  assert.equal(result.complete, true);
  assert.ok(!result.reasons.includes('slots_coverage_unknown'));
  assert.equal(result.widgets[0].status, 'observed_match');
  r.graphs[0].node_slot_count = 2; r.graphs[0].null_node_count = 1;
  result = index(r);
  assert.equal(result.complete, false); assert.equal(result.widgets[0].status, 'unknown');
  assert.equal(result.widgets[0].nodes[0].node_guid, '2'.repeat(32));
  delete r.graphs[0].null_node_count;
  assert.throws(() => index(r)); // protocol rejects an advertised but missing slot field
  r = fixture(); r.graphs[0].nodes = [];
  assert.equal(index(r).widgets[0].status, 'unknown');
});
test('rejects malformed identity snapshots and handles native null slots conservatively', () => {
  const mutations = [n => n.guid = '0'.repeat(32), n => n.component_bound_event.custom_function_name = 'None',
    n => n.pins[0].direction = 'nope', n => n.pins[0].links = [null], n => n.pins[0].link_identities[0].node_guid = 'missing'];
  for (const mutate of mutations) { const r = fixture(); mutate(r.graphs[0].nodes[0]); assert.equal(index(r).widgets[0].status, 'unknown'); }
  let r = fixture(); r.capabilities.push('blueprint_graph_node_slots_v1');
  r.graphs[0].node_slot_count = 2; r.graphs[0].null_node_count = 1;
  assert.equal(index(r).widgets[0].status, 'unknown');
  r = fixture(); r.capabilities.push('blueprint_pin_raw_facts_v1');
  const node = r.graphs[0].nodes[0], pin = node.pins[0];
  node.pin_slot_count = 2; node.null_pin_count = 1;
  Object.assign(pin, { is_trashed: false, owner_is_node: true, default_text_is_empty: true, default_object_is_null: true, raw_link_count: 1 });
  assert.equal(index(r).widgets[0].status, 'unknown');
});
test('enforces byte and atomic output budgets including raw links', () => {
  const r = fixture(); r.widgets[0].name = '按钮'; r.graphs[0].nodes[0].component_bound_event.component_property_name = '按钮';
  const raw = JSON.stringify(r); const bytes = Buffer.byteLength(raw);
  assert.throws(() => index(r, { maxInputBytes: bytes - 1 }), RangeError);
  assert.equal(index(r, { maxInputBytes: bytes }).widgets[0].status, 'observed_match');
  assert.equal(index(r, { maxWidgets: 0 }).widgets.length, 0);
  for (const opts of [{ maxNodes: 0 }, { maxEdges: 0 }]) {
    const result = index(r, opts); assert.equal(result.widgets[0].status, 'budget'); assert.equal(result.widgets[0].nodes, null); assert.equal(result.emitted_nodes, 0); assert.equal(result.emitted_edges, 0);
  }
});
test('rejects identity, malformed input and incompatible protocol', () => {
  const r = fixture();
  for (const opts of [{ build: 'unknown' }, { build: 'old' }, { project: 'other' }, { session: 'other' }, { maxNodes: -1 }, { receipt: {} }]) assert.throws(() => index(r, opts));
  assert.throws(() => index(r, { receipt: '{' }), SyntaxError);
  for (const patch of [{ build_id: 'old' }, { schema: 'bad' }, { status: 'error' }, { view: 'defaults' }, { scope: 'other' }, { capabilities: null }, { report_version: 'old' }]) assert.throws(() => index({ ...r, ...patch }));
});
