import { readVerifiedBlueprintObservation } from './blueprint/blueprint-observation-internal.mjs';
import { indexGraphLinksFromObservation } from './reading/recipes/offline/graph-link-index-internal.mjs';
import { receiptQueryArguments, RECEIPT_QUERY_LIMITS, receiptFact, finishReceiptQuery } from './receipt-query-internal.mjs';

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const array = value => Array.isArray(value) ? value : [];
const pinKey = value => typeof value === 'string' && /^(?:[0-9a-f]{32}|[0-9a-f]{8}(?:-[0-9a-f]{8}){3})$/i.test(value) ? value.replaceAll('-', '').toLowerCase() : value;
const INDEX_LIMITS = Object.freeze({ maxGraphs: 256, maxNodes: 4096, maxPins: 16384, maxLinks: 32768 });
const fields = {
  graph: ['name', 'path', 'guid', 'schema', 'node_slot_count', 'null_node_count'],
  node: ['name', 'path', 'guid', 'class', 'position_x', 'position_y', 'pin_slot_count', 'null_pin_count', 'node_comment'],
  pin: ['id', 'name', 'direction', 'category', 'subcategory', 'subcategory_object', 'default_value', 'default_object', 'default_text', 'links', 'link_identities'],
};

export function queryGraphReceipt(input, receipt) {
  const args = receiptQueryArguments(input);
  if (args.domain !== 'graph') throw new TypeError('graph query requires graph domain');
  const observation = readVerifiedBlueprintObservation({ ...args, receipt, maxInputBytes: RECEIPT_QUERY_LIMITS.maxInputBytes });
  const report = observation.receipt;
  if (report.request_id !== args.requestId) throw new TypeError('receipt request identity mismatch');
  const index = indexGraphLinksFromObservation(observation, INDEX_LIMITS);
  const reasons = [...index.reasons];
  const graphs = array(report.graphs);
  let matches = graphs.filter(graph => object(graph) && graph.path === args.graphPath);
  let kind = 'graph';
  let graph, node, indexed;
  if (matches.length === 1) {
    graph = matches[0];
    indexed = index.graphs[graphs.indexOf(graph)];
    if (args.nodePath !== undefined) {
      kind = 'node';
      matches = array(graph.nodes).filter(item => object(item) && item.path === args.nodePath);
      if (matches.length === 1) {
        node = matches[0];
        indexed = indexed?.nodes[array(graph.nodes).indexOf(node)];
        if (args.pinId !== undefined) {
          kind = 'pin';
          matches = array(node.pins).filter(pin => object(pin) && pinKey(pin.id) === pinKey(args.pinId));
          if (matches.length === 1) indexed = indexed?.pins[array(node.pins).indexOf(matches[0])];
        }
      }
    }
  }
  const status = matches.length === 0 ? 'unmatched' : matches.length === 1 ? 'found' : 'ambiguous';
  if (status !== 'found') reasons.push(`${kind}_${status}`);
  const selectedFacts = {};
  let adjacent = { state: 'unavailable', reason: status };
  if (status === 'found') {
    const selected = matches[0];
    const keys = new Set([...fields[kind], ...Object.keys(selected).filter(key => !['nodes', 'pins'].includes(key) && !key.endsWith('_omitted'))]);
    for (const key of Object.keys(selected).filter(key => key.endsWith('_omitted'))) keys.add(key.slice(0, -8));
    for (const key of keys) Object.defineProperty(selectedFacts, key, { value: receiptFact(selected, key), enumerable: true, writable: true, configurable: true });
    if (indexed === undefined) reasons.push('selection_outside_index_budget');
    adjacent = {
      graph: { path: graph.path, guid: graph.guid },
      ...(node ? { node: { path: node.path, guid: node.guid } } : {}),
      ...(kind === 'graph' ? { nodes: array(graph.nodes).map(item => object(item) ? { path: item.path, guid: item.guid, name: item.name } : null) } : {}),
      ...(kind === 'node' ? { pins: array(node.pins).map(pin => object(pin) ? { id: pin.id, name: pin.name, direction: pin.direction } : null) } : {}),
      topology: indexed ?? { state: 'omitted', reason: 'index_budget' },
    };
  }
  return finishReceiptQuery(args, report, {
    status,
    coverage: { complete: false, topologyComplete: index.complete, reasons, indexLimits: INDEX_LIMITS },
    selectedFacts,
    adjacent,
  }, [...index.limitations.slice(1),
    'Graph and node paths are exact, case-sensitive selectors. Pin IDs accept equivalent GUID casing and hyphenation; duplicate identities are ambiguous.',
    'Found means a selected receipt record, not a validated edit target. Topology conclusions retain the original whole-receipt index scope and limits; unmatched does not prove absence from the asset.',
    'Stored graph facts are not execution, schema validity, freshness or authorization. Input and output budgets do not bound parsing heap or prior UE acquisition.',
  ]);
}
