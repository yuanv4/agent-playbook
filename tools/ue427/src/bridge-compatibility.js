import { BUILD_ID, OPERATIONS, contractFor, liveCapabilitiesFor } from './contract/wire.mjs';

/** Shared live compatibility policy; wire receipt validation remains in protocol.mjs. */
export const BUNDLED_BUILD_ID = BUILD_ID;

const DISABLED_DANGEROUS_CAPABILITIES = ['editor_world_static_materials_v1', 'static_mesh_inspect_v1',
  'asset_registry_v1', 'asset_registry_tags_v1', 'asset_registry_package_flags_v1', 'asset_registry_package_edges_v1', 'asset_registry_disk_size_v1',
  'asset_registry_discovery_v1', 'asset_registry_discovery_tags_v1', 'asset_registry_discovery_class_filter_v1', 'asset_registry_cached_subpaths_v1'];

export function isCompatibleBridge(report, operation = 'status', view = 'full') {
  if (!OPERATIONS.includes(operation)) return false;
  const required = liveCapabilitiesFor(operation, view);
  return !contractFor(operation, view)?.disabled && report?.status === 'ready' && report.build_id === BUILD_ID &&
    Array.isArray(report.capabilities) && !DISABLED_DANGEROUS_CAPABILITIES.some((cap) => report.capabilities.includes(cap)) &&
    required.every((cap) => report.capabilities.includes(cap));
}
