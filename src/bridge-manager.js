import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { editors, encoded, psQuote, registryEngine, reopen } from './editor-process.mjs';
import { CODES, fail } from './errors.mjs';

const NAME = 'UE427EditorBridge';
const OWNED_SOURCE = fileURLToPath(new URL('../native/UE427EditorBridge/', import.meta.url));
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
  let cursor = path.resolve(p);
  let canonical;
  for (;;) {
    const parent = path.dirname(cursor);
    const info = await pathInfo(cursor);
    if (info) {
      if (info.isSymbolicLink()) fail(CODES.unsafePath, `Symbolic link or junction refused: ${cursor}`);
      // Some Windows environments resolve junctions in lstat as ordinary directories.
      // Compare against the canonical parent so unrelated parent aliases are harmless.
      if (parent !== cursor) {
        const actual = canonical ?? await fs.realpath(cursor);
        canonical = await fs.realpath(parent);
        const expected = path.join(canonical, path.basename(cursor));
        const comparable = p => process.platform === 'win32' ? path.normalize(p).toLowerCase() : path.normalize(p);
        if (comparable(actual) !== comparable(expected)) fail(CODES.unsafePath, `Symbolic link or junction refused: ${cursor}`);
      }
    } else canonical = undefined;
    if (parent === cursor) break;
    cursor = parent;
  }
}
async function findPluginCopies(root) {
  if (!await exists(root)) return [];
  const found = [];
  async function visit(dir) {
    await safePath(dir);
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
async function tree(root) {
  await safePath(root);
  const files = {};
  async function visit(dir) {
    for (const entry of (await fs.readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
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
  return async function manageBridge(args = {}, { signal, approve } = {}) {
    const action = args.action ?? 'check';
    let state = { action, liveVerified: false, nextAction: 'Resolve the reported error and run check again.' };
    let unlock;
    async function permission(reason) {
      abort(signal);
      if (typeof approve !== 'function' || await approve(reason) !== true) fail(CODES.approvalDenied, 'Approval required: ' + reason);
      abort(signal);
    }
    try {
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
      const sourceFiles = await tree(sourceRoot);
      const sourceDescriptor = await json(path.join(sourceRoot, NAME + '.uplugin'));
      const fingerprint = hash(JSON.stringify({ sourceFiles, engineRoot, buildId, version }));
      const cacheRoot = args.cacheRoot ?? path.join(path.parse(engineRoot).root, 'DSHBuilds/UE427BridgeCache');
      const cache = path.join(cacheRoot, fingerprint);
      const plugin = path.join(engineRoot, 'Engine', 'Plugins', NAME);
      const projectPlugin = path.join(projectDir, 'Plugins', NAME);
      await safePath(cacheRoot);
      await safePath(plugin);
      await safePath(projectPlugin);
      const inside = (child, parent) => { const relative = path.relative(parent, child); return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative)); };
      if (inside(cacheRoot, engineRoot) || inside(cacheRoot, sourceRoot) || inside(cacheRoot, path.join(projectDir, 'Plugins')) || inside(plugin, cacheRoot)) fail(CODES.unsafeCache, 'Cache must be outside engine, owned source, and project Plugins, and must not contain the deployment target');
      if (inside(projectDir, engineRoot)) fail(CODES.engineTargetRefused, 'Projects inside the engine installation cannot be deployed');
      const pluginBefore = action === 'check' ? null : await treeHash(plugin);
      const projectPluginBefore = await treeHash(projectPlugin);
      if (projectData.AdditionalPluginDirectories !== undefined && (!Array.isArray(projectData.AdditionalPluginDirectories) || projectData.AdditionalPluginDirectories.some(p => typeof p !== 'string' || !p))) fail(CODES.invalidProject, 'AdditionalPluginDirectories must be an array of non-empty paths');
      const additionalRoots = (projectData.AdditionalPluginDirectories || []).map(p => path.resolve(projectDir, p));
      const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
      async function scanCopies({ includeProjectTarget = false } = {}) {
        const engineRoots = [...await extensionPluginRoots(path.join(engineRoot, 'Engine')), path.join(engineRoot, 'Enterprise', 'Plugins')];
        const projectRoots = [...await extensionPluginRoots(projectDir), path.join(projectDir, 'Mods')];
        const scan = async roots => [...new Set((await Promise.all(roots.map(findPluginCopies))).flat())];
        return {
          engineCopies: (await scan(engineRoots)).filter(p => !same(p, plugin)),
          projectCopies: (await scan(projectRoots)).filter(p => includeProjectTarget || !same(p, projectPlugin)),
          additionalCopies: (await scan(additionalRoots)).filter(p => !same(p, plugin)),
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
      const editors = await ops.editors();
      if (!Array.isArray(editors)) fail(CODES.processProbeFailed, 'Editor process probe did not return a process list');
      state = { ...state, installed, cacheValid: !!validated, editorCount: editors.length };
      const hasConflict = conflicts.length > 0;
      if (action === 'check') return { ...state, outcome: 'checked', nextAction: hasConflict ? 'Close all Editors, manually back up and move the reported conflicting copies outside Plugins, then run check again. No files were moved.' : editors.length ? 'Close all UE4Editor processes before deployment; do not discard unsaved work.' : installed === 'cache_verified' && state.pluginEnabled ? 'Run editor status for a live handshake; disk verification is not live verification.' : 'Run deploy to prepare and install with approval, or prepare for cache only.' };
      if (action === 'deploy' && projectPluginPresent) fail(CODES.projectPluginConflict, `A project-local ${NAME} exists at ${projectPlugin}. Deployment is blocked: manually back it up and move it outside the project's Plugins directory, then retry. No files were moved or deleted.`);
      if (action === 'deploy' && engineCopies.length) fail(CODES.duplicatePluginConflict, `Competing engine plugin copies exist: ${engineCopies.join(', ')}. Manually inspect and remove/relocate duplicates before retrying; no copies were changed.`);
      if (action === 'deploy' && projectCopies.length) fail(CODES.duplicatePluginConflict, `Competing project plugin copies exist: ${projectCopies.join(', ')}. Manually inspect and remove/relocate duplicates before retrying; no copies were changed.`);
      if (action === 'deploy' && additionalCopies.length) fail(CODES.duplicatePluginConflict, `Competing additional plugin copies exist: ${additionalCopies.join(', ')}. Manually inspect and relocate duplicates before retrying; no copies were changed.`);
      if (action === 'deploy' && editors.length) fail(CODES.editorBusy, 'Close ALL UE4Editor processes and retry. Preserve unsaved work and confirm the processes have exited before deployment.');
      if (!validated) {
        await permission(`Prepare native bridge: write isolated cache under ${cacheRoot} and run Unreal BuildPlugin using ${engineRoot}. Cancellation waits for UAT to exit; no force kill.`);
        await safePath(cacheRoot);
        await fs.mkdir(cacheRoot, { recursive: true });
        const work = path.join(cacheRoot, 'build-' + randomUUID());
        await fs.mkdir(work);
        state.buildPath = work;
        state.logPath = path.join(work, 'build.log');
        const snapshot = path.join(work, 'source');
        await fs.cp(sourceRoot, snapshot, { recursive: true, dereference: false });
        if (JSON.stringify(await tree(snapshot)) !== JSON.stringify(sourceFiles)) fail(CODES.sourceChanged, 'Native source changed during preparation');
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
      if (action === 'prepare') return { ...state, outcome: 'prepared', nextAction: 'Cache prepared only. Run deploy with approval after closing all editors without discarding unsaved work.' };
      const backupRoot = path.join(engineRoot, 'DSHBridgeBackups');
      const enableProjectOverride = !state.pluginEnabled;
      await permission(`Deploy shared engine-level ${NAME} to ${plugin}, affecting ALL projects using this engine; preserve any prior engine plugin and project file outside Plugins in ${backupRoot}.`);
      if (enableProjectOverride) await permission(`Enable ${NAME} for ${project} by writing an explicit project override, preserving all other project keys and backing up the original project file. This separately approved override is required because engine plugins are disabled by default or explicitly disabled here.`);
      await safePath(project);
      await safePath(plugin);
      await safePath(projectPlugin);
      await safePath(backupRoot);
      const lock = path.join(engineRoot, '.dsh-bridge-deploy.lock');
      const handle = await fs.open(lock, 'wx').catch(e => { if (e.code === 'EEXIST') fail(CODES.deployBusy, 'Engine-wide deployment lock exists; inspect it before retrying'); throw e; });
      unlock = async () => { await handle.close(); await ops.unlinkDeployLock(lock); };
      if (await fs.readFile(project, 'utf8') !== originalProject || await treeHash(plugin) !== pluginBefore || await treeHash(projectPlugin) !== projectPluginBefore) fail(CODES.targetChanged, 'Project or plugin changed after approval; run check again');
      if ((await ops.editors()).length) fail(CODES.editorBusy, 'An editor started after approval; close it without discarding unsaved work and retry');
      await checkEngine();
      const fresh = await validatePackage(path.join(cache, 'package'), engine, sourceFiles, sourceDescriptor);
      if (JSON.stringify(fresh.files) !== JSON.stringify(validated.files)) fail(CODES.cacheChanged, 'Cache changed after approval');
      await fs.mkdir(backupRoot, { recursive: true });
      const transaction = path.join(backupRoot, randomUUID());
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
      if ((await ops.editors()).length) fail(CODES.editorBusy, 'An editor started before replacement');
      if (await fs.readFile(project, 'utf8') !== originalProject || await treeHash(plugin) !== pluginBefore || await treeHash(projectPlugin) !== projectPluginBefore) fail(CODES.targetChanged, 'Deployment target changed before replacement');
      const finalCopies = await scanCopies({ includeProjectTarget: true });
      if (finalCopies.engineCopies.length || finalCopies.projectCopies.length || finalCopies.additionalCopies.length) fail(CODES.targetChanged, 'A conflicting plugin appeared after approval; manually back it up and move it outside plugin search paths, then run check again');
      let moved = false, installedNew = false, projectReplaced = false;
      await checkEngine();
      abort(signal);
      try {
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
      } catch (e) {
        try {
          if (installedNew) await ops.rename(plugin, path.join(transaction, 'failed-new-plugin'));
          if (moved) await ops.rename(backup, plugin);
          if (projectReplaced) await fs.writeFile(project, originalProject);
        } catch (rollback) { fail(CODES.rollbackFailed, `Deployment failed; rollback also failed: ${rollback.message}. Recover from ${transaction}`); }
        throw e;
      }
      state = { ...state, outcome: 'deployed', installed: 'cache_verified', pluginEnabled: true, nextAction: 'Open the project and run editor status for a live handshake. Disk verification is not live verification.' };
      if (args.reopenEditor) {
        try {
          await permission(`Launch ${path.join(engineRoot, 'Engine/Binaries/Win64/UE4Editor.exe')} with project ${project}; this does not verify the live bridge.`);
          if ((await ops.editors()).length) fail(CODES.editorBusy, 'An editor is already running; refusing automatic reopen');
          abort(signal);
          await ops.reopen({ engineRoot, project });
          state.editorLaunched = true;
        } catch (error) {
          state.reopen = { status: error.code === 'cancelled' ? 'cancelled' : 'error', errorCode: error.code || CODES.operationFailed, error: String(error.message).slice(0, 1800) };
        }
      }
      return state;
    } catch (error) {
      state = { ...state, outcome: error.code === CODES.cancelled ? 'cancelled' : 'failed', errorCode: error.code || CODES.operationFailed, error: String(error.message).slice(0, 1800), nextAction: error.code === CODES.editorBusy ? 'Close all UE4Editor processes, then retry. Never discard unsaved work.' : 'Resolve the error and run check again; retained build logs/backups are diagnostic evidence.' };
      return state;
    } finally {
      if (unlock) try { await unlock(); } catch (error) {
        state.lockCleanupWarning = `Deploy lock cleanup failed: ${String(error.message).slice(0, 1800)}. Inspect the engine-wide lock before retrying.`;
      }
    }
  };
}

export const manageBridge = createBridgeManager();
