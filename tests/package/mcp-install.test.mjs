import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { buildRoot } from '../fixtures/build-paths.mjs';
import { createRequire } from 'node:module';
import { BASE_CAPABILITIES, BUILD_ID, OPERATION_CAPABILITIES } from '../../tools/ue427/src/contract/wire.mjs';
import { installTransport } from '../fixtures/support-v2-transport.mjs';

const archive = join(buildRoot, 'dist/mcp');
const manifest = JSON.parse(readFileSync(join(archive, 'package.json'), 'utf8'));
const sdk = createRequire(new URL('../../tools/ue427/mcp/package.json', import.meta.url));
const { Client } = sdk('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = sdk('@modelcontextprotocol/sdk/client/stdio.js');
const { ElicitRequestSchema } = sdk('@modelcontextprotocol/sdk/types.js');

test('the standalone MCP archive serves tools over stdio offline and against a simulated Editor without host dependencies', async t => {
  const npmCli = process.env.npm_execpath;
  assert.ok(npmCli, 'Run this check with npm run test:pack');
  const cwd = realpathSync.native(mkdtempSync(join(tmpdir(), 'ue427 安装-')));
  let transport;
  t.after(async () => {
    await transport?.close();
    rmSync(cwd, { recursive: true, force: true });
  });
  writeFileSync(join(cwd, 'package.json'), '{"private":true}');
  const env = {
    PATH: dirname(process.execPath), SystemRoot: process.env.SystemRoot, PATHEXT: '.EXE;.CMD',
    HOME: cwd, USERPROFILE: cwd, APPDATA: cwd, LOCALAPPDATA: cwd, TEMP: cwd, TMP: cwd, TMPDIR: cwd,
  };

  // File-backed stdout also works when the Windows sandbox disallows child process pipes.
  function run(file, args, childEnv) {
    const stdout = join(cwd, 'stdout');
    const fd = openSync(stdout, 'w');
    try {
      execFileSync(file, args, { cwd, env: childEnv, timeout: 60_000, stdio: ['ignore', fd, 'inherit'] });
    } finally { closeSync(fd); }
    return readFileSync(stdout, 'utf8').trim();
  }

  const npm = (...args) => run(process.execPath, [
    npmCli, ...args, '--offline', '--ignore-scripts', '--no-audit', '--no-fund', '--no-update-notifier',
    '--cache', join(cwd, 'cache'), '--userconfig', join(cwd, 'user.npmrc'), '--globalconfig', join(cwd, 'global.npmrc'),
  ], env);
  const [{ filename }] = JSON.parse(npm('pack', archive, '--json'));
  npm('install', `./${filename}`, '--no-save', '--no-package-lock');

  const modules = join(cwd, 'node_modules');
  const installed = join(modules, manifest.name);
  assert.deepEqual(readdirSync(modules).filter(name => !['.bin', '.package-lock.json'].includes(name)), [manifest.name]);
  assert.equal(existsSync(join(installed, 'node_modules')), false);

  const binShim = join(modules, '.bin', process.platform === 'win32' ? `${manifest.name}.cmd` : manifest.name);
  assert.ok(existsSync(binShim), `missing bin shim: ${binShim}`);

  const notices = readFileSync(join(installed, 'THIRD-PARTY-LICENSES.txt'), 'utf8');
  for (const author of ['Anthropic, PBC', 'Evgeny Poberezkin', 'Colin McDonnell']) assert.ok(notices.includes(author), author);
  assert.equal(existsSync(join(installed, 'skills')), false);
  assert.equal(existsSync(join(installed, 'adapters')), false);
  assert.ok(existsSync(join(installed, 'native/UE427EditorBridge/UE427EditorBridge.uplugin')));
  const filter = 'native/UE427EditorBridge/Config/FilterPlugin.ini';
  assert.deepEqual(readFileSync(join(installed, filter)), readFileSync(new URL('../../tools/ue427/' + filter, import.meta.url)));
  assert.ok(existsSync(join(installed, 'scripts/platform/compact_apk.py')));
  assert.ok(existsSync(join(installed, 'scripts/audio/soundwave.py')));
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
  const capabilities = [...BASE_CAPABILITIES, OPERATION_CAPABILITIES.exec_python];
  await installTransport(t, project, 'example', req => {
    operations.push(req.operation);
    if (req.operation === 'status') return { status: 'ready', build_id: BUILD_ID, capabilities };
    return {
      status: 'ok', build_id: BUILD_ID, capabilities, executed: true, succeeded: true,
      execution_mode: 'execute_statement', undo_group_used: true, command_result: '',
      log_output: [], log_output_truncated: false, sandboxed: false, undo_guarantees_full_rollback: false,
      may_have_external_or_disk_side_effects: true, timeout_does_not_prove_stopped: true,
    };
  });
  await installTransport(t, project2, 'example2', () => ({ status: 'ready', build_id: BUILD_ID, capabilities }));

  const client = new Client({ name: 'test', version: '1' }, { capabilities: { elicitation: { form: {} } } });
  const prompts = [];
  const cancel = new AbortController();
  const decisions = [
    { action: 'decline' },
    { action: 'accept', content: { approve: false } },
    { action: 'accept', content: { approve: true } },
  ];
  client.setRequestHandler(ElicitRequestSchema, ({ params }) => {
    const decision = decisions[prompts.length];
    prompts.push(params.message);
    if (decision) return decision;
    cancel.abort(new Error('cancel pending confirmation'));
    return { action: 'decline' };
  });
  transport = new StdioClientTransport({ command: process.execPath, args: [join(installed, manifest.main)], cwd,
    env: { ...env, UE427_ROOT: engineRoot, UE427_IPC: '1', NODE_OPTIONS: '--no-global-search-paths' } });
  await client.connect(transport, { timeout: 10000 });
  const { tools } = await client.listTools();
  assert.equal(new Set(tools.map(tool => tool.name)).size, 10);
  const bridge = tools.find(tool => tool.name === 'ue427_bridge');
  assert.equal(Object.hasOwn(bridge.inputSchema.properties, 'closeEditor'), false);
  for (const reqName of ['ue427_search', 'ue427_inspect_runtime', 'ue427_edit', 'ue427_play', 'ue427_python', 'ue427_bridge', 'ue427_lookup']) {
    const def = tools.find(tool => tool.name === reqName);
    assert.ok(def.inputSchema.required?.includes('project'), `${reqName} must require project in tools/list`);
  }
  const readDef = tools.find(tool => tool.name === 'ue427_read');
  assert.equal(readDef.inputSchema.properties.queryCandidate.type, 'string');
  assert.equal(readDef.inputSchema.properties.approve, undefined);
  assert.ok(!readDef.inputSchema.required?.includes('project'));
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
  assert.deepEqual(prompts, []);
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
  const missing = await invoke('ue427_read', { project, content: 'widget.tree', target: '/Game/Test', session: 'example' }, true);
  assert.equal(missing.code, 'query_artifact_unavailable');
  assert.equal(missing.result.recovery.preparation.repositoryPreview, 'npm run prepare:query -- --recipe widget.tree');
  assert.equal(missing.result.recovery.preparation.queryHash, missing.result.error.diagnostic.queryHash);
  const python = { project, session: 'example', code: 'pass' };
  const denied = await invoke('ue427_python', { ...python, session: 'example\u0085session', code: 'pass # \u202e' }, true);
  assert.equal(denied.error.code, 'approval_denied');
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /python.execute/);
  assert.match(prompts[0], /\\u202e/i);
  assert.match(prompts[0], /\\u0085/i);
  assert.doesNotMatch(prompts[0], /[\u202e\u0085]/u);
  assert.deepEqual(operations, ['status']);

  const unchecked = await invoke('ue427_python', python, true);
  assert.equal(unchecked.error.code, 'approval_denied');
  assert.equal(prompts.length, 2);
  assert.deepEqual(operations, ['status']);

  const approved = await invoke('ue427_python', python);
  assert.equal(approved.result.report.succeeded, true);
  assert.equal(prompts.length, 3);
  assert.deepEqual(operations, ['status', 'status', 'exec_python']);

  await assert.rejects(client.callTool({ name: 'ue427_python', arguments: python },
    undefined, { signal: cancel.signal }), /cancel pending confirmation/);
  assert.equal(prompts.length, 4);
  await client.ping();
  assert.deepEqual(operations, ['status', 'status', 'exec_python']);

  // Installed bin shim also starts cleanly when UE427_ROOT is omitted.
  const noRootErrors = [];
  const noRootClient = new Client({ name: 'no-root', version: '1' });
  noRootClient.onerror = error => noRootErrors.push(error);
  const noRootTransport = new StdioClientTransport({ command: binShim, args: [], cwd,
    env: { ...env, NODE_OPTIONS: '--no-global-search-paths' } });
  try {
    await noRootClient.connect(noRootTransport, { timeout: 10000 });
    const noRootOffline = await noRootClient.callTool({ name: 'ue427_read', arguments: { action: 'discover' } });
    assert.equal(noRootOffline.isError, false);
    assert.equal(JSON.parse(noRootOffline.content[0].text).result.freshness, 'offline_catalog');
    assert.deepEqual(noRootErrors, []);
  } finally {
    await noRootTransport.close();
  }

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
      execFileSync(process.execPath, [join(installed, manifest.main)], {
        cwd, env: { ...env, UE427_ROOT: badRoot, NODE_OPTIONS: '--no-global-search-paths' },
        timeout: 10_000, stdio: ['ignore', 'ignore', fd],
      });
    } catch (error) {
      failed = error.status !== 0;
    } finally { closeSync(fd); }
    assert.equal(failed, true, `expected startup failure for UE427_ROOT=${badRoot}`);
  }
});
