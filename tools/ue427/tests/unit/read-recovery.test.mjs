import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createUE427Service, toolDefinitions } from '../../src/core/index.js';
import { readArguments, contents } from '../../src/reading/registry.mjs';
import { projectRead } from '../../src/reading/reader.mjs';
import { parseReceipt } from '../../src/protocol.mjs';
import { BASE_CAPABILITIES, BUILD_ID, contractFor } from '../../src/contract/wire.mjs';
import { dataAsset, dataTable, material, materialInstance, niagaraSystem } from '../fixtures/receipts.mjs';
import { prepareQuery, queryEnvelope } from '../fixtures/query-envelope.mjs';
const forbidden = () => { throw new Error('Unexpected live request, maintenance or authorization'); };
function reference(report, selection = {}) {
  return { receiptPath: path.resolve(`${report.request_id}.json`), project: report.project, asset: report.asset, session: report.session, build: report.build_id, requestId: report.request_id, operation: report.asset_kind?.startsWith('niagara_') ? 'inspect_niagara' : 'inspect', view: report.view, selection };
}
function offline(report, selection) {
  const source = reference(report, selection);
  let reads = 0;
  const service = createUE427Service({ policy: { authorize: forbidden, assertWritable: forbidden }, editorRequest: forbidden, manageBridge: forbidden, readReceipt: async file => { assert.equal(file, source.receiptPath); reads++; return JSON.stringify(report); } });
  return { source, service, reads: () => reads };
}
for (const [report, content] of [[dataAsset, 'data.asset'], [dataTable, 'data.rows'], [material, 'material.graph'], [materialInstance, 'material.overrides']]) test(`unchanged source infers ${content} from validated asset kind`, async () => {
  const fixture = offline(report, { ...(report.requested_property_names?.length ? { propertyNames: report.requested_property_names } : {}), ...(report.requested_row_names?.length ? { rowNames: report.requested_row_names } : {}) });
  const result = await fixture.service.execute('ue427_read', { source: fixture.source });
  assert.notEqual(result.status, 'failed', JSON.stringify(result));
  assert.equal(result.content, content);
  assert.equal(result.freshness, 'historical');
  assert.deepEqual(JSON.parse(JSON.stringify(result.source)), fixture.source);
  assert.deepEqual(result.facts[content], content.startsWith('data.') ? report.data : report.material);
  assert.equal(result.recovery?.skill, undefined);
  assert.equal(fixture.reads(), 1);
});
for (const [report, wrong, correct] of [[material, 'material.overrides', 'material.graph'], [materialInstance, 'material.graph', 'material.overrides']]) test(`historical ${wrong} mismatch retains source and offers correct content`, async () => {
  const fixture = offline(report);
  const rejected = await fixture.service.execute('ue427_read', { source: fixture.source, content: wrong });
  assert.equal(rejected.status, 'not_applicable');
  assert.equal(rejected.facts[wrong].state, 'not_applicable');
  assert.equal(rejected.recovery.nextContent, correct);
  assert.equal(rejected.recovery.automaticRetry, false);
  const recovered = await fixture.service.execute('ue427_read', { source: rejected.source, content: rejected.recovery.nextContent });
  assert.deepEqual(recovered.facts[correct], report.material);
});
for (const [report, wrong, correct] of [[material, 'material.overrides', 'material.graph'], [materialInstance, 'material.graph', 'material.overrides']]) test(`live fixture ${wrong} mismatch recovers from same receipt without native replay`, async () => {
  const calls = [], receipts = new Map();
  const service = createUE427Service({ prepareQuery, policy: { authorize: () => true, assertWritable: forbidden }, manageBridge: async () => { calls.push('check'); return { outcome: 'checked', installed: 'current_unverified', pluginEnabled: true, editorCount: 1, conflicts: [] }; }, editorRequest: async request => {
    calls.push(request.operation);
    if (request.operation === 'status') return { report: { status: 'ready', build_id: BUILD_ID, session: report.session, capabilities: [...BASE_CAPABILITIES, 'cpp_query_v1', 'material_inspect_v1'] } };
    const native = { ...structuredClone(report), requested_field_sets: request.parameters.fieldSets, load_if_needed: false };
    const validated = parseReceipt(JSON.stringify(queryEnvelope(request, native)), { request, requestId: native.request_id });
    const receiptPath = path.resolve(`${wrong}.json`); receipts.set(receiptPath, JSON.stringify(queryEnvelope(request, native)));
    return { report: validated, receiptPath };
  }, readReceipt: async file => receipts.get(file) });
  const rejected = await service.execute('ue427_read', { project: report.project, target: report.asset.split('.')[0], content: wrong });
  assert.equal(rejected.status, 'not_applicable');
  assert.equal(rejected.recovery.nextContent, correct);
  assert.deepEqual(calls, ['check', 'status', 'query']);
  const recovered = await service.execute('ue427_read', { source: rejected.source });
  assert.equal(recovered.content, correct);
  assert.deepEqual(recovered.facts[correct], report.material);
  assert.deepEqual(calls, ['check', 'status', 'query']);
});

