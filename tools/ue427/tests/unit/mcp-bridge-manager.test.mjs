import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createBridgeManager } from '../../src/bridge-manager.js';
import { runBuildTool } from '../../src/build/build-runner.mjs';
import { BASE_CAPABILITIES, BUILD_ID, OPERATION_CAPABILITIES } from '../../src/contract/wire.mjs';
import { assertNoPathLinks } from '../../src/path-safety.mjs';
import { localPath } from '../../mcp/ue427/files.mjs';
import { offlineIO } from '../../mcp/ue427/offline.mjs';
import { callTool } from '../../mcp/ue427/run.mjs';

async function fixture(t, overrides = {}) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'bridge-manager-test-')));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  const engineRoot = path.join(root, 'EngineInstall');
  const sourceRoot = path.join(root, 'native');
  const project = path.join(root, 'Project', 'Test.uproject');
  const cacheRoot = path.join(root, 'cache');
  async function put(p, value) { await fs.mkdir(path.dirname(p), { recursive: true }); await fs.writeFile(p, typeof value === 'string' ? value : JSON.stringify(value)); }
  await put(project, { EngineAssociation: '4.27', Keep: { untouched: true }, Plugins: [{ Name: 'Other', Enabled: false }] });
  await put(path.join(engineRoot, 'Engine/Build/Build.version'), { MajorVersion: 4, MinorVersion: 27, PatchVersion: 2 });
  await put(path.join(engineRoot, 'Engine/Binaries/Win64/UE4Editor.modules'), { BuildId: 'engine-build' });
  for (const name of ['Engine/Binaries/Win64/UE4Editor.exe', 'Engine/Binaries/Win64/UE4Editor-Core.dll', 'Engine/Build/BatchFiles/RunUAT.bat']) await put(path.join(engineRoot, name), 'fixture-not-executable');
  await put(path.join(sourceRoot, 'UE427EditorBridge.uplugin'), { Version: 4, VersionName: '0.4.0', Installed: true, EnabledByDefault: true });
  await put(path.join(sourceRoot, 'Source/Test.cpp'), 'native-source');
  const counters = { builds: 0, reopens: 0, approvals: [] };
  const ops = {
    sourceRoot,
    registryEngine: async association => { assert.equal(association, '4.27'); return engineRoot; },
    editors: async () => [],
    build: async ({ sourceRoot: source, output, logPath }) => {
      counters.builds++;
      await fs.cp(source, output, { recursive: true });
      const descriptor = JSON.parse(await fs.readFile(path.join(source, 'UE427EditorBridge.uplugin')));
      delete descriptor.EnabledByDefault; // Real UE4.27 BuildPlugin strips this owned setting.
      await fs.writeFile(path.join(output, 'UE427EditorBridge.uplugin'), JSON.stringify({ ...descriptor, Installed: true, EngineVersion: '4.27.0', CreatedBy: '', DocsURL: '' }, null, '\t'));
      await put(path.join(output, 'Binaries/Win64/UE4Editor.modules'), { BuildId: 'engine-build', Modules: { UE427EditorBridge: 'UE4Editor-UE427EditorBridge.dll' } });
      await put(path.join(output, 'Binaries/Win64/UE4Editor-UE427EditorBridge.dll'), 'fixture-dll');
      await put(logPath, 'mock build');
    },
    reopen: async () => { counters.reopens++; },
    ...overrides,
  };
  const manage = createBridgeManager(ops);
  const args = { project, cacheRoot };
  const approve = async reason => { counters.approvals.push(reason); return true; };
  return { root, project, sourceRoot, engineRoot, cacheRoot, manage, args, approve, counters, put, ops };
}

test('check is read only, detects registry engine and gives bounded disk-only status', async t => {
  const f = await fixture(t);
  const result = await f.manage(f.args);
  assert.equal(result.outcome, 'checked');
  assert.equal(result.outcome, 'checked');
  assert.equal(result.installed, 'missing');
  assert.equal(result.liveVerified, false);
  assert.deepEqual(result.conflicts, []);
  assert.equal(f.counters.builds, 0);
  await assert.rejects(fs.stat(f.cacheRoot), { code: 'ENOENT' });
});

test('prepare approval denial performs no writes or build; missing approver is denial', async t => {
  const f = await fixture(t);
  for (const options of [{}, { approve: async () => false }, { approve: async () => undefined }]) {
    const result = await f.manage({ ...f.args, action: 'prepare' }, options);
    assert.equal(result.outcome, 'failed');
    assert.equal(result.errorCode, 'approval_denied');
  }
  assert.equal(f.counters.builds, 0);
  await assert.rejects(fs.stat(f.cacheRoot), { code: 'ENOENT' });
});

test('prepare isolates build and reuses only hash-validated cache', async t => {
  const f = await fixture(t);
  const first = await f.manage({ ...f.args, action: 'prepare' }, { approve: f.approve });
  assert.equal(first.outcome, 'prepared', first.error);
  assert.equal(first.outcome, 'prepared');
  assert.equal(f.counters.builds, 1);
  assert.equal(f.counters.approvals.length, 1);
  await assert.rejects(fs.stat(first.pluginPath), { code: 'ENOENT' });
  const second = await f.manage({ ...f.args, action: 'prepare' });
  assert.equal(second.outcome, 'prepared');
  assert.equal(f.counters.builds, 1);
  await fs.writeFile(path.join(first.cachePath, 'package/Binaries/Win64/UE4Editor-UE427EditorBridge.dll'), 'tampered');
  assert.equal((await f.manage(f.args)).cacheValid, false);
  assert.equal((await f.manage({ ...f.args, action: 'prepare' }, { approve: f.approve })).outcome, 'prepared');
  assert.equal(f.counters.builds, 2);
});

test('source changes invalidate cache fingerprint', async t => {
  const f = await fixture(t);
  const first = await f.manage({ ...f.args, action: 'prepare' }, { approve: f.approve });
  await fs.writeFile(path.join(f.sourceRoot, 'Source/Test.cpp'), 'new version');
  const second = await f.manage(f.args);
  assert.notEqual(first.fingerprint, second.fingerprint);
  assert.equal(second.cacheValid, false);
});

