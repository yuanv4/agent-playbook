import { domainReport } from '../fixtures/support.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { summarize } from '../../tools/ue427/src/presentation.mjs';
import { createRequest } from '../../tools/ue427/src/request.mjs';
import { createAutoMaintenance } from '../../tools/ue427/src/auto-maintenance.js';
import { MAX_MODEL_BYTES } from '../../tools/ue427/src/contract/wire.mjs';
import {
  BUILD_ID, CAPABILITIES, makeReceipt, makeRequest, mountFixture as mount, parseWith, project, tool,
} from '../fixtures/support.mjs';

const expected = makeRequest({ operation: 'inspect_niagara', asset: '/Game/NS_Test', loadIfNeeded: true });
const good = {
  ...makeReceipt({ asset: '/Game/NS_Test', status: 'ok' }),
  asset_kind: 'niagara_system', report_version: 'ue427-niagara-report-v2',
  requested_sections: ['system', 'emitters', 'renderers'], requested_object_paths: [], unmatched_object_paths: [],
  build_id: BUILD_ID, capabilities: ['niagara_inspect_v1', 'niagara_selective_v1', 'load_if_needed_v1'],
  niagara: {}, view: 'full', complete_for_scope: true, scope: 'selected-authored-niagara-reflection-sections-and-reachable-objects', limitations: ['No simulation or compiled GPU data'],
  load_if_needed: true, was_loaded: true, loaded_by_request: false,
};
for (const kind of ['niagara_system', 'niagara_emitter', 'niagara_script']) test(`Niagara accepts ${kind}`, () => assert.equal(parseWith({ ...good, asset_kind: kind }, expected).asset_kind, kind));
for (const patch of [{ asset_kind: 'blueprint' }, { niagara: [] }, { niagara: null }, { report_version: 'ue427-editor-report-v2' }, { build_id: 'old' }, { capabilities: ['load_if_needed_v1'] }, { capabilities: ['niagara_inspect_v1'] }, { scope: '' }, { limitations: [] }, { limitations: 'none' }, { limitations: [3] }, { complete_for_scope: 'false' }, { view: 'functions' }, { asset: undefined }, { session: undefined }, { was_loaded: undefined }, { was_loaded: true, loaded_by_request: true }, { load_if_needed: false }]) test(`Niagara rejects invalid metadata ${JSON.stringify(patch)}`, () => assert.throws(() => parseWith({ ...good, ...patch }, expected)));
test('Niagara loaded-only still requires capabilities and full boolean metadata', () => {
  const loadedOnly = makeRequest({ operation: 'inspect_niagara', asset: '/Game/NS_Test', loadIfNeeded: false });
  const value = { ...good, load_if_needed: false };
  assert.doesNotThrow(() => parseWith(value, loadedOnly));
  delete value.loaded_by_request;
  assert.throws(() => parseWith(value, loadedOnly));
});
test('Niagara envelope and loading errors identify Niagara rather than its full view', () => {
  const loadedOnly = makeRequest({ operation: 'inspect_niagara', asset: '/Game/NS_Test', loadIfNeeded: false });
  const receipt = { ...good, load_if_needed: false };
  for (const patch of [{ build_id: 'old' }, { report_version: 'old' }, { capabilities: ['load_if_needed_v1'] }]) {
    assert.throws(() => parseWith({ ...receipt, ...patch }, loadedOnly), /Niagara receipt requires current native bridge/);
  }
  for (const patch of [{ view: 'functions' }, { static_mesh: {} }, { complete_for_scope: null }, { scope: '' }, { limitations: [] }]) {
    assert.throws(() => parseWith({ ...receipt, ...patch }, loadedOnly), /Niagara receipt kind, structure/);
  }
  assert.throws(() => parseWith({ ...receipt, was_loaded: undefined }, loadedOnly), /Niagara receipt requires boolean loading flags/);
});
test('Niagara preserves native errors without a build but rejects an advertised old build', () => {
  const error = { schema: good.schema, request_id: 'test', project, status: 'unsupported', error: 'not_niagara' };
  assert.equal(parseWith(error, expected).error, 'not_niagara');
  assert.equal(parseWith({ ...error, build_id: BUILD_ID }, expected).error, 'not_niagara');
  assert.throws(() => parseWith({ ...error, build_id: 'UE427EditorBridge-0.10.0-world-lifecycle-guard-v1' }, expected), /build mismatch/);
});
test('Niagara arguments reject Blueprint-only scopes and malformed loading', () => {
  for (const [view, names, load] of [['functions', undefined, true], ['full', ['Foo'], true], ['full', undefined, 'yes']]) assert.throws(() => makeRequest({ operation: 'inspect_niagara', asset: '/Game/A', view, memberNames: names, loadIfNeeded: load }));
});
test('Niagara bounded summary retains asset kind and limitations with explicit omission', () => {
  const text = summarize({ report: { ...good, niagara: { data: '界'.repeat(20000) } }, receiptPath: 'receipt.json', elapsedMs: 1 });
  const result = JSON.parse(text);
  assert.ok(Buffer.byteLength(text) <= MAX_MODEL_BYTES);
  assert.equal(result.asset_kind, 'niagara_system');
  assert.deepEqual(result.limitations, good.limitations);
  assert.equal(result.niagara.omitted, true);
  assert.equal(result.receiptPath, 'receipt.json');
});
const validateSelectors = (sections, objectPaths, operation = 'inspect_niagara') => createRequest({ project, operation, ...(operation === 'status' ? {} : { asset: '/Game/A' }), view: 'full', loadIfNeeded: true, sections, objectPaths });
test('Niagara selectors accept defaults, all sections, and uncapped exact object paths', () => {
  assert.doesNotThrow(() => validateSelectors());
  assert.doesNotThrow(() => validateSelectors(['system', 'emitters', 'renderers', 'scripts', 'graphs'], ['/Game/A.A:Emitter', '/Game/A.A:Script']));
  assert.doesNotThrow(() => validateSelectors(['graphs'], Array.from({ length: 129 }, (_, i) => `/Game/${'A'.repeat(129)}.Script${i}`)));
});
for (const sections of [null, 'graphs', [], ['unknown'], ['System'], ['system', 'system'], [1], new Array(1)]) {
  test(`Niagara rejects invalid sections ${JSON.stringify(sections)}`, () => assert.throws(() => validateSelectors(sections), /sections/));
}
for (const paths of [null, '/Game/A.A', [], ['Game/A.A'], ['/Game/A'], [' /Game/A.A'], ['/Game/A.A '], ['/Game/A.A\\\\Bad'], ['/Game/A.A\nBad'], ['/Game/A.A\u007f'], ['/Game/A.A\u0080'], [1], new Array(1), ['/Game/A.A', '/game/a.a']]) {
  test(`Niagara rejects invalid object paths ${JSON.stringify(paths)}`, () => assert.throws(() => validateSelectors(undefined, paths), /objectPaths/));
}
for (const operation of ['status', 'inspect']) test(`${operation} rejects Niagara selectors`, () => {
  assert.throws(() => validateSelectors(['system'], undefined, operation), new RegExp(operation));
  assert.throws(() => validateSelectors(undefined, ['/Game/A.A'], operation), new RegExp(operation));
});
test('Niagara accepts partial reports with exact selector echoes and unmatched subset', () => {
  const selectors = { sections: ['graphs', 'scripts'], objectPaths: ['/Game/A.A:Emitter', '/Game/A.A:Missing'] };
  const report = { ...good, complete_for_scope: false, requested_sections: selectors.sections, requested_object_paths: selectors.objectPaths, unmatched_object_paths: [selectors.objectPaths[1]] };
  const request = makeRequest({ operation: 'inspect_niagara', asset: '/Game/NS_Test', ...selectors });
  assert.equal(parseWith(report, request).complete_for_scope, false);
  assert.equal(parseWith({ ...good, complete_for_scope: false }, expected).complete_for_scope, false);
});
for (const patch of [{ requested_sections: undefined }, { requested_sections: [] }, { requested_sections: ['renderers', 'emitters', 'system'] }, { requested_object_paths: undefined }, { requested_object_paths: null }, { requested_object_paths: ['/Game/A.A'] }, { unmatched_object_paths: undefined }, { unmatched_object_paths: null }, { unmatched_object_paths: ['/Game/A.A'] }, { report_version: 'ue427-niagara-report-v1' }, { capabilities: ['niagara_inspect_v1', 'load_if_needed_v1'] }]) {
  test(`Niagara rejects missing or mismatched default echoes and legacy contract ${JSON.stringify(patch)}`, () => assert.throws(() => parseWith({ ...good, ...patch }, expected)));
}
test('Niagara explicit echoes reject changed order, casing, duplicates, and unknown unmatched paths', () => {
  const selectors = { sections: ['scripts', 'graphs'], objectPaths: ['/Game/A.A', '/Game/B.B'] };
  const request = makeRequest({ operation: 'inspect_niagara', asset: '/Game/NS_Test', ...selectors });
  const report = { ...good, requested_sections: selectors.sections, requested_object_paths: selectors.objectPaths };
  for (const patch of [{ requested_sections: ['graphs', 'scripts'] }, { requested_object_paths: ['/Game/B.B', '/Game/A.A'] }, { requested_object_paths: ['/game/a.a', '/Game/B.B'] }, { unmatched_object_paths: ['/Game/A.A', '/Game/A.A'] }, { unmatched_object_paths: ['/game/a.a'] }, { unmatched_object_paths: ['/Game/C.C'] }, { unmatched_object_paths: [null] }])
    assert.throws(() => parseWith({ ...report, ...patch }, request), /selector echo/);
});
const healthyCheck = { outcome: 'checked', status: 'checked', installed: 'current_unverified', pluginEnabled: true, editorCount: 1 };
const handshake = { report: { status: 'ready', session: 'fresh-session', build_id: BUILD_ID, capabilities: [...CAPABILITIES, 'niagara_inspect_v1', 'niagara_selective_v1'] }, receiptPath: 'r', elapsedMs: 0 };
test('Public invalid selectors reject before approval or asynchronous maintenance', async () => {
  let maintenance = 0, requests = 0;
  const mounted = mount('allowed-once', { manageBridge: async () => { maintenance++; return healthyCheck; }, editorRequest: async () => { requests++; return handshake; } });
  const niagara = tool(mounted, 'ue427_read');
  for (const invalid of [{ sections: [] }, { sections: ['graphs', 'graphs'] }, { sections: ['GRAPH'] }, { sections: null }, { objectPaths: [] }, { objectPaths: ['/Game/A'] }, { objectPaths: ['/Game/A.A', '/game/a.a'] }, { objectPaths: [null] }])
    await assert.rejects(niagara.execute({ project, target: '/Game/A', content: 'niagara.structure', selector: invalid }, { agent: { id: 'test' } }), /section|objectPaths/i);
  for (const name of ['ue427_read', 'ue427_bridge']) {
    const other = tool(mounted, name);
    for (const selectors of [{ sections: ['system'] }, { objectPaths: ['/Game/A.A'] }])
      await assert.rejects(other.execute({ project, ...(name === 'ue427_read' ? { target: '/Game/A', content: 'blueprint' } : {}), ...selectors }, { agent: { id: 'test' } }), /argument/i);
  }
  assert.equal(mounted.requests.length, 0);
  assert.deepEqual([maintenance, requests], [0, 0]);
});
test('Public selectors snapshot before approval and preserve appended API positions', async () => {
  const args = { project, target: '/Game/A', content: 'niagara.structure', selector: { sections: ['graphs', 'scripts'], objectPaths: ['/Game/A.A:Emitter'] } };
  const calls = [];
  const mounted = mount(async () => {
    args.selector.sections[0] = 'system'; args.selector.objectPaths.push('/Game/B.B');
    await Promise.resolve();
    args.selector.sections = ['renderers']; args.selector.objectPaths = ['/Game/C.C'];
    return 'allowed-once';
  }, { manageBridge: async () => healthyCheck, editorRequest: async (request) => { calls.push(request); return request.operation === 'status' ? handshake : { ...handshake, report: domainReport(request, 'fresh-session') }; } });
  await tool(mounted, 'ue427_read').execute(args, { agent: { id: 'test' } });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].operation, 'status');
  assert.equal(calls[1].operation, 'query');
  assert.equal(calls[1].parameters.operation, 'inspect_niagara');
  assert.equal(calls[1].asset, '/Game/A');
  assert.equal(calls[1].session, 'fresh-session');
  assert.deepEqual(calls[1].parameters.sections, ['graphs', 'scripts']);
  assert.deepEqual(calls[1].parameters.objectPaths, ['/Game/A.A:Emitter']);
});
test('Preflight selectors validate before IO and snapshot before yielding', async () => {
  const args = { project, asset: '/Game/A', sections: ['scripts'], objectPaths: ['/Game/A.A:Script'] };
  const calls = []; let checks = 0;
  const run = createAutoMaintenance({
    manageBridge: async () => {
      checks++; args.sections.push('graphs'); args.objectPaths[0] = '/Game/Changed.Changed';
      await Promise.resolve(); return healthyCheck;
    },
    editorRequest: async (request) => { calls.push(request); return handshake; },
  });
  for (const invalid of [{ sections: [] }, { objectPaths: [] }, { objectPaths: ['/Game/A.A', '/game/a.a'] }])
    assert.throws(() => makeRequest({ operation: 'inspect_niagara', asset: '/Game/A', ...invalid }));
  assert.equal(checks, 0); assert.equal(calls.length, 0);
  await run(makeRequest({ operation: 'inspect_niagara', ...args }));
  assert.equal(checks, 1); assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].sections, ['scripts']);
  assert.deepEqual(calls[1].objectPaths, ['/Game/A.A:Script']);
  assert.equal(calls[1].session, 'fresh-session');
});
test('Preflight does not inspect against old builds or missing selective capability', async () => {
  for (const live of [{ ...handshake.report, build_id: 'UE427EditorBridge-0.8.1-safety-v1' }, { ...handshake.report, capabilities: [...CAPABILITIES, 'niagara_inspect_v1'] }]) {
    const calls = [];
    const run = createAutoMaintenance({
      manageBridge: async ({ action }) => { calls.push(action); return action === 'check' ? healthyCheck : { outcome: 'prepared', status: 'prepared', editorCount: 1 }; },
      editorRequest: async (request) => { calls.push(request.operation); return { ...handshake, report: live }; },
    });
    const result = await run(makeRequest({ operation: 'inspect_niagara', asset: '/Game/A', sections: ['graphs'] }));
    assert.equal(result.report.maintenance.reason, 'explicit_maintenance_required');
    assert.deepEqual(calls, ['check', 'status']);
  }
});
test('Preflight requires Niagara capability only for Niagara; dispatch is session-bound', async () => {
  for (const operation of ['inspect', 'inspect_niagara']) for (const enabled of [true, false]) {
    const calls = [];
    const run = createAutoMaintenance({
      manageBridge: async ({ action }) => { calls.push(action); return action === 'check' ? healthyCheck : { outcome: 'prepared', status: 'prepared', editorCount: 1 }; },
      editorRequest: async (request) => {
        calls.push(request);
        return { report: { status: 'ready', session: 's', build_id: BUILD_ID, capabilities: [...CAPABILITIES, ...(enabled ? ['niagara_inspect_v1', 'niagara_selective_v1'] : [])] }, receiptPath: 'receipt', elapsedMs: 1 };
      },
    });
    const result = await run(makeRequest({ operation, asset: '/Game/A' }));
    if (operation === 'inspect_niagara' && !enabled) {
      assert.equal(result.report.maintenance.reason, 'explicit_maintenance_required');
      assert.deepEqual(calls.map(call => call.operation ?? call), ['check', 'status']);
    } else {
      assert.equal(calls[2].operation, operation);
      assert.equal(calls[2].session, 's');
    }
  }
});
test('Niagara tool exposes content selectors and routes independently', async () => {
  let last;
  const mounted = mount('allowed-once', {
    manageBridge: async () => healthyCheck,
    editorRequest: async (request) => {
      last = request;
      return { report: request.operation === 'status' ? { status: 'ready', session: 's', build_id: BUILD_ID, capabilities: [...CAPABILITIES, 'niagara_inspect_v1', 'niagara_selective_v1'] } : domainReport(request), receiptPath: 'r', elapsedMs: 0 };
    },
  });
  const niagara = tool(mounted, 'ue427_read');
  assert.ok(niagara.parameters.properties.content.enum.includes('niagara.structure'));
  assert.equal(niagara.parameters.properties.sections, undefined);
  assert.equal(niagara.parameters.properties.selector.type, 'object');
  await niagara.execute({ project, target: '/Game/A', content: 'niagara.structure' }, { agent: { id: 'test' } });
  assert.equal(last.operation, 'query');
  assert.equal(last.parameters.operation, 'inspect_niagara');
});
