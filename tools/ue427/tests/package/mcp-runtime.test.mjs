import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { EXPECTED_MCP_TOOL_ANNOTATIONS } from '../../dev/check-invariants.mjs';
import { verifyBuiltPluginRuntime } from '../../dev/verify-mcp-release.mjs';
import { BASE_CAPABILITIES, BUILD_ID, OPERATION_CAPABILITIES } from '../../src/contract/wire.mjs';
import { createBuiltPlugin } from '../fixtures/plugin-build.mjs';
import { installTransport } from '../fixtures/support-v2-transport.mjs';

const sdk = createRequire(new URL('../../package.json', import.meta.url));
const { Client } = sdk('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = sdk('@modelcontextprotocol/sdk/client/stdio.js');
const configPlugin = JSON.parse(readFileSync(new URL('../../../../config/plugin/plugin.json', import.meta.url), 'utf8'));

test('built plugin runtime passes isolated out-of-tree G3/G5 smoke and live simulated-Editor regressions', async t => {
  const { pluginRoot, ue427Root, serverEntry, version } = createBuiltPlugin(t);
  assert.equal(version, configPlugin.version);

  // G3 + G5: out-of-tree smoke (spaces/Chinese path, cleared NODE_PATH, --no-global-search-paths, zero node_modules).
  const smoke = await verifyBuiltPluginRuntime(pluginRoot, { expectedVersion: configPlugin.version });
  assert.equal(smoke.toolCount, 16);
  assert.equal(smoke.version, configPlugin.version);

  const cwd = realpathSync.native(mkdtempSync(join(tmpdir(), 'ue427 运行态-')));
  let transport;
  t.after(async () => {
    await transport?.close();
    rmSync(cwd, { recursive: true, force: true });
  });

  const env = {
    PATH: dirname(process.execPath),
    SystemRoot: process.env.SystemRoot,
    PATHEXT: '.EXE;.CMD',
    HOME: cwd,
    USERPROFILE: cwd,
    APPDATA: cwd,
    LOCALAPPDATA: cwd,
    TEMP: cwd,
    TMP: cwd,
    TMPDIR: cwd,
  };
  delete env.NODE_PATH;
  delete env.UE427_IPC;

  const filter = 'native/UE427EditorBridge/Config/FilterPlugin.ini';
  assert.deepEqual(readFileSync(join(ue427Root, filter)), readFileSync(new URL('../../' + filter, import.meta.url)));
  assert.ok(existsSync(join(ue427Root, 'scripts/platform/compact_apk.py')));
  assert.ok(existsSync(join(ue427Root, 'scripts/audio/soundwave.py')));

  const project = join(cwd, 'demo', 'Demo.uproject');
  mkdirSync(dirname(project));
  writeFileSync(project, '{}');
  const project2 = join(cwd, 'demo2', 'Demo2.uproject');
  mkdirSync(dirname(project2));
  writeFileSync(project2, '{}');
  const engineRoot = join(cwd, 'UE427Engine');
  mkdirSync(join(engineRoot, 'Engine', 'Build'), { recursive: true });
  writeFileSync(join(engineRoot, 'Engine', 'Build', 'Build.version'), JSON.stringify({ MajorVersion: 4, MinorVersion: 27, PatchVersion: 2 }));

  const operations = [];
  // Minimal valid 1x1 transparent PNG (67 bytes, >= 24 bytes wire minimum).
  const pngBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const capabilities = [...BASE_CAPABILITIES, OPERATION_CAPABILITIES.exec_python, OPERATION_CAPABILITIES.inspect_runtime];
  await installTransport(t, project, 'example', req => {
    operations.push(req.operation);
    if (req.operation === 'status') return { status: 'ready', build_id: BUILD_ID, capabilities };
    if (req.operation === 'inspect_runtime' && req.runtime?.action === 'screenshot') {
      writeFileSync(req.runtime.output_path, pngBytes);
      return {
        status: 'ok', build_id: BUILD_ID, capabilities,
        action: 'screenshot', compiled_by_request: false, loaded_by_request: false, pie_started_by_request: false,
        wrote_file: true, output_path: req.runtime.output_path, captured_target: 'editor', capture_source: 'slate_viewport',
        width: 1, height: 1, bytes: pngBytes.length, format: 'png',
      };
    }
    return {
      status: 'ok', build_id: BUILD_ID, capabilities, executed: true, succeeded: true,
      execution_mode: 'execute_statement', undo_group_used: true, command_result: '',
      log_output: [], log_output_truncated: false, sandboxed: false, undo_guarantees_full_rollback: false,
      may_have_external_or_disk_side_effects: true, timeout_does_not_prove_stopped: true,
    };
  });
  await installTransport(t, project2, 'example2', () => ({ status: 'ready', build_id: BUILD_ID, capabilities }));

  const client = new Client({ name: 'test', version: '1' }, { capabilities: {} });
  transport = new StdioClientTransport({
    command: process.execPath,
    args: [serverEntry],
    cwd,
    env: { ...env, UE427_ROOT: engineRoot, NODE_OPTIONS: '--no-global-search-paths' },
  });
  await client.connect(transport, { timeout: 10000 });
  assert.equal(client.getServerVersion()?.version, configPlugin.version);

  const { tools } = await client.listTools();
  assert.equal(new Set(tools.map(tool => tool.name)).size, 16);
  for (const tool of tools) {
    assert.deepEqual(tool.annotations, EXPECTED_MCP_TOOL_ANNOTATIONS[tool.name], `${tool.name} annotations mismatch`);
  }
  const bridge = tools.find(tool => tool.name === 'ue427_bridge');
  assert.equal(Object.hasOwn(bridge.inputSchema.properties, 'closeEditor'), false);
  for (const reqName of ['ue427_search', 'ue427_inspect_runtime', 'ue427_edit', 'ue427_play', 'ue427_python', 'ue427_bridge', 'ue427_lookup', 'ue427_load', 'ue427_screenshot', 'ue427_save', 'ue427_compile', 'ue427_bridge_maintain', 'ue427_native']) {
    const def = tools.find(tool => tool.name === reqName);
    assert.ok(def.inputSchema.required?.includes('project'), `${reqName} must require project in tools/list`);
  }
  const readDef = tools.find(tool => tool.name === 'ue427_read');
  assert.equal(readDef.inputSchema.properties.queryCandidate, undefined);
  assert.equal(readDef.inputSchema.properties.approve, undefined);
  assert.ok(!readDef.inputSchema.required?.includes('project'));
  const nativeDef = tools.find(tool => tool.name === 'ue427_native');
  assert.equal(nativeDef.inputSchema.properties.queryCandidate.type, 'string');
  const inspectRuntime = tools.find(tool => tool.name === 'ue427_inspect_runtime');
  assert.doesNotMatch(inspectRuntime.description, /\binline\b/i);

  const invoke = async (name, args, isError = false) => {
    const result = await client.callTool({ name, arguments: args });
    assert.equal(result.isError, isError, result.content[0].text);
    return JSON.parse(result.content[0].text);
  };
  const offline = await invoke('ue427_read', { action: 'discover' });
  assert.equal(offline.result.freshness, 'offline_catalog');
  const framesCsv = join(dirname(project), 'frames.csv');
  writeFileSync(framesCsv, 'FrameTime\n10\n30\n');
  const relativeCsv = await client.callTool({ name: 'ue427_performance', arguments: { action: 'summarize', csv: 'frames.csv', trimEdgeMs: 0 } });
  assert.equal(relativeCsv.isError, true);
  const summary = await invoke('ue427_performance', { action: 'summarize', csv: framesCsv, trimEdgeMs: 0 });
  assert.equal(summary.result.window.p95Ms, 30);
  const incomplete = await client.callTool({ name: 'ue427_performance', arguments: { csv: framesCsv } });
  assert.equal(incomplete.isError, true);
  assert.match(incomplete.content[0].text, /required property 'log'/);
  const schema = await invoke('ue427_read', { action: 'discover', editAction: 'batch', op: 'add_function' });
  assert.ok(schema.result.operationSchema.required.includes('name'));
  const edit = { action: 'batch', asset: '/Game/Test', project, session: 'example', batch: { expectedDirty: false, operations: [{ op: 'add_function', opId: 'f', name: 'Calculate' }] } };
  const preview = await invoke('ue427_read', { action: 'validate_edit', edit });
  assert.equal(preview.result.published, false);
  edit.batch.operations[0].typo = true;
  const refused = await client.callTool({ name: 'ue427_edit', arguments: edit });
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /Invalid batch/);
  edit.batch.operations[0] = { op: 'add_variable', opId: 'v', name: 'Scores', type: { category: 'int', container: 'map' } };
  const invalidMap = await client.callTool({ name: 'ue427_read', arguments: { action: 'validate_edit', edit } });
  assert.equal(invalidMap.isError, true);
  assert.match(invalidMap.content[0].text, /operations\/0\/type.*valueType/);
  assert.doesNotMatch(invalidMap.content[0].text, /expectedModule/);
  assert.deepEqual(operations, []);
  const invalid = await client.callTool({ name: 'ue427_read', arguments: { action: 'discover', ipc: true } });
  assert.equal(invalid.isError, true);
  const missingProject = await client.callTool({ name: 'ue427_bridge', arguments: { action: 'preflight' } });
  assert.equal(missingProject.isError, true);
  const live = await invoke('ue427_bridge', { action: 'preflight', project });
  assert.equal(live.result.report.session, 'example');
  assert.equal(live.result.report.runtimePreflight.expectedBuildId, BUILD_ID);
  const live2 = await invoke('ue427_bridge', { action: 'preflight', project: project2 });
  assert.equal(live2.result.report.session, 'example2');
  const engineCheck = await invoke('ue427_bridge', { action: 'check', project }, true);
  assert.equal(engineCheck.result.errorCode, 'invalid_engine');
  assert.match(engineCheck.result.error, /UE4Editor\.exe/);
  const missing = await invoke('ue427_native', { mode: 'query', project, content: 'widget.tree', target: '/Game/Test', session: 'example' }, true);
  assert.equal(missing.code, 'query_artifact_unavailable');
  assert.equal(missing.result.recovery.preparation.repositoryPreview, 'node tools/ue427/dev/prepare-query.mjs --recipe widget.tree');
  assert.equal(missing.result.recovery.preparation.queryHash, missing.result.error.diagnostic.queryHash);
  const python = { project, session: 'example', code: 'pass' };
  const approved = await invoke('ue427_python', python);
  assert.equal(approved.result.report.succeeded, true);
  const shotPathDefault = join(dirname(project), 'shot-default.png');
  const shotDefault = await client.callTool({ name: 'ue427_screenshot', arguments: { project, session: 'example', output_path: shotPathDefault } });
  assert.equal(shotDefault.isError, false, shotDefault.content[0].text);
  assert.equal(shotDefault.content.length, 1);
  assert.equal(shotDefault.content[0].type, 'text');
  const shotPathInline = join(dirname(project), 'shot-inline.png');
  const shotInline = await client.callTool({ name: 'ue427_screenshot', arguments: { project, session: 'example', output_path: shotPathInline, inlineImage: true } });
  assert.equal(shotInline.isError, false, shotInline.content[0].text);
  assert.equal(shotInline.content.length, 2);
  assert.equal(shotInline.content[1].type, 'image');
  assert.equal(shotInline.content[1].mimeType, 'image/png');
  assert.equal(shotInline.content[1].data, pngBytes.toString('base64'));
  assert.deepEqual(operations, ['status', 'status', 'exec_python', 'status', 'inspect_runtime', 'status', 'inspect_runtime']);
  await client.ping();

  // Startup rejects junction, file, UNC, and drive-less UE427_ROOT values.
  const engineJunction = join(cwd, 'UE427EngineLink');
  symlinkSync(engineRoot, engineJunction, 'junction');
  const engineFile = join(cwd, 'engine-file.txt');
  writeFileSync(engineFile, 'not a dir');
  const invalidRoots = [engineJunction, engineFile, ...(process.platform === 'win32' ? ['/UE427Engine', '\\\\server\\share\\UE427'] : [])];
  for (const badRoot of invalidRoots) {
    const errFile = join(cwd, 'startup-stderr.txt');
    const fd = openSync(errFile, 'w');
    let failed = false;
    try {
      execFileSync(process.execPath, [serverEntry], {
        cwd, env: { ...env, UE427_ROOT: badRoot, NODE_OPTIONS: '--no-global-search-paths' },
        timeout: 10_000, stdio: ['ignore', 'ignore', fd],
      });
    } catch (error) {
      failed = error.status !== 0;
    } finally { closeSync(fd); }
    assert.equal(failed, true, `expected startup failure for UE427_ROOT=${badRoot}`);
  }
});
