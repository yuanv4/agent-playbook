import test from 'node:test';
import assert from 'node:assert/strict';
import { indexWidgetFirstHop } from '../../tools/ue427/src/reading/recipes/offline/widget-first-hop.mjs';
import { indexWidgetEvents } from '../../tools/ue427/src/reading/recipes/offline/widget-event-index.mjs';
import { indexGraphLinks } from '../../tools/ue427/src/reading/recipes/offline/graph-link-index.mjs';
import { BUILD_ID, BLUEPRINT_GRAPH_NODE_SLOTS_CAPABILITY as NS, BLUEPRINT_PIN_RAW_FACTS_CAPABILITY as PS } from '../../tools/ue427/src/contract/wire.mjs';
import { full } from '../fixtures/receipts.mjs';

const id = n => String(n).repeat(32);
const identity = (n, p, name, direction) => ({ node_guid: id(n), pin_id: id(p), pin_name: name, direction });
function fixture(linked = true) {
  const r = structuredClone(full);
  r.capabilities.push(NS, PS);
  r.umg_applicable = true; r.tree_available = true;
  r.widgets = [{ name: 'Button', path: '/Widget.Button' }];
  const pin = (n, name, direction, target, raw) => ({ id: id(n), name, direction, category: 'exec', links: target ? [raw] : [], link_identities: target ? [target] : [], raw_link_count: target ? 1 : 0, is_trashed: false, owner_is_node: true, default_text_is_empty: true, default_object_is_null: true });
  const source = { path: '/Graph.Event', guid: id(2), class: '/Script/BlueprintGraph.K2Node_ComponentBoundEvent', component_bound_event: { component_property_name: 'Button', delegate_property_name: 'OnClicked', delegate_owner_class: '/Script/UMG.Button', custom_function_name: 'BndEvt__Button' }, pins: [pin(3, 'then', 'output', linked && identity(4, 5, 'execute', 'input'), '/Graph.Call:execute')], pin_slot_count: 1, null_pin_count: 0 };
  const target = { path: '/Graph.Call', guid: id(4), class: '/Script/BlueprintGraph.K2Node_CallFunction', pins: [pin(5, 'execute', 'input', linked && identity(2, 3, 'then', 'output'), '/Graph.Event:then')], pin_slot_count: 1, null_pin_count: 0 };
  r.graphs = [{ path: '/Graph', guid: id(1), nodes: [source, target], node_slot_count: 2, null_node_count: 0 }];
  r.graph_count = 1; r.node_count = 2; r.pin_count = 2;
  return r;
}
function run(r, options = {}) { return indexWidgetFirstHop({ project: r.project, session: r.session, build: BUILD_ID, receipt: JSON.stringify(r), maxInputBytes: 100000, maxWidgets: 100, maxGraphs: 100, maxNodes: 100, maxPins: 100, maxLinks: 100, ...options }); }
const status = r => run(r).widgets[0].status;