function pagingTable(length) {
  const report = structuredClone(dataTable);
  delete report.requested_row_names;
  delete report.unmatched_row_names;
  delete report.unexamined_row_names;
  report.data.row_count = length;
  report.data.rows = Array.from({ length }, (_, i) => ({
    name: '条目😀"\\\n'.repeat(6) + i, properties: [{ name: 'Speed', value: i }],
  }));
  return report;
}

test('page boundaries include escaped UTF-8, commas and changes in returned digit count', async () => {
  const report = pagingTable(180);
  const { service, source } = offline(report, { propertyNames: ['Speed'] });
  const read = (maxOutputBytes, cursor) => service.execute('ue427_read', { source, content: 'data.rows', maxOutputBytes, ...(cursor && { cursor }) });
  const full = await read(65536);
  assert.equal(full.output.page, undefined);
  const exact = Buffer.byteLength(JSON.stringify(full));
  assert.equal((await read(exact)).output.page, undefined);
  assert.ok((await read(exact - 1)).nextCursor);
  for (const returned of [10, 100]) {
    // Price a complete prefix using a single serialization of the original envelope.
    const prefix = structuredClone(full);
    prefix.facts['data.rows'].rows.length = returned;
    prefix.output.page = { collection: 'rows', offset: 0, returned, total: report.data.rows.length };
    prefix.output.maxBytes = 4096;
    let limit = Buffer.byteLength(JSON.stringify(prefix)) + 768;
    prefix.output.maxBytes = limit;
    limit = Buffer.byteLength(JSON.stringify(prefix)) + 768;
    for (const delta of [-1, 0]) {
      const first = await read(limit + delta);
      assert.equal(first.output.page.returned, returned + delta);
      assert.equal(first.nextCursor.offset, returned + delta);
      assert.equal(first.output.omissions[0].remaining, report.data.row_count - returned - delta);
      assert.ok(Buffer.byteLength(JSON.stringify(first)) <= limit + delta);
      const rest = await read(65536, first.nextCursor);
      assert.equal(rest.output.complete, true);
      assert.equal(rest.nextCursor, undefined);
      assert.deepEqual([...first.facts['data.rows'].rows, ...rest.facts['data.rows'].rows], report.data.rows);
    }
  }
});

test('oversized record advances the cursor exactly once and keeps the following row', async () => {
  const report = pagingTable(2);
  report.data.rows[0].name = '大'.repeat(5000);
  const { service, source } = offline(report, { propertyNames: ['Speed'] });
  const args = { source, content: 'data.rows', maxOutputBytes: 4096 };
  const first = await service.execute('ue427_read', args);
  assert.deepEqual(first.output.omissions[0], { index: 0, reason: 'record_exceeds_output_budget' });
  assert.equal(first.output.page.returned, 0);
  assert.equal(first.nextCursor.offset, 1);
  const last = await service.execute('ue427_read', { ...args, cursor: first.nextCursor });
  assert.deepEqual(last.facts['data.rows'].rows, [report.data.rows[1]]);
  assert.equal(last.output.complete, true);
});

