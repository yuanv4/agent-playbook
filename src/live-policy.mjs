// Live admission only: wire contracts and native gates remain independent.
// Callers supply already-safe facts at the original guard location.
export function liveRefusal(stage, facts) {
  const operation = Object.hasOwn(facts, 'operation') ? facts.operation : undefined;
  const view = Object.hasOwn(facts, 'view') ? facts.view : undefined;
  const editOp = Object.hasOwn(facts, 'editOp') ? facts.editOp : undefined;
  const loadIfNeeded = Object.hasOwn(facts, 'loadIfNeeded') ? facts.loadIfNeeded : undefined;
  if (stage === 'propertyTarget' && facts.expectedClass?.toLowerCase() === '/script/engine.staticmesh') {
    return { reason: 'static_mesh', message: 'static_mesh_inspection_disabled_pending_synchronization' };
  }
  if (stage === 'propertyTarget' && facts.expectedClass?.toLowerCase().startsWith('/script/assetregistry.')) {
    return { reason: 'registry', message: 'registry_inspection_disabled_pending_synchronization' };
  }
  if ((stage === 'publicOperation' || stage === 'requestOperation') &&
      ['discover_registry', 'cached_registry_subpaths'].includes(operation)) {
    return { reason: 'registry', message: 'registry_inspection_disabled_pending_synchronization' };
  }
  if ((stage === 'publicArguments' || stage === 'requestView') && operation === 'inspect' && view === 'registry') {
    return { reason: 'registry', message: 'registry_inspection_disabled_pending_synchronization' };
  }
  if ((stage === 'publicArguments' || stage === 'publish') && operation === 'inspect' && view === 'static_mesh') {
    return { reason: 'static_mesh', message: 'static_mesh_inspection_disabled_pending_synchronization' };
  }
  if (stage === 'toolExecute' && operation === 'edit_blueprint' && editOp === 'graph_add_call_node') {
    return { reason: 'graph_call', message: 'Function call node editing is temporarily disabled: a live attempt failed after mutation; inspect the asset and do not retry.' };
  }
  if (stage === 'publish' && operation === 'edit_blueprint' && ['graph_add_call_node', 'graph_add_node', 'graph_add_widget_variable_node', 'graph_add_library_call'].includes(editOp)) {
    return { reason: 'graph_node', message: 'graph_node_creation_disabled_pending_reentrancy_validation; request not published' };
  }
  if ((stage === 'toolExecute' || stage === 'publish') && operation === 'edit_data_table') {
    return { reason: 'data_edit', message: 'DataTable editing is disabled pending transaction and persistence validation; no edit was published.' };
  }
  if (stage === 'publish' && loadIfNeeded && (operation === 'read' || operation === 'inspect_niagara' || (operation === 'inspect' && ['full', 'defaults', 'functions', 'data', 'material'].includes(view)))) {
    return { reason: 'loading', message: 'asset_loading_disabled_pending_registry_synchronization; request not published' };
  }
  return null;
}

export function rejectLive(stage, facts) {
  const refusal = liveRefusal(stage, facts);
  if (refusal) throw new Error(refusal.message);
}
