import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { APPROVED_UE_POLICY, validateQuerySpec, generateQueryModule as compileQueryModule, queryIdentity } from '../../tools/ue427/src/query/index.mjs';

const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const blueprint = ['BlueprintReport', 'WidgetAnimationReport'];
const def = (operation, view, sources) => Object.freeze({ operation, view, sources });
export const RECIPE_DEFINITIONS = Object.freeze({
  properties: def('read', 'properties', ['PropertyInspection']),
  'texture.settings': def('read', 'properties', ['PropertyInspection']),
  blueprint: def('inspect', 'full', blueprint),
  'blueprint.graphs': def('inspect', 'full', blueprint),
  'blueprint.functions': def('inspect', 'functions', blueprint),
  'blueprint.variables': def('inspect', 'full', blueprint),
  'blueprint.defaults': def('inspect', 'defaults', ['BlueprintDefaults']),
  'data.asset': def('inspect', 'data', ['DataInspection']),
  'data.rows': def('inspect', 'data', ['DataInspection']),
  'material.graph': def('inspect', 'material', ['MaterialInspection']),
  'material.structure': def('inspect', 'material', ['MaterialInspection']),
  'material.overrides': def('inspect', 'material', ['MaterialInspection']),
  'material.local-overrides': def('inspect', 'material', ['MaterialInspection']),
  'niagara.structure': def('inspect_niagara', 'full', ['NiagaraInspection']),
  'widget.tree': def('inspect', 'full', blueprint),
  'widget.animations': def('inspect', 'full', blueprint),
  'world.actors': def('inspect', 'world', ['WorldInspection']),
});
const shared = ['BridgeUtils.h', 'AssetResolver.h', 'AssetResolver.cpp', 'ReflectedFields.h', 'ReflectedFields.cpp', 'ReflectedValueWriter.h', 'ReflectedValueWriter.cpp', 'ReflectedValueTraversal.h', 'PropertyReadTypes.h', 'RequestGate.h', 'ReceiptBuilder.h', 'ReceiptBuilder.cpp', 'ViewContract.h', 'ViewContract.cpp'];
// RequestGate.h embeds batch types in FValidatedRequest. Only their declarations
// belong in the query module. Never link the edit dispatchers or batch implementations.
const requestTypes = ['BlueprintBatch.h', 'DataBatch.h', 'MaterialBatch.h', 'ActorBatch.h', 'ComponentScalar.h',
  'MaterialScalar.h', 'MaterialVector.h', 'MaterialStatic.h', 'MaterialTexture.h', 'MaterialSources.h'];
const modules = ['Core', 'CoreUObject', 'Engine', 'UnrealEd', 'Slate', 'SlateCore', 'UMG', 'UMGEditor', 'MovieScene', 'MovieSceneTracks', 'BlueprintGraph', 'Json', 'Projects'];

async function moduleDirectory(queryHash, hostParent, prefix) {
  const root = await fs.mkdtemp(hostParent ? path.join(hostParent, 'q-') : path.join(os.tmpdir(), prefix));
  const moduleName = `UE427Query_${queryHash.slice(0, 20)}`;
  const pluginRoot = path.join(root, hostParent ? 'Plugins' : '', moduleName);
  const sourceDir = path.join(pluginRoot, 'Source', moduleName);
  const cleanup = () => fs.rm(root, { recursive: true, force: true });
  return { root, moduleName, pluginRoot, sourceDir, cleanup };
}