test('paging bounds serialization to the output budget and skips prior pages', () => {
  const report = pagingTable(1000);
  const source = reference(report, { propertyNames: ['Speed'] });
  const args = { action: 'read', source, content: 'data.rows', maxOutputBytes: 16384 };
  const visits = new Uint32Array(report.data.row_count);
  report.data.rows = report.data.rows.map((row, i) => ({ toJSON() { visits[i]++; return row; } }));
  const first = projectRead(args, report, source);
  assert.ok(first.nextCursor.offset > 10);
  // The first call also checks whether all records fit without the 768-byte reserve.
  assert.ok(visits[0] > 0 && visits.every(n => n <= 3));
  assert.ok(visits.slice(first.nextCursor.offset + 10).every(n => n === 0));
  visits.fill(0);
  const second = projectRead({ ...args, cursor: first.nextCursor }, report, source);
  assert.ok(second.nextCursor.offset > first.nextCursor.offset);
  assert.ok(visits.every((n, i) => i < first.nextCursor.offset || i > second.nextCursor.offset ? n === 0 : n <= 3));
});

test('Niagara graphs-only history explicitly marks every unacquired system field', async () => {
  const report = structuredClone(niagaraSystem);
  report.requested_sections = ['graphs'];
  report.niagara = { path: niagaraSystem.niagara.path, class: niagaraSystem.niagara.class, partial: false, graphs: [] };
  const fixture = offline(report, { sections: ['graphs'] });
  const result = await fixture.service.execute('ue427_read', { source: fixture.source, content: 'niagara.structure', selector: { sections: ['system'] } });
  assert.notEqual(result.status, 'failed', JSON.stringify(result));
  for (const name of [...contents['niagara.structure'].fieldSets.system, 'emitter_handles', 'emitter_handles_available']) assert.deepEqual(result.facts['niagara.structure'][name], { state: 'not_acquired', reason: 'not_in_source_selection' });
  assert.deepEqual(result.facts['niagara.structure'].graphs, { state: 'not_selected' });
  assert.equal(result.freshness, 'historical');
});

test('Niagara replay keeps child scripts selected through an emitter absent from the requested sections', async () => {
  const report = structuredClone(niagaraSystem);
  const paths = [report.niagara.emitters[0].path, `${report.asset}:Missing`];
  report.requested_sections = ['scripts'];
  report.requested_object_paths = paths;
  report.unmatched_object_paths = [paths[1]];
  report.complete_for_scope = false;
  report.niagara = { path: report.asset, class: report.asset_class, scripts: report.niagara.scripts, partial: false };
  const selector = { sections: report.requested_sections, objectPaths: paths };
  const { service, source } = offline(report, selector);
  const result = await service.execute('ue427_read', { source, selector });
  const facts = result.facts['niagara.structure'];
  assert.deepEqual(facts.scripts, report.niagara.scripts);
  assert.deepEqual(facts.selection.objectPaths, [{ path: paths[0], state: 'found' }, { path: paths[1], state: 'unmatched' }]);
  assert.equal(facts.emitters.state, 'not_selected');
  const narrower = await service.execute('ue427_read', { source, selector: { objectPaths: [paths[0].toLowerCase()] } });
  assert.deepEqual(narrower.facts['niagara.structure'].scripts, report.niagara.scripts);
  const outside = await service.execute('ue427_read', { source, selector: { objectPaths: [`${report.asset}:Other`] } });
  assert.equal(outside.facts['niagara.structure'].selection.objectPaths[0].state, 'not_acquired');
  assert.deepEqual(outside.facts['niagara.structure'].scripts, []);
});

test('narrowing a scripts-only receipt to one previously selected emitter keeps just its children', async () => {
  const report = structuredClone(niagaraSystem);
  const first = report.niagara.emitters[0].path;
  const second = `${first}1`;
  const script = report.niagara.scripts[0];
  report.requested_sections = ['scripts'];
  report.requested_object_paths = [first, second];
  report.niagara.scripts.push({ ...script, path: script.path.replace(first, second) });
  delete report.niagara.emitters;
  delete report.niagara.emitter_handles;
  const { source, service } = offline(report, { sections: ['scripts'], objectPaths: [first, second] });
  const result = await service.execute('ue427_read', { source, selector: { objectPaths: [first] } });
  assert.deepEqual(result.facts['niagara.structure'].scripts, [script]);
});

