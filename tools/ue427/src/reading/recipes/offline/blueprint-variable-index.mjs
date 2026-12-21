import { defineOfflineRecipe } from './recipe.mjs';
import { OFFLINE_TRUST_LIMITATION } from '../../../offline-trust.mjs';
// Offline observations from one full Blueprint receipt; no UE or filesystem calls.
import { readVerifiedBlueprintObservation } from '../../../blueprint/blueprint-observation-internal.mjs';
import { BLUEPRINT_GRAPH_NODE_SLOTS_CAPABILITY } from '../../../contract/wire.mjs';

const obj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const text = x => typeof x === 'string' && x.trim().length > 0;
const name = x => text(x) && x !== 'None';
const key = x => typeof x === 'string' && /^(?:[0-9a-f]{32}|[0-9a-f]{8}(?:-[0-9a-f]{8}){3})$/i.test(x) && /[1-9a-f]/i.test(x) ? x.replaceAll('-', '').toLowerCase() : null;
const counts = xs => { const m = new Map(); for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1); return m; };

/** Bounds input UTF-8 bytes and emitted declarations/graph nodes, not JSON parse heap or UE collection. */
export function indexBlueprintVariables({ project, session, build, asset, receipt, maxInputBytes, maxVariables, maxNodes }) {
  const { receipt: r, input_bytes } = readVerifiedBlueprintObservation(
    { project, session, build, asset, receipt, maxInputBytes, maxVariables, maxNodes }, ['maxVariables', 'maxNodes']);
  const reasons = new Set();
  const variables = Array.isArray(r.authored_variables) ? r.authored_variables : [];
  const graphs = Array.isArray(r.graphs) ? r.graphs : [];
  const validVariables = Array.isArray(r.authored_variables) && variables.every(v => obj(v) && name(v.name) && key(v.guid));
  const nonAsciiNames = variables.some(v => obj(v) && typeof v.name === 'string' && /[^\x00-\x7f]/.test(v.name));
  const names = variables.map(v => obj(v) && name(v.name) && !/[^\x00-\x7f]/.test(v.name) ? v.name.toLowerCase() : null);
  const guids = variables.map(v => obj(v) ? key(v.guid) : null);
  const nameCounts = counts(names), guidCounts = counts(guids);
  const graphPaths = counts(graphs.map(g => obj(g) ? g.path : null));
  const graphGuids = counts(graphs.map(g => obj(g) ? key(g.guid) : null));
  const variablesByGuid = new Map();
  for (const v of variables) if (obj(v) && key(v.guid)) variablesByGuid.set(key(v.guid), v);
  const duplicateVariables = names.some(n => n !== null && nameCounts.get(n) > 1) || guids.some(g => g !== null && guidCounts.get(g) > 1);
  const nodes = [];
  let validGraphs = Array.isArray(r.graphs) && r.capabilities.includes(BLUEPRINT_GRAPH_NODE_SLOTS_CAPABILITY);
  for (const graph of graphs) {
    if (!obj(graph) || !text(graph.path) || !key(graph.guid) || graphPaths.get(graph.path) !== 1 || graphGuids.get(key(graph.guid)) !== 1 || !Array.isArray(graph.nodes) || graph.null_node_count !== 0 || graph.node_slot_count !== graph.nodes.length) { validGraphs = false; }
    if (obj(graph) && Array.isArray(graph.nodes)) for (const node of graph.nodes) nodes.push({ graph, node });
  }
  const nodePaths = counts(nodes.map(({ node }) => obj(node) ? node.path : null));
  const nodeGuids = counts(nodes.map(({ graph, node }) => obj(node) && key(node.guid) ? `${graph.path}:${key(node.guid)}` : null));
  if (!r.complete_for_scope) reasons.add('incomplete');
  if (!validVariables || !validGraphs || duplicateVariables) reasons.add('unknown');
  if (nonAsciiNames) reasons.add('non_ascii_name_uniqueness_unknown');
  if (variables.length > maxVariables) reasons.add('budget_variables');
  if (nodes.length > maxNodes) reasons.add('budget_nodes');
  const coverage = r.complete_for_scope && validVariables && validGraphs && variables.length <= maxVariables && nodes.length <= maxNodes;
  const nameCoverage = coverage && !nonAsciiNames && !duplicateVariables;
  const declarations = variables.slice(0, maxVariables).map(v => ({ name: obj(v) && typeof v.name === 'string' ? v.name : null, guid: obj(v) && typeof v.guid === 'string' ? v.guid : null }));
  const output = [];
  for (const { graph, node } of nodes.slice(0, maxNodes)) {
    const identity = obj(node) && obj(node.variable_identity) ? node.variable_identity : null;
    const ref = identity && obj(identity.reference) ? identity.reference : null;
    const res = identity && obj(identity.resolution) ? identity.resolution : null;
    const decl = identity && obj(identity.declaration) ? identity.declaration : null;
    const cls = obj(node) ? node.class : null;
    const observed_class = cls === '/Script/BlueprintGraph.K2Node_VariableGet' ? 'get' : cls === '/Script/BlueprintGraph.K2Node_VariableSet' ? 'set' : null;
    const referenceName = ref && name(ref.member_name) ? ref.member_name : null;
    const referenceGuid = ref ? key(ref.member_guid) : null;
    const match = variablesByGuid.get(referenceGuid);
    const unique = referenceName && referenceGuid && nameCounts.get(referenceName.toLowerCase()) === 1 && guidCounts.get(referenceGuid) === 1 && match?.name === referenceName;
    const validNode = obj(node) && text(node.path) && key(node.guid) && nodePaths.get(node.path) === 1 && nodeGuids.get(`${graph.path}:${key(node.guid)}`) === 1 && (!Object.hasOwn(node, 'null_pin_count') || node.null_pin_count === 0) && (!Array.isArray(node.pins) || node.pins.every(obj));
    const validReference = ref && ref.self_context === true && ref.member_scope === '' && ref.parent_class_path === '' && ref.parent_package_path === '';
    const validResolution = res && res.state === 'resolved' && res.method === 'authored_self_guid_name_match' && res.reason === '';
    const validDeclaration = decl && decl.name === referenceName && key(decl.guid) === referenceGuid && referenceGuid !== null && decl.owner_blueprint_path === asset;
    const nonVariableClass = ['/Script/BlueprintGraph.K2Node_CallFunction', '/Script/BlueprintGraph.K2Node_Event', '/Script/BlueprintGraph.K2Node_ExecutionSequence'].includes(cls);
    const status = nameCoverage && validNode && observed_class && unique && validReference && validResolution && validDeclaration ? 'observed_authored_self_match' : coverage && validNode && nonVariableClass && !Object.hasOwn(node, 'variable_identity') ? 'observed_non_variable_class' : 'unknown';
    if (status === 'unknown') reasons.add('unknown');
    output.push({ graph_path: graph.path ?? null, graph_guid: graph.guid ?? null, node_path: obj(node) && typeof node.path === 'string' ? node.path : null, node_guid: obj(node) && typeof node.guid === 'string' ? node.guid : null, observed_class, reference_name: referenceName, reference_guid: ref && typeof ref.member_guid === 'string' ? ref.member_guid : null, reported_native_resolution: res ? { state: typeof res.state === 'string' ? res.state : null, method: typeof res.method === 'string' ? res.method : null, reason: typeof res.reason === 'string' ? res.reason : null } : null, reported_native_declaration: decl ? { name: typeof decl.name === 'string' ? decl.name : null, guid: typeof decl.guid === 'string' ? decl.guid : null, owner_blueprint_path: typeof decl.owner_blueprint_path === 'string' ? decl.owner_blueprint_path : null } : null, status });
  }
  return { project, session, build, asset, input_bytes, complete: reasons.size === 0, reasons: [...reasons], declarations, nodes: output, limitations: [OFFLINE_TRUST_LIMITATION,
    'Observed authored-self matches only; unknown is not evidence of an unused variable, deletion safety, compiler resolution or runtime behavior.',
    'Reported native resolution and declaration are selected fields from an unauthenticated receipt, not independently verified, compiler resolution or runtime facts. Native resolution reports a name and GUID pair, not independent name uniqueness. Any non-ASCII declaration makes name uniqueness unknown; this does not assert a Unicode collision in UE.',
    'Only exact native get/set classes qualify for a match; unknown classes are not inferred to be subclasses. Exact known non-variable classes are labels, not subclass classification. Links and runtime are not evaluated.',
    'Budgets bound UTF-8 input bytes and emitted declaration and node counts; they do not bound JSON.parse heap or UE collection.',
  ] };
}

export const recipe = defineOfflineRecipe({
  id: 'analysis.blueprint.variables', view: 'full', operation: 'inspect', mode: 'single',
  budgetKeys: ["maxInputBytes","maxVariables","maxNodes"],
  mapInput: ({ args, options, observations }) => ({ ...options, receipt: observations[0].text }),
  execute: indexBlueprintVariables,
});
