import { validateOpsArgs } from './ops/ops-contract.mjs';
import { commitDeployment, deployLive, inspectOps, stageDeployment } from './ops/ops-deployment.mjs';
import { transitionOpsTransaction } from './ops/ops-store.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { editors, encoded, psQuote, registryEngine, reopen } from './editor-process.mjs';
import { CODES, fail } from './errors.mjs';
import { BUILD_ID } from './contract/wire.mjs';
import { assertNoPathLinks } from './path-safety.mjs';

const NAME = 'UE427EditorBridge';
const OWNED_SOURCE = fileURLToPath(new URL('../native/UE427EditorBridge/', import.meta.url));
export const OWNED_SHARED = fileURLToPath(new URL('../native/Shared/', import.meta.url));
export const BRIDGE_SHARED_FILES = Object.freeze([
  'BatchScalarParsing.cpp', 'BatchScalarParsing.h', 'BridgeUtils.h', 'ComponentScalar.cpp', 'ComponentScalar.h',
  'EditorBusy.cpp', 'EditorBusy.h', 'OpsAbi.h', 'PropertyReadTypes.h', 'ReflectedFields.cpp', 'ReflectedFields.h',
  'ReflectedValueTraversal.h', 'ReflectedValueWriter.cpp', 'ReflectedValueWriter.h', 'UniqueLoadedClass.h',
]);
const OWNED_OPS = fileURLToPath(new URL('../native/OpsModules/', import.meta.url));
const sharedPrefix = `Source/${NAME}/Shared/`;
function inside(child, parent) {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
}
const hash = value => createHash('sha256').update(value).digest('hex');
const abort = signal => { if (signal?.aborted) throw Object.assign(new Error('Operation cancelled'), { code: CODES.cancelled }); };
const pathInfo = async p => { try { return await fs.lstat(p); } catch (e) { if (e.code !== 'ENOENT') throw e; } };
const exists = async p => !!await pathInfo(p);
const json = async p => JSON.parse(await fs.readFile(p, 'utf8'));
function isLocalAbsolutePath(value) {
  if (typeof value !== 'string' || !value.trim() || /[\x00-\x1f\x7f-\x9f]/.test(value)) return false;
  if (process.platform === 'win32') return /^[a-z]:[\\/]/i.test(value) && !value.slice(2).includes(':');
  return path.isAbsolute(value);
}

// Reject all links, not just links known to escape. Never follow a junction during copying.
async function safePath(p) {
  return assertNoPathLinks(p, cursor => fail(CODES.unsafePath, `Symbolic link or junction refused: ${cursor}`));
}
async function findPluginCopies(root) {
  if (!await exists(root)) return [];
  const found = [];
  async function visit(dir) {
    dir = await safePath(dir);
    const entries = await fs.readdir(dir, { withFileTypes: true });
    const descriptors = entries.filter(entry => entry.name.toLowerCase().endsWith('.uplugin'));
    if (descriptors.some(entry => entry.name.toLowerCase() === (NAME + '.uplugin').toLowerCase()) || path.basename(dir).toLowerCase() === NAME.toLowerCase()) {
      found.push(dir);
      return;
    }
    // UE stops searching below a plugin directory; avoid walking its Content/Binaries.
    if (descriptors.length) return;
    for (const entry of entries) {
      const p = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) fail(CODES.unsafePath, `Link refused while scanning for duplicate plugins: ${p}`);
      if (entry.isDirectory()) await visit(p);
    }
  }
  await visit(root);
  return found;
}
async function extensionPluginRoots(base) {
  const roots = [];
  async function directories(dir) {
    if (!await exists(dir)) return [];
    await safePath(dir);
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) if (entry.isSymbolicLink()) fail(CODES.unsafePath, `Link refused while scanning plugin roots: ${path.join(dir, entry.name)}`);
    return entries.filter(entry => entry.isDirectory()).map(entry => path.join(dir, entry.name));
  }
  async function visit(dir) {
    roots.push(path.join(dir, 'Plugins'));
    for (const platform of await directories(path.join(dir, 'Platforms'))) roots.push(path.join(platform, 'Plugins'));
    for (const restricted of await directories(path.join(dir, 'Restricted'))) await visit(restricted);
  }
  await visit(base);
  return roots;
}
const compareCodeUnits = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

async function tree(root) {
  await safePath(root);
  const files = {};
  async function visit(dir) {
    for (const entry of (await fs.readdir(dir, { withFileTypes: true })).sort((a, b) => compareCodeUnits(a.name, b.name))) {
      const p = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) fail(CODES.unsafePath, `Link refused: ${p}`);
      await safePath(p);
      if (entry.isDirectory()) await visit(p);
      else if (entry.isFile()) files[path.relative(root, p).split(path.sep).join('/')] = hash(await fs.readFile(p));
      else fail(CODES.unsafePath, `Non-regular file refused: ${p}`);
    }
  }
  await visit(root);
  return files;
}
const treeHash = async root => await exists(root) ? hash(JSON.stringify(await tree(root))) : null;

