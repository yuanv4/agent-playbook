/**
 * Single source of truth for UE4.27 domain operations and truthful MCP tool annotations.
 * Pure static metadata: no filesystem, process, or host dependencies.
 */

const ann = (readOnlyHint, destructiveHint, idempotentHint, openWorldHint) =>
  Object.freeze({ readOnlyHint, destructiveHint, idempotentHint, openWorldHint });

export const MCP_TOOL_ANNOTATIONS = Object.freeze({
  // 7 read-only / offline observation tools
  ue427_read: ann(true, false, true, false),
  ue427_search: ann(true, false, true, false),
  ue427_inspect_runtime: ann(true, false, true, false),
  ue427_bridge: ann(true, false, true, false),
  ue427_build: ann(true, false, true, false),
  ue427_lookup: ann(true, false, true, false),
  ue427_performance: ann(true, false, true, false),
  // 1 load tool (memory-only asset loading / PostLoad side effects)
  ue427_load: ann(false, false, false, false),
  // 3 local side-effect / destructive tools (screenshot disk write / in-memory edit / persist)
  ue427_screenshot: ann(false, true, false, false),
  ue427_edit: ann(false, true, false, false),
  ue427_save: ann(false, true, false, false),
  // 5 execution / open-world / maintenance tools (play / compile / bridge maintain / native / python)
  ue427_play: ann(false, true, false, true),
  ue427_compile: ann(false, true, false, true),
  ue427_bridge_maintain: ann(false, true, false, true),
  ue427_native: ann(false, true, false, true),
  ue427_python: ann(false, true, false, true),
});

const op = (opId, mcpTool, effect, { layer = 'core', wireOperation = null, viewOnly = false, requiresProject = false, requiresSession = false } = {}) =>
  Object.freeze({ opId, mcpTool, effect, layer, wireOperation, viewOnly, requiresProject, requiresSession });

