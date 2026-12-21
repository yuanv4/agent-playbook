import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { queryGraphReceipt } from '../../tools/ue427/src/graph-receipt-query.mjs';
import { receiptQueryArguments, RECEIPT_QUERY_LIMITS } from '../../tools/ue427/src/receipt-query-internal.mjs';
import { BUILD_ID, HISTORICAL_BUILD_ID, BLUEPRINT_GRAPH_NODE_SLOTS_CAPABILITY as NS, BLUEPRINT_PIN_RAW_FACTS_CAPABILITY as PS, BLUEPRINT_NODE_COMMENT_CAPABILITY as NC } from '../../tools/ue427/src/contract/wire.mjs';
import { full } from '../fixtures/receipts.mjs';

const id = n => String(n).repeat(32);
function fixture() {
  const report = structuredClone(full);
  report.capabilities.push(NS, PS);
  const pin = (i, name, direction, target, raw) => ({ id: id(i), name, direction, category: 'exec', subcategory: '', links: [raw], link_identities: [target], raw_link_count: 1, is_trashed: false, owner_is_node: true, default_text_is_empty: true, default_object_is_null: true });
  const node = (i, nodePath, p) => ({ guid: id(i), path: nodePath, position_x: 0, position_y: 16, pins: [p], pin_slot_count: 1, null_pin_count: 0 });
  const identity = (n, p, name, direction) => ({ node_guid: id(n), pin_id: id(p), pin_name: name, direction });
  report.graphs = [{ path: '/G1', guid: id(1), node_slot_count: 2, null_node_count: 0, nodes: [
    node(2, '/G1.A', pin(3, 'Out', 'output', identity(4, 5, 'In', 'input'), '/G1.B:In')),
    node(4, '/G1.B', pin(5, 'In', 'input', identity(2, 3, 'Out', 'output'), '/G1.A:Out')),
  ] }];
  return report;
}
function wire(report) {
  report.graph_count = report.graphs.length;
  report.node_count = report.graphs.reduce((sum, graph) => sum + graph.nodes.length, 0);
  report.pin_count = report.graphs.reduce((sum, graph) => sum + graph.nodes.reduce((count, node) => count + node.pins.length, 0), 0);
  return JSON.stringify(report);
}
const args = { domain: 'graph', project: full.project, asset: full.asset, session: full.session, build: BUILD_ID, requestId: full.request_id, receiptPath: path.resolve('graph-receipt.json'), graphPath: '/G1' };
const query = (report = fixture(), options = {}) => queryGraphReceipt({ ...args, ...options }, wire(report));

test('graph, node and pin selectors preserve raw facts and indexed topology', () => {
  assert.equal(query().status, 'found');
  assert.equal(query().adjacent.nodes[0].path, '/G1.A');
  const node = query(fixture(), { nodePath: '/G1.A' });
  assert.deepEqual(node.selectedFacts.position_x, { state: 'present', value: 0 });
  assert.equal(node.adjacent.pins[0].id, id(3));
  const result = query(fixture(), { nodePath: '/G1.A', pinId: id(3) });
  assert.equal(result.adjacent.topology.links[0].status, 'observed_reciprocal');
  assert.equal(result.adjacent.topology.links[0].raw_link, '/G1.B:In');
  assert.deepEqual(result.selectedFacts.category, { state: 'present', value: 'exec' });
  assert.deepEqual(result.selectedFacts.subcategory, { state: 'present', value: '' });
  assert.equal(Object.hasOwn(result.selectedFacts, 'type'), false);
  assert.equal(Object.hasOwn(node.selectedFacts, 'comment'), false);
  assert.deepEqual(node.selectedFacts.node_comment, { state: 'missing' });
  assert.equal(result.coverage.topologyComplete, true);
  assert.equal(result.coverage.complete, false);
  assert.equal(result.receiptRef.requestId, args.requestId);
  assert.equal(result.identity.asset, args.asset);
});

