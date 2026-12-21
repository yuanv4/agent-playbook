import test from 'node:test';
import assert from 'node:assert/strict';
import { full, defaults, material, niagaraSystem, dataTable, dataAsset } from '../fixtures/receipts.mjs';
import { BUILD_ID } from '../../tools/ue427/src/contract/wire.mjs';

const json = JSON.stringify;
const project = full.project, session = full.session, build = BUILD_ID;
const base = { schema: 'ue427-editor-receipt-v1', request_id: 'registry', status: 'ok', project, session, build_id: build, complete_for_scope: true, limitations: ['snapshot'] };
const registry = { ...base, asset: '/Game/A', view: 'registry', scope: 'on-disk-registry-single-package-assets-and-direct-package-dependencies-referencers', report_version: 'ue427-registry-report-v1', capabilities: ['asset_registry_v1', 'asset_registry_package_edges_v1'], registry: { is_loading_assets: false, dependencies_available: true, referencers_available: true, assets: [{ package_name: '/Game/A', package_path: '/Game', asset_name: 'A', asset_class: 'Blueprint', object_path: '/Game/A.A' }], dependencies: [], dependency_edges: [], referencers: [], referencer_edges: [] } };
const world = { ...base, request_id: 'world', asset: '/Game/Map', view: 'world', scope: 'current-editor-world-attached-levels-streaming-levels-valid-actors-owned-components-and-cached-world-transforms', report_version: 'ue427-world-report-v1', capabilities: ['editor_world_v1', 'editor_world_components_v1', 'editor_world_actor_owner_v1', 'editor_world_static_mesh_v1'], world: { object_path: '/Game/Map.Map', package_name: '/Game/Map', levels: [] } };
const id = n => String(n).repeat(32);
const blueprint = structuredClone(full);
blueprint.authored_variables = [{ guid: id(1), name: 'Speed', type: 'int', default: '' }];
const defaultReceipt = structuredClone(defaults);
defaultReceipt.requested_property_names = ['Speed'];
defaultReceipt.defaults.cdo.properties = [{ name: 'Speed', declaration_owner: defaultReceipt.defaults.generated_class, type: 'IntProperty', value: '7', value_budget_incomplete: false }];
const defaultOp = { op: 'stage_int_variable_default', expected_dirty: false, guid: id(1), expected_name: 'Speed', expected_type: 'int', expected_pending_default: '', expected_generated_class: defaultReceipt.defaults.generated_class, expected_cdo_value: 7, value: 7 };
const graphOp = { op: 'graph_move_node', expected_dirty: false, graph_path: '/G', graph_guid: id(1), node_guid: id(2), expected_x: 10, expected_y: 20, x: 30, y: 40 };
const pin = (node, idValue, name, direction) => ({ node_guid: id(node), pin_name: name, direction, id: id(idValue), category: 'int', subcategory: '', subcategory_object: '', container: 0, is_reference: false, is_const: false });
const linkOp = { op: 'graph_connect', expected_dirty: false, graph_path: '/G', graph_guid: id(1), a: pin(2, 3, 'Out', 'output'), b: pin(4, 5, 'In', 'input'), expected_a_links: [], expected_b_links: [] };
const limits = { maxInputBytes: 1000000, maxQueries: 100, maxDepth: 100, maxEdges: 100, maxQueuedNodes: 100, maxPairs: 100, maxReceipts: 100, maxComponents: 100, maxActors: 100, maxChanges: 100, maxGraphs: 100, maxNodes: 100, maxPins: 100, maxLinks: 100, maxWidgets: 100, maxVariables: 100, maxRecords: 100, maxOutputBytes: 1000000 };
const identity = { project, session, build };
const worldArgs = { ...identity, asset: world.asset, receipt: json(world), before: json(world), after: json(world), ...limits };
const bpArgs = { ...identity, asset: full.asset, requestId: full.request_id, receipt: json(blueprint), ...limits };
const niagaraArgs = { ...identity, asset: '/Game/FX/NS_Test', requestId: niagaraSystem.request_id, sections: niagaraSystem.requested_sections, receipt: json(niagaraSystem), ...limits };
const metadataRegistry = structuredClone(registry);
metadataRegistry.capabilities.push('asset_registry_disk_size_v1', 'asset_registry_package_flags_v1', 'asset_registry_tags_v1');
metadataRegistry.registry.package_data = { disk_size: '123' };
Object.assign(metadataRegistry.registry.assets[0], { package_flags: 0, chunk_ids: [], tags: [] });
const widgetBlueprint = { ...structuredClone(full), umg_applicable: true, tree_available: true, root_widget: 'Root', widgets: [{ name: 'Root', path: '/Tree.Root', class: '/Script/UMG.CanvasPanel', panel_parent: '', children: [] }] };
const widgetOp = { op: 'widget_add', expected_dirty: false, parent_path: '/Tree.Root', expected_parent_class: '/Script/UMG.CanvasPanel', expected_children: [], name: 'NewWidget', widget_class: 'Button', is_variable: false, text: '', spin_value: 0, x: 0, y: 0, width: 10, height: 10 };

