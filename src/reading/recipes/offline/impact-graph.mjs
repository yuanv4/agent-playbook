import { defineOfflineRecipe } from './recipe.mjs';
import { OFFLINE_TRUST_LIMITATION } from '../../../offline-trust.mjs';
// Offline analysis of already acquired receipts. No UE, filesystem, or network access.
import { parseOfflineReceipt, readOfflineObservation } from '../../../protocol.mjs';
import { OFFLINE_READ_BUILDS } from '../../../contract/wire.mjs';
const packagePattern = /^\/[A-Za-z0-9_]+(?:\/[A-Za-z0-9_]+)+$/;
const objectPattern = /^\/[A-Za-z0-9_]+(?:\/[A-Za-z0-9_]+)+\.[A-Za-z0-9_]+$/;
const cmp = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const invalid = message => { throw new TypeError(message); };
const text = x => typeof x === 'string' && x.length > 0;

/**
 * Analyze a supplied set of single-package registry receipts, and optionally a
 * world receipt. JSON strings and parsed receipt objects are both accepted.
 * Budgets bound offline receipt visits and traversal, not the original queries.
 * Paths are observed paths, never proof of all possible UE references.
 */
export function analyzeImpactGraph({ project, session, build, root, registryReceipts, worldReceipt, maxQueries, maxDepth, maxEdges, maxQueuedNodes }) {
  if (![project, session, build].every(text) || !OFFLINE_READ_BUILDS.includes(build) || !packagePattern.test(root) || !Array.isArray(registryReceipts)) invalid('invalid identity, root, or registry receipts');
  for (const n of [maxQueries, maxDepth, maxEdges, maxQueuedNodes]) if (!Number.isSafeInteger(n) || n < 0) invalid('budgets must be nonnegative safe integers');
  const identities = new Map();
  function identity(path, pattern) {
    if (typeof path !== 'string' || !pattern.test(path)) invalid('unsupported canonical path');
    const key = path.toLowerCase();
    if (identities.has(key) && identities.get(key) !== path) invalid('case-conflicting paths');
    identities.set(key, path);
  }
  identity(root, packagePattern);
  function header(r, view, scope, version, caps) {
    if (!r || typeof r !== 'object' || Array.isArray(r) || r.schema !== 'ue427-editor-receipt-v1' || r.status !== 'ok' || r.project !== project || r.session !== session || r.build_id !== build || r.view !== view || r.scope !== scope || r.report_version !== version || !text(r.request_id) || !Array.isArray(r.capabilities) || !caps.every(c => r.capabilities.includes(c)) || typeof r.complete_for_scope !== 'boolean') invalid('receipt identity, scope, or capability mismatch');
  }
  function expectation(r, view) {
    return { request: { operation: 'inspect', view, asset: r.asset, project, session }, requestId: r.request_id, build };
  }
  function receipt(input, view, scope, version, caps) {
    if (typeof input === 'string') return readOfflineObservation(input, r => {
      header(r, view, scope, version, caps);
      return expectation(r, view);
    });
    header(input, view, scope, version, caps);
    parseOfflineReceipt(JSON.stringify(input), expectation(input, view));
    return input;
  }
  const byPackage = new Map();
  for (const input of registryReceipts) {
    const r = receipt(input, 'registry', 'on-disk-registry-single-package-assets-and-direct-package-dependencies-referencers', 'ue427-registry-report-v1', ['asset_registry_v1']);
    identity(r.asset, packagePattern);
    if (byPackage.has(r.asset)) invalid('duplicate package receipt');
    const data = r.registry;
    const detailed = r.capabilities.includes('asset_registry_package_edges_v1');
    if (!data || data.is_loading_assets !== false || typeof data.referencers_available !== 'boolean' || !Array.isArray(data.assets) || !data.assets.length || !Array.isArray(data.referencers) || (detailed ? !Array.isArray(data.referencer_edges) : Object.hasOwn(data, 'referencer_edges'))) invalid('invalid registry data');
    const objects = new Set();
    for (const a of data.assets) {
      if (!a || a.package_name !== r.asset) invalid('invalid asset package');
      identity(a.object_path, objectPattern);
      if (!a.object_path.startsWith(r.asset + '.') || objects.has(a.object_path)) invalid('invalid or duplicate object path');
      objects.add(a.object_path);
    }
    const names = new Set();
    for (const name of data.referencers) { identity(name, packagePattern); if (names.has(name)) invalid('duplicate referencer'); names.add(name); }
    const edges = new Set(); const projection = new Set();
    for (const e of data.referencer_edges ?? []) {
      if (!e || Object.keys(e).length !== 5 || !Number.isInteger(e.flags) || e.flags < 0 || e.flags > 7 || e.hard !== !!(e.flags & 1) || e.game !== !!(e.flags & 2) || e.build !== !!(e.flags & 4)) invalid('invalid edge');
      identity(e.package_name, packagePattern);
      const k = `${e.package_name}\0${e.flags}`;
      if (edges.has(k)) invalid('duplicate edge');
      edges.add(k); projection.add(e.package_name);
    }
    if ((!data.referencers_available && (names.size || edges.size)) || (detailed && (names.size !== projection.size || [...names].some(n => !projection.has(n))))) invalid('referencer projection mismatch');
    byPackage.set(r.asset, r);
  }
  let world = null;
  if (worldReceipt != null) {
    world = receipt(worldReceipt, 'world', 'current-editor-world-attached-levels-streaming-levels-valid-actors-owned-components-and-cached-world-transforms', 'ue427-world-report-v1', ['editor_world_v1', 'editor_world_components_v1', 'editor_world_static_mesh_v1']);
    if (!world.world || !Array.isArray(world.world.levels)) invalid('invalid world');
    for (const l of world.world.levels) {
      if (!l || !text(l.object_path) || !Array.isArray(l.actors)) invalid('invalid level');
      for (const a of l.actors) {
        if (!a || !text(a.object_path) || !Array.isArray(a.components)) invalid('invalid actor');
        for (const c of a.components) {
          if (!c || !text(c.object_path) || !Object.hasOwn(c, 'static_mesh') || (c.static_mesh !== null && (!c.static_mesh || !Object.hasOwn(c.static_mesh, 'asset_path') || Object.keys(c.static_mesh).length !== 1))) invalid('invalid component');
          if (c.static_mesh?.asset_path !== null && c.static_mesh !== null) identity(c.static_mesh.asset_path, objectPattern);
        }
      }
    }
  }
  const reasons = [];
  const incomplete = (code, package_name) => reasons.push(package_name === undefined ? { code } : { code, package_name });
  const nodes = []; const edges = []; const queue = []; const seen = new Set(); let queries = 0;
  if (maxQueuedNodes === 0) incomplete('maxQueuedNodes', root);
  else { queue.push({ package_name: root, depth: 0, predecessor: null }); seen.add(root); }
  for (let i = 0; i < queue.length; i++) {
    const node = queue[i]; nodes.push(node);
    node.receipt_found = null; node.expanded = false; node.blocked_reason = null;
    const block = code => { incomplete(code, node.package_name); if (node.blocked_reason === null) node.blocked_reason = code; };
    if (queries >= maxQueries) { block('maxQueries'); continue; }
    queries++;
    const r = byPackage.get(node.package_name);
    node.receipt_found = !!r;
    if (!r) { block('missing_receipt'); continue; }
    if (!r.complete_for_scope) incomplete('registry_incomplete', node.package_name);
    if (!r.registry.referencers_available) { block('referencers_unavailable'); continue; }
    const detailed = r.capabilities.includes('asset_registry_package_edges_v1');
    const sorted = (detailed ? [...r.registry.referencer_edges] : r.registry.referencers.map(package_name => ({ package_name, flags: null, hard: null, game: null, build: null })))
      .sort((a, b) => cmp(a.package_name, b.package_name) || a.flags - b.flags);
    const unseen = [...new Set(sorted.map(edge => edge.package_name).filter(name => !seen.has(name)))];
    // A node is expanded atomically: no partial edge set or partial frontier.
    let blocked = false;
    if (edges.length + sorted.length > maxEdges) { block('maxEdges'); blocked = true; }
    if (unseen.length && node.depth >= maxDepth) { block('maxDepth'); blocked = true; }
    if (queue.length - i - 1 + unseen.length > maxQueuedNodes) { block('maxQueuedNodes'); blocked = true; }
    if (blocked) continue;
    node.expanded = true;
    for (const edge of sorted) edges.push({ from: edge.package_name, to: node.package_name, flags: edge.flags, hard: edge.hard, game: edge.game, build: edge.build });
    for (const name of unseen) {
      seen.add(name);
      queue.push({ package_name: name, depth: node.depth + 1, predecessor: node.package_name });
    }
  }
  const matches = [];
  if (!world) incomplete('world_missing');
  else {
    if (!world.complete_for_scope) incomplete('world_incomplete');
    const objects = new Map();
    for (const node of nodes) {
      // Visited receipts contribute even when expansion was blocked.
      if (node.receipt_found) for (const a of byPackage.get(node.package_name).registry.assets) objects.set(a.object_path, node.package_name);
    }
    for (const l of world.world.levels) for (const a of l.actors) for (const c of a.components) {
      const path = c.static_mesh?.asset_path;
      if (path && objects.has(path)) matches.push({ package_name: objects.get(path), asset_path: path, level_path: l.object_path, actor_path: a.object_path, component_path: c.object_path });
    }
  }
  return { project, session, build, root, scope: 'observed registry subgraph and supplied mounted-world components; not a safe-delete assessment', complete: reasons.length === 0, reasons, queries, nodes, edges, world_matches: matches, limitations: ['Paths describe only the observed subgraph; registry and world receipts are not an atomic snapshot.', 'World matches cover only supplied mounted-world components and observed registry assets.', 'Budgets bound traversal and receipt visits, not input parsing, validation, memory use, or original native queries.', OFFLINE_TRUST_LIMITATION] };
}

export const recipe = defineOfflineRecipe({
  id: 'analysis.impact', view: 'registry', operation: 'inspect', mode: 'collection',
  budgetKeys: ["maxQueries","maxDepth","maxEdges","maxQueuedNodes"],
  relatedViews: ["registry","world"],
  maxPerView: { world: 1 },
  mapInput: ({ args, options, observations }) => ({ ...options, receipt: observations[0].text, root: args.source.asset.split('.')[0], registryReceipts: observations.filter(item => item.source.view === 'registry').map(item => item.text), worldReceipt: observations.find(item => item.source.view === 'world')?.text }),
  execute: analyzeImpactGraph,
});
