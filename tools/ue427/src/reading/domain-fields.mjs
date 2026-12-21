export const materialFieldSets = Object.freeze({
  material: ['MaterialDomain', 'BlendMode', 'ShadingModel', 'ShadingModels', 'TwoSided', 'OpacityMaskClipValue', 'bUseMaterialAttributes'],
  expression: ['ParameterName', 'ExpressionGUID', 'DefaultValue', 'Texture', 'MaterialFunction', 'Declaration', 'DeclarationGuid'],
  instance: ['ScalarParameterValues', 'VectorParameterValues', 'TextureParameterValues', 'RuntimeVirtualTextureParameterValues', 'FontParameterValues', 'BasePropertyOverrides'],
  static_parameters: ['StaticSwitchParameters', 'StaticComponentMaskParameters', 'TerrainLayerWeightParameters', 'MaterialLayersParameters'],
});
export const niagaraFieldSets = Object.freeze({
  node: ['FunctionScript', 'SelectedScriptVersion', 'FunctionDisplayName', 'Signature', 'ScriptType', 'ScriptTypeId'],
  script: ['Usage', 'UsageId', 'ExposedVersion', 'bVersioningEnabled', 'RapidIterationParameters'],
  script_version: ['Version', 'Source'],
  emitter: ['bLocalSpace', 'bDeterminism', 'RandomSeed', 'SimTarget', 'FixedBounds', 'SpawnScriptProps', 'UpdateScriptProps', 'EmitterSpawnScriptProps', 'EmitterUpdateScriptProps', 'EventHandlerScriptProps', 'SimulationStages', 'RendererProperties', 'GraphSource'],
  renderer: ['bIsEnabled', 'Material', 'Meshes', 'OverrideMaterials', 'FacingMode', 'Alignment', 'SortMode', 'SubImageSize', 'PositionBinding', 'ColorBinding', 'VelocityBinding', 'RendererVisibilityTag'],
  system: ['ExposedParameters', 'SystemSpawnScript', 'SystemUpdateScript', 'bFixedBounds', 'FixedBounds'],
  emitter_handle: ['Id', 'Name', 'bIsEnabled', 'Instance'],
});
