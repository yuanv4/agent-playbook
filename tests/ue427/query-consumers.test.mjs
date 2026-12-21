import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createUE427Service } from '../../tools/ue427/src/core/index.js';
import { READ_ANALYSES } from '../../tools/ue427/src/read-analyses.mjs';
import { readVerifiedBlueprintObservation } from '../../tools/ue427/src/blueprint/blueprint-observation-internal.mjs';
import { queryEcho, QUERY_POLICY } from '../../tools/ue427/src/reading/query-contract.mjs';
import { full, dataAsset, dataTable, materialInstance, niagaraSystem } from '../fixtures/receipts.mjs';
import { BUILD_ID, BLUEPRINT_GRAPH_NODE_SLOTS_CAPABILITY } from '../../tools/ue427/src/contract/wire.mjs';

const artifact = { path: path.resolve('fixture-query.dll'), sha256: 'a'.repeat(64), engine: 'fixture|4.27.2', bridge: BUILD_ID, toolchain: 'fixture|clang|x64', policy: QUERY_POLICY };
function wrap(original, id, requestId) {
  const report = structuredClone(original);
  report.request_id = requestId; if ('load_if_needed' in report) report.load_if_needed = false;
  const operation = report.report_version === 'ue427-niagara-report-v2' ? 'inspect_niagara' : 'inspect';
  const query = { version: 'ue427-cpp-query-v1', recipeId: id, queryHash: 'b'.repeat(64), artifact };
  const parameters = { operation, view: report.view, loadIfNeeded: false,
    ...(report.requested_property_names ? { propertyNames: report.requested_property_names } : {}),
    ...(report.requested_row_names ? { rowNames: report.requested_row_names } : {}),
    ...(operation === 'inspect_niagara' ? { sections: report.requested_sections, ...(report.requested_object_paths?.length ? { objectPaths: report.requested_object_paths } : {}) } : {}) };
  const source = { receiptPath: path.resolve(`${requestId}.json`), project: report.project, asset: report.asset, session: report.session, build: report.build_id, requestId, operation: 'query', view: 'query', selection: { query, parameters } };
  const outer = { schema: report.schema, request_id: requestId, status: 'ok', operation: 'query', view: 'query', project: report.project, session: report.session, build_id: report.build_id, asset: report.asset, capabilities: ['cpp_query_v1'], report_version: 'ue427-cpp-query-report-v1', scope: 'approved-resident-cpp-query', complete_for_scope: report.complete_for_scope ?? true, limitations: ['Synthetic query fixture.'], query: queryEcho(query), result: report };
  return { source, text: JSON.stringify(outer), report };
}
const transform = { translation: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
const world = { schema: 'ue427-editor-receipt-v1', request_id: 'world', status: 'ok', project: dataAsset.project, session: dataAsset.session, build_id: BUILD_ID, asset: '/Game/Map', view: 'world', scope: 'current-editor-world-attached-levels-streaming-levels-valid-actors-owned-components-and-cached-world-transforms', report_version: 'ue427-world-report-v1', capabilities: ['editor_world_v1', 'editor_world_components_v1', 'editor_world_actor_owner_v1', 'editor_world_static_mesh_v1'], complete_for_scope: true, limitations: ['fixture'], world: { object_path: '/Game/Map.Map', package_name: '/Game/Map', levels: [{ object_path: '/Game/Map.Map:PersistentLevel', package_name: '/Game/Map', actors: [{ object_path: '/Game/Map.Map:Actor', class_path: '/Script/Engine.Actor', root_component_path: '', owner_actor_path: null, ...transform, components: [] }] }] } };
const noIO = () => { throw new Error('unexpected communication or authorization'); };
for (const [id, recipe] of Object.entries(READ_ANALYSES).filter(([, recipe]) => recipe.view !== 'registry')) test(`query source executes offline recipe ${id} with its original expected identity`, async () => {
  const original = recipe.operation === 'inspect_niagara' ? niagaraSystem : recipe.view === 'world' ? world : recipe.view === 'material' ? materialInstance : recipe.view === 'data' ? id.includes('table-') ? dataTable : dataAsset : full;
  const primary = wrap(original, recipe.view, `primary-${id}`);
  const texts = { [primary.source.receiptPath]: primary.text };
  const args = { content: id, source: primary.source, ...(id === 'analysis.data.table-fields' ? { selector: { rowName: 'Example' } } : {}) };
  if (recipe.mode === 'pair') {
    const second = wrap(original, recipe.view, `second-${id}`);
    args.relatedSources = [second.source]; texts[second.source.receiptPath] = second.text;
  }
  const service = createUE427Service({ policy: { authorize: noIO, assertWritable: noIO }, editorRequest: noIO, manageBridge: noIO, readReceipt: async file => texts[file] });
  const result = await service.execute('ue427_read', args);
  assert.ok(result.facts?.[id], JSON.stringify(result));
  assert.equal(result.freshness, 'historical');
  assert.equal(result.source.operation, 'query');
  assert.equal(result.source.selection.query.queryHash, primary.source.selection.query.queryHash);
  const rejected = await service.execute('ue427_read', { ...args, source: { ...primary.source, requestId: 'different-request' } });
  assert.equal(rejected.status, 'failed');
  assert.equal(rejected.facts, undefined);
});

test('editing observation consumes a query source while preserving all submission preconditions', async () => {
  const report = { ...structuredClone(full), capabilities: [...full.capabilities, BLUEPRINT_GRAPH_NODE_SLOTS_CAPABILITY], graph_count: 1,
    graphs: [{ path: '/G', guid: '1'.repeat(32), schema: '/Script/BlueprintGraph.Default__EdGraphSchema_K2', node_slot_count: 1, null_node_count: 0, nodes: [{ path: '/G.Node', guid: '2'.repeat(32), position_x: 10, position_y: 20 }] }] };
  const acquired = wrap(report, 'blueprint', 'query-draft');
  const args = { project: report.project, asset: report.asset, session: report.session, build: report.build_id, requestId: acquired.source.requestId, receiptPath: acquired.source.receiptPath, source: acquired.source };
  const observation = readVerifiedBlueprintObservation({ ...args, receipt: acquired.text, maxInputBytes: 16 * 1024 * 1024 });
  assert.equal(observation.receipt.graphs[0].nodes[0].position_x, 10);
});
