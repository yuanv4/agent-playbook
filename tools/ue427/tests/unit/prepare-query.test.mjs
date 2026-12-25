import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildArguments, hostProject, inspectDump, prepareQuery, selectQuery } from '../../dev/prepare-query.mjs';
import { generateRecipeModule, RECIPE_DEFINITIONS } from '../../dev/generate-query-module.mjs';
import { planRead } from '../../src/reading/reader.mjs';
import { recipes } from '../../src/reading/registry.mjs';
import { QUERY_BRIDGE_BUILD } from '../../src/reading/query-contract.mjs';

const target = { project: resolve('Unused.uproject'), target: '/Game/UI/WBP_Main' };
const query = { version: 'ue427-cpp-query-v1', target: { type: 'UTexture2D' }, source: 'emit("width", target.GetSizeX());' };

test('preparation shares the MCP query identity, including aliases, without needing an engine or project', async () => {
  assert.deepEqual(Object.keys(RECIPE_DEFINITIONS).sort(), Object.keys(recipes).filter(id => recipes[id].executor === 'cpp_module').sort());
  for (const recipe of Object.keys(RECIPE_DEFINITIONS)) {
    const request = { ...target, recipe, ...(recipe === 'properties' && { fields: ['SRGB'] }) };
    const planned = planRead(request).queryPlan;
    assert.deepEqual(selectQuery({ recipe }), planned);
    assert.deepEqual(selectQuery({ request }), planned);
  }
  const request = { ...target, action: 'validate_query', content: 'widget.tree', session: 'example' };
  const preview = await prepareQuery({ request, engineRoot: 'ignored' });
  assert.deepEqual(preview, { ...planRead(request).queryPlan, status: 'planned', bridge: QUERY_BRIDGE_BUILD,
    policy: 'ue427-read-policy-v1', approved: false, deployed: false, runtimeVerified: false });
  const custom = { ...target, content: 'cpp.query', query };
  const summary = await prepareQuery({ request: custom });
  assert.equal(summary.queryHash, planRead(custom).queryPlan.queryHash);
  assert.equal(summary.recipeId, 'cpp.query');
  assert.equal(summary.approved, false);
  assert.ok(!JSON.stringify(summary).includes('GetSizeX'));
});

test('preparation refuses disabled, fixed and offline operations, raw C++ and ambiguous input', () => {
  for (const recipe of ['registry', 'registry.discovery', 'static_mesh', 'blueprint.structure', 'cpp.query', 'constructor', '../widget.tree', '--help']) {
    assert.throws(() => selectQuery({ recipe }), /Unknown or disabled/);
  }
  for (const request of [{ ...target, content: 'blueprint.structure' }, { action: 'discover' },
    { ...target, content: 'static_mesh' }, { ...target, content: 'data.structure' },
    { ...target, query: { ...query, target: { ...query.target, objectPath: '/Game/Other.Other' } } },
    { ...target, query: { ...query, expectedRuntime: { bridge: 'other-build' } } },
    { ...target, query: { ...query, source: 'target.UpdateResource();' } }]) {
    assert.throws(() => selectQuery({ request }));
  }
  assert.throws(() => selectQuery({ recipe: 'blueprint', request: target }), /exactly one/);
  assert.throws(() => selectQuery({}), /exactly one/);
});

test('isolated host supplies the request header closure and builds only the selected module', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'query test '));
  try {
    const plan = selectQuery({ recipe: 'widget.tree' });
    const generated = await generateRecipeModule({ ...plan, hostParent: parent });
    const { sourceDir, root, moduleName, pluginPath } = generated;
    assert.equal(pluginPath, join(root, 'Plugins', moduleName, moduleName + '.uplugin'));
    const files = await readdir(sourceDir);
    const bridge = await readdir(new URL('../../native/UE427EditorBridge/Source/UE427EditorBridge/', import.meta.url));
    const recipes = await readdir(new URL('../../native/QueryRecipes/Source/', import.meta.url));
    const shared = await readdir(new URL('../../native/Shared/', import.meta.url));
    const headers = new Set([...bridge, ...recipes, ...shared]);
    assert.ok(files.includes('RecipeRequest.h'));
    for (const name of ['RequestGate', 'BlueprintBatch', 'DataBatch', 'MaterialBatch', 'ActorBatch', 'ComponentScalar',
      'MaterialScalar', 'MaterialVector', 'MaterialStatic', 'MaterialTexture', 'MaterialSources']) {
      assert.ok(!files.includes(name + '.h'), name);
    }
    for (const file of files) {
      const source = await readFile(join(sourceDir, file), 'utf8');
      for (const [, header] of source.matchAll(/^#include "([^/"]+\.h)"/gm)) {
        if (headers.has(header)) assert.ok(files.includes(header), file + ' needs ' + header);
      }
    }
    assert.ok(!files.some(name => /(?:Batch|Dispatcher|QueryHost|RequestGate)\.cpp$/.test(name)));
    assert.deepEqual(hostProject(moduleName), { FileVersion: 3, DisableEnginePluginsByDefault: true, Plugins: [
      { Name: 'UE427EditorBridge', Enabled: false }, { Name: moduleName, Enabled: true },
    ] });
    const args = buildArguments(generated);
    assert.deepEqual(args.slice(0, 3), ['UE4Editor', 'Win64', 'Development']);
    assert.deepEqual(args.filter(arg => arg.startsWith('-Project=')), ['-Project=' + join(root, 'HostProject.uproject')]);
    for (const flag of ['-Plugin=' + pluginPath, '-Module=' + moduleName, '-NoEngineChanges', '-NoBuildUHT', '-NoHotReload', '-NoXGE', '-UsePrecompiled']) {
      assert.ok(args.includes(flag), flag);
    }
    await generated.cleanup();
    assert.deepEqual(await readdir(parent), []);
  } finally { await rm(parent, { recursive: true, force: true }); }
});

test('candidate inspection fails closed on a wrong image, delay imports, ambiguous imports or missing direct entry', () => {
  const dump = [
    '    8664 machine (x64)', ' DLL', '  0 [      0] RVA [size] of Delay Import Directory',
    '  Image has the following dependencies:', '    UE4Editor-Core.dll', '    KERNEL32.dll', '',
    '  Section contains the following exports for example.dll', '   2    1  0003AB00 UE427QueryRun = UE427QueryRun',
  ].join('\r\n');
  assert.throws(() => inspectDump(dump, 'UE427ActionRun'));
  const action = dump.replaceAll('UE427QueryRun', 'UE427ActionRun');
  assert.throws(() => inspectDump(action));
  assert.equal(inspectDump(action, 'UE427ActionRun').entry, 'UE427ActionRun');
  assert.deepEqual(inspectDump(dump).imports, ['UE4Editor-Core.dll', 'KERNEL32.dll']);
  for (const [before, after] of [['8664', '14C'], [' DLL', ' EXE'], ['0 [', '20 ['], ['0]', '1]'],
    ['KERNEL32.dll', '../Kernel32.dll'], ['0003AB00', '00000000'], ['UE427QueryRun', 'Unknown'],
    ['= UE427QueryRun', '= Other.dll.Function'], ['dependencies:', 'unknown:']]) {
    assert.throws(() => inspectDump(dump.replace(before, after)));
  }
});