test('old installation stays outdated even with a matching prior cache and after DLL tampering', async t => {
  const f = await fixture(t);
  const descriptor = path.join(f.sourceRoot, 'UE427EditorBridge.uplugin');
  const version = (Version, VersionName) => f.put(descriptor, { Version, VersionName, Installed: true, EnabledByDefault: true });
  await version(17, '0.12.2');
  const old = await f.manage({ ...f.args, action: 'deploy' }, { approve: f.approve });
  assert.equal(old.outcome, 'deployed', old.error);
  assert.equal((await f.manage(f.args)).installed, 'cache_verified');
  await version(18, '0.12.3');
  for (const tamper of [false, true]) {
    if (tamper) await f.put(path.join(old.pluginPath, 'Binaries/Win64/UE4Editor-UE427EditorBridge.dll'), 'changed');
    const check = await f.manage(f.args);
    assert.notEqual(check.fingerprint, old.fingerprint);
    assert.equal(check.cacheValid, false);
    assert.equal(check.installed, 'outdated_or_incompatible');
    assert.equal(check.deployment, 'available');
    assert.equal('readCompatibility' in check, false);
  }
  assert.equal(f.counters.builds, 1);
});

test('deploy installs shared engine plugin, leaves project unchanged when enabled by default', async t => {
  const f = await fixture(t);
  const result = await f.manage({ ...f.args, action: 'deploy', reopenEditor: true }, { approve: f.approve });
  assert.equal(result.outcome, 'deployed', result.error);
  assert.equal(result.outcome, 'deployed');
  assert.equal(f.counters.approvals.length, 3);
  assert.equal(f.counters.reopens, 1);
  assert.equal(result.pluginPath, path.join(f.engineRoot, 'Engine/Plugins/UE427EditorBridge'));
  assert.ok(result.backupPath.startsWith(path.join(f.engineRoot, 'DSHBridgeBackups')));
  assert.ok(!result.backupPath.includes(path.sep + 'Plugins' + path.sep));
  assert.equal(await fs.readFile(path.join(result.pluginPath, 'Binaries/Win64/UE4Editor-UE427EditorBridge.dll'), 'utf8'), 'fixture-dll');
  const project = JSON.parse(await fs.readFile(f.project));
  assert.deepEqual(project.Keep, { untouched: true });
  assert.deepEqual(project.Plugins[0], { Name: 'Other', Enabled: false });
  assert.equal((await f.manage(f.args)).installed, 'cache_verified');
});

test('a read-only check hashes the installed source and DLL once and observes changes on the next call', async t => {
  const f = await fixture(t);
  const deployed = await f.manage({ ...f.args, action: 'deploy' }, { approve: f.approve });
  assert.equal(deployed.outcome, 'deployed', deployed.error);
  const source = path.join(deployed.pluginPath, 'Source/Test.cpp');
  const dll = path.join(deployed.pluginPath, 'Binaries/Win64/UE4Editor-UE427EditorBridge.dll');
  const cacheDll = path.join(deployed.cachePath, 'package', path.relative(deployed.pluginPath, dll));
  const readFile = fs.readFile;
  let replaceDuringCheck = false;
  const reads = t.mock.method(fs, 'readFile', async (file, ...options) => {
    if (replaceDuringCheck && file === cacheDll) await fs.writeFile(dll, 'changed-dll');
    return readFile(file, ...options);
  });
  const count = file => reads.mock.calls.filter(call => call.arguments[0] === file).length;
  assert.equal((await f.manage(f.args)).installed, 'cache_verified');
  assert.deepEqual([count(source), count(dll)], [1, 1]);
  replaceDuringCheck = true;
  assert.equal((await f.manage(f.args)).installed, 'current_unverified');
  replaceDuringCheck = false;
  await fs.writeFile(source, 'changed-source');
  assert.equal((await f.manage(f.args)).installed, 'outdated_or_incompatible');
  assert.deepEqual([count(source), count(dll)], [3, 3]);
});

test('shared engine installation is visible to two projects', async t => {
  const f = await fixture(t);
  const deployed = await f.manage({ ...f.args, action: 'deploy' }, { approve: f.approve });
  assert.equal(deployed.outcome, 'deployed', deployed.error);
  const secondProject = path.join(path.dirname(f.project), 'Other.uproject');
  await f.put(secondProject, { EngineAssociation: '4.27', Plugins: [] });
  const second = await f.manage({ ...f.args, project: secondProject });
  assert.equal(second.pluginPath, deployed.pluginPath);
  assert.equal(second.installed, 'cache_verified');
  assert.equal(second.pluginEnabled, true);
});

test('DisableEnginePluginsByDefault requires separately approved explicit enable', async t => {
  const f = await fixture(t);
  const original = { EngineAssociation: '4.27', DisableEnginePluginsByDefault: true, Keep: 7 };
  await fs.writeFile(f.project, JSON.stringify(original));
  const result = await f.manage({ ...f.args, action: 'deploy' }, { approve: f.approve });
  assert.equal(result.outcome, 'deployed', result.error);
  assert.equal(f.counters.approvals.length, 3);
  assert.equal(JSON.parse(await fs.readFile(f.project)).Plugins.find(x => x.Name === 'UE427EditorBridge').Enabled, true);
  assert.equal(JSON.parse(await fs.readFile(f.project)).Keep, 7);
});

test('explicit project disable requires separate approval and writes only that override', async t => {
  const f = await fixture(t);
  const original = JSON.parse(await fs.readFile(f.project));
  original.Plugins.push({ Name: 'UE427EditorBridge', Enabled: false, Extra: 'preserve' });
  await fs.writeFile(f.project, JSON.stringify(original));
  const result = await f.manage({ ...f.args, action: 'deploy' }, { approve: f.approve });
  assert.equal(result.outcome, 'deployed', result.error);
  assert.match(f.counters.approvals[2], /Enable UE427EditorBridge/);
  const after = JSON.parse(await fs.readFile(f.project));
  assert.deepEqual(after.Plugins.find(x => x.Name === 'UE427EditorBridge'), { Name: 'UE427EditorBridge', Enabled: true, Extra: 'preserve' });
  assert.equal(await fs.readFile(path.join(result.backupPath, 'project.original'), 'utf8'), JSON.stringify(original));
});

