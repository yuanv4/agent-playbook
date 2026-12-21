/**
 * Shared receipt corpus. These are hand-written representatives of the native
 * report shapes, used by the documentation projection test (and available to
 * future wire-contract tests) so guide field names cannot drift from the
 * reports the bridge actually emits.
 */
import { BUILD_ID } from '../../tools/ue427/src/contract/wire.mjs';

const envelope = {
  schema: 'ue427-editor-receipt-v1', request_id: 'fixture', project: 'C:/Fixture/Fixture.uproject',
  session: 'fixture-session', source: 'editor_memory', status: 'ok', asset: '/Game/Test.Test',
  load_if_needed: true, was_loaded: true, loaded_by_request: false, dirty: false,
};
const blueprintCaps = ['blueprint_defaults_v1', 'data_assets_v1', 'material_inspect_v1', 'member_name_filter', 'animations', 'inherited_contracts', 'graph_node_identity_v1', 'load_if_needed_v1'];

export const full = {
  ...envelope,
  asset: '/Game/BP_Test.BP_Test', asset_class: '/Script/Engine.Blueprint', blueprint_type: 0,
  parent_class: '/Script/Engine.Actor', view: 'full', report_version: 'ue427-editor-report-v2',
  build_id: BUILD_ID, capabilities: blueprintCaps, complete_for_scope: true,
  scope: 'loaded-blueprint-generated-functions-selected-inherited-contracts-graphs-umg-tree-slots-canvas-text-and-widget-animations',
  generated_functions: [{ name: 'ReceiveBeginPlay', path: '/Game/BP_Test.BP_Test:ReceiveBeginPlay', flags_hex: '0x1CC22000', parameters: [{ name: 'Input', type: 'int32' }] }],
  contract_members: [{ name: 'ReceiveBeginPlay', declaration_class: '/Script/Engine.Actor', inherited: true, property_type: 'function', parameters: [] }],
  graphs: [{ name: 'EventGraph', nodes: [{ path: '/Game/BP_Test.BP_Test:EventGraph.K2Node_Event_0', name: 'Event BeginPlay', pins: [{ name: 'Then', direction: 'output', category: 'exec', default_value: '', links: [] }] }] }],
  widgets: [{ name: 'RootCanvas', class: '/Script/UMG.CanvasPanel', panel_parent: '', children: ['TextBlock_0'], slot_class: '', offsets: { left: 0, top: 0, right: 0, bottom: 0 }, anchors: {} }],
  animations: [{ object_name: 'FadeIn', movie_scene_path: '/Game/BP_Test.BP_Test:FadeIn', declaration_class: '/Game/BP_Test.BP_Test_C' }],
  graph_count: 1, node_count: 1, pin_count: 1, animation_count: 1,
};

export const defaults = {
  ...envelope,
  asset: '/Game/BP_Test.BP_Test', asset_class: '/Script/Engine.Blueprint', view: 'defaults',
  report_version: 'ue427-editor-report-v2', build_id: BUILD_ID, capabilities: blueprintCaps,
  complete_for_scope: true, scope: 'existing-generated-cdo-and-stored-scs-effective-templates-selected-properties-and-override-records',
  limitations: ['Existing generated-class/CDO snapshot only.'],
  requested_property_names: ['Tags'], unmatched_property_names: [], unexamined_property_names: [],
  defaults: {
    generated_class: '/Game/BP_Test.BP_Test_C', blueprint_status: 0,
    freshness: 'status_up_to_date_not_independently_recompiled', inheritable_components_enabled: true,
    scs_available: true, class_cycle_detected: false,
    class_chain: ['/Game/BP_Test.BP_Test_C', '/Script/Engine.Actor'],
    cdo: {
      available: true, path: '/Game/BP_Test.BP_Test_C.Default__BP_Test_C', baseline_path: '/Script/Engine.Actor.Default__Actor',
      properties: [{ name: 'Tags', declaration_owner: '/Script/Engine.Actor', type: 'ArrayProperty', value: [], differs_from_parent: false, value_budget_incomplete: false }],
    },
    components: [{
      kind: 'scs_template', variable_name: 'Root', inherited: false,
      effective_template: {
        available: true, path: '/Game/BP_Test.BP_Test_C.Root', baseline_path: '',
        properties: [{ name: 'bHidden', declaration_owner: '/Script/Engine.Actor', type: 'BoolProperty', value: false, differs_from_parent: false }],
      },
    }],
    override_records: [],
  },
};

export const dataTable = {
  ...envelope,
  asset: '/Game/Data/DT_Test.DT_Test', asset_class: '/Script/Engine.DataTable', view: 'data',
  report_version: 'ue427-data-report-v1', build_id: BUILD_ID, capabilities: ['data_assets_v1', 'load_if_needed_v1'],
  asset_kind: 'data_table', complete_for_scope: true, scope: 'data-asset-instance-or-ordinary-data-table-reflection',
  limitations: ['Reflected instance or ordinary DataTable rows only.'],
  requested_row_names: ['Example'], unmatched_row_names: [], unexamined_row_names: [],
  requested_property_names: ['Speed'], unmatched_property_names: [], unexamined_property_names: [],
  data: {
    row_struct: '/Game/Data/DT_Test.DT_Test:Row', schema_complete: true, budget_exhausted: false,
    row_count: 1, rows_truncated: false,
    schema: [{ name: 'Speed', type: 'FloatProperty', array_dim: 1 }],
    rows: [{ name: 'Example', properties: [{ name: 'Speed', value: 1.5 }] }],
  },
};

