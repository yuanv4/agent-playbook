import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { mkdtemp, mkdir, writeFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply, inject } from '../adapters/dsh/dsh.js';
import { ready, CAPABILITIES } from './support.mjs';

const installation = process.env.DSH_INSTALL_DIR;
const installed = { skip: !installation };
const forbidden = () => assert.fail('the real Editor and bridge deployment must not be called');

async function host({ cwd = process.cwd(), fs, approval = { request: forbidden }, dependencies } = {}) {
  const requireInstalled = createRequire(join(installation, 'package.json'));
  const load = name => import(pathToFileURL(requireInstalled.resolve(name)));
  const { Context, Service } = await load('@deepseek-ai/cordis');
  const { ToolsService, projectToolSchema, validateJsonSchemaValue } = await load('@deepseek-ai/dsh-tools');
  const { NativeToolRegistry, ToolStep } = await load('@deepseek-ai/dsh-tools/pipeline');
  const { SystemPrompt } = await load('@deepseek-ai/dsh-system-prompt');
  const { LocalFileSystem } = await load('@deepseek-ai/dsh-fs-local');
  const ctx = new Context();
  const directories = new Map();
  new SystemPrompt(ctx, {});
  const tools = new ToolsService(ctx);
  tools.setRoot(new NativeToolRegistry());
  ctx.provide('workingDirectory', { get: session => directories.get(session) ?? cwd });
  if (fs) ctx.provide('fs', fs);
  else new LocalFileSystem(ctx, { cwd, diffBasisMaxBytes: 1048576 });
  ctx.provide('permissionPresets', { current() { return undefined; } });
  if (approval) ctx.provide('approval', approval);
  let plugin;
  const mount = async () => {
    plugin = await ctx.plugin({ name: 'ue427-integration', inject, apply: scope => apply(scope, undefined,
      { editorRequest: forbidden, manageBridge: forbidden, ...dependencies }) });
    return plugin;
  };
  const prepare = async (agent, signal = new AbortController().signal) => {
    await ctx.waterfall('agent/pre-step', { agent, signal, messages: [], turn: 0, step: 0, modelSelection: {} }, async () => ({ kind: 'continue' }));
    return ToolStep.capture(tools, agent);
  };
  const execute = async (agent, toolStep, name, args, signal = new AbortController().signal) => {
    const batch = await tools.execute({ agent, toolStep, signal,
      calls: [{ type: 'tool_call', id: 'integration-call', name, arguments: JSON.stringify(args) }] });
    return batch.results[0].result;
  };
  return { ctx, tools, load, Service, directories, mount, prepare, execute, validateJsonSchemaValue,
    schemas: step => step.declarations.map(definition => projectToolSchema(definition, false)),
    unmount: () => plugin.dispose(),
    dispose: () => ctx.fiber.dispose(),
  };
}