export async function generateRecipeModule({ recipeId, queryHash, identity = {}, includeTests = false, hostParent } = {}) {
  const recipe = RECIPE_DEFINITIONS[recipeId];
  if (typeof recipeId !== 'string' || !Object.hasOwn(RECIPE_DEFINITIONS, recipeId)) throw new TypeError('Unknown or disabled native recipe');
  if (!/^[a-f0-9]{64}$/.test(queryHash ?? '')) throw new TypeError('queryHash must be lowercase SHA256');
  const { root, moduleName, pluginRoot, sourceDir, cleanup } = await moduleDirectory(queryHash, hostParent, 'ue427-query-module-');
  try {
    await fs.mkdir(sourceDir, { recursive: true });
    const bridge = path.join(repository, 'tools/ue427/native/UE427EditorBridge/Source/UE427EditorBridge');
    const sources = path.join(repository, 'tools/ue427/native/QueryRecipes/Source');
    for (const name of [...shared, ...requestTypes]) await fs.copyFile(path.join(bridge, name), path.join(sourceDir, name));
    for (const name of ['RecipeParameters.cpp', 'RecipeDispatch.h', 'RecipeEntry.cpp']) await fs.copyFile(path.join(sources, name), path.join(sourceDir, name));
    await fs.copyFile(path.join(sources, 'RecipeSelectors.h'), path.join(sourceDir, 'RecipeSelectors.h'));
    await fs.copyFile(path.join(sources, 'RecipeSelectors.cpp'), path.join(sourceDir, 'RecipeSelectors.cpp'));
    for (const name of recipe.sources) for (const ext of ['.cpp', '.h']) await fs.copyFile(path.join(sources, name + ext), path.join(sourceDir, name + ext));
    const dispatch = (await fs.readFile(path.join(sources, 'RecipeDispatch.cpp'), 'utf8')).replace(/\r\n/g, '\n');
    const selected = recipe.operation === 'read' ? 'Properties' : recipe.operation === 'inspect_niagara' ? 'Niagara' : ({ material: 'Material', data: 'Data', defaults: 'Blueprint', full: 'Blueprint', functions: 'Blueprint' })[recipe.view];
    let body;
    if (recipe.view === 'world') body = `Receipt.SetEnvelope(Contract, Request.View); Receipt.Get()->SetStringField(TEXT("asset"), Request.Asset); FString Error; if (InspectEditorWorld(Request.Asset, Receipt.Get(), Error)) { Receipt.Get()->SetStringField(TEXT("asset_kind"), TEXT("editor_world")); Receipt.CompleteEnvelope(Contract, true); Receipt.SetStatus(TEXT("ok")); } else Receipt.Fail(Error, TEXT("unsupported"));`;
    else body = `Dispatch${selected}(Request, Contract, Receipt);`;
    let functions = '';
    if (selected && recipe.view !== 'world') {
      const start = dispatch.indexOf(`void Dispatch${selected}(`);
      if (start < 0) throw new Error(`Missing recipe acquisition body ${selected}`);
      const opening = dispatch.indexOf('{', start);
      let cursor = opening + 1, depth = 1;
      while (depth && cursor < dispatch.length) { if (dispatch[cursor] === '{') depth++; else if (dispatch[cursor] === '}') depth--; cursor++; }
      if (depth) throw new Error(`Incomplete recipe acquisition body ${selected}`);
      functions = dispatch.slice(start, cursor);
      if (selected === 'Blueprint') functions = functions.replace(/const bool bOk = Request.View == TEXT\("defaults"\)[\s\S]*?: BuildBlueprintReport\(BP, Receipt.Get\(\), Request.View, Request.MemberNames, bPartial, Error\);/, recipe.view === 'defaults' ? 'const bool bOk = InspectBlueprintDefaults(BP, Receipt.Get(), Request.PropertyNames, Error);' : 'const bool bOk = BuildBlueprintReport(BP, Receipt.Get(), Request.View, Request.MemberNames, bPartial, Error);');
    }
    const includes = recipe.sources.map(n => `#include "${n}.h"`).join('\n');
    await fs.writeFile(path.join(sourceDir, 'RecipeDispatch.cpp'), `#include "RecipeDispatch.h"\n#include "RequestGate.h"\n#include "ReceiptBuilder.h"\n#include "AssetResolver.h"\n#include "BridgeUtils.h"\n#include "ReflectedFields.h"\n#include "Engine/Blueprint.h"\n#include "UObject/Package.h"\n#include "Misc/PackageName.h"\n${includes}\nnamespace {\nFString ObjectPathForPackage(const FString& Asset) { return Asset + TEXT(".") + FPackageName::GetShortName(Asset); }\n${functions}\n}\nvoid DispatchRecipeRequest(const FValidatedRequest& Request, FReceiptBuilder& Receipt) { FViewContract Contract; if (!FindViewContract(Request.Operation, Request.View, Contract)) { Receipt.Fail(TEXT("invalid_recipe_contract")); return; } ${body} }\n`);
    await fs.writeFile(path.join(sourceDir, 'RecipeBinding.h'), `#pragma once\n#define UE427_RECIPE_ID TEXT(${JSON.stringify(recipeId)})\n#define UE427_RECIPE_OPERATION TEXT(${JSON.stringify(recipe.operation)})\n#define UE427_RECIPE_VIEW TEXT(${JSON.stringify(recipe.view)})\n#define UE427_QUERY_HASH TEXT(${JSON.stringify(queryHash)})\n`);
    await fs.writeFile(path.join(sourceDir, `${moduleName}.cpp`), `#include "Modules/ModuleManager.h"\nIMPLEMENT_MODULE(FDefaultModuleImpl, ${moduleName})\n`);
    await fs.writeFile(path.join(sourceDir, `${moduleName}.Build.cs`), `using UnrealBuildTool;\npublic class ${moduleName} : ModuleRules { public ${moduleName}(ReadOnlyTargetRules Target) : base(Target) { PCHUsage = PCHUsageMode.UseExplicitOrSharedPCHs; bUseUnity = false; PrivateDependencyModuleNames.AddRange(new string[] { ${modules.map(n => JSON.stringify(n)).join(', ')} }); } }\n`);
    if (includeTests) {
      const fixtures = recipe.view === 'properties' ? ['PropertyReadTests.cpp'] : recipe.view === 'data' ? ['DataSchemaIdentityTests.cpp'] : recipe.view === 'world' ? ['WorldInspectionTests.cpp', 'WorldFlagsTests.cpp', 'WorldAsyncLoadingTests.cpp'] : recipe.sources.includes('BlueprintReport') ? ['WidgetAnimationReportTests.cpp'] : [];
      const fixtureDir = path.join(sourceDir, 'Tests');
      await fs.mkdir(fixtureDir);
      for (const fixture of fixtures) await fs.copyFile(path.join(sources, 'Tests', fixture), path.join(fixtureDir, fixture));
      if (recipe.view === 'properties') await fs.copyFile(path.join(sources, 'Tests', 'PropertyReadFixture.h'), path.join(sourceDir, 'PropertyReadFixture.h'));
      await fs.writeFile(path.join(sourceDir, 'Dispatcher.h'), '#pragma once\n#include "RecipeDispatch.h"\nvoid DispatchRequest(const FValidatedRequest&, FReceiptBuilder&);\n');
      await fs.writeFile(path.join(fixtureDir, 'RecipeTestAdapter.cpp'), '#if WITH_DEV_AUTOMATION_TESTS\n#include "RequestGate.h"\n#include "RecipeDispatch.h"\nFGateResult GateRecipeParameters(const TSharedRef<FJsonObject>&, const FString&, const FGateContext&);\nFGateResult GateRequest(const TSharedRef<FJsonObject>& Body, const FString& Id, const FGateContext& Context) { return GateRecipeParameters(Body, Id, Context); }\nvoid DispatchRequest(const FValidatedRequest& Request, FReceiptBuilder& Receipt) { DispatchRecipeRequest(Request, Receipt); }\n#endif\n');
    }
    const pluginPath = path.join(pluginRoot, `${moduleName}.uplugin`);
    await fs.writeFile(pluginPath, JSON.stringify({ FileVersion: 3, Version: 1, VersionName: '1', FriendlyName: recipeId, CanContainContent: false, Modules: [{ Name: moduleName, Type: 'Editor', LoadingPhase: 'None' }] }, null, 2));
    await fs.writeFile(path.join(root, 'query-build-plan.json'), JSON.stringify({ version: 'ue427-cpp-query-v1', recipeId, queryHash, identity, approved: false, note: 'Generation is not compilation or policy approval.' }, null, 2));
    return { root, pluginPath, sourceDir, moduleName, uat: { command: 'RunUAT.bat', args: ['BuildPlugin', `-Plugin=${pluginPath}`, `-Package=${path.join(root, 'Package')}`, '-TargetPlatforms=Win64', '-VS2019'] }, cleanup };
  } catch (error) { await cleanup(); throw error; }
}
export const generateQueryModule = generateRecipeModule;