// Key every digest by its destination so package checks see exactly what UAT compiled.
async function bridgeSourceFiles(sourceRoot, sharedRoot) {
  const files = await tree(sourceRoot);
  if (sharedRoot !== undefined) {
    if (await exists(path.join(sourceRoot, sharedPrefix))) fail(CODES.unsafePath, 'Shared must be materialized only in the isolated snapshot');
    for (const name of BRIDGE_SHARED_FILES) {
      const file = await safePath(path.join(sharedRoot, name));
      if (!(await fs.lstat(file)).isFile()) fail(CODES.unsafePath, `Non-regular file refused: ${file}`);
      files[sharedPrefix + name] = hash(await fs.readFile(file));
    }
  }
  return files;
}

async function materializeBridgeSource(snapshot, sourceRoot, sharedRoot, sourceFiles) {
  await fs.mkdir(snapshot);
  await fs.cp(sourceRoot, snapshot, { recursive: true, dereference: false, force: false });
  if (sharedRoot !== undefined) {
    const dest = await safePath(path.join(snapshot, sharedPrefix));
    await fs.mkdir(dest, { recursive: true });
    for (const name of BRIDGE_SHARED_FILES) {
      await fs.copyFile(await safePath(path.join(sharedRoot, name)), path.join(dest, name), fs.constants.COPYFILE_EXCL);
    }
  }
  const actual = await tree(snapshot);
  if (Object.keys(actual).length !== Object.keys(sourceFiles).length ||
      Object.entries(sourceFiles).some(([name, digest]) => actual[name] !== digest)) {
    fail(CODES.sourceChanged, 'Native source changed during preparation');
  }
}

export async function stageBridgeSource(output, nativeRoot = path.dirname(OWNED_SOURCE)) {
  const snapshot = await safePath(path.resolve(output));
  const source = path.join(nativeRoot, NAME);
  const shared = path.join(nativeRoot, 'Shared');
  if (inside(snapshot, nativeRoot) || inside(snapshot, path.dirname(OWNED_SOURCE))) {
    fail(CODES.unsafePath, 'Stage the bridge outside its source directories');
  }
  const sourceFiles = await bridgeSourceFiles(source, shared);
  await fs.mkdir(path.dirname(snapshot), { recursive: true });
  await materializeBridgeSource(snapshot, source, shared, sourceFiles);
  return path.join(snapshot, NAME + '.uplugin');
}

// Only exclude a process when its image is in a different, verifiable engine.
// Never return command lines (they may contain credentials).
async function editorScope(processes, engineRoot, project, touchesProject) {
  if (!Array.isArray(processes)) fail(CODES.processProbeFailed, 'Editor process probe did not return a process list');
  const counts = { sameEngine: 0, sameProject: 0, unknown: 0, unrelated: 0 };
  const binary = path.join('Engine', 'Binaries', 'Win64', 'UE4Editor.exe');
  const sameFile = async (a, b) => {
    const [left, right] = await Promise.all([a, b].map(file => fs.stat(file, { bigint: true })));
    if (!left.ino || !right.ino) throw new Error('File identity unavailable');
    return left.dev === right.dev && left.ino === right.ino;
  };
  async function classify(process) {
    const image = process?.ExecutablePath;
    if (!isLocalAbsolutePath(image)) return 'unknown';
    const root = path.resolve(image, '../../../..');
    if (path.relative(root, image).toLowerCase() !== binary.toLowerCase()) return 'unknown';
    if (samePath(root, engineRoot)) return 'sameEngine';
    await safePath(image);
    if (!(await fs.stat(image)).isFile()) return 'unknown';
    if (await sameFile(root, engineRoot) || await sameFile(image, path.join(engineRoot, binary))) return 'sameEngine';
    const args = process.CommandLine?.match(/(?:[^\s"]+|"[^"]*")+/g) ?? [];
    const projects = args.map(arg => arg.replaceAll('"', '').replace(/^-project=/i, '')).filter(arg => /\.uproject$/i.test(arg));
    if (projects.some(file => samePath(file, project))) return 'sameProject';
    if (touchesProject) {
      if (projects.length !== 1 || !isLocalAbsolutePath(projects[0])) return 'unknown';
      if (await sameFile(projects[0], project)) return 'sameProject';
    }
    return 'unrelated';
  }
  for (const process of processes) counts[await classify(process).catch(() => 'unknown')]++;
  return { ...counts, blocking: processes.length - counts.unrelated };
}

const samePath = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
function parseNativeIdentity(text) {
  return {
    pluginVersion: /PluginVersionLiteral\s*=\s*TEXT\("([^"]+)"\)/.exec(text)?.[1] ?? null,
    buildId: /BuildIdLiteral\s*=\s*TEXT\("([^"]+)"\)/.exec(text)?.[1] ?? null,
  };
}
function maintenancePlan(state) {
  if (state.conflicts.length) return { deployment: 'conflict', nextAction: 'When affected Editors have exited, manually back up and move conflicting copies outside Plugins, then recheck. No files were moved.' };
  if (state.pluginEnabled && ['current_unverified', 'cache_verified'].includes(state.installed)) {
    return { deployment: 'not_needed', nextAction: state.editorScope.blocking
      ? 'Run status for a live handshake. Disk verification is not live verification.'
      : 'Start the project Editor when needed and run status for a live handshake.' };
  }
  if (state.editorScope.blocking) return { deployment: 'deferred', nextAction: state.cacheValid
    ? 'Cache ready. Keep working. After affected Editors exit naturally and unknown processes are resolved, recheck and deploy with separate approval. No automatic deployment.'
    : 'Keep working. With approval, run prepare now for cache only. Defer deployment until affected Editors exit naturally and unknown processes are resolved.' };
  return { deployment: 'available', nextAction: state.cacheValid
    ? 'Cache ready. Run deploy with separate approval, then start the project Editor and verify.'
    : 'Run prepare for cache only, then run deploy with separate approval.' };
}
const defaults = {
  sourceRoot: OWNED_SOURCE,
  registryEngine, editors, reopen,
  // File descriptors, not child-process pipes: UAT inherits log handles. On cancellation
  // we drain rather than force-kill: killing cmd/PowerShell can orphan UBT descendants.
  async build({ engineRoot, sourceRoot, output, logPath, signal }) {
    abort(signal);
    const log = await fs.open(logPath, 'a');
    try {
      const script = `$ErrorActionPreference='Stop'; & ${psQuote(path.join(engineRoot, 'Engine/Build/BatchFiles/RunUAT.bat'))} 'BuildPlugin' ${psQuote('-Plugin=' + path.join(sourceRoot, NAME + '.uplugin'))} ${psQuote('-Package=' + output)} '-TargetPlatforms=Win64' '-VS2019'; exit $LASTEXITCODE`;
      await new Promise((resolve, reject) => {
        const child = spawn('powershell.exe', encoded(script), { windowsHide: true, stdio: ['ignore', log.fd, log.fd] });
        child.once('error', reject);
        child.once('close', code => code === 0 ? resolve() : reject(Object.assign(new Error(`BuildPlugin exited ${code}; see ${logPath}`), { code: CODES.buildFailed })));
      });
      abort(signal);
    } finally { await log.close(); }
  },
  rename: (a, b) => fs.rename(a, b),
  unlinkDeployLock: p => fs.unlink(p),
};