test('Niagara root identity does not duplicate an emitter record or hide ambiguous details', async () => {
  const report = structuredClone(niagaraSystem);
  const emitter = { ...report.niagara.emitters[0], path: '/Game/FX/NE_Test.NE_Test' };
  report.asset = emitter.path;
  report.asset_kind = 'niagara_emitter';
  report.asset_class = emitter.class;
  report.requested_sections = ['emitters'];
  report.niagara = { path: emitter.path, class: emitter.class, emitters: [emitter], partial: false };
  const { service, source } = offline(report, { sections: report.requested_sections });
  const read = async () => (await service.execute('ue427_read', { source, selector: { objectPaths: [emitter.path.toLowerCase()] } })).facts['niagara.structure'];
  const unique = await read();
  assert.equal(unique.selection.objectPaths[0].state, 'found');
  assert.deepEqual(unique.emitters, [emitter]);
  report.niagara.emitters.push({ ...emitter, RandomSeed: 5 });
  const duplicate = await read();
  assert.equal(duplicate.selection.objectPaths[0].state, 'ambiguous');
  assert.deepEqual(duplicate.emitters, []);
});

test('large overrides remain retrievable in bounded windows with unchanged source and no live access', async () => {
  const report = structuredClone(materialInstance);
  const value = 'x'.repeat(70000);
  report.material.local_overrides.LargeBlob = value;
  report.requested_field_sets = { instance: ['ScalarParameterValues', 'BasePropertyOverrides', 'LargeBlob'] };
  const fixture = offline(report, { fieldSets: report.requested_field_sets });
  const first = await fixture.service.execute('ue427_read', { source: fixture.source, content: 'material.overrides', maxOutputBytes: 65536 });
  assert.equal(first.facts['material.overrides'].state, 'omitted');
  assert.equal(first.output.complete, false);
  assert.equal(first.recovery.skill, undefined);
  assert.ok(first.recovery.availableProjections.some(hint => hint.pointer === '/local_overrides/LargeBlob' && hint.length === value.length));
  const omittedWindow = await fixture.service.execute('ue427_read', { source: fixture.source, content: 'material.overrides', maxOutputBytes: 4096, projection: { pointer: '/local_overrides/LargeBlob', offset: 0, limit: 4096 } });
  assert.equal(omittedWindow.output.complete, false);
  assert.equal(omittedWindow.nextProjection, undefined);
  let projection = { pointer: '/local_overrides/LargeBlob', offset: 0, limit: 4096 }, rebuilt = '';
  do {
    const result = await fixture.service.execute('ue427_read', { source: fixture.source, content: 'material.overrides', projection, maxOutputBytes: 16384 });
    assert.equal(result.output.complete, true, JSON.stringify(result));
    assert.ok(Buffer.byteLength(JSON.stringify(result), 'utf8') <= 16384);
    assert.deepEqual(JSON.parse(JSON.stringify(result.source)), fixture.source);
    rebuilt += result.facts['material.overrides'].value;
    projection = result.nextProjection;
  } while (projection);
  assert.equal(rebuilt === value, true);
});

test('projection validates before I/O and cannot change acquisition or paginate analysis results', async () => {
  const fixture = offline(dataAsset, { propertyNames: dataAsset.requested_property_names });
  for (const projection of [{ pointer: 'bad' }, { pointer: '', offset: 0 }, { pointer: '', offset: -1, limit: 1 }]) await assert.rejects(fixture.service.execute('ue427_read', { source: fixture.source, projection }));
  await assert.rejects(fixture.service.execute('ue427_read', { source: fixture.source, content: 'analysis.data.asset-fields', projection: { pointer: '' } }), /atomic/);
  assert.throws(() => readArguments({ action: 'discover', projection: { pointer: '' } }));
  assert.throws(() => readArguments({ source: fixture.source, projection: { pointer: '' }, cursor: {} }), /mutually exclusive/);
  assert.equal(fixture.reads(), 0);
});

