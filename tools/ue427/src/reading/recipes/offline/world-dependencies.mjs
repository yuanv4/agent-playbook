import { defineOfflineRecipe } from './recipe.mjs';
import { OFFLINE_TRUST_LIMITATION } from '../../../offline-trust.mjs';
import { readOfflineObservation } from '../../../protocol.mjs';
import { OFFLINE_READ_BUILDS } from '../../../contract/wire.mjs';

const packagePath = /^\/[A-Za-z0-9_]+(?:\/[A-Za-z0-9_]+)+$/;
const objectPath = /^\/[A-Za-z0-9_]+(?:\/[A-Za-z0-9_]+)+\.[A-Za-z0-9_]+$/;
const WORLD_SCOPE = 'current-editor-world-attached-levels-streaming-levels-valid-actors-owned-components-and-cached-world-transforms';
const REGISTRY_SCOPE = 'on-disk-registry-single-package-assets-and-direct-package-dependencies-referencers';
const text = value => typeof value === 'string' && value.trim().length > 0;
const invalid = message => { throw new TypeError(message); };

/**
 * Join already acquired JSON receipt strings without I/O. Budgets apply only to
 * supplied UTF-8 text, receipt count, emitted components, and emitted edges.
 * Each component's edges are emitted atomically and count separately.
 */
