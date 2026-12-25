import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { discoverOpsSources, OPS_DOMAINS } from '../../src/ops/ops-builder.mjs';
import { OPS_ABI } from '../../src/ops/ops-contract.mjs';
import { BUILD_ID, OPERATION_CAPABILITIES } from '../../src/contract/wire.mjs';

// Static text checks can false-pass; this suite cannot compile or execute Unreal code.
// It pins architecture and security invariants, not exact implementation formatting.
const root = fileURLToPath(new URL('../../native/UE427EditorBridge/', import.meta.url));
const sourceDir = `${root}Source/UE427EditorBridge/`;
const sharedDir = fileURLToPath(new URL('../../native/Shared/', import.meta.url));
const read = name => readFileSync(`${sourceDir}${name}`, 'utf8');
const descriptor = JSON.parse(readFileSync(`${root}UE427EditorBridge.uplugin`, 'utf8'));

const recipeDir = fileURLToPath(new URL('../../native/QueryRecipes/Source/', import.meta.url));
const opsDir = fileURLToPath(new URL('../../native/OpsModules/', import.meta.url));
const files = {};
function loadSources(dir) {
  const names = [];
  for (const rel of readdirSync(dir, { recursive: true })) {
    if (!/\.(?:cpp|h)$/.test(rel) || /(?:^|[\\/])(?:Binaries|Intermediate|Saved)[\\/]/i.test(rel)) continue;
    const name = basename(rel);
    assert.equal(Object.hasOwn(files, name), false, 'duplicate native source: ' + name);
    files[name] = readFileSync(join(dir, rel), 'utf8');
    names.push(name);
  }
  return names;
}
const kernel = loadSources(sourceDir);
const shared = loadSources(sharedDir);
loadSources(recipeDir);
const modules = Object.fromEntries(Object.keys(OPS_DOMAINS).map(domain => [domain, loadSources(join(opsDir, domain))]));
const cppFiles = Object.keys(files).filter(name => name.endsWith('.cpp')).sort();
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
  assert.match(files['QueryImagePolicy.cpp'], /return Name\.Equals\(Entry, ESearchCase::CaseSensitive\)/);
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
  assert.ok(Number.isSafeInteger(descriptor.Version) && descriptor.Version >= 20);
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
  assert.deepEqual(onlyFileWith(/LoadObject</g), ['BlueprintAssetResolver.cpp', 'DataAssetResolver.cpp', 'MaterialBatch.cpp']);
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
  assert.match(gate, /return Reject\(TEXT\("legacy_read_operation_disabled"\)\);\s*\}\s*$/);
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
  assert.deepEqual(literals, [
    'runtime_identity_v1', 'ops_pack_v1', 'cpp_query_v1', 'native_action_v1', 'asset_index_search_v1',
    'runtime_inspect_v1', 'play_control_v1', 'python_exec_v1', 'live_coding_v1', 'dirty_packages_v1', 'explicit_save_v1',
  ]);
  const host = files['OpsHost.cpp'];
  assert.match(host, /void WriteOpsStatus[^]*if \(HasActiveOps\(Domain\.Name\)\)\s+for \(const auto& Name : Domain\.Capabilities\) Names\.AddUnique\(Name\)/);
  assert.match(host, /SetArrayField\(TEXT\("builtinDomains"\), FJsonValues\{\}\)/);
  assert.doesNotMatch(host, /IsBuiltinOpsOperation/);
  for (const capability of ['asset_registry_v1', 'asset_registry_tags_v1', 'asset_registry_package_flags_v1', 'asset_registry_package_edges_v1', 'asset_registry_disk_size_v1', 'asset_registry_discovery_v1', 'asset_registry_discovery_tags_v1', 'asset_registry_discovery_class_filter_v1', 'asset_registry_cached_subpaths_v1']) {
    assert.ok(!literals.includes(capability), capability);
  }
});