const cases = [
  ['reading/recipes/offline/impact-graph', 'analyzeImpactGraph', { ...identity, root: '/Game/A', registryReceipts: [registry], worldReceipt: world, ...limits }],
  ['reading/recipes/offline/registry-consistency', 'analyzeRegistryConsistency', { ...identity, registryReceipts: [json(registry)], expectedPackages: ['/Game/A'], ...limits }],
  ['reading/recipes/offline/world-dependencies', 'joinWorldDirectDependencies', { ...identity, worldReceipt: json(world), registryReceipts: [json(registry)], ...limits }],
  ['reading/recipes/offline/world-relationships', 'indexWorldRelationships', worldArgs],
  ['reading/recipes/offline/world-collision-index', 'indexWorldCollision', worldArgs],
  ['reading/recipes/offline/world-collision-diff', 'diffWorldCollision', worldArgs],
  ['reading/recipes/offline/world-render-diff', 'diffWorldRender', worldArgs],
  ['reading/recipes/offline/world-scene-visibility-diff', 'diffWorldSceneVisibility', worldArgs],
  ['reading/recipes/offline/graph-link-index', 'indexGraphLinks', bpArgs],
  ['reading/recipes/offline/widget-event-index', 'indexWidgetEvents', bpArgs],
  ['reading/recipes/offline/widget-tree-index', 'indexWidgetTree', bpArgs],
  ['reading/recipes/offline/widget-tree-diff', 'diffWidgetTrees', { ...identity, asset: full.asset, beforeSession: session, afterSession: session, before: json(widgetBlueprint), after: json(widgetBlueprint), ...limits }],
  ['reading/recipes/offline/widget-first-hop', 'indexWidgetFirstHop', bpArgs],
  ['reading/recipes/offline/blueprint-variable-index', 'indexBlueprintVariables', bpArgs],
  ['reading/recipes/offline/blueprint-variable-diff', 'diffBlueprintVariables', { ...bpArgs, beforeSession: session, afterSession: session, before: json(blueprint), after: json(blueprint) }],
  ['reading/recipes/offline/material-parent-evidence', 'collectMaterialParentEvidence', { ...identity, startAsset: '/Game/Materials/M_Test', receipts: [json(material)], ...limits }],
  ['reading/recipes/offline/niagara-structure-index', 'indexNiagaraStructure', niagaraArgs],
];

function trustText(result) {
  assert.ok(Array.isArray(result.limitations));
  const line = result.limitations.find(value => /unauthenticated/i.test(value) && /JSON\.parse/.test(value) && /duplicate keys/i.test(value));
  assert.ok(line, 'limitations must describe unauthenticated receipts and duplicate JSON keys');
  assert.match(line, /unique object keys/i);
  assert.match(line, /pre-parsed objects/i);
  assert.match(line, /budget/i);
  assert.match(line, /acquisition/i);
  assert.match(line, /parsing/i);
  assert.match(line, /preprocessing/i);
  return line;
}

