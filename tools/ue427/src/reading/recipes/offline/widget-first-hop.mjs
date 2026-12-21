import { defineOfflineRecipe } from './recipe.mjs';
import { OFFLINE_TRUST_LIMITATION } from '../../../offline-trust.mjs';
// Offline snapshot observations only; this module does not contact the Editor.
import { assertBudgets, readVerifiedBlueprintObservation } from '../../../blueprint/blueprint-observation-internal.mjs';
import { indexWidgetEventsFromObservation } from './widget-event-index-internal.mjs';
import { indexGraphLinksFromObservation } from './graph-link-index-internal.mjs';

const key = value => typeof value === 'string' ? value.replaceAll('-', '').toLowerCase() : '';
const nonempty = value => typeof value === 'string' && value.trim().length > 0;

function graphIndex(graphs, pathField, guidField, nodeGuidField) {
  const paths = new Map();
  for (const graph of graphs) {
    const byGuid = paths.get(graph[pathField]) ?? new Map();
    paths.set(graph[pathField], byGuid);
    const graphKey = key(graph[guidField]);
    const matches = byGuid.get(graphKey) ?? [];
    byGuid.set(graphKey, matches);
    const nodes = new Map();
    for (const node of graph.nodes) {
      const nodeKey = key(node[nodeGuidField]);
      const found = nodes.get(nodeKey) ?? [];
      found.push(node);
      nodes.set(nodeKey, found);
    }
    matches.push(nodes);
  }
  return paths;
}

/** Compose both indices over the same full receipt; budgets do not bound collection or parsing memory. */
export function indexWidgetFirstHop({ project, session, build, receipt, maxInputBytes, maxWidgets, maxGraphs, maxNodes, maxPins, maxLinks }) {
  const input = { project, session, build, receipt, maxInputBytes };
  // Budgets are checked in the documented order before receipt work so an
  // otherwise invalid call keeps reporting the same first failure.
  assertBudgets([maxInputBytes, maxWidgets, maxGraphs, maxNodes, maxPins, maxLinks]);
  // One parse and one protocol validation back both indices and the raw pin snapshot.
  const observation = readVerifiedBlueprintObservation(input);
  const events = indexWidgetEventsFromObservation(observation, { maxWidgets, maxNodes, maxEdges: maxLinks });
  const links = indexGraphLinksFromObservation(observation, { maxGraphs, maxNodes, maxPins, maxLinks });
  const raw = observation.receipt;
  // Even for empty pins, require the identities and slots needed to locate the
  // source uniquely across the whole snapshot; graph-link coverage alone is
  // only surfaced on individual links.
  const nodePaths = new Set();
  const coverage = Array.isArray(raw.graphs) && raw.graphs.every(g =>
    Array.isArray(g.nodes) && g.nodes.every(n => {
      if (!nonempty(n.path) || nodePaths.has(n.path)) return false;
      nodePaths.add(n.path);
      return true;
    }));
  const reasons = [...new Set([...events.reasons, ...links.reasons])];
  if (!coverage) reasons.push('node_path_coverage_unknown');
  const canResolve = coverage && links.complete && !events.reasons.some(reason => reason.startsWith('budget_'));
  const indexedGraphs = canResolve ? graphIndex(links.graphs, 'graph_path', 'graph_guid', 'node_guid') : null;
  const rawGraphs = canResolve ? graphIndex(raw.graphs, 'path', 'guid', 'guid') : null;
  const widgets = events.widgets.map(widget => {
    const result = { name: widget.name, path: widget.path, status: 'unknown', event: null, then_pin: null, first_hops: [] };
    if (!canResolve || widget.status !== 'observed_match' || widget.nodes?.length !== 1) return result;
    const event = widget.nodes[0];
    result.event = event;
    const graphs = indexedGraphs.get(event.graph_path)?.get(key(event.graph_guid)) ?? [];
    if (graphs.length !== 1) return result;
    const nodes = graphs[0].get(key(event.node_guid)) ?? [];
    const matchingRawGraphs = rawGraphs.get(event.graph_path)?.get(key(event.graph_guid)) ?? [];
    if (nodes.length !== 1 || matchingRawGraphs.length !== 1) return result;
    const rawNodes = matchingRawGraphs[0].get(key(event.node_guid)) ?? [];
    if (rawNodes.length !== 1) return result;
    const candidates = rawNodes[0].pins.filter(p => p.name === 'then' && p.direction === 'output' && p.category === 'exec');
    if (candidates.length !== 1) return result;
    const pin = candidates[0];
    const indexedPins = nodes[0].pins.filter(p => key(p.pin_id) === key(pin.id) && p.pin_name === 'then' && p.direction === 'output');
    if (indexedPins.length !== 1 || indexedPins[0].issues.length || indexedPins[0].links.length !== pin.raw_link_count) return result;
    result.then_pin = { id: pin.id, name: pin.name, direction: pin.direction, category: pin.category };
    if (indexedPins[0].links.some(link => link.status !== 'observed_reciprocal')) return result;
    result.first_hops = indexedPins[0].links;
    result.status = result.first_hops.length ? 'observed_reciprocal_first_hop' : 'observed_empty';
    return result;
  });
  const complete = widgets.every(w => w.status !== 'unknown') && events.complete && links.complete && coverage;
  if (widgets.some(w => w.status === 'unknown')) reasons.push('widget_first_hop_unknown');
  return { project: observation.project, session: observation.session, build: observation.build, asset: events.asset, widgets, unmatched_nodes: events.unmatched_nodes, complete, reasons: [...new Set(reasons)], limitations: [OFFLINE_TRUST_LIMITATION,
    'These are raw snapshot observations, not binding resolution, runtime clicks, execution, or schema validation.',
    'An unmatched widget or missing then pin does not establish that it has no handler.',
    'No budget bounds acquisition, parsing memory, or output size.',
  ] };
}

export const recipe = defineOfflineRecipe({
  id: 'analysis.widget.first-hop', view: 'full', operation: 'inspect', mode: 'single',
  budgetKeys: ["maxInputBytes","maxWidgets","maxNodes","maxEdges","maxGraphs","maxPins","maxLinks"],
  mapInput: ({ args, options, observations }) => ({ ...options, receipt: observations[0].text }),
  execute: indexWidgetFirstHop,
});
