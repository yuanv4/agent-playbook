import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { apply, inject } from '../src/adapters/dsh.js';
import { BUILD_ID, CAPABILITIES, mountFixture as mount, tool, operationSchema, domainReport } from './support.mjs';

const capabilities = [...CAPABILITIES, 'niagara_inspect_v1', 'niagara_selective_v1'];

test('register tools with owned cleanup and render contracts', () => {
  assert.deepEqual(inject, ['tools', 'approval', 'permissionPresets', 'workingDirectory', 'fs']);
  const mounted = mount();
  assert.deepEqual(mounted.definitions.map((d) => d.name), ['ue427_search', 'ue427_read', 'ue427_inspect_runtime', 'ue427_edit', 'ue427_play', 'ue427_python', 'ue427_bridge', 'ue427_build']);
  assert.match(tool(mounted, 'ue427_bridge').description, /engine-wide shared/);
  assert.match(tool(mounted, 'ue427_bridge').description, /all projects/);
  for (const d of mounted.definitions.slice(0, -1)) {
    assert.equal(typeof d.execute, 'function');
    assert.equal(d.output.schema.type, 'object');
    const result = d.output.render({}, { report: { status: 'ok' }, receiptPath: 'test', elapsedMs: 1 });
    assert.equal(result[0].type, 'text');
    assert.doesNotThrow(() => JSON.parse(result[0].text));
  }
  mounted.disposers.reverse().forEach((fn) => fn());
  assert.equal(mounted.definitions.length, 0);
});
test('edit schema publishes individual graph link and widget child limits', async () => {
  const mounted = mount();
  for (const op of ['graph_connect', 'graph_disconnect']) {
    const schema = await operationSchema(mounted, op);
    for (const field of ['expected_a_links', 'expected_b_links']) {
      assert.equal(schema.properties[field].maxItems, 128);
    }
  }
  const widget = await operationSchema(mounted, 'widget_add');
  assert.equal(widget.properties.expected_children.maxItems, 10000);
});

