import { resolve } from 'node:path';
import { MAX_REQUEST_BYTES, REQUEST_SCHEMA } from './contract/wire.mjs';
import { CODES, fail } from './errors.mjs';

// Serialize trusted request data without inherited toJSON hooks; this does not defend
// against hostile Proxies or replacement of JSON.stringify itself.
function wireData(value) {
  if (value === null || typeof value !== 'object') return value;
  const result = Array.isArray(value) ? Object.setPrototypeOf([], null) : Object.create(null);
  for (const key of Object.keys(value)) result[key] = wireData(value[key]);
  return result;
}

export const encodeWire = value => JSON.stringify(wireData(value));
export const wireProject = project => resolve(project).replace(/\\/g, '/');

// A preview reserves exactly the bytes of the UUID assigned on publication.
export function requestBody(request, id = '0'.repeat(36), project = wireProject(request.project)) {
  const body = {
    schema: REQUEST_SCHEMA,
    request_id: id,
    operation: request.operation,
    project,
    session: request.session ?? null,
    ...(!['status', 'ops_reload', 'search_assets', 'create_blueprint', 'blueprint_batch', 'data_batch', 'read_data_structure', 'material_batch', 'read_material_structure', 'actor_batch', 'inspect_runtime', 'play_control', 'native_action', 'exec_python', 'live_coding', 'save_packages', 'read_blueprint_structure', 'discover_blueprint_graph'].includes(request.operation) ? { load_if_needed: request.loadIfNeeded } : {}),
    ...(request.operation === 'inspect_runtime' ? { runtime: request.runtime } : {}),
    ...(request.operation === 'play_control' ? { play: request.play } : {}),
    ...(request.operation === 'ops_reload' ? { transaction_id: request.transactionId, manifest_sha256: request.manifestSha256,
      expected_runtime_manifest_sha256: request.expectedRuntimeManifestSha256 } : {}),
    ...(request.operation === 'native_action' ? { slot: request.slot, manifest: request.manifest, input: request.input } : {}),
    ...(request.operation === 'exec_python' ? { python: request.python } : {}),
    ...(request.operation === 'live_coding' ? { live_coding: request.liveCoding } : {}),
    ...(request.operation === 'save_packages' ? { packages: request.packages } : {}),
    ...(request.operation === 'search_assets' ? { package_path: request.packagePath, recursive: request.recursive, limit: request.limit } : {}),
    ...(request.operation === 'create_blueprint' ? { parent_class: request.parentClass, blueprint_kind: request.kind } : {}),
    ...(['blueprint_batch', 'data_batch', 'material_batch', 'actor_batch'].includes(request.operation) ? { batch: request.batch } : {}),
    ...(request.operation === 'read_material_structure' ? { name: request.name, kind: request.kind, association: request.association, index: request.index } : {}),
    ...(request.operation === 'read_data_structure' && request.row !== undefined ? { row: request.row } : {}),
    ...(request.operation === 'discover_blueprint_graph' ? { graph: request.graph, query: request.query, limit: request.limit, ...(request.owner === undefined ? {} : { owner: request.owner }) } : {}),
    ...(['discover_registry', 'cached_registry_subpaths'].includes(request.operation) ? { package_path: request.packagePath, recursive: request.recursive, ...(request.assetClass !== undefined ? { asset_class: request.assetClass } : {}), ...(request.tagNames !== undefined ? { tag_names: request.tagNames } : {}) } : {}),
    ...(request.asset ? { asset: request.asset } : {}),
    ...(request.operation === 'query' ? { view: 'query', query: request.query, parameters: Object.fromEntries(Object.entries(request.parameters).filter(([, value]) => value !== undefined).map(([key, value]) => [({ loadIfNeeded: 'load_if_needed', propertyNames: 'property_names', rowNames: 'row_names', objectPaths: 'object_paths', readBudget: 'read_budget', fieldSets: 'field_sets', memberNames: 'member_names' })[key] ?? key, value])) } : {}),
    ...(request.operation === 'read' || request.operation === 'inspect_niagara' || (request.operation === 'inspect' && request.view !== 'full') ? { view: request.view } : {}),
    ...(request.operation === 'read' ? { target: request.target, discover: request.discover, read_budget: request.readBudget } : {}),
    ...(request.fieldSets ? { field_sets: request.fieldSets } : {}),
    ...(request.memberNames ? { member_names: request.memberNames } : {}),
    ...(request.propertyNames ? { property_names: request.propertyNames } : {}),
    ...(request.rowNames ? { row_names: request.rowNames } : {}),
    ...(request.sections ? { sections: request.sections } : {}),
    ...(request.objectPaths ? { object_paths: request.objectPaths } : {}),
  };
  if (Buffer.byteLength(encodeWire(body)) > MAX_REQUEST_BYTES) {
    fail(CODES.invalidArgs, `request exceeds local limit of ${MAX_REQUEST_BYTES} UTF-8 bytes for the complete request including metadata`);
  }
  return body;
}
