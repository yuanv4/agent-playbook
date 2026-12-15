import { validBlueprintPinType } from './blueprint-pin-type-receipt.mjs';
const text = value => typeof value === 'string';
const guid = value => text(value) && /^(?:[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.test(value);
const normal = value => value.replaceAll('-', '').toLowerCase();
export function assertBlueprintDiscoveryReceipt(value, request) {
  const asset = request.asset + '.' + request.asset.slice(request.asset.lastIndexOf('/') + 1);
  if (value.dependency_load_side_effects_possible !== true || value.saved !== false || !text(value.asset) || value.asset.toLowerCase() !== asset.toLowerCase() || value.scope !== 'selected_graph_and_owner' || !text(value.graph_name) || !guid(value.graph_guid) || (request.graph.name !== undefined && value.graph_name.toLowerCase() !== request.graph.name.toLowerCase()) || (request.graph.guid !== undefined && normal(value.graph_guid) !== normal(request.graph.guid)) || value.owner !== (request.owner ?? 'self') || value.query !== request.query || value.limit !== request.limit || !['target_was_resident', 'target_load_attempted', 'target_loaded_by_request', 'owner_load_attempted', 'owner_loaded_by_request', 'truncated', 'complete_for_scope'].every(key => typeof value[key] === 'boolean') || (value.target_was_resident && value.target_load_attempted) || (value.target_loaded_by_request && !value.target_load_attempted) || (value.owner_loaded_by_request && !value.owner_load_attempted) || value.complete_for_scope !== !value.truncated || !Array.isArray(value.results) || value.results.length > request.limit) throw new Error('invalid Blueprint graph discovery receipt');
  for (const item of value.results) {
    if (!text(item?.name) || !['get_variable', 'call_function'].includes(item.kind)) throw new Error('invalid Blueprint graph discovery result');
    if (item.kind === 'get_variable') { if (!guid(item.variable?.guid)) throw new Error('invalid discovered variable'); continue; }
    const fn = item.function, keys = fn && typeof fn === 'object' ? Object.keys(fn) : [];
    if (keys.length !== 1 || (keys[0] === 'local' ? !guid(fn.local?.guid) : keys[0] === 'external' ? !text(fn.external?.owner) || !fn.external.owner.startsWith('/') || fn.external.name !== item.name : true) || !Array.isArray(item.parameters) || item.parameters.length > 64 || typeof item.parameters_truncated !== 'boolean') throw new Error('invalid discovered function');
    for (const p of item.parameters) if (!text(p?.name) || !['out', 'return', 'reference'].every(key => typeof p[key] === 'boolean') || (p.type_status === 'known' ? !validBlueprintPinType(p.type) : p.type_status !== 'unsupported' || p.type !== undefined || value.complete_for_scope)) throw new Error('invalid discovered function parameter');
  }
}