test('current binaries without known cache are explicitly unverified', async t => {
  const f = await fixture(t);
  const ready = await f.manage({ ...f.args, action: 'prepare' }, { approve: f.approve });
  await fs.cp(path.join(ready.cachePath, 'package'), ready.pluginPath, { recursive: true });
  await fs.rename(ready.cachePath, ready.cachePath + '-removed');
  assert.equal((await f.manage(f.args)).installed, 'current_unverified');
});

test('legacy project-local bridge blocks deploy with manual guidance; prepare remains allowed', async t => {
  const f = await fixture(t);
  const legacy = path.join(path.dirname(f.project), 'Plugins/UE427EditorBridge');
  await f.put(path.join(legacy, 'old.txt'), 'keep me');
  const blocked = await f.manage({ ...f.args, action: 'deploy' }, { approve: f.approve });
  assert.equal(blocked.errorCode, 'project_plugin_conflict');
  assert.equal(blocked.conflicts.some((conflict) => conflict.kind === 'project_plugin'), true);
  assert.match(blocked.error, /manually back it up and move it outside/);
  assert.equal(await fs.readFile(path.join(legacy, 'old.txt'), 'utf8'), 'keep me');
  assert.equal((await f.manage({ ...f.args, action: 'prepare' }, { approve: f.approve })).outcome, 'prepared');
});

test('duplicate nested engine and project plugin copies block deploy safely', async t => {
  const f = await fixture(t);
  const copy = path.join(f.engineRoot, 'Engine/Plugins/Experimental/UE427EditorBridge');
  await f.put(path.join(copy, 'old.txt'), 'competing');
  const blocked = await f.manage({ ...f.args, action: 'deploy' }, { approve: f.approve });
  assert.equal(blocked.errorCode, 'duplicate_plugin_conflict');
  assert.match(blocked.error, /Competing engine plugin copies/);
  assert.equal(await fs.readFile(path.join(copy, 'old.txt'), 'utf8'), 'competing');
});

test('nested project plugin copy blocks deploy without altering it', async t => {
  const f = await fixture(t);
  const copy = path.join(path.dirname(f.project), 'Plugins/Experimental/UE427EditorBridge');
  await f.put(path.join(copy, 'old.txt'), 'competing');
  const blocked = await f.manage({ ...f.args, action: 'deploy' }, { approve: f.approve });
  assert.equal(blocked.errorCode, 'duplicate_plugin_conflict');
  assert.match(blocked.error, /Competing project plugin copies/);
  assert.equal(await fs.readFile(path.join(copy, 'old.txt'), 'utf8'), 'competing');
});

test('renamed bridge folder is detected by its descriptor, not only folder name', async t => {
  const f = await fixture(t);
  const copy = path.join(f.engineRoot, 'Engine/Plugins/Marketplace/OldBridgeBackup');
  await f.put(path.join(copy, 'UE427EditorBridge.uplugin'), {});
  const checked = await f.manage(f.args);
  assert.deepEqual(checked.conflicts.filter((conflict) => conflict.kind === 'engine_copy').map((conflict) => conflict.path), [copy]);
  assert.match(checked.nextAction, /manually back up/);
  assert.equal((await f.manage({...f.args, action:'deploy'}, {approve:f.approve})).errorCode, 'duplicate_plugin_conflict');
  assert.equal(f.counters.builds, 0);
});

test('duplicate appearing during approval blocks replacement', async t => {
  const f = await fixture(t);
  const result = await f.manage({...f.args, action:'deploy'}, {approve:async reason => {
    if (reason.startsWith('Deploy')) await f.put(path.join(f.engineRoot, 'Engine/Plugins/OtherCopy/UE427EditorBridge.uplugin'), {});
    return true;
  }});
  assert.equal(result.errorCode, 'target_changed');
  await assert.rejects(fs.stat(result.pluginPath), {code:'ENOENT'});
});

test('unknown Editor ownership blocks deployment, even closeEditor true; prepare remains cache-only', async t => {
  const f = await fixture(t, { editors: async () => [{ ProcessId: 123, CommandLine: 'unrelated project' }] });
  const result = await f.manage({ ...f.args, action: 'deploy', closeEditor: true }, { approve: f.approve });
  assert.equal(result.errorCode, 'editor_busy');
  assert.equal(result.editorScope.unknown, 1);
  assert.equal(result.deployment, 'deferred');
  assert.match(result.nextAction, /prepare now/);
  assert.equal(f.counters.builds, 0);
  assert.equal(f.counters.approvals.length, 0);
  assert.equal((await f.manage({ ...f.args, action: 'prepare' }, { approve: f.approve })).outcome, 'prepared');
});

test('prepare while editing, defer the swap, then reuse the cache at the next approved deployment', async t => {
  const processes = [];
  const f = await fixture(t, { editors: async () => processes });
  const image = root => path.join(root, 'Engine/Binaries/Win64/UE4Editor.exe');
  const other = image(path.join(f.root, 'EngineInstall-2'));
  const project = path.join(f.root, 'Other project/Other.uproject');
  await f.put(other, 'other');
  await f.put(project, {});
  processes.push({ ExecutablePath: other, CommandLine: '"other" -project="' + project + '" -secret=redact' },
    { ExecutablePath: image(f.engineRoot), CommandLine: 'another project' });
  const prepare = await f.manage({ ...f.args, action: 'prepare' }, { approve: f.approve });
  assert.equal(prepare.outcome, 'prepared');
  assert.equal(prepare.deployment, 'deferred');
  assert.equal(prepare.editorCount, 2);
  assert.deepEqual(prepare.editorScope, { sameEngine: 1, sameProject: 0, unknown: 0, unrelated: 1, blocking: 1 });
  assert.doesNotMatch(JSON.stringify(prepare), /redact/i);
  const deploy = () => f.manage({ ...f.args, action: 'deploy', reopenEditor: true }, { approve: f.approve });
  assert.equal((await deploy()).errorCode, 'editor_busy');
  await assert.rejects(fs.stat(prepare.pluginPath), { code: 'ENOENT' });
  processes.pop();
  assert.equal((await f.manage(f.args)).deployment, 'available');
  assert.equal((await deploy()).outcome, 'deployed');
  assert.equal(f.counters.reopens, 1);
  assert.equal(f.counters.builds, 1);
  processes.push({ ExecutablePath: image(f.engineRoot) });
  const healthy = await f.manage(f.args);
  assert.equal(healthy.deployment, 'not_needed');
  assert.match(healthy.nextAction, /handshake/);
  assert.doesNotMatch(healthy.nextAction, /close|deploy/i);
});