export const OPERATIONS = Object.freeze({
  'read.offline': op('read.offline', 'ue427_read', 'offline', { viewOnly: true }),
  'search.assets': op('search.assets', 'ue427_search', 'read', { wireOperation: 'search_assets', viewOnly: true, requiresProject: true, requiresSession: true }),
  'search.inventory': op('search.inventory', 'ue427_search', 'offline', { viewOnly: true, requiresProject: true }),
  'inspect.logs': op('inspect.logs', 'ue427_inspect_runtime', 'read', { wireOperation: 'inspect_runtime', viewOnly: true, requiresProject: true, requiresSession: true }),
  'inspect.state': op('inspect.state', 'ue427_inspect_runtime', 'read', { wireOperation: 'inspect_runtime', viewOnly: true, requiresProject: true, requiresSession: true }),
  'play.pie_status': op('play.pie_status', 'ue427_inspect_runtime', 'read', { wireOperation: 'play_control', viewOnly: true, requiresProject: true, requiresSession: true }),
  'play.automation_list': op('play.automation_list', 'ue427_inspect_runtime', 'read', { wireOperation: 'play_control', viewOnly: true, requiresProject: true, requiresSession: true }),
  'play.automation_status': op('play.automation_status', 'ue427_inspect_runtime', 'read', { wireOperation: 'play_control', viewOnly: true, requiresProject: true, requiresSession: true }),
  'bridge.status': op('bridge.status', 'ue427_bridge', 'read', { wireOperation: 'status', viewOnly: true, requiresProject: true }),
  'bridge.preflight': op('bridge.preflight', 'ue427_bridge', 'read', { wireOperation: 'status', viewOnly: true, requiresProject: true }),
  'bridge.check': op('bridge.check', 'ue427_bridge', 'disk', { viewOnly: true, requiresProject: true }),
  'bridge.verify': op('bridge.verify', 'ue427_bridge', 'read', { wireOperation: 'status', viewOnly: true, requiresProject: true }),
  'build.plan': op('build.plan', 'ue427_build', 'local_read', { viewOnly: true, requiresProject: true }),
  'build.check': op('build.check', 'ue427_build', 'local_read', { viewOnly: true, requiresProject: true }),
  'build.diagnose_log': op('build.diagnose_log', 'ue427_build', 'offline', { viewOnly: true }),
  'lookup.request': op('lookup.request', 'ue427_lookup', 'read', { layer: 'adapter', viewOnly: true, requiresProject: true, requiresSession: true }),
  'performance.verify': op('performance.verify', 'ue427_performance', 'offline', { layer: 'adapter', viewOnly: true }),
  'performance.summarize': op('performance.summarize', 'ue427_performance', 'offline', { layer: 'adapter', viewOnly: true }),
  'load.blueprint_structure': op('load.blueprint_structure', 'ue427_load', 'load', { wireOperation: 'read_blueprint_structure', requiresProject: true, requiresSession: true }),
  'load.data_structure': op('load.data_structure', 'ue427_load', 'load', { wireOperation: 'read_data_structure', requiresProject: true, requiresSession: true }),
  'load.material_structure': op('load.material_structure', 'ue427_load', 'load', { wireOperation: 'read_material_structure', requiresProject: true, requiresSession: true }),
  'load.graph': op('load.graph', 'ue427_load', 'load', { wireOperation: 'discover_blueprint_graph', requiresProject: true, requiresSession: true }),
  'inspect.screenshot': op('inspect.screenshot', 'ue427_screenshot', 'write_disk', { wireOperation: 'inspect_runtime', requiresProject: true, requiresSession: true }),
  'edit.create_blueprint': op('edit.create_blueprint', 'ue427_edit', 'write_memory', { wireOperation: 'create_blueprint', requiresProject: true, requiresSession: true }),
  'edit.blueprint_batch': op('edit.blueprint_batch', 'ue427_edit', 'write_memory', { wireOperation: 'blueprint_batch', requiresProject: true, requiresSession: true }),
  'edit.data_batch': op('edit.data_batch', 'ue427_edit', 'write_memory', { wireOperation: 'data_batch', requiresProject: true, requiresSession: true }),
  'edit.material_batch': op('edit.material_batch', 'ue427_edit', 'write_memory', { wireOperation: 'material_batch', requiresProject: true, requiresSession: true }),
  'edit.actor_batch': op('edit.actor_batch', 'ue427_edit', 'write_memory', { wireOperation: 'actor_batch', requiresProject: true, requiresSession: true }),
  'edit.save_packages': op('edit.save_packages', 'ue427_save', 'write_disk', { wireOperation: 'save_packages', requiresProject: true, requiresSession: true }),
  'play.pie_start': op('play.pie_start', 'ue427_play', 'control', { wireOperation: 'play_control', requiresProject: true, requiresSession: true }),
  'play.pie_stop': op('play.pie_stop', 'ue427_play', 'control', { wireOperation: 'play_control', requiresProject: true, requiresSession: true }),
  'play.automation_run': op('play.automation_run', 'ue427_play', 'control', { wireOperation: 'play_control', requiresProject: true, requiresSession: true }),
  'play.automation_stop': op('play.automation_stop', 'ue427_play', 'control', { wireOperation: 'play_control', requiresProject: true, requiresSession: true }),
  'build.compile': op('build.compile', 'ue427_compile', 'exec', { wireOperation: 'live_coding', requiresProject: true }),
  'bridge.prepare': op('bridge.prepare', 'ue427_bridge_maintain', 'exec', { requiresProject: true }),
  'bridge.deploy': op('bridge.deploy', 'ue427_bridge_maintain', 'write_disk', { requiresProject: true }),
  'bridge.ops_reload': op('bridge.ops_reload', 'ue427_bridge_maintain', 'exec', { layer: 'bridge_substep', wireOperation: 'ops_reload', requiresProject: true, requiresSession: true }),
  'bridge.enable_project': op('bridge.enable_project', 'ue427_bridge_maintain', 'write_disk', { layer: 'bridge_substep', requiresProject: true }),
  'bridge.reopen': op('bridge.reopen', 'ue427_bridge_maintain', 'control', { layer: 'bridge_substep', requiresProject: true }),
  'native.query': op('native.query', 'ue427_native', 'exec', { wireOperation: 'query', viewOnly: true, requiresProject: true, requiresSession: true }),
  'native.action': op('native.action', 'ue427_native', 'exec', { layer: 'adapter', wireOperation: 'native_action', requiresProject: true, requiresSession: true }),
  'python.exec': op('python.exec', 'ue427_python', 'exec', { wireOperation: 'exec_python', requiresProject: true, requiresSession: true }),
});

export function getOperation(opId) {
  if (typeof opId !== 'string' || !Object.hasOwn(OPERATIONS, opId)) {
    throw new TypeError(`Unknown UE4.27 operation: ${String(opId)}`);
  }
  return OPERATIONS[opId];
}