function assertGap(recovery) {
  assert.equal(recovery.automaticRetry, false);
  assert.equal(recovery.kind, 'reading.capability_gap');
  assert.equal(recovery.skill, undefined);
  for (const phrase of ['checkpoint', 'missing facts', 'source', 'authorization', 'Classify', 'reuse', 'verify', 'resume', 'configuration gap', 'Compilation and deployment']) assert.ok(recovery.guidance.includes(phrase), phrase);
}

test('reader description exposes the gap workflow and authorization boundary', () => {
  const description = toolDefinitions.find(tool => tool.name === 'ue427_read').description;
  assert.ok(!description.includes('ue427-develop'));
  for (const phrase of ['reading capability gap', 'checkpoint', 'missing facts', 'source', 'verify', 'resume', 'Classify', 'reuse', 'original authorization', 'configuration gap', 'Compilation and deployment']) assert.ok(description.includes(phrase), phrase);
});

test('missing property preserves facts, source and discovery recovery without extra I/O', async () => {
  const calls = [];
  const service = createUE427Service({ prepareQuery, policy: { authorize: () => { calls.push('authorize'); return true; }, assertWritable: forbidden }, manageBridge: async () => { calls.push('check'); return { outcome: 'checked', installed: 'current_unverified', pluginEnabled: true, editorCount: 1, conflicts: [] }; }, editorRequest: async request => {
    calls.push(request.operation);
    if (request.operation === 'status') return { report: { status: 'ready', build_id: BUILD_ID, session: 's', capabilities: [...BASE_CAPABILITIES, 'cpp_query_v1', 'property_read_v1'] } };
    const logical = request.parameters;
    const report = { schema: 'ue427-editor-receipt-v1', status: 'ok', request_id: 'missing-property', project: request.project, session: 's', build_id: BUILD_ID, source: 'editor_memory', asset: `${request.asset}.T_Test`, asset_class: '/Script/Engine.Texture2D', dirty: false, load_if_needed: false, was_loaded: true, loaded_by_request: false, view: 'properties', report_version: 'ue427-property-report-v1', scope: contractFor('read', 'properties').scope, capabilities: ['property_read_v1'], complete_for_scope: true, limitations: ['fixture limitation'], read: { target: { kind: 'object', object_path: `${request.asset}.T_Test`, class_path: '/Script/Engine.Texture2D' }, requested_target: logical.target, discover: false, requested_fields: logical.propertyNames, budget: logical.readBudget, schema_complete: true, budget_exhausted: false, fields: [{ name: 'Missing', state: 'missing' }] } };
    return { report: parseReceipt(JSON.stringify(queryEnvelope(request, report)), { request, requestId: report.request_id }), receiptPath: path.resolve('missing-property.json') };
  }, readReceipt: forbidden });
  const project = path.resolve('Fixture.uproject'), target = '/Game/Textures/T_Test';
  const result = await service.execute('ue427_read', { project, target, fields: ['Missing'] });
  assert.notEqual(result.status, 'failed', JSON.stringify(result));
  assert.deepEqual(result.facts.properties.fields, [{ name: 'Missing', state: 'missing' }]);
  assert.equal(result.source.requestId, 'missing-property');
  assert.ok(result.limitations.includes('fixture limitation'));
  assert.equal(result.recovery.suggestedCall.action, 'discover');
  assertGap(result.recovery);
  assert.deepEqual(calls, ['authorize', 'check', 'status', 'query']);
});

