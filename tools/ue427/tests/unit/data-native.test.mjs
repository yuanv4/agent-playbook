import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Static text checks can false-pass; they do not execute or prove native runtime behavior.
// The data view's wire facts live in ViewContract/RecipeParameters,
// its guarded load in AssetResolver, and its payload in DataInspection.
const dir = fileURLToPath(new URL('../../native/UE427EditorBridge/', import.meta.url));
const querySourceDir = fileURLToPath(new URL('../../native/QueryRecipes/Source/', import.meta.url));
const moved = new Set(['AssetResolver.cpp', 'DataInspection.cpp', 'NiagaraInspection.cpp', 'NiagaraInspection.h']);
const read = name => readFileSync(moved.has(name) ? `${querySourceDir}${name}` : `${dir}Source/UE427EditorBridge/${name}`, 'utf8');
const contract = read('ViewContract.cpp');
const gate = readFileSync(`${querySourceDir}RecipeParameters.cpp`, 'utf8');
const dispatcher = readFileSync(`${querySourceDir}RecipeDispatch.cpp`, 'utf8');
const resolver = read('AssetResolver.cpp');
const data = read('DataInspection.cpp');

test('DataOps owns load-capable data reads and edits through the same resolver', () => {
  const ops = file => readFileSync(new URL('../../native/OpsModules/DataOps/' + file, import.meta.url), 'utf8');
  assert.match(ops('DataStructure.cpp'), /bool ReadDataStructure\([^]*ResolveDataAssetTarget\(ObjectPath\)/);
  assert.match(ops('DataBatchExecution.cpp'), /bool ExecuteDataBatch\([^]*ResolveDataAssetTarget\(ObjectPath\)[^]*ExecuteDataBatchOnResident\(/);
  assert.match(ops('DataAssetResolver.cpp'), /GetAssetByObjectPath\([^]*LoadObject</);
  const entry = ops('DataOpsEntry.cpp');
  assert.match(entry, /data_read_requires_session[^]*invalid_data_read_fields[^]*invalid_data_read_target[^]*invalid_data_row/);
  assert.match(entry, /batch_requires_session[^]*invalid_batch_fields[^]*ParseDataBatch\([^]*invalid_data_batch/);
});

test('data routing and validation use shared contracts', () => {
  for (const token of ['data_assets_v1', 'ue427-data-report-v1']) assert.ok(contract.includes(token), token);
  for (const error of ['invalid_row_names', 'row_names_require_data', 'property_names_require_defaults_or_data']) {
    assert.ok(gate.includes(`TEXT("${error}")`), error);
  }
  for (const limitation of ['Reflected instance or ordinary DataTable rows only', 'maps and sets have no stable ordering']) {
    assert.ok(contract.includes(limitation), limitation);
  }
  assert.match(data, /bool InspectDataAsset\(/);
  assert.match(dispatcher, /void DispatchData\(/);
});

test('data resolution fails closed for nonresident loads', () => {
  const branch = /void DispatchData\([^]*?\n\}/.exec(dispatcher)?.[0];
  assert.ok(branch, 'data dispatcher exists');
  assert.match(branch, /FResolvedAsset Resolved = ResolveAsset\(ObjectPathForPackage\(Request\.Asset\), Request\.bLoadIfNeeded\);\s*WriteResidency\(Receipt\.Get\(\), Resolved\);\s*if \(!Resolved\.ErrorCode\.IsEmpty\(\)\)\s*\{\s*Receipt\.Fail\(Resolved\.ErrorCode, TEXT\("unsupported"\)\);\s*return;\s*\}/);
  assert.match(resolver, /if \(!Resolved\.Asset\) Resolved\.ErrorCode = TEXT\("asset_not_loaded"\);\s*return Resolved;/);
  assert.match(resolver, /if \(!Resolved\.Asset && bLoadIfNeeded\)\s*\{[^}]*Resolved\.ErrorCode = TEXT\("asset_loading_disabled_pending_registry_synchronization"\);\s*return Resolved;/);
  assert.doesNotMatch(resolver, /GetAssetByObjectPath|StaticLoadObject|LoadObject\s*</);
  assert.match(data, /if \(!Table && !Asset->IsA<UDataAsset>\(\)\) \{ Error=TEXT\("unsupported_data_asset_type"\); return false; \}/);
  assert.match(data, /bool InspectDataAsset\(const FResolvedAsset&/);
  assert.doesNotMatch(data, /GetAssetByObjectPath|StaticLoadObject|FindObject<UObject>|bLoadIfNeeded\)/);
});

test('data inspection guards types and row failures without asset traversal caps', () => {
  for (const token of ['unsupported_data_table_subclass', 'row_names_require_data_table', 'data_table_row_struct_missing', 'data_table_null_row', 'requested_property_names', 'unmatched_property_names', 'unexamined_property_names', 'requested_row_names', 'unmatched_row_names', 'unexamined_row_names', 'rows_truncated', 'GetRowMap()', 'GetRowStruct()']) {
    assert.ok(data.includes(token), token);
  }
  assert.doesNotMatch(data, /output_budget|output_or_field_budget|string_limit|depth_limit|array_limit|map_limit|set_limit|struct_field_limit|\bBudget\s*\(|\bDepth\b|\bExhausted\b/);
  assert.doesNotMatch(data, /(?:\.Num\(\)|\.Len\(\)|\.GetMaxIndex\(\)|->ArrayDim)\s*[<>]=?\s*(?:[2-9]\d*|1\d+)/);
  assert.match(data, /SetBoolField\(TEXT\("rows_truncated"\),false\)/);
  // Reflected values and their explicit omissions come from the shared writer.
  assert.match(data, /FReflectedValueWriter Writer\(ReflectedValuePolicy\(EReflectedValueScope::Data\)\)/);
  assert.doesNotMatch(data, /CastField<F(?:Bool|Enum|Numeric|Str|Name|Text|Map|Set|SoftObject|WeakObject|LazyObject)Property>|FJsonValueBoolean|FJsonValueNumber|TEXT\("omitted"\)|text_unavailable|cyclic_value/);
  assert.doesNotMatch(data, /ExportText|GetDefaultObject|FindRow\s*\(|TryLoad\s*\(/);
});

test('data reports residency through the shared seam instead of writing it locally', () => {
  assert.match(dispatcher, /WriteResidency\(Receipt\.Get\(\), Resolved\)/);
  for (const field of ['load_if_needed', 'was_loaded', 'loaded_by_request', 'report_version', 'capabilities', 'complete_for_scope', 'scope', 'limitations']) {
    assert.ok(!data.includes(`TEXT("${field}")`), field);
  }
  for (const field of ['asset', 'asset_class', 'dirty', 'asset_kind', 'schema', 'properties', 'rows']) {
    assert.ok(data.includes(`TEXT("${field}")`), field);
  }
});

test('property and row filters avoid interning untrusted names and run before traversal', () => {
  const validation = gate.slice(gate.indexOf('const bool bMemberNamesValid'), gate.indexOf('Body->TryGetStringField(TEXT("asset")'));
  assert.match(validation, /ParseNameFilter\(/);
  assert.doesNotMatch(validation, /\bFName\b/);
  const selection = data.indexOf('ReflectedFields::Select(Type, PropertyNames, true)');
  const selected = data.indexOf('Selected.Add(P)');
  const readValue = data.indexOf('Writer.Write(P,P->ContainerPtrToValuePtr<void>(Container))');
  assert.ok(selection >= 0 && selection < selected && selected < readValue);
  assert.match(data, /for \(FProperty\* P:Selected\)/);
  assert.match(data, /FName Key\(\*Name,FNAME_Find\)/);
  const fields = readFileSync(new URL('../../native/Shared/ReflectedFields.cpp', import.meta.url), 'utf8');
  const select = fields.slice(fields.indexOf('TArray<FProperty*> Select('), fields.indexOf('TSharedRef<FJsonObject> Descriptor('));
  assert.doesNotMatch(select, /FName\s*\(/);
  assert.match(select, /GetName\(\)\.Equals\(Name,/);
  assert.match(data, /Name\.Equals\(Key\.ToString\(\),ESearchCase::IgnoreCase\) \? Map\.Find\(Key\) : nullptr/);
  assert.match(data, /AddRow\(Key,\*Found\)/);
});

test('Niagara stays optional for every non-Niagara view', () => {
  const build = readFileSync(`${dir}Source/UE427EditorBridge/UE427EditorBridge.Build.cs`, 'utf8');
  assert.doesNotMatch(build, /"Niagara(?:Editor)?"/);
  assert.match(read('NiagaraInspection.cpp'), /bool IsNiagaraAvailable\(\)/);
  assert.ok(read('NiagaraInspection.h').includes('No Niagara link dependency'));
  assert.ok(dispatcher.includes('IsNiagaraAvailable()'));
  assert.match(dispatcher, /Receipt\.Fail\(TEXT\("niagara_unavailable"\), TEXT\("unsupported"\)\)/);
});
