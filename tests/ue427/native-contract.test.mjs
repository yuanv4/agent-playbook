import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { BUILD_ID } from '../../tools/ue427/src/contract/wire.mjs';

// Static text checks can false-pass; this suite cannot compile or execute Unreal code.
// It pins architecture and security invariants, not exact implementation formatting.
const root = fileURLToPath(new URL('../../tools/ue427/native/UE427EditorBridge/', import.meta.url));
const sourceDir = `${root}Source/UE427EditorBridge/`;
const read = name => readFileSync(`${sourceDir}${name}`, 'utf8');
const descriptor = JSON.parse(readFileSync(`${root}UE427EditorBridge.uplugin`, 'utf8'));

const files = Object.fromEntries(
  readdirSync(sourceDir)
    .filter(name => name.endsWith('.cpp') || name.endsWith('.h'))
    .map(name => [name, read(name)]),
);
const recipeDir = fileURLToPath(new URL('../../tools/ue427/native/QueryRecipes/Source/', import.meta.url));
for (const name of readdirSync(recipeDir).filter(n => /\.(?:cpp|h)$/.test(n))) files[name] = readFileSync(`${recipeDir}${name}`, 'utf8');
const cppFiles = Object.keys(files).filter(name => name.endsWith('.cpp'));
const readerFiles = ['DataInspection.cpp', 'MaterialInspection.cpp', 'NiagaraInspection.cpp', 'BlueprintDefaults.cpp'];
const count = (name, pattern) => (files[name].match(pattern) ?? []).length;
const onlyFileWith = (pattern) => cppFiles.filter(name => count(name, pattern) > 0);

test('native grants and image exports require case-sensitive matches before loading code', () => {
  assert.match(files['NativeModule.h'], /Value\.Equals\(Expected, ESearchCase::CaseSensitive\)/);
  const action = files['ActionHost.cpp'];
  for (const key of ['requestId', 'epoch', 'session', 'slot', 'input', 'manifest', 'previousPin']) {
    assert.ok(action.includes('Matches(Grant, TEXT("' + key + '")'));
  }
  assert.ok(files['QueryHost.cpp'].includes('Matches(Grant, TEXT("manifestSha256")'));
  assert.match(files['QueryImagePolicy.cpp'], /!Name\.Equals\(Entry, ESearchCase::CaseSensitive\)/);
});

test('query identities use exact strings while Windows paths keep case-insensitive checks', () => {
  const host = files['QueryHost.cpp'];
  for (const [object, keys] of [
    ['Query', ['version']], ['Manifest', ['schema', 'engineBuildId']],
    ['Entry', ['session', 'engine', 'bridge', 'queryHash']], ['*Candidate', ['recipeId', 'queryHash']],
    ['Approved', ['engine', 'bridge', 'session']], ['*Artifact', ['sha256', 'engine', 'bridge', 'toolchain', 'policy']],
  ]) {
    for (const key of keys) assert.ok(host.includes('Matches(' + object + ', TEXT("' + key + '"),'), object + '.' + key);
  }
  assert.match(host, /Request\.Session\.Equals\(QuerySession, ESearchCase::CaseSensitive\)/);
  assert.match(host, /RequestedPath\.Equals\(Path, ESearchCase::IgnoreCase\)/);
  assert.match(host, /Matches\(Result, Key, Expected\)/);
});

test('locked image checks attributes of the opened file itself before reading bytes', () => {
  const image = files['NativeModule.h'];
  const open = image.indexOf('File = CreateFileW(');
  const readBytes = image.indexOf('ReadFile(File,');
  assert.ok(open >= 0 && readBytes > open);
  const guard = image.slice(open, readBytes);
  assert.match(guard, /FILE_FLAG_OPEN_REPARSE_POINT/);
  assert.match(guard, /!GetFileInformationByHandle\(File, &(\w+)\)\s*\|\|\s*\(\1\.dwFileAttributes & \(FILE_ATTRIBUTE_REPARSE_POINT \| FILE_ATTRIBUTE_DIRECTORY\)\)\) return false/);
});

test('first automation run checks the shared controller before changing test state', () => {
  const source = files['PlaySessionController.cpp'];
  const run = source.slice(source.indexOf('bool FPlaySessionController::ExecuteAutomationRun('), source.indexOf('bool FPlaySessionController::ExecuteAutomationStatus('));
  const check = run.indexOf('Controller->GetTestState()');
  assert.ok(run.indexOf('GetAutomationController()') >= 0 && run.indexOf('GetAutomationController()') < check);
  const refusal = run.indexOf('automation_already_running');
  assert.ok(refusal > check);
  for (const step of ['SetRequestedTestFilter(', 'AutoController = ', '->Init()', 'OnTestsRefreshed()', 'RequestAvailableWorkers(']) {
    assert.ok(run.indexOf(step) > refusal, step);
  }
});