test('another engine cannot override an open or unidentified project, and unknown images block deployment', async t => {
  const row = {};
  const f = await fixture(t, { editors: async () => [row] });
  const deploy = () => f.manage({ ...f.args, action: 'deploy' }, { approve: f.approve });
  row.ExecutablePath = path.join(f.root, 'Other/Engine/Binaries/Win64/UE4Editor.exe');
  assert.equal((await deploy()).editorScope.unknown, 1);
  await f.put(row.ExecutablePath, 'other');
  row.CommandLine = 'Editor "' + f.project + '"';
  assert.equal((await deploy()).editorScope.sameProject, 1);
  await f.put(f.project, { EngineAssociation: '4.27', DisableEnginePluginsByDefault: true });
  delete row.CommandLine;
  assert.equal((await deploy()).editorScope.unknown, 1);
  assert.equal(f.counters.approvals.length, 0);
});

test('a new affected process at final replacement blocks deployment and refreshes counts', async t => {
  let count = 0;
  const f = await fixture(t, { editors: async () => ++count === 3 ? [{}] : [] });
  const result = await f.manage({ ...f.args, action: 'deploy' }, { approve: f.approve });
  assert.equal(result.errorCode, 'editor_busy');
  assert.equal(result.editorScope.unknown, 1);
  assert.equal(result.deployment, 'deferred');
  await assert.rejects(fs.stat(result.pluginPath), { code: 'ENOENT' });
});

test('build failure returns retained diagnostic path without deploying', async t => {
  const f = await fixture(t, { build: async () => { throw new Error('mock UAT failure'); } });
  const result = await f.manage({ ...f.args, action: 'deploy' }, { approve: f.approve });
  assert.equal(result.outcome, 'failed');
  assert.match(result.error, /mock UAT failure/);
  assert.ok(result.logPath);
  await assert.rejects(fs.stat(result.pluginPath), { code: 'ENOENT' });
});

test('failed replacement restores old plugin and leaves project unchanged', async t => {
  const f = await fixture(t, { rename: async (from, to) => {
    if (path.basename(from) === 'stage') throw new Error('injected replace failure');
    return fs.rename(from, to);
  } });
  const plugin = path.join(f.engineRoot, 'Engine/Plugins/UE427EditorBridge');
  await f.put(path.join(plugin, 'old.txt'), 'old plugin');
  const original = await fs.readFile(f.project, 'utf8');
  const result = await f.manage({ ...f.args, action: 'deploy' }, { approve: f.approve });
  assert.equal(result.outcome, 'failed');
  assert.equal(await fs.readFile(path.join(plugin, 'old.txt'), 'utf8'), 'old plugin');
  assert.equal(await fs.readFile(f.project, 'utf8'), original);
  assert.match(result.error, /injected replace failure/);
  assert.equal(await fs.readFile(path.join(result.backupPath, 'project.original'), 'utf8'), original);
  assert.ok(result.backupPath.startsWith(path.join(f.engineRoot, 'DSHBridgeBackups')));
  assert.equal(JSON.parse(await fs.readFile(path.join(f.engineRoot, 'Engine/Binaries/Win64/UE4Editor.modules'))).BuildId, 'engine-build');
  await assert.rejects(fs.stat(path.join(f.engineRoot, '.dsh-bridge-deploy.lock')), { code: 'ENOENT' });
});

test('project mutation in approval is rejected before installation', async t => {
  const f = await fixture(t);
  const result = await f.manage({ ...f.args, action: 'deploy' }, { approve: async reason => {
    if (reason.startsWith('Deploy')) await fs.appendFile(f.project, '\n');
    return true;
  } });
  assert.equal(result.errorCode, 'target_changed');
  await assert.rejects(fs.stat(result.pluginPath), { code: 'ENOENT' });
});

test('editor launched during approval blocks final replacement', async t => {
  let busy = false;
  const f = await fixture(t, { editors: async () => busy ? [{ ProcessId: 1 }] : [] });
  const result = await f.manage({ ...f.args, action: 'deploy' }, { approve: async reason => {
    if (reason.startsWith('Deploy')) busy = true;
    return true;
  } });
  assert.equal(result.errorCode, 'editor_busy');
});

test('mismatching output BuildId is rejected without modifying engine', async t => {
  const f = await fixture(t);
  const original = f.ops.build;
  const manage = createBridgeManager({ ...f.ops, build: async options => {
    await original(options);
    await f.put(path.join(options.output, 'Binaries/Win64/UE4Editor.modules'), { BuildId: 'wrong', Modules: { UE427EditorBridge: 'UE4Editor-UE427EditorBridge.dll' } });
  } });
  const result = await manage({ ...f.args, action: 'prepare' }, { approve: f.approve });
  assert.equal(result.errorCode, 'build_id_mismatch');
  assert.equal(JSON.parse(await fs.readFile(path.join(f.engineRoot, 'Engine/Binaries/Win64/UE4Editor.modules'))).BuildId, 'engine-build');
});

test('engine metadata mutation during build prevents cache publication', async t => {
  const f = await fixture(t);
  const original = f.ops.build;
  const manage = createBridgeManager({ ...f.ops, build: async options => {
    await original(options);
    await f.put(path.join(f.engineRoot, 'Engine/Build/Build.version'), { MajorVersion: 4, MinorVersion: 27, PatchVersion: 99 });
  } });
  const result = await manage({ ...f.args, action: 'prepare' }, { approve: f.approve });
  assert.equal(result.errorCode, 'engine_changed');
  await assert.rejects(fs.stat(result.cachePath), { code: 'ENOENT' });
});