test('reports reciprocal first hop with exact identities and no runtime claim', () => {
  const out = run(fixture());
  assert.equal(out.widgets[0].status, 'observed_reciprocal_first_hop');
  assert.equal(out.widgets[0].then_pin.id, id(3));
  assert.equal(out.widgets[0].first_hops[0].target.node_guid, id(4));
  assert.match(out.limitations.join(' '), /not binding resolution, runtime clicks/);
});
test('observes only an explicitly empty then output', () => {
  assert.equal(status(fixture(false)), 'observed_empty');
  for (const mutate of [p => p.name = 'other', p => p.direction = 'input', p => p.category = 'float', p => delete p.category]) {
    const r = fixture(false); mutate(r.graphs[0].nodes[0].pins[0]); assert.equal(status(r), 'unknown');
  }
  let r = fixture(false); r.graphs[0].nodes[0].component_bound_event.component_property_name = 'Other';
  assert.equal(status(r), 'unknown');
  r = fixture(false);
  const node = r.graphs[0].nodes[0];
  node.pins.push({ ...node.pins[0], id: id(6) });
  node.pin_slot_count++; r.pin_count++;
  assert.equal(status(r), 'unknown');
});
test('ambiguous, incomplete, single-sided and inconsistent facts are unknown', () => {
  const variants = [
    r => { r.widgets.push({ ...r.widgets[0] }); },
    r => { r.complete_for_scope = false; },
    r => { const p = r.graphs[0].nodes[1].pins[0]; p.links = []; p.link_identities = []; p.raw_link_count = 0; },
    r => { r.graphs[0].nodes[0].pins[0].links[0] = '/Graph.Other:execute'; },
    r => { r.graphs[0].nodes[0].pins[0].is_trashed = true; },
    r => { r.graphs[0].nodes[0].pins[0].owner_is_node = false; },
    r => { r.graphs[0].nodes[0].guid = '0'.repeat(32); },
    r => { r.graphs[0].nodes[1].guid = r.graphs[0].nodes[0].guid; },
    r => { r.graphs[0].nodes[0].pins.push({ ...r.graphs[0].nodes[0].pins[0] }); r.graphs[0].nodes[0].pin_slot_count++; r.pin_count++; },
    r => { r.graphs[0].null_node_count++; r.graphs[0].node_slot_count++; },
    r => { r.graphs[0].nodes[0].null_pin_count++; r.graphs[0].nodes[0].pin_slot_count++; },
  ];
  for (const mutate of variants) { const r = fixture(); mutate(r); assert.equal(status(r), 'unknown'); }
});
test('positive null slot counts cannot establish an empty first hop', () => {
  for (const mutate of [
    r => { r.graphs[0].null_node_count++; r.graphs[0].node_slot_count++; },
    r => { r.graphs[0].nodes[0].null_pin_count++; r.graphs[0].nodes[0].pin_slot_count++; },
  ]) {
    const r = fixture(false); mutate(r);
    const out = run(r);
    assert.equal(out.complete, false);
    assert.equal(out.widgets[0].status, 'unknown');
  }
});
test('missing capability and truncated output cannot establish emptiness', () => {
  for (const capability of [NS, PS]) {
    const r = fixture(false); r.capabilities = r.capabilities.filter(x => x !== capability);
    for (const g of r.graphs) { if (capability === NS) { delete g.node_slot_count; delete g.null_node_count; } for (const n of g.nodes) if (capability === PS) { delete n.pin_slot_count; delete n.null_pin_count; for (const p of n.pins) for (const k of ['raw_link_count', 'owner_is_node', 'is_trashed', 'default_text_is_empty', 'default_object_is_null']) delete p[k]; } }
    const out = run(r);
    assert.equal(out.complete, false);
    assert.equal(out.widgets[0].status, 'unknown');
  }
  for (const options of [{ maxGraphs: 0 }, { maxNodes: 0 }, { maxPins: 0 }, { maxLinks: 0 }]) {
    const out = run(fixture(), options);
    assert.equal(out.complete, false);
    assert.equal(out.widgets[0].status, 'unknown');
  }
  assert.equal(run(fixture(), { maxWidgets: 0 }).complete, false);
  assert.throws(() => run(fixture(), { maxInputBytes: 1 }), RangeError);
});
test('multiple events retain local matching and ambiguity', () => {
  const r = fixture(false);
  const original = r.graphs[0].nodes[0];
  const event = (name, guid, path) => ({ ...structuredClone(original), guid, path, component_bound_event: { ...original.component_bound_event, component_property_name: name } });
  r.widgets.push({ name: 'Second', path: '/Widget.Second' }, { name: 'Duplicate', path: '/Widget.Duplicate' }, { name: 'Missing', path: '/Widget.Missing' });
  r.graphs[0].nodes.push(event('Second', id(6), '/Graph.Second'), event('Duplicate', id(7), '/Graph.Duplicate1'), event('Duplicate', id(8), '/Graph.Duplicate2'));
  r.graphs[0].node_slot_count = r.graphs[0].nodes.length;
  r.node_count = r.graphs[0].nodes.length;
  r.pin_count = r.node_count;
  const out = run(r);
  assert.deepEqual(out.widgets.map(w => w.status), ['observed_empty', 'observed_empty', 'unknown', 'unknown']);
  assert.equal(out.widgets[1].event.node_guid, id(6));
  assert.equal(out.widgets[2].event, null);
  assert.equal(out.complete, false);
});