test('Query owns the resident resolver and Shared owns reflection and scalar parsing', () => {
  for (const name of ['AssetResolver.cpp', 'AssetResolver.h', 'AssetResolverTests.cpp']) {
    assert.equal(existsSync(sourceDir + name), false, name);
    assert.ok(existsSync(recipeDir + (name.endsWith('Tests.cpp') ? 'Tests/' : '') + name), name);
  }
  for (const name of ['ReflectedFields.h', 'ReflectedFields.cpp', 'ReflectedValueWriter.h', 'ReflectedValueWriter.cpp', 'ReflectedValueTraversal.h', 'PropertyReadTypes.h',
    'BridgeUtils.h', 'UniqueLoadedClass.h', 'BatchScalarParsing.h', 'BatchScalarParsing.cpp', 'ComponentScalar.h', 'ComponentScalar.cpp', 'EditorBusy.h', 'EditorBusy.cpp', 'OpsAbi.h']) {
    assert.ok(existsSync(sharedDir + name), name);
    assert.equal(existsSync(sourceDir + name), false, name);
    assert.doesNotMatch(files[name], /IMPLEMENT_\w+_AUTOMATION_TEST|#include "(?:Blueprint\w+|Dispatcher|RequestGate|BuiltinOpsAdapter)\.h"/, name);
  }
  for (const name of ['BlueprintBatchParser.cpp', 'DataScalarValue.cpp', 'DataStructure.cpp']) {
    assert.match(files[name], /#include "BatchScalarParsing.h"/);
    assert.match(files[name], /\bScalar\(/);
  }
  for (const fn of ['Fields', 'Text', 'Scalar']) {
    assert.ok(files['BatchScalarParsing.cpp'].includes('bool ' + fn + '('));
    assert.ok(!files['BlueprintBatchParser.cpp'].includes('bool ' + fn + '('));
  }
  for (const name of ['FReflectedValueResultTest', 'FReflectedValueTraversalTest']) {
    assert.deepEqual(onlyFileWith(new RegExp('IMPLEMENT_SIMPLE_AUTOMATION_TEST\\(' + name)), ['ReflectedValueWriterTests.cpp']);
  }
  for (const name of readdirSync(sourceDir).filter(name => /\.(cpp|h)$/.test(name))) {
    assert.doesNotMatch(read(name), /#include\s+"(?:AssetResolver|BlueprintEditing|GraphEditing|DataTableEditing)\.h"/, name);
  }
});

test('the kernel queues a frozen input only after resolving an active Ops domain', () => {
  const gate = files['RequestGate.cpp'], dispatcher = files['Dispatcher.cpp'], header = files['RequestGate.h'];
  const moved = new Set(Object.values(modules).flat());
  for (const name of kernel) {
    assert.ok(!moved.has(name), name);
    assert.doesNotMatch(name, /BuiltinOpsAdapter|^(?:Actor|Data|Material|Blueprint)(?:Batch|Structure|Create|Discovery)/);
    assert.doesNotMatch(files[name], /BuiltinOps|OpsRawBody/, name);
    for (const [, include] of files[name].matchAll(/#include\s+"([^"]+)"/g)) {
      assert.ok(!moved.has(basename(include)), name + ' includes ' + include);
    }
  }
  assert.doesNotMatch(header + gate + dispatcher, /#include "PropertyReadTypes\.h"/);
  assert.doesNotMatch(header, /\b(?:EditBatch|DataBatch|MaterialBatch|ActorBatch|SearchGraph|ParentClassPath|BlueprintKind|SearchQuery|SearchOwner|MemberNames|PropertyNames|RowNames|NiagaraSections|NiagaraObjectPaths|Target|bDiscover|ReadBudget|FieldSets|TagNames|bHasTagNames|bLoadIfNeeded|AssetClass)\b/);
  assert.match(header, /FString OpsInputUtf8;/);
  assert.match(header, /FOpsBoundModule OpsBound;/);
  assert.match(gate, /Request\.OpsBound\.Domain = OpsDomainFor\(Request\.Operation\);\s*if \(!Request\.OpsBound\.Domain\.IsEmpty\(\)\)\s*\{\s*if \(!HasActiveOps\(Request\.OpsBound\.Domain\)\) return Reject\(TEXT\("ops_module_unavailable"\)\);/);
  assert.match(gate, /ops_module_unavailable[^]*Serialize\(Body,[^]*TCondensedJsonPrintPolicy<TCHAR>[^]*&Request\.OpsInputUtf8[^]*if \(!BindOpsRequest\(Request, Result\.ErrorCode\)\) return Result;\s*Result\.bAccepted = true;/);
  assert.doesNotMatch(gate, /Deserialize/);
  assert.doesNotMatch(dispatcher, /HasActiveOps|#include "(?:Blueprint|Actor|Data|Material)/);
  assert.match(dispatcher, /if \(!Request\.OpsBound\.Domain\.IsEmpty\(\) \|\| Request\.OpsBound\.bBoundToOpsHost\)\s*\{\s*ExecuteOpsRequest\(Request, Receipt\); return;\s*\}\s*FString Reason;\s*if \(IsEditorBusy\(Reason\)\)/);
  for (const op of ['save_packages', 'live_coding', 'exec_python', 'search_assets', 'query']) {
    assert.ok(dispatcher.indexOf('Request.Operation == TEXT("' + op + '")') > dispatcher.indexOf('IsEditorBusy(Reason)'), op);
  }
  assert.deepEqual(onlyFileWith(/bool NativeModule::Executing\s*=/), ['NativeModule.cpp']);
  assert.match(files['RequestExecutor.cpp'], /FRequestExecutor::Submit\([^]*?if \(!IsInGameThread\(\)\) return Snapshot\(Id, RequestedSession, EExecutionState::Rejected, TEXT\("not_game_thread"\)\);\s*if \(!Authenticate/);
});

for (const [domain, declaration] of Object.entries(OPS_DOMAINS)) {
  test(domain + ' owns its parser, execution and four-argument exports', () => {
    const name = domain.slice(0, -3);
    const entry = files[domain + 'Entry.cpp'], header = files[domain + 'Entry.h'];
    const parser = files[name + 'BatchParserTests.cpp'];
    for (const file of [name + 'Batch.cpp', name + 'Batch.h', domain + 'Entry.cpp', domain + 'Entry.h']) {
      assert.ok(modules[domain].includes(file), file);
    }
    assert.ok(existsSync(join(opsDir, domain, 'Tests', name + 'BatchParserTests.cpp')));
    assert.match(parser, /WITH_DEV_AUTOMATION_TESTS[^]*UE427OpsDescribe[^]*UE427OpsValidate/);
    for (const operation of declaration.operations) {
      assert.ok(parser.includes('TEXT("' + operation + '")'), operation);
      assert.ok(entry.includes('TEXT("' + OPERATION_CAPABILITIES[operation] + '")'), operation);
    }
    const expected = JSON.stringify({ abiVersion: OPS_ABI, domain, ...declaration });
    assert.equal(/Description\[\] = R"\((.+)\)";/.exec(entry)[1], expected);
    assert.ok(entry.includes('IMPLEMENT_MODULE(FDefaultModuleImpl, ' + domain + ')'));
    assert.ok(entry.includes('Parse' + name + 'Batch(') && entry.includes('Execute' + name + 'Batch('));
    assert.match(entry, /FUTF8ToTCHAR[^]*FTCHARToUTF8[^]*FMemory::Memcmp[^]*Deserialize/);
    assert.match(entry, /if \(!bParsed\)[^]*"possibly_modified"\), false[^]*"saved"\), false[^]*TCondensedJsonPrintPolicy<TCHAR>[^]*UE427OpsAbi::RunMaxBytes/);
    for (const file of modules[domain]) assert.doesNotMatch(files[file], /ReceiptBuilder|RequestGate\.h|BuiltinOpsAdapter/, file);
    for (const fn of ['Describe', 'Validate', 'Run']) {
      const signature = new RegExp('extern "C" __declspec\\(dllexport\\) int UE427Ops' + fn +
        '\\(const char\\*\\w*(?: \\w+)?, unsigned(?: \\w+)?, void\\*(?: \\w+)?, UE427OpsAbi::FEmit(?: \\w+)?\\)');
      assert.match(header, signature);
      assert.match(entry, signature);
      assert.ok(entry.includes('static_assert(std::is_same<decltype(&UE427Ops' + fn + '), UE427OpsAbi::F' + fn + '>::value'));
    }
    const rules = readFileSync(join(opsDir, domain, domain + '.Build.cs'), 'utf8');
    assert.match(rules, /UseExplicitOrSharedPCHs[^]*bEnableExceptions = true[^]*PrivateIncludePaths.Add.*"Shared"/);
    if (domain === 'BlueprintOps') assert.match(rules, /UE427_BRIDGE_HAS_LIVE_CODING_HEADERS=0/);
    else assert.doesNotMatch(rules, /UMG|MovieScene|BlueprintGraph|Slate/);
  });
}

test('each Ops build stages exactly the transitive Shared headers and their implementations', async () => {
  const sources = await discoverOpsSources({ opsRoot: opsDir, sharedRoot: sharedDir });
  assert.deepEqual(sources.modules.map(m => m.domain), Object.keys(OPS_DOMAINS));
  for (const { domain, files: staged } of sources.modules) {
    const required = new Set();
    const scan = new Set(modules[domain].filter(file => !file.endsWith('Tests.cpp')));
    for (const file of scan) {
      for (const [, header] of files[file].matchAll(/#include\s+"([^"]+)"/g)) {
        if (!shared.includes(header)) continue;
        for (const part of [header, header.replace(/\.h$/, '.cpp')]) {
          if (shared.includes(part)) {
            scan.add(part);
            required.add('Shared/' + part);
          }
        }
      }
    }
    assert.deepEqual([...staged.keys()].filter(k => k.startsWith('Shared/')).sort(), [...required].sort(), domain);
  }
});

test('ops ABI names, budgets and result codes are frozen independently of loader rollout', () => {
  const abi = files['OpsAbi.h'];
  assert.ok(abi.includes('#define UE427_OPS_ABI_VERSION TEXT("ue427-ops-abi-v1")'));
  assert.match(abi, /extern "C"/);
  assert.doesNotMatch(abi, /FString|FJson|TShared|#include/);
  for (const [name, budget] of [['Describe', '64 * 1024'], ['Validate', '4 * 1024'], ['Run', '7 * 1024 * 1024']]) {
    assert.ok(abi.includes(`"UE427Ops${name}"`));
    assert.ok(abi.includes(`${name}MaxBytes = ${budget};`));
  }
  assert.match(abi, /Ok = 0, Error = 1, BudgetExceeded = 2, Exception = 3/);
});

test('reload checks transactions and probes only an already loaded Live Coding module', () => {
  const busy = files['EditorBusy.cpp'];
  assert.deepEqual(onlyFileWith(/bool IsEditorBusy\(/), ['EditorBusy.cpp']);
  assert.match(files['BlueprintBatchInternal.h'], /#include "EditorBusy.h"/);
  assert.doesNotMatch(files['BlueprintBatchInternal.h'], /Dispatcher.h/);
  assert.match(busy, /IsOpsReloadBusy\([^]*IsEditorBusy\(Reason\)[^]*!GEditor \|\| !GEditor->Trans \|\| GUndo \|\| GIsTransacting \|\| GEditor->IsTransactionActive\(\)/);
  assert.match(busy, /#if UE427_BRIDGE_HAS_LIVE_CODING_HEADERS\s+if \(!FModuleManager::Get\(\).IsModuleLoaded\(TEXT\("LiveCoding"\)\)\) return false;[^]*GetModulePtr<ILiveCodingModule>[^]*->IsCompiling\(\)[^]*#endif\s+Reason = TEXT\("live_coding_status_unavailable"\)/);
  assert.doesNotMatch(busy, /LoadModule/);
});

test('Query resolver never calls registry or loads assets', () => {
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

test('legacy single edits fail before claiming a request and have no dispatch or view implementation', () => {
  for (const name of ['BlueprintEditing', 'GraphEditing', 'DataTableEditing']) {
    for (const ext of ['.cpp', '.h']) assert.equal(existsSync(sourceDir + name + ext), false, name + ext);
  }
  const gate = files['RequestGate.cpp'], dispatch = files['Dispatcher.cpp'];
  const condition = /if \(Request\.Operation == TEXT\("edit_blueprint"\) \|\| Request\.Operation == TEXT\("edit_data_table"\)\)/;
  assert.match(gate, new RegExp(condition.source + String.raw`\s*return Reject\(TEXT\("legacy_edit_operation_disabled"\)\);`));
  assert.match(dispatch, new RegExp(condition.source + String.raw`\s*\{\s*Receipt\.Fail\(TEXT\("legacy_edit_operation_disabled"\), TEXT\("unsupported"\)\);\s*return;\s*\}\s*Receipt\.Fail\(TEXT\("legacy_read_operation_disabled"\)`));
  assert.doesNotMatch(dispatch, /DispatchBlueprintEdit|DispatchDataTableEdit/);
  assert.doesNotMatch(files['RequestGate.h'] + gate + files['RecipeParameters.cpp'], /\bEditOperation\b/);
  assert.doesNotMatch(files['ViewContract.cpp'], /edit_blueprint|edit_data_table/);
  assert.match(files['RequestExecutor.cpp'], /GateRequest\([^;]+;\s*if \(!Gate\.bAccepted\) return Snapshot\([^;]+EExecutionState::Rejected, Gate\.ErrorCode\);[^]*?WriteClaim\(ClaimPath/);
});

test('status handshake bypasses busy while queries still honour it', () => {
  const dispatcher = files['Dispatcher.cpp'];
  const busyFunction = /bool IsEditorBusy\([^]*?\n\}/.exec(files['EditorBusy.cpp'])?.[0];
  assert.ok(busyFunction, 'IsEditorBusy exists');
  assert.match(busyFunction, /if \(IsAsyncLoading\(\)\)\s*\{\s*Reason = TEXT\("async_loading"\);\s*return true;\s*\}/);
  const dispatch = /void DispatchRequest\([^]*?\n\}/.exec(dispatcher)?.[0];
  assert.ok(dispatch, 'DispatchRequest exists');
  const status = dispatch.indexOf('if (Request.Operation == TEXT("status"))');
  const busy = dispatch.indexOf('IsEditorBusy(Reason)');
  assert.ok(status >= 0 && busy >= 0 && status < busy);
  assert.match(dispatcher, /DispatchStatus\(Contract, Receipt\)/);
  for (const error of ['not_game_thread', 'garbage_collection', 'package_save', 'object_loading', 'pie_active']) {
    assert.ok(busyFunction.includes(`TEXT("${error}")`), error);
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
    if (['CallTargetIdentityTests.cpp', 'WidgetVariableAndAnimBatchTests.cpp'].includes(name)) {
      assert.match(text, /#if WITH_DEV_AUTOMATION_TESTS/);
      assert.doesNotMatch(text, /\b(?:SavePackage|SaveAsset)\s*\(/);
      continue;
    }
    if (['PersistenceProbeTests.cpp', 'WidgetPersistenceProbeTests.cpp', 'ComponentPersistenceProbeTests.cpp', 'WidgetClickPersistenceProbeTests.cpp', 'WidgetClickLinkPersistenceProbeTests.cpp', 'VariableNodePersistenceProbeTests.cpp', 'DataSchemaFixtureTests.cpp', 'BlueprintMapLiveFixtureTests.cpp', 'WorldFolderFixtureTests.cpp', 'WorldAsyncLoadingTests.cpp'].includes(name)) {
      assert.match(text, /#if WITH_DEV_AUTOMATION_TESTS/);
      continue;
    }
    if (['BlueprintCreate.cpp', 'BlueprintBatch.cpp', 'BlueprintBatchExecution.cpp', 'BlueprintComponentBatch.cpp', 'BlueprintWidgetBatch.cpp', 'BlueprintUnLuaBatch.cpp', 'DataBatchExecution.cpp', 'MaterialScalar.cpp', 'MaterialVector.cpp', 'MaterialStatic.cpp', 'MaterialTexture.cpp', 'MaterialBatch.cpp', 'ActorBatch.cpp', 'PlaySessionController.cpp', 'RuntimeInspect.cpp', 'PythonBridge.cpp', 'DataStructValue.cpp', 'DataContainerValue.cpp', 'DataScalarContainerValue.cpp', 'DataReferenceValue.cpp', 'DataRowExecution.cpp'].includes(name)) continue;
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

test('OpsHost limits declarations to the same nine official operations as the builder', () => {
  const host = files['OpsHost.cpp'];
  const table = host.split('const FDomain Domains[] = {')[1].split('\n};')[0];
  assert.deepEqual([...table.matchAll(/TEXT\("([^"]+)"\)/g)].map(m => m[1]),
    Object.entries(OPS_DOMAINS).flatMap(([name, entry]) => [name, ...entry.operations, ...entry.capabilities]));
  assert.equal(Object.values(OPS_DOMAINS).flatMap(d => d.operations).length, 9);
  assert.match(host, /ValidateOpsModuleDeclaration[\s\S]*ExactSet\(Operations, Allowed\.Operations\)/);
  assert.match(host, /Describe\(nullptr, 0, &Out, &CopyOutput\)/);
  assert.match(host, /NormalizePath\(GrantProject\)\.Equals\(NormalizePath\(Request.Project\), ESearchCase::IgnoreCase\)/);
  assert.match(host, /Active->Validate\([^]*ops_validation_failed[^]*!Out.bExceeded && OpsRouting::IsValidationCode[^]*FUTF8ToTCHAR/);
  assert.match(host, /OpsRouting::Generation\(Previous, Pair.Value, LastGeneration\)/);
  for (const name of ['Describe', 'Validate', 'Run']) {
    assert.match(files['OpsAbi.h'], new RegExp('typedef int \\(\\*F' + name + '\\)\\(const char\\* InputUtf8, unsigned InputBytes, void\\* Context, FEmit Emit\\)'));
    assert.ok(host.includes('std::is_same<UE427OpsAbi::F' + name + ', FEntry>'));
    assert.ok(host.includes('UE427OpsAbi::' + name + 'Export'));
  }
  assert.match(host, /AuditNativeImage\(Bytes, Imports, Required, true,[^]*LoadLibraryExW[^]*Image\.DetachModule\(\)/);
  assert.doesNotMatch(host, /FreeLibrary/);
  assert.match(files['NativeModule.h'], /FLockedImage\(const FLockedImage&\) = delete;[^]*operator=\(const FLockedImage&\) = delete;[^]*HMODULE DetachModule\(\)/);
  assert.match(files['QueryImagePolicy.cpp'], /RequiredExports[^]*Missing\.RemoveAtSwap[^]*Missing\.Num\(\) == 0/);
  assert.match(host, /Active->Generation != Bound.Generation[^]*Active->DllSha256 != Bound.DllSha256[^]*ops_generation_changed_while_queued[^]*Bound.RunFn\(/);
  assert.match(host, /EReturnCode::Error[^]*ops_invalid_output[^]*MoveTemp\(Result->Values\)/);
  assert.match(files['RequestExecutor.cpp'], /TCondensedJsonPrintPolicy[^]*Fits\(Receipt.Get\(\), 8 \* 1024 \* 1024\)[^]*8 \* 1024 \* 1024 \+ 4096[^]*receipt_budget_exceeded/);
  for (const f of ['ReceiptBuilder.cpp', 'MailboxConsumer.cpp', 'LoopbackTransport.cpp']) assert.match(files[f], /TCondensedJsonPrintPolicy/);
});