test('cancelled build is awaited and never deployed', async t => {
  const controller = new AbortController();
  let drained = false;
  const f = await fixture(t, { build: async () => { controller.abort(); await Promise.resolve(); drained = true; } });
  const result = await f.manage({ ...f.args, action: 'deploy' }, { approve: f.approve, signal: controller.signal });
  assert.equal(result.outcome, 'cancelled');
  assert.equal(drained, true);
  await assert.rejects(fs.stat(result.pluginPath), { code: 'ENOENT' });
});

test('engine-wide deploy lock refuses overlapping transactions from any project', async t => {
  const f = await fixture(t);
  const secondProject = path.join(path.dirname(f.project), 'Other.uproject');
  await f.put(secondProject, { EngineAssociation: '4.27', Plugins: [] });
  await f.put(path.join(f.engineRoot, '.dsh-bridge-deploy.lock'), 'existing lock');
  const result = await f.manage({ ...f.args, project: secondProject, action: 'deploy' }, { approve: f.approve });
  assert.equal(result.errorCode, 'deploy_busy');
});

test('junction/symlink plugin targets are rejected', async t => {
  const f = await fixture(t);
  const plugin = path.join(path.dirname(f.project), 'Plugins/UE427EditorBridge');
  await fs.mkdir(path.dirname(plugin), { recursive: true });
  await fs.symlink(f.sourceRoot, plugin, process.platform === 'win32' ? 'junction' : 'dir');
  // Realpath exposes the target even where lstat presents the junction as a directory.
  assert.equal((await fs.realpath(plugin)).toLowerCase(), (await fs.realpath(f.sourceRoot)).toLowerCase());
  const result = await f.manage(f.args);
  assert.equal(result.errorCode, 'unsafe_path');
});

test('junction in an ancestor of the plugin target is rejected', async t => {
  const f = await fixture(t);
  const plugins = path.join(path.dirname(f.project), 'Plugins');
  await fs.symlink(f.sourceRoot, plugins, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal((await fs.realpath(plugins)).toLowerCase(), (await fs.realpath(f.sourceRoot)).toLowerCase());
  const result = await f.manage(f.args);
  assert.equal(result.errorCode, 'unsafe_path');
});

const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };

test('cancellation during staging prevents the first transaction rename', async t => {
  const controller = new AbortController();
  let probes = 0, transactionRenames = 0;
  const f = await fixture(t, {
    editors: async () => { if (++probes === 3) controller.abort(); return []; },
    rename: async (from, to) => { if (path.basename(from) === 'stage' || path.basename(to) === 'plugin') transactionRenames++; return fs.rename(from, to); },
  });
  const plugin = path.join(f.engineRoot, 'Engine/Plugins/UE427EditorBridge');
  await f.put(path.join(plugin, 'old.txt'), 'old plugin');
  const original = await fs.readFile(f.project, 'utf8');
  const result = await f.manage({ ...f.args, action: 'deploy' }, { approve: f.approve, signal: controller.signal });
  assert.equal(result.outcome, 'cancelled');
  assert.equal(transactionRenames, 0);
  assert.equal(await fs.readFile(path.join(plugin, 'old.txt'), 'utf8'), 'old plugin');
  assert.equal(await fs.readFile(f.project, 'utf8'), original);
  await assert.rejects(fs.stat(path.join(f.engineRoot, '.dsh-bridge-deploy.lock')), { code: 'ENOENT' });
});

test('concurrent builds reuse the published winner without moving it', async t => {
  const firstPublishing = deferred(), release = deferred(), bothBuilt = deferred();
  let built = 0, moves = 0;
  const f = await fixture(t);
  const manage = createBridgeManager({ ...f.ops,
    build: async options => { await f.ops.build(options); if (++built === 2) bothBuilt.resolve(); await bothBuilt.promise; },
    rename: async (from, to) => {
      if (path.basename(from).startsWith('build-')) { moves++; firstPublishing.resolve(); await release.promise; }
      if (path.basename(to).startsWith('invalid-')) assert.fail('valid winner was moved');
      return fs.rename(from, to);
    },
  });
  const run = () => manage({ ...f.args, action: 'prepare' }, { approve: f.approve });
  const a = run(), b = run();
  await firstPublishing.promise;
  release.resolve();
  const results = await Promise.all([a, b]);
  assert.deepEqual(results.map(r => r.outcome), ['prepared', 'prepared']);
  assert.equal(built, 2);
  assert.equal(moves, 1);
  assert.equal((await f.manage(f.args)).cacheValid, true);
  assert.equal((await fs.readdir(f.cacheRoot)).filter(name => name.startsWith('invalid-')).length, 0);
});

test('cancellation waiting for publication cannot publish validated output', async t => {
  const publishing = deferred(), release = deferred(), secondBuilt = deferred();
  let built = 0;
  const f = await fixture(t);
  const controller = new AbortController();
  const manage = createBridgeManager({ ...f.ops,
    build: async options => { await f.ops.build(options); if (++built === 2) secondBuilt.resolve(); },
    rename: async (from, to) => { if (path.basename(from).startsWith('build-')) { publishing.resolve(); await release.promise; } return fs.rename(from, to); },
  });
  const first = manage({ ...f.args, action: 'prepare' }, { approve: f.approve });
  await publishing.promise;
  const second = manage({ ...f.args, action: 'prepare' }, { approve: f.approve, signal: controller.signal });
  await secondBuilt.promise;
  controller.abort();
  const cancelled = await second;
  assert.equal(cancelled.outcome, 'cancelled');
  release.resolve();
  assert.equal((await first).outcome, 'prepared');
  assert.equal((await f.manage(f.args)).cacheValid, true);
});

test('failed publication releases its lock for a subsequent prepare', async t => {
  const f = await fixture(t);
  let failRename = true;
  const manage = createBridgeManager({ ...f.ops, rename: async (from, to) => {
    if (failRename && path.basename(from).startsWith('build-')) { failRename = false; throw new Error('injected publication failure'); }
    return fs.rename(from, to);
  } });
  const first = await manage({ ...f.args, action: 'prepare' }, { approve: f.approve });
  assert.match(first.error, /injected publication failure/);
  await assert.rejects(fs.stat(path.join(f.cacheRoot, first.fingerprint + '.lock')), { code: 'ENOENT' });
  assert.equal((await manage({ ...f.args, action: 'prepare' }, { approve: f.approve })).outcome, 'prepared');
});