test('events resolve in their own graph, not a same-guid node elsewhere', () => {
  const r = fixture(false);
  const second = structuredClone(r.graphs[0]);
  second.path = '/SecondGraph'; second.guid = 'a'.repeat(32);
  second.nodes[0].path = '/SecondGraph.Event';
  second.nodes[0].component_bound_event.component_property_name = 'Second';
  second.nodes[1].path = '/SecondGraph.Call';
  r.widgets.push({ name: 'Second', path: '/Widget.Second' });
  r.graphs.push(second); r.graph_count++; r.node_count += 2; r.pin_count += 2;
  const out = run(r);
  assert.deepEqual(out.widgets.map(w => w.status), ['observed_empty', 'observed_empty']);
  assert.equal(out.widgets[0].event.graph_path, '/Graph');
  assert.equal(out.widgets[1].event.graph_path, '/SecondGraph');
  assert.equal(out.complete, true);
});

test('duplicate graph and node identities never overwrite ambiguity', () => {
  for (const mutate of [
    r => { const g = structuredClone(r.graphs[0]); g.nodes.forEach(n => n.path += '.copy'); r.graphs.push(g); r.graph_count++; r.node_count += g.nodes.length; r.pin_count += g.nodes.length; },
    r => { const n = structuredClone(r.graphs[0].nodes[0]); n.path += '.copy'; n.component_bound_event.component_property_name = 'Other'; r.graphs[0].nodes.push(n); r.graphs[0].node_slot_count++; r.node_count++; r.pin_count++; },
    r => { r.graphs[0].guid = 'a'.repeat(32); const g = structuredClone(r.graphs[0]); g.guid = 'AAAAAAAA-AAAAAAAA-AAAAAAAA-AAAAAAAA'; g.nodes.forEach(n => n.path += '.copy'); r.graphs.push(g); r.graph_count++; r.node_count += g.nodes.length; r.pin_count += g.nodes.length; },
    r => { r.graphs[0].nodes[0].guid = 'b'.repeat(32); const n = structuredClone(r.graphs[0].nodes[0]); n.guid = 'BBBBBBBB-BBBBBBBB-BBBBBBBB-BBBBBBBB'; n.path += '.copy'; n.component_bound_event.component_property_name = 'Other'; r.graphs[0].nodes.push(n); r.graphs[0].node_slot_count++; r.node_count++; r.pin_count++; },
  ]) {
    const r = fixture(false); mutate(r);
    const out = run(r);
    assert.equal(out.widgets[0].status, 'unknown');
    assert.equal(out.complete, false);
  }
});

test('large synthetic graph resolves each widget by its own identity', () => {
  const r = fixture(false);
  const template = r.graphs[0].nodes[0];
  const hex = n => n.toString(16).padStart(32, '0');
  const count = 400;
  r.widgets = [];
  r.graphs[0].nodes = [];
  for (let i = 0; i < count; i++) {
    const name = `Button${i}`;
    const node = structuredClone(template);
    node.path = `/Graph.Event${i}`;
    node.guid = hex(i + 100);
    node.pins[0].id = hex(i + 1000);
    node.component_bound_event.component_property_name = name;
    r.widgets.push({ name, path: `/Widget.${name}` });
    r.graphs[0].nodes.push(node);
  }
  r.graphs[0].node_slot_count = count;
  r.node_count = count; r.pin_count = count;
  const out = run(r, { maxInputBytes: 2000000, maxWidgets: count, maxNodes: count, maxPins: count });
  assert.equal(out.complete, true);
  assert.equal(out.widgets.length, count);
  for (let i = 0; i < count; i++) {
    assert.equal(out.widgets[i].status, 'observed_empty');
    assert.equal(out.widgets[i].event.node_guid, hex(i + 100));
    assert.equal(out.widgets[i].then_pin.id, hex(i + 1000));
  }
});

test('rejects invalid identity, protocol and budget inputs', () => {
  for (const opt of [{ session: 'other' }, { build: 'old' }, { receipt: '{' }, { maxNodes: -1 }]) assert.throws(() => run(fixture(), opt));
});

