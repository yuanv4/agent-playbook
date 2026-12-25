import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { generateRecipeModule, generateConstrainedQueryModule, RECIPE_DEFINITIONS } from '../../dev/generate-query-module.mjs';
import { queryIdentity } from '../../src/query/index.mjs';

const hash = 'a'.repeat(64);
test('generates real UE plugin sources for a new constrained expression with an audited resident binding', async () => {
  const spec = { version: 'ue427-cpp-query-v1', target: { type: 'UTexture2D', objectPath: '/Game/Textures/T.T' }, source: 'emit("area", target.GetSizeX() * target.GetSizeY());' };
  const generated = await generateConstrainedQueryModule({ spec, identity: { engine: 'test-only-unverified' } });
  try {
    assert.equal(path.dirname(generated.root), os.tmpdir());
    assert.equal(generated.queryHash, queryIdentity(spec));
    const source = await fs.readFile(path.join(generated.sourceDir, 'ConstrainedQuery.cpp'), 'utf8');
    for (const required of ['FindObject<UTexture2D>', 'TStrongObjectPtr<UTexture2D>', 'UTexture2D::StaticClass()', 'ObjectPathToPackageName', 'RF_NeedPostLoad', 'IsGarbageCollecting()', 'IsAsyncLoading()', 'querySpec', 'target.GetSizeX()', 'target.GetSizeY()', 'UE427QueryRun']) assert.ok(source.includes(required), required);
    assert.ok(source.includes(generated.queryHash));
    assert.doesNotMatch(source, /LoadObject<|StaticLoadObject|GetDefaultObject\(true\)/);
    const rules = await fs.readFile(path.join(generated.sourceDir, `${generated.moduleName}.Build.cs`), 'utf8');
    assert.ok(rules.includes('bEnableExceptions = true'));
    assert.ok(rules.includes('CppStandardVersion.Cpp17'));
    assert.ok(rules.includes('"CoreUObject"'));
    assert.equal(JSON.parse(await fs.readFile(generated.pluginPath, 'utf8')).Modules[0].LoadingPhase, 'None');
    const plan = JSON.parse(await fs.readFile(path.join(generated.root, 'query-build-plan.json'), 'utf8'));
    assert.equal(plan.recipeId, 'cpp.query');
    assert.equal(plan.approved, false);
    assert.equal(plan.verified, false);
    assert.equal(plan.sourceHash, generated.sourceHash);
    assert.equal(plan.policyHash, generated.policyHash);
    assert.ok(generated.uat.args.includes(`-Plugin=${generated.pluginPath}`));
  } finally { await generated.cleanup(); }
  await assert.rejects(fs.stat(generated.root), { code: 'ENOENT' });
});
test('custom UE generation rejects unapproved APIs and forged public binding', async () => {
  const spec = { version: 'ue427-cpp-query-v1', target: { type: 'UTexture2D' }, source: 'emit("x", target.UpdateResource());' };
  await assert.rejects(generateConstrainedQueryModule({ spec }), error => error.diagnostic?.code === 'unapproved_member');
  await assert.rejects(generateConstrainedQueryModule({ spec: { ...spec, binding: { audited: true } } }), /Unknown public query field/);
});
for (const [recipeId, recipe] of Object.entries(RECIPE_DEFINITIONS)) {
  test(`generates actual isolated source module for ${recipeId}`, async () => {
    const generated = await generateRecipeModule({ recipeId, queryHash: hash });
    try {
      assert.equal(path.dirname(generated.root), os.tmpdir());
      assert.equal(JSON.parse(await fs.readFile(generated.pluginPath, 'utf8')).Modules[0].LoadingPhase, 'None');
      const names = await fs.readdir(generated.sourceDir);
      for (const name of ['AssetResolver.h', 'AssetResolver.cpp', 'RecipeRequest.h']) {
        assert.equal(await fs.readFile(path.join(generated.sourceDir, name), 'utf8'),
          await fs.readFile(new URL(`../../native/QueryRecipes/Source/${name}`, import.meta.url), 'utf8'));
      }
      for (const name of ['BridgeUtils.h', 'PropertyReadTypes.h', 'ReflectedFields.cpp', 'ReflectedFields.h',
        'ReflectedValueWriter.cpp', 'ReflectedValueWriter.h', 'ReflectedValueTraversal.h']) {
        assert.deepEqual(await fs.readFile(path.join(generated.sourceDir, name)), await fs.readFile(new URL(`../../native/Shared/${name}`, import.meta.url)));
      }
      for (const name of names) assert.doesNotMatch(name, /^(?:RequestGate|\w+Batch|ComponentScalar|Material(?:Scalar|Vector|Static|Texture|Sources))\.h$/);
      assert.ok(!names.includes('Tests'));
      for (const source of recipe.sources) {
        assert.ok(names.includes(`${source}.cpp`));
        assert.equal(await fs.readFile(path.join(generated.sourceDir, `${source}.cpp`), 'utf8'), await fs.readFile(new URL(`../../native/QueryRecipes/Source/${source}.cpp`, import.meta.url), 'utf8'));
      }
      assert.ok(!names.includes('QueryHost.cpp'));
      assert.ok(!names.includes('Dispatcher.cpp'));
      assert.ok(!names.includes('RegistryInspection.cpp'));
      assert.ok(!names.includes('StaticMeshInspection.cpp'));
      const dispatch = await fs.readFile(path.join(generated.sourceDir, 'RecipeDispatch.cpp'), 'utf8');
      assert.ok(!dispatch.includes('DispatchBlueprintEdit'));
      assert.ok(!dispatch.includes('void DispatchRequest'));
      const parameters = await fs.readFile(path.join(generated.sourceDir, 'RecipeParameters.cpp'), 'utf8');
      assert.doesNotMatch(dispatch + parameters, /edit_blueprint|edit_data_table|EditOperation|RequestGate|FValidatedRequest/);
      assert.match(dispatch, /DispatchRecipeRequest\(const FRecipeRequest&/);
      const expected = ({ properties: 'InspectProperties', defaults: 'InspectBlueprintDefaults', data: 'InspectDataAsset', material: 'InspectMaterialAsset', world: 'InspectEditorWorld' })[recipe.view] ?? (recipe.operation === 'inspect_niagara' ? 'InspectNiagaraAsset' : 'BuildBlueprintReport');
      assert.ok(dispatch.includes(`${expected}(`), expected);
      assert.ok(!dispatch.includes('static_mesh_inspection'));
      const binding = await fs.readFile(path.join(generated.sourceDir, 'RecipeBinding.h'), 'utf8');
      assert.ok(binding.includes(`TEXT("${recipeId}")`));
      assert.ok(binding.includes(`TEXT("${recipe.operation}")`));
      assert.ok(binding.includes(`TEXT("${recipe.view}")`));
      const entry = await fs.readFile(path.join(generated.sourceDir, 'RecipeEntry.cpp'), 'utf8');
      assert.ok(entry.includes('extern "C" __declspec(dllexport) int UE427QueryRun('));
      assert.ok(generated.uat.args.includes('-TargetPlatforms=Win64'));
      assert.ok(generated.uat.args.every(arg => !arg.includes('D:\\UE_GitHub')));
      assert.equal(JSON.parse(await fs.readFile(path.join(generated.root, 'query-build-plan.json'), 'utf8')).approved, false);
    } finally { await generated.cleanup(); }
    await assert.rejects(fs.stat(generated.root), { code: 'ENOENT' });
  });
}
test('rejects disabled or unknown recipes and unbound query identity before creating output', async () => {
  for (const recipeId of ['registry', 'registry.discovery', 'registry.subpaths', 'static_mesh', '../blueprint', 'other']) await assert.rejects(generateRecipeModule({ recipeId, queryHash: hash }), /Unknown or disabled/);
  await assert.rejects(generateRecipeModule({ recipeId: 'blueprint', queryHash: '../bad' }), /SHA256/);
});
test('optional fixture module carries original property behavior tests and UHT fixture into temporary plugin', async () => {
  const generated = await generateRecipeModule({ recipeId: 'properties', queryHash: hash, includeTests: true });
  try {
    assert.equal(await fs.readFile(path.join(generated.sourceDir, 'Tests', 'AssetResolverTests.cpp'), 'utf8'),
      await fs.readFile(new URL('../../native/QueryRecipes/Source/Tests/AssetResolverTests.cpp', import.meta.url), 'utf8'));
    assert.equal(await fs.readFile(path.join(generated.sourceDir, 'Tests', 'PropertyReadTests.cpp'), 'utf8'), await fs.readFile(new URL('../../native/QueryRecipes/Source/Tests/PropertyReadTests.cpp', import.meta.url), 'utf8'));
    assert.ok((await fs.readFile(path.join(generated.sourceDir, 'PropertyReadFixture.h'), 'utf8')).includes('PropertyReadFixture.generated.h'));
    assert.ok((await fs.readFile(path.join(generated.sourceDir, 'Tests', 'RecipeTestAdapter.cpp'), 'utf8')).includes('#if WITH_DEV_AUTOMATION_TESTS'));
  } finally { await generated.cleanup(); }
});
test('each generation owns a unique temporary plugin', async () => {
  const a = await generateRecipeModule({ recipeId: 'properties', queryHash: hash });
  const b = await generateRecipeModule({ recipeId: 'properties', queryHash: hash });
  try { assert.notEqual(a.root, b.root); } finally { await a.cleanup(); await b.cleanup(); }
});
test('recipe fixture adapters and collectors have a closed set of local headers without the kernel gate', async () => {
  const local = new Set();
  for (const root of ['Shared', 'UE427EditorBridge/Source/UE427EditorBridge', 'QueryRecipes/Source']) {
    for (const name of await fs.readdir(new URL(`../../native/${root}/`, import.meta.url))) local.add(name);
  }
  for (const recipeId of ['properties', 'world.actors', 'data.rows', 'widget.tree']) {
    const generated = await generateRecipeModule({ recipeId, queryHash: hash, includeTests: true });
    try {
      const names = await fs.readdir(generated.sourceDir, { recursive: true });
      const rules = await fs.readFile(path.join(generated.sourceDir, generated.moduleName + '.Build.cs'), 'utf8');
      assert.ok(rules.includes('PrivateIncludePaths.Add(ModuleDirectory)'));
      assert.ok(names.includes('RecipeRequest.h'));
      assert.ok(!names.includes('RequestGate.h'));
      for (const file of names.filter(name => /\.(?:cpp|h)$/.test(name))) {
        const source = await fs.readFile(path.join(generated.sourceDir, file), 'utf8');
        assert.doesNotMatch(source, /RequestGate\.h|FValidatedRequest/, file);
        for (const [, header] of source.matchAll(/^#include "([^/"]+\.h)"/gm)) {
          if (local.has(header)) assert.ok(names.includes(header), file + ' needs ' + header);
        }
      }
    } finally { await generated.cleanup(); }
  }
});
test('generic bridge has no domain acquisition implementation or live legacy branch', async () => {
  const base = new URL('../../native/UE427EditorBridge/Source/UE427EditorBridge/', import.meta.url);
  const names = await fs.readdir(base);
  for (const name of ['AssetResolver', 'AssetResolverTests', 'BlueprintReport', 'BlueprintDefaults', 'WidgetAnimationReport', 'DataInspection', 'PropertyInspection', 'MaterialInspection', 'NiagaraInspection', 'WorldInspection', 'RegistryInspection', 'RegistryDiscovery', 'StaticMeshInspection']) assert.ok(!names.includes(`${name}.cpp`), name);
  const dispatcher = await fs.readFile(new URL('Dispatcher.cpp', base), 'utf8');
  assert.ok(dispatcher.includes('ExecuteQuery(Request, Receipt)'));
  assert.doesNotMatch(dispatcher, /Inspect(?:Niagara|Material|Data|Properties|EditorWorld)|BuildBlueprintReport|InspectBlueprintDefaults/);
  assert.doesNotMatch(dispatcher, /#include "(?:BlueprintReport|NiagaraInspection|MaterialInspection|PropertyInspection|WorldInspection)\.h"/);
  const gate = await fs.readFile(new URL('RequestGate.cpp', base), 'utf8');
  assert.ok(gate.includes('legacy_read_operation_disabled'));
  const host = await fs.readFile(new URL('QueryHost.cpp', base), 'utf8');
  for (const guard of ['query_trust_not_configured', 'query_manifest_untrusted', 'query_artifact_hash_mismatch', 'query_runtime_identity_mismatch', 'query_result_identity_mismatch', 'query_result_contract_mismatch', 'query_budget_exhausted', 'query_cancelled']) assert.ok(host.includes(guard), guard);
});
