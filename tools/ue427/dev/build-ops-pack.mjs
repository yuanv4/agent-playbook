import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { inside, isStrictAbsolute, localPath, readBytes, utf8 } from '../mcp/ue427/files.mjs';
import { OWNED_SHARED } from '../src/bridge-manager.js';
import { BUILD_ID } from '../src/contract/wire.mjs';
import { buildOpsPack, discoverOpsSources, OPS_DOMAINS, OPS_EXPORTS } from '../src/ops/ops-builder.mjs';
import { dllName, opsProvenancePath, sha256 } from '../src/ops/ops-store.mjs';

const opsRoot = fileURLToPath(new URL('../native/OpsModules/', import.meta.url));

// Only compile and publish local build evidence. No deployment lock, trust update or IPC.
export async function buildCandidate(args, buildOpsModule) {
  const { values } = parseArgs({ args, options: {
    'engine-root': { type: 'string' }, 'cache-root': { type: 'string' },
    'approval-base': { type: 'string' }, domain: { type: 'string', default: 'all' },
  } });
  const domain = values.domain === 'all' ? undefined : values.domain;
  if (domain !== undefined && !Object.hasOwn(OPS_DOMAINS, domain)) throw new TypeError('Unknown official Ops domain');
  const paths = [values['engine-root'], values['cache-root'], values['approval-base'] ?? process.env.LOCALAPPDATA];
  if (!paths.every(isStrictAbsolute)) throw new TypeError('Use --engine-root and --cache-root with absolute local paths. Set --approval-base or LOCALAPPDATA.');
  const [engineRoot, cacheRoot, userRoot] = await Promise.all(paths.map((p, i) => localPath(p, undefined, { allowMissing: i > 0 })));
  const evidence = join(userRoot, 'UE427EditorBridge');
  if ([cacheRoot, userRoot, evidence].some(dir => inside(engineRoot, dir)) ||
      inside(cacheRoot, engineRoot) || inside(evidence, engineRoot))
    throw new TypeError('Build and provenance output must be outside the engine tree');
  if (inside(evidence, cacheRoot) || [opsRoot, OWNED_SHARED].some(dir => inside(dir, cacheRoot) || inside(dir, evidence)))
    throw new TypeError('Keep the cache separate from Ops sources and user trust');

  const modulesFile = await localPath(join(engineRoot, 'Engine/Binaries/Win64/UE4Editor.modules'), engineRoot);
  const { BuildId: engineBuildId } = JSON.parse(utf8(await readBytes(modulesFile, 1024 * 1024)));
  if (typeof engineBuildId !== 'string' || !engineBuildId.trim()) throw new Error('Missing UE4Editor BuildId');
  const context = { engineRoot, engineBuildId, bridgeBuildId: BUILD_ID, cacheRoot, userRoot,
    domain, opsRoot, sharedRoot: OWNED_SHARED, buildOpsModule };
  const sources = await discoverOpsSources(context);
  for (const name of domain ? [domain] : Object.keys(OPS_DOMAINS)) {
    if (!sources.modules.some(module => module.domain === name)) throw new Error('No bundled source for ' + name);
  }
  const candidate = await buildOpsPack(context, sources);
  const { candidateManifestSha256, sourceClosureSha256, root } = candidate;
  const modules = [];
  for (const module of candidate.manifest.modules) {
    const { dllSha256, imports, delayImports, toolchain } = module;
    const dllPath = await localPath(join(root, 'modules', dllName(module)), root);
    const image = await readBytes(dllPath, 128 * 1024 * 1024);
    if (sha256(image) !== dllSha256) throw new Error('DLL changed before summary');
    modules.push({ domain: module.domain, dllPath, dllSha256, sizeBytes: image.length, imports,
      requiredExports: OPS_EXPORTS, delayImports, toolchain });
  }
  return { candidateManifestSha256, sourceClosureSha256, engineBuildId, bridgeBuildId: BUILD_ID,
    manifestPath: join(root, 'manifest.json'), provenancePath: opsProvenancePath(context, candidateManifestSha256),
    modules, approved: false, deployed: false, runtimeVerified: false };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { console.log(JSON.stringify(await buildCandidate(process.argv.slice(2)), null, 2)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
