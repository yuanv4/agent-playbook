import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';
import { BASE_CAPABILITIES, BUILD_ID, OPERATION_CAPABILITIES } from '../../src/contract/wire.mjs';
import { toolDefinitions, callTool } from '../../mcp/ue427/run.mjs';

const sdk = createRequire(new URL('../../package.json', import.meta.url));
const { Client } = sdk('@modelcontextprotocol/sdk/client/index.js');
const { Server } = sdk('@modelcontextprotocol/sdk/server/index.js');
const { InMemoryTransport } = sdk('@modelcontextprotocol/sdk/inMemory.js');
const { CallToolRequestSchema, ListToolsRequestSchema } = sdk('@modelcontextprotocol/sdk/types.js');

test('all 16 MCP tools advertise explicit 4-field annotations to clients without elicitation support', async t => {
  const client = new Client({ name: 'no-elicitation-host', version: '1' }, { capabilities: {} });
  const server = new Server({ name: 'ue427-test', version: '1' }, { capabilities: { tools: {} } });
  t.after(async () => { await client.close(); await server.close(); });
  const tools = toolDefinitions.map(({ name, description, parameters, annotations }) => ({ name, description, inputSchema: parameters, annotations }));
  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const { json, category } = await callTool(params.name, params.arguments ?? {}, { ipc: false });
    return { content: [{ type: 'text', text: json }], isError: category !== 'ok' };
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const listed = await client.listTools();
  assert.equal(listed.tools.length, 16);
  const readOnly = new Set([
    'ue427_read', 'ue427_search', 'ue427_inspect_runtime', 'ue427_bridge', 'ue427_build', 'ue427_lookup', 'ue427_performance',
  ]);
  const nonDestructiveSideEffect = new Set(['ue427_load']);
  for (const tool of listed.tools) {
    assert.ok(tool.annotations, `${tool.name} missing annotations`);
    for (const key of ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint']) {
      assert.equal(typeof tool.annotations[key], 'boolean', `${tool.name}.${key}`);
    }
    assert.equal(tool.annotations.readOnlyHint, readOnly.has(tool.name), tool.name);
    const expectedDestructive = !readOnly.has(tool.name) && !nonDestructiveSideEffect.has(tool.name);
    assert.equal(tool.annotations.destructiveHint, expectedDestructive, tool.name);
  }
  const disc = await client.callTool({ name: 'ue427_read', arguments: { action: 'discover' } });
  assert.equal(disc.isError, false);
});

test('non-elicitation client is gated by IPC and executes side-effect tools end-to-end when IPC is enabled', async t => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'ue427-no-elicit-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const project = join(dir, 'Demo.uproject').replaceAll('\\', '/');
  writeFileSync(project, '{}');
  const pluginRoot = 'C:/Test/Plugins/UE427EditorBridge';
  const dll = pluginRoot + '/Binaries/Win64/UE4Editor-UE427EditorBridge.dll';
  const ready = {
    status: 'ready',
    build_id: BUILD_ID,
    project,
    session: 's',
    capabilities: [...BASE_CAPABILITIES, 'runtime_identity_v1', ...Object.values(OPERATION_CAPABILITIES)],
    runtime_identity: { unavailable: [], module_path: dll, module_manager_path: dll, plugin_root: pluginRoot },
  };
  let ipc = false;
  const operations = [];
  const client = new Client({ name: 'no-elicitation-host', version: '1' }, { capabilities: {} });
  const server = new Server({ name: 'ue427-test', version: '1' }, { capabilities: { tools: {} } });
  t.after(async () => { await client.close(); await server.close(); });
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const { json, category } = await callTool(params.name, params.arguments ?? {}, {
      ipc,
      editorRequest(req) {
        operations.push(req.operation);
        const report = req.operation === 'status' ? ready : { status: 'ok', session: 's', project, request_id: 'r' };
        return { report, receiptPath: 'simulated.json', elapsedMs: 1 };
      },
    });
    return { content: [{ type: 'text', text: json }], isError: category !== 'ok' };
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  // Without IPC, every side-effect tool returns approval_denied cleanly without requesting elicitation.
  for (const [name, arguments_] of [
    ['ue427_python', { project, session: 's', code: 'pass' }],
    ['ue427_load', { project, session: 's', content: 'blueprint.structure', target: '/Game/BP' }],
    ['ue427_save', { project, session: 's', packages: ['/Game/BP'] }],
    ['ue427_native', { mode: 'query', project, session: 's', target: '/Game/BP' }],
  ]) {
    const res = await client.callTool({ name, arguments: arguments_ });
    assert.equal(res.isError, true);
    assert.equal(JSON.parse(res.content[0].text).error.code, 'approval_denied');
  }
  assert.deepEqual(operations, []);

  // With IPC enabled, a client without elicitation executes load (asset alias), save, and python cleanly.
  ipc = true;
  for (const [name, arguments_, op] of [
    ['ue427_load', { project, session: 's', content: 'blueprint.structure', asset: '/Game/BP' }, 'read_blueprint_structure'],
    ['ue427_save', { project, session: 's', packages: ['/Game/BP'] }, 'save_packages'],
    ['ue427_python', { project, session: 's', code: 'pass' }, 'exec_python'],
  ]) {
    operations.length = 0;
    const res = await client.callTool({ name, arguments: arguments_ });
    assert.equal(res.isError, false, res.content[0].text);
    assert.deepEqual(operations, ['status', op]);
  }
});
