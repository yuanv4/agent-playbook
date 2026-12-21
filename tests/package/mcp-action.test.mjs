import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ACTION_VERSION, BUILD_ID } from '../../tools/ue427/src/contract/wire.mjs';
import { buildRoot } from '../fixtures/build-paths.mjs';
import { installTransport } from '../fixtures/support-v2-transport.mjs';

const sdk = createRequire(new URL('../../tools/ue427/mcp/package.json', import.meta.url));
const { Client } = sdk('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = sdk('@modelcontextprotocol/sdk/client/stdio.js');
const { ElicitRequestSchema } = sdk('@modelcontextprotocol/sdk/types.js');
const digest = data => createHash('sha256').update(data).digest('hex');

test('packaged native actions reuse only code across hosts and require distinct execution decisions', async t => {
  const cwd = realpathSync.native(mkdtempSync(join(tmpdir(), 'ue427-action-')));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const session = randomUUID().toUpperCase();
  const project = join(cwd, 'Example.uproject');
  const slot = 'write.note';
  const path = join(cwd, 'test.dll');
  const actionCandidate = join(cwd, 'action-candidate.json');
  const sha256 = digest('image');
  writeFileSync(project, '{}');
  writeFileSync(path, 'image');
  writeFileSync(actionCandidate, JSON.stringify({ version: ACTION_VERSION, slot, bridge: BUILD_ID, status: 'compiled',
    engineVersion: '4.27.2', engineBuildId: 'engine', toolchain: 'tests', machine: 'x64', delayImports: false,
    entry: 'UE427ActionRun', imports: ['UE4Editor-Core.dll'], path, sourceSha256: digest('source'), codeSha256: digest('code'), sha256 }));
  const root = join(cwd, 'Saved/UE427EditorBridge/Actions', session);
  const approvals = join(cwd, 'UE427EditorBridge/ActionApprovals', session);
  const trust = { version: ACTION_VERSION, root, epoch: 'c'.repeat(32), pins: {},
    engine: '4.27.2-0+Branch|Build', engineBuildId: 'engine' };
  const plugin = 'D:/UE/Engine/Plugins/UE427EditorBridge';
  const dll = plugin + '/Binaries/Win64/UE4Editor-UE427EditorBridge.dll';
  const calls = [];
  await installTransport(t, project, session, req => {
    if (req.operation === 'status') return { status: 'ready', build_id: BUILD_ID,
      capabilities: ['native_action_v1', 'runtime_identity_v1'], action_trust: trust,
      runtime_identity: { plugin_root: plugin, module_path: dll, module_manager_path: dll, unavailable: [] } };
    const grant = JSON.parse(readFileSync(join(approvals, req.request_id + '.json')));
    calls.push({ req, grant });
    trust.pins[slot] = req.manifest;
    return { status: 'ok', build_id: BUILD_ID, operation: 'native_action', slot, manifest: req.manifest,
      sha256, capabilities: ['native_action_v1'], possibly_modified: true, result: { status: 'ok' } };
  });
  for (const [name, allow, count] of [['first', true, 2], ['second', false, 1], ['third', true, 1]]) {
    const client = new Client({ name, version: '1' }, { capabilities: { elicitation: { form: {} } } });
    const prompts = [];
    client.setRequestHandler(ElicitRequestSchema, ({ params }) => {
      prompts.push(params.message);
      return { action: 'accept', content: { approve: allow } };
    });
    const transport = new StdioClientTransport({ command: process.execPath, cwd,
      args: [join(buildRoot, 'dist/mcp/bin/server.mjs')],
      env: { UE427_IPC: '1', LOCALAPPDATA: cwd, SystemRoot: process.env.SystemRoot } });
    try {
      await client.connect(transport);
      const res = await client.callTool({ name: 'ue427_edit', arguments: { project, session, slot, action: 'native',
        target: 'Saved/ActionNote.txt', params: { text: name }, ...(name === 'first' ? { actionCandidate } : {}) } });
      assert.equal(res.isError, !allow, res.content[0].text.slice(0, 1000));
      assert.equal(prompts.length, count);
      assert.ok(prompts.every(message => message.includes(sha256)));
      assert.ok(prompts.at(-1).includes('Saved/ActionNote.txt') && prompts.at(-1).includes(name));
      assert.deepEqual(readdirSync(approvals), []);
    } finally { await transport.close(); }
  }
  assert.equal(calls.length, 2);
  assert.notEqual(calls[0].req.request_id, calls[1].req.request_id);
  for (const { req, grant } of calls) {
    assert.equal(grant.requestId, req.request_id);
    assert.equal(grant.input, req.input);
    assert.equal(grant.manifest, digest(readFileSync(join(root, req.manifest + '.json'))));
  }
});