export const dataAsset = {
  ...envelope,
  asset: '/Game/Data/DA_Test.DA_Test', asset_class: '/Game/Data/DA_Test.DA_Test_C', view: 'data',
  report_version: 'ue427-data-report-v1', build_id: BUILD_ID, capabilities: ['data_assets_v1', 'load_if_needed_v1'],
  asset_kind: 'data_asset', complete_for_scope: true, scope: 'data-asset-instance-or-ordinary-data-table-reflection',
  limitations: ['Reflected instance or ordinary DataTable rows only.'],
  requested_property_names: ['Speed'], unmatched_property_names: [], unexamined_property_names: [],
  data: { schema_complete: true, budget_exhausted: false, schema: [{ name: 'Speed', type: 'FloatProperty', array_dim: 1 }], properties: [{ name: 'Speed', value: 1.5 }] },
};

export const material = {
  ...envelope,
  asset: '/Game/Materials/M_Test.M_Test', asset_class: '/Script/Engine.Material', view: 'material',
  report_version: 'ue427-material-report-v1', build_id: BUILD_ID, capabilities: ['material_inspect_v1', 'load_if_needed_v1'],
  asset_kind: 'material', complete_for_scope: true, scope: 'local-material-properties-expression-inputs-or-instance-overrides',
  limitations: ['Only authored local data and references are read.'],
  material: {
    partial: false, properties: { MaterialDomain: 'MD_Surface', BlendMode: 'BLEND_Opaque' },
    expressions: [{ path: '/Game/Materials/M_Test.M_Test:Expression_0', class: 'MaterialExpressionScalarParameter', guid: '00000000-0000-0000-0000-000000000000', parameters: { ParameterName: 'Roughness' }, inputs: [] }],
    inputs: [{ name: 'Roughness', link: { Expression: '/Game/Materials/M_Test.M_Test:Expression_0', OutputIndex: '0' } }],
  },
};

export const materialInstance = {
  ...envelope,
  asset: '/Game/Materials/MI_Test.MI_Test', asset_class: '/Script/Engine.MaterialInstanceConstant', view: 'material',
  report_version: 'ue427-material-report-v1', build_id: BUILD_ID, capabilities: ['material_inspect_v1', 'load_if_needed_v1'],
  asset_kind: 'material_instance', complete_for_scope: true, scope: 'local-material-properties-expression-inputs-or-instance-overrides',
  limitations: ['Only authored local data and references are read.'],
  material: {
    partial: false, parent: '/Game/Materials/M_Test.M_Test',
    local_overrides: { ScalarParameterValues: [], static_parameters: { StaticSwitchParameters: [], StaticComponentMaskParameters: [] } },
    base_property_overrides: { bOverride_BlendMode: false, BlendMode: 'BLEND_Opaque' },
  },
};

const niagaraEnvelope = {
  ...envelope, asset: '/Game/FX/NS_Test.NS_Test', asset_class: '/Script/Niagara.NiagaraSystem', view: 'full',
  report_version: 'ue427-niagara-report-v2', build_id: BUILD_ID,
  capabilities: ['niagara_inspect_v1', 'niagara_selective_v1', 'load_if_needed_v1'],
  complete_for_scope: true, scope: 'selected-authored-niagara-reflection-sections-and-reachable-objects',
  limitations: ['Authored reflected snapshot only.'],
  requested_sections: ['system', 'emitters', 'renderers'], requested_object_paths: [], unmatched_object_paths: [],
};
const emitter = {
  path: '/Game/FX/NS_Test.NS_Test:Emitter_0', class: '/Script/Niagara.NiagaraEmitter', bLocalSpace: true, bDeterminism: false,
  RandomSeed: 0, SimTarget: 'CPUSim', FixedBounds: { bIsValid: false }, RendererProperties: [], unavailable_fields: [],
};
const script = {
  path: '/Game/FX/NS_Test.NS_Test:Emitter_0.SpawnScript', class: '/Script/Niagara.NiagaraScript',
  Usage: 'ParticleSpawnScript', UsageId: '00000000-0000-0000-0000-000000000000', ExposedVersion: 1,
  versions: [], legacy_source: '', legacy_graph_available: false, unavailable_fields: [],
};
const renderer = {
  path: '/Game/FX/NS_Test.NS_Test:Emitter_0.Renderer_0', class: '/Script/Niagara.NiagaraSpriteRendererProperties',
  bIsEnabled: true, Material: '/Game/FX/M_FX.M_FX', Meshes: [], RendererVisibilityTag: 0, unavailable_fields: [],
};
const graph = { path: '/Game/FX/NS_Test.NS_Test:Emitter_0.SpawnScript:NodeGraph', nodes: [] };

export const niagaraSystem = { ...niagaraEnvelope, asset_kind: 'niagara_system', niagara: { path: '/Game/FX/NS_Test.NS_Test', class: '/Script/Niagara.NiagaraSystem', emitter_handles: [{ path: emitter.path, class: emitter.class }], emitters: [emitter], scripts: [script], graphs: [graph], renderers: [renderer], partial: false } };
export const niagaraEmitter = { ...niagaraEnvelope, asset: emitter.path, asset_class: emitter.class, asset_kind: 'niagara_emitter', niagara: { path: emitter.path, class: emitter.class, emitters: [emitter], scripts: [script], graphs: [graph], renderers: [renderer], partial: false } };
export const niagaraScript = { ...niagaraEnvelope, asset: script.path, asset_class: script.class, asset_kind: 'niagara_script', niagara: { path: script.path, class: script.class, scripts: [script], graphs: [graph], partial: false } };

/** Guide file → representative receipt(s) for the fields that guide projects. */
export const guideFixtures = {
  'blueprint.md': [full, defaults],
  'widget-blueprint.md': [full],
  'data-asset.md': [dataAsset, dataTable],
  'material.md': [material, materialInstance],
  'niagara-system.md': [niagaraSystem, niagaraEmitter, niagaraScript],
};