test('cancellation after transaction begins completes deployment', async t => {
  const controller = new AbortController();
  const f = await fixture(t, { rename: async (from, to) => {
    if (path.basename(to) === 'plugin') controller.abort();
    return fs.rename(from, to);
  } });
  const plugin = path.join(f.engineRoot, 'Engine/Plugins/UE427EditorBridge');
  await f.put(path.join(plugin, 'old.txt'), 'old plugin');
  const result = await f.manage({ ...f.args, action: 'deploy' }, { approve: f.approve, signal: controller.signal });
  assert.equal(result.outcome, 'deployed', result.error);
  assert.equal(await fs.readFile(path.join(result.backupPath, 'plugin/old.txt'), 'utf8'), 'old plugin');
  assert.equal(result.pluginEnabled, true);
  assert.equal(JSON.parse(await fs.readFile(f.project)).Plugins.find(p => p.Name === 'UE427EditorBridge'), undefined);
});

test('post-commit reopen denial, cancellation and error retain deployment', async t => {
  for (const mode of ['denial', 'cancel', 'error']) {
    const controller = new AbortController();
    const f = await fixture(t, { reopen: async () => { throw new Error('launch failed'); } });
    const result = await f.manage({ ...f.args, action: 'deploy', reopenEditor: true }, {
      signal: controller.signal, approve: async reason => {
        if (reason.startsWith('Launch')) { if (mode === 'cancel') controller.abort(); if (mode === 'denial') return false; }
        return true;
      },
    });
    assert.equal(result.outcome, 'deployed');
    assert.ok(result.backupPath);
    assert.equal(result.reopen.errorCode, mode === 'denial' ? 'approval_denied' : mode === 'cancel' ? 'cancelled' : 'operation_failed');
    assert.ok(await fs.stat(result.pluginPath));
  }
});

for (const field of ['version', 'buildId']) for (const timing of ['approval', 'staging']) test(`cached deploy rejects ${field} mutation during ${timing}`, async t => {
  let probes = 0, f;
  const mutate = async () => f.put(path.join(f.engineRoot, field === 'version' ? 'Engine/Build/Build.version' : 'Engine/Binaries/Win64/UE4Editor.modules'), field === 'version' ? { MajorVersion: 4, MinorVersion: 27, PatchVersion: 99 } : { BuildId: 'changed' });
  f = await fixture(t, { editors: async () => { if (++probes === 4 && timing === 'staging') await mutate(); return []; } });
  assert.equal((await f.manage({ ...f.args, action: 'prepare' }, { approve: f.approve })).outcome, 'prepared');
  const result = await f.manage({ ...f.args, action: 'deploy' }, { approve: async reason => { if (timing === 'approval' && reason.startsWith('Deploy')) await mutate(); return true; } });
  assert.equal(result.errorCode, 'engine_changed', result.error);
  await assert.rejects(fs.stat(result.pluginPath), { code: 'ENOENT' });
});

test('additional plugin directories are scanned initially and again before replacement', async t => {
  for (const timing of ['initial', 'approval']) {
    const f = await fixture(t);
    const extra = path.join(path.dirname(f.project), 'External');
    const copy = path.join(extra, 'Nested/UE427EditorBridge.uplugin');
    await f.put(f.project, { EngineAssociation: '4.27', AdditionalPluginDirectories: ['External'] });
    if (timing === 'initial') await f.put(copy, {});
    const checked = await f.manage(f.args);
    assert.deepEqual(checked.conflicts.filter((conflict) => conflict.kind === 'additional_copy').map((conflict) => conflict.path), timing === 'initial' ? [path.dirname(copy)] : []);
    const result = await f.manage({ ...f.args, action: 'deploy' }, { approve: async reason => { if (timing === 'approval' && reason.startsWith('Deploy')) await f.put(copy, {}); return true; } });
    assert.equal(result.errorCode, timing === 'initial' ? 'duplicate_plugin_conflict' : 'target_changed');
    await assert.rejects(fs.stat(result.pluginPath), { code: 'ENOENT' });
  }
});

for (const [location, group] of [
  ['Engine/Platforms/Unused/Plugins/Nested', 'engine'],
  ['Engine/Restricted/A/Plugins/Nested', 'engine'],
  ['Engine/Restricted/A/Restricted/B/Platforms/Unused/Plugins/Nested', 'engine'],
  ['Enterprise/Plugins/Nested', 'engine'],
  ['@project/Platforms/Unused/Plugins/Nested', 'project'],
  ['@project/Restricted/A/Restricted/B/Plugins/Nested', 'project'],
  ['@project/Restricted/A/Platforms/Unused/Plugins/Nested', 'project'],
  ['@project/Mods/Nested', 'project'],
]) for (const timing of ['initial', 'approval']) test(`${location} duplicate detected ${timing}`, async t => {
  const f = await fixture(t);
  const root = location.startsWith('@project/') ? path.join(path.dirname(f.project), location.slice(9)) : path.join(f.engineRoot, location);
  const copy = path.join(root, 'UE427EditorBridge.uplugin');
  if (timing === 'initial') await f.put(copy, {});
  const checked = await f.manage(f.args);
  assert.match(checked.pluginScanScopeLimitations.join(' '), /ExtraSearchPaths.*offline/);
  assert.match(checked.pluginScanScopeLimitations.join(' '), /platform.*conservatively/);
  assert.deepEqual(checked.conflicts.filter((conflict) => conflict.kind === group + '_copy').map((conflict) => conflict.path), timing === 'initial' ? [root] : []);
  const result = await f.manage({ ...f.args, action: 'deploy' }, { approve: async reason => {
    if (timing === 'approval' && reason.startsWith('Deploy')) await f.put(copy, {});
    return true;
  } });
  assert.equal(result.errorCode, timing === 'initial' ? 'duplicate_plugin_conflict' : 'target_changed');
  await assert.rejects(fs.stat(result.pluginPath), { code: 'ENOENT' });
  assert.ok(await fs.stat(copy));
});