test('bundled engine bridge is explicitly enabled by default', async () => {
  const descriptor = JSON.parse(await readFile(new URL('../native/UE427EditorBridge/UE427EditorBridge.uplugin', import.meta.url), 'utf8'));
  assert.equal(descriptor.EnabledByDefault, true);
});
test('maintenance verify requires approval before mailbox IO', async () => {
  for (const outcome of ['rejected', 'cancelled', 'unavailable']) {
    const mounted = mount(outcome);
    await assert.rejects(tool(mounted, 'ue427_bridge').execute({ project: 'C:/NoAccess/Test.uproject', action: 'verify' }, { agent: { id: 'test' }, signal: new AbortController().signal }), new RegExp(outcome));
    assert.equal(mounted.requests.length, 1);
  }
});
test('maintenance tool injects the bridge manager for check, prepare and deploy', async () => {
  const calls = [];
  const mounted = mount('allowed-once', {
    async manageBridge({ action, project, engineRoot, cacheRoot }, { approve }) {
      calls.push({ action, project, engineRoot, cacheRoot, approved: typeof approve === 'function' });
      const outcome = action === 'check' ? 'checked' : action === 'prepare' ? 'prepared' : 'deployed';
      return { outcome, installed: action === 'check' ? 'missing' : 'cache_verified', pluginEnabled: true, editorCount: 1, conflicts: [] };
    },
  });
  const maintenance = tool(mounted, 'ue427_bridge');
  for (const action of ['check', 'prepare', 'deploy']) {
    const result = await maintenance.execute({ project: 'C:/Test.uproject', action, engineRoot: 'C:/UE_4.27' }, { agent: { id: 'test' } });
    assert.equal(result.outcome, action === 'check' ? 'checked' : action === 'prepare' ? 'prepared' : 'deployed');
  }
  assert.deepEqual(calls.map((call) => call.action), ['check', 'prepare', 'deploy']);
  assert.ok(calls.every((call) => call.approved));
  assert.equal(calls[0].project, 'C:/Test.uproject');
  assert.equal(calls[0].engineRoot, 'C:/UE_4.27');
  assert.equal(mounted.requests.length, 0);
});
test('status tool approves once, performs one handshake, and returns the ready report', async () => {
  const calls = [];
  const mounted = mount('allowed-once', {
    async manageBridge({ action }) { calls.push(`manager:${action}`); return { outcome: 'checked', installed: 'current_unverified', pluginEnabled: true, editorCount: 1, conflicts: [] }; },
    async editorRequest(request) { calls.push(`editor:${request.operation}`); return { report: { status: 'ready', build_id: BUILD_ID, session: 'fresh', capabilities }, receiptPath: 'handshake', elapsedMs: 1 }; },
  });
  const result = await tool(mounted, 'ue427_bridge').execute({ project: 'C:/Test.uproject', action: 'status' }, { agent: { id: 'test' } });
  assert.equal(mounted.requests.length, 1);
  assert.equal(mounted.requests[0].toolName, 'ue427_editor_status');
  assert.match(mounted.requests[0].reason, /C:\/Test\.uproject/);
  assert.deepEqual(calls, ['manager:check', 'editor:status']);
  assert.equal(result.report.status, 'ready');
  assert.equal(result.receiptPath, 'handshake');
});
test('ordinary reads only check an unhealthy bridge after mailbox approval', async () => {
  const calls = [];
  const dependencies = { async manageBridge({ action }) {
    calls.push(action);
    assert.equal(action, 'check', 'read must not prepare or deploy');
    return { outcome: 'checked', installed: 'missing', pluginEnabled: false, editorCount: 0, conflicts: [] };
  }, async editorRequest() { throw Error('must not inspect'); } };
  const allowed = mount('allowed-once', dependencies);
  const result = await tool(allowed, 'ue427_read').execute({ project: 'C:/Test.uproject', target: '/Game/Test', content: 'blueprint' }, { agent: { id: 'test' } });
  assert.deepEqual(calls, ['check']);
  assert.equal(allowed.requests.length, 1);
  assert.equal(result.diagnostic.maintenance.reason, 'explicit_maintenance_required');
  calls.length = 0;
  const denied = mount('rejected', dependencies);
  assert.equal((await tool(denied, 'ue427_read').execute({ project: 'C:/Test.uproject', target: '/Game/Test', content: 'blueprint' }, { agent: { id: 'test' } })).error.code, 'approval_denied');
  assert.deepEqual(calls, []);
});
test('invalid content and legacy memberNames reject before mailbox approval', async () => {
  const mounted = mount('allowed-once', { async manageBridge() { throw Error('must not check'); } });
  const inspect = tool(mounted, 'ue427_read');
  assert.equal(inspect.parameters.properties.content.enum.includes('blueprint.functions'), true);
  assert.equal(inspect.parameters.properties.memberNames, undefined);
  for (const args of [
    { project: 'C:/Test.uproject', target: '/Game/Test', content: 'functions' },
    { project: 'C:/Test.uproject', target: '/Game/Test', content: 'blueprint', memberNames: ['Example'] },
  ]) await assert.rejects(inspect.execute(args, { agent: { id: 'test' } }), /arguments|content/i);
  assert.equal(mounted.requests.length, 0);
});

test('invalid original inspect arguments never reach automatic check', async () => {
  let checked = false;
  const mounted = mount('allowed-once', { async manageBridge() { checked = true; } });
  await assert.rejects(tool(mounted, 'ue427_read').execute({ project: 'C:/Test.uproject', target: '/Game/Test', content: 'blueprint', loadIfNeeded: 'yes' }, { agent: { id: 'test' } }), /arguments/i);
  assert.equal(checked, false);
});
for (const [content, operation] of [['blueprint', 'inspect'], ['niagara.structure', 'inspect_niagara']]) test(`${content} owns loading policy and binds its fresh session`, async () => {
  const calls = [];
  const mounted = mount('allowed-once', {
    async manageBridge() { return { outcome: 'checked', installed: 'cache_verified', pluginEnabled: true, editorCount: 1, conflicts: [] }; },
    async editorRequest(request) {
      calls.push(request);
      return { report: request.operation === 'status' ? { status: 'ready', build_id: BUILD_ID, capabilities, session: 'fresh' } : domainReport(request, 'fresh'), receiptPath: 'receipt', elapsedMs: 1 };
    },
  });
  const read = tool(mounted, 'ue427_read');
  assert.equal(read.parameters.properties.loadIfNeeded, undefined);
  assert.equal(read.parameters.additionalProperties, false);
  for (const value of [false, true]) await assert.rejects(read.execute({ project: 'C:/Test.uproject', target: '/Game/Test', content: 'blueprint', loadIfNeeded: value }, { agent: { id: 'test' } }), /arguments/i);
  assert.equal(mounted.requests.length, 0);
  await read.execute({ project: 'C:/Test.uproject', target: '/Game/Test', content }, { agent: { id: 'test' } });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].operation, 'query');
  assert.equal(calls[1].parameters.operation, operation);
  assert.equal(calls[1].parameters.loadIfNeeded, false);
  assert.equal(calls[1].session, 'fresh');
  assert.match(mounted.requests[0].reason, /Never load/);
  assert.doesNotMatch(mounted.requests[0].reason, /Blueprint path may load/);
});