let common;
for (const [path, symbol, args] of cases) {
  test(`${path} returns the common offline trust limitations independently per call`, async () => {
    const fn = (await import(`../../tools/ue427/src/${path}.mjs`))[symbol];
    const first = fn(structuredClone(args));
    const second = fn(structuredClone(args));
    const text = trustText(first);
    assert.equal(trustText(second), text);
    if (common === undefined) common = text;
    assert.equal(text, common);
    assert.notStrictEqual(first.limitations, second.limitations);
    first.limitations.push('caller mutation');
    assert.ok(!second.limitations.includes('caller mutation'));
    assert.ok(!fn(structuredClone(args)).limitations.includes('caller mutation'));
  });
}

test('registry metadata diff returns common offline trust limitations', async () => {
  const diff = (await import(`../../tools/ue427/src/reading/recipes/offline/registry-metadata-diff.mjs`)).diffRegistryMetadata;
  const diffArgs = { project, build, asset: registry.asset, beforeSession: session, afterSession: session, before: json(metadataRegistry), after: json(metadataRegistry), ...limits, maxAssets: 100, maxFields: 100 };
  const result = diff(diffArgs);
  assert.equal(result.status, 'equal');
  assert.equal(trustText(result), common);
  const budgetArgs = { ...diffArgs, maxInputBytes: 0 };
  const budget = diff(budgetArgs);
  assert.equal(budget.status, 'unknown');
  assert.deepEqual(budget.reasons, ['maxInputBytes']);
  assert.equal(trustText(budget), common);
  for (const [first, args] of [[result, diffArgs], [budget, budgetArgs]]) {
    const second = diff(args);
    assert.equal(trustText(second), common);
    assert.notStrictEqual(first.limitations, second.limitations);
    first.limitations.push('caller mutation');
    assert.ok(!second.limitations.includes('caller mutation'));
    assert.ok(!diff(args).limitations.includes('caller mutation'));
  }
});

test('registry and material unknown early returns retain independent common trust limitations', async () => {
  const registryFn = (await import(`../../tools/ue427/src/reading/recipes/offline/registry-consistency.mjs`)).analyzeRegistryConsistency;
  const materialFn = (await import(`../../tools/ue427/src/reading/recipes/offline/material-parent-evidence.mjs`)).collectMaterialParentEvidence;
  const registryArgs = cases.find(([path]) => path === 'reading/recipes/offline/registry-consistency')[2];
  const materialArgs = cases.find(([path]) => path === 'reading/recipes/offline/material-parent-evidence')[2];
  const withEdge = structuredClone(registry);
  withEdge.registry.dependencies = ['/Game/B'];
  withEdge.registry.dependency_edges = [{ package_name: '/Game/B', flags: 1, hard: true, game: false, build: false }];
  for (const [fn, args] of [[registryFn, { ...registryArgs, maxInputBytes: 0 }], [registryFn, { ...registryArgs, expectedPackages: [], registryReceipts: [] }], [registryFn, { ...registryArgs, maxPairs: 0 }], [registryFn, { ...registryArgs, registryReceipts: [json(withEdge)], maxEdges: 0 }], [materialFn, { ...materialArgs, maxInputBytes: 0 }], [materialFn, { ...materialArgs, startAsset: '/Game/Materials/M_Test.Other', receipts: [] }]]) {
    const a = fn(structuredClone(args)), b = fn(structuredClone(args));
    assert.equal(a.status, 'unknown');
    if (fn === registryFn && args.maxPairs === 0) assert.ok(a.reasons.includes('maxPairs'));
    if (fn === registryFn && args.maxEdges === 0) assert.ok(a.reasons.includes('maxEdges'));
    assert.equal(trustText(a), common);
    assert.notStrictEqual(a.limitations, b.limitations);
    a.limitations.push('caller mutation');
    assert.ok(!b.limitations.includes('caller mutation'));
  }
});

