// Private widget-event index over one already validated full receipt. Not a
// package export; public wrappers own identity, budget and receipt validation.
import { OFFLINE_TRUST_LIMITATION } from '../../../offline-trust.mjs';

const text = x => typeof x === 'string' && x.trim().length > 0;
const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const name = x => text(x) && x !== 'None';
const guid = x => typeof x === 'string' && /^(?:[0-9a-f]{32}|[0-9a-f]{8}(?:-[0-9a-f]{8}){3})$/i.test(x) && /[1-9a-f]/i.test(x);
const direction = x => x === 'input' || x === 'output';

/** Budgets bound emitted widgets, nodes, and raw links.
 * A widget and all its candidate nodes/links form one atomic output unit. */
export function indexWidgetEventsFromObservation({ project, session, build, receipt: r, input_bytes }, { maxWidgets, maxNodes, maxEdges }) {
  const reasons = new Set();
  if (!r.complete_for_scope) reasons.add('incomplete');
  const tree = r.umg_applicable === true && r.tree_available === true && Array.isArray(r.widgets);
  if (!tree) reasons.add(r.tree_available === false ? 'tree_unavailable' : 'unknown');
  if (!Array.isArray(r.graphs)) reasons.add('unknown');
  const slotsCoverage = r.capabilities.includes('blueprint_graph_node_slots_v1') && Array.isArray(r.graphs) && r.graphs.every(graph => object(graph) && Number.isSafeInteger(graph.node_slot_count) && Number.isSafeInteger(graph.null_node_count));
  if (!slotsCoverage) reasons.add('slots_coverage_unknown');
  const widgets = tree ? r.widgets : [];
  const byName = new Map(), byPath = new Map(); let unknownWidget = false;
  for (const w of widgets) {
    if (!object(w) || !name(w.name) || !text(w.path)) { reasons.add('unknown'); unknownWidget = true; continue; }
    const a = byName.get(w.name) ?? []; a.push(w); byName.set(w.name, a);
    byPath.set(w.path, (byPath.get(w.path) ?? 0) + 1);
  }
  const candidates = new Map(); let unknownEvent = !Array.isArray(r.graphs) || !r.complete_for_scope;
  for (const graph of Array.isArray(r.graphs) ? r.graphs : []) {
    if (!object(graph) || !Array.isArray(graph.nodes)) { reasons.add('unknown'); unknownEvent = true; continue; }
    if (graph.null_node_count !== undefined && graph.null_node_count !== 0) { reasons.add('unknown'); unknownEvent = true; }
    for (const node of graph.nodes) {
      if (!object(node)) { reasons.add('unknown'); unknownEvent = true; continue; }
      const event = node.component_bound_event;
      const knownNonBound = ['/Script/BlueprintGraph.K2Node_CallFunction', '/Script/BlueprintGraph.K2Node_Event', '/Script/BlueprintGraph.K2Node_ExecutionSequence'].includes(node.class);
      if (knownNonBound && Object.hasOwn(node, 'component_bound_event')) { reasons.add('unknown'); unknownEvent = true; continue; }
      if (!object(event) || !name(event.component_property_name)) {
        // These exact built-in classes are not component-bound events; arbitrary
        // classes may denote a component-bound-event subclass.
        if (!knownNonBound || Object.hasOwn(node, 'component_bound_event')) { reasons.add('unknown'); unknownEvent = true; }
        continue;
      }
      const pins = Array.isArray(node.pins) ? node.pins.map(p => object(p) ? {
        name: p.name ?? null, id: p.id ?? null, direction: p.direction ?? null,
        links: Array.isArray(p.links) ? p.links : null,
        link_identities: Array.isArray(p.link_identities) ? p.link_identities : null,
      } : null) : null;
      const validPins = pins !== null && pins.every(p => p && name(p.name) && guid(p.id) && direction(p.direction) && Array.isArray(p.links) && p.links.every(text) && Array.isArray(p.link_identities) && p.links.length === p.link_identities.length && p.link_identities.every(i => object(i) && guid(i.node_guid) && guid(i.pin_id) && name(i.pin_name) && direction(i.direction)));
      const valid = text(graph.path) && guid(graph.guid) && guid(node.guid) && name(event.delegate_property_name) && text(event.delegate_owner_class) && name(event.custom_function_name) && validPins && (node.null_pin_count === undefined || node.null_pin_count === 0);
      if (!valid) reasons.add('unknown');
      const entry = { graph_path: graph.path ?? null, graph_guid: graph.guid ?? null, node_path: node.path ?? null, node_guid: node.guid ?? null, component_bound_event: event, pins, identity_complete: valid };
      const edges = pins?.reduce((n, p) => n + Math.max(p?.link_identities?.length ?? 0, p?.links?.length ?? 0), 0) ?? 0;
      const value = { entry, edges };
      const a = candidates.get(event.component_property_name) ?? []; a.push(value); candidates.set(event.component_property_name, a);
    }
  }
  let nodeCount = 0, edgeCount = 0; const result = []; const unmatched = [];
  const take = values => {
    const edges = values.reduce((n, v) => n + v.edges, 0);
    if (nodeCount + values.length > maxNodes || edgeCount + edges > maxEdges) {
      if (nodeCount + values.length > maxNodes) reasons.add('budget_nodes');
      if (edgeCount + edges > maxEdges) reasons.add('budget_edges');
      return false;
    }
    nodeCount += values.length; edgeCount += edges; return true;
  };
  for (const w of widgets) {
    if (result.length >= maxWidgets) { reasons.add('budget_widgets'); break; }
    if (!object(w) || !name(w.name) || !text(w.path)) {
      result.push({ name: object(w) ? w.name ?? null : null, path: object(w) ? w.path ?? null : null, status: 'unknown', nodes: null });
      continue;
    }
    const found = candidates.get(w.name) ?? [];
    const ambiguous = byName.get(w.name).length !== 1 || byPath.get(w.path) !== 1 || found.length > 1;
    const status = ambiguous ? 'ambiguous' : unknownEvent || unknownWidget ? 'unknown' : !found.length ? (slotsCoverage ? 'unmatched' : 'unknown') : found[0].entry.identity_complete ? 'observed_match' : 'unknown';
    if (status !== 'observed_match') reasons.add(status);
    if (!take(found)) { result.push({ name: w.name, path: w.path, status: 'budget', nodes: null }); continue; }
    result.push({ name: w.name, path: w.path, status, nodes: found.map(v => v.entry) });
  }
  for (const [name, values] of candidates) if (!byName.has(name)) for (const v of values) {
    if (!take([v])) continue;
    const status = !tree ? (r.tree_available === false ? 'tree_unavailable' : 'unknown') : unknownWidget || !r.complete_for_scope ? 'unknown' : 'unmatched';
    unmatched.push({ status, node: v.entry });
    reasons.add(status);
  }
  return { project, session, build, asset: r.asset, complete: reasons.size === 0, reasons: [...reasons], widgets: result, unmatched_nodes: unmatched, input_bytes, emitted_nodes: nodeCount, emitted_edges: edgeCount, limitations: [OFFLINE_TRUST_LIMITATION,
    'Exact case-sensitive name equality is an observation, not binding resolution, runtime behavior, execution order, or proof of no binding or event.',
    'There is no dedicated component-bound-event reporting capability; absent fields and unmatched entries do not prove absence. Missing graph node slot coverage, incomplete receipts and unavailable trees cannot establish coverage.',
    'Pin and link identities are unverified raw graph snapshots: targets, reciprocity and graph connectivity are not checked. Delegate owner class is raw and class inheritance is not validated. Duplicate names or widget paths are ambiguous; no runtime semantics are inferred.',
    'Budgets apply to UTF-8 input text and emitted widgets, nodes, and raw link identities; they do not bound input collection, JSON.parse heap use, nesting, or upstream UE queries.',
  ] };
}