export async function generateConstrainedQueryModule({ spec, identity = {}, hostParent } = {}) {
  validateQuerySpec(spec);
  const queryHash = queryIdentity(spec);
  const objectPath = spec.target.objectPath ?? '';
  const binding = {
    preamble: `#include "CoreMinimal.h"
#include "Json.h"
#include "Engine/Texture2D.h"
#include "Containers/StringConv.h"
#include "Serialization/JsonReader.h"
#include "Serialization/JsonSerializer.h"
#include "Misc/PackageName.h"
#include "UObject/UObjectGlobals.h"
#include "UObject/StrongObjectPtr.h"
#include "UObject/Package.h"
#include "UObject/GarbageCollection.h"
#include "Editor.h"
`,
    targetBinding: `
    if (!IsInGameThread() || IsGarbageCollecting() || GIsSavingPackage || IsLoading() || IsAsyncLoading() || (GEditor && GEditor->PlayWorld)) throw std::runtime_error("editor_busy");
    FUTF8ToTCHAR Decoded(inputUtf8, static_cast<int32>(inputBytes));
    TSharedPtr<FJsonObject> Envelope;
    if (!FJsonSerializer::Deserialize(TJsonReaderFactory<>::Create(FString(Decoded.Length(), Decoded.Get())), Envelope) || !Envelope.IsValid()) throw std::runtime_error("invalid_input");
    const TSharedPtr<FJsonObject>* Query = nullptr;
    const TSharedPtr<FJsonObject>* Parameters = nullptr;
    const TSharedPtr<FJsonObject>* QuerySpec = nullptr;
    const TSharedPtr<FJsonObject>* TargetSpec = nullptr;
    FString Asset, Hash, RecipeId, Type, TargetPath;
    if (!Envelope->TryGetStringField(TEXT("asset"), Asset) || !FPackageName::IsValidLongPackageName(Asset) ||
        !Envelope->TryGetObjectField(TEXT("query"), Query) || !Query ||
        !(*Query)->TryGetStringField(TEXT("queryHash"), Hash) || Hash != TEXT(${JSON.stringify(queryHash)}) ||
        !(*Query)->TryGetStringField(TEXT("recipeId"), RecipeId) || RecipeId != TEXT("cpp.query") ||
        !Envelope->TryGetObjectField(TEXT("parameters"), Parameters) || !Parameters ||
        !(*Parameters)->TryGetObjectField(TEXT("querySpec"), QuerySpec) || !QuerySpec ||
        !(*QuerySpec)->TryGetObjectField(TEXT("target"), TargetSpec) || !TargetSpec ||
        !(*TargetSpec)->TryGetStringField(TEXT("type"), Type) || Type != TEXT("UTexture2D")) throw std::runtime_error("target_binding_mismatch");
    (*TargetSpec)->TryGetStringField(TEXT("objectPath"), TargetPath);
    if (TargetPath != TEXT(${JSON.stringify(objectPath)})) throw std::runtime_error("target_path_mismatch");
    if (TargetPath.IsEmpty()) TargetPath = Asset + TEXT(".") + FPackageName::GetShortName(Asset);
    if (FPackageName::ObjectPathToPackageName(TargetPath) != Asset) throw std::runtime_error("target_package_mismatch");
    UTexture2D* Resident = FindObject<UTexture2D>(nullptr, *TargetPath);
    const EObjectFlags UnsafeFlags = RF_NeedLoad | RF_NeedPostLoad | RF_NeedPostLoadSubobjects | RF_BeginDestroyed | RF_FinishDestroyed;
    if (!IsValid(Resident) || Resident->HasAnyFlags(UnsafeFlags) || !IsValid(Resident->GetClass()) ||
        Resident->GetClass()->HasAnyFlags(UnsafeFlags) || Resident->GetClass() != UTexture2D::StaticClass() ||
        Resident->GetOutermost()->GetName() != Asset) throw std::runtime_error("target_not_resident_or_ready");
    TStrongObjectPtr<UTexture2D> Lifetime(Resident);
    const UTexture2D& target = *Lifetime.Get();
`,
  };
  const generated = compileQueryModule(spec, { policy: APPROVED_UE_POLICY, binding });
  const { root, moduleName, pluginRoot, sourceDir, cleanup } = await moduleDirectory(queryHash, hostParent, 'ue427-cpp-query-module-');
  try {
    await fs.mkdir(sourceDir, { recursive: true });
    await fs.writeFile(path.join(sourceDir, 'ConstrainedQuery.cpp'), generated.source);
    await fs.writeFile(path.join(sourceDir, `${moduleName}.cpp`), `#include "Modules/ModuleManager.h"\nIMPLEMENT_MODULE(FDefaultModuleImpl, ${moduleName})\n`);
    await fs.writeFile(path.join(sourceDir, `${moduleName}.Build.cs`), `using UnrealBuildTool;\npublic class ${moduleName} : ModuleRules { public ${moduleName}(ReadOnlyTargetRules Target) : base(Target) { PCHUsage = PCHUsageMode.UseExplicitOrSharedPCHs; bUseUnity = false; bEnableExceptions = true; CppStandard = CppStandardVersion.Cpp17; PrivateDependencyModuleNames.AddRange(new string[] { "Core", "CoreUObject", "Engine", "UnrealEd", "Json" }); } }\n`);
    const pluginPath = path.join(pluginRoot, `${moduleName}.uplugin`);
    await fs.writeFile(pluginPath, JSON.stringify({ FileVersion: 3, Version: 1, VersionName: '1', FriendlyName: 'Constrained C++ query', CanContainContent: false, Modules: [{ Name: moduleName, Type: 'Editor', LoadingPhase: 'None' }] }, null, 2));
    await fs.writeFile(path.join(root, 'query-build-plan.json'), JSON.stringify({ version: generated.version, recipeId: 'cpp.query', queryHash, sourceHash: generated.sourceHash, policyHash: generated.policyHash, policy: APPROVED_UE_POLICY.id, identity, approved: false, verified: false, note: 'Source generation only. Native compilation and execution are separate authorization boundaries.' }, null, 2));
    return { ...generated, root, pluginPath, sourceDir, moduleName, uat: { command: 'RunUAT.bat', args: ['BuildPlugin', `-Plugin=${pluginPath}`, `-Package=${path.join(root, 'Package')}`, '-TargetPlatforms=Win64', '-VS2019'] }, cleanup };
  } catch (error) { await cleanup(); throw error; }
}