test('artifact and historical errors retain diagnostics and do not trigger extra I/O', async () => {
  const error = Object.assign(new Error('artifact absent'), { code: 'query_artifact_unavailable', diagnostic: { phase: 'load' } });
  let preparations = 0;
  const service = createUE427Service({ prepareQuery: async () => { preparations++; throw error; }, policy: { authorize: forbidden, assertWritable: forbidden }, editorRequest: forbidden, manageBridge: forbidden });
  const result = await service.execute('ue427_read', { project: path.resolve('Fixture.uproject'), target: '/Game/Textures/T_Test', fields: ['SRGB'] });
  assert.equal(result.error.code, 'query_artifact_unavailable');
  assert.deepEqual(result.error.diagnostic, { phase: 'load' });
  assert.equal(result.recovery.suggestedCall.action, 'discover');
  assertGap(result.recovery);
  assert.equal(preparations, 1);
  const fixture = offline(dataAsset, { propertyNames: dataAsset.requested_property_names });
  const bad = { ...fixture.source, requestId: 'wrong-id' };
  const failure = await fixture.service.execute('ue427_read', { source: bad });
  assert.equal(failure.status, 'failed');
  assert.deepEqual(JSON.parse(JSON.stringify(failure.source)), bad);
  assert.equal(failure.freshness, 'historical');
  assertGap(failure.recovery);
  assert.equal(fixture.reads(), 1);
});

test('native failed report remains intact and causes no retry', async () => {
  const calls = [];
  const service = createUE427Service({ prepareQuery, policy: { authorize: () => { calls.push('authorize'); return true; }, assertWritable: forbidden }, manageBridge: async () => { calls.push('check'); return { outcome: 'checked', installed: 'current_unverified', pluginEnabled: true, editorCount: 1, conflicts: [] }; }, editorRequest: async request => {
    calls.push(request.operation);
    if (request.operation === 'status') return { report: { status: 'ready', build_id: BUILD_ID, session: 's', capabilities: [...BASE_CAPABILITIES, 'cpp_query_v1', 'property_read_v1'] } };
    return { report: { status: 'failed', error: 'fixture_native_error', nextAction: 'Inspect native failure.' }, receiptPath: path.resolve('native-failure.json') };
  }, readReceipt: forbidden });
  const result = await service.execute('ue427_read', { project: path.resolve('Fixture.uproject'), target: '/Game/Textures/T_Test', fields: ['SRGB'] });
  assert.equal(result.status, 'failed');
  assert.equal(result.diagnostic.error, 'fixture_native_error');
  assert.equal(result.receiptPath, path.resolve('native-failure.json'));
  assert.equal(result.recovery.nextAction, 'Inspect native failure.');
  assertGap(result.recovery);
  assert.deepEqual(calls, ['authorize', 'check', 'status', 'query']);
});

test('published unknown outcome retains lookup identity and replayAllowed=false even at 4096-byte budget', async () => {
  const { withRecovery } = await import('../../src/errors.mjs');
  const project = path.resolve('Fixture.uproject');
  const longReceipt = path.resolve('Saved', 'UE427EditorBridge', 'receipt-' + 'x'.repeat(300) + '.json');
  const makeErr = () => {
    const err = withRecovery(Object.assign(new Error('Editor timed out after publication: ' + 'd'.repeat(3500)), {
      code: 'timeout', session: 'sess-unknown', diagnostic: { detail: 'z'.repeat(6000) },
    }), { published: true, operation: 'read_blueprint_structure', requestId: 'req-unknown-4096', receiptPath: longReceipt });
    return err;
  };
  for (const maxOutputBytes of [4096, 16384]) {
    const service = createUE427Service({
      prepareQuery,
      policy: { authorize: () => true, assertWritable: forbidden },
      manageBridge: async () => ({ outcome: 'checked', installed: 'current_unverified', pluginEnabled: true, editorCount: 1, conflicts: [] }),
      editorRequest: async request => {
        if (request.operation === 'status') return { report: { status: 'ready', build_id: BUILD_ID, session: 'sess-unknown', capabilities: [...BASE_CAPABILITIES, 'cpp_query_v1', 'property_read_v1'] } };
        throw makeErr();
      },
      readReceipt: forbidden,
    });
    const result = await service.execute('ue427_read', { project, target: '/Game/Textures/T_Test', fields: ['SRGB'], session: 'sess-unknown', maxOutputBytes });
    assert.ok(Buffer.byteLength(JSON.stringify(result), 'utf8') <= maxOutputBytes, `exceeded ${maxOutputBytes}`);
    assert.equal(result.error.requestId, 'req-unknown-4096');
    assert.equal(result.error.session, 'sess-unknown');
    assert.equal(result.error.receiptPath, longReceipt);
    assert.equal(result.error.recovery.outcome, 'unknown');
    assert.equal(result.error.recovery.replayAllowed, false);
    assert.equal(result.recovery.automaticRetry, false);
    if (maxOutputBytes === 4096) {
      assert.equal(result.recovery.outcome, 'unknown');
      assert.equal(result.recovery.replayAllowed, false);
      assert.match(result.recovery.nextAction, /ue427_lookup/);
      assert.doesNotMatch(result.recovery.nextAction, /unchanged original arguments/i);
    }
  }
});

