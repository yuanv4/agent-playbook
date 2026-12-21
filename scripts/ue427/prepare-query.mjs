import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { inside, localPath, readBytes, utf8 } from '../../tools/ue427/mcp/ue427/files.mjs';
import { APPROVED_UE_POLICY } from '../../tools/ue427/src/query/policy.mjs';
import { QUERY_BRIDGE_BUILD, QUERY_POLICY, queryDigest, recipeQueryPlan } from '../../tools/ue427/src/reading/query-contract.mjs';
import { planRead } from '../../tools/ue427/src/reading/reader.mjs';
import { recipes } from '../../tools/ue427/src/reading/registry.mjs';
import { generateConstrainedQueryModule, generateRecipeModule, RECIPE_DEFINITIONS } from './generate-query-module.mjs';

const repository = fileURLToPath(new URL('../../', import.meta.url));
const run = promisify(execFile);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const json = async file => JSON.parse(utf8(await readBytes(await localPath(file), 1024 * 1024)));
const save = (file, value) => writeFile(file, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });

export function selectQuery({ recipe, request }) {
  if ((recipe === undefined) === (request === undefined)) throw new Error('Specify exactly one of --recipe or --request');
  if (request !== undefined) {
    const { args, queryPlan } = planRead(request);
    if (!queryPlan || args.source || !['read', 'validate_query', 'discover'].includes(args.action)) {
      throw new Error('Expected ue427_read arguments for a resident query');
    }
    if (queryPlan.recipeId === 'cpp.query') {
      const { target, expectedRuntime } = queryPlan.spec;
      if (target.objectPath && target.objectPath.split('.')[0] !== args.target) throw new Error('Query object path belongs to a different package');
      if (expectedRuntime?.bridge && expectedRuntime.bridge !== QUERY_BRIDGE_BUILD) throw new Error('Query expects a different bridge build');
      return queryPlan;
    }
    recipe = queryPlan.recipeId;
  }
  if (typeof recipe !== 'string' || !Object.hasOwn(RECIPE_DEFINITIONS, recipe) || recipes[recipe]?.executor !== 'cpp_module') {
    throw new Error('Unknown or disabled native recipe. For cpp.query use --request');
  }
  return recipeQueryPlan(recipe);
}

// UBT can emit intermediate files for every enabled plugin during planning,
// even with -Module and -NoEngineChanges. Keep the installed bridge out of the graph.
export function hostProject(moduleName) {
  return { FileVersion: 3, DisableEnginePluginsByDefault: true, Plugins: [
    { Name: 'UE427EditorBridge', Enabled: false }, { Name: moduleName, Enabled: true },
  ] };
}

export function buildArguments({ root, moduleName, pluginPath }) {
  return ['UE4Editor', 'Win64', 'Development', '-Project=' + join(root, 'HostProject.uproject'),
    '-Plugin=' + pluginPath, '-Module=' + moduleName, '-NoEngineChanges', '-NoBuildUHT', '-NoHotReload',
    '-UsePrecompiled', '-NoXGE', '-MaxParallelActions=4', '-IWYU', '-NoUBTMakefiles', '-2019', '-Log=' + join(root, 'BuildQuery.log')];
}

// Static inspection only. The native QueryHost independently checks the pinned
// manifest, import residency, runtime identities and budgets before any load.
export function inspectDump(output, entry = 'UE427QueryRun') {
  if (!['UE427QueryRun', 'UE427ActionRun'].includes(entry)) throw new TypeError('Unsupported native entry');
  if (!/^\s*8664 machine \(x64\)\s*$/m.test(output) || !/^\s*DLL\s*$/m.test(output)) throw new Error('Expected a Win64 DLL');
  if (!/^\s*0+\s+\[\s*0+\]\s+RVA \[size\] of Delay Import Directory\s*$/m.test(output)) throw new Error('Missing or nonempty delay import directory');
  const direct = new RegExp(String.raw`^\s*\d+\s+[\da-fA-F]+\s+(?!0+\s)[\da-fA-F]+\s+${entry}(?:\s+= ${entry})?[ \t]*\r?$`, 'm');
  if (!direct.test(output)) throw new Error('Missing direct ' + entry + ' export');
  const dependencies = output.split('Image has the following dependencies:')[1]?.split('Section contains the following exports')[0];
  const imports = dependencies?.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (!imports?.length || imports.some(name => !/^[\w.-]+\.dll$/i.test(name))) throw new Error('Unrecognized DLL import list');
  return { machine: 'x64', entry, delayImports: false, imports };
}

async function sourceDigest(sourceDir) {
  const files = (await readdir(sourceDir)).sort();
  return queryDigest(await Promise.all(files.map(async name => [name, sha256(await readFile(join(sourceDir, name)))])));
}

// Only discard the two intermediate trees from our fresh host after a successful
// build. In source engines a single private shared PCH can exceed one GiB.
async function discardIntermediates({ root, pluginPath }) {
  for (const parent of [root, dirname(pluginPath)]) {
    const dir = await localPath(join(parent, 'Intermediate'), root, { allowMissing: true });
    await rm(dir, { recursive: true, force: true, maxRetries: 2 });
  }
}