async function validatePackage(root, engine, sourceFiles, sourceDescriptor, checkedFiles) {
  const files = checkedFiles ?? await tree(root);
  const descriptor = await json(path.join(root, NAME + '.uplugin'));
  // UAT reserializes descriptors and sets Installed; compare semantic owned fields.
  for (const [key, value] of Object.entries(sourceDescriptor)) {
    if (key !== 'Installed' && JSON.stringify(descriptor[key]) !== JSON.stringify(value)) fail(CODES.invalidPackage, `Native descriptor mismatch: ${key}`);
  }
  for (const [name, digest] of Object.entries(sourceFiles)) {
    // UAT may omit packaging-only input files; descriptor and source must match exactly.
    if (name.startsWith('Source/') && files[name] !== digest) fail(CODES.invalidPackage, `Native source mismatch: ${name}`);
  }
  const modules = await json(path.join(root, 'Binaries/Win64/UE4Editor.modules'));
  if (modules.BuildId !== engine.buildId) fail(CODES.buildIdMismatch, 'Bridge module BuildId does not equal engine BuildId; engine metadata will not be changed');
  const dll = modules.Modules?.[NAME];
  if (typeof dll !== 'string' || path.basename(dll) !== dll || !dll.toLowerCase().endsWith('.dll')) fail(CODES.invalidPackage, 'Invalid bridge DLL mapping');
  if (!files['Binaries/Win64/' + dll]) fail(CODES.invalidPackage, 'Bridge DLL missing');
  return { files, dllHash: files['Binaries/Win64/' + dll], buildId: modules.BuildId };
}