test('boundedFailure preserves explicit published+rejected outcome as failed and uncertain+unknown as unknown', async () => {
  const { outcome } = await import('../../mcp/ue427/result.mjs');
  const project = path.resolve('Fixture.uproject');
  const makeService = err => createUE427Service({
    prepareQuery,
    policy: { authorize: () => true, assertWritable: forbidden },
    manageBridge: async () => ({ outcome: 'checked', installed: 'current_unverified', pluginEnabled: true, editorCount: 1, conflicts: [] }),
    editorRequest: async request => {
      if (request.operation === 'status') return { report: { status: 'ready', build_id: BUILD_ID, session: 's', capabilities: [...BASE_CAPABILITIES, 'cpp_query_v1', 'property_read_v1'] } };
      throw err;
    },
    readReceipt: forbidden,
  });

  // Explicit published + rejected + mayHaveModifiedAsset must stay 'rejected' AND preserve replayAllowed=false without re-submit advice.
  const rejectedErr = Object.assign(new Error('Receipt rejected: ' + 'r'.repeat(5000)), {
    code: 'operation_failed',
    requestId: 'req-rejected-1',
    session: 's',
    receiptPath: path.resolve('rejected.json'),
    recovery: {
      publication: 'published',
      outcome: 'rejected',
      mayHaveModifiedAsset: true,
      replayAllowed: false,
      nextAction: 'Inspect the original receipt and Editor state before deciding on any new load.',
    },
  });
  const rejectedRes = await makeService(rejectedErr).execute('ue427_read', { project, target: '/Game/Textures/T_Test', fields: ['SRGB'], session: 's', maxOutputBytes: 4096 });
  assert.ok(Buffer.byteLength(JSON.stringify(rejectedRes), 'utf8') <= 4096);
  assert.equal(rejectedRes.error.requestId, 'req-rejected-1');
  assert.equal(rejectedRes.error.recovery.outcome, 'rejected');
  assert.equal(rejectedRes.error.recovery.mayHaveModifiedAsset, true);
  assert.equal(rejectedRes.error.recovery.replayAllowed, false);
  assert.equal(rejectedRes.recovery.outcome, 'rejected');
  assert.equal(rejectedRes.recovery.replayAllowed, false);
  assert.doesNotMatch(rejectedRes.recovery.nextAction, /unchanged original arguments/i);
  assert.match(rejectedRes.recovery.nextAction, /Inspect the original receipt/);
  assert.equal(outcome(rejectedRes, 'read').category, 'failed');

  // Uncertain + unknown must remain 'unknown' / MCP 'unknown' when compressed to 4096 bytes.
  const uncertainErr = Object.assign(new Error('Publication uncertain: ' + 'u'.repeat(5000)), {
    code: 'timeout',
    requestId: 'req-uncertain-1',
    session: 's',
    receiptPath: path.resolve('uncertain.json'),
    recovery: { publication: 'uncertain', outcome: 'unknown', mayHaveModifiedAsset: false, replayAllowed: false },
  });
  const uncertainRes = await makeService(uncertainErr).execute('ue427_read', { project, target: '/Game/Textures/T_Test', fields: ['SRGB'], session: 's', maxOutputBytes: 4096 });
  assert.ok(Buffer.byteLength(JSON.stringify(uncertainRes), 'utf8') <= 4096);
  assert.equal(uncertainRes.error.requestId, 'req-uncertain-1');
  assert.equal(uncertainRes.error.recovery.outcome, 'unknown');
  assert.equal(uncertainRes.recovery.outcome, 'unknown');
  assert.equal(outcome(uncertainRes, 'read').category, 'unknown');
});