test('missing and ambiguous selections do not invent facts or choose a duplicate', () => {
  for (const selection of [{ graphPath: '/g1' }, { nodePath: '/g1.a' }, { nodePath: '/G1.A', pinId: id(9) }]) {
    const result = query(fixture(), selection);
    assert.equal(result.status, 'unmatched');
    assert.deepEqual(result.selectedFacts, {});
  }
  let report = fixture(); report.graphs.push(structuredClone(report.graphs[0]));
  assert.equal(query(report).status, 'ambiguous');
  report = fixture(); report.graphs[0].nodes.push(structuredClone(report.graphs[0].nodes[0])); report.graphs[0].node_slot_count++;
  assert.deepEqual(query(report, { nodePath: '/G1.A' }).selectedFacts, {});
  report = fixture(); const node = report.graphs[0].nodes[0];
  node.pins.push({ ...node.pins[0], id: '33333333-33333333-33333333-33333333' }); node.pin_slot_count++;
  assert.equal(query(report, { nodePath: '/G1.A', pinId: id(3) }).status, 'ambiguous');
});

test('missing, omitted, null, false and empty fields remain distinct', () => {
  const report = fixture();
  Object.assign(report.graphs[0].nodes[0], { node_comment_omitted: 'not_observed', custom_null: null, custom_false: false, custom_empty: '' });
  const facts = query(report, { nodePath: '/G1.A' }).selectedFacts;
  assert.deepEqual(facts.node_comment, { state: 'omitted', reason: 'not_observed' });
  assert.deepEqual(facts.name, { state: 'missing' });
  for (const [key, value] of [['custom_null', null], ['custom_false', false], ['custom_empty', '']]) assert.deepEqual(facts[key], { state: 'present', value });
});

test('incomplete snapshots retain unknown links and historical build constraints', () => {
  const report = fixture(); report.complete_for_scope = false;
  const result = query(report, { nodePath: '/G1.A', pinId: id(3) });
  assert.equal(result.adjacent.topology.links[0].status, 'unknown');
  assert.ok(result.coverage.reasons.includes('incomplete'));
  assert.equal(result.coverage.topologyComplete, false);
  const historical = fixture(); historical.build_id = HISTORICAL_BUILD_ID;
  assert.equal(query(historical, { build: HISTORICAL_BUILD_ID }).status, 'found');
  assert.throws(() => query(historical), /identity|build/);
});

test('a selected graph beyond the index budget retains raw facts but no invented topology', () => {
  const report = fixture();
  report.graphs = Array.from({ length: 257 }, (_, i) => ({ path: `/Graph${i}`, guid: (i + 1).toString(16).padStart(32, '0'), nodes: [], node_slot_count: 0, null_node_count: 0 }));
  const result = query(report, { graphPath: '/Graph256' });
  assert.equal(result.status, 'found');
  assert.equal(result.selectedFacts.path.value, '/Graph256');
  assert.equal(result.coverage.topologyComplete, false);
  assert.ok(result.coverage.reasons.includes('selection_outside_index_budget'));
  assert.deepEqual(result.adjacent.topology, { state: 'omitted', reason: 'index_budget' });
});

test('all explicit identities and selector dependencies are checked', () => {
  for (const key of ['project', 'asset', 'session', 'build', 'requestId']) assert.throws(() => query(fixture(), { [key]: 'wrong' }));
  for (const options of [{ graphPath: '' }, { pinId: id(3) }, { propertyName: 'Foo' }, { receiptPath: 'relative.json' }, { maxOutputBytes: 4095 }, { extra: true }]) assert.throws(() => query(fixture(), options));
  assert.throws(() => receiptQueryArguments({ ...args, domain: 'world' }));
});

test('UTF-8 budgets omit selected values without mutating source evidence', () => {
  const report = fixture();
  report.capabilities.push(NC);
  for (const node of report.graphs[0].nodes) node.node_comment = '';
  report.graphs[0].nodes[0].node_comment = '文字'.repeat(10000);
  const result = query(report, { nodePath: '/G1.A', maxOutputBytes: 4096 });
  assert.ok(Buffer.byteLength(JSON.stringify(result), 'utf8') <= 4096);
  assert.deepEqual(result.selectedFacts.node_comment, { state: 'omitted', reason: 'output_budget' });
  assert.ok(result.coverage.reasons.includes('output_budget'));
  assert.equal(result.identity.requestId, args.requestId);
  assert.equal(report.graphs[0].nodes[0].node_comment.length, 20000);
  assert.throws(() => queryGraphReceipt(args, ' '.repeat(RECEIPT_QUERY_LIMITS.maxInputBytes + 1)), RangeError);
  const oversized = fixture(); oversized.session = '字'.repeat(5000);
  assert.throws(() => query(oversized, { session: oversized.session, maxOutputBytes: 4096 }), RangeError);
});