async function compile(generated, ubt, entry) {
  const { root, moduleName } = generated;
  await save(join(root, 'HostProject.uproject'), hostProject(moduleName));
  const options = { cwd: root, windowsHide: true, shell: false, maxBuffer: 8 * 1024 * 1024 };
  let output;
  try {
    const { stdout } = await run(ubt, buildArguments(generated), options);
    output = stdout;
  } catch (error) {
    const detail = [error.stdout, error.stderr].join('\n').split(/\r?\n/).find(line => /error (?:C|LNK)\d+|ERROR:|would modify the following engine files/i.test(line));
    throw new Error(detail?.trim() || error.message, { cause: error });
  }
  const tool = output.match(/^Using (Visual Studio 2019 [\d.]+) toolchain \((.+)\) and (Windows [\d.]+ SDK) \(/m);
  if (!tool) throw new Error('UBT did not identify a VS2019 toolchain and Windows SDK');
  const dumpbin = await localPath(join(tool[2], 'bin', 'Hostx64', 'x64', 'dumpbin.exe'));
  const path = await localPath(join(dirname(generated.pluginPath), 'Binaries', 'Win64', 'UE4Editor-' + moduleName + '.dll'), root);
  const hash = async () => sha256(await readBytes(path, 128 * 1024 * 1024));
  const before = await hash();
  const { stdout } = await run(dumpbin, ['/nologo', '/headers', '/dependents', '/exports', path],
    { ...options, env: { ...process.env, VSLANG: '1033' } });
  const image = inspectDump(stdout, entry);
  if (await hash() !== before) throw new Error('DLL changed during inspection');
  return { path, sha256: before, toolchain: tool[1] + ' / ' + tool[3], ...image };
}

export async function prepareQuery({ recipe, request, engineRoot, build = false }) {
  const plan = selectQuery({ recipe, request });
  const { version, recipeId, queryHash, spec } = plan;
  const identity = { version, recipeId, queryHash, bridge: QUERY_BRIDGE_BUILD, policy: spec ? APPROVED_UE_POLICY.id : QUERY_POLICY };
  const result = { ...identity, approved: false, runtimeVerified: false, deployed: false };
  if (!build) return { ...result, status: 'planned' };
  const generate = spec ? generateConstrainedQueryModule : generateRecipeModule;
  return buildNativeModule({ engineRoot, plan, identity, generate, entry: 'UE427QueryRun', folder: 'queries', kind: 'query' });
}

export async function buildNativeModule({ engineRoot, plan, identity, generate, entry, folder, kind }) {
  const result = { ...identity, approved: false, runtimeVerified: false, deployed: false };
  if (process.platform !== 'win32') throw new Error('Building UE4.27 modules requires Win64');
  const engine = await localPath(engineRoot);
  const hostParent = await localPath(join(repository, 'dist', folder), repository, { allowMissing: true });
  if (inside(engine, hostParent)) throw new Error('Build output must be outside the engine tree');
  const ubt = await localPath(join(engine, 'Engine/Binaries/DotNET/UnrealBuildTool.exe'), engine);
  const versionFile = join(engine, 'Engine/Build/Build.version');
  const buildVersion = await json(versionFile);
  const { MajorVersion, MinorVersion, PatchVersion } = buildVersion;
  const engineVersion = [MajorVersion, MinorVersion, PatchVersion].join('.');
  if (MajorVersion !== 4 || MinorVersion !== 27 || !Number.isInteger(PatchVersion) ||
      (plan.spec && engineVersion !== APPROVED_UE_POLICY.engineVersion)) throw new Error('Unsupported engine for this module');
  const modules = join(engine, 'Engine/Binaries/Win64/UE4Editor.modules');
  const { BuildId: engineBuildId } = await json(modules);
  if (typeof engineBuildId !== 'string' || !engineBuildId.trim()) throw new Error('Expected a built UE4Editor with a BuildId');
  await mkdir(hostParent, { recursive: true });
  const generated = await generate({ ...plan, hostParent, identity: { ...identity, engineVersion, engineBuildId } });
  try {
    const sourceSha256 = await sourceDigest(generated.sourceDir);
    const dll = await compile(generated, ubt, entry);
    if ((await json(modules)).BuildId !== engineBuildId || queryDigest(await json(versionFile)) !== queryDigest(buildVersion)) {
      throw new Error('Engine version or BuildId changed during compilation');
    }
    if (await sourceDigest(generated.sourceDir) !== sourceSha256) throw new Error('Module sources changed during compilation');
    await discardIntermediates(generated);
    const evidence = join(generated.root, kind + '-candidate.json');
    const candidate = { ...result, status: 'compiled', engineVersion, engineBuildId, sourceSha256, ...dll, evidence };
    await save(evidence, candidate);
    return candidate;
  } catch (error) {
    throw new Error(error.message + '\nBuild directory: ' + generated.root, { cause: error });
  }
}

async function main() {
  const { values } = parseArgs({ options: { recipe: { type: 'string' }, request: { type: 'string' },
    'engine-root': { type: 'string' }, build: { type: 'boolean' } } });
  if (values.build && !values['engine-root']) throw new Error('--build requires --engine-root with an absolute UE4.27 path');
  const request = values.request === undefined ? undefined : await json(resolve(values.request));
  console.log(JSON.stringify(await prepareQuery({ recipe: values.recipe, request, build: values.build, engineRoot: values['engine-root'] }), null, 2));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
