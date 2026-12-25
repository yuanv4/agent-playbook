import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { inside, localPath, readBytes, utf8 } from '../../mcp/ue427/files.mjs';
import { queryDigest } from '../reading/query-contract.mjs';

const run = promisify(execFile);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const json = async file => JSON.parse(utf8(await readBytes(await localPath(file), 1024 * 1024)));
const save = (file, value) => writeFile(file, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });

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
  const requiredExports = Array.isArray(entry) ? entry : [entry];
  if (!requiredExports.length || requiredExports.some(name => typeof name !== 'string' ||
    !/^(?:UE427QueryRun|UE427ActionRun|UE427Ops(?:Describe|Validate|Run))$/.test(name))) throw new TypeError('Unsupported native entry');
  if (!/^\s*8664 machine \(x64\)\s*$/m.test(output) || !/^\s*DLL\s*$/m.test(output)) throw new Error('Expected a Win64 DLL');
  if (!/^\s*0+\s+\[\s*0+\]\s+RVA \[size\] of Delay Import Directory\s*$/m.test(output)) throw new Error('Missing or nonempty delay import directory');
  for (const entry of requiredExports) {
    const direct = new RegExp(String.raw`^\s*\d+\s+[\da-fA-F]+\s+(?!0+\s)[\da-fA-F]+\s+${entry}(?:\s+= ${entry})?[ \t]*\r?$`, 'm');
    if (!direct.test(output)) throw new Error('Missing direct ' + entry + ' export');
  }
  const sections = output.split('Image has the following dependencies:');
  if (sections.length !== 2) throw new Error('Missing or ambiguous import table');
  const dependencies = sections[1].split('Section contains the following exports')[0];
  const imports = dependencies?.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (!imports?.length || imports.some(name => !/^[\w.-]+\.dll$/i.test(name))) throw new Error('Unrecognized DLL import list');
  return { machine: 'x64', ...(Array.isArray(entry) ? { requiredExports } : { entry }), delayImports: false, imports };
}

export async function sourceDigest(sourceDir) {
  const files = [];
  async function visit(folder) {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const file = join(folder, entry.name);
      if (entry.isDirectory()) await visit(file);
      else if (entry.isFile()) files.push(file.slice(sourceDir.length + 1).replaceAll('\\', '/'));
      else throw new TypeError('Unexpected native source link or device');
    }
  }
  await visit(sourceDir);
  return queryDigest(await Promise.all(files.sort().map(async name => [name, sha256(await readFile(join(sourceDir, name)))])));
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

export async function buildNativeModule({ engineRoot, plan, identity, generate, entry, requiredExports, outputDir, kind, expectedEngineVersion }) {
  const result = { ...identity, approved: false, runtimeVerified: false, deployed: false };
  if (process.platform !== 'win32') throw new Error('Building UE4.27 modules requires Win64');
  const engine = await localPath(engineRoot);
  const hostParent = await localPath(outputDir, undefined, { allowMissing: true });
  if (inside(engine, hostParent)) throw new Error('Build output must be outside the engine tree');
  const ubt = await localPath(join(engine, 'Engine/Binaries/DotNET/UnrealBuildTool.exe'), engine);
  const versionFile = join(engine, 'Engine/Build/Build.version');
  const buildVersion = await json(versionFile);
  const { MajorVersion, MinorVersion, PatchVersion } = buildVersion;
  const engineVersion = [MajorVersion, MinorVersion, PatchVersion].join('.');
  if (MajorVersion !== 4 || MinorVersion !== 27 || !Number.isInteger(PatchVersion) ||
      (expectedEngineVersion && engineVersion !== expectedEngineVersion)) throw new Error('Unsupported engine for this module');
  const modules = join(engine, 'Engine/Binaries/Win64/UE4Editor.modules');
  const { BuildId: engineBuildId } = await json(modules);
  if (typeof engineBuildId !== 'string' || !engineBuildId.trim()) throw new Error('Expected a built UE4Editor with a BuildId');
  await mkdir(hostParent, { recursive: true });
  const generated = await generate({ ...plan, hostParent, identity: { ...identity, engineVersion, engineBuildId } });
  try {
    const sourceSha256 = await sourceDigest(generated.sourceDir);
    const dll = await compile(generated, ubt, requiredExports ?? entry);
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