test('installed DSH hides UE schemas outside projects, follows cd and unloads/reloads', installed, async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-ue-tool-admission-'));
  const state = await host({ cwd: root });
  try {
    const plain = join(root, 'plain');
    const ue = join(root, 'project');
    const nested = join(ue, 'Content', 'UI');
    await mkdir(plain);
    await mkdir(nested, { recursive: true });
    await writeFile(join(ue, 'Demo.uproject'), '{}');
    await state.mount();
    const agent = { session: {} };
    const other = { session: {} };
    state.directories.set(agent.session, plain);
    state.directories.set(other.session, ue);
    assert.deepEqual(state.schemas(await state.prepare(agent)), []);
    const shown = state.schemas(await state.prepare(other));
    assert.deepEqual(shown.map(s => s.name), ['ue427_search', 'ue427_read', 'ue427_inspect_runtime', 'ue427_edit', 'ue427_play', 'ue427_python', 'ue427_bridge', 'ue427_build']);
    assert.deepEqual(await state.tools.getAll().map(tool => tool.name), shown.map(tool => tool.name));
    assert.deepEqual(state.schemas(await state.prepare(agent)), []);
    state.directories.set(agent.session, nested);
    const previousStep = await state.prepare(agent);
    assert.deepEqual(state.schemas(previousStep), shown);
    state.directories.set(agent.session, plain);
    const hiddenStep = await state.prepare(agent);
    assert.deepEqual(state.schemas(hiddenStep), []);
    assert.equal(state.tools.get('ue427_edit', agent), undefined);
    const withdrawn = await state.execute(agent, previousStep, 'ue427_edit', {});
    assert.equal(withdrawn.isError, true);
    assert.equal(withdrawn.error.info?.code, 'UNKNOWN_TOOL', JSON.stringify(withdrawn));
    await state.unmount();
    assert.deepEqual(state.tools.getAll(other), []);
    assert.deepEqual(state.tools.getAll(), []);
    await state.mount();
    assert.deepEqual(state.schemas(await state.prepare(other)), shown);
  } finally {
    await state.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test('installed DSH keeps unrelated router tools and reports duplicate UE registrations', installed, async () => {
  const state = await host();
  try {
    state.tools.register({ name: 'role_router_list', description: 'fixture', parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: { schema: { type: 'object', properties: {}, additionalProperties: false }, render: () => [] }, execute: async () => ({}) });
    await state.mount();
    assert.deepEqual(state.tools.getAll({ session: {} }).map(tool => tool.name), ['role_router_list']);
    const duplicate = state.ctx.plugin({ inject, apply: scope => apply(scope) });
    await assert.rejects(async () => { await duplicate; }, error => error.code === 'INVALID_TOOL_COMPOSITION' && error.message.includes('ue427_search'));
    await duplicate.dispose();
  } finally { await state.dispose(); }
});

test('installed DSH accepts compact args, validates edits and retains approval through dispatch', installed, async () => {
  const approvals = [];
  const editorCalls = [];
  const state = await host({
    fs: { async resolve(path) { return path; },
      async listDir() { return [{ name: 'Fixture.uproject', type: 'file' }]; } },
    approval: { async request(value) { approvals.push(value); return 'allowed-once'; } },
    dependencies: { async editorRequest(request) {
      editorCalls.push(request);
      return { report: request.operation === 'status'
        ? ready({ capabilities: [...CAPABILITIES, 'blueprint_edit_v1', 'blueprint_batch_v4'] })
        : { status: 'ok' }, receiptPath: 'integration-receipt', elapsedMs: 0 };
    } },
  });
  try {
    await state.mount();
    const agent = { session: {} };
    const step = await state.prepare(agent);
    const args = { project: join(process.cwd(), 'Fixture.uproject'), asset: '/Game/Test', session: 's', action: 'batch',
      batch: { expectedDirty: false, operations: [{ opId: 'v1', op: 'add_variable', name: 'Health', type: { category: 'int', container: 'none' } }] } };
    const schema = state.schemas(step).find(value => value.name === 'ue427_edit').parameters;
    assert.deepEqual(state.validateJsonSchemaValue(schema, args), []);
    for (const content of ['data.structure', 'material.structure']) {
      const catalog = await state.execute(agent, step, 'ue427_read', { action: 'discover', content });
      assert.equal(catalog.value.contents[0].id, content);
      assert.equal(catalog.value.contents[0].mayLoad, true);
    }
    const discovered = await state.execute(agent, step, 'ue427_read', { action: 'discover', editAction: 'batch', op: 'add_variable' });
    assert.ok(discovered.value.operationSchema.required.includes('type'));
    const preview = await state.execute(agent, step, 'ue427_read', { action: 'validate_edit', edit: args });
    assert.equal(preview.value.published, false);
    assert.equal(preview.value.compileAfter, true);
    for (const malformed of [{ ...args, batch: { expectedDirty: 'bad', operations: [] } }, { ...args, save: true }]) {
      const result = await state.execute(agent, step, 'ue427_edit', malformed);
      assert.equal(result.isError, true);
      assert.match(result.content[0].text, /invalid|unsupported/i);
    }
    assert.equal(approvals.length, 0);
    assert.equal(editorCalls.length, 0);
    const result = await state.execute(agent, step, 'ue427_edit', args);
    assert.equal(result.isError, false, JSON.stringify(result));
    assert.equal(result.value.report.status, 'ok');
    assert.equal(approvals.length, 1);
    assert.deepEqual(editorCalls.map(request => request.operation), ['status', 'blueprint_batch']);
  } finally { await state.dispose(); }
});

test('installed DSH approval rejects edits before any publication or Editor call', installed, async () => {
  const root = await mkdtemp(join(tmpdir(), 'ue427-real-approval-'));
  const state = await host({ cwd: root, approval: null });
  try {
    const { SessionDataService, ArraySessionData } = await state.load('@deepseek-ai/dsh-session-data');
    const { checkSessionLog } = await state.load('@deepseek-ai/dsh-session');
    const { Session } = await state.load('@deepseek-ai/dsh-session-store');
    const { SessionProjectionRegistry } = await state.load('@deepseek-ai/dsh-session-projection');
    const { ApprovalService } = await state.load('@deepseek-ai/dsh-user-approval');
    const data = new SessionDataService(state.ctx);
    new SessionProjectionRegistry(state.ctx);
    const approval = new ApprovalService(state.ctx, { policy: 'never' });
    await approval[state.Service.init]();
    await writeFile(join(root, 'Fixture.uproject'), '{}');
    await state.mount();
    const session = Session.fromData(new ArraySessionData(checkSessionLog('ue427-isolated-real-tool-rejection', undefined, [], undefined, 'snapshot'), data), { mode: 'create' });
    session.append('turn/start', {});
    const agent = { session };
    const step = await state.prepare(agent);
    const common = { project: join(root, 'Fixture.uproject'), asset: '/Game/Test', session: 's' };
    const cases = [
      ['ue427_edit', { ...common, action: 'batch', batch: { expectedDirty: false, operations: [{ opId: 'v', op: 'add_variable', name: 'Health', type: { category: 'int', container: 'none' } }] } }],
      ['ue427_play', { project: common.project, session: common.session, action: 'pie_start' }],
      ['ue427_python', { project: common.project, session: common.session, code: '1+1' }],
      ['ue427_search', { ...common, action: 'graph', graph: { name: 'EventGraph' } }],
    ];
    for (const [name, args] of cases) {
      const before = (await session.readEvents()).filter(event => event.type.startsWith('approval/')).length;
      const result = await state.execute(agent, step, name, args);
      assert.equal(result.isError, true);
      assert.match(result.content[0].text, /rejected/);
      const events = (await session.readEvents()).filter(event => event.type.startsWith('approval/')).slice(before);
      assert.deepEqual(events.map(event => event.type), ['approval/asked', 'approval/decided']);
      assert.equal(events[1].data.outcome, 'rejected');
      assert.deepEqual(await readdir(root), ['Fixture.uproject']);
    }
  } finally { await state.dispose(); await rm(root, { recursive: true, force: true, maxRetries: 3 }); }
});

test('installed DSH cancellation and unload cannot restore tools after a pending scan', installed, async () => {
  let release;
  let started;
  let observedSignal;
  let scanning;
  const state = await host({ fs: {
    async resolve(path) { return path; },
    async listDir(_path, signal) {
      observedSignal = signal;
      started();
      return new Promise(resolve => { release = resolve; });
    },
  } });
  const begin = () => { scanning = new Promise(resolve => { started = resolve; }); };
  try {
    await state.mount();
    const agent = { session: {} };
    const cancelled = new AbortController();
    cancelled.abort(new Error('cancelled before activation'));
    await assert.rejects(state.prepare(agent, cancelled.signal), /cancelled before activation/);
    const controller = new AbortController();
    begin();
    const pending = state.prepare(agent, controller.signal);
    const rejected = assert.rejects(pending, { name: 'AbortError' });
    await scanning;
    controller.abort();
    release([{ name: 'Cancelled.uproject', type: 'file' }]);
    await rejected;
    assert.deepEqual(state.tools.getAll(agent), []);
    begin();
    const late = state.prepare(agent);
    const unloaded = assert.rejects(late, { name: 'AbortError' });
    await scanning;
    const aborted = new Promise(resolve => observedSignal.addEventListener('abort', resolve, { once: true }));
    const disposing = state.unmount();
    await aborted;
    assert.equal(observedSignal.aborted, true);
    release([{ name: 'Late.uproject', type: 'file' }]);
    await Promise.all([disposing, unloaded]);
    assert.deepEqual(state.tools.getAll(agent), []);
    assert.deepEqual(state.tools.getAll(), []);
  } finally {
    release?.([]);
    await state.dispose();
  }
});
