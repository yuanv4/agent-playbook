import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { BUILD_ID, CAPABILITIES, mountFixture as mount, tool, domainReport } from '../fixtures/support.mjs';

const project = resolve('SnapshotFixture.uproject');
const context = { agent: { id: 'test' } };

// This is a controlled client and simulated approval, not a live host or Editor.
test('inspect sends the original arguments after asynchronous approval', async () => {
  let approve;
  let approvalStarted;
  const started = new Promise((resolve) => { approvalStarted = resolve; });
  const decision = new Promise((resolve) => { approve = resolve; });
  const sent = [];
  const mounted = mount(() => { approvalStarted(); return decision; }, {
    async manageBridge() {
      return { outcome: 'checked', installed: 'cache_verified', pluginEnabled: true, editorCount: 1, conflicts: [] };
    },
    async editorRequest(request) {
      sent.push(request);
      return { report: request.operation === 'status' ? { status: 'ready', build_id: BUILD_ID, capabilities: [...CAPABILITIES, 'blueprint_defaults_v1'], session: 'fresh' } : domainReport(request, 'fresh'), receiptPath: 'controlled-receipt', elapsedMs: 1 };
    },
  });
  const names = ['Mass'];
  const args = { project, target: '/Game/Original', content: 'blueprint.defaults', fields: names };
  const pending = tool(mounted, 'ue427_read').execute(args, context);
  await started;
  assert.equal(sent.length, 0);
  args.project = resolve('Changed.uproject');
  args.target = '/Game/Changed';
  args.content = 'blueprint';
  names[0] = 'Changed';
  names.push('Late');
  args.fields = ['Replacement'];
  approve('allowed-once');
  const result = await pending;
  assert.equal(result.content, 'blueprint.defaults');
  assert.equal(sent.length, 2);
  assert.equal(sent[0].operation, 'status');
  assert.equal(sent[0].project, project);
  assert.equal(sent[1].operation, 'query');
  assert.equal(sent[1].parameters.operation, 'inspect');
  assert.equal(sent[1].project, project);
  assert.equal(sent[1].asset, '/Game/Original');
  assert.equal(sent[1].view, 'query');
  assert.equal(sent[1].parameters.view, 'defaults');
  assert.deepEqual(sent[1].parameters.propertyNames, ['Mass']);
  assert.equal(sent[1].session, 'fresh');
});

test('inspect rejects accessor arguments before approval without invoking them', async () => {
  for (const nested of [false, true, 'view']) {
    let getterCalls = 0;
    let clientCalls = 0;
    const mounted = mount('allowed-once', {
      async manageBridge() { clientCalls++; },
      async editorRequest() { clientCalls++; },
    });
    const args = { project, target: '/Game/Original', content: 'blueprint.defaults', fields: ['Mass'] };
    const target = nested === true ? args.fields : args;
    Object.defineProperty(target, nested === true ? '0' : nested === 'view' ? 'content' : 'target', {
      enumerable: true,
      get() { getterCalls++; args.target = '/Game/Changed'; return nested === true ? 'Mass' : nested === 'view' ? 'defaults' : '/Game/Original'; },
    });
    await assert.rejects(tool(mounted, 'ue427_read').execute(args, context), TypeError);
    assert.equal(getterCalls, 0);
    assert.equal(mounted.requests.length, 0);
    assert.equal(clientCalls, 0);
  }
});

test('static mesh is refused before approval, maintenance or mailbox', async () => {
  let clientCalls = 0;
  const mounted = mount('allowed-once', {
    async manageBridge() { clientCalls++; },
    async editorRequest() { clientCalls++; },
  });
  await assert.rejects(tool(mounted, 'ue427_read').execute({ project, target: '/Game/Original', content: 'static_mesh' }, context), /StaticMesh.*disabled/i);
  assert.equal(mounted.requests.length, 0);
  assert.equal(clientCalls, 0);
});

const id = '0123456789abcdef0123456789abcdef';
const pin = { node_guid: id, pin_name: 'Out', direction: 'output', id, category: 'exec', subcategory: '', subcategory_object: '', container: 0, is_reference: false, is_const: false };
const link = { node_guid: id, pin_id: id, pin_name: 'In', direction: 'input' };
const graphConnect = () => ({ op: 'graph_connect', expected_dirty: false, graph_path: '/Game/Test.Test:Graph', graph_guid: id, a: { ...pin }, b: { ...pin, pin_name: 'In', direction: 'input' }, expected_a_links: [{ ...link }], expected_b_links: [{ ...link, pin_name: 'Out', direction: 'output' }] });

test('edit sends original nested graph pins and links after simulated approval', async () => {
  let approve, approvalStarted;
  const started = new Promise(resolve => { approvalStarted = resolve; });
  const decision = new Promise(resolve => { approve = resolve; });
  const sent = [];
  const mounted = mount(() => { approvalStarted(); return decision; }, {
    async editorRequest(request) {
      sent.push(request);
      return { report: request.operation === 'status' ? { status: 'ready', build_id: BUILD_ID, capabilities: [...CAPABILITIES, 'blueprint_edit_v1'], session: 'session-A' } : { status: 'ok' }, receiptPath: 'controlled-receipt', elapsedMs: 1 };
    },
  });
  const operation = graphConnect();
  const original = structuredClone(operation);
  const args = { project, asset: '/Game/Test', session: 'session-A', operations: [operation] };
  const pending = tool(mounted, 'ue427_editor_edit').execute(args, context);
  await started;
  assert.equal(sent.length, 0);
  operation.a.pin_name = 'Changed';
  operation.b.direction = 'output';
  operation.expected_a_links[0].pin_name = 'Changed';
  operation.expected_b_links.push({ ...link });
  args.operations[0] = graphConnect();
  args.session = 'session-B';
  approve('allowed-once');
  assert.equal((await pending).report.status, 'ok');
  assert.deepEqual(sent.map(request => request.operation), ['status', 'edit_blueprint']);
  assert.equal(sent[0].session, 'session-A');
  assert.equal(sent[1].session, 'session-A');
  assert.deepEqual(sent[1].operations, [original]);
});

test('nested edit and discovery getters are rejected before approval without execution', async () => {
  for (const kind of ['pin', 'link', 'selector']) {
    let getterCalls = 0, clientCalls = 0;
    const mounted = mount('allowed-once', { async editorRequest() { clientCalls++; }, async manageBridge() { clientCalls++; } });
    const operation = graphConnect();
    const args = kind === 'selector'
      ? { project, target: '/Game/UI', content: 'registry', fields: ['First'] }
      : { project, asset: '/Game/Test', session: 'session-A', operations: [operation] };
    const target = kind === 'pin' ? operation.a : kind === 'link' ? operation.expected_a_links[0] : args.fields;
    const key = kind === 'selector' ? '0' : 'pin_name';
    Object.defineProperty(target, key, { enumerable: true, get() { getterCalls++; return 'First'; } });
    await assert.rejects(tool(mounted, kind === 'selector' ? 'ue427_read' : 'ue427_editor_edit').execute(args, context), TypeError);
    assert.equal(getterCalls, 0);
    assert.equal(mounted.requests.length, 0);
    assert.equal(clientCalls, 0);
  }
});