test('plugin content is not searched for nested descriptors', async t => {
  const f = await fixture(t);
  await f.put(path.join(f.engineRoot, 'Engine/Platforms/Unused/Plugins/Other/Other.uplugin'), {});
  await f.put(path.join(f.engineRoot, 'Engine/Platforms/Unused/Plugins/Other/Content/UE427EditorBridge.uplugin'), {});
  assert.deepEqual((await f.manage(f.args)).conflicts, []);
});

test('failed deploy lock cleanup preserves committed result and reports warning', async t => {
  const f = await fixture(t, { unlinkDeployLock: async () => { throw new Error('injected lock cleanup failure'); } });
  const result = await f.manage({ ...f.args, action: 'deploy' }, { approve: f.approve });
  assert.equal(result.outcome, 'deployed');
  assert.match(result.lockCleanupWarning, /injected lock cleanup failure/);
  assert.ok(await fs.stat(result.pluginPath));
  assert.ok(await fs.stat(path.join(f.engineRoot, '.dsh-bridge-deploy.lock')));
});

test('tree refuses nested junctions in owned source', async t => {
  const f = await fixture(t);
  const link = path.join(f.sourceRoot, 'Source', 'linked');
  await fs.symlink(path.dirname(f.project), link, process.platform === 'win32' ? 'junction' : 'dir');
  try { assert.equal((await f.manage(f.args)).errorCode, 'unsafe_path'); }
  finally { if (process.platform === 'win32') await fs.rmdir(link); else await fs.unlink(link); }
});

test('Bridge maintain enforces closeEditor refusal, independent sub-operation gates, and explicit enableProject', async t => {
  const f = await fixture(t);
  const original = { EngineAssociation: '4.27', DisableEnginePluginsByDefault: true, Keep: 'untouched' };
  await f.put(f.project, original);
  const invoke = async (action, expected, extra) => {
    const args = { action, project: f.project, cacheRoot: f.cacheRoot, ...extra };
    const { category, json } = await callTool('ue427_bridge_maintain', args, { root: f.root, ipc: true, manageBridge: f.manage,
      editorRequest: () => assert.fail('Unexpected IPC') });
    assert.equal(category, expected, json.slice(0, 500));
    return JSON.parse(json).result;
  };
  await invoke('deploy', 'invalid', { closeEditor: true });
  await invoke('prepare', 'invalid', { enableProject: true });
  await invoke('prepare', 'invalid', { reopenEditor: true });
  // Cold cache deploy must not implicitly approve prepare (zero build or disk writes).
  const coldDeploy = await invoke('deploy', 'denied');
  assert.equal(coldDeploy.errorCode, 'approval_denied');
  assert.equal(f.counters.builds, 0);
  await assert.rejects(fs.stat(f.cacheRoot), { code: 'ENOENT' });

  // Prepare builds isolated cache only.
  assert.equal((await invoke('prepare', 'ok')).outcome, 'prepared');
  assert.equal(f.counters.builds, 1);

  // Deploy without enableProject=true refuses modifying .uproject and leaves engine & project untouched.
  const noEnable = await invoke('deploy', 'denied');
  assert.equal(noEnable.errorCode, 'approval_denied');
  await assert.rejects(fs.stat(path.join(f.engineRoot, 'Engine/Plugins/UE427EditorBridge')), { code: 'ENOENT' });
  assert.deepEqual(JSON.parse(await fs.readFile(f.project, 'utf8')), original);

  // Explicit enableProject=true + reopenEditor=true succeeds after prepare.
  assert.equal((await invoke('deploy', 'ok', { enableProject: true, reopenEditor: true })).outcome, 'deployed');
  assert.equal(f.counters.reopens, 1);
  assert.equal(f.counters.builds, 1);
  assert.equal(JSON.parse(await fs.readFile(f.project, 'utf8')).Plugins.find(p => p.Name === 'UE427EditorBridge').Enabled, true);
});