export function joinWorldDirectDependencies({ project, session, build, worldReceipt, registryReceipts, maxInputBytes, maxReceipts, maxComponents, maxEdges }) {
  if (![project, session, build].every(text) || !OFFLINE_READ_BUILDS.includes(build) || !Array.isArray(registryReceipts)) invalid('invalid identity or receipts');
  for (const n of [maxInputBytes, maxReceipts, maxComponents, maxEdges]) if (!Number.isSafeInteger(n) || n < 0) invalid('budgets must be nonnegative safe integers');
  const inputs = worldReceipt == null ? [...registryReceipts] : [worldReceipt, ...registryReceipts];
  if (inputs.length > maxReceipts) throw new RangeError('receipt budget exceeded');
  let bytes = 0;
  for (const input of inputs) {
    if (typeof input !== 'string') invalid('receipts must be JSON strings');
    bytes += Buffer.byteLength(input, 'utf8');
    if (bytes > maxInputBytes) throw new RangeError('input byte budget exceeded');
  }
  const paths = new Map();
  function path(value, pattern) {
    if (typeof value !== 'string' || !pattern.test(value)) invalid('unsupported canonical path');
    const folded = value.toLowerCase();
    if (paths.has(folded) && paths.get(folded) !== value) invalid('case-conflicting paths');
    paths.set(folded, value);
  }
  function receipt(input, view, scope, caps) {
    const r = readOfflineObservation(input, r => {
      if (!r || typeof r !== 'object' || Array.isArray(r) || r.project !== project || r.session !== session || r.build_id !== build || r.status !== 'ok' || r.view !== view || r.scope !== scope || !text(r.request_id) || !Array.isArray(r.capabilities) || !caps.every(c => r.capabilities.includes(c)) || typeof r.complete_for_scope !== 'boolean') invalid('receipt identity, scope or capability mismatch');
      return { request: { operation: 'inspect', view, asset: r.asset, project, session }, requestId: r.request_id, build };
    });
    path(r.asset, packagePath);
    return r;
  }
  const packages = new Map();
  for (const input of registryReceipts) {
    const r = receipt(input, 'registry', REGISTRY_SCOPE, ['asset_registry_v1']);
    if (packages.has(r.asset)) invalid('duplicate package receipt');
    const objects = new Map();
    for (const asset of r.registry.assets) {
      path(asset.object_path, objectPath);
      if (asset.package_name !== r.asset || asset.package_path !== r.asset.slice(0, r.asset.lastIndexOf('/')) || asset.object_path !== `${r.asset}.${asset.asset_name}` || objects.has(asset.object_path)) invalid('invalid or duplicate registry object');
      objects.set(asset.object_path, asset);
    }
    for (const name of [...r.registry.dependencies, ...r.registry.referencers]) path(name, packagePath);
    for (const edge of [...(r.registry.dependency_edges ?? []), ...(r.registry.referencer_edges ?? [])]) path(edge.package_name, packagePath);
    packages.set(r.asset, { receipt: r, objects });
  }
  const world = worldReceipt == null ? null : receipt(worldReceipt, 'world', WORLD_SCOPE, ['editor_world_v1', 'editor_world_components_v1', 'editor_world_static_mesh_v1']);
  const reasons = new Set();
  if (!world) reasons.add('world_missing');
  else if (!world.complete_for_scope) reasons.add('world_incomplete');
  const components = []; let edgeCount = 0; let componentsTruncated = false;
  if (world) for (const level of world.world.levels) for (const actor of level.actors) for (const component of actor.components) {
    const mesh = component.static_mesh;
    const asset = mesh?.asset_path ?? null;
    if (asset !== null) path(asset, objectPath);
    if (components.length >= maxComponents) { componentsTruncated = true; continue; }
    const item = { level_path: level.object_path, actor_path: actor.object_path, component_path: component.object_path, asset_path: asset, mesh_package: null, status: null, dependencies: null };
    components.push(item);
    if (mesh === null) { item.status = 'not_static_mesh'; continue; }
    if (asset === null) { item.status = 'empty_mesh'; continue; }
    const pkg = asset.slice(0, asset.lastIndexOf('.'));
    path(pkg, packagePath);
    item.mesh_package = pkg;
    const found = packages.get(pkg);
    if (found && !found.receipt.complete_for_scope) reasons.add('registry_incomplete');
    if (!found) item.status = 'missing_receipt';
    else if (!found.objects.has(asset)) item.status = found.receipt.complete_for_scope ? 'object_not_found' : 'object_unconfirmed';
    else {
      const r = found.receipt;
      item.registry_asset_class = found.objects.get(asset).asset_class;
      item.class_verification = item.registry_asset_class === 'StaticMesh' ? 'reported_static_mesh' : 'unverified';
      if (item.class_verification === 'unverified') reasons.add('asset_class_unverified');
      if (!r.registry.dependencies_available) item.status = 'dependencies_unavailable';
      else {
        const edges = r.capabilities.includes('asset_registry_package_edges_v1') ? r.registry.dependency_edges : r.registry.dependencies.map(package_name => ({ package_name, flags: null, hard: null, game: null, build: null }));
        if (edges.length > maxEdges - edgeCount) item.status = 'budget_edges';
        else {
          item.status = 'ok';
          item.dependencies = edges.map(({ package_name, flags, hard, game, build }) => ({ from: pkg, to: package_name, flags, hard, game, build }));
          edgeCount += edges.length;
        }
      }
    }
    if (item.status !== 'ok') reasons.add(item.status);
  }
  if (componentsTruncated) reasons.add('budget_components');
  return { project, session, build, world_status: world ? 'ok' : 'missing_receipt', complete: reasons.size === 0, reasons: [...reasons], components_truncated: componentsTruncated, components, emitted_edges: edgeCount, input_bytes: bytes, limitations: [OFFLINE_TRUST_LIMITATION,
    'Receipts are observations, not an atomic snapshot; project/session/build identity does not establish unchanged objects.',
    'Only supplied current EditorWorld mounted levels and owned components are observed; unmounted levels and runtime state are not covered.',
    'Exact case-sensitive canonical object paths are required; unsupported or case-conflicting paths are rejected, and paths do not establish object identity across time.',
    'Edges are direct on-disk mesh package dependencies, not final materials or runtime dependencies. Asset class reports other than StaticMesh are unverified and may be subclasses or conflicts; no class hierarchy is resolved.',
    'Budgets do not limit original UE queries, preallocated input strings, JSON.parse heap use or nesting depth; byte budget counts UTF-8 input text, not memory.',
  ] };
}

export const recipe = defineOfflineRecipe({
  id: 'analysis.world.dependencies', view: 'world', operation: 'inspect', mode: 'collection',
  budgetKeys: ["maxInputBytes","maxReceipts","maxComponents","maxEdges"],
  relatedViews: ["registry"],
  mapInput: ({ args, options, observations }) => ({ ...options, receipt: observations[0].text, worldReceipt: observations[0].text, registryReceipts: observations.slice(1).map(item => item.text) }),
  execute: joinWorldDirectDependencies,
});
