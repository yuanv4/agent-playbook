import { materialFieldSets } from '../../src/reading/domain-fields.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Static text checks can false-pass; they do not execute or prove native runtime behavior.
// The material view's wire facts live in ViewContract/RecipeParameters,
// its guarded load in AssetResolver, and its payload in MaterialInspection.
const dir = fileURLToPath(new URL('../../native/UE427EditorBridge/', import.meta.url));
const querySourceDir = fileURLToPath(new URL('../../native/QueryRecipes/Source/', import.meta.url));
const read = name => readFileSync(['AssetResolver.cpp', 'MaterialInspection.cpp'].includes(name) ? `${querySourceDir}${name}` : `${dir}Source/UE427EditorBridge/${name}`, 'utf8');
const contract = read('ViewContract.cpp');
const gate = readFileSync(`${querySourceDir}RecipeParameters.cpp`, 'utf8');
const dispatcher = readFileSync(`${querySourceDir}RecipeDispatch.cpp`, 'utf8');
const resolver = read('AssetResolver.cpp');
const material = read('MaterialInspection.cpp');

test('MaterialOps gates parameter identity before loading materials for reads or edits', () => {
  const ops = file => readFileSync(new URL('../../native/OpsModules/MaterialOps/' + file, import.meta.url), 'utf8');
  const batch = ops('MaterialBatch.cpp');
  assert.match(batch, /bool ReadMaterialStructure\([^]*Resolve\(Asset\)[^]*bool ExecuteMaterialBatch\([^]*Resolve\(Asset\)/);
  const entry = ops('MaterialOpsEntry.cpp');
  assert.match(entry, /material_requires_session[^]*invalid_material_fields[^]*invalid_material_target/);
  assert.match(entry, /invalid_material_name[^]*invalid_material_kind[^]*invalid_material_identity[^]*ParseMaterialBatch\([^]*invalid_material_batch/);
  assert.match(entry, /Index == -1[^]*Request\.Kind != TEXT\("static_switch"\)[^]*Index >= 0 && Index < 4 && Index == FMath::FloorToDouble\(Index\)/);
});

test('material protocol is distinct and rejects every filter', () => {
  for (const token of ['material_inspect_v1', 'ue427-material-report-v1']) assert.ok(contract.includes(token), token);
  for (const error of ['member_names_not_valid_for_material', 'property_names_require_defaults_or_data', 'row_names_require_data']) {
    assert.ok(gate.includes(`TEXT("${error}")`), error);
  }
  assert.match(material, /bool InspectMaterialAsset\(/);
  assert.match(dispatcher, /void DispatchMaterial\(const FRecipeRequest&/);
  assert.match(readFileSync(new URL('../../native/Shared/ReflectedFields.h', import.meta.url), 'utf8'), /FReadFieldSets/);
  assert.ok(contract.includes('local-material-properties-expression-inputs-or-instance-overrides'));
});

test('material resolution preserves resident assets and fails closed on nonresident loads', () => {
  const branch = /void DispatchMaterial\([^]*?\n\}/.exec(dispatcher)?.[0];
  assert.ok(branch, 'material dispatcher exists');
  assert.match(branch, /FResolvedAsset Resolved = ResolveAsset\(ObjectPathForPackage\(Request\.Asset\), Request\.bLoadIfNeeded\);\s*WriteResidency\(Receipt\.Get\(\), Resolved\);\s*if \(!Resolved\.ErrorCode\.IsEmpty\(\)\)\s*\{\s*Receipt\.Fail\(Resolved\.ErrorCode, TEXT\("unsupported"\)\);\s*return;\s*\}/);
  assert.match(resolver, /if \(!Resolved\.Asset\) Resolved\.ErrorCode = TEXT\("asset_not_loaded"\);\s*return Resolved;/);
  assert.match(resolver, /if \(!Resolved\.Asset && bLoadIfNeeded\)\s*\{[^}]*Resolved\.ErrorCode = TEXT\("asset_loading_disabled_pending_registry_synchronization"\);\s*return Resolved;/);
  assert.doesNotMatch(resolver, /GetAssetByObjectPath|StaticLoadObject|LoadObject\s*</);
  assert.match(resolver, /Resolved\.Asset = FindObject<UObject>\(nullptr, \*ObjectPath\)/);
  assert.match(resolver, /Resolved\.bWasLoaded = Resolved\.Asset != nullptr/);
  assert.match(material, /if \(!Material && !Instance\) \{ Error=TEXT\("unsupported_material_type"\); return false; \}/);
  assert.match(material, /bool InspectMaterialAsset\(const FResolvedAsset&/);
  assert.doesNotMatch(material, /GetAssetByObjectPath|StaticLoadObject|if \(!Asset && bLoadIfNeeded\)/);
  assert.doesNotMatch(resolver, /MarkPackageDirty|->Modify\(/);
});

test('material reader keeps residency and envelope out but payload facts in', () => {
  for (const field of ['load_if_needed', 'was_loaded', 'loaded_by_request', 'report_version', 'capabilities', 'complete_for_scope', 'scope', 'limitations']) {
    assert.ok(!material.includes(`TEXT("${field}")`), field);
  }
  for (const field of ['asset', 'asset_class', 'dirty', 'asset_kind', 'partial', 'material']) assert.ok(material.includes(`TEXT("${field}")`), field);
  assert.match(dispatcher, /Receipt\.CompleteEnvelope\(Contract, !bPartial\)/);
  assert.match(contract, /bCompleteAlwaysTrue = false/);
});

// Static source regressions only: these do not prove native runtime behavior.
test('local-only report retains overrides and explicit semantic omissions', () => {
  for (const field of ['properties', 'expressions', 'inputs', 'parent', 'local_overrides', 'base_property_overrides', 'static_parameters', 'partial']) {
    assert.ok(material.includes(`TEXT("${field}")`), field);
  }
  assert.match(material, /GetStaticParameters\(\)/);
  for (const field of ['StaticSwitchParameters', 'StaticComponentMaskParameters', 'TerrainLayerWeightParameters', 'MaterialLayersParameters']) assert.ok(materialFieldSets.static_parameters.includes(field), field);
  assert.match(material, /ReflectedFields::EchoFieldSets\(FieldSets, Report\)/);
  assert.match(material, /ReflectedFields::Collect\(FStaticParameterSet::StaticStruct\(\),&Static,ReflectedFields::FieldSet\(FieldSets,TEXT\("static_parameters"\)\)/);
  assert.doesNotMatch(material, /GetStaticParameterValues\s*\(|ProcessEvent\s*\(|GetExpressionInputForProperty\s*\(|GetInputs\s*\(|ExportText\s*\(|SavePackage\s*\(/);
  // Reflected values (and their explicit omissions) come from the shared writer; the
  // reader keeps only its own input-container cycle marker.
  assert.match(material, /R\.Writer\.Omit\(TEXT\("field_unavailable"\)\)/);
  assert.match(material, /cyclic_input_container/);
  assert.match(material, /ActiveInputs\.Pop\(false\)/);
  assert.match(material, /T && !Seen\.Contains\(T\)/);
  assert.match(material, /FReflectedValueWriter Writer/);
  assert.doesNotMatch(material, /edge_or_budget_limit|output_budget|depth_limit|struct_field_limit|expression_limit|\bDepth\b|FMath::Min/);
  assert.doesNotMatch(material, /(?:\.Num\(\)|\.Len\(\)|\.GetMaxIndex\(\)|->ArrayDim|\bCount|\bIndex)\s*[<>]=?\s*(?:[2-9]\d*|1\d+)/);
  assert.doesNotMatch(material, /CastField<F(?:Bool|Enum|Numeric|Str|Name|Text|Map|Set)Property>|FJsonValueBoolean|FJsonValueNumber|text_unavailable|cyclic_value|nonfinite/);
});

test('graph reference identities and intentionally narrow scope stay explicit', () => {
  for (const field of ['Declaration', 'DeclarationGuid']) assert.ok(materialFieldSets.expression.includes(field), field);
  for (const field of ['InputName', 'ExpressionInputId']) assert.ok(material.includes(`TEXT("${field}")`), field);
  assert.match(material, /ReflectedFields::FieldSet\(FieldSets,TEXT\("expression"\)\)/);
  // Narrow-scope limitation text is contract payload now, not reader payload.
  assert.ok(!material.includes('not a complete graph reconstruction'));
  assert.ok(contract.includes('not a complete graph reconstruction'));
});