test('accepts Windows 8.3 short-name aliases while rejecting same-parent junctions', { skip: process.platform !== 'win32' }, async t => {
  const f = await fixture(t);
  const longDir = path.join(f.root, 'LongEngineDirectory');
  await fs.cp(f.engineRoot, longDir, { recursive: true });
  const shortDir = execFileSync('cmd.exe', ['/c', `for %I in ("${longDir}") do @echo %~sI`], { encoding: 'utf8', windowsHide: true, windowsVerbatimArguments: true }).trim();
  if (!shortDir || shortDir.toLowerCase() === longDir.toLowerCase() || !path.basename(shortDir).includes('~')) {
    t.skip('NTFS 8.3 short names are disabled on this volume');
    return;
  }

  const canonical = await assertNoPathLinks(shortDir, cursor => assert.fail(`Unexpected unsafe path: ${cursor}`));
  assert.equal(canonical.toLowerCase(), (await fs.realpath(longDir)).toLowerCase());

  const checked = await f.manage({ ...f.args, engineRoot: shortDir });
  assert.equal(checked.outcome, 'checked', checked.error);

  const fileInLong = path.join(longDir, 'Engine/Build/Build.version');
  const fileViaShort = path.join(shortDir, 'Engine/Build/Build.version');
  assert.equal((await localPath(fileViaShort, longDir)).toLowerCase(), (await fs.realpath(fileInLong)).toLowerCase());

  const shortCacheInsideEngine = await f.manage({ ...f.args, engineRoot: longDir, cacheRoot: path.join(shortDir, 'cache') });
  assert.equal(shortCacheInsideEngine.errorCode, 'unsafe_cache');

  const buildPlan = await runBuildTool({ action: 'plan', project: f.project, engineRoot: shortDir }, { findEditorPids: async () => [] });
  assert.equal(buildPlan.engineRoot.toLowerCase(), (await fs.realpath(longDir)).toLowerCase());

  const listing = await offlineIO(longDir).listDirectory(path.join(shortDir, 'Engine'), { rootPath: path.join(shortDir, 'Engine') });
  assert.ok(listing.entries.some(entry => entry.name === 'Build'));

  // Outside paths whose differing segment has no "~" must reject as outside workspace without probing external junctions.
  const shortRoot = execFileSync('cmd.exe', ['/c', `for %I in ("${f.root}") do @echo %~sI`], { encoding: 'utf8', windowsHide: true, windowsVerbatimArguments: true }).trim();
  const otherJunction = path.join(f.root, 'OtherLink');
  await fs.symlink(f.sourceRoot, otherJunction, 'junction');
  await assert.rejects(localPath(path.join(shortRoot, 'OtherLink', 'UE427EditorBridge.uplugin'), longDir), /outside/);

  // Screenshot validation accepts a short-path output_path under a canonicalized project.
  const longProjDir = path.join(f.root, 'LongProjectFolder');
  await fs.mkdir(path.join(longProjDir, 'Saved'), { recursive: true });
  await f.put(path.join(longProjDir, 'Test.uproject'), { EngineAssociation: '4.27' });
  const shortProjDir = execFileSync('cmd.exe', ['/c', `for %I in ("${longProjDir}") do @echo %~sI`], { encoding: 'utf8', windowsHide: true, windowsVerbatimArguments: true }).trim();
  const sent = [];
  const shot = await callTool('ue427_screenshot', {
    project: path.join(shortProjDir, 'Test.uproject'), session: 's',
    output_path: path.join(shortProjDir, 'Saved', 'shot.png'),
  }, {
    ipc: true,
    editorRequest(req) {
      sent.push(req);
      const report = req.operation === 'status'
        ? { status: 'ready', build_id: BUILD_ID, project: req.project, session: 's', capabilities: [...BASE_CAPABILITIES, ...Object.values(OPERATION_CAPABILITIES)] }
        : { status: 'ok', session: 's', project: req.project, request_id: 'r' };
      return { report, receiptPath: 'simulated.json', elapsedMs: 1 };
    },
  });
  assert.equal(shot.category, 'ok', shot.json);
  assert.equal(sent.at(-1).runtime.output_path.toLowerCase(), path.join(longProjDir, 'Saved', 'shot.png').toLowerCase());

  // A junction inside the same parent directory must still be refused even when its name contains "~".
  const sameParentLink = path.join(f.root, 'FAKE83~1');
  await fs.symlink(longDir, sameParentLink, 'junction');
  await assert.rejects(
    assertNoPathLinks(sameParentLink, cursor => { throw new Error(`refused:${cursor}`); }),
    /refused:/,
  );
  const blocked = await f.manage({ ...f.args, engineRoot: sameParentLink });
  assert.equal(blocked.errorCode, 'unsafe_path');
  await assert.rejects(localPath(path.join(sameParentLink, 'Engine/Build/Build.version'), f.root), /redirected/);
});

test('default bundled source passes runtime and disk build parity check', async t => {
  const f = await fixture(t);
  const manage = createBridgeManager({ registryEngine: async () => f.engineRoot, editors: async () => [] });
  const result = await manage(f.args);
  assert.equal(result.outcome, 'checked', result.error);
  assert.equal(result.expectedBuildId, BUILD_ID);
  assert.equal(result.nativeBuildId, BUILD_ID);
  assert.equal(typeof result.nativeVersion, 'string');
  assert.ok(BUILD_ID.includes(result.nativeVersion));
});

test('server_build_mismatch fails closed when running MCP BUILD_ID disagrees with on-disk native source', async t => {
  const f = await fixture(t);
  const descriptor = path.join(f.sourceRoot, 'UE427EditorBridge.uplugin');
  const contract = path.join(f.sourceRoot, 'Source', 'UE427EditorBridge', 'ViewContract.cpp');
  await f.put(descriptor, { Version: 18, VersionName: '0.12.3', Installed: true, EnabledByDefault: true });
  await f.put(contract, [
    'const TCHAR* const PluginVersionLiteral = TEXT("0.12.3");',
    'const TCHAR* const BuildIdLiteral = TEXT("UE427EditorBridge-0.12.3-cpp-query-v1");',
  ].join('\n'));
  const staleExpected = 'UE427EditorBridge-0.12.2-cpp-query-v1';
  const staleManage = createBridgeManager({ ...f.ops, expectedBuildId: staleExpected });

  for (const action of ['check', 'prepare', 'deploy']) {
    const res = await staleManage({ ...f.args, action }, { approve: f.approve });
    assert.equal(res.outcome, 'failed');
    assert.equal(res.errorCode, 'server_build_mismatch');
    assert.equal(res.expectedBuildId, staleExpected);
    assert.equal(res.nativeBuildId, 'UE427EditorBridge-0.12.3-cpp-query-v1');
    assert.equal(res.nativeVersion, '0.12.3');
    assert.match(res.nextAction, /Restart or reconnect/i);
  }
  assert.equal(f.counters.builds, 0);
  assert.equal(f.counters.approvals.length, 0);

  const viaTool = await callTool('ue427_bridge', { action: 'check', project: f.project, cacheRoot: f.cacheRoot }, {
    root: f.root,
    manageBridge: staleManage,
  });
  assert.equal(viaTool.category, 'unavailable', viaTool.json);
  const parsed = JSON.parse(viaTool.json);
  assert.equal(parsed.code, 'server_build_mismatch');

  // .uplugin vs ViewContract.cpp version mismatch also fails closed.
  const currentManage = createBridgeManager({ ...f.ops, expectedBuildId: 'UE427EditorBridge-0.12.3-cpp-query-v1' });
  await f.put(descriptor, { Version: 18, VersionName: '0.12.4', Installed: true, EnabledByDefault: true });
  const versionDrift = await currentManage(f.args);
  assert.equal(versionDrift.outcome, 'failed');
  assert.equal(versionDrift.errorCode, 'server_build_mismatch');
  assert.equal(versionDrift.nativeVersion, '0.12.4');
  assert.equal(versionDrift.nativeBuildId, 'UE427EditorBridge-0.12.3-cpp-query-v1');

  // Missing ViewContract.cpp also fails closed.
  await f.put(descriptor, { Version: 18, VersionName: '0.12.3', Installed: true, EnabledByDefault: true });
  await fs.rm(contract);
  const missingContract = await currentManage(f.args);
  assert.equal(missingContract.outcome, 'failed');
  assert.equal(missingContract.errorCode, 'server_build_mismatch');
  assert.equal(missingContract.nativeBuildId, null);
});