test('public indices read each supplied option once', () => {
  const r = fixture();
  const values = { project: r.project, session: r.session, build: BUILD_ID, receipt: JSON.stringify(r), maxInputBytes: 100000, maxWidgets: 100, maxGraphs: 100, maxNodes: 100, maxPins: 100, maxLinks: 100, maxEdges: 100 };
  for (const index of [indexWidgetFirstHop, indexWidgetEvents, indexGraphLinks]) {
    const reads = new Map();
    const input = Object.fromEntries(Object.entries(values).map(([key, value]) => [key, value]));
    for (const [key, value] of Object.entries(values)) Object.defineProperty(input, key, { get() { reads.set(key, (reads.get(key) ?? 0) + 1); return value; } });
    index(input);
    for (const [key, count] of reads) assert.equal(count, 1, `${key} read once`);
  }
});

test('pins the composed public widget output for linked and empty then pins', () => {
  const component_bound_event = { component_property_name: 'Button', delegate_property_name: 'OnClicked', delegate_owner_class: '/Script/UMG.Button', custom_function_name: 'BndEvt__Button' };
  const linked = run(fixture()), empty = run(fixture(false));
  assert.deepEqual(linked.widgets, [{
    name: 'Button', path: '/Widget.Button', status: 'observed_reciprocal_first_hop',
    event: {
      graph_path: '/Graph', graph_guid: id(1), node_path: '/Graph.Event', node_guid: id(2),
      component_bound_event,
      pins: [{ name: 'then', id: id(3), direction: 'output', links: ['/Graph.Call:execute'], link_identities: [{ node_guid: id(4), pin_id: id(5), pin_name: 'execute', direction: 'input' }] }],
      identity_complete: true,
    },
    then_pin: { id: id(3), name: 'then', direction: 'output', category: 'exec' },
    first_hops: [{
      source: { graph_path: '/Graph', graph_guid: id(1), node_guid: id(2), pin_id: id(3), pin_name: 'then', direction: 'output' },
      raw_link: '/Graph.Call:execute',
      target: { node_guid: id(4), pin_id: id(5), pin_name: 'execute', direction: 'input' },
      status: 'observed_reciprocal', issues: [],
    }],
  }]);
  assert.deepEqual(empty.widgets, [{
    name: 'Button', path: '/Widget.Button', status: 'observed_empty',
    event: {
      graph_path: '/Graph', graph_guid: id(1), node_path: '/Graph.Event', node_guid: id(2),
      component_bound_event,
      pins: [{ name: 'then', id: id(3), direction: 'output', links: [], link_identities: [] }],
      identity_complete: true,
    },
    then_pin: { id: id(3), name: 'then', direction: 'output', category: 'exec' },
    first_hops: [],
  }]);
  for (const out of [linked, empty]) { assert.equal(out.complete, true); assert.deepEqual(out.reasons, []); }
});

test('unknown first hops merge both index reasons and keep the pin unset', () => {
  // The event matches but its target pin never links back: the graph index owns
  // the negative conclusion, so the first hop stays unknown.
  let r = fixture();
  const back = r.graphs[0].nodes[1].pins[0];
  back.links = []; back.link_identities = []; back.raw_link_count = 0;
  let out = run(r);
  assert.equal(out.complete, false);
  assert.equal(out.widgets[0].status, 'unknown');
  assert.equal(out.widgets[0].then_pin, null);
  assert.deepEqual(out.widgets[0].first_hops, []);
  assert.ok(out.reasons.includes('single_sided'));
  assert.ok(out.reasons.includes('widget_first_hop_unknown'));

  // Duplicate node paths across graphs defeat whole-snapshot coverage even
  // when the widget's own then pin is explicitly empty.
  r = fixture(false);
  const copy = structuredClone(r.graphs[0]);
  copy.path = '/Graph2'; copy.guid = 'a'.repeat(32);
  copy.nodes.forEach(n => { if (n.component_bound_event) n.component_bound_event.component_property_name = 'Other'; });
  r.graphs.push(copy); r.graph_count++; r.node_count += copy.nodes.length; r.pin_count += copy.nodes.length;
  out = run(r);
  assert.equal(out.complete, false);
  assert.ok(out.reasons.includes('node_path_coverage_unknown'));
  assert.equal(out.widgets[0].status, 'unknown');

  // Graph-index output budgets suppress first-hop resolution.
  out = run(fixture(), { maxLinks: 0 });
  assert.equal(out.complete, false);
  assert.ok(out.reasons.includes('budget_links'));
  assert.equal(out.widgets[0].status, 'unknown');
});