/** Test seams replace only OS/build operations. Filesystem safety checks remain real. */
export function createBridgeManager(overrides = {}) {
  const ops = { ...defaults, ...overrides };
  // Legacy embedders supplying their own kernel may authorize a separate prepare
  // step. Bundled builds, Ops and all MCP calls require an already prepared cache.
  const bundled = overrides.sourceRoot === undefined || overrides.opsRoot !== undefined;
  const shared = overrides.sharedRoot ?? (overrides.sourceRoot === undefined ? OWNED_SHARED : undefined);
  const expectedBuildId = Object.hasOwn(overrides, 'expectedBuildId') ? overrides.expectedBuildId : (overrides.sourceRoot === undefined ? BUILD_ID : null);
  return async function manageBridge(args = {}, { signal, approve, editorRequest = ops.editorRequest,
      writeOpsGrant = ops.writeOpsGrant, approvalBase, requirePrepared = bundled } = {}) {
    const action = args.action ?? 'check';
    let state = { action, liveVerified: false, nextAction: 'Resolve the reported error and run check again.' };
    let unlock;
    async function permission(reason, step, viewOnly = false, request) {
      abort(signal);
      if (typeof approve !== 'function' || await approve(reason, step, viewOnly, request) !== true) fail(CODES.approvalDenied, 'Approval required: ' + reason);
      abort(signal);
    }
    try {
      validateOpsArgs(args);
      if (!['check', 'prepare', 'deploy'].includes(action)) fail(CODES.invalidArgs, 'action must be check, prepare, or deploy');
      if (typeof args.project !== 'string' || !isLocalAbsolutePath(args.project) || path.extname(args.project).toLowerCase() !== '.uproject') fail(CODES.invalidArgs, 'project must be an absolute .uproject path');
      for (const key of ['engineRoot', 'cacheRoot']) if (args[key] !== undefined && (typeof args[key] !== 'string' || !isLocalAbsolutePath(args[key]))) fail(CODES.invalidArgs, key + ' must be absolute');
      for (const key of ['closeEditor', 'reopenEditor']) if (args[key] !== undefined && typeof args[key] !== 'boolean') fail(CODES.invalidArgs, key + ' must be boolean');
      abort(signal);
      await safePath(args.project);
      const project = await fs.realpath(args.project);
      const projectDir = path.dirname(project);
      const originalProject = await fs.readFile(project, 'utf8');
      const projectData = JSON.parse(originalProject);
      let detected;
      if (!args.engineRoot) detected = await ops.registryEngine(String(projectData.EngineAssociation ?? ''));
      const root = args.engineRoot || detected;
      if (!root) fail(CODES.engineNotFound, 'EngineAssociation not found in registry; supply engineRoot');
      if (!isLocalAbsolutePath(root)) fail(CODES.unsafePath, 'Engine root must be an absolute local drive path');
      await safePath(root);
      const engineRoot = await fs.realpath(root);
      const version = await json(path.join(engineRoot, 'Engine/Build/Build.version'));
      if (version.MajorVersion !== 4 || version.MinorVersion !== 27) fail(CODES.unsupportedEngine, 'Only Unreal Engine 4.27 is supported');
      for (const name of ['Engine/Binaries/Win64/UE4Editor.exe', 'Engine/Binaries/Win64/UE4Editor-Core.dll', 'Engine/Build/BatchFiles/RunUAT.bat']) if (!await exists(path.join(engineRoot, name))) fail(CODES.invalidEngine, 'Missing engine binary/build entry: ' + name);
      const buildId = (await json(path.join(engineRoot, 'Engine/Binaries/Win64/UE4Editor.modules'))).BuildId;
      if (typeof buildId !== 'string' || !buildId) fail(CODES.invalidEngine, 'Engine BuildId missing');
      const engine = { engineRoot, version, buildId };
      async function checkEngine() {
        if ((await json(path.join(engineRoot, 'Engine/Binaries/Win64/UE4Editor.modules'))).BuildId !== buildId || JSON.stringify(await json(path.join(engineRoot, 'Engine/Build/Build.version'))) !== JSON.stringify(version)) fail(CODES.engineChanged, 'Engine metadata changed; run check again');
      }
      await safePath(ops.sourceRoot);
      const sourceRoot = await fs.realpath(ops.sourceRoot);
      const sharedRoot = shared === undefined ? undefined : await safePath(shared);
      const sourceFiles = await bridgeSourceFiles(sourceRoot, sharedRoot);
      const sourceDescriptor = await json(path.join(sourceRoot, NAME + '.uplugin'));
      if (expectedBuildId !== null) {
        const contractPath = path.join(sourceRoot, 'Source', NAME, 'ViewContract.cpp');
        let nativeIdentity;
        try {
          await safePath(contractPath);
          nativeIdentity = parseNativeIdentity(await fs.readFile(contractPath, 'utf8'));
        } catch (e) {
          if (e.code === CODES.unsafePath) throw e;
          nativeIdentity = { pluginVersion: null, buildId: null };
        }
        state = { ...state, expectedBuildId, nativeVersion: sourceDescriptor.VersionName ?? null, nativeBuildId: nativeIdentity.buildId };
        if (typeof sourceDescriptor.VersionName !== 'string' || !sourceDescriptor.VersionName ||
            nativeIdentity.pluginVersion !== sourceDescriptor.VersionName || nativeIdentity.buildId !== expectedBuildId) {
          fail(CODES.serverBuildMismatch, `Running MCP server expects ${expectedBuildId}, but bundled native source on disk is ${nativeIdentity.buildId ?? 'unknown'} (plugin version ${sourceDescriptor.VersionName ?? 'unknown'}, ViewContract ${nativeIdentity.pluginVersion ?? 'unknown'}). Restart or reconnect the ue427 MCP server in the host before running check, prepare, or deploy.`);
        }
      }
      const fingerprint = hash(JSON.stringify({ sourceFiles, engineRoot, buildId, version }));
      const cacheRoot = await safePath(args.cacheRoot ?? path.join(path.parse(engineRoot).root, 'DSHBuilds/UE427BridgeCache'));
      const cache = path.join(cacheRoot, fingerprint);
      const opsRoot = ops.opsRoot ?? (overrides.sourceRoot === undefined ? OWNED_OPS : path.join(path.dirname(sourceRoot), 'OpsModules'));
      const userRoot = approvalBase ?? ops.userRoot ?? process.env.LOCALAPPDATA;
      if (inside(cacheRoot, opsRoot) || (userRoot && inside(cacheRoot, path.join(userRoot, NAME))))
        fail(CODES.unsafeCache, 'Ops cache must be outside bundled Ops and user trust directories');
      const plugin = path.join(engineRoot, 'Engine', 'Plugins', NAME);
      const projectPlugin = path.join(projectDir, 'Plugins', NAME);
      await safePath(plugin);
      await safePath(projectPlugin);
      if (inside(cacheRoot, engineRoot) || inside(cacheRoot, sourceRoot) || (sharedRoot && inside(cacheRoot, sharedRoot)) || inside(cacheRoot, path.join(projectDir, 'Plugins')) || inside(plugin, cacheRoot)) fail(CODES.unsafeCache, 'Cache must be outside engine, owned source, and project Plugins, and must not contain the deployment target');
      if (inside(projectDir, engineRoot)) fail(CODES.engineTargetRefused, 'Projects inside the engine installation cannot be deployed');
      const pluginBefore = action === 'check' ? null : await treeHash(plugin);
      const projectPluginBefore = await treeHash(projectPlugin);
      if (projectData.AdditionalPluginDirectories !== undefined && (!Array.isArray(projectData.AdditionalPluginDirectories) || projectData.AdditionalPluginDirectories.some(p => typeof p !== 'string' || !p))) fail(CODES.invalidProject, 'AdditionalPluginDirectories must be an array of non-empty paths');
      const additionalRoots = (projectData.AdditionalPluginDirectories || []).map(p => path.resolve(projectDir, p));
      async function scanCopies({ includeProjectTarget = false } = {}) {
        const engineRoots = [...await extensionPluginRoots(path.join(engineRoot, 'Engine')), path.join(engineRoot, 'Enterprise', 'Plugins')];
        const projectRoots = [...await extensionPluginRoots(projectDir), path.join(projectDir, 'Mods')];
        const scan = async roots => [...new Set((await Promise.all(roots.map(findPluginCopies))).flat())];
        return {
          engineCopies: (await scan(engineRoots)).filter(p => !samePath(p, plugin)),
          projectCopies: (await scan(projectRoots)).filter(p => includeProjectTarget || !samePath(p, projectPlugin)),
          additionalCopies: (await scan(additionalRoots)).filter(p => !samePath(p, plugin)),
        };
      }
      const { engineCopies, projectCopies, additionalCopies } = await scanCopies();
      const conflicts = [
        ...(projectPluginBefore ? [{ kind: 'project_plugin', path: projectPlugin }] : []),
        ...engineCopies.map(path => ({ kind: 'engine_copy', path })),
        ...projectCopies.map(path => ({ kind: 'project_copy', path })),
        ...additionalCopies.map(path => ({ kind: 'additional_copy', path })),
      ];
      const projectPluginPresent = projectPluginBefore !== null;
      const projectOverride = Array.isArray(projectData.Plugins) ? projectData.Plugins.find(p => p?.Name === NAME) : undefined;
      const explicitDisabled = projectOverride?.Enabled === false;
      const pluginEnabled = projectOverride ? projectOverride.Enabled === true : projectData.DisableEnginePluginsByDefault !== true;
      state = { ...state, outcome: 'checked', conflicts, project, engineRoot, cacheRoot, cachePath: cache, pluginPath: plugin, projectPluginPath: projectPlugin, fingerprint, engineBuildId: buildId, nativeVersion: sourceDescriptor.VersionName, pluginScanScopeLimitations: ['All platform directories are scanned conservatively, including platforms not active in this Editor; dynamically added ExtraSearchPaths cannot be known offline.'], pluginEnabled, pluginExplicitlyDisabled: explicitDisabled };
      async function readCache() {
        try {
          await safePath(path.join(cache, 'manifest.json'));
          const manifest = await json(path.join(cache, 'manifest.json'));
          if (manifest.fingerprint !== fingerprint) throw new Error('Fingerprint mismatch');
          const result = await validatePackage(path.join(cache, 'package'), engine, sourceFiles, sourceDescriptor);
          if (JSON.stringify(manifest.files) !== JSON.stringify(result.files) || manifest.dllHash !== result.dllHash) throw new Error('Cache hash mismatch');
          return result;
        } catch (e) { if (e.code === 'unsafe_path') throw e; return null; }
      }
      let validated = await readCache();
      let installed = 'missing';
      // Scan the installation after cache validation so changes during the cache read are visible.
      const checkedFiles = action === 'check' && await exists(plugin) ? await tree(plugin) : undefined;
      if (checkedFiles || pluginBefore) {
        try {
          await validatePackage(plugin, engine, sourceFiles, sourceDescriptor, checkedFiles);
          installed = 'current_unverified';
        } catch (e) {
          if (e.code === 'unsafe_path') throw e;
          installed = 'outdated_or_incompatible';
        }
      }
      if (validated && installed === 'current_unverified' && JSON.stringify(checkedFiles ?? await tree(plugin)) === JSON.stringify(validated.files)) installed = 'cache_verified';
      async function probeEditors() {
        const rows = await ops.editors();
        const scope = await editorScope(rows, engineRoot, project, !pluginEnabled || args.reopenEditor === true);
        state.editorCount = rows.length;
        state.editorScope = scope;
        return scope.blocking;
      }
      state = { ...state, installed, cacheValid: !!validated };
      await probeEditors();
      const transactionId = args.recoverTransactionId ?? randomUUID();
      const context = { engineRoot, engineBuildId: buildId, bridgeBuildId: BUILD_ID, project, pluginPath: plugin, cacheRoot, userRoot,
        sharedRoot: sharedRoot ?? OWNED_SHARED, opsRoot, signal, editorRequest, writeOpsGrant, transactionId,
        buildOpsModule: ops.buildOpsModule, renameTrust: ops.renameTrust, checkTarget };
      async function checkTarget() {
        await checkEngine();
        if (await fs.readFile(project, 'utf8') !== originalProject || await treeHash(plugin) !== pluginBefore ||
            await treeHash(projectPlugin) !== projectPluginBefore) fail(CODES.targetChanged, 'Deployment target changed after approval');
        const copies = await scanCopies({ includeProjectTarget: true });
        if (copies.engineCopies.length || copies.projectCopies.length || copies.additionalCopies.length)
          fail(CODES.targetChanged, 'A conflicting plugin appeared after approval');
      }
      async function acquireLock() {
        const lock = await safePath(path.join(engineRoot, '.dsh-bridge-deploy.lock'));
        const handle = await fs.open(lock, 'wx').catch(async error => {
          if (error.code !== 'EEXIST') throw error;
          state.lockOwner = null;
          try {
            const info = await fs.lstat(lock);
            if (info.isFile() && info.size <= 4096) {
              const { pid, startedAt, action, transactionId } = await json(lock);
              state.lockOwner = { pid, startedAt, action, transactionId };
            }
          } catch { /* An unreadable lock is still owned. */ }
          fail(CODES.deployBusy, 'Engine-wide deployment lock exists; inspect it before retrying');
        });
        unlock = async () => {
          await handle.close();
          if ((await json(lock)).transactionId !== transactionId) throw new Error('Deployment lock owner changed');
          await ops.unlinkDeployLock(lock);
        };
        await handle.writeFile(JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), action, transactionId }));
        await handle.sync();
      }
      const current = ['cache_verified', 'current_unverified'].includes(installed);
      if (action === 'check' || action === 'prepare') {
        state.ops = await inspectOps(context, { prepare: action === 'prepare' ? permission : undefined, signal });
        if (current && pluginEnabled && !conflicts.length && state.ops.domains.length &&
            (!state.ops.opsInstalled || state.ops.candidateManifestSha256 && state.ops.candidateManifestSha256 !== state.ops.activeManifestSha256))
          state.opsDeployment = 'hot_update_available';
        if (action === 'check') return { ...state, ...maintenancePlan(state) };
      }
      if (action === 'deploy' && projectPluginPresent) fail(CODES.projectPluginConflict, `A project-local ${NAME} exists at ${projectPlugin}. Deployment is blocked: manually back it up and move it outside the project's Plugins directory, then retry. No files were moved or deleted.`);
      if (action === 'deploy' && engineCopies.length) fail(CODES.duplicatePluginConflict, `Competing engine plugin copies exist: ${engineCopies.join(', ')}. Manually inspect and remove/relocate duplicates before retrying; no copies were changed.`);
      if (action === 'deploy' && projectCopies.length) fail(CODES.duplicatePluginConflict, `Competing project plugin copies exist: ${projectCopies.join(', ')}. Manually inspect and remove/relocate duplicates before retrying; no copies were changed.`);
      if (action === 'deploy' && additionalCopies.length) fail(CODES.duplicatePluginConflict, `Competing additional plugin copies exist: ${additionalCopies.join(', ')}. Manually inspect and relocate duplicates before retrying; no copies were changed.`);
      if (action === 'deploy' && (args.reloadOps || args.recoverTransactionId)) {
        if (!current || !pluginEnabled || (args.reloadOps && installed !== 'cache_verified'))
          fail('ops_kernel_not_current', 'A current enabled kernel is required. No kernel replacement attempted.');
        if (typeof editorRequest !== 'function') fail(CODES.approvalDenied, 'Ops deployment requires live Editor verification');
        state.transactionId = transactionId;
        await permission(args.reloadOps ? 'Stage reviewed Ops pack and commit trust on activation.' : 'Verify live Ops identity and commit existing activation only.', 'deploy');
        await acquireLock();
        await checkTarget();
        const result = await deployLive(context, args, permission);
        state = { ...state, ...result };
        if (state.diskCommitted && !state.errorCode) state.nextAction = 'Verify the activated Ops pack in the target Editor.';
        if (state.runtimeActivated && state.editorScope.sameEngine > 1) {
          state.opsDiagnostic = {
            code: 'ops_other_sessions_unchanged', sameEngine: state.editorScope.sameEngine,
            message: 'Only the target session activated this pack. Other running Editors may still use an earlier manifest. Check status in each project.',
          };
        }
        return state;
      }
      if (action === 'deploy' && state.editorScope.blocking) fail(CODES.editorBusy, 'Deployment deferred: affected or unidentified Editor processes are running.');
      if (!validated) {
        if (action === 'deploy' && (requirePrepared || args.candidateManifestSha256))
          fail(CODES.approvalDenied, 'Deploy requires a prepared kernel cache. Run prepare separately.');
        await permission(`Prepare native bridge: write isolated cache under ${cacheRoot} and run Unreal BuildPlugin using ${engineRoot}. Cancellation waits for UAT to exit; no force kill.`, 'prepare');
        await safePath(cacheRoot);
        await fs.mkdir(cacheRoot, { recursive: true });
        const work = path.join(cacheRoot, 'build-' + randomUUID());
        await fs.mkdir(work);
        state.buildPath = work;
        state.logPath = path.join(work, 'build.log');
        const snapshot = path.join(work, 'source');
        await materializeBridgeSource(snapshot, sourceRoot, sharedRoot, sourceFiles);
        await ops.build({ engineRoot, sourceRoot: snapshot, output: path.join(work, 'package'), logPath: state.logPath, signal });
      abort(signal);
      // UE4.27 BuildPlugin clears bEnabledByDefault when packaging. Restore only
      // this omitted owned setting; all other descriptor/source checks stay strict.
      const packagedDescriptorPath = path.join(work, 'package', NAME + '.uplugin');
      await safePath(packagedDescriptorPath);
      const packagedDescriptor = await json(packagedDescriptorPath);
      if (!Object.hasOwn(packagedDescriptor, 'EnabledByDefault') && Object.hasOwn(sourceDescriptor, 'EnabledByDefault')) {
        packagedDescriptor.EnabledByDefault = sourceDescriptor.EnabledByDefault;
        await fs.writeFile(packagedDescriptorPath, JSON.stringify(packagedDescriptor, null, 2) + '\n');
      }
        abort(signal);
        if ((await json(path.join(engineRoot, 'Engine/Binaries/Win64/UE4Editor.modules'))).BuildId !== buildId || JSON.stringify(await json(path.join(engineRoot, 'Engine/Build/Build.version'))) !== JSON.stringify(version)) fail(CODES.engineChanged, 'Engine metadata changed during build; cache will not be published');
        validated = await validatePackage(path.join(work, 'package'), engine, sourceFiles, sourceDescriptor);
        await fs.writeFile(path.join(work, 'manifest.json'), JSON.stringify({ fingerprint, ...validated }, null, 2));
        const publicationLock = path.join(cacheRoot, fingerprint + '.lock');
        const deadline = Date.now() + 30000;
        let handle;
        while (!handle) {
          abort(signal);
          try { handle = await fs.open(publicationLock, 'wx'); }
          catch (e) {
            if (e.code !== 'EEXIST') throw e;
            if (Date.now() >= deadline) fail(CODES.cacheBusy, 'Cache publication lock exists; inspect it before retrying');
            await new Promise(resolve => setTimeout(resolve, 50));
          }
        }
        try {
          abort(signal);
          const winner = await readCache();
          abort(signal);
          if (winner) validated = winner;
          else {
            // Preserve invalid entries; once replacement starts, complete publication.
            if (await exists(cache)) { abort(signal); await ops.rename(cache, path.join(cacheRoot, 'invalid-' + randomUUID())); }
            else abort(signal);
            await ops.rename(work, cache);
            state.logPath = path.join(cache, 'build.log');
            state.buildPath = cache;
          }
        } finally { await handle.close(); await fs.unlink(publicationLock); }
      }
      state = { ...state, cacheValid: true, dllHash: validated.dllHash };
      if (action === 'prepare') {
        const { candidateManifestSha256, approvedImports, addedImports } = state.ops;
        return { ...state, candidateManifestSha256, approvedImports, addedImports, outcome: 'prepared', ...maintenancePlan(state) };
      }
      const backupRoot = path.join(engineRoot, 'DSHBridgeBackups');
      const enableProjectOverride = !state.pluginEnabled;
      await permission(`Deploy shared engine-level ${NAME} to ${plugin}, affecting ALL projects using this engine; preserve any prior engine plugin and project file outside Plugins in ${backupRoot}.`, 'deploy');
      if (enableProjectOverride) await permission(`Enable ${NAME} for ${project} by writing an explicit project override, preserving all other project keys and backing up the original project file. This separately approved override is required because engine plugins are disabled by default or explicitly disabled here.`, 'enable_project');
      await safePath(project);
      await safePath(plugin);
      await safePath(projectPlugin);
      await safePath(backupRoot);
      await acquireLock();
      if (await fs.readFile(project, 'utf8') !== originalProject || await treeHash(plugin) !== pluginBefore || await treeHash(projectPlugin) !== projectPluginBefore) fail(CODES.targetChanged, 'Project or plugin changed after approval; run check again');
      if (await probeEditors()) fail(CODES.editorBusy, 'Deployment deferred: an affected or unidentified Editor appeared after approval.');
      await checkEngine();
      const fresh = await validatePackage(path.join(cache, 'package'), engine, sourceFiles, sourceDescriptor);
      if (JSON.stringify(fresh.files) !== JSON.stringify(validated.files)) fail(CODES.cacheChanged, 'Cache changed after approval');
      await fs.mkdir(backupRoot, { recursive: true });
      const transaction = path.join(backupRoot, transactionId);
      await fs.mkdir(transaction);
      const stage = path.join(transaction, 'stage');
      const backup = path.join(transaction, 'plugin');
      await fs.cp(path.join(cache, 'package'), stage, { recursive: true, dereference: false });
      if (JSON.stringify((await validatePackage(stage, engine, sourceFiles, sourceDescriptor)).files) !== JSON.stringify(validated.files)) fail(CODES.cacheChanged, 'Staged files differ from approved cache');
      await fs.writeFile(path.join(transaction, 'project.original'), originalProject, { flag: 'wx' });
      state.backupPath = transaction;
      await fs.mkdir(path.dirname(plugin), { recursive: true });
      // Last possible checks before replacement. There is no OS-wide lock against a user starting UE.
      await safePath(plugin);
      if (await fs.readFile(project, 'utf8') !== originalProject || await treeHash(plugin) !== pluginBefore || await treeHash(projectPlugin) !== projectPluginBefore) fail(CODES.targetChanged, 'Deployment target changed before replacement');
      const finalCopies = await scanCopies({ includeProjectTarget: true });
      if (finalCopies.engineCopies.length || finalCopies.projectCopies.length || finalCopies.additionalCopies.length) fail(CODES.targetChanged, 'A conflicting plugin appeared after approval; manually back it up and move it outside plugin search paths, then run check again');
      let moved = false, installedNew = false, projectReplaced = false, coldTx;
      try {
        if (args.candidateManifestSha256) {
          state.transactionId = transactionId;
          coldTx = await stageDeployment(context, args);
          await checkTarget();
        }
        if (await probeEditors()) fail(CODES.editorBusy, 'Deployment deferred: an affected or unidentified Editor appeared before replacement.');
        await checkEngine();
        abort(signal);
        if (pluginBefore) { await ops.rename(plugin, backup); moved = true; }
        await ops.rename(stage, plugin); installedNew = true;
        if (!state.pluginEnabled) {
          if (!Array.isArray(projectData.Plugins)) projectData.Plugins = [];
          const entries = projectData.Plugins.filter(p => p.Name === NAME);
          if (entries.length) for (const entry of entries) entry.Enabled = true;
          else projectData.Plugins.push({ Name: NAME, Enabled: true });
          const temp = path.join(projectDir, '.dsh-project-' + randomUUID() + '.tmp');
          await fs.writeFile(temp, JSON.stringify(projectData, null, 2) + '\n', { flag: 'wx' });
          try { await ops.rename(temp, project); projectReplaced = true; }
          finally { if (await exists(temp)) await fs.unlink(temp); }
        }
        if (coldTx) Object.assign(state, await commitDeployment(context, coldTx));
      } catch (e) {
        if (coldTx) await transitionOpsTransaction(context, coldTx, 'failed').catch(() => {});
        try {
          if (installedNew) await ops.rename(plugin, path.join(transaction, 'failed-new-plugin'));
          if (moved) await ops.rename(backup, plugin);
          if (projectReplaced) await fs.writeFile(project, originalProject);
        } catch (rollback) { fail(CODES.rollbackFailed, `Deployment failed; rollback also failed: ${rollback.message}. Recover from ${transaction}`); }
        throw e;
      }
      state = { ...state, outcome: state.errorCode ? 'failed' : 'deployed', installed: 'cache_verified', pluginEnabled: true, nextAction: 'Open the project and run editor status for a live handshake. Disk verification is not live verification.' };
      if (args.reopenEditor) {
        try {
          await permission(`Launch ${path.join(engineRoot, 'Engine/Binaries/Win64/UE4Editor.exe')} with project ${project}; this does not verify the live bridge.`, 'reopen');
          if (await probeEditors()) fail(CODES.editorBusy, 'An affected or unidentified Editor is running; refusing automatic reopen');
          abort(signal);
          await ops.reopen({ engineRoot, project });
          state.editorLaunched = true;
        } catch (error) {
          state.reopen = { status: error.code === 'cancelled' ? 'cancelled' : 'error', errorCode: error.code || CODES.operationFailed, error: String(error.message).slice(0, 1800) };
        }
      }
      return state;
    } catch (error) {
      state = { ...state, outcome: error.code === CODES.cancelled ? 'cancelled' : 'failed', errorCode: error.code || CODES.operationFailed, error: String(error.message).slice(0, 1800),
        ...(error.code === CODES.editorBusy && state.editorScope ? maintenancePlan(state) :
          error.code === CODES.serverBuildMismatch ? { nextAction: 'Restart or reconnect the ue427 MCP server in the host so the running JS service matches the on-disk bundle, then run check again.' } :
          { nextAction: 'Resolve the error and run check again; retained build logs/backups are diagnostic evidence.' }) };
      return state;
    } finally {
      if (unlock) try { await unlock(); } catch (error) {
        state.lockCleanupWarning = `Deploy lock cleanup failed: ${String(error.message).slice(0, 1800)}. Inspect the engine-wide lock before retrying.`;
      }
    }
  };
}

export const manageBridge = createBridgeManager();