test('data, material and Blueprint views are resident-only', async () => {
  for (const content of ['data.asset', 'material.graph', 'blueprint.defaults', 'blueprint']) {
    const calls = [];
    const mounted = mount('allowed-once', {
      async manageBridge() { return { outcome: 'checked', installed: 'cache_verified', pluginEnabled: true, editorCount: 1, conflicts: [] }; },
      async editorRequest(request) {
        calls.push(request);
        return { report: request.operation === 'status' ? { status: 'ready', build_id: BUILD_ID, capabilities: [...capabilities, 'data_assets_v1', 'material_inspect_v1', 'blueprint_defaults_v1'], session: 'fresh' } : domainReport(request, 'fresh'), receiptPath: 'receipt', elapsedMs: 1 };
      },
    });
    const inspect = tool(mounted, 'ue427_read');
    await assert.rejects(inspect.execute({ project: 'C:/Test.uproject', target: '/Game/Test', content, loadIfNeeded: true }, { agent: { id: 'test' } }), /arguments/i);
    assert.equal(calls.length, 0);
    await inspect.execute({ project: 'C:/Test.uproject', target: '/Game/Test', content }, { agent: { id: 'test' } });
    assert.equal(calls.at(-1).parameters.loadIfNeeded, false);
  }
});

test('read description and denied approval retain resident-only policy', async () => {
  const calls = [];
  const mounted = mount('rejected', { manageBridge() { calls.push('manager'); }, editorRequest() { calls.push('editor'); } });
  const read = tool(mounted, 'ue427_read');
  assert.match(read.description, /Fixed Blueprint structure reads can load the target and dependencies/);
  assert.match(read.description, /require load authorization even for resident assets/);
  assert.match(read.description, /Registry and StaticMesh live reads remain disabled/);
  for (const content of ['data.asset', 'material.graph', 'world.actors']) {
    const value = await read.execute({ project: 'C:/Test.uproject', target: '/Game/Test', content }, { agent: { id: 'test' } });
    assert.equal(value.error.code, 'approval_denied');
    assert.match(mounted.requests.at(-1).reason, /Never load, compile, save, prepare or deploy/);
  }
  assert.deepEqual(calls, []);
});

test('manual verify and ordinary status share baseline compatibility policy', async () => {
  for (const missing of [undefined, ...capabilities]) {
    const mounted = mount('allowed-once', {
      async editorRequest() { return { report: { status: 'ready', build_id: BUILD_ID, session: 'fresh', capabilities: capabilities.filter((c) => c !== missing) }, receiptPath: 'receipt' }; },
    });
    const result = await tool(mounted, 'ue427_bridge').execute({ project: 'C:/Test.uproject', action: 'verify' }, { agent: { id: 'test' } });
    assert.equal(result.status, 'live_verified');
  }
});

test('maintenance requires initiating agent', async () => {
  const mounted = mount();
  await assert.rejects(tool(mounted, 'ue427_bridge').execute({ project: 'C:/NoAccess/Test.uproject' }, {}), /initiating/);
});
test('no initiating agent fails closed', async () => {
  const mounted = mount();
  await assert.rejects(tool(mounted, 'ue427_bridge').execute({ project: 'C:/NoAccess/Test.uproject', action: 'status' }, { signal: new AbortController().signal }), /initiating/);
  assert.equal(mounted.requests.length, 0);
});
for (const outcome of ['rejected', 'cancelled', 'unavailable']) {
  test(`approval ${outcome} prevents mailbox IO`, async () => {
    const mounted = mount(outcome);
    const signal = new AbortController().signal;
    const value = await tool(mounted, 'ue427_read').execute({ project: 'C:/NoAccess/Test.uproject', target: '/Game/Test', content: 'blueprint' }, { agent: { id: 'test' }, callId: 'test-call', signal });
    assert.equal(value.error.code, 'approval_denied');
    assert.match(value.error.message, new RegExp(outcome));
    assert.equal(mounted.requests.length, 1);
    assert.equal(mounted.requests[0].signal, signal);
  });
}