test('widget tree diff budget outcomes preserve independent common trust limitations', async () => {
  const fn = (await import(`../../tools/ue427/src/reading/recipes/offline/widget-tree-diff.mjs`)).diffWidgetTrees;
  const args = cases.find(([path]) => path === 'reading/recipes/offline/widget-tree-diff')[2];
  assert.throws(() => fn({ ...args, maxInputBytes: 0 }), RangeError);
  for (const options of [{ maxWidgets: 0 }, { maxChanges: 0 }]) {
    const budgetArgs = { ...args, ...options };
    const first = fn(budgetArgs), second = fn(budgetArgs);
    assert.equal(first.complete, false);
    assert.equal(first.truncated, true);
    assert.equal(trustText(first), common);
    assert.equal(trustText(second), common);
    assert.notStrictEqual(first.limitations, second.limitations);
    first.limitations.push('caller mutation');
    assert.ok(!second.limitations.includes('caller mutation'));
    assert.ok(!fn(budgetArgs).limitations.includes('caller mutation'));
  }
});

test('world render diff budget outcomes preserve independent common trust limitations', async () => {
  const fn = (await import(`../../tools/ue427/src/reading/recipes/offline/world-render-diff.mjs`)).diffWorldRender;
  const receipt = structuredClone(world);
  receipt.capabilities = ['editor_world_v1', 'editor_world_components_v1'];
  const transform = { translation: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
  receipt.world.levels = [{ object_path: 'level', package_name: '/Game/Map', actors: [{ object_path: 'actor', class_path: 'Actor', root_component_path: '', ...transform, components: [{ object_path: 'component', class_path: 'Primitive', registered: true, scene: null }] }] }];
  const args = { ...worldArgs, before: json(receipt), after: json(receipt) };
  const bytes = Buffer.byteLength(args.before, 'utf8') + Buffer.byteLength(args.after, 'utf8');
  const within = fn({ ...args, maxInputBytes: bytes });
  assert.equal(within.input_bytes, bytes);
  assert.equal(within.truncated, false);
  assert.equal(trustText(within), common);
  assert.throws(() => fn({ ...args, maxInputBytes: bytes - 1 }), RangeError);
  assert.throws(() => fn({ ...args, before: 'not json', maxInputBytes: 1 }), RangeError);
  assert.throws(() => fn({ ...args, before: 'not json' }), SyntaxError);
  for (const [option, reason] of [['maxActors', 'budget_actors'], ['maxComponents', 'budget_components'], ['maxChanges', 'budget_changes']]) {
    const budgetArgs = { ...args, [option]: 0 };
    const first = fn(budgetArgs), second = fn(budgetArgs);
    assert.equal(first.truncated, true);
    assert.ok(first.reasons.includes(reason));
    assert.equal(trustText(first), common);
    assert.equal(trustText(second), common);
    assert.notStrictEqual(first.limitations, second.limitations);
    first.limitations.push('caller mutation');
    assert.ok(!second.limitations.includes('caller mutation'));
    assert.ok(!fn(budgetArgs).limitations.includes('caller mutation'));
  }
});

test('world scene visibility diff budget outcomes preserve independent common trust limitations', async () => {
  const fn = (await import(`../../tools/ue427/src/reading/recipes/offline/world-scene-visibility-diff.mjs`)).diffWorldSceneVisibility;
  const before = structuredClone(world);
  before.capabilities = ['editor_world_v1', 'editor_world_components_v1', 'editor_world_scene_visibility_v1'];
  const transform = { translation: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
  before.world.levels = [{ object_path: 'level', package_name: '/Game/Map', actors: [{ object_path: 'actor', class_path: 'Actor', root_component_path: '', ...transform, components: [{ object_path: 'component', class_path: 'SceneComponent', registered: true, scene: { attach_parent_path: '', attach_socket_name: '', cached_world_transform: transform, visible_flag: true, hidden_in_game: false } }] }] }];
  const after = structuredClone(before);
  after.world.levels[0].actors[0].components[0].scene.visible_flag = false;
  const args = { ...worldArgs, before: json(before), after: json(after) };
  const bytes = Buffer.byteLength(args.before, 'utf8') + Buffer.byteLength(args.after, 'utf8');
  const normal = fn({ ...args, maxInputBytes: bytes });
  assert.equal(normal.input_bytes, bytes);
  assert.equal(normal.truncated, false);
  assert.equal(normal.changes.length, 1);
  assert.equal(trustText(normal), common);
  assert.throws(() => fn({ ...args, maxInputBytes: bytes - 1 }), RangeError);
  assert.throws(() => fn({ ...args, before: 'not json', maxInputBytes: 1 }), RangeError);
  assert.throws(() => fn({ ...args, before: 'not json' }), SyntaxError);
  for (const [option, reason] of [['maxActors', 'budget_actors'], ['maxComponents', 'budget_components'], ['maxChanges', 'budget_changes']]) {
    const budgetArgs = { ...args, [option]: 0 };
    const first = fn(budgetArgs), second = fn(budgetArgs);
    assert.equal(first.truncated, true);
    assert.ok(first.reasons.includes(reason));
    assert.equal(trustText(first), common);
    assert.equal(trustText(second), common);
    assert.notStrictEqual(first.limitations, second.limitations);
    first.limitations.push('caller mutation');
    assert.ok(!second.limitations.includes('caller mutation'));
    assert.ok(!fn(budgetArgs).limitations.includes('caller mutation'));
  }
});

test('world relative transform diff retains independent trust limitations for normal and truncated results', async () => {
  const fn = (await import(`../../tools/ue427/src/reading/recipes/offline/world-relative-transform-diff.mjs`)).diffWorldRelativeTransform;
  const before = structuredClone(world);
  before.capabilities = ['editor_world_v1', 'editor_world_components_v1', 'editor_world_scene_flags_v1', 'editor_world_relative_transform_v1'];
  const transform = { translation: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
  before.world.levels = [{ object_path: 'level', package_name: '/Game/Map', actors: [{ object_path: 'actor', class_path: 'Actor', root_component_path: '', ...transform, components: [{ object_path: 'component', class_path: 'SceneComponent', registered: true, scene: { attach_parent_path: '', attach_socket_name: '', cached_world_transform: transform, absolute_location: true, absolute_rotation: false, absolute_scale: true, mobility: 'movable', relative_transform: { location: [1, 2, 3], rotation: [0, 0, 0], scale: [1, 1, 1] } } }] }] }];
  const after = structuredClone(before);
  after.world.levels[0].actors[0].components[0].scene.relative_transform.location[0] = 4;
  const args = { ...worldArgs, before: json(before), after: json(after) };
  const bytes = Buffer.byteLength(args.before, 'utf8') + Buffer.byteLength(args.after, 'utf8');
  const normal = fn({ ...args, maxInputBytes: bytes });
  assert.equal(normal.input_bytes, bytes);
  assert.equal(normal.truncated, false);
  assert.equal(normal.changes.length, 1);
  assert.equal(trustText(normal), common);
  assert.throws(() => fn({ ...args, maxInputBytes: bytes - 1 }), RangeError);
  for (const [options, reason] of [[{}, null], [{ maxActors: 0 }, 'budget_actors'], [{ maxComponents: 0 }, 'budget_components'], [{ maxChanges: 0 }, 'budget_changes']]) {
    const callArgs = { ...args, ...options };
    const first = fn(callArgs), second = fn(callArgs);
    assert.equal(first.truncated, reason !== null);
    if (reason) assert.ok(first.reasons.includes(reason));
    assert.equal(trustText(first), common);
    assert.equal(trustText(second), common);
    assert.notStrictEqual(first.limitations, second.limitations);
    first.limitations.push('caller mutation');
    assert.ok(!second.limitations.includes('caller mutation'));
    assert.ok(!fn(callArgs).limitations.includes('caller mutation'));
  }
});

test('data table field index retains independent trust limitations for observed, unknown and budget results', async () => {
  const fn = (await import(`../../tools/ue427/src/reading/recipes/offline/data-table-field-index.mjs`)).indexDataTableFields;
  const receipt = structuredClone(dataTable);
  receipt.data.schema_identity = { is_user_defined_struct: true, identity_valid: true, struct_guid: id(1), fields: [{ name: 'Speed', guid: id(2), identity_valid: true }] };
  const text = json(receipt);
  const bytes = Buffer.byteLength(text, 'utf8');
  const args = { text, project: receipt.project, session: receipt.session, asset: receipt.asset, build: receipt.build_id, requestId: receipt.request_id, rowName: 'Example', maxInputBytes: bytes, maxFields: 10 };
  const normal = fn(args);
  assert.deepEqual(normal.fields.map(field => field.status), ['observed_name_match']);
  assert.equal(normal.input_bytes, bytes);
  assert.equal(normal.truncated, false);
  assert.throws(() => fn({ ...args, maxInputBytes: bytes - 1 }), RangeError);
  for (const [options, statuses, truncated] of [[{}, ['observed_name_match'], false], [{ rowName: 'Missing' }, ['unknown'], false], [{ maxFields: 0 }, [], true]]) {
    const callArgs = { ...args, ...options };
    const first = fn(callArgs), second = fn(callArgs);
    assert.deepEqual(first.fields.map(field => field.status), statuses);
    assert.equal(first.truncated, truncated);
    assert.equal(trustText(first), common);
    assert.equal(trustText(second), common);
    assert.notStrictEqual(first.limitations, second.limitations);
    first.limitations.push('caller mutation');
    assert.ok(!second.limitations.includes('caller mutation'));
    assert.ok(!fn(callArgs).limitations.includes('caller mutation'));
  }
});

test('data asset field index retains independent trust limitations for observed, unknown and budget results', async () => {
  const fn = (await import(`../../tools/ue427/src/reading/recipes/offline/data-asset-field-index.mjs`)).indexDataAssetFields;
  const receipt = structuredClone(dataAsset);
  const text = json(receipt);
  const bytes = Buffer.byteLength(text, 'utf8');
  const args = { text, project: receipt.project, session: receipt.session, asset: receipt.asset, build: receipt.build_id, requestId: receipt.request_id, maxInputBytes: bytes, maxFields: 10 };
  const unknown = structuredClone(receipt);
  unknown.data.schema_complete = false;
  assert.equal(fn(args).input_bytes, bytes);
  assert.throws(() => fn({ ...args, maxInputBytes: bytes - 1 }), RangeError);
  for (const [options, fields, truncated] of [
    [{}, [{ name: 'Speed', schema_type: 'FloatProperty', array_dim: 1, status: 'observed_name_match' }], false],
    [{ text: json(unknown), maxInputBytes: Buffer.byteLength(json(unknown), 'utf8') }, [{ name: 'Speed', schema_type: 'FloatProperty', array_dim: 1, status: 'unknown' }], false],
    [{ maxFields: 0 }, [], true],
  ]) {
    const callArgs = { ...args, ...options };
    const first = fn(callArgs), second = fn(callArgs);
    assert.deepEqual(first.fields, fields);
    assert.equal(first.truncated, truncated);
    assert.equal(trustText(first), common);
    assert.equal(trustText(second), common);
    assert.notStrictEqual(first.limitations, second.limitations);
    first.limitations.push('caller mutation');
    assert.ok(!second.limitations.includes('caller mutation'));
    assert.ok(!fn(callArgs).limitations.includes('caller mutation'));
  }
});

test('Niagara serialized output budget includes trust text and rejects an insufficient budget', async () => {
  const fn = (await import(`../../tools/ue427/src/reading/recipes/offline/niagara-structure-index.mjs`)).indexNiagaraStructure;
  const result = fn(structuredClone(niagaraArgs));
  const text = trustText(result);
  const encoded = Buffer.byteLength(json(result), 'utf8');
  assert.ok(encoded > Buffer.byteLength(text, 'utf8'));
  assert.deepEqual(fn({ ...structuredClone(niagaraArgs), maxOutputBytes: encoded }), result);
  assert.throws(() => fn({ ...structuredClone(niagaraArgs), maxOutputBytes: Buffer.byteLength(text, 'utf8') - 1 }), RangeError);
});