test('plugin identity and build id are single-sourced from ViewContract.cpp', () => {
  assert.ok(Number.isSafeInteger(descriptor.Version) && descriptor.Version >= 18);
  const contract = files['ViewContract.cpp'];
  const nativeVersion = /PluginVersionLiteral\s*=\s*TEXT[(]"([^"]+)"[)]/.exec(contract)?.[1];
  assert.equal(nativeVersion, descriptor.VersionName, 'native plugin version must match the descriptor');
  assert.ok(contract.includes(`BuildIdLiteral = TEXT("${BUILD_ID}")`));
  // No other native source may hardcode a version or build id.
  for (const [name, text] of Object.entries(files)) {
    if (name === 'ViewContract.cpp') continue;
    assert.doesNotMatch(text, /0\.9\.[01]|UE427EditorBridge-0\.9\.[01]-/, name);
  }
  // The module log reads identity through the contract accessors.
  assert.match(files['UE427EditorBridge.cpp'], /BridgeIdentity::PluginVersion\(\)/);
  assert.match(files['UE427EditorBridge.cpp'], /BridgeIdentity::ModuleName\(\)/);
});

test('legacy readers stay resident-only and Blueprint loading uses its guarded seam', () => {
  assert.deepEqual(onlyFileWith(/StaticLoadObject\s*\(/g), []);
  assert.deepEqual(onlyFileWith(/LoadObject</g), ['BlueprintAssetResolver.cpp', 'DataAssetResolver.cpp', 'DataTablePersistenceProbeTests.cpp', 'MaterialBatch.cpp']);
  assert.match(files['DataTablePersistenceProbeTests.cpp'], /^#if WITH_DEV_AUTOMATION_TESTS/);
  assert.equal(count('DataTablePersistenceProbeTests.cpp', /LoadObject</g), 1);
  assert.deepEqual(onlyFileWith(/GetAssetByObjectPath\s*\(/g), ['BlueprintAssetResolver.cpp', 'DataAssetResolver.cpp', 'MaterialBatch.cpp']);
  const resolver = files['AssetResolver.cpp'];
  assert.match(resolver, /Resolved\.Asset = FindObject<UObject>\(nullptr, \*ObjectPath\);\s*Resolved\.bWasLoaded = Resolved\.Asset != nullptr;/);
  assert.match(resolver, /if \(!Resolved\.Asset && bLoadIfNeeded\)\s*\{[^}]*Resolved\.ErrorCode = TEXT\("asset_loading_disabled_pending_registry_synchronization"\);\s*return Resolved;/);
  assert.match(resolver, /if \(!Resolved\.Asset\) Resolved\.ErrorCode = TEXT\("asset_not_loaded"\);\s*return Resolved;/);
  const blueprint = /void DispatchBlueprint\([^]*?\n\}/.exec(files['RecipeDispatch.cpp'])?.[0];
  assert.ok(blueprint, 'DispatchBlueprint exists');
  assert.match(blueprint, /UBlueprint\* BP = FindObject<UBlueprint>\(nullptr, \*ObjectPathName\);\s*Resolved\.bWasLoaded = BP != nullptr;\s*Resolved\.Asset = BP;/);
  assert.match(blueprint, /if \(!BP\) Resolved\.ErrorCode = Request\.bLoadIfNeeded\s*\? TEXT\("asset_loading_disabled_pending_registry_synchronization"\)\s*:\s*TEXT\("asset_not_loaded"\);\s*WriteResidency\(Receipt\.Get\(\), Resolved\);\s*if \(!Resolved\.ErrorCode\.IsEmpty\(\)\)\s*\{\s*Receipt\.Fail\(Resolved\.ErrorCode\);\s*return;\s*\}/);
  assert.doesNotMatch(blueprint, /\b(?:StaticLoadObject|LoadObject|LoadPackage)\s*(?:<|\()/);
  assert.match(files['AssetResolver.h'], /void WriteResidency/);
  assert.deepEqual(onlyFileWith(/WriteResidency\(/g).sort(), ['AssetResolver.cpp', 'RecipeDispatch.cpp']);
});

test('recipe collectors report resolver errors with residency before returning', () => {
  const dispatcher = files['RecipeDispatch.cpp'];
  const views = ['Niagara', 'Material', 'Data'];
  for (const view of views) {
    const body = new RegExp(`void Dispatch${view}\\([^]*?\\n\\}`).exec(dispatcher)?.[0];
    assert.ok(body, `Dispatch${view} exists`);
    assert.match(body, new RegExp(`FResolvedAsset Resolved = ResolveAsset\\(ObjectPathForPackage\\(Request\\.Asset\\), Request\\.bLoadIfNeeded\\);\\s*WriteResidency\\(Receipt\\.Get\\(\\), Resolved\\);\\s*if \\(!Resolved\\.ErrorCode\\.IsEmpty\\(\\)\\)\\s*\\{\\s*Receipt\\.Fail\\(Resolved\\.ErrorCode, TEXT\\("unsupported"\\)\\);\\s*return;\\s*\\}`), view);
    if (view === 'Niagara') {
      assert.match(body, /if \(!IsNiagaraAvailable\(\)\)\s*\{\s*Receipt\.Fail\(TEXT\("niagara_unavailable"\), TEXT\("unsupported"\)\);\s*return;\s*\}\s*FResolvedAsset Resolved = ResolveAsset\(/);
    }
  }
});

test('legacy and disabled Registry requests fail closed before native dispatch', () => {
  const gate = files['RequestGate.cpp'];
  assert.match(gate, /if \(!bEdit\) return Reject\(TEXT\("legacy_read_operation_disabled"\)\)/);
  for (const value of ['registry', 'static_mesh', 'discover_registry', 'cached_registry_subpaths']) assert.ok(gate.includes(`TEXT("${value}")`), value);
  assert.match(gate, /return Reject\(TEXT\("query_domain_disabled"\)\)/);
  assert.doesNotMatch(files['Dispatcher.cpp'], /Dispatch(?:Blueprint|Data|Material|Niagara|World)\(/);
  assert.doesNotMatch(files['Dispatcher.cpp'], /\b(?:[A-Za-z_]\w*Registry\w*|Registry\w*)\s*\(/i);
});

test('status contract does not advertise disabled registry capabilities', () => {
  const contract = files['ViewContract.cpp'];
  const status = /TArray<const TCHAR\*>\s+StatusCapabilities\s*\(\s*\)\s*\{([\s\S]*?)\n\}/.exec(contract);
  assert.ok(status, 'status capabilities function exists');
  assert.match(contract, /Out\.Capabilities\s*=\s*StatusCapabilities\s*\(\s*\)/);
  const literals = [...status[1].matchAll(/TEXT\("([^"]+)"\)/g)].map(match => match[1]);
  for (const [identifier, value] of [...contract.matchAll(/const\s+TCHAR\s*\*\s*const\s+(\w+)\s*=\s*TEXT\("([^"]+)"\)/g)].map(match => [match[1], match[2]])) {
    if (new RegExp(`\\b${identifier}\\b`).test(status[1])) literals.push(value);
  }
  assert.ok(literals.includes('cpp_query_v1'), 'status advertises generic queries');
  for (const capability of ['asset_registry_v1', 'asset_registry_tags_v1', 'asset_registry_package_flags_v1', 'asset_registry_package_edges_v1', 'asset_registry_disk_size_v1', 'asset_registry_discovery_v1', 'asset_registry_discovery_tags_v1', 'asset_registry_discovery_class_filter_v1', 'asset_registry_cached_subpaths_v1']) {
    assert.ok(!literals.includes(capability), capability);
  }
});

test('shared resolver never calls registry or loads assets', () => {
  const resolver = files['AssetResolver.cpp'];
  assert.doesNotMatch(resolver, /\b(?:[A-Za-z_]\w*Registry\w*|Registry\w*)\s*(?:\(|::|->|\.)/i);
  assert.doesNotMatch(resolver, /\b(?:StaticLoadObject|LoadObject|LoadPackage)\s*(?:<|\()/);
  assert.match(resolver, /FindObject\s*<\s*UObject\s*>\s*\(/);
});

test('one canonical reflected-value writer carries every per-view policy', () => {
  const writer = files['ReflectedValueWriter.cpp'];
  const policy = files['ReflectedValueWriter.h'];
  for (const marker of ['bSkipTransient', 'bExpandStaticArrays', 'bExpandMapsAndSets', 'bOmitWeakAndLazy', 'bEnumUnknownAsObject', 'bOmitRawParameterBytes']) {
    assert.ok(policy.includes(marker), marker);
  }
  for (const reason of ['nonfinite', 'weak_or_lazy_reference', 'unsupported_static_array', 'transient_deprecated_or_delegate']) {
    assert.ok(policy.includes(reason), reason);
  }
  assert.match(writer, /static const FReflectedValuePolicy Table\[\]/);
  for (const scope of ['Defaults', 'Data', 'Material', 'Niagara']) assert.ok(writer.includes(`EReflectedValueScope::${scope}`), scope);
  // Lazy reflection pointers are guarded, never dereferenced blindly.
  assert.match(writer, /if \(!EnumProperty->GetEnum\(\)\) return Omit\(TEXT\("enum_unavailable"\)\)/);
  assert.match(writer, /if \(!StructProperty->Struct\) return Omit\(TEXT\("struct_unavailable"\)\)/);
  assert.ok(writer.includes('enum_unknown_numeric'));
  assert.ok(writer.includes('raw_parameter_bytes_not_decoded'));
  // Readers delegate property conversion; they must not serialize values themselves.
  const serializationMarkers = [
    /FJsonValueBoolean/, /FJsonValueNumber/, /TEXT\("omitted"\)/, /unsupported_property_type/,
    /text_unavailable/, /nonfinite/, /cyclic_value/, /weak_or_lazy/, /enum_unavailable/,
    /struct_unavailable/, /raw_parameter_bytes_not_decoded/, /transient_deprecated_or_delegate/,
    /CastField<F(?:Bool|Enum|Numeric|Str|Name|Text|Map|Set|SoftObject|WeakObject|LazyObject)Property>/,
  ];
  for (const name of readerFiles) {
    assert.match(files[name], /FReflectedValueWriter/, name);
    for (const marker of serializationMarkers) assert.doesNotMatch(files[name], marker, `${name} ${marker}`);
  }
  for (const name of cppFiles) {
    if (['ReflectedValueWriter.cpp', 'ComponentScalar.cpp'].includes(name)) continue;
    assert.doesNotMatch(files[name], /->GetEnum\(\)/, name);
  }
});

test('every wire envelope literal lives only in ViewContract.cpp', () => {
  const reportVersion = /ue427-[a-z]*-report-v\d/;
  const capability = /TEXT\("(?:read_editor_memory|(?:blueprint_defaults|data_assets|material_inspect|member_name_filter|animations|inherited_contracts|graph_node_identity|load_if_needed|niagara_inspect|niagara_selective)_v1)"\)/;
  const scope = /TEXT\("(?:loaded-blueprint-|existing-generated-cdo|data-asset-instance|local-material-properties|selected-authored-niagara)/;
  for (const [name, text] of Object.entries(files)) {
    // Behavioral tests assert literal wire expectations independently of production constants.
    if (name === 'ViewContract.cpp' || name.endsWith('Tests.cpp')) continue;
    assert.doesNotMatch(text, reportVersion, name);
    assert.doesNotMatch(text, capability, name);
    assert.doesNotMatch(text, scope, name);
  }
  const contract = files['ViewContract.cpp'];
  for (const capabilityName of ['inspect', 'read_editor_memory', 'niagara_inspect_v1', 'niagara_selective_v1', 'blueprint_defaults_v1', 'data_assets_v1', 'material_inspect_v1', 'member_name_filter', 'animations', 'inherited_contracts', 'graph_node_identity_v1', 'load_if_needed_v1']) {
    assert.ok(contract.includes(capabilityName), capabilityName);
  }
  for (const view of ['full', 'functions', 'defaults', 'data', 'material']) assert.ok(contract.includes(`TEXT("${view}")`), view);
  assert.ok(contract.includes('TEXT("inspect_niagara")'));
  assert.ok(contract.includes('TEXT("status")'));
  for (const row of ['inspect', 'inspect_niagara']) assert.ok(contract.includes(`Operation == TEXT("${row}")`), row);
  assert.match(contract, /bCompleteAlwaysTrue = false/);
  // Limitations are envelope payload too, so they stay in the contract table.
  for (const limitation of ['Reflected instance or ordinary DataTable rows only', 'Only authored local data and references are read', 'Authored reflected snapshot only', 'Existing generated-class/CDO snapshot only']) {
    assert.ok(contract.includes(limitation), limitation);
  }
});

test('request gate keeps the frozen ordered rule table and one name-filter parser', () => {
  const gate = files['RecipeParameters.cpp'];
  const errors = [
    'schema_or_project_mismatch', 'invalid_load_if_needed', 'load_if_needed_requires_inspect',
    'unsupported_view', 'wrong_editor_session', 'invalid_property_names',
    'property_names_require_defaults_or_data', 'invalid_row_names', 'row_names_require_data',
    'member_names_not_valid_for_defaults', 'member_names_not_valid_for_data',
    'member_names_not_valid_for_material', 'invalid_member_names',
    'member_names_require_inspect', 'niagara_selectors_require_inspect_niagara',
  ];
  let cursor = -1;
  for (const error of errors) {
    const at = gate.indexOf(`TEXT("${error}")`);
    assert.ok(at > cursor, `${error} must follow the previous rule`);
    cursor = at;
  }
  assert.match(gate, /struct FGateRule\s*\{\s*bool bApplies;\s*FString Error;\s*\}/);
  assert.match(gate, /const FGateRule Rules\[\]/);
  assert.match(gate, /ParseNiagaraSelectors\(/);
  assert.match(gate, /bool ParseNameFilter\(/);
  // Member names now reject C0/DEL/C1 exactly like property_names/row_names.
  assert.match(gate, /Character < 32 \|\| \(Character >= 127 && Character <= 159\)/);
  // Nothing is appended once a name was found invalid.
  assert.match(gate, /if \(!bValid\) return false;\s*\n\s*Out\.Add\(Name\)/);
  assert.doesNotMatch(gate, /request_size_limit|invalid_request_json/);
});

test('receipt publication preserves atomic size checks', () => {
  assert.match(files['ReceiptBuilder.cpp'], /\.tmp/);
  assert.match(files['ReceiptBuilder.cpp'], /Move\(\*Path, \*TempPath/);
  assert.match(files['ReceiptBuilder.cpp'], /PublishedSize != static_cast<int64>\(Utf8\.Length\(\)\)/);
});

test('editing loading guards include adjacent async loading guards', () => {
  for (const name of ['BlueprintEditing.cpp', 'GraphEditing.cpp']) {
    const source = files[name];
    const checks = [...source.matchAll(/(!?)\bIsLoading\s*\(\s*\)/g)];
    assert.ok(checks.length >= 5, `${name} retains its loading checks`);
    for (const check of checks) {
      const following = source.slice(check.index + check[0].length);
      const asyncGuard = check[1] ? /^\s*&&\s*!IsAsyncLoading\s*\(\s*\)/ : /^\s*\|\|\s*IsAsyncLoading\s*\(\s*\)/;
      assert.match(following, asyncGuard, `${name} loading check at offset ${check.index}`);
    }
  }
});

test('unsafe graph node creation operations fail closed at both native entries', () => {
  const expected = ['graph_add_call_node', 'graph_add_library_call', 'graph_add_node', 'graph_add_widget_variable_node'];
  const dispatch = /void DispatchBlueprintEdit\([^]*?\n\}/.exec(files['Dispatcher.cpp'])?.[0];
  assert.ok(dispatch, 'DispatchBlueprintEdit exists');
  const dispatchGate = /if \((Op == TEXT\("graph_add_call_node"\)[^]*?)\)\s*\{\s*Receipt\.Fail\(TEXT\("graph_node_creation_disabled_pending_reentrancy_validation"\), TEXT\("unsupported"\)\);\s*return;\s*\}/.exec(dispatch);
  assert.ok(dispatchGate, 'dispatcher rejects disabled operations');
  assert.deepEqual([...dispatchGate[1].matchAll(/Op == TEXT\("([^"]+)"\)/g)].map(match => match[1]).sort(), expected);
  assert.equal(dispatchGate[1].split('||').length, 4);
  const beforeDispatchGate = dispatch.slice(0, dispatchGate.index);
  assert.match(beforeDispatchGate, /SetBoolField\(TEXT\("may_have_modified"\), false\)/);
  assert.doesNotMatch(beforeDispatchGate, /\b(?:ApplyGraphEdit|ApplyBlueprintEdit)\s*\(|->Modify\(|SetBoolField\(TEXT\("may_have_modified"\), true\)/);
  assert.match(dispatch.slice(dispatchGate.index + dispatchGate[0].length), /SetBoolField\(TEXT\("may_have_modified"\), true\)/);
  const body = /bool ApplyGraphEdit\([^]*?\n\}/.exec(files['GraphEditing.cpp'])?.[0];
  assert.ok(body, 'ApplyGraphEdit exists');
  const gate = /if \(Operation->TryGetStringField\(TEXT\("op"\), DisabledOp\)\s*&&\s*\(([^]*?)\)\)\s*\{\s*Result->SetStringField\(TEXT\("op"\), DisabledOp\);\s*return GraphEditFail\(Error, TEXT\("graph_node_creation_disabled_pending_reentrancy_validation"\)\);\s*\}/.exec(body);
  assert.ok(gate, 'the disabled operations return before mutation');
  const operations = [...gate[1].matchAll(/DisabledOp == TEXT\("([^"]+)"\)/g)].map(match => match[1]);
  assert.deepEqual(operations.sort(), ['graph_add_call_node', 'graph_add_library_call', 'graph_add_node', 'graph_add_widget_variable_node']);
  assert.equal(gate[1].split('||').length, 4);
  const before = body.slice(0, gate.index);
  assert.match(before, /SetBoolField\(TEXT\("mutation_attempted"\), false\)/);
  assert.doesNotMatch(before, /->Modify\(|Attempt\(Result\)|IsInGameThread\(/);
  assert.match(body.slice(gate.index + gate[0].length), /if \(!IsInGameThread\(\)/);
});

test('callback rechecks include loading guards in each affected edit branch', () => {
  const branch = (source, name) => {
    const start = source.indexOf(`if (Op == TEXT("${name}"))`);
    assert.ok(start >= 0, `${name} exists`);
    const next = source.indexOf('\n    if (Op == TEXT(', start + 1);
    assert.ok(next > start, `${name} has a following branch`);
    return source.slice(start, next);
  };
  const loading = /IsLoading\(\)\s*\|\|\s*IsAsyncLoading\(\)/;
  for (const type of ['int', 'bool', 'float']) {
    const body = branch(files['BlueprintEditing.cpp'], `stage_${type}_variable_default`);
    assert.match(body, /auto MatchState = \[&\]\([^]*?IsLoading\(\)\s*\|\|\s*IsAsyncLoading\(\)[^]*?return nullptr;/);
    assert.match(body, /BP->Modify\(\);[^]*?Found = MatchState\(Pending\);\s*if \(!Found\) return Fail\(Error, TEXT\("precondition_changed_during_modify"\)\);\s*Found->DefaultValue = Canonical;/);
    assert.match(body, /MarkBlueprintAsModified\(BP\);\s*if \(!MatchState\(Canonical\)\)/);
  }
  for (const op of ['graph_add_widget_click', 'graph_add_variable_node']) {
    const body = branch(files['GraphEditing.cpp'], op);
    assert.match(body, /auto Refresh = \[&\]\([^]*?if \(IsLoading\(\)\s*\|\|\s*IsAsyncLoading\(\)\) return false;/);
    for (const object of ['BP', 'Graph']) {
      assert.match(body, new RegExp(`${object}->Modify\\(\\);\\s*if \\(!Refresh\\(nullptr, true\\)\\) return GraphEditFail\\(Error, TEXT\\("precondition_changed_during_modify"\\)\\);`), op);
    }
    const verifier = op === 'graph_add_widget_click' ? 'EventMatches' : 'NodeMatches';
    assert.match(body, new RegExp(`if \\(!${verifier}\\(\\)\\)[^;]*;\\s*FBlueprintEditorUtils::MarkBlueprintAs(?:Structurally)?Modified\\(BP\\);\\s*if \\(!${verifier}\\(\\)\\)`), op);
    assert.match(body, new RegExp(`auto ${verifier} = \\[&\\]\\(\\)[^]*?!Refresh\\(Node, false\\)`), op);
    assert.match(body, new RegExp(`Creator\\.Finalize\\(\\);[^]*?if \\(!${verifier}\\(\\)\\)`), op);
  }
  for (const op of ['graph_add_call_node', 'graph_add_widget_variable_node', 'graph_add_library_call', 'graph_add_node']) {
    const body = branch(files['GraphEditing.cpp'], op);
    for (const object of ['BP', 'Graph']) {
      assert.match(body, new RegExp(`${object}->Modify\\(\\);\\s*if \\(IsLoading\\(\\) \\|\\| IsAsyncLoading\\(\\)\\) return GraphEditFail\\(Error, TEXT\\("precondition_changed_during_modify"\\)\\);`), op);
    }
    assert.match(body, /Creator\.Finalize\(\);\s*\}?\s*(?:else\s*\{[^}]*Creator\.Finalize\(\);\s*\}\s*)?if \(IsLoading\(\) \|\| IsAsyncLoading\(\)/, op);
    assert.match(body, /MarkBlueprintAsModified\(BP\);\s*if \(IsLoading\(\) \|\| IsAsyncLoading\(\)/, op);
    assert.match(body, loading, op);
    if (op === 'graph_add_call_node') assert.match(body, /ResolvedFunction = Node->GetTargetFunction\(\);\s*if \(IsLoading\(\) \|\| IsAsyncLoading\(\)/);
  }
});

test('status handshake bypasses busy while queries still honour it', () => {
  const dispatcher = files['Dispatcher.cpp'];
  const busyFunction = /bool IsEditorBusy\([^]*?\n\}/.exec(dispatcher)?.[0];
  assert.ok(busyFunction, 'IsEditorBusy exists');
  assert.match(busyFunction, /if \(IsAsyncLoading\(\)\)\s*\{\s*Reason = TEXT\("async_loading"\);\s*return true;\s*\}/);
  const dispatch = /void DispatchRequest\([^]*?\n\}/.exec(dispatcher)?.[0];
  assert.ok(dispatch, 'DispatchRequest exists');
  const status = dispatch.indexOf('if (Request.Operation == TEXT("status"))');
  const busy = dispatch.indexOf('IsEditorBusy(Reason)');
  assert.ok(status >= 0 && busy >= 0 && status < busy);
  assert.match(dispatcher, /DispatchStatus\(Contract, Receipt\)/);
  for (const error of ['blueprint_compiling', 'not_game_thread', 'garbage_collection', 'package_save', 'object_loading', 'pie_active']) {
    assert.ok(dispatcher.includes(`TEXT("${error}")`), error);
  }
  assert.match(dispatcher, /Receipt\.Fail\(Reason, TEXT\("busy"\)\)/);
  assert.match(dispatcher, /legacy_read_operation_disabled/);
});

test('readers take resolved assets and no longer write envelope or residency facts', () => {
  const resolverInclude = /#include "AssetResolver\.h"/;
  assert.match(files['DataInspection.h'], resolverInclude);
  assert.match(files['MaterialInspection.h'], resolverInclude);
  assert.match(files['NiagaraInspection.h'], resolverInclude);
  assert.match(files['DataInspection.cpp'], /bool InspectDataAsset\(const FResolvedAsset&/);
  assert.match(files['MaterialInspection.cpp'], /bool InspectMaterialAsset\(const FResolvedAsset&/);
  assert.match(files['NiagaraInspection.cpp'], /bool InspectNiagaraAsset\(const FResolvedAsset&/);
  assert.match(files['BlueprintDefaults.h'], /InspectBlueprintDefaults\(UBlueprint\*/);
  for (const name of readerFiles) {
    for (const field of ['report_version', 'capabilities', 'complete_for_scope', 'load_if_needed', 'was_loaded', 'loaded_by_request', 'scope', 'limitations']) {
      assert.doesNotMatch(files[name], new RegExp(`(?:SetStringField|SetBoolField|SetArrayField)\\(TEXT\\("${field}"\\)`), `${name} must not own ${field}`);
    }
  }
});

test('Niagara stays optional with selectors, gating and semantic omissions', () => {
  const build = readFileSync(`${sourceDir}UE427EditorBridge.Build.cs`, 'utf8');
  assert.doesNotMatch(build, /"Niagara(?:Editor)?"/);
  const niagara = files['NiagaraInspection.cpp'];
  for (const marker of ['IsNiagaraAvailable', 'Plugin->IsEnabled()', 'unavailable_fields', 'Seen.Contains(O)', 'Seen.Add(O)', 'requested_sections', 'requested_object_paths', 'unmatched_object_paths']) {
    assert.ok(niagara.includes(marker), marker);
  }
  assert.match(files['RecipeSelectors.cpp'], /Sections = \{TEXT\("system"\), TEXT\("emitters"\), TEXT\("renderers"\)\}/);
  assert.match(niagara, /Wants\(TEXT\("graphs"\)\) \|\| !Source\) return;/);
  assert.match(niagara, /for \(UEdGraphNode\* N : G->Nodes\)/);
  assert.match(niagara, /for \(UEdGraphPin\* P : N->Pins\)/);
  assert.match(niagara, /for \(UEdGraphPin\* L : P->LinkedTo\)/);
});

test('inspection modules never compile, save, mutate or cap report output', () => {
  for (const [name, text] of Object.entries(files)) {
    // The explicit opt-in persistence fixture saves its isolated package, never through a reader.
    if (['VariableRenameModifyTests.cpp', 'WidgetClickModifyTests.cpp', 'VariableNodeModifyTests.cpp', 'WidgetVariableAndAnimBatchTests.cpp'].includes(name)) {
      assert.match(text, /#if WITH_DEV_AUTOMATION_TESTS/);
      assert.doesNotMatch(text, /\b(?:SavePackage|SaveAsset)\s*\(/);
      continue;
    }
    if (['PersistenceProbeTests.cpp', 'WidgetPersistenceProbeTests.cpp', 'ComponentPersistenceProbeTests.cpp', 'WidgetClickPersistenceProbeTests.cpp', 'WidgetClickLinkPersistenceProbeTests.cpp', 'VariableNodePersistenceProbeTests.cpp', 'DataSchemaFixtureTests.cpp', 'DataTablePersistenceProbeTests.cpp', 'BlueprintMapLiveFixtureTests.cpp', 'WorldFolderFixtureTests.cpp', 'WorldAsyncLoadingTests.cpp'].includes(name)) {
      assert.match(text, /#if WITH_DEV_AUTOMATION_TESTS/);
      continue;
    }
    if (['BlueprintEditing.cpp', 'BlueprintCreate.cpp', 'BlueprintBatch.cpp', 'BlueprintBatchExecution.cpp', 'BlueprintComponentBatch.cpp', 'BlueprintWidgetBatch.cpp', 'BlueprintUnLuaBatch.cpp', 'GraphEditing.cpp', 'DataTableEditing.cpp', 'DataBatchExecution.cpp', 'MaterialScalar.cpp', 'MaterialVector.cpp', 'MaterialStatic.cpp', 'MaterialTexture.cpp', 'MaterialBatch.cpp', 'ActorBatch.cpp', 'PlaySessionController.cpp', 'RuntimeInspect.cpp', 'PythonBridge.cpp', 'DataStructValue.cpp', 'DataContainerValue.cpp', 'DataScalarContainerValue.cpp', 'DataReferenceValue.cpp', 'DataRowExecution.cpp'].includes(name)) continue;
    assert.doesNotMatch(text, /\b(?:CompileBlueprint|CompileFunction|SavePackage|SaveAsset|MarkPackageDirty|ProcessEvent|RequestCompile|ExportTextItem)\s*\(/, name);
    assert.doesNotMatch(text, /->Modify\(|\.Modify\(/, name);
  }
  const unbounded = [...readerFiles, 'BlueprintReport.cpp', 'AssetResolver.cpp', 'ReceiptBuilder.cpp'];
  for (const name of unbounded) {
    assert.doesNotMatch(files[name], /MaxItems|MaxObjects|MaxNodes|MaxPins|MaxLinks|EstimatedBytes|_output_limit|_inspection_limit_exceeded|output_budget|depth_limit|string_limit|struct_field_limit|\bDepth\b/, name);
  }
});

test('reflected cycle guard tracks active property-address-element triples without depth caps', () => {
  const traversal = files['ReflectedValueTraversal.h'];
  assert.match(traversal, /Entry\.Property == Property && Entry\.Address == Address && Entry\.Element == Element/);
  assert.match(traversal, /Traversal\.Active\.Add\(\{Property, Address, Element\}\)/);
  assert.match(traversal, /~FScope\(\) \{ if \(Entered\) Traversal\.Active\.Pop\(false\); \}/);
  assert.doesNotMatch(traversal, /\bDepth\b|\bMax\w*|\.Num\(\)\s*[<>]/);
});

test('class uniqueness helper rejects duplicate loaded short names without unsafe resolver preflight', () => {
  const guard = files['UniqueLoadedClass.h'];
  assert.match(guard, /TObjectIterator<UClass>/);
  assert.match(guard, /It->GetFName\(\) != Name/);
  assert.match(guard, /if \(Found\) return nullptr/);
  assert.doesNotMatch(files['AssetResolver.cpp'], /UniqueLoadedClass\s*\(|GetAssetByObjectPath\s*\(/);
});

test('blueprint report is a separate module and functions view stays narrow', () => {
  const report = files['BlueprintReport.cpp'];
  assert.match(report, /bool BuildBlueprintReport\(UBlueprint\*/);
  assert.match(report, /const bool bFunctionsOnly = View == TEXT\("functions"\)/);
  assert.match(report, /AddFunctions\(BP, Report, Error\) && AddInheritedContracts/);
  assert.match(report, /IMPLEMENT_SIMPLE_AUTOMATION_TEST\(FFunctionsViewReportInvariantTest/);
  assert.match(report, /BuildBlueprintReport\(Blueprint, Report, TEXT\("functions"\), \{\}, bPartial, Error\)/);
  assert.doesNotMatch(report, /Omit\(TEXT\(|FJsonValue(?:Boolean|Number)|"omitted"/);
  assert.match(report, /RequestedNames\.Add\(FName\(\*Name, FNAME_Find\)\)/);
  assert.doesNotMatch(report, /RequestedNameStrings\[Index\]\.Len\(\)/);
  assert.ok(files['BlueprintReport.h'].includes('BuildBlueprintReport'));
});
